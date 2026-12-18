# T3 Code → VS Code extension, Antigravity-first, air-gapped: investigation report

> **Superseded (2026-12-17).** This file describes an earlier design (cloud sign-in managed by the
> product, older base commit). The current rules are in `.specify/memory/constitution.md` and
> `specs/`. Do not implement from this file.

Repo: `/workspaces/t3code-agy-rtl` (origin `github.com/nrgaig/t3code-agy-rtl`, HEAD `3afb99af90`, server/web version `0.1.15`).
Scope: read-only investigation. Nothing was installed or built, no server was run, and `~/.t3` was not touched. `node_modules` is **not** installed in this checkout, so I could not inspect native package internals such as node-pty prebuilds.

Legend: **[V]** = verified by reading the code or docs at the cited `file:line`. **[I]** = inference or recommendation that needs a check during implementation.

---

## TL;DR

1. **The server can already be embedded.** Desktop launches `apps/server/dist/bin.mjs` as a child process with `ELECTRON_RUN_AS_NODE=1` and passes a JSON `DesktopBackendBootstrap` on fd 3 (port, host, `t3Home`, bootstrap token). The server shuts itself down if its parent dies. A VS Code extension can use the same contract unchanged. **[V]**
2. **The web UI can't be embedded in a VS Code webview without patches.**
   - The server sends `frame-ancestors 'none'` + `X-Frame-Options: DENY` on every HTML page (`apps/server/src/http.ts:885-888`). **[V]**
   - Browser sessions use `SameSite=Lax` cookies (`apps/server/src/auth/http.ts:220-225`). These won't be set or sent inside a cross-site iframe. **[V for the code; I for Chromium behaviour]**
   - If you load the bundle directly in the webview, its origin is `vscode-webview://`. The web app throws on that protocol (`apps/web/src/environments/primary/target.ts`), its Workers break, and it expects `window.desktopBridge`. **[V for the code]**
   - Smallest fix: about 3 small web patches that add an "embedded bearer token" mode, plus one env-gated server header change (section A5).
3. **Antigravity is not a Google API client.** T3 spawns Google's closed-source `agy` CLI in ACP mode (`agy acp --gemini-dir <profile> --app-data-dir antigravity-acp`, `apps/server/src/provider/antigravityAuthSupport.ts:575-602`). All model traffic, endpoints and auth live inside `agy`. T3 only chooses the auth method, writes `{auth:{type}, gcp:{project,location}}` to the profile's `settings.json`, and controls the child's environment. **[V]**
4. **Vertex AI / ADC is partly supported already.**
   - The sign-in method `agent-platform` ("Agent Platform (Vertex AI)") takes a GCP project and location, and uses Application Default Credentials (ADC) when no API key is set (`packages/contracts/src/settings.ts:911-999`). **[V]**
   - **But T3 strips `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_GENAI_USE_VERTEXAI` and similar from the child's environment**, even when you set them on the instance (`antigravityAuthSupport.ts:62-81`). Service-account key files therefore need a small patch. **[V]**
   - Custom base URLs or private endpoints depend entirely on what `agy` supports. **Unknown**; T3 has no setting for it.
5. **Antigravity is off by default; Codex and Claude are on by default.**
   - Antigravity is in `DEFAULT_DISABLED_PROVIDER_DRIVERS` (`packages/contracts/src/settings.ts:1976-1980`), and its `enabled` decoding default is `false` (`settings.ts:928-930`). **[V]**
   - `codex` and `claudeAgent` are default-enabled (`settings.ts:1982-1984`). **[V]**
   - The default selection is the first healthy instance in `BUILT_IN_DRIVERS` order (`apps/server/src/provider/builtInDrivers.ts:31-42`), where Codex comes first. **[V]**
   - **No code change is needed to make Antigravity the default.** Seed `settings.json` in the extension's isolated base dir and/or deploy a managed policy with `limits.providers.allowedDrivers: ["antigravity"]`.
6. **Air-gap blockers are mostly behind existing switches:**
   - `T3CODE_TELEMETRY_ENABLED=false` / `DO_NOT_TRACK=1`.
   - `enableProviderUpdateChecks: false`, which covers both the model-manifest and agy-manifest fetches.
   - Building without `.env`, so T3 Connect, Clerk and the relay aren't compiled in.
   - Pre-installing `agy` and setting `binaryPath`.

   The remaining online paths are on demand (ACP registry, LiteLLM prices, npm release check, preview browser download, speech models, favicons). Section C has the full table.

---

## A. Architecture for embedding

### A1. How the server starts

**Entrypoints** **[V]**

- `apps/server/package.json`: package name `t3`, `"bin": {"t3": "./dist/bin.mjs"}`, `"start": "node dist/bin.mjs"`, `engines.node: "^22.16 || ^23.11 || >=24.10"`. The repo root `package.json` pins `engines.node: 26.14.0` for development and builds.
- `apps/server/src/bin.ts`: launcher. It sets `/proc/self/comm=t3` on Linux. When running as a Node SEA (single executable application), it loads the CLI from embedded assets (`loadCliMain`).
- `apps/server/src/binMain.ts`, `runCliCommand()`:
  - Fast paths for hidden subcommands: `acp-mcp-bridge`, `acp-mcp-call` (spawned by ACP agents such as Antigravity per session or tool call), `__document-text`, `__speech-worker`, `__cursor-sdk-worker`, `__shell-open`, `__peer-name-lookup`.
  - Everything else goes to `binCli.ts` → `runCli()`.
- `apps/server/src/cli/server.ts`:
  - Default command `t3 [path]` / `t3 start`: opens a browser and auto-bootstraps a project from cwd.
  - `t3 serve`: headless, prints pairing details, never bootstraps a project.
  - `runServerCommand` (lines 25-51) dynamically imports `../server.ts` and runs `runServer` with the resolved `ServerConfig`.
  - **When `mode === "desktop"` and a `desktopBootstrapToken` is present, the run is wrapped in `stopOnLauncherLoss`** (`cli/server.ts:49`, `apps/server/src/launcherWatch.ts`). This polls `process.ppid` every 2 s and shuts the server down when the parent changes. It is skipped on Windows and when the parent PID is ≤ 1.

**Flags and env vars** (`apps/server/src/cli/config.ts:34-178`) **[V]**

| Flag                                          | Env                                                             | Notes                                                                                                                                                                                                                                             |
| --------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--mode web\|desktop`                         | `T3CODE_MODE`                                                   | Default `web`. `desktop` means: no browser, host `127.0.0.1`, fixed port 3773 unless given, auth policy `desktop-managed-local` (only the `desktop-bootstrap` credential is accepted). See `apps/server/src/auth/EnvironmentAuthPolicy.ts:22-43`. |
| `--port`                                      | `T3CODE_PORT`                                                   | Default `ServerConfig.DEFAULT_PORT = 3773` (`apps/server/src/config.ts:30`). Web mode auto-selects a free port starting at 3773; desktop mode uses 3773 as is.                                                                                    |
| `--host`                                      | `T3CODE_HOST`                                                   | `localhost` is normalised to `127.0.0.1`.                                                                                                                                                                                                         |
| `--base-dir`                                  | `T3CODE_HOME`                                                   | Data directory. Default `~/.t3` (`apps/server/src/os-jank.ts:302-308`).                                                                                                                                                                           |
| `--no-browser`                                | `T3CODE_NO_BROWSER`                                             |                                                                                                                                                                                                                                                   |
| `--bootstrap-fd N`                            | `T3CODE_BOOTSTRAP_FD`                                           | Reads a one-line JSON `DesktopBackendBootstrap` from fd N (`apps/server/src/bootstrap.ts:74`).                                                                                                                                                    |
| `--auto-bootstrap-project-from-cwd`           | `T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD`                        |                                                                                                                                                                                                                                                   |
| `--lan`                                       | `T3CODE_LAN`                                                    |                                                                                                                                                                                                                                                   |
| `--tailscale-serve`, `--tailscale-serve-port` | `T3CODE_TAILSCALE_SERVE*`                                       |                                                                                                                                                                                                                                                   |
| `--dev-url`                                   | `VITE_DEV_SERVER_URL`                                           | Development only.                                                                                                                                                                                                                                 |
| —                                             | `T3CODE_LOG_LEVEL`, `T3CODE_TRACE_*`, `T3CODE_OTLP_*`, `OTEL_*` | Logging, tracing and OpenTelemetry export.                                                                                                                                                                                                        |
| —                                             | `T3CODE_DEV_AUTH_TOKEN`                                         | Development only.                                                                                                                                                                                                                                 |

**Bootstrap envelope** (`packages/contracts/src/desktopBootstrap.ts:10-36`) **[V]**

```ts
{ mode: "desktop", noBrowser: boolean, port: number, t3Home?: string, host: string,
  desktopBootstrapToken: string, desktopBootstrapSecret?: string, desktopReadinessSecret?: string,
  shellEnvironmentPrepared?: boolean, tailscaleServeEnabled: boolean, tailscaleServePort: number,
  otlpTracesUrl?, otlpMetricsUrl?, otlpLogsUrl?, desktopTelemetryFd?, desktopTelemetryControlFd?,
  desktopAppUpdate?, desktopBrowserFd?, desktopBrowserControlFd?, resourceMonitorPath? }
