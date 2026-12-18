// Stands in for `agy acp`: records how it was started and every frame, and proxies to upstream's
// ACP mock agent. Prompts are answered here, because the mock ends a turn before it replies.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

const MOCK = NodeURL.fileURLToPath(
  new URL("../../../server/scripts/acp-mock-agent.ts", import.meta.url),
);
const logDir = process.env.FAKE_AGY_LOG;
const record = (file, value) => {
  if (logDir)
    NodeFS.appendFileSync(NodePath.join(logDir, file), `${JSON.stringify(value)}\n`, "utf8");
};

record("invocations.jsonl", {
  pid: process.pid,
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  env: process.env,
});

const mock = NodeChildProcess.spawn(process.execPath, [MOCK], {
  stdio: ["pipe", "pipe", "inherit"],
});
mock.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => mock.kill(signal));

const send = (message) => {
  record("frames.jsonl", { pid: process.pid, direction: "out", message });
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

// The text-generation sessions run in their own temporary folder.
const textSessions = new Set();
const newSessionRequests = new Map();
let turn = 0;

const replyText = (sessionId) => {
  if (textSessions.has(sessionId)) {
    return JSON.stringify({
      title: process.env.FAKE_AGY_TITLE ?? "Fake agy title",
      needsRefinement: false,
    });
  }
  return process.env.FAKE_AGY_REPLY ?? "Hello from fake agy.";
};

function answerPrompt({ id, params }) {
  const { sessionId, prompt } = params;
  turn += 1;
  const update = (value) =>
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
  const messageId = `fake-prompt-${process.pid}-${turn}`;
  send({ jsonrpc: "2.0", id, result: { messageId } });
  update({ sessionUpdate: "user_message", messageId, content: prompt });
  update({ sessionUpdate: "state_update", state: "running" });
  if (process.env.FAKE_AGY_TOOL && !textSessions.has(sessionId)) {
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: `fake-tool-${turn}`,
      title: process.env.FAKE_AGY_TOOL,
      kind: "other",
      status: "completed",
    });
  }
  update({
    sessionUpdate: "agent_message_chunk",
    messageId: `fake-reply-${process.pid}-${turn}`,
    content: { type: "text", text: replyText(sessionId) },
  });
  update({ sessionUpdate: "usage_update", used: 1200, size: 1_000_000 });
  update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
}

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    mock.stdin.write(`${line}\n`);
    return;
  }
  record("frames.jsonl", { pid: process.pid, direction: "in", message });
  if (message.method === "session/new" && message.params?.cwd?.includes("t3-acp-text-")) {
    newSessionRequests.set(message.id, true);
  }
  if (message.method === "session/prompt") answerPrompt(message);
  else mock.stdin.write(`${line}\n`);
});
process.stdin.on("end", () => mock.stdin.end());

NodeReadline.createInterface({ input: mock.stdout }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (newSessionRequests.delete(message.id) && message.result?.sessionId) {
    textSessions.add(message.result.sessionId);
  }
  record("frames.jsonl", { pid: process.pid, direction: "out", message });
  process.stdout.write(`${line}\n`);
});
