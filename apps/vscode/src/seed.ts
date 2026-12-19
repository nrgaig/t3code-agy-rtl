// oxlint-disable effecttsgo/node-builtin-import -- the extension host side bundles no Effect.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

// The id `antigravity` replaces the built-in driver's default instance, so its
// installer and sign-in UI do not appear. Other drivers are off by default.
export const SEEDED_SETTINGS = {
  providerInstances: {
    antigravity: {
      driver: "acpRegistry",
      displayName: "Antigravity",
      enabled: true,
      config: {
        source: "local",
        commandPath: "agy",
        commandArgs: ["acp", "--process-per-session", "--disable-telemetry"],
      },
    },
    codex: { driver: "codex", enabled: false },
    claudeAgent: { driver: "claudeAgent", enabled: false },
  },
  defaultModelSelection: { instanceId: "antigravity", model: "default" },
  textGenerationModelSelection: { instanceId: "antigravity", model: "default" },
  enableProviderUpdateChecks: false,
  enableAgentBrowserAccess: false,
  automaticGitFetchInterval: 0,
};

/** Writes the first-run settings. An existing file is the user's and is left alone. */
export async function seedSettings(storageDir: string): Promise<void> {
  const file = NodePath.join(storageDir, "t3", "userdata", "settings.json");
  const exists = await NodeFSP.stat(file).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  if (exists) return;
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await NodeFSP.writeFile(temporary, `${JSON.stringify(SEEDED_SETTINGS, null, 2)}\n`);
  await NodeFSP.rename(temporary, file);
}