```

- Exit code 78 = "state directory owned by another server". Exit code 77 = refused by managed policy. (Same file, lines 5-8.)
- If `shellEnvironmentPrepared` is omitted, the server hydrates `PATH` from the login shell. That is useful because VS Code's extension host `PATH` can be minimal.

**State layout** (`deriveServerPaths`, `apps/server/src/config.ts:147-183`) **[V]**

- `stateDir = <baseDir>/userdata`, or `<baseDir>/dev` when a dev URL is set and the base dir isn't explicit.
- Inside `stateDir`:
  - `statev2.sqlite`: SQLite database, using the built-in `node:sqlite` (see `apps/server/src/persistence/Sqlite.ts`).
  - `settings.json`, `keybindings.json`, `secrets/`, `attachments/`, `logs/` (including `logs/provider/`, `logs/terminals/`), `server-runtime.json`, `anonymous-id`, `environment-id`, `themes/`, `browser-artifacts/`.
- Inside `baseDir`: `caches/`, `worktrees/`, `workflows/`, and `tools/`. The Antigravity managed runtime lives at `<baseDir>/tools/antigravity-acp/<platform>-<arch>/` (`apps/server/src/provider/AntigravityInstallation.ts:246-253`).
- Antigravity per-instance profiles: `<stateDir>/providers/antigravity/<sha256(instanceId)>` (`antigravityAuthSupport.ts:176-189`).
- **Isolation:** always pass `--base-dir <context.globalStorageUri.fsPath>/t3` (or set `T3CODE_HOME`). Never use the default `~/.t3`, because that is the user's live T3 install.
- **Single owner per base dir.** A second server on the same base dir is refused with exit code 78. `apps/server/src/serverRuntimeState.ts:12-35` (`server-runtime.json`: pid, port, origin, ownerId, …) lets a client discover a running server. Implication for VS Code: multiple windows must **share one server**, or each window must use its own base dir (section A5).

**Auth and pairing** **[V]**

- HTTP routes (`packages/contracts/src/environmentHttp.ts:621-760`):
  - `GET /.well-known/t3/environment` (descriptor; good readiness probe)
  - `GET /api/auth/session`
  - `POST /api/auth/browser-session` (credential → cookie)
  - `POST /oauth/token` (token exchange → bearer)
  - `POST /api/auth/websocket-ticket`
  - `POST /api/auth/pairing-token`
  - MCP OAuth under `/oauth/mcp/*`
- WebSocket path: `/ws` (`apps/server/src/ws.ts:4741`).
- Static SPA catch-all: `GET *` (`apps/server/src/http.ts:1044`).
- Bearer exchange (what desktop does, `apps/desktop/src/backend/DesktopLocalEnvironmentAuth.ts:76-133` → `packages/client-runtime/src/authorization/remote.ts:147-172`):
  ```
  POST /oauth/token
  { grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token: <desktopBootstrapToken>,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    client_label?, client_device_type? }
  → { access_token, ... }
  ```
  Constants are in `packages/contracts/src/auth.ts:180-184`. The payload schema is `AuthTokenExchangeRequest` (`auth.ts:231-242`). It is sent as JSON through Effect `HttpApi` **[I: confirm the content type]**.
- Only cookie credentials are origin-checked (`apps/server/src/auth/EnvironmentAuth.ts:831-850, 909-930`). **Bearer requests from any origin are accepted.**
- CORS for packaged (non-dev) servers is a non-credentialed wildcard (`apps/server/src/http.ts:486-527`). A webview at `vscode-webview://…` can therefore call the API with a bearer token. **[V]**
- CLI token minting:
  - `t3 auth session issue --base-dir X --token-only`: scoped bearer token (`apps/server/src/cli/auth.ts:293-326`).
  - `t3 pair` / `t3 auth pairing create`: one-time pairing URL `…/#token=<t>`. The parameter name is `token` (`packages/shared/src/remote.ts:5,148-176`).
  - Note: in `desktop-managed-local` policy, one-time tokens are **not** a bootstrap method (`EnvironmentAuthPolicy.ts:33-38`). In desktop mode, use the desktop bootstrap token.

### A2. How the web client is built and served

**Build** **[V]**

- `apps/web`: `vp build` (Vite+) → `apps/web/dist` (`apps/web/vite.config.ts:537 outDir: "dist"`).
- `apps/server` `build` task = `node scripts/cli.ts build` (depends on `@t3tools/web#build`):
  - Runs `vp pack` (tsdown) → `apps/server/dist/bin.mjs` (+ chunks, `claude-history-worker`).
  - Copies `apps/web/dist` → `apps/server/dist/client` (`apps/server/scripts/cli.ts:69-101`).
- Build-time constants:
  - Server pack `define` block (`apps/server/vite.config.ts:156-175`): `__T3CODE_BUILD_RELAY_URL__`, `__T3CODE_BUILD_CLERK_*`, relay OTLP values, `__T3CODE_TELEMETRY_CHANNEL__` (default `"dev"` for forks).
  - Web `define` block (`apps/web/vite.config.ts:456-476`): `VITE_CLERK_*`, `VITE_RELAY_OTLP_*`, `VITE_HOSTED_APP_*`, `VITE_HTTP_URL` / `VITE_WS_URL`.
  - All of these come from root `.env` / `.env.local` via `scripts/lib/public-config.ts:24-100`. **Building without `.env` produces a build with T3 Connect, Clerk and relay disabled** (`.env.example` says so explicitly). **[V]**
- Fonts are bundled from npm (`@fontsource-variable/inter`, `@betteroffice/fonts*`). `index.html` has no external `<link>`/`<script>`, only local `/favicon.ico` and `/manifest.webmanifest` plus **inline `<script>` blocks** for the theme splash (`apps/web/index.html:13, 686, 704`). No Sentry or PostHog SDK is present in any client. **[V]**

**Serving** **[V]**

- `resolveStaticDir()` (`apps/server/src/config.ts:285-305`) looks for `<dist>/client/index.html` next to the bundle, then `../../web/dist` in the monorepo.
- `handleStaticAndDevRequest` (`apps/server/src/http.ts:890-1000+`) serves the SPA with an index.html fallback.
- **Every HTML response gets `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`** (`http.ts:884-888`, applied at around line 975). The source comment reads: "The app can approve agents and start threads in one click, so no other site may frame it."

**How the client finds and authenticates to the server** (`apps/web/src/environments/primary/target.ts`, `auth.ts`, `httpLayer.ts`, `desktopAuth.ts`; `apps/web/src/connection/platform.ts`) **[V]**

- Target resolution in `readPrimaryEnvironmentTarget()` (target.ts, end of file), in order:
  1. `window.desktopBridge.getLocalEnvironmentBootstraps()` (desktop).
  2. Build-time `VITE_HTTP_URL` / `VITE_WS_URL`. AGENTS.md forbids these for dev, and they would bake in a port.
  3. `window.location.origin`. It throws `PrimaryEnvironmentProtocolUnsupportedError` for non-http(s) origins such as `vscode-webview:`.
- Auth: `resolveInitialServerAuthGateState()` → `bootstrapServerAuth()`:
  - Takes `#token=` from the URL (or the desktop `bootstrapToken`).
  - POSTs `/api/auth/browser-session`, which sets a cookie.
  - Then polls `/api/auth/session`.
- HTTP layer (`httpLayer.ts:8-50`): if the page is same-origin with the server and there is no `desktopBridge`, requests use `credentials: "include"` (cookies). Otherwise they add `Authorization: Bearer <readDesktopPrimaryBearerToken()>`.
- WebSocket auth uses `ClientCapabilities.PrimaryEnvironmentAuth.bearerToken`, which is also backed by `readDesktopPrimaryBearerToken` (`connection/platform.ts:444-456`). Bearer clients mint short-lived WebSocket tickets (`docs/internals/04_environment-auth.md`).
- **Single choke point:** `readDesktopPrimaryBearerToken()` in `apps/web/src/environments/primary/desktopAuth.ts` feeds both HTTP and WebSocket auth.
- Routing: `appInit.tsx:269` uses hash history when `isElectron` (`window.desktopBridge !== undefined`, `apps/web/src/env.ts:2`) and browser history otherwise.

### A3. Desktop (Electron): the closest analogue

**Backend launch** **[V]**

- `apps/desktop/src/backend/DesktopBackendConfiguration.ts:540-590` (primary local backend):
  - `executablePath: process.execPath` (Electron).
  - `args: [--require <compileCache>]? , <appRoot>/apps/server/dist/bin.mjs, --bootstrap-fd, 3`.
  - `env: { ...backendChildEnvPatch(), ELECTRON_RUN_AS_NODE: "1", T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1", T3CODE_CLI_PATH, <host-scope env> }`, `extendEnv: true`.
  - The bootstrap object has `mode:"desktop"`, `noBrowser:true`, port and host from `DesktopServerExposure`, `t3Home`, `desktopBootstrapToken`, `desktopBootstrapSecret` (rotating tokens, see `@t3tools/shared/desktopBootstrapToken`), and telemetry/browser fds 4-7.
- `apps/desktop/src/backend/DesktopBackendManager.ts:469-540`, `runBackendProcess`: writes the bootstrap JSON line into fd 3, attaches extra fds, `stdout`/`stderr` piped, `killSignal: SIGTERM` plus force-kill after a grace period.
- Readiness: either over a control fd or via the readiness-proof HTTP route (`http.ts:584-606`, `DESKTOP_READINESS_PROOF_PATH`, answered only when `desktopReadinessSecret` was supplied). A simpler client can just poll `GET /.well-known/t3/environment`.
- `backendEntryPath = <serverRoot>/apps/server/dist/bin.mjs`; `backendCwd` = home directory when packaged (`apps/desktop/src/app/DesktopEnvironment.ts:211-213`).
- The UI is served from the custom protocol `t3code://app` (`apps/desktop/src/electron/ElectronProtocol.ts:116-218`, `apps/desktop/src/electron/FrontendServer.ts`). The server's CORS and trusted-origin list hard-codes `DESKTOP_RENDERER_ORIGINS = ["t3code://app","t3code-dev://app"]` (`apps/server/src/httpCors.ts:17`).

**Desktop bridge expected by the web app** (`packages/contracts/src/ipc.ts:1126-1290`, `interface DesktopBridge`; exposed in `apps/desktop/src/preload.ts:111` as `window.desktopBridge`) **[V]**

- About 150 members (152 IPC channel constants in `apps/desktop/src/ipc/channels.ts`; 26 method modules in `apps/desktop/src/ipc/methods/`). About 80 non-test web files read `window.desktopBridge`.
- **Presence alone switches the app into "Electron" mode**: hash routing, platform CSS classes, desktop-only flows. **A partial shim is therefore risky. Do not fake `desktopBridge`.**
- Without the bridge, the web app falls back gracefully (`apps/web/src/localApi.ts:17-93`):

| Bridge capability                                      | Desktop method                                                                                                                              | Plain web fallback                                                                   | VS Code equivalent to wire (via postMessage, see A5)                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Folder picker for "add project"                        | `pickFolder`                                                                                                                                | returns `null`                                                                       | `vscode.window.showOpenDialog({canSelectFolders:true})`; or auto-add the workspace folders with `t3 project add <path>` |
| Open external URL                                      | `openExternal`                                                                                                                              | `window.open` (unreliable in a nested webview iframe)                                | `vscode.env.openExternal`                                                                                               |
| Context menu                                           | `showContextMenu`                                                                                                                           | DOM fallback                                                                         | keep the DOM fallback                                                                                                   |
| Client settings persistence                            | `get/setClientSettings`                                                                                                                     | `localStorage`                                                                       | fine (webview iframe localStorage is per-origin `127.0.0.1:port`) **[I]**                                               |
| Local env bootstrap / bearer token                     | `getLocalEnvironmentBootstraps`, `getLocalEnvironmentBearerToken`                                                                           | page origin + cookie                                                                 | **needed**: embedded bearer token (A5)                                                                                  |
| Provider OAuth callback capture                        | `receiveProviderAuthCallback`                                                                                                               | paste-the-code flow                                                                  | paste flow works; Antigravity `agent-platform` and API-key methods need no browser                                      |
| Notifications / badge                                  | `setNotificationBadge`                                                                                                                      | browser Notification API                                                             | optional: `vscode.window.showInformationMessage`                                                                        |
| Updates                                                | `getUpdateState`, `checkForUpdate`, …                                                                                                       | hidden                                                                               | disable; the extension marketplace or a private VSIX feed owns updates                                                  |
| SSH / WSL / Tailscale / server exposure                | many                                                                                                                                        | "only available in the desktop app" errors                                           | not needed (VS Code Remote covers this)                                                                                 |
| Preview browser `<webview>`                            | `preview.*`                                                                                                                                 | server-side headless Chrome stream (needs a downloaded chrome-headless-shell, see C) | leave as web fallback, or disable                                                                                       |
| SnapShot / screen capture, Apple speech, file drag-out | various                                                                                                                                     | unavailable                                                                          | skip                                                                                                                    |
| Open file in editor                                    | server RPC that launches an editor CLI (`packages/contracts/src/editor.ts`: `vscode` → `code`, `antigravity` → `antigravity-ide`/`agy-ide`) | same                                                                                 | works via `code -g`. Better: intercept and call `vscode.window.showTextDocument`, which needs a bridge hook **[I]**     |
| Clipboard, microphone                                  | —                                                                                                                                           | browser APIs                                                                         | the iframe needs `allow="clipboard-read; clipboard-write; microphone"` **[I]**                                          |

### A4. Packaging, native dependencies and Node versions

**Bundler** **[V]**

- `vp pack` (tsdown) with config in `apps/server/vite.config.ts:94-176`: minified, ASCII output, sourcemaps, entries `src/bin.ts` and `src/claude-history-worker.ts`.
- Runtime externals (not bundled, must be in a `node_modules` next to `dist`) are listed in `scripts/lib/cli-external-packages.ts:1-30`: `@cursor/sdk`, `playwright-core`, `node-pty`, `ffi-rs`, `@yuuang/*`, `@ff-labs/*` (fff native), `transcribe-cpp`, `@transcribe-cpp/*`, `koffi`, `@koromix/*`, `@breezystack/lamejs`, `speech-rule-engine` (+ `@xmldom/xmldom`, `commander`, `wicked-good-xpath`), `@napi-rs/keyring`, `@clerk/electron-passkeys`, `node-gyp-build`, `node-addon-api`, `bufferutil`, `utf-8-validate`, plus Cursor's runtime dependencies.
- SQLite is the built-in `node:sqlite` (no native addon). **[V]**

**Self-contained runtime archive (recommended payload for a .vsix)** **[V]**

- `scripts/build-cli-archive.ts --platform <mac|linux|win> --arch <x64|arm64> --version <v> [--resource-monitor-dir …] --output-dir release-cli`.
- Produces `t3-<version>-<platform>-<arch>.tar.gz` (`.zip` on Windows; lines 93-104) containing:
  - A Node SEA executable built with `vp pack` in `T3CODE_PACK_EXE` mode (`apps/server/scripts/cli.ts build-exe`; native builds need Node `26.14.0`).
  - `client/` (web build), `resource-monitor/` (Rust helper from `native/resource-monitor`), and a staged, platform-specific `node_modules` for the runtime externals.
- CI usage: `.github/workflows/release-desktop.yml:470-500` (also `scripts/smoke-cli-archive.ts`).

**Implications for a .vsix** **[I]**

- Native externals are per OS, arch and libc, so publish **platform-specific VSIXs** (`vsce package --target linux-x64|linux-arm64|darwin-x64|darwin-arm64|win32-x64|win32-arm64`). The archive's staging step already resolves per-target packages.
- Trim the size: on an Antigravity-only fork, `@cursor/sdk`, `transcribe-cpp`, speech assets and possibly `playwright-core` can be pruned. Each is loaded lazily from feature code, so verify each removal doesn't break startup.
- **Runtime choice:**
  1. **Run `dist/bin.mjs` with VS Code's own runtime.** On desktop, spawn `process.execPath` with `ELECTRON_RUN_AS_NODE=1`, which is exactly what T3 desktop does. On VS Code Remote / Server, the extension host runs plain Node: this devcontainer's VS Code Server builds ship **Node v24.22.1–v24.22.3** (`/vscode/bin/linux-x64/*/node`, VS Code 1.145–1.150) **[V]**, which satisfies `>=24.10`.
     - Native addons must match the runtime ABI. koffi, ffi-rs and @napi-rs are N-API. node-pty 1.x is N-API to my knowledge **[I, verify when node_modules is installed]**.
  2. **Ship the SEA `t3` executable.** It is independent of VS Code's Node.
     - **Caveat:** under SEA, `resolveNodeExecutable` searches `PATH` for a real `node` (`packages/shared/src/nodeRuntime.ts:55-96`). **Antigravity profile preparation and sign-in require it** (`antigravityAuthSupport.ts:465-475`, feature `"Antigravity sign-in"`). An air-gapped box without Node on `PATH` fails with "Antigravity sign-in requires Node.js…". Option (1) avoids this because `process.execPath` is used directly. **[V]**
  - Recommendation: option (1) with a pruned `dist/` plus staged `node_modules`, using VS Code's runtime; or bundle a Node binary in the VSIX.

### A5. Recommended extension architectures

#### Architecture 1 (recommended): server as a child of the extension host + webview containing an iframe to the server origin, using bearer auth

**Extension host (`apps/vscode/src/extension.ts`, new package):**

1. `baseDir = context.globalStorageUri.fsPath + "/t3"`. Seed `<baseDir>/userdata/settings.json` on first run (B4). Generate a random 32+ byte bootstrap token and pick a free port.
2. `spawn(process.execPath, [<ext>/server/dist/bin.mjs, "--bootstrap-fd", "3"], { env: {...process.env, ELECTRON_RUN_AS_NODE:"1", T3CODE_TELEMETRY_ENABLED:"false", DO_NOT_TRACK:"1", NODE_USE_ENV_PROXY:"1"? }, stdio: ["ignore","pipe","pipe","pipe"] })`.
   - Write `JSON.stringify({mode:"desktop", noBrowser:true, port, host:"127.0.0.1", t3Home: baseDir, desktopBootstrapToken, tailscaleServeEnabled:false, tailscaleServePort:443})+"\n"` to `child.stdio[3]`.
   - The server watches for parent loss (not on Windows); also kill the child in `deactivate()`.
3. Poll `GET http://127.0.0.1:<port>/.well-known/t3/environment` until it answers. Then exchange `POST /oauth/token` (A1) → `access_token`. Retry on 502/503/504, as desktop does.
4. Webview panel (`retainContextWhenHidden: true`) containing a single full-size `<iframe>` to `await vscode.env.asExternalUri(Uri.parse("http://127.0.0.1:<port>/"))`. This maps the port under Remote-SSH, WSL or Codespaces.
   - Webview CSP: `default-src 'none'; frame-src http://127.0.0.1:* https://*; script-src 'nonce-…'; style-src 'unsafe-inline'`.
   - Pass the bearer token to the iframe with `postMessage` (preferred over a URL fragment).
