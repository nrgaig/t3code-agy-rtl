// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- the extension host side bundles no Effect.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

const portFile = (storageDir: string) => NodePath.join(storageDir, "port");

/** Listens briefly on loopback and returns the bound port, or undefined if it is taken. */
const probePort = (port: number) =>
  new Promise<number | undefined>((resolve) => {
    const server = NodeNet.createServer();
    server.once("error", () => resolve(undefined));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" ? address?.port : undefined));
    });
  });

export async function readSavedPort(storageDir: string): Promise<number | undefined> {
  const text = await NodeFSP.readFile(portFile(storageDir), "utf8").catch(() => "");
  const port = Number(text.trim());
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined;
}

/**
 * The saved port, because a new origin empties the web app's local storage.
 * `changed` means a saved port was taken and another one was picked.
 */
export async function choosePort(storageDir: string, waitMs = 2000) {
  const saved = await readSavedPort(storageDir);
  if (saved !== undefined) {
    // A server that is still shutting down (window reload) frees it shortly.
    const deadline = Date.now() + waitMs;
    do {
      if ((await probePort(saved)) !== undefined) return { port: saved, changed: false };
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
  }
  const port = await probePort(0);
  if (port === undefined) throw new Error("No free port on 127.0.0.1.");
  return { port, changed: saved !== undefined };
}

// Called only once the server is ready: a second window must not replace the first one's port.
export async function savePort(storageDir: string, port: number): Promise<void> {
  await NodeFSP.mkdir(storageDir, { recursive: true });
  await NodeFSP.writeFile(portFile(storageDir), `${port}\n`);
}
