// oxlint-disable effecttsgo/node-builtin-import -- test harness, plain Node.
// A full session with default settings contacts nothing but this machine (quickstart §2, row egress.ts).
//   node apps/vscode/test/e2e/egress.ts --stage <darwin stage dir>
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { launchBrowser, sleep } from "./cdp.mjs";
import {
  hostEnvironment,
  listTools,
  makeSandbox,
  type McpServer,
  readJsonLines,
  stageArgument,
  startServer,
  writeExecutable,
} from "./harness.ts";

const stage = await stageArgument();
const GUARD = NodeURL.pathToFileURL(
  NodeURL.fileURLToPath(new URL("./egress-guard.mjs", import.meta.url)),
).href;
const PROBE = "egress-probe.invalid";
// Programs T3 would use to reach a service; each only records that it was run.
const CANARIES = [
  "claude",
  "codex",
  "cursor-agent",
  "gh",
  "glab",
  "grok",
  "kiro-cli",
  "opencode",
  "pi",
  "tailscale",
  "cloudflared",
];
const SETTINGS_PAGES = [
  "general",
  "appearance",
  "chat",
  "diffs",
  "keybindings",
  "voice",
  "snap-shot",
  "providers",
  "threads",
  "browser",
  "devices",
  "scheduled-tasks",
  "projects",
  "source-control",
  "integrations",
  "worktrees",
  "connections",
  "access",
  "maintenance",
  "diagnostics",
  "storage",
  "tools",
  "secrets",
  "labs",
  "beta",
  "about",
  "archived",
  "open-source-licenses",
];
const REPLY = [
  "Read [the docs](https://docs.example.com/guide) first.",
  "",
  "![diagram](https://images.example.com/diagram.png)",
  "",
  "See https://github.com/pingdotgg/t3code/issues/1 too.",
].join("\n");

const step = (name: string) => process.stdout.write(`  ${name}\n`);

interface Entry {
  readonly kind: "guard" | "connect" | "dns" | "udp" | "spawn";
  readonly target?: string;
  readonly file?: string;
  readonly args?: string[];
}