5. Bridge: the outer webview script relays iframe ↔ extension messages for `openExternal`, `pickFolder`, "open file at line" and notifications.

**Required fork patches (small, isolated):**

- **Server, `apps/server/src/http.ts:884-888` (`SPA_FRAME_HEADERS`):** behind an env flag (e.g. `T3CODE_FRAME_ANCESTORS="vscode-webview: vscode-file:"`), send `frame-ancestors <flag value>` and drop `X-Frame-Options`. Keep `'none'` as the default to preserve clickjacking protection.
- **Web, `apps/web/src/environments/primary/desktopAuth.ts`:** `readDesktopPrimaryBearerToken()` returns an "embedded host" token (received by postMessage from `window.parent`, with an origin check that the parent is `vscode-webview://`) when `window.desktopBridge` is undefined.
- **Web, `apps/web/src/environments/primary/httpLayer.ts:8-18`:** `isSameOriginBrowserPrimary()` returns false in embedded mode, so requests use the bearer token instead of cookies. This avoids the SameSite=Lax iframe cookie problem.
- **Web, `apps/web/src/environments/primary/auth.ts:313-339`:** `fetchSessionState` already goes through the bearer-aware HTTP layer, so it becomes "authenticated" with no further change **[I, verify]**.
- **Web, `apps/web/src/localApi.ts`:** an embedded branch that posts `openExternal` / `pickFolder` to the parent.
- Optional: add `vscode-webview:` to the trusted browser origins (`apps/server/src/auth/EnvironmentAuth.ts:909-913`). This is only needed if you keep cookies.

