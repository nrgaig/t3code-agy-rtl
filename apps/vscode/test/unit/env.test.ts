import { describe, expect, it } from "vite-plus/test";

import { buildServerEnv } from "../../src/env.ts";

// The server's side of contracts §5: what an `agy` spawn gets back.
function restore(serverEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...serverEnv };
  const original: Record<string, string | null> = JSON.parse(env.T3CODE_HOST_ENV_RESTORE!);
  for (const [key, value] of Object.entries(original)) {
    if (value === null) delete env[key];
    else env[key] = value;
  }
  delete env.T3CODE_HOST_ENV_RESTORE;
  return env;
}

describe("buildServerEnv", () => {
  const hostEnv = {
    PATH: "/usr/bin",
    ELECTRON_RUN_AS_NODE: "",
    DO_NOT_TRACK: "0",
    T3CODE_HOME: "/home/me/.t3",
    T3CODE_AIRGAP: "0",
    VITE_HTTP_URL: "http://example.invalid",
  };

  it("overrides the user's T3 variables and can restore the host environment exactly", () => {
    const serverEnv = buildServerEnv(hostEnv);
    expect(serverEnv).toMatchObject({
      PATH: "/usr/bin",
      ELECTRON_RUN_AS_NODE: "1",
      T3CODE_AIRGAP: "1",
      T3CODE_EMBED_FRAME_ANCESTORS: "vscode-webview: vscode-file:",
    });
    expect(serverEnv.T3CODE_HOME).toBeUndefined();
    expect(serverEnv.VITE_HTTP_URL).toBeUndefined();
    expect(restore(serverEnv)).toEqual(hostEnv);
  });

  it("restores what the server itself rewrites after it starts", () => {
    const serverEnv = buildServerEnv(hostEnv);
    serverEnv.PATH = "/opt/from-login-shell:/usr/bin";
    serverEnv.NoDefaultCurrentDirectoryInExePath = "1";
    expect(restore(serverEnv)).toEqual(hostEnv);
  });
});
