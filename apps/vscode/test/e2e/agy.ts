// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- test harness, plain Node.
// `agy` runs as upstream's local ACP command, in the extension host's environment
// (quickstart §2, row agy.ts).
//   node apps/vscode/test/e2e/agy.ts --stage <darwin stage dir>
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { launchBrowser, until } from "./cdp.mjs";
import {
  hostEnvironment,
  listTools,
  makeSandbox,
  type McpServer,
  readJsonLines,
  type Sandbox,
  stageArgument,
  startServer,
} from "./harness.ts";

const stage = await stageArgument();

const COMPOSER = '[contenteditable="true"]';
const SEND = 'button[aria-label="Submit message"]';
const PROFILE_DIRECTORY = "/opt/added-by-the-login-shell";
// What `/bin/sh` exports itself, the process-scope launcher adds, and macOS adds to any process.
const RESIDUE = new Set([
  "PWD",
  "SHLVL",
  "_",
  "XDG_RUNTIME_DIR",
  ...(process.platform === "darwin" ? ["__CF_USER_TEXT_ENCODING"] : []),
]);
// What upstream itself adds for an agent: the probe marker and the per-session MCP variables.
const UPSTREAM = new Set([
  "MISE_OFFLINE",
  "T3CODE_THREAD_ID",
  "T3_ACP_MCP_ENDPOINT",
  "T3_ACP_MCP_AUTHORIZATION",
  "T3_ACP_MCP_NODE",
  "T3_ACP_MCP_ENTRYPOINT",
]);

interface Invocation {
  readonly pid: number;
  readonly argv: string[];
  readonly env: Record<string, string>;
}
interface Frame {
  readonly pid: number;
  readonly direction: "in" | "out";
  readonly message: { readonly method?: string; readonly params?: any };
}

const step = (name: string) => process.stdout.write(`  ${name}\n`);

async function withApp(
  sandbox: Sandbox,
  env: Record<string, string>,
  body: (app: {
    page: Awaited<ReturnType<typeof launchBrowser>>["page"];
    server: Awaited<ReturnType<typeof startServer>>;
  }) => Promise<void>,
) {
  const server = await startServer(stage, sandbox, env);
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    browser = await launchBrowser({ directory: sandbox.root });
    const { page } = browser;
    await page.send("Page.navigate", { url: server.url() });
    await page.waitFor("the composer", `!!document.querySelector('${COMPOSER}')`, 60_000);
    try {
      await body({ page, server });
    } catch (error) {
      if (process.env.E2E_SHOTS) {
        await page.screenshot(NodePath.join(process.env.E2E_SHOTS, "agy-failure.png"));
      }
      throw error;
    }
  } finally {
    await browser?.close();
    await server.stop();
  }
}

type Page = Awaited<ReturnType<typeof launchBrowser>>["page"];

async function sendMessage(page: Page, text: string) {
  await page.click(COMPOSER);
  await page.type(text);
  await page.waitFor(
    "the typed text",
    `document.querySelector('${COMPOSER}').innerText.includes(${JSON.stringify(text)})`,
  );
  // Enabled once the environment is connected and a model is selected.
  await page.waitFor("the send button", `document.querySelector('${SEND}')?.disabled === false`);
  await page.press("Enter");
  await page.waitFor(
    "the message to leave the composer",
    `!document.querySelector('${COMPOSER}').innerText.includes(${JSON.stringify(text)})`,
  );
}

const openProviders = async (page: Page, origin: string) => {
  await page.send("Page.navigate", { url: `${origin}/settings/providers` });
  await page.waitFor(
    "the providers page",
    `!!document.querySelector('[aria-label="Select Antigravity"]')`,
  );
};

const signInControls = (page: Page) =>
  page.evaluate(
    `[...document.querySelectorAll("button")].filter((button) => button.checkVisibility())
      .map((button) => button.innerText.trim()).filter((label) => /^(sign (in|out)|log (in|out))$/i.test(label))`,
  );

async function selectAntigravity(page: Page, origin: string) {
  await openProviders(page, origin);
  await page.click('[aria-label="Select Antigravity"]');
}