**Pros:**

- The SPA runs on its normal http origin, so absolute `/assets/*` paths, Web Workers (`new Worker(new URL(...))` in `apps/web/src/components/files/*`, `DiffWorkerPoolProvider`), browser history routing, the service and WebSocket paths all work unchanged.
- Remote-ready through `asExternalUri`.
- The patch surface is about 5 files.

**Cons / blockers:**

- Requires the frame-header patch (otherwise the iframe is blank).
- Without the bearer patch, cookies fail in a cross-site iframe **[I, Chromium SameSite rules]**.
- Clipboard, microphone and notifications need `allow=` attributes and bridging.
- `retainContextWhenHidden` costs memory, but reloading the SPA on every tab switch is worse.
- One server per window conflicts on the base dir (exit code 78). Either:
  - reuse a running server by reading `<baseDir>/userdata/server-runtime.json` and minting a token with `t3 auth session issue --base-dir <dir> --token-only`; or
  - keep one server per machine and attach additional windows to it **[I]**.

#### Architecture 2: web bundle loaded directly in the webview (`asWebviewUri`) + server child process

Load `dist/client/index.html` into the webview, rewriting asset URLs with `asWebviewUri`, and inject `window.__T3_EMBED__ = {httpBaseUrl, wsBaseUrl, bearerToken}`.

**Patches needed:**