const isLocalUrl = (url: string) =>
  /^(?:data|blob|about|chrome|devtools):/.test(url) ||
  /^(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/.test(url);

/** The guard must refuse and record each kind of outbound call, and leave loopback alone. */
async function proveGuard(directory: string) {
  const log = NodePath.join(directory, "proof.jsonl");
  const script = `
    const assert = require("node:assert");
    const dgram = require("node:dgram");
    const http = require("node:http");
    (async () => {
      await assert.rejects(fetch("http://192.0.2.1/"));
      await assert.rejects(fetch("https://example.com/"));
      await assert.rejects(require("node:dns/promises").lookup("example.com"), /egress refused/);
      await assert.rejects(require("node:dns/promises").resolve4("example.com"), /egress refused/);
      await new Promise((done) => {
        const socket = dgram.createSocket("udp4");
        socket.send("x", 53, "192.0.2.1", (error) => { assert.match(String(error), /egress refused/); socket.close(done); });
      });
      const server = http.createServer((request, response) => response.end("ok"));
      server.listen(0, "127.0.0.1", async () => {
        assert.equal(await (await fetch("http://localhost:" + server.address().port)).text(), "ok");
        server.close();
      });
    })();
  `;
  await NodeUtil.promisify(NodeChildProcess.execFile)(
    process.execPath,
    ["--import", GUARD, "-e", script],
    { env: { PATH: "/usr/bin:/bin", T3_EGRESS_LOG: log } },
  );
  const targets = (await readJsonLines<Entry>(log))
    .filter((entry) => entry.kind !== "guard")
    .map((entry) => `${entry.kind} ${entry.target}`);
  NodeAssert.deepEqual(targets, [
    "connect 192.0.2.1:80",
    "connect example.com:443",
    "dns lookup example.com",
    "dns resolve4 example.com",
    "udp 192.0.2.1",
  ]);
}

const sandbox = await makeSandbox("egress");
const egressLog = NodePath.join(sandbox.logs, "egress.jsonl");
const canaryLog = NodePath.join(sandbox.logs, "canary.log");
try {
  step("the guard fails on deliberate requests");
  await proveGuard(sandbox.logs);

  for (const name of CANARIES) {
    await writeExecutable(
      NodePath.join(sandbox.bin, name),
      `echo "${name} $*" >> '${canaryLog}'\nexit 1`,
    );
  }
  // A repository with a public remote, as a real workspace has.
  for (const args of [
    ["init", "--quiet"],
    ["remote", "add", "origin", "https://github.com/example/repository.git"],
  ]) {
    NodeChildProcess.execFileSync("git", args, {
      cwd: sandbox.workspace,
      env: { HOME: sandbox.home, PATH: "/usr/bin:/bin" },
    });
  }

  const env = hostEnvironment(sandbox, {
    T3_EGRESS_LOG: egressLog,
    T3_EGRESS_PROBE: "1",
    FAKE_AGY_REPLY: REPLY,
  });
  const server = await startServer(stage, sandbox, env, { execArgv: ["--import", GUARD] });
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    browser = await launchBrowser({ directory: sandbox.root });
    const { page } = browser;
    await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `addEventListener("securitypolicyviolation", (event) =>
        console.debug("csp-violation " + event.violatedDirective + " " + event.blockedURI));`,
    });
    const visit = async (path: string) => {
      await page.send("Page.navigate", { url: `${server.origin}${path}` });
      await page.waitFor(
        `${path} to render`,
        `document.readyState === "complete" && document.body.innerText.includes(${JSON.stringify(
          path.startsWith("/settings") ? "Archive" : "frosty-agy-rtl",
        )})`,
      );
      await sleep(1200);
    };

    step("a conversation whose reply has external links and images");
    await page.send("Page.navigate", { url: server.url() });
    await page.waitFor("the composer", `!!document.querySelector('[contenteditable="true"]')`);
    await page.click('[contenteditable="true"]');
    await page.type("Show me the docs.");
    await page.waitFor(
      "the send button",
      `document.querySelector('button[aria-label="Submit message"]')?.disabled === false`,
    );
    await page.press("Enter");
    await page.waitFor("the reply", `document.body.innerText.includes("the docs")`);
    await page.waitFor("the title", `document.body.innerText.includes("Fake agy title")`);
    await sleep(2000);
    const threadPath: string = await page.evaluate("location.pathname");

    step("T3's MCP server, started as agy would start it, under the same guard");
    const frames = await readJsonLines<{
      pid: number;
      message: { params?: { mcpServers?: McpServer[] } };
    }>(NodePath.join(sandbox.logs, "frames.jsonl"));
    const offered = frames.flatMap(({ pid, message }) =>
      (message.params?.mcpServers ?? []).map((entry) => ({ pid, entry })),
    );
    const t3 = offered.find(({ entry }) => entry.name === "t3-code");
    NodeAssert.ok(t3, "no session was offered T3's MCP server");
    const agy = (
      await readJsonLines<{ pid: number; env: Record<string, string> }>(
        NodePath.join(sandbox.logs, "invocations.jsonl"),
      )
    ).find(({ pid }) => pid === t3.pid)!;
    NodeAssert.ok((await listTools(t3.entry, agy.env, ["--import", GUARD])).length > 0);

    step("the preview browser refuses to download");
    await page.click('[aria-label="Toggle right panel"]');
    await page.click("button", "Browser");
    await page.waitFor(
      "the offline message",
      `document.body.innerText.includes("Downloading it is not available offline")`,
      60_000,
    );

    step("settings, provider registry, usage, pull request and issue pages");
    for (const name of SETTINGS_PAGES) await visit(`/settings/${name}`);
    await visit("/settings/providers");
    await page.click("button", "Refresh provider status");
    await page.click("button", "Add provider");
    await page.click("button", "Show more");
    await page.waitFor(
      "the registry to be unavailable",
      `document.body.innerText.includes("The ACP Registry is not available offline")`,
    );
    for (const path of ["/usage", "/pull-requests", "/issues", "/workflows", threadPath]) {
      await visit(path);
    }
    await sleep(3000);

    step("browser requests");
    const requests = new Map<string, string>();
    const failures = new Map<string, string>();
    const violations: string[] = [];
    const sockets: string[] = [];
    for (const { method, params } of page.events as Array<{ method: string; params: any }>) {
      if (method === "Network.requestWillBeSent") {
        requests.set(params.requestId, params.request.url);
      } else if (method === "Network.loadingFailed") {
        failures.set(params.requestId, params.blockedReason ?? params.errorText);
      } else if (method === "Network.webSocketCreated") {
        sockets.push(params.url);
      } else if (method === "Runtime.consoleAPICalled") {
        const text = String(params.args[0]?.value);
        if (text.startsWith("csp-violation ")) violations.push(text);
      }
    }
    const external = [...requests].filter(([, url]) => !isLocalUrl(url));
    NodeAssert.deepEqual(
      external.filter(([id]) => failures.get(id) !== "csp").map(([, url]) => url),
      [],
      "the page sent a request off the machine",
    );
    NodeAssert.deepEqual(
      sockets.filter((url) => !isLocalUrl(url)),
      [],
    );
    // The image in the reply was attempted, and it is the policy that stopped it.
    NodeAssert.ok(
      violations.some((text) => text.includes("images.example.com")),
      `no policy violation for the remote image: ${violations.join("; ")}`,
    );
    process.stdout.write(
      `    ${requests.size} requests, ${external.length} off-machine (all blocked by CSP), ${violations.length} CSP violations\n`,
    );
  } catch (error) {
    if (process.env.E2E_SHOTS) {
      await browser?.page.screenshot(NodePath.join(process.env.E2E_SHOTS, "egress-failure.png"));
    }
    throw error;
  } finally {
    await browser?.close();
    await server.stop();
  }

  step("server connections, lookups and programs");
  const entries = await readJsonLines<Entry>(egressLog);
  NodeAssert.ok(entries.some((entry) => entry.kind === "guard"));
  const outbound = entries
    .filter((entry) => entry.kind !== "guard" && entry.kind !== "spawn")
    .map((entry) => `${entry.kind} ${entry.target}`);
  // The deliberate request shows the guard was watching the server itself.
  NodeAssert.ok(outbound.includes(`connect ${PROBE}:80`), "the guard was not active in the server");
  // Upstream offers "open over SSH" to other devices: it resolves its own host name and looks for
  // sshd on its own addresses. Both stay on the machine; anything else does not.
  const ownName = `dns lookup ${NodeOS.hostname()}`;
  const ownSshd = new Set(
    Object.values(NodeOS.networkInterfaces()).flatMap((list) =>
      (list ?? []).map((address) => `connect ${address.address}:22`),
    ),
  );
  const self = outbound.filter((entry) => entry === ownName || ownSshd.has(entry));
  process.stdout.write(
    `    to this machine by name or interface address: ${new Set(self).size} distinct\n`,
  );
  NodeAssert.deepEqual(
    outbound.filter((entry) => !entry.includes(PROBE) && !self.includes(entry)),
    [],
    "the server tried to leave the machine",
  );

  const spawns = entries.filter((entry) => entry.kind === "spawn");
  const programs = new Map<string, Set<string>>();
  for (const { file = "", args = [] } of spawns) {
    const name = NodePath.basename(file);
    programs.set(name, (programs.get(name) ?? new Set()).add(args.join(" ")));
  }
  process.stdout.write(`    programs started: ${[...programs.keys()].sort().join(", ")}\n`);
  if (process.env.E2E_VERBOSE) {
    for (const [name, argumentLists] of programs) {
      for (const list of argumentLists) process.stdout.write(`      ${name} ${list}\n`);
    }
  }
  const networkGit = [...(programs.get("git") ?? [])].filter((args) =>
    /(?:^| )(?:clone|fetch|pull|push|ls-remote)(?: |$)/.test(args),
  );
  NodeAssert.deepEqual(networkGit, [], "git was asked to contact a remote");
  // `tailscale status` asks the local daemon. No disabled provider's CLI may run.
  const local = /^tailscale status --json$/;
  // Open by decision (plan.md item 3): the source control pages ask `gh` and `glab` whether they
  // are signed in, which contacts their host when a token exists. Listed, so a change is seen.
  const open =
    /^(?:gh|glab) (?:--version|auth status(?: --all| --json hosts)?|auth token --hostname \S+|config get .+)$/;
  const run = (await NodeFSP.readFile(canaryLog, "utf8").catch(() => ""))
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  NodeAssert.deepEqual(
    run.filter((line) => !local.test(line) && !open.test(line)),
    [],
    "a service CLI was run",
  );
  process.stdout.write(
    `    open (plan.md item 3): ${[...new Set(run.filter((line) => open.test(line)))].join("; ") || "none"}\n`,
  );
} finally {
  await sandbox.remove();
}
process.stdout.write("egress: pass\n");