function checkInvocations(invocations: Invocation[], host: Record<string, string>) {
  NodeAssert.ok(invocations.length > 0, "agy was never started");
  for (const { argv, env } of invocations) {
    NodeAssert.deepEqual(argv, ["acp", "--process-per-session", "--disable-telemetry"]);
    const names = new Set([...Object.keys(env), ...Object.keys(host)]);
    const changed = [...names].filter(
      (name) => !RESIDUE.has(name) && !UPSTREAM.has(name) && env[name] !== host[name],
    );
    NodeAssert.deepEqual(
      Object.fromEntries(changed.map((name) => [name, { host: host[name], agy: env[name] }])),
      {},
      "agy's environment differs from the host's",
    );
  }
}

const promptText = (frame: Frame): string =>
  (frame.message.params.prompt as Array<{ text?: string }>).map((block) => block.text).join("");

const received = async (sandbox: Sandbox, method: string) =>
  (await readJsonLines<Frame>(NodePath.join(sandbox.logs, "frames.jsonl"))).filter(
    (frame) => frame.direction === "in" && frame.message.method === method,
  );

/** Sign-in requests: `auth/login` in ACP v2, `authenticate` before it. */
const logins = async (sandbox: Sandbox) => [
  ...(await received(sandbox, "auth/login")),
  ...(await received(sandbox, "authenticate")),
];

/** The conversation's prompt and the MCP servers its `agy` process got with `session/new`. */
async function conversation(sandbox: Sandbox, typed: string) {
  const prompt = await until("the conversation's prompt", async () =>
    (await received(sandbox, "session/prompt")).find((frame) =>
      promptText(frame).includes("<t3_code_instructions>"),
    ),
  );
  NodeAssert.ok(promptText(prompt).includes(typed), "the first turn lacks the typed text");
  const sessions = (await received(sandbox, "session/new")).filter(({ pid }) => pid === prompt.pid);
  const servers: McpServer[] = sessions.at(-1)!.message.params.mcpServers;
  return { pid: prompt.pid, servers };
}