- `target.ts` must accept the injected target, because a `vscode-webview:` origin otherwise throws.
- The bearer patch as above.
- Hash routing must be forced without `desktopBridge` (`appInit.tsx:269`).
- All Workers must be rebuilt as blob URLs (webviews can't start Workers from cross-origin resource URLs **[I]**).
- Inline splash `<script>`s need CSP nonces.
- Server-served media (`/api/assets/...` signed URLs, attachments) must be allowed in `img-src`/`media-src` for `http://127.0.0.1:port`.

**Pros:** no iframe, no frame-header change, and no extra round-trip for the shell.
**Cons:** much larger and more fragile web diff (routing, workers, Vite `base`, CSP), and it breaks every time upstream adds a worker or asset path. **Not recommended.**

#### Architecture 0 (zero-patch MVP / fallback)

The extension spawns `t3 serve --base-dir <isolated> --port <p> --host 127.0.0.1` (web mode, headless), reads the pairing URL that `serve` prints, and calls `vscode.env.openExternal(pairingUrl)`. This works offline with **no fork changes**. It isn't embedded in VS Code, but it's useful to validate the air-gap and Antigravity setup first.

---

## B. Antigravity provider

### B1. Inventory

Server (`apps/server/src`) **[V]**

- `provider/Drivers/AntigravityDriver.ts` (1305 lines): `ProviderDriver` definition.
  - `driverKind: "antigravity"`, `metadata.displayName "Antigravity"`, `supportsMultipleInstances: true`, `configSchema: AntigravitySettings` (lines 385-391).
  - `create()` builds `auth` from settings (lines 414-421), merges instance environment vars (`mergeProviderInstanceEnvironment` + `withVendorCliInstallPath`, lines 423-425), and resolves profile directories.
  - The code-paste login flow (lines ~860-905) runs `agy acp --login`, which prints an `https://accounts.google.com/` link and reads the code from stdin.
- `provider/AntigravityProvider.ts` (770): snapshot and health. Models come from ACP session config options (`buildAntigravityModelsFromSession`, line 124). `supportsTextGeneration: false` in the initial draft. Sign-in messaging differs by auth type (lines 271-310).
- `provider/AntigravityAuth.ts` (724): the browser login state machine (`makeAntigravityAuth`, line 181; `AntigravityCodeLogin`, line 90).
- `provider/antigravityAuthSupport.ts` (777): the most important file for the air-gap and GCP work.
  - `removedEnvironmentKeys` (62-81); `AntigravityAuthConfig`; `antigravityAuthConfigIssue` (124-140).
  - Profile `settings.json` writer (145-155).
  - `antigravityEnvironment` (201-238); `resolveAntigravityCaBundle` (242-265, Linux only).
  - `prepareAntigravityProfile` (445-573): a browser-suppression helper using Node `-e`, a preflight with `https://example.invalid/...` (string only, nothing is fetched), and the profile directory with mode 0700.
  - `buildAntigravityAcpSpawnInput` (575-602).
  - Code-flow redirect `https://antigravity.google/oauth-callback` (605); authorization URL validator (`https://accounts.google.com/o/oauth2/(v2/)auth`, 607-650).
- `provider/antigravityCallback.ts` (111): validates the pasted loopback redirect (`http://127.0.0.1:<port>/…`, `iss=https://accounts.google.com`) and forwards it to agy's loopback listener with raw `node:http`.
- `provider/AntigravityInstallation.ts` (1884): resolution order and managed-runtime install, update and removal (B3).
- `provider/antigravityCliRelease.ts` (58): manifest base and asset URL validation (B3).
- `provider/VendorCliInstallation.ts` (494) + `packages/shared/src/vendorCliInstall.ts:5-21`: vendor install scripts, with Antigravity's managed runtime as the fallback (`VendorCliFallback`, line 51).
- `provider/providerInstallation.ts` (`antigravityRoute`, line 137): install routing.
- `provider/antigravityUsageLimits.ts` + `Drivers/AntigravityUsage.ts` + `Drivers/antigravityUsageReader.ts`: `agy usage --json` quota reads (agy ≥ 1.5.22) and local history (`ANTIGRAVITY_DATA_DIR`).
- `provider/acp/Antigravity*.ts`:
  - `AntigravityAcpSupport.ts`: runtime and session modes; the version gate `OPEN_MODEL_ACCESS_RELEASE = 1.5.1` (line 82); permission mapping.
  - `AntigravityProtocol.ts`, `AntigravityChildWork.ts` (subagents), `AntigravityTurnOutcome.ts`, `AntigravitySessionFiles.ts`, `AntigravityEditLocation.ts`, `AntigravityClientFiles.ts`, `AntigravityProfilePaths.ts`.
- `provider/Drivers/AntigravitySkills.ts`: skill directories `~/.gemini/config/skills`, `~/.gemini/antigravity-cli/skills`, project `.gemini/skills`, `.agents/skills`, `.agent/skills`.
- `orchestration-v2/Adapters/AntigravityAdapterV2.ts`: orchestration adapter.
- `textGeneration/AntigravityTextGeneration.ts` (379): titles and commit messages through agy. Unavailable while `~/.gemini/config/mcp_config.json` lists servers (`isAntigravityTextGenerationAvailable`, line 72).
- `settingsSecrets.ts:37`: the `apiKey` secret is stored outside `settings.json`.
- `provider/builtInDrivers.ts:31-42`: driver order (Antigravity 6th).
- `provider/model-manifest.json`: an `antigravity` provider block with display names and `defaults.chat: "gemini-3.8-flash-high"`, plus `compatibility` version ranges.
- `policy/managedProviders.ts:72`: `known("antigravity", "Antigravity", AntigravitySettings)`.
- `cli/triage.ts`: `t3 triage --agent antigravity` (needs a standalone `agy` on `PATH`).

Contracts and shared **[V]**

- `packages/contracts/src/settings.ts:911-999`: `ANTIGRAVITY_AUTH_METHODS` (`oauth-personal` "Google account", `oauth-business` "Gemini Enterprise", `gemini-api-key`, `agent-platform` "Agent Platform (Vertex AI)") and `AntigravitySettings`:
  - `enabled` (default false, hidden), `authMethod` (default `oauth-personal`), `apiKey` (secret), `gcpProject`, `gcpLocation`, `binaryPath`, `customModels` (hidden; the web ignores them for Antigravity, `apps/web/src/modelSelection.ts:52`).
- `packages/contracts/src/model.ts:150, 156-178`: `ANTIGRAVITY_DEFAULT_MODEL = "antigravity-default"`, used for both the default chat and text-generation model.
- `packages/contracts/src/editor.ts:58-62`: the Antigravity IDE as an editor target.
- `packages/shared/src/vendorCliInstall.ts:18-21`: the agy install command.

Web and mobile **[V, by grep]**

- `apps/web/src/onboarding/welcomePage.logic.ts:47-48`: `FIRST_CLASS_AGENT_DRIVERS = ["claudeAgent","codex","antigravity"]`.
- Settings UI: `apps/web/src/components/settings/{ProviderSettingsPanel,ProviderAuthenticationSection,ProviderSetupSection,ProviderInstanceCard,ProviderModelsSection}.tsx`.
- Composer and picker: `chat/{ProviderModelPicker,ModelPickerContent,ChatComposer,ProviderInstanceIcon,ProviderStatusBanner}.tsx`.
- Icons: `components/Icons.tsx`, `editorIcons.ts`. Usage: `components/usage/*`. Translations: `apps/web/src/i18n/translations/*.json`.
- Mobile: `apps/mobile/src/features/...`, `apps/mobile-nitro/src/features/...` (not relevant to a VS Code fork).

### B2. How it talks to the model, endpoints and auth

- **Wraps a CLI over ACP.** T3 never calls Google model APIs. Spawn command (`antigravityAuthSupport.ts:575-602`):
  ```
  <agy|antigravity> acp --gemini-dir <profileDir> --app-data-dir antigravity-acp [--log-file f]
  ```
  with `extendEnv: false` and an env built by `antigravityEnvironment()`. **[V]**
- **Environment built for agy** (lines 201-238). **[V]**
  - Starts from the merged process and instance env, minus `removedEnvironmentKeys` (lines 62-81, case-insensitive): `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, `GOOGLE_CLOUD_QUOTA_PROJECT`, `GOOGLE_GENAI_USE_VERTEXAI`, `GCLOUD_PROJECT`, `CLOUDSDK_CORE_PROJECT`, `AGY_ACP_CCPA_PROJECT`, `AGY_ACP_ENABLE_OAUTH`, `GEMINI_HOME`, `AGY_ACP_FORCE_FILE_STORAGE`, `AGY_CLI_DISABLE_AUTO_UPDATE`, `BROWSER`, `PYTHONUNBUFFERED`, `ELECTRON_RUN_AS_NODE`, `CHROME_CRASHPAD_PIPE_NAME`.
  - Then adds:
    - the credential: `GEMINI_API_KEY` for `gemini-api-key`, or `GOOGLE_API_KEY` for `agent-platform` with a key;
    - `SSL_CERT_FILE` = system CA bundle (Linux, unless `SSL_CERT_FILE`/`SSL_CERT_DIR` is already set; candidates `NIX_SSL_CERT_FILE`, `/etc/ssl/certs/ca-bundle.crt`, `/etc/ssl/certs/ca-certificates.crt`, `/etc/pki/tls/certs/ca-bundle.crt`, `/etc/ssl/cert.pem`);
    - `SSH_CONNECTION` (for `oauth-personal`, to force file token storage), `GEMINI_HOME=<profile>`, `AGY_ACP_FORCE_FILE_STORAGE=1`, `AGY_CLI_DISABLE_AUTO_UPDATE=true`, `BROWSER=<node -e helper>`, `PYTHONUNBUFFERED=1`, `ELECTRON_RUN_AS_NODE=1`.
  - **Proxy variables (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`), `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`, `CLOUDSDK_CONFIG` and `HOME` pass through unchanged.** agy bundles Python, so `SSL_CERT_FILE`/`REQUESTS_CA_BUNDLE` are the CA knobs that matter, not `NODE_EXTRA_CA_CERTS` **[I]**.
- **Profile `settings.json`** at `<profile>/antigravity-acp/settings.json`: `{"auth":{"type":"<authMethod>"},"gcp":{"project":"…","location":"…"}}` (lines 145-155, 552-559). The comment at line 211 explains: "Put the GCP pair in settings.json because GOOGLE_API_KEY takes precedence in the environment." **[V]**
- **User config linking:** `linkAntigravityUserConfig` symlinks `~/.gemini` skills and `mcp_config.json` into the profile. On Windows the files are copied (lines 560-563). **[V]**
- **OAuth:** T3 has **no Google OAuth client ID**; agy owns the OAuth client.
  - T3 only intercepts the authorization URL agy prints. It checks that the origin is `https://accounts.google.com`, the path is `/o/oauth2/v2/auth` (loopback) or `/o/oauth2/auth` (code), and the redirect is `http://127.0.0.1:<port≥1024>/` or `https://antigravity.google/oauth-callback`.
  - It shows the URL to the user, then forwards the loopback redirect (`antigravityCallback.ts`) or pastes the code into `agy acp --login`'s stdin.
  - Tokens are stored by agy in `<profile>/antigravity-acp/acp_token.json` (`tokenPath`, line 536), because file storage is forced. **[V]**
- **Hostnames hard-coded in T3 for Antigravity** (grep across non-test files) **[V]**:
  - `accounts.google.com` (validation only), `antigravity.google/oauth-callback`, `antigravity.google/cli/install.{sh,ps1}`.
  - `antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests` and `storage.googleapis.com/antigravity-public/antigravity-cli/` (B3).
  - `agent-plugins.org/schemas/` (schema string in skills).
  - **No** `googleapis.com` model endpoints, `generativelanguage`, `aiplatform`, `cloudcode-pa` or `oauth2.googleapis.com` anywhere in T3. They all live inside agy. **[V by grep; agy internals I]**
- The model list and thinking levels come from the agy session (`AntigravityProvider.ts:124`, `AntigravityAcpSupport.ts:296+`). The manifest adds display names. Custom models are unsupported for Antigravity in the web UI. **[V]**

### B3. Installation and what breaks offline

Resolution order (`AntigravityInstallation.resolve`, around lines 918-944) **[V]**:

1. `binaryPath` override from settings (`~` expanded).
2. A compatible `agy` on `PATH`. It is probed with version and `acp --help`; the result is cached in `<baseDir>/tools/antigravity-local-probe.json`. Minimum version 1.5.1; 1.5.22+ recommended (`docs/user/providers-antigravity.md:17`).
3. The managed runtime at `<baseDir>/tools/antigravity-acp/<platform>-<arch>/versions/*` + `active.json`.
4. An incompatible `PATH` binary (offered for `agy update`). Otherwise the error "Antigravity ACP runtime is not installed…".

Network use **[V]**:

- **"Set up" on the Welcome page or in Settings:**
  1. Runs Google's installer `curl -fsSL https://antigravity.google/cli/install.sh | bash` (Windows: `irm https://antigravity.google/cli/install.ps1 | iex`), from `packages/shared/src/vendorCliInstall.ts:18-21` via `VendorCliInstallation.ts`.
  2. On failure, falls back to the managed runtime download.
