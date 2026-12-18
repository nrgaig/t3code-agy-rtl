// The in-container half of linux-smoke.sh: boot the unpacked extension's server, run a command in
// a terminal and search for a file, over the same websocket the app uses.
//   node linux-smoke.mjs <unpacked extension directory>
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { launchServer } from "../../src/launcher.ts";

const extension = NodePath.resolve(process.argv[2]);
const root = await NodeFSP.realpath(
  await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "frosty-smoke-")),
);
const workspace = NodePath.join(root, "workspace");
await NodeFSP.mkdir(workspace);
await NodeFSP.mkdir(NodePath.join(root, "home"));
await NodeFSP.writeFile(NodePath.join(workspace, "smoke-notes.txt"), "smoke\n");

const server = launchServer({
  serverEntry: NodePath.join(extension, "server/dist/bin.mjs"),
  storageDir: NodePath.join(root, "storage"),
  workspaceDir: workspace,
  hostEnv: { HOME: NodePath.join(root, "home"), PATH: "/usr/bin:/bin", SHELL: "/bin/sh" },
});

/** A minimal client for the server's JSON RPC websocket. */
async function connect(origin, cookie) {
  const socket = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2`, {
    headers: { cookie, origin },
  });
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("The websocket did not open"));
  });
  const listeners = new Map();
  let lastId = 0;
  socket.onmessage = ({ data }) => {
    for (const message of [JSON.parse(data)].flat()) {
      if (message._tag === "Ping") socket.send(JSON.stringify({ _tag: "Pong" }));
      listeners.get(message.requestId)?.(message);
    }
  };
  /** Resolves with the result, or with the first streamed value `accept` is satisfied by. */
  const call = (tag, payload, accept) =>
    new Promise((resolve, reject) => {
      const id = String(++lastId);
      const timer = setTimeout(() => reject(new Error(`${tag} timed out`)), 30_000);
      const settle = (finish, value) => {
        clearTimeout(timer);
        listeners.delete(id);
        finish(value);
      };
      listeners.set(id, (message) => {
        if (message._tag === "Chunk") {
          socket.send(JSON.stringify({ _tag: "Ack", requestId: id }));
          if (message.values.some((value) => accept(value))) settle(resolve);
        } else if (message._tag === "Exit") {
          if (message.exit._tag === "Success") settle(resolve, message.exit.value);
          else settle(reject, new Error(`${tag}: ${JSON.stringify(message.exit.cause)}`));
        }
      });
      socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
    });
  return { call, close: () => socket.close() };
}

try {
  const result = await server.result;
  NodeAssert.equal(result.kind, "ready", JSON.stringify(result));
  const origin = `http://127.0.0.1:${result.port}`;
  const session = await fetch(`${origin}/api/auth/browser-session`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ credential: result.token() }),
  });
  NodeAssert.equal(session.status, 200, await session.text());
  const cookie = session.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const rpc = await connect(origin, cookie);
  process.stdout.write("  server booted\n");

  const terminal = { threadId: "smoke", terminalId: "smoke" };
  await rpc.call("terminal.open", { ...terminal, cwd: workspace, cols: 80, rows: 24 });
  const readUntil = (expected) => {
    let output = "";
    return rpc.call("terminal.attach", terminal, (event) => {
      output += event.snapshot?.history ?? event.data ?? "";
      return output.includes(expected);
    });
  };
  // Typed only once the shell has printed its prompt, as a person would.
  await readUntil("$");
  await rpc.call("terminal.write", { ...terminal, data: "echo smoke-$((6*7))\r" });
  await readUntil("smoke-42");
  process.stdout.write("  terminal ran a command\n");

  const found = await rpc.call("projects.searchEntries", {
    cwd: workspace,
    query: "smoke-notes",
    limit: 10,
  });
  NodeAssert.ok(
    found.entries.some((entry) => entry.path === "smoke-notes.txt"),
    JSON.stringify(found),
  );
  process.stdout.write("  file search found the file\n");
  rpc.close();
} catch (error) {
  const log = await NodeFSP.readFile(NodePath.join(root, "storage/server.log"), "utf8").catch(
    () => "",
  );
  process.stderr.write(log.slice(-4000));
  throw error;
} finally {
  await server.stop();
  await NodeFSP.rm(root, { recursive: true, force: true });
}
