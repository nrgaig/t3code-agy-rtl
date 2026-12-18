// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- the extension host side bundles no Effect.
// Starts the bundled T3 server. No `vscode` import: the end-to-end tests use it from plain Node.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { buildServerEnv } from "./env.ts";
import { choosePort, savePort } from "./port.ts";
import { seedSettings } from "./seed.ts";

// Mirrors SERVER_EXIT_CODE_STATE_DIR_OWNED and desktopBootstrapToken.ts, which need Effect.
const EXIT_STATE_DIR_OWNED = 78;
const TOKEN_WINDOW_MS = 12 * 60 * 60 * 1000;

const bootstrapToken = (secret: string) =>
  NodeCrypto.createHmac("sha256", secret)
    .update(`t3-desktop-bootstrap:${Math.floor(Date.now() / TOKEN_WINDOW_MS)}`)
    .digest("hex");

export interface LaunchOptions {
  readonly serverEntry: string;
  readonly storageDir: string;
  readonly workspaceDir?: string | undefined;
  readonly hostEnv: NodeJS.ProcessEnv;
  /** Node flags placed before the server entry; tests preload a connection guard with it. */
  readonly execArgv?: ReadonlyArray<string>;
  /** The server stopped by itself after it was ready. */
  readonly onCrash?: (message: string) => void;
  readonly readyTimeoutMs?: number;
  readonly portWaitMs?: number;
}

export type LaunchResult =
  | {
      readonly kind: "ready";
      readonly port: number;
      /** The saved port was taken, so browser-side settings start empty. */
      readonly portChanged: boolean;
      readonly pid: number;
      /** A sign-in token for one webview load. Never persist or log it. */
      readonly token: () => string;
    }
  | { readonly kind: "other-window" }
  | { readonly kind: "failed"; readonly message: string };

export interface ServerHandle {
  /** Never rejects. */
  readonly result: Promise<LaunchResult>;
  /** Stops the server, or cancels a launch that is still running. */
  readonly stop: () => Promise<void>;
}

interface Exit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error?: Error;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const describeExit = (exit: Exit) =>
  exit.error?.message ?? (exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code}`);

const isReady = (port: number) =>
  fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`, {
    signal: AbortSignal.timeout(2000),
  }).then(
    async (response) => {
      await response.body?.cancel();
      return response.status === 200;
    },
    () => false,
  );

export function launchServer(options: LaunchOptions): ServerHandle {
  const logPath = NodePath.join(options.storageDir, "server.log");
  let stopped = false;
  let child: { process: NodeChildProcess.ChildProcess; exit: Promise<Exit> } | undefined;

  const stop = async () => {
    stopped = true;
    if (!child) return;
    const { process: running, exit } = child;
    running.kill("SIGTERM");
    const force = setTimeout(() => running.kill("SIGKILL"), 4000);
    await exit;
    clearTimeout(force);
  };

  const attempt = async (): Promise<LaunchResult | "owned"> => {
    const { port, changed } = await choosePort(options.storageDir, options.portWaitMs);
    if (stopped) return { kind: "failed", message: "The launch was cancelled." };

    const secret = NodeCrypto.randomBytes(32).toString("hex");
    const baseDir = NodePath.join(options.storageDir, "t3");
    const log = NodeFS.openSync(logPath, "w", 0o600);
    let server: NodeChildProcess.ChildProcess;
    try {
      server = NodeChildProcess.spawn(
        process.execPath,
        [
          ...(options.execArgv ?? []),
          options.serverEntry,
          "--bootstrap-fd",
          "3",
          "--mode",
          "desktop",
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--base-dir",
          baseDir,
          "--no-browser",
          ...(options.workspaceDir ? ["--auto-bootstrap-project-from-cwd"] : []),
        ],
        {
          cwd: options.workspaceDir ?? options.storageDir,
          env: buildServerEnv(options.hostEnv),
          stdio: ["ignore", log, log, "pipe"],
        },
      );
    } finally {
      NodeFS.closeSync(log);
    }
    const exit = new Promise<Exit>((resolve) => {
      server.once("exit", (code, signal) => resolve({ code, signal }));
      server.on("error", (error) => resolve({ code: null, signal: null, error }));
    });
    child = { process: server, exit };
    let exited: Exit | undefined;
    void exit.then((value) => (exited = value));

    const bootstrap = server.stdio[3] as NodeJS.WritableStream | null | undefined;
    // A server that dies before reading closes the pipe; the exit is reported instead.
    bootstrap?.on("error", () => {});
    bootstrap?.end(
      `${JSON.stringify({
        mode: "desktop",
        noBrowser: true,
        port,
        host: "127.0.0.1",
        t3Home: baseDir,
        desktopBootstrapToken: bootstrapToken(secret),
        desktopBootstrapSecret: secret,
        shellEnvironmentPrepared: true,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      })}\n`,
    );

    const deadline = Date.now() + (options.readyTimeoutMs ?? 60_000);
    for (;;) {
      const ready = exited === undefined && (await isReady(port));
      if (exited) {
        if (exited.code === EXIT_STATE_DIR_OWNED) return "owned";
        return {
          kind: "failed",
          message: `The server stopped (${describeExit(exited)}). See ${logPath}`,
        };
      }
      if (ready) break;
      if (Date.now() > deadline) {
        await stop();
        return { kind: "failed", message: `The server did not become ready. See ${logPath}` };
      }
      await Promise.race([exit, sleep(100)]);
    }

    await savePort(options.storageDir, port);
    void exit.then((value) => {
      if (!stopped)
        options.onCrash?.(`The server stopped (${describeExit(value)}). See ${logPath}`);
    });
    return {
      kind: "ready",
      port,
      portChanged: changed,
      pid: server.pid!,
      token: () => bootstrapToken(secret),
    };
  };

  const launch = async (): Promise<LaunchResult> => {
    await seedSettings(options.storageDir);
    // A reload can start this before the previous window's server has released the data.
    for (let tries = 1; ; tries++) {
      const result = await attempt();
      if (result !== "owned") return result;
      if (tries === 3 || stopped) return { kind: "other-window" };
      await sleep(500);
    }
  };

  return {
    result: launch().catch(async (error: unknown): Promise<LaunchResult> => {
      await stop();
      return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
    }),
    stop,
  };
}
