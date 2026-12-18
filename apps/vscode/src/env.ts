const SERVER_VARIABLES = {
  ELECTRON_RUN_AS_NODE: "1",
  T3CODE_EMBED_FRAME_ANCESTORS: "vscode-webview: vscode-file:",
  T3CODE_AIRGAP: "1",
  T3CODE_TELEMETRY_ENABLED: "false",
  DO_NOT_TRACK: "1",
  OTEL_SDK_DISABLED: "true",
};

// The server and its bundled SDKs rewrite these after it starts (login-shell PATH probe, …).
const REWRITTEN_BY_SERVER = [
  "PATH",
  "HOME",
  "JAVA_HOME",
  "__MISE_DIFF",
  "FNM_MULTISHELL_PATH",
  "NoDefaultCurrentDirectoryInExePath",
  "TRANSCRIBE_LIBRARY",
  "T3CODE_FEATURE_FLAGS",
];

/**
 * The server's environment. `T3CODE_HOST_ENV_RESTORE` records every variable
 * changed here or later by the server (null when it was unset), so the server
 * can give `agy` the extension host's environment back.
 */
export function buildServerEnv(hostEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...hostEnv };
  const restore: Record<string, string | null> = {};
  for (const key of REWRITTEN_BY_SERVER) restore[key] = hostEnv[key] ?? null;
  for (const key of Object.keys(env)) {
    if (!/^(T3CODE_|VITE_)/.test(key)) continue;
    restore[key] = hostEnv[key] ?? null;
    delete env[key];
  }
  for (const [key, value] of Object.entries(SERVER_VARIABLES)) {
    restore[key] = hostEnv[key] ?? null;
    env[key] = value;
  }
  env.T3CODE_HOST_ENV_RESTORE = JSON.stringify(restore);
  return env;
}
