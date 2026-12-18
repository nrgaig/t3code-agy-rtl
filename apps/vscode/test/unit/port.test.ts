// oxlint-disable effecttsgo/node-builtin-import -- the extension host side bundles no Effect.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { choosePort, readSavedPort, savePort } from "../../src/port.ts";

describe("port", () => {
  let storage: string;
  beforeEach(async () => {
    storage = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vscode-port-"));
  });
  afterEach(async () => {
    await NodeFSP.rm(storage, { recursive: true, force: true });
  });

  it("reuses the saved port while it is free", async () => {
    const first = await choosePort(storage);
    expect(first.changed).toBe(false);
    await savePort(storage, first.port);
    expect(await choosePort(storage)).toEqual({ port: first.port, changed: false });
  });

  it("picks another port when the saved one is taken, without replacing the saved one", async () => {
    const holder = NodeNet.createServer();
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
    const taken = (holder.address() as NodeNet.AddressInfo).port;
    await savePort(storage, taken);
    const chosen = await choosePort(storage, 0);
    holder.close();
    expect(chosen.changed).toBe(true);
    expect(chosen.port).not.toBe(taken);
    expect(await readSavedPort(storage)).toBe(taken);
  });
});
