// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-fetch, t3code/no-global-process-runtime -- test harness, plain Node.
// The staged extension in a real VS Code with a throwaway profile (quickstart §2, row activation.ts).
//   VSCODE_TEST_BINARY=<VS Code executable> node apps/vscode/test/e2e/activation.ts --stage <dir>
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { connect, until } from "./cdp.mjs";
import {
  hostEnvironment,
  makeSandbox,
  readJsonLines,
  stageArgument,
  writeExecutable,
} from "./harness.ts";

const stage = await stageArgument();
const binary = process.env.VSCODE_TEST_BINARY;
if (!binary) throw new Error("Set VSCODE_TEST_BINARY to a VS Code executable");
await NodeFSP.access(binary);

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = NodeNet.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as NodeNet.AddressInfo;
      server.close(() => resolve(port));
    });
  });

// VS Code puts a Unix socket in the profile, and its path must stay under 104 characters.
const sandbox = await makeSandbox("vsc", process.platform === "win32" ? undefined : "/tmp");
const userData = NodePath.join(sandbox.root, "user-data");
const storage = NodePath.join(userData, "User/globalStorage/internal.frosty-agy-rtl");
try {
  await NodeFSP.mkdir(NodePath.join(userData, "User"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(userData, "User/settings.json"),
    JSON.stringify({
      "telemetry.telemetryLevel": "off",
      "update.mode": "none",
      "extensions.autoCheckUpdates": false,
      "extensions.autoUpdate": false,
      "workbench.startupEditor": "none",
      "chat.disableAIFeatures": true,
      "security.workspace.trust.enabled": false,
    }),
  );
  // Nothing but `agy` is on PATH that the product could mistake for a provider.
  await writeExecutable(NodePath.join(sandbox.bin, "codex"), "exit 1");

  const debugPort = await freePort();
  const env = hostEnvironment(sandbox, { E2E_ACTIVATION_DIRECTORY: sandbox.logs });
  const vscode = NodeChildProcess.spawn(
    binary,
    [
      `--user-data-dir=${userData}`,
      `--extensions-dir=${NodePath.join(sandbox.root, "extensions")}`,
      `--extensionDevelopmentPath=${stage}`,
      `--extensionTestsPath=${NodeURL.fileURLToPath(new URL("./activation/suite.cjs", import.meta.url))}`,
      `--remote-debugging-port=${debugPort}`,
      "--use-mock-keychain",
      "--disable-workspace-trust",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-updates",
      "--disable-telemetry",
      sandbox.workspace,
    ],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  vscode.stdout.on("data", (chunk) => (output += chunk));
  vscode.stderr.on("data", (chunk) => (output += chunk));
  const exited = new Promise<number | null>((resolve) => vscode.once("exit", resolve));

  let port = 0;
  try {
    const { activationMs } = await until(
      "the extension to open",
      async () =>
        JSON.parse(await NodeFSP.readFile(NodePath.join(sandbox.logs, "opened.json"), "utf8")),
      90_000,
    );
    NodeAssert.ok(activationMs < 1000, `activation took ${activationMs} ms`);
    port = Number(
      (
        await until(
          "the server",
          () => NodeFSP.readFile(NodePath.join(storage, "port"), "utf8"),
          60_000,
        )
      ).trim(),
    );

    const browser = await connect(debugPort);
    const origin = `http://127.0.0.1:${port}`;
    const frame = await until(
      "the app's frame",
      async () =>
        (await browser.targets()).find((target: { url: string; type: string }) =>
          target.url.startsWith(origin),
        ),
      60_000,
    );
    const app = await browser.attach(frame.targetId);
    await app.waitFor(
      "the composer",
      `!!document.querySelector('[contenteditable="true"]')`,
      60_000,
    );
    const session = await app.evaluate(
      `fetch("/api/auth/session").then((response) => response.json())`,
    );
    NodeAssert.equal(session.authenticated, true, "the panel is not signed in");
    NodeAssert.equal(await app.hasText("New thread"), true);
    NodeAssert.equal(await app.hasText("T3 Code"), false);
    if (process.env.E2E_SHOTS) {
      const workbench = (await browser.targets()).find(
        (target: { url: string; type: string }) =>
          target.type === "page" && target.url.startsWith("vscode-file:"),
      );
      const page = await browser.attach(workbench!.targetId);
      await page.screenshot(NodePath.join(process.env.E2E_SHOTS, "activation.png"));
    }
    browser.connection.close();

    await NodeFSP.access(NodePath.join(storage, "t3/userdata/settings.json"));
    await NodeFSP.access(NodePath.join(storage, "t3/userdata/statev2.sqlite"));
    await NodeAssert.rejects(NodeFSP.access(NodePath.join(sandbox.home, ".t3")));
    const invocations = await until("agy to be probed", async () => {
      const found = await readJsonLines<{ argv: string[] }>(
        NodePath.join(sandbox.logs, "invocations.jsonl"),
      );
      return found.length > 0 && found;
    });
    for (const { argv } of invocations) {
      NodeAssert.deepEqual(argv, ["acp", "--process-per-session", "--disable-telemetry"]);
    }
    process.stdout.write(`  activation returned in ${activationMs.toFixed(1)} ms\n`);
  } catch (error) {
    process.stderr.write(output.slice(-3000));
    throw error;
  } finally {
    await NodeFSP.writeFile(NodePath.join(sandbox.logs, "done"), "");
    const force = setTimeout(() => vscode.kill("SIGKILL"), 30_000);
    const code = await exited;
    clearTimeout(force);
    process.stdout.write(`  VS Code exited with ${code}\n`);
  }

  // `deactivate` stops the server, so nothing answers on its port afterwards.
  await until("the server to stop", async () =>
    fetch(`http://127.0.0.1:${port}/`).then(
      () => false,
      () => true,
    ),
  );
  process.stdout.write("activation: pass\n");
} finally {
  await sandbox.remove();
}
