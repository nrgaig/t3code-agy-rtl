// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- test harness, plain Node.
// Shared by the end-to-end scripts: a throwaway home, a fake `agy` on PATH and the staged server.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";
import * as NodeURL from "node:url";

import { launchServer, type LaunchOptions } from "../../src/launcher.ts";

const E2E = NodeURL.fileURLToPath(new URL("./", import.meta.url));

export async function stageArgument(): Promise<string> {
  const { values } = NodeUtil.parseArgs({ options: { stage: { type: "string" } } });
  if (!values.stage) throw new Error("Pass --stage <darwin stage dir>");
  const stage = NodePath.resolve(values.stage);
  await NodeFSP.access(NodePath.join(stage, "server/dist/bin.mjs"));
  return stage;
}

export async function makeSandbox(name: string, parent = NodeOS.tmpdir()) {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(parent, `frosty-e2e-${name}-`)),
  );
  const path = (child: string) => NodePath.join(root, child);
  const sandbox = {
    root,
    home: path("home"),
    bin: path("bin"),
    logs: path("logs"),
    storage: path("storage"),
    workspace: path("workspace"),
    remove: () => NodeFSP.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  };
  for (const directory of [sandbox.home, sandbox.bin, sandbox.logs, sandbox.workspace]) {
    await NodeFSP.mkdir(directory);
  }
  await NodeFSP.writeFile(NodePath.join(sandbox.workspace, "notes.txt"), "workspace file\n");
  await writeExecutable(
    NodePath.join(sandbox.bin, "agy"),
    `exec '${process.execPath}' '${NodePath.join(E2E, "fake-agy.mjs")}' "$@"`,
  );
  return sandbox;
}

export type Sandbox = Awaited<ReturnType<typeof makeSandbox>>;

export async function writeExecutable(file: string, script: string) {
  await NodeFSP.writeFile(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

/** What the VS Code extension host would have, with nothing of the developer's own setup. */
export function hostEnvironment(
  sandbox: Sandbox,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    HOME: sandbox.home,
    PATH: `${sandbox.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    TMPDIR: NodeOS.tmpdir(),
    USER: NodeOS.userInfo().username,
    SHELL: "/bin/sh",
    LANG: "en_US.UTF-8",
    FAKE_AGY_LOG: sandbox.logs,
    ...extra,
  };
}

export async function startServer(
  stage: string,
  sandbox: Sandbox,
  env: Record<string, string>,
  options: Partial<LaunchOptions> = {},
) {
  const server = launchServer({
    serverEntry: NodePath.join(stage, "server/dist/bin.mjs"),
    storageDir: sandbox.storage,
    workspaceDir: sandbox.workspace,
    hostEnv: env,
    ...options,
  });
  const result = await server.result;
  if (result.kind !== "ready") {
    const log = await NodeFSP.readFile(NodePath.join(sandbox.storage, "server.log"), "utf8");
    await server.stop();
    throw new Error(`Server did not start: ${JSON.stringify(result)}\n${log.slice(-4000)}`);
  }
  const origin = `http://127.0.0.1:${result.port}`;
  return {
    origin,
    pid: result.pid,
    url: (path = "/") => `${origin}${path}#token=${result.token()}`,
    stop: server.stop,
  };
}

export async function readJsonLines<T>(file: string): Promise<T[]> {
  const text = await NodeFSP.readFile(file, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

export interface McpServer {
  readonly name: string;
  readonly command: string;
  readonly args: string[];
  readonly env: Array<{ readonly name: string; readonly value: string }>;
}

/** Starts T3's MCP server the way `agy` would: its own environment plus the entry's. */
export async function listTools(
  server: McpServer,
  agyEnv: Record<string, string>,
  execArgv: ReadonlyArray<string> = [],
): Promise<string[]> {
  const child = NodeChildProcess.spawn(server.command, [...execArgv, ...server.args], {
    env: { ...agyEnv, ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])) },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const replies = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = async (id: number, method: string, params: object) => {
    send({ id, method, params });
    for (;;) {
      const { value, done } = await replies.next();
      NodeAssert.ok(!done, `T3's MCP server closed before answering ${method}`);
      const reply = JSON.parse(value);
      if (reply.id !== id) continue;
      NodeAssert.ok(!reply.error, `${method} failed: ${JSON.stringify(reply.error)}`);
      return reply.result;
    }
  };
  const timeout = setTimeout(() => child.kill(), 30_000);
  try {
    await request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "fake-agy", version: "0" },
    });
    send({ method: "notifications/initialized" });
    const { tools } = await request(2, "tools/list", {});
    return tools.map((tool: { name: string }) => tool.name);
  } finally {
    clearTimeout(timeout);
    child.stdin.end();
    child.kill();
  }
}