- **Managed runtime download** (`AntigravityInstallation.ts:1180-1320`): HTTP GET of the manifest asset URL with a size cap, sha512 check and a free-disk check (≥1.25 GiB).
- **Update and manifest check** (`AntigravityInstallation.ts:1495-1560`): `GET ${ANTIGRAVITY_CLI_MANIFEST_BASE}/<target>.json`, where `<target>` is `linux_amd64`, `linux_amd64_musl`, `darwin_arm64`, `windows_amd64`, …
  - `ANTIGRAVITY_CLI_MANIFEST_BASE = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests"` (`antigravityCliRelease.ts:3-4`).
  - The asset URL must start with `https://storage.googleapis.com/antigravity-public/antigravity-cli/<ver>-` (`antigravityCliRelease.ts:43`), so **mirroring isn't possible without a patch**.
  - Interval 1 h; 10 s timeout; failures are swallowed.
  - **Skipped unless explicit when `enableProviderUpdateChecks` is false** (`AntigravityInstallation.ts:157-160, 1500`; `AntigravityDriver.ts:501, 571`).
- agy's own auto-update is disabled by `AGY_CLI_DISABLE_AUTO_UPDATE=true`.

**Air-gap recipe:**

- Pre-install agy from an internal artifact (same file Google ships, `cli_<os>_<cpu>.tar.gz`; the executable is named `antigravity`, or `agy.exe` on Windows).
- Set `providerInstances.antigravity.config.binaryPath` to its absolute path, or put it on `PATH`.
- Set `enableProviderUpdateChecks: false`.
- Don't click "Set up" or "Install". Optionally lock `binaryPath` via managed policy (`limits.providers.instances.antigravity`).
- Note the comment that the one-file runtime "unpacks about 1 GB on every launch" (`AntigravityProvider.ts:60-61`; `AntigravityAuth.ts:35-37`). Startup is slow, especially on Windows, which matters for VS Code UX.

### B4. How the default provider is chosen, and how to make it Antigravity

Mechanics **[V]**:

- **Instance enablement:**
  - `resolveProviderInstanceEnabled` (`packages/contracts/src/settings.ts:1993-2000`) → `defaultEnabledForDriver`, using `DEFAULT_DISABLED_PROVIDER_DRIVERS = [cursor, fx, kiro, muse, pi, opencode, antigravity]` (lines 1976-1980).
  - Unconfigured default instances: only `codex` and `claudeAgent` are on (`DEFAULT_ENABLED_DEFAULT_INSTANCES`, lines 1982-1987).
  - `AntigravitySettings.enabled` decodes to `false` (lines 928-930).
- **Default instances** are synthesised for every driver in `BUILT_IN_DRIVERS` order (`ProviderInstanceRegistryHydration.ts:55-65`).
- **Composer default:**
  - Stored `defaultModelSelection` (server setting, default `null`, `settings.ts:1518-1520`) → `resolveDefaultProviderModelSelection` (`apps/web/src/providerInstances.ts:271-281`).
  - If nothing usable is stored, it picks the first healthy entry, then the first selectable one.
  - The project default (`resolveProjectDefaultProviderModelSelection`, lines 283-298) picks within the first driver group. The order comes from the snapshot, i.e. `BUILT_IN_DRIVERS`.
- **Text generation:** `textGenerationModelSelection` defaults to `{instanceId:"codex", model: DEFAULT_TEXT_GENERATION_MODEL}` (`settings.ts:1646-1652`). The web constant `DEFAULT_TEXT_GENERATION_INSTANCE_ID = "codex"` is at `apps/web/src/modelSelection.ts:44`.
- **Welcome page order:** `FIRST_CLASS_AGENT_DRIVERS` (`welcomePage.logic.ts:48`).

**No-code approach (recommended for upstream sync):** the extension writes `<baseDir>/userdata/settings.json` before the first launch **[I: confirm key names against `ServerSettings` decoding; the shape comes from `ProviderInstanceConfig`, `packages/contracts/src/providerInstance.ts:79-87`]**:

```json
{
  "providerInstances": {
    "antigravity": {
      "driver": "antigravity",
      "enabled": true,
      "config": {
        "enabled": true,
        "authMethod": "agent-platform",
        "gcpProject": "my-proj",
        "gcpLocation": "us-central1",
        "binaryPath": "/opt/agy/antigravity"
      },
      "environment": [{ "name": "HTTPS_PROXY", "value": "http://proxy:3128" }]
    },
    "codex": { "driver": "codex", "enabled": false },
    "claudeAgent": { "driver": "claudeAgent", "enabled": false }
  },
  "defaultModelSelection": { "instanceId": "antigravity", "model": "antigravity-default" },
  "textGenerationModelSelection": { "instanceId": "antigravity", "model": "antigravity-default" },
  "enableProviderUpdateChecks": false
}
```

**Enterprise-enforced alternative:** managed policy (`docs/user/managed-policy.md`; code in `apps/server/src/policy/*`). This can **hide and disable other providers** with no code change.

- `limits.providers.allowedDrivers: ["antigravity"]`. The web hides "add provider" (`ProviderSettingsPanel.tsx:586, 1170`; `ChatComposer.tsx:1119`).
- `limits.providers.instances.antigravity: {locked:true, binaryPath, environment:[…]}`.
- `settings.defaultModelSelection` / `providerInstances.antigravity` with `locked`.
- `limits.telemetry: false`, `limits.connect: false`, `limits.clients: ["desktop","local-browser"]`, `limits.updates: {mode:"off"}`.

  Caveat: the policy file location is fixed and admin-only (`/etc/t3code/policy.json`, `/Library/Application Support/T3Code/policy.json`, `C:\Program Files\T3Code\policy.json`, or MDM/registry; see `packages/shared/src/managedPolicyFile.ts:35-46`). An env override for a per-extension policy file would be a fork patch.

**Code approach (fork-owned defaults, only if needed):**

- Move `"antigravity"` from `DEFAULT_DISABLED_PROVIDER_DRIVERS` to the enabled set, and swap `codex`/`claudeAgent` out of `DEFAULT_ENABLED_DEFAULT_INSTANCES` (`settings.ts:1976-1984`).
- Flip the `AntigravitySettings.enabled` default (line 929).
- Move `AntigravityDriver` first in `BUILT_IN_DRIVERS` (`builtInDrivers.ts:31-42`).
- Change the `textGenerationModelSelection` default (`settings.ts:1646-1652`) and `DEFAULT_TEXT_GENERATION_INSTANCE_ID` (`modelSelection.ts:44`).
- Change `FIRST_CLASS_AGENT_DRIVERS` (`welcomePage.logic.ts:48`).
- Optionally drop drivers from `BUILT_IN_DRIVERS` to remove them entirely. Removing them from `apps/server/package.json` also needs knip and import cleanup, which is high churn.

### B5. Changes needed for GCP, Vertex AI and private-endpoint deployments

| Need                                                          | Current state                                                                                                                                                                                                                                                   | What to change                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vertex AI with project and region                             | **Supported**: `authMethod: "agent-platform"` + `gcpProject` + `gcpLocation`, written to the profile `settings.json` (`antigravityAuthSupport.ts:145-155`). Validation is in `antigravityAuthConfigIssue` (124-140). **[V]**                                    | Nothing. Seed settings or policy.                                                                                                                                                                                                                                                                                                                         |
| ADC via the gcloud well-known file                            | Works if agy reads `~/.config/gcloud/application_default_credentials.json` (or `%APPDATA%\gcloud\…`) **[I]**. `HOME` and `CLOUDSDK_CONFIG` are not stripped **[V]**. On GCE/GKE, the metadata server works without env vars **[I]**.                            | Nothing, or set `CLOUDSDK_CONFIG` in the instance `environment`.                                                                                                                                                                                                                                                                                          |
| Service-account JSON via `GOOGLE_APPLICATION_CREDENTIALS`     | **Blocked**: stripped by `removedEnvironmentKeys` (`antigravityAuthSupport.ts:65`), even from instance env. **[V]**                                                                                                                                             | Patch: keep `GOOGLE_APPLICATION_CREDENTIALS` when `authMethod === "agent-platform"` and no API key is set. The cleaner option is a new `AntigravitySettings.credentialsFile` field (contracts `settings.ts:926-998` + the `order` array) that `antigravityEnvironment()` passes through. Update `antigravityAuthConfigIssue` too. About 20 lines.         |
| Custom base URL / Private Service Connect / restricted VIP    | No T3 setting. Endpoints are chosen inside agy. **Unknown** whether agy honours `GOOGLE_VERTEX_BASE_URL`, `GOOGLE_GEMINI_BASE_URL` or similar (Gemini CLI conventions) **[I, open question]**.                                                                  | **Least-invasive option: DNS.** Use Private Google Access / PSC so `*.googleapis.com` (`{region}-aiplatform.googleapis.com`, `oauth2.googleapis.com`, `sts.googleapis.com`) resolves to private IPs. No code change **[I]**. If agy supports a base-URL env var, pass it via instance `environment`, after checking it isn't in `removedEnvironmentKeys`. |
| Custom model list                                             | Models come from agy's session; `customModels` is hidden and ignored for Antigravity (`modelSelection.ts:52`; `docs/user/composer.md:61`). **[V]**                                                                                                              | Accept agy's list. Optionally edit `model-manifest.json` → `providers.antigravity` for display names and defaults, and **bump `updatedAt`** (`docs/internals/03_providers.md`, Model manifest section).                                                                                                                                                   |
| Custom CA                                                     | agy: `SSL_CERT_FILE`/`SSL_CERT_DIR`, honoured and passed through. T3 auto-sets the system bundle on Linux only (`resolveAntigravityCaBundle`). T3 server (Node): `NODE_EXTRA_CA_CERTS` or `--use-system-ca` **[V for pass-through; I for agy honouring them]**. | Set `SSL_CERT_FILE` (and maybe `REQUESTS_CA_BUNDLE`) in the instance `environment` or the server env. Set `NODE_EXTRA_CA_CERTS` in the env the extension gives the server.                                                                                                                                                                                |
| HTTP proxy                                                    | agy: `HTTPS_PROXY`/`NO_PROXY` pass through **[V]**. T3 server: `outboundHttp.ts:15-41` preserves the `EnvHttpProxyAgent` installed by `NODE_USE_ENV_PROXY=1` / `--use-env-proxy` **[V]**.                                                                       | Set `NODE_USE_ENV_PROXY=1` + `HTTPS_PROXY` / `NO_PROXY=127.0.0.1,localhost` in the server env.                                                                                                                                                                                                                                                            |
| Truly internal non-Vertex models (OpenAI-compatible gateways) | Not possible through Antigravity.                                                                                                                                                                                                                               | Alternatives: the OpenCode, Pi or ACP-registry drivers (custom endpoints), or a custom "OpenAI-compatible" text generator with `baseUrl` (`apps/web/src/textGenerators.ts:30-60`; `TextGeneratorConfig.baseUrl`, `settings.ts:1035-1038`) for titles and commit messages.                                                                                 |

