// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- the extension host side bundles no Effect.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { launchServer, type LaunchOptions } from "../../src/launcher.ts";
import { readSavedPort, savePort } from "../../src/port.ts";

// Stands in for server/dist/bin.mjs: records how it was started and acts out FAKE_MODE.
const FAKE_SERVER = `
import * as fs from "node:fs";
import * as http from "node:http";
const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const bootstrap = JSON.parse(fs.readFileSync(3, "utf8"));
fs.appendFileSync(
  process.env.FAKE_RECORD,
  JSON.stringify({ args, bootstrap, cwd: process.cwd(), env: process.env }) + "\\n",
);
const starts = fs.readFileSync(process.env.FAKE_RECORD, "utf8").trim().split("\\n").length;
const mode = process.env.FAKE_MODE;
if (mode === "broken") process.exit(1);
if (mode === "owned" || (mode === "owned-once" && starts === 1)) process.exit(78);
http
  .createServer((request, response) => {
    response.end();
    if (request.url === "/crash") process.exit(9);
  })
  .listen(Number(value("--port")), "127.0.0.1");
`;

describe("launchServer", () => {
  let root: string;
  let storage: string;
  let workspace: string;
  let record: string;
  let stop: (() => Promise<void>) | undefined;

  beforeEach(async () => {
    root = await NodeFSP.realpath(
      await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vscode-launch-")),
    );
    storage = NodePath.join(root, "storage");
    workspace = NodePath.join(root, "workspace");
    record = NodePath.join(root, "starts.jsonl");
    await NodeFSP.mkdir(workspace);
    await NodeFSP.writeFile(NodePath.join(root, "bin.mjs"), FAKE_SERVER);
  });
  afterEach(async () => {
    await stop?.();
    await NodeFSP.rm(root, { recursive: true, force: true });
  });

  const launch = (mode: string, options: Partial<LaunchOptions> = {}) => {
    const handle = launchServer({
      serverEntry: NodePath.join(root, "bin.mjs"),
      storageDir: storage,
      hostEnv: { PATH: process.env.PATH, FAKE_MODE: mode, FAKE_RECORD: record },
      portWaitMs: 0,
      ...options,
    });
    stop = handle.stop;
    return handle.result;
  };
  const starts = async () =>
    (await NodeFSP.readFile(record, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

  it("starts the server with the contract's flags and bootstrap, and stops it", async () => {
    const result = await launch("serve", { workspaceDir: workspace });
    if (result.kind !== "ready") throw new Error(JSON.stringify(result));
    const [start] = await starts();
    expect(start.args.join(" ")).toBe(
      `--bootstrap-fd 3 --mode desktop --host 127.0.0.1 --port ${result.port} --base-dir ${NodePath.join(storage, "t3")} --no-browser --auto-bootstrap-project-from-cwd`,
    );
    expect(start.cwd).toBe(workspace);
    expect(start.env.T3CODE_AIRGAP).toBe("1");
    expect(start.bootstrap).toMatchObject({
      mode: "desktop",
      noBrowser: true,
      port: result.port,
      host: "127.0.0.1",
      t3Home: NodePath.join(storage, "t3"),
      shellEnvironmentPrepared: true,
      tailscaleServeEnabled: false,
    });
    // The server checks tokens against the secret; a fresh one matches the launch token.
    expect(result.token()).toBe(start.bootstrap.desktopBootstrapToken);
    expect(await readSavedPort(storage)).toBe(result.port);
    await stop?.();
    expect(() => process.kill(result.pid, 0)).toThrow();
  });

  it("retries while the previous server still owns the data", async () => {
    const result = await launch("owned-once");
    expect(result.kind).toBe("ready");
    expect(await starts()).toHaveLength(2);
  });

  it("reports another window and keeps the saved port", async () => {
    await savePort(storage, 1);
    expect(await launch("owned")).toEqual({ kind: "other-window" });
    expect(await starts()).toHaveLength(3);
    expect(await readSavedPort(storage)).toBe(1);
  });

  it("reports a server that exits during startup", async () => {
    const result = await launch("broken");
    expect(result).toMatchObject({ kind: "failed" });
    expect(result.kind === "failed" && result.message).toContain("exit code 1");
  });

  it("reports a crash after startup", async () => {
    let crashed: (message: string) => void;
    const crash = new Promise<string>((resolve) => (crashed = resolve));
    const result = await launch("serve", { onCrash: (message) => crashed(message) });
    if (result.kind !== "ready") throw new Error(JSON.stringify(result));
    await fetch(`http://127.0.0.1:${result.port}/crash`).catch(() => {});
    expect(await crash).toContain("exit code 9");
  });
});
