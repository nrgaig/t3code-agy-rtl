// oxlint-disable effecttsgo/node-builtin-import -- the extension host side bundles no Effect.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

// `effect` only resolves from a workspace package, and apps/vscode is not one.
import * as Schema from "../../../../packages/contracts/node_modules/effect/dist/Schema.js";
import { ServerSettings } from "../../../../packages/contracts/src/settings.ts";
import { seedSettings } from "../../src/seed.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);

describe("seedSettings", () => {
  let storage: string;
  let file: string;
  beforeEach(async () => {
    storage = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vscode-seed-"));
    file = NodePath.join(storage, "t3", "userdata", "settings.json");
  });
  afterEach(async () => {
    await NodeFSP.rm(storage, { recursive: true, force: true });
  });

  it("writes settings the server decodes as a local agy acp", async () => {
    await seedSettings(storage);
    const settings = decodeSettings(JSON.parse(await NodeFSP.readFile(file, "utf8")));
    const instances = new Map(Object.entries(settings.providerInstances));
    expect(instances.get("antigravity")).toMatchObject({
      driver: "acpRegistry",
      enabled: true,
      config: {
        source: "local",
        commandPath: "agy",
        commandArgs: ["acp", "--process-per-session", "--disable-telemetry"],
      },
    });
    expect(instances.get("codex")?.enabled).toBe(false);
    expect(instances.get("claudeAgent")?.enabled).toBe(false);
    expect(settings.textGenerationModelSelection.instanceId).toBe("antigravity");
    expect(settings.enableProviderUpdateChecks).toBe(false);
    expect(await NodeFSP.readdir(NodePath.dirname(file))).toEqual(["settings.json"]);
  });

  it("leaves an existing file alone", async () => {
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
    await NodeFSP.writeFile(file, "{}");
    await seedSettings(storage);
    expect(await NodeFSP.readFile(file, "utf8")).toBe("{}");
  });
});