---

## C. Air-gap blockers: every outbound dependency found (non-test code)

| #   | What                                                                                                                                                                                                          | Where                                                                                                                                                                                                                                                                        | Trigger                                                            | Disable / mitigate                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Product analytics → `https://ingest.t3.codes` (PostHog-style key `phc_…`)                                                                                                                                     | `apps/server/src/telemetry/AnalyticsService.ts:71-82`                                                                                                                                                                                                                        | Always, while enabled                                              | `T3CODE_TELEMETRY_ENABLED=false`, or `DO_NOT_TRACK=1` (`packages/shared/src/otelEnvironment.ts:345-347`), or policy `limits.telemetry:false`. Can be redirected with `T3CODE_TELEMETRY_HOST`. **[V]**              |
| 2   | Relay / T3 Connect (`relay.t3.codes`, Clerk, Cloudflare `cloudflared` downloads from GitHub)                                                                                                                  | `apps/server/src/cloud/publicConfig.ts:54-130`, `CloudLink.ts:302`; `packages/shared/src/relayClient.ts:107-133`; web Clerk                                                                                                                                                  | Only when built with `.env` or `T3CODE_RELAY_URL`                  | Build without `.env` (no build-time relay URL or Clerk key). Policy `limits.connect:false`. Don't set `T3CODE_RELAY_URL`. **[V]**                                                                                  |
| 3   | Relay tracing → Axiom                                                                                                                                                                                         | `publicConfig.ts:85-101`                                                                                                                                                                                                                                                     | Needs build- or run-time OTLP config                               | Absent without `.env`. `T3CODE_OTEL_SDK_DISABLED` / `OTEL_SDK_DISABLED`. **[V]**                                                                                                                                   |
| 4   | Model manifest → `raw.githubusercontent.com/pingdotgg/t3code/main/apps/server/src/provider/model-manifest.json`                                                                                               | `apps/server/src/provider/ModelManifest.ts:28-29, 240-276`                                                                                                                                                                                                                   | Hourly, background                                                 | `enableProviderUpdateChecks:false` (line 254). The bundled manifest still works offline. **[V]**                                                                                                                   |
| 5   | Antigravity CLI manifest (Cloud Run) + download (GCS)                                                                                                                                                         | `antigravityCliRelease.ts:3-4, 43`; `AntigravityInstallation.ts:1495-1560, 1180-1320`                                                                                                                                                                                        | Update check hourly; download on Install                           | `enableProviderUpdateChecks:false`; pre-install agy; set `binaryPath`. **[V]**                                                                                                                                     |
| 6   | Vendor install scripts (`antigravity.google/cli/install.sh`, `claude.ai/install.sh`, `chatgpt.com/codex/install.sh`)                                                                                          | `packages/shared/src/vendorCliInstall.ts:5-21`                                                                                                                                                                                                                               | Only when "Set up" / Install is clicked                            | Don't click it. Hide it with policy (lock `binaryPath`). **[V]**                                                                                                                                                   |
| 7   | Other provider updaters/installers: Codex (npm registry, GitHub releases, `releases.openai.com`), Claude (`downloads.claude.ai`), fx (`releases.fx.sh`), Muse (`api.meta.ai`), npm `/latest` for ACP packages | `CodexInstallation.ts:44-117`, `Drivers/CodexDriver.ts:120`, `Drivers/ClaudeMaintenance.ts:21`, `packages/provider-fx/src/server/maintenance.ts:19`, `packages/provider-muse/src/server/maintenance.ts:104`, `packages/provider-core/src/server/maintenanceResolver.ts:1518` | Only for enabled instances                                         | Disable those instances / `allowedDrivers:["antigravity"]`; `enableProviderUpdateChecks:false`. **[V]**                                                                                                            |
| 8   | ACP Registry index → `cdn.agentclientprotocol.com/registry/v1/latest/registry.json`                                                                                                                           | `packages/provider-acp-registry/src/server/AcpRegistrySupport.ts:53, 960-975`                                                                                                                                                                                                | When the registry catalog is listed ("Add more agents"); cached    | Leave `acpRegistry` out of `allowedDrivers`. Fails gracefully. **[V for code; I for trigger]**                                                                                                                     |
| 9   | npm release check for `t3` (npm CLI, or `registry.npmjs.org/t3/<spec>`)                                                                                                                                       | `apps/server/src/cloud/npmRelease.ts:62-90`; client polls every 5 min while mounted (`packages/client-runtime/src/state/server.ts:2109-2114`, `apps/web/src/state/npmRelease.ts`)                                                                                            | Update UI                                                          | Policy `limits.updates.mode:"off"` (`managedUpdatesDenial`, `packages/contracts/src/managedPolicy.ts:260-264`) **[I: confirm it gates this call]**. Or patch the call out in the fork. Failures show a soft error. |
| 10  | Server self-update / CLI release (GitHub releases, `api.github.com`)                                                                                                                                          | `packages/shared/src/cliRelease.ts:7-136`; `apps/server/src/cloud/selfUpdate.ts:149`; `cli/update.ts`                                                                                                                                                                        | Only when the user runs `t3 update` or a background-service update | Not used by an extension-spawned server. Policy `updates.mode:"off"` / `feedUrl` mirror. **[V]**                                                                                                                   |
| 11  | LiteLLM price table (`raw.githubusercontent.com/BerriAI/...`, `api.github.com/...`)                                                                                                                           | `apps/server/src/usage/UsageService.ts:85-88, 556-560`                                                                                                                                                                                                                       | Usage page; 24 h TTL; failures → null                              | Fails gracefully (costs show as unknown). **[V]**                                                                                                                                                                  |
| 12  | Headless preview browser download (`storage.googleapis.com/chrome-for-testing-public/...`)                                                                                                                    | `apps/server/src/preview/PreviewBrowser.ts:78-90`                                                                                                                                                                                                                            | First use of the preview/browser panel in non-Electron clients     | Avoid the feature, or pre-stage the browser **[I: find the cache path]**.                                                                                                                                          |
| 13  | Speech: cloud STT/TTS (OpenAI, x.ai, OpenRouter, ElevenLabs), local models (HuggingFace, GitHub `audio.cpp` releases)                                                                                         | `apps/server/src/speech/CloudSpeech.ts:134-539`, `LocalSpeechSynthesis.ts`, `SpeechModelStore.ts:312`, `packages/audio-cpp/src/runtime.ts:28,89`                                                                                                                             | Only when voice features are used                                  | Don't enable voice. **[V]**                                                                                                                                                                                        |
| 14  | Usage-limit readers for other providers (`chatgpt.com/backend-api/wham`, `api.anthropic.com/api/oauth/usage`, `cli-chat-proxy.grok.com`)                                                                      | `apps/server/src/usage/cliproxyApi.ts:127-380`; `provider/claudeResetCredits.ts:15`                                                                                                                                                                                          | Only with usage access granted for those providers                 | Not relevant when only Antigravity is enabled. `agy usage` itself needs Google access. Deny usage access. **[V]**                                                                                                  |
| 15  | Codex ChatGPT auth/models (`auth.openai.com`, `api.openai.com`)                                                                                                                                               | `CodexChatGptAuth.ts:38-219`, `CodexChatGptModels.ts:39`                                                                                                                                                                                                                     | Codex only                                                         | Disable Codex. **[V]**                                                                                                                                                                                             |
| 16  | Source-control integrations (GitHub/GitLab/Bitbucket/Azure/Forgejo/Linear/Jira APIs)                                                                                                                          | `packages/source-control-*`, `packages/issue-tracker-*`                                                                                                                                                                                                                      | When the user connects them; PR sync                               | Use internal GitLab/Forgejo endpoints, or don't connect. **[V]**                                                                                                                                                   |
| 17  | Expo / EAS device hosts (`api.expo.dev`)                                                                                                                                                                      | `apps/server/src/device/ExpoApi.ts:26`                                                                                                                                                                                                                                       | Device features (Labs)                                             | Off by default (`enableDeviceSupport:false`). **[V]**                                                                                                                                                              |
| 18  | Favicons via `www.google.com/s2/favicons?domain=…` and GitHub favicon CDN                                                                                                                                     | `packages/shared/src/favicon.ts:18-19, 81`; used by `apps/web/src/components/{RightPanelTabs,chat/MarkdownExternalLink,chat/TimelineToolActivityIcon}.tsx`                                                                                                                   | Rendering links                                                    | Offline it just shows broken icons. A webview CSP blocks them anyway. Optional patch to return null. **[V]**                                                                                                       |
| 19  | Open VSX theme search (`open-vsx.org/api`)                                                                                                                                                                    | `apps/web/src/openVsxThemes.ts:16, 283`                                                                                                                                                                                                                                      | Only when browsing themes                                          | Harmless. **[V]**                                                                                                                                                                                                  |
| 20  | Static outbound links (t3.codes, app stores, docs, MCP app directories)                                                                                                                                       | `apps/web/src/branding.ts`, `legalLinks.ts`, `components/mcp/mcpApps.ts`, …                                                                                                                                                                                                  | Click only                                                         | Harmless; optionally rebrand (TRADEMARK.md). **[V]**                                                                                                                                                               |
| 21  | Antigravity's own traffic (Google OAuth, model serving, possibly its telemetry)                                                                                                                               | Inside agy                                                                                                                                                                                                                                                                   | Every turn                                                         | Use `agent-platform` + ADC/API key with private Google access (B5). `AGY_CLI_DISABLE_AUTO_UPDATE=true` is already set. agy's telemetry knobs are **unknown**. **[I]**                                              |
| 22  | Desktop-only: electron-updater (GitHub), Clerk, crash/telemetry fds                                                                                                                                           | `apps/desktop/src/updates`, `apps/desktop/src/telemetry`                                                                                                                                                                                                                     | Desktop app                                                        | Not shipped in a VS Code extension. **[V]**                                                                                                                                                                        |