async function stockSession() {
  const sandbox = await makeSandbox("agy");
  // A login shell that adds to PATH: the server reads it back into its own environment.
  await NodeFSP.writeFile(
    NodePath.join(sandbox.home, ".profile"),
    `export PATH="${PROFILE_DIRECTORY}:$PATH"\n`,
  );
  const env = hostEnvironment(sandbox);
  const invocationsFile = NodePath.join(sandbox.logs, "invocations.jsonl");
  const framesFile = NodePath.join(sandbox.logs, "frames.jsonl");
  const settingsFile = NodePath.join(sandbox.storage, "t3/userdata/settings.json");
  const settings = async () => JSON.parse(await NodeFSP.readFile(settingsFile, "utf8"));
  const invocations = () => readJsonLines<Invocation>(invocationsFile);
  const typed = "Please say hello from the end-to-end test.";

  try {
    await withApp(sandbox, env, async ({ page, server }) => {
      step("an agent that advertises no sign-in method gets no sign-in button");
      await selectAntigravity(page, server.origin);
      await page.waitFor(
        "the external sign-in note",
        `document.body.innerText.includes("No in-app sign-in advertised")`,
      );
      NodeAssert.deepEqual(await signInControls(page), []);
      // Refreshing is what makes the server re-read the login shell.
      await page.click("button", "Refresh provider status");
      await page.send("Page.navigate", { url: server.origin });
      await page.waitFor("the composer", `!!document.querySelector('${COMPOSER}')`);

      step("a turn and a generated title");
      await sendMessage(page, typed);
      await page.waitFor("the reply", `document.body.innerText.includes("Hello from fake agy.")`);
      await page.waitFor("the title", `document.body.innerText.includes("Fake agy title")`);

      step("T3's MCP server is offered, and starts with agy's environment");
      const { pid, servers } = await conversation(sandbox, typed);
      const t3 = servers.find((entry) => entry.name === "t3-code");
      NodeAssert.ok(t3, "session/new offered no T3 MCP server");
      NodeAssert.equal(t3.args.at(-1), "acp-mcp-bridge");
      const session = (await invocations()).find((invocation) => invocation.pid === pid)!;
      const tools = await listTools(t3, session.env);
      NodeAssert.ok(tools.length > 0, "T3's MCP server listed no tools");
      process.stdout.write(
        `    ${tools.length} tools, for example ${tools.slice(0, 3).join(", ")}\n`,
      );

      step("enabling another provider");
      await openProviders(page, server.origin);
      await page.click('[role="switch"][aria-label="Enable Codex"]');
      await until("Codex to be enabled on disk", async () => {
        const { providerInstances } = await settings();
        return providerInstances.codex.enabled === true;
      });
    });

    step("argv, environment and frames");
    checkInvocations(await invocations(), env);
    NodeAssert.deepEqual(await logins(sandbox), []);

    step("a restart keeps changed settings and passes the user's MCP server and variable");
    const changed = await settings();
    changed.providerInstances.antigravity.environment = [
      { name: "SET_BY_USER", value: "for agy", sensitive: false },
    ];
    changed.mcpServers = {
      "e2e-notes": { transport: { type: "stdio", command: "/usr/bin/true" } },
    };
    await NodeFSP.writeFile(settingsFile, JSON.stringify(changed));
    await NodeFSP.rm(invocationsFile);
    await NodeFSP.rm(framesFile);
    await withApp(sandbox, env, async ({ page, server }) => {
      await openProviders(page, server.origin);
      await page.waitFor(
        "Codex to stay enabled",
        `document.querySelector('[role="switch"][aria-label="Enable Codex"]')?.getAttribute("aria-checked") === "true"`,
      );
      await page.click("button", "Refresh provider status");
      await page.send("Page.navigate", { url: server.origin });
      await page.waitFor("the composer", `!!document.querySelector('${COMPOSER}')`);
      await sendMessage(page, "Second launch.");
      const { servers } = await conversation(sandbox, "Second launch.");
      NodeAssert.deepEqual(servers.map((entry) => entry.name).toSorted(), ["e2e-notes", "t3-code"]);
    });
    const kept = await settings();
    NodeAssert.equal(kept.providerInstances.codex.enabled, true);
    NodeAssert.equal(kept.defaultModelSelection.instanceId, "antigravity");
    checkInvocations(await invocations(), { ...env, SET_BY_USER: "for agy" });
  } finally {
    await sandbox.remove();
  }
}

async function authRequired() {
  const sandbox = await makeSandbox("agy-auth");
  const env = hostEnvironment(sandbox, {
    T3_ACP_REQUIRE_AUTH: "1",
    T3_ACP_AUTH_METHOD_ID: "mock-login",
  });
  try {
    await withApp(sandbox, env, async ({ page, server }) => {
      step("agy asks for authentication: the session authenticates and answers");
      await sendMessage(page, "Hello?");
      await page.waitFor(
        "the reply",
        `document.body.innerText.includes("Hello from fake agy.")`,
        60_000,
      );
      const authentications = await logins(sandbox);
      NodeAssert.ok(authentications.length > 0, "agy was never authenticated");
      for (const { message } of authentications) {
        NodeAssert.equal(message.params.methodId, "mock-login");
      }

      step("settings offer sign-in for the advertised method");
      await selectAntigravity(page, server.origin);
      await page.waitFor(
        "the sign-in button",
        // It shows before the method discovery that enables it has finished.
        `[...document.querySelectorAll("button")].some((button) =>
          !button.disabled && /^sign in$/i.test(button.innerText.trim()))`,
      );
      await page.click("button", "Sign in");
      await page.waitFor("the signed-in note", `document.body.innerText.includes("Signed in.")`);
    });
    checkInvocations(
      await readJsonLines<Invocation>(NodePath.join(sandbox.logs, "invocations.jsonl")),
      env,
    );
  } finally {
    await sandbox.remove();
  }
}

await stockSession();
await authRequired();
process.stdout.write("agy: pass\n");