There is no Sentry or PostHog SDK in the server, web or desktop. "Sentry" grep hits are false positives in words like `isEntrypoint`. **[V]**

**Suggested extension-spawned server env for air-gap:** `T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 OTEL_SDK_DISABLED=true NODE_USE_ENV_PROXY=1 (if proxied) NODE_EXTRA_CA_CERTS=<corp CA>`. Plus seeded settings with `enableProviderUpdateChecks:false`, and a build without `.env`.

---

## D. Upstream sync risk: keeping the fork diff small

The upstream moves fast: commits land daily (`#51976` at HEAD), and the files involved are large and actively edited (e.g. `AntigravityInstallation.ts` 1884 lines, `antigravityAuthSupport.ts` 777, `settings.ts` 2200+).

1. **Put the extension in a new workspace package** (`apps/vscode/`, which `pnpm-workspace.yaml` `apps/*` already globs). It contains the extension host code, webview HTML, VSIX packaging scripts and a staging script that reuses `scripts/build-cli-archive.ts` (or `apps/server/scripts/cli.ts build` output). A new directory has zero merge conflicts.
2. **Prefer configuration to code for defaults and the air-gap:** seeded `settings.json` (B4), managed policy, env vars (C), and building without `.env`. These survive upstream merges untouched.
3. **Keep unavoidable patches small, env-gated and in leaf files:**
   - `apps/server/src/http.ts` `SPA_FRAME_HEADERS` (≈10 lines, gated by a new env var; default unchanged).
   - `apps/web/src/environments/primary/desktopAuth.ts`, `httpLayer.ts`, a new `embeddedHost.ts`, and a branch in `apps/web/src/localApi.ts` (≈60-100 lines total).
   - Optional: `antigravityAuthSupport.ts` for `GOOGLE_APPLICATION_CREDENTIALS` / `credentialsFile` (≈20 lines + a contract field in `packages/contracts/src/settings.ts`). This is the highest conflict risk because the area is under active development. Consider upstreaming it as an "Agent Platform service-account key file" feature. It fits upstream's "honest capabilities" direction, but read `docs/internals/03_providers.md` first.
4. **Upstreamable candidates** (to shrink the fork further):
   - An "embedded host" bearer mode plus a configurable `frame-ancestors`, framed as a generic "embed T3 in an IDE webview" feature.
   - A `T3CODE_POLICY_FILE` override.
   - A configurable Antigravity manifest/asset mirror (today the asset-URL prefix check in `antigravityCliRelease.ts:43` rejects mirrors).
5. **Avoid in the fork:**
   - Reordering `BUILT_IN_DRIVERS`, flipping default-enabled sets in contracts, or deleting provider packages. These conflict constantly, and the policy and settings achieve the same result.
   - Setting `VITE_HTTP_URL` / `VITE_WS_URL` (AGENTS.md "three ways to hurt yourself" #3).
   - Faking `window.desktopBridge`.
6. **Sync procedure:** follow `docs/user/custom-frontends.md` "Keep your fork up to date": add an `upstream` remote, `git fetch upstream --tags`, then rebase on release tags `v<version>`, `vp i`, `vp run typecheck`. Run `vp run check:changed` before pushing (AGENTS.md).
7. **Branding:** MIT covers the code, not the trademarks (`TRADEMARK.md`). Rename the extension and icons.

---

## Open questions / unknowns

1. **What agy (closed source) supports.**
   - Does it honour a Vertex or Gemini base-URL override, or PSC/private endpoints beyond DNS?
   - Which hosts does it contact for `agent-platform` (e.g. `{region}-aiplatform.googleapis.com`, `oauth2.googleapis.com`, `cloudcode-pa.googleapis.com`)?
   - Does it read `GOOGLE_APPLICATION_CREDENTIALS` / ADC as google-auth does? Does it honour `REQUESTS_CA_BUNDLE`?
   - Does it send its own telemetry, and can it be disabled?
   - Needs testing with a network capture on a connected machine before the air-gap rollout.
2. **Is agy distribution allowed internally?** Google's licence for re-hosting the `antigravity-public` artifacts is unknown. Is a "specific GCP Antigravity setup" (e.g. Gemini Enterprise `oauth-business`) usable without public internet? Browser OAuth to `accounts.google.com` is inherently online.
3. **Cookie/iframe behaviour in VS Code's Electron** (SameSite=Lax, third-party cookie policy, `Secure` cookies on `http://127.0.0.1`). I recommend avoiding cookies with the bearer patch; validate in a real VS Code build.
4. **Bearer session lifetime** for desktop-bootstrap exchanges. Desktop caches the token indefinitely (`DesktopLocalEnvironmentAuth.ts`), and `04_environment-auth.md` says desktop sessions "never self-renew". If they expire, the extension must re-exchange. Check `SessionStore` TTLs.
5. **`/oauth/token` request encoding** (JSON vs form) under Effect `HttpApi`. Verify against `packages/contracts/src/environmentHttp.ts:642-648` and a live server.
6. **Native addons on VS Code's runtime.** Not verified because `node_modules` isn't installed. Does node-pty 1.2-beta load under VS Code's Electron and Node 24 with `ELECTRON_RUN_AS_NODE`? What is the final VSIX size after pruning `@cursor/sdk`, `transcribe-cpp`, `playwright-core` and speech assets?
7. **Multi-window behaviour.** Share one server per machine (discover via `server-runtime.json` + `t3 auth session issue`), or use one base dir per window? Exit code 78 enforces single ownership.
8. **Windows parent-death.** `stopOnLauncherLoss` is disabled on win32 (`launcherWatch.ts`). The extension must kill the child reliably, e.g. a Job Object or explicit kill in `deactivate`.
9. **Whether `limits.updates.mode:"off"` suppresses the client's 5-minute `serverGetNpmRelease` polling** (C #9). If not, it needs a small patch or tolerance of the error.
10. **Preview browser cache location** for pre-staging chrome-headless-shell offline (C #12).
11. **Do Workers and `new URL(..., import.meta.url)` behave inside a cross-origin iframe in a VS Code webview?** Expected yes (same origin as the server), but unverified.
