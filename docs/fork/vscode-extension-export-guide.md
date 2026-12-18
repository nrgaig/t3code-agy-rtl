# How to export T3 Code as a VS Code extension (Antigravity-first, air-gapped)

> **Superseded (2026-12-17).** This file describes an earlier design (cloud sign-in managed by the
> product, older base commit). The current rules are in `.specify/memory/constitution.md` and
> `specs/`. Do not implement from this file.

Fork: `/workspaces/t3code-agy-rtl` (upstream `pingdotgg/t3code`, server and web `0.1.15`).
Audience: the fork developer who implements this.
Source: [t3code-investigation.md](t3code-investigation.md). This guide turns it into steps and checks each citation against the code.

Legend: **(unverified)** means not checked against code or a running build. Everything else was checked by reading the cited file and line.

---

## 0. Decided requirements and where they are covered

| #   | Requirement                                                                                   | Covered in                 |
| --- | --------------------------------------------------------------------------------------------- | -------------------------- |
| R1  | Bundled T3 server spawned by the extension host; T3 web UI in a webview panel; self-contained | §1, §3, §5, §6             |
| R2  | Antigravity is the default provider; other providers stay in the code                         | §8                         |
| R3  | Linux x64 only, including Remote-SSH and dev containers; one `linux-x64` VSIX                 | §3, §11                    |
| R4  | Restricted egress: no public internet, private reach to the GCP project                       | §9, §10                    |
| R5  | Antigravity CLI configured for enterprise GCP and a Vertex AI private endpoint                | §9                         |
| R6  | `agy` is pre-installed by IT; the extension never downloads or updates it                     | §8.1, §10 row 5, §13 (P-5) |
| R7  | ADC or workload identity; no key files; no personal Google OAuth                              | §8, §9                     |
| R8  | Outbound calls not needed for the model are off by default                                    | §10, §13 (P-3)             |
| R9  | Small upstream diff: new code in `apps/vscode`, config over code, env-gated patches           | §3, §13                    |

RTL/Hebrew UI is a separate story. See §15.

---

## 1. Overview and architecture

```
 VS Code window: extension host (Node or Electron-as-Node)
 ┌────────────────────────────────────────────────────────────┐
 │ apps/vscode/src/extension.ts                               │
 │   spawn(process.execPath, dist/bin.mjs, --bootstrap-fd 3)  │
 │   bootstrap JSON on fd 3  ──────────────┐                  │
 │   POST /oauth/token  -> bearer           │                  │
 │   webview panel  <──── postMessage ─────┼──┐               │
 └─────────────────────────────────────────┼──┼───────────────┘
                                           │  │
              ┌────────────────────────────▼──┼──────────────┐
              │ T3 server (bundled), 127.0.0.1:<port>        │
              │   /.well-known/t3/environment, /oauth/token  │
              │   /api/*, /ws, static web UI (dist/client)   │
              │   spawns ──▶ agy acp  (IT-installed, ACP)    │
              └──────────────────────────────┬───────────────┘
                                             │ private egress only
                                             ▼
                          Vertex AI / Google APIs via Private
                          Google Access, PSC, or a corporate proxy

 Webview (outer HTML, CSP-locked)
   └─ <iframe src="{asExternalUri(http://127.0.0.1:<port>)}/?t3-embed=vscode">
        T3 web UI on its own origin; bearer auth, no cookies
```

Facts this design depends on (details in the sections named):

- The server runs the same way desktop runs it: `dist/bin.mjs` with a one-line JSON bootstrap on fd 3 (§5).
- The UI runs in an iframe, which needs one env-gated server header change (§6.3).
- T3 never calls Google model APIs. `agy` does, using a profile T3 prepares for it (§9).

---

## 2. Prerequisites

- **Build machine:** Linux x64, Node `26.14.0` (root `package.json` `engines`), and `vp` (Vite+). Network access to npm is needed only at build time.
- **Target machines:** Linux x64, offline except for the private GCP route. Node is not required on PATH (§5.3).
- **Extension host Node:** the server requires Node `^22.16 || ^23.11 || >=24.10` (`apps/server/package.json` `engines`). Check `process.versions.node` at activation. The Electron-bundled Node version in VS Code is **(unverified)**.
- **No `.env` in the build tree.** The checkout has none today. Without one, T3 Connect, Clerk and the relay are not compiled in (§4, §10 row 2).
- **`agy` ≥ 1.5.1** installed by IT. Earlier builds allowlist editors and are refused (`AntigravityAcpSupport.ts:81-82`). Version 1.5.22+ is needed only for the usage-limit view (`antigravityUsageLimits.ts:34`).
- **GCP:** a project with Vertex AI enabled, a private route to it, and ADC or workload identity on the target host (§9).

### 2.1 Spec-kit mapping

The fork is managed with spec-kit. Use the feature list in `docs/fork/speckit-integration-guide.md` §2.2. This guide's phases map to those specs:

| Guide section                           | Spec dir                           | Notes                                                                            |
| --------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------- |
| Constitution first                      | `000` (no spec)                    | Air-gap and upstream-diff rules from the constitution draft apply to every phase |
| §8 seeded settings and default          | `001-antigravity-default-provider` | Config only; no code change                                                      |
| §10 egress baseline (env, P-3)          | `002-airgap-egress-baseline`       | Must land before §1-§6 ship, or §5 must reference its inventory                  |
| §9 GCP, ADC, private endpoint           | `003-gcp-enterprise-auth`          | Key-file path stays out (R7)                                                     |
| §8.1, §10 row 5 `agy` provisioning (R6) | `004-agy-runtime-provisioning`     | Hiding Install and explicit update checks is P-5                                 |
| §1-§7 extension shell                   | `005-vscode-extension-shell`       | Depends on 002 in the spec list                                                  |
| §11 VSIX packaging                      | `006-vscode-offline-packaging`     | SBOM and signing live here                                                       |
| §7 open-in-VS-Code editor               | `007-vscode-workspace-integration` | Optional, later                                                                  |

Run each spec through `/speckit-specify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-analyze`, then `/speckit-implement`. Finish with `/speckit-converge` until it reports converged. The guide's §12 checklist is the acceptance test for 005 and 006.

---

## 3. Phase 1: scaffold `apps/vscode`

Put all new code in `apps/vscode/`. `pnpm-workspace.yaml` already includes `apps/*`. This phase changes no upstream file.

```
apps/vscode/
  package.json        # extension manifest
  src/extension.ts    # activation, spawn, webview, bridge
  src/settings.ts     # reads t3.* settings; seeds settings.json
  scripts/stage.ts    # copies dist/bin.mjs, dist/client and externals into server/
  server/             # generated by stage.ts (gitignored)
```

`package.json` skeleton. Names are placeholders; rebrand per `TRADEMARK.md`.

```json
{
  "name": "t3code-antigravity",
  "displayName": "T3 Code (Antigravity)",
  "version": "0.1.15",
  "publisher": "your-org",
  "private": true,
  "main": "./dist/extension.js",
  "engines": { "vscode": "^1.150.0" },
  "activationEvents": ["onCommand:t3.open"],
  "contributes": {
    "commands": [{ "command": "t3.open", "title": "T3 Code: Open" }],
    "configuration": {
      "title": "T3 Code",
      "properties": {
        "t3.agyBinaryPath": {
          "type": "string",
          "default": "",
          "description": "Absolute path to the IT-installed agy. Empty means search PATH."
        },
        "t3.gcpProject": { "type": "string", "default": "" },
        "t3.gcpLocation": { "type": "string", "default": "us-central1" },
        "t3.proxy": {
          "type": "string",
          "default": "",
          "description": "HTTPS proxy for private egress, if required."
        },
        "t3.caBundle": {
          "type": "string",
          "default": "",
          "description": "Corporate CA bundle (SSL_CERT_FILE)."
        }
      }
    }
  }
}
```

`activationEvents` is a single command, not `*`, so the server starts only on use. **(unverified: implicit command activation on the chosen `engines.vscode`.)**

---

## 4. Phase 2: build the server and web client

Use the existing build. Do not reimplement it.

```bash
cd /workspaces/t3code-agy-rtl
vp i                                   # build machine only, never on targets
vp run --filter @t3tools/web build     # -> apps/web/dist   (package name from apps/web/package.json)
cd apps/server && node scripts/cli.ts build
#   "build" is a subcommand of scripts/cli.ts, not an npm script (scripts/cli.ts:69-102).
#   It runs `vp pack` (build:bundle) -> dist/bin.mjs, then copies apps/web/dist -> dist/client (lines 92-97).
```

The web build must run first, because the server build copies it. If `apps/web/dist` is missing, the server build skips the client silently (`scripts/cli.ts`, line 99 warning).

The VSIX payload is:

- `apps/server/dist/bin.mjs` and its chunks;
- `apps/server/dist/client/`;
- a `node_modules` tree with the runtime externals listed in `scripts/lib/cli-external-packages.ts`.

Run it with VS Code's own Node. This matches how desktop launches the server (§5.1).

The release archive (`scripts/build-cli-archive.ts`, flags `--platform`, `--arch`, `--version`, `--output-dir` at lines 715-721) makes a different artifact: a single-executable (SEA) tarball. It needs `node apps/server/scripts/cli.ts build-exe` and `vp run --filter t3 build` first, and calls `patchelf` on Linux. Use it only if you choose the SEA runtime. **(unverified: whether its staged `node_modules` can be reused for the Node payload.)**

### 4.1 Pruning for an Antigravity-only build

Candidates: `@cursor/sdk`, `transcribe-cpp` and `@transcribe-cpp/*`, speech assets, possibly `playwright-core`. Each loads lazily. Remove one at a time and start the server. **(unverified: none tested.)**

---

## 5. Phase 3: spawn the server with a bootstrap

### 5.1 Why this works

Desktop does this exactly. `DesktopBackendConfiguration.ts:540-590` builds the bootstrap and args, and `DesktopBackendManager.ts:469-540` writes it to fd 3. The server reads it with `--bootstrap-fd` (flag at `apps/server/src/cli/config.ts:62`; `readBootstrapEnvelope` at `apps/server/src/bootstrap.ts:74`).

In `mode: "desktop"` the run is wrapped in `stopOnLauncherLoss` (`apps/server/src/cli/server.ts:50`). It polls the parent PID every 2 s and exits when the parent changes (`apps/server/src/launcherWatch.ts`). It is skipped on Windows and when the parent PID is 1 or lower.

### 5.2 Bootstrap fields

Schema: `DesktopBackendBootstrap` in `packages/contracts/src/desktopBootstrap.ts`.

- **Required:** `mode` (`"desktop"`), `noBrowser`, `port`, `host`, `desktopBootstrapToken`, `tailscaleServeEnabled`, `tailscaleServePort`.
- **Optional:** `t3Home`, `desktopBootstrapSecret`, `desktopReadinessSecret`, `shellEnvironmentPrepared`, telemetry and browser fds.

Exit codes: `78` means the state directory belongs to another server. `77` means the managed policy refused the server (`desktopBootstrap.ts:6,8`).

`shellEnvironmentPrepared: true` skips PATH hydration from a login shell (`apps/server/src/os-jank.ts:158,187`). The extension sets it, so the server uses the PATH the extension host gives it. **(unverified: behaviour under Remote-SSH.)**

### 5.3 Activation sketch

Sketch only. It is not tested.

```ts
// apps/vscode/src/extension.ts
import * as vscode from "vscode";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import type { Writable } from "node:stream";

let server: ChildProcess | undefined;

export async function activate(context: vscode.ExtensionContext) {
  if (Number(process.versions.node.split(".")[0]) < 24) {
    throw new Error("T3 Code needs Node 24.10 or newer in the extension host.");
  }
  const baseDir = join(context.globalStorageUri.fsPath, "t3"); // never ~/.t3
  const port = await freePort();
  const token = randomBytes(32).toString("base64url");
  const entry = join(context.extensionPath, "server", "dist", "bin.mjs");

  server = spawn(process.execPath, [entry, "--bootstrap-fd", "3"], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      T3CODE_TELEMETRY_ENABLED: "false",
      DO_NOT_TRACK: "1",
      OTEL_SDK_DISABLED: "true",
    },
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  (server.stdio[3] as Writable).end(
    JSON.stringify({
      mode: "desktop",
      noBrowser: true,
      port,
      host: "127.0.0.1",
      t3Home: baseDir,
      desktopBootstrapToken: token,
      shellEnvironmentPrepared: true,
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
    }) + "\n",
  );
  // Next: poll /.well-known/t3/environment, exchange the token (§5.4), open the panel (§6).
}

export function deactivate() {
  server?.kill("SIGTERM");
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const addr = probe.address();
      probe.close(() => (typeof addr === "object" && addr ? resolve(addr.port) : reject()));
    });
  });
}
```

Notes:

- **Node on PATH is not needed.** `resolveNodeExecutable` returns `process.execPath` unless the process is a Node SEA. `HostProcess.IsExecutable` is `NodeSea.isSea()` (`packages/shared/src/HostProcess.ts:114-116`, `packages/shared/src/nodeRuntime.ts`). The Antigravity browser preflight runs with `ELECTRON_RUN_AS_NODE=1` (`antigravityEnvironment`, `antigravityAuthSupport.ts:201-238`), so it works even when `execPath` is the Electron binary. Avoid SEA here, because SEA needs a real `node` on PATH. **(unverified: run the preflight inside VS Code desktop.)**
- `ELECTRON_RUN_AS_NODE=1` matters only when `execPath` is Electron. It is harmless on VS Code Server.
- Kill the child in `deactivate()`. Windows is out of scope (R3), and its parent-loss watcher is off.
- `t3Home` keeps state out of `~/.t3`, the live install (see AGENTS.md, "Writing to the live install").
- **Multi-window:** one server per base dir. A second owner exits with `78`. Either share one server (read `<baseDir>/userdata/server-runtime.json`, path from `apps/server/src/config.ts`) or give each window its own base dir. The open question is in §14.

### 5.4 Token exchange

```
POST http://127.0.0.1:<port>/oauth/token
{ "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
  "subject_token": "<desktopBootstrapToken>",
  "subject_token_type": "urn:t3:params:oauth:token-type:environment-bootstrap",
  "requested_token_type": "urn:ietf:params:oauth:token-type:access_token" }
-> { "access_token": "..." }
```

- Route: `packages/contracts/src/environmentHttp.ts:642`. Grant and token-type constants: `packages/contracts/src/auth.ts:181,184`.
- Readiness probe: `GET /.well-known/t3/environment` (`environmentHttp.ts:621`).
- Body encoding (JSON or form) is **(unverified)**. Check it against a live server.
- Retry 502, 503 and 504 while the server starts. Desktop does the same.

---

## 6. Phase 4: webview panel with an iframe, plus the required patches

### 6.1 Why an iframe, not a direct bundle

Architecture 1 in investigation §A5, and the recommended one. The SPA keeps its normal `http://127.0.0.1:<port>` origin, so `/assets/*`, workers, history routing and the WebSocket path work unchanged. Loading the bundle straight into the webview (Architecture 2) breaks on each new worker or asset path. It is not used.

### 6.2 Webview setup

```ts
import { randomBytes } from "node:crypto";

const panel = vscode.window.createWebviewPanel("t3", "T3 Code", vscode.ViewColumn.One, {
  enableScripts: true,
  retainContextWhenHidden: true, // costs memory; without it the SPA reloads on tab switch (unverified)
  localResourceRoots: [],
});
const frameOrigin = (await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${port}`)))
  .toString(true)
  .replace(/\/$/, "");
const nonce = randomBytes(16).toString("base64");

panel.webview.html = `<!DOCTYPE html>
<html><head>
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; frame-src ${frameOrigin}; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';">
</head>
<body style="margin:0;height:100vh">
  <iframe id="t3" src="${frameOrigin}/?t3-embed=vscode" allow="clipboard-read; clipboard-write; microphone"
    style="border:0;width:100%;height:100%"></iframe>
  <script nonce="${nonce}">
    const vscodeApi = acquireVsCodeApi();
    const frame = document.getElementById("t3");
    const frameOrigin = "${frameOrigin}";
    // Host -> frame: the bearer token only. The target origin is pinned because the token is a credential.
    window.addEventListener("message", (event) => {
      if (event.source === frame.contentWindow || event.data?.type !== "t3:bearer") return;
      frame.contentWindow.postMessage(event.data, frameOrigin);
    });
    // Frame -> host: bridge requests. Accept only messages from the frame's origin.
    window.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow || event.origin !== frameOrigin) return;
      vscodeApi.postMessage(event.data);
    });
  </script>
</body></html>`;
```

Notes:

- `asExternalUri` maps the loopback port under Remote-SSH, WSL and dev containers (R3). The mapped origin goes in both `src` and the CSP. **(unverified: the mapped origin's form under Remote-SSH.)**
- The extension sends the token with `panel.webview.postMessage({ type: "t3:bearer", token })`. The web app asks for it on load, so a token sent before the frame is ready is not lost. **(unverified: the handshake is a design choice, not existing code.)**
- The token goes by `postMessage`, not the URL, so it stays out of history and logs.

### 6.3 Required server patch: P-1 (env-gated)

`apps/server/src/http.ts:885-888` defines `SPA_FRAME_HEADERS`: `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`. They are spread into HTML responses at lines 990 and 1019. Without a change, the iframe renders blank.

```ts
// apps/server/src/http.ts, SPA_FRAME_HEADERS (lines 885-888). Default behaviour unchanged.
const frameAncestors = process.env.T3CODE_FRAME_ANCESTORS; // e.g. "vscode-webview: vscode-file:"
// set   -> "frame-ancestors <value>", no X-Frame-Options
// unset -> today's "'none'" and DENY
```

`frame-ancestors` checks every ancestor, so the value must cover the webview document and the VS Code workbench. That is why the investigation proposes both schemes. **(unverified: read the real ancestor origins in a VS Code build with devtools, because webviews may be served from a CDN host.)**

### 6.4 Required web patches: P-2 (bearer mode for embedded hosts)

Browser sessions use `SameSite=Lax` cookies (`apps/server/src/auth/http.ts:220-225`, `sameSite` at line 223). A cookie is not sent from a frame whose top-level origin is `vscode-webview:`. The embedded client must use bearer auth.

| File (line)                                             | Change                                                                                                                                                                                                                                       |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| new `apps/web/src/environments/primary/embeddedHost.ts` | Embedded mode is `window.parent !== window` plus the `t3-embed` query flag (§6.2). Don't use `desktopBridge` for this: plain browsers don't have it either. Also owns the `postMessage` listener.                                            |
| `apps/web/src/environments/primary/desktopAuth.ts:3-10` | `readDesktopPrimaryBearerToken()` returns null when there is no `window.desktopBridge` (gate at lines 8-10). In embedded mode it returns the token from the parent. Accept only messages from `window.parent` whose origin is the webview's. |
| `apps/web/src/environments/primary/httpLayer.ts:8-18`   | `isSameOriginBrowserPrimary()` returns false in embedded mode. Otherwise the frame, which is same-origin with the server, takes the `credentials: "include"` branch.                                                                         |
| `apps/web/src/environments/primary/auth.ts:180`         | `fetchSessionState()` is reached from `bootstrapServerAuth` (`auth.ts:316`). It should need no change, since requests use the bearer-aware layer. **(unverified until the frame runs.)**                                                     |
| `apps/web/src/localApi.ts:20-37`                        | Embedded branch for `pickFolder` (line 20) and `openExternal` (line 29). Post to the parent instead of returning null or calling `window.open`.                                                                                              |

Do not fake `window.desktopBridge`. Its presence alone switches the app into Electron mode: hash routing (`apps/web/src/appInit.tsx:269`) and the `isElectron` flag (`apps/web/src/env.ts:2`).

Estimated size: about 60-100 web lines plus the P-1 block in the server.

---

## 7. Phase 5: the bridge (open link, folder picker)

The outer webview script relays messages between the frame and the extension host (§6.2). The web side must send the same shapes. The contract signatures it must match are `pickFolder(options?) => Promise<string | null>` (`packages/contracts/src/ipc.ts:1224`) and `openExternal(url) => Promise<boolean>` (`ipc.ts:1238`). Message names below are our design **(unverified until built)**.

```ts
// extension host
panel.webview.onDidReceiveMessage(async (msg) => {
  switch (msg.type) {
    case "openExternal": {
      // Same rule as the web fallback: http(s) only (`isWebUrl`, apps/web/src/browser/webUrl.ts:1).
      if (typeof msg.url !== "string" || !/^https?:\/\//i.test(msg.url)) break;
      await vscode.env.openExternal(vscode.Uri.parse(msg.url));
      break;
    }
    case "pickFolder": {
      const [uri] =
        (await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
        })) ?? [];
      panel.webview.postMessage({ type: "pickFolderResult", path: uri?.fsPath ?? null });
      break;
    }
  }
});
```

| Web capability      | Desktop method                                                     | Embedded equivalent                                                             |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Open external URL   | `openExternal`                                                     | `vscode.env.openExternal` (above)                                               |
| Folder picker       | `pickFolder`                                                       | `showOpenDialog` (above), or `t3 project add <path>` for workspace folders      |
| Notifications       | `setNotificationBadge`                                             | optional `showInformationMessage`                                               |
| Updates             | `getUpdateState`, `checkForUpdate`                                 | hidden (no network)                                                             |
| Context menu        | `showContextMenu`                                                  | DOM fallback (already the web default)                                          |
| SSH, WSL, Tailscale | many                                                               | not needed; VS Code Remote covers it                                            |
| Preview browser     | `preview.*`                                                        | disabled (Chrome download, §10 row 12)                                          |
| Open file at line   | editor CLI (`packages/contracts/src/editor.ts`, Antigravity entry) | better: `vscode.window.showTextDocument` through a bridge hook **(unverified)** |

---

## 8. Phase 6: seed settings and policy (Antigravity default, no code change)

Desktop's defaults make Codex the first choice. Two things change that, and both are config:

- Antigravity is in `DEFAULT_DISABLED_PROVIDER_DRIVERS` (`packages/contracts/src/settings.ts:1975-1980`). Codex and Claude are in `DEFAULT_ENABLED_DEFAULT_INSTANCES` (lines 1982-1987).
- The default selection is the first healthy instance in `BUILT_IN_DRIVERS` (`apps/server/src/provider/builtInDrivers.ts:31-42`), where Codex is first.

### 8.1 Seed `settings.json`

Write `<baseDir>/userdata/settings.json` before the first start. The path comes from `settingsPath` in `apps/server/src/config.ts`. **Decision:** write it only when the file is absent, so user changes survive restarts.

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
        "binaryPath": "/opt/agy/bin/agy"
      },
      "environment": [{ "name": "SSL_CERT_FILE", "value": "/etc/ssl/corp-ca.pem" }]
    },
    "codex": { "driver": "codex", "enabled": false },
    "claudeAgent": { "driver": "claudeAgent", "enabled": false }
  },
  "defaultModelSelection": { "instanceId": "antigravity", "model": "antigravity-default" },
  "textGenerationModelSelection": { "instanceId": "antigravity", "model": "antigravity-default" },
  "enableProviderUpdateChecks": false
}
```

- `providerInstances` is a record keyed by instance id (`settings.ts:1684`). Each entry is `ProviderInstanceConfig` (`packages/contracts/src/providerInstance.ts:79`). Its `config` is the driver's own schema, `AntigravitySettings` (`settings.ts:911-999`). Its `environment` is an array of `{ name, value, sensitive? }`.
- `defaultModelSelection` (`settings.ts:1518`) and `textGenerationModelSelection` (`settings.ts:1646`). `antigravity-default` is `ANTIGRAVITY_DEFAULT_MODEL` (`packages/contracts/src/model.ts:150`).
- `enableProviderUpdateChecks` (`settings.ts:1473`, default `true`). Setting it to `false` stops background checks. The explicit paths are in §10 row 5.
- Text generation (titles, commit messages) through agy is available only when the profile's `config/hooks.json` and `config/mcp_config.json` are absent (`apps/server/src/textGeneration/AntigravityTextGeneration.ts:72-80`). A corporate `~/.gemini` config can switch it off. **(unverified: with a real profile.)**

### 8.2 Managed policy (enterprise, preferred where IT can deploy it)

Schema: `ManagedPolicyDocument` in `packages/contracts/src/managedPolicy.ts:129`. Docs: `docs/user/managed-policy.md`. The file is `/etc/t3code/policy.json` on Linux, with no env override (`packages/shared/src/managedPolicyFile.ts:35-46`).

```json
{
  "schemaVersion": 1,
  "organization": "Example Org",
  "settings": {
    "enableProviderUpdateChecks": { "value": false, "locked": true },
    "defaultModelSelection": {
      "value": { "instanceId": "antigravity", "model": "antigravity-default" },
      "locked": false
    }
  },
  "limits": {
    "providers": {
      "allowedDrivers": ["antigravity"],
      "instances": { "antigravity": { "locked": true, "binaryPath": "/opt/agy/bin/agy" } }
    },
    "telemetry": false,
    "connect": false,
    "clients": ["desktop", "local-browser"],
    "updates": { "mode": "off" }
  }
}
```

- `settings` keys are dot paths into the encoded server settings. Each value is `{ value, locked }`. `locked: true` also locks child paths (`isManagedSettingPath`, `managedPolicy.ts:160`).
- `allowedDrivers` hides other providers. **No policy field hides one Antigravity sign-in method**, so `oauth-personal` and `oauth-business` remain selectable unless a setting is locked. **(unverified: whether locking `providerInstances` covers `authMethod`.)**
- `clients` lists which client kinds the server accepts. The embedded frame is probably `local-browser`. **(unverified.)**
- `updates.mode: "off"` does **not** stop the npm release check (§10 row 9). It is enforced only by `cloud/selfUpdate.ts` and `cli/update.ts`.

Decision: use the seeded settings for the default. Use the policy where IT can deploy `/etc/t3code/policy.json`. Do not patch code for defaults (R9).

---

## 9. Phase 7: Antigravity on enterprise GCP (Vertex AI, ADC)

### 9.1 What the code already does

The sign-in method `agent-platform` ("Agent Platform (Vertex AI)") takes a project and a location. T3 writes them to the profile's `settings.json` as `{"auth":{"type":"agent-platform"},"gcp":{"project":…,"location":…}}`. That is written by `antigravityProfileSettings` (`apps/server/src/provider/antigravityAuthSupport.ts:145-155`). Validation is in `antigravityAuthConfigIssue` (lines 124-140). agy receives its environment from `antigravityEnvironment` (lines 201-238), with `extendEnv: false` (`buildAntigravityAcpSpawnInput`, lines 575-602).

| Need                                              | State                                                                                                                                                                                                                                   | Action                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Vertex AI project and region                      | Supported (above)                                                                                                                                                                                                                       | Seed settings (§8.1)                                 |
| ADC from the gcloud well-known file               | Expected to work if agy reads `~/.config/gcloud/application_default_credentials.json` **(unverified)**. `HOME` and `CLOUDSDK_CONFIG` are not stripped (`antigravityAuthSupport.ts:62-81`).                                              | Provision ADC for the service user                   |
| Workload identity on GCE or GKE (metadata server) | Works without env vars **(unverified)**                                                                                                                                                                                                 | Nothing                                              |
| Proxy                                             | `HTTPS_PROXY` and `NO_PROXY` pass through to agy. The T3 server uses them when `NODE_USE_ENV_PROXY=1` (`apps/server/src/outboundHttp.ts:15-41`).                                                                                        | Set in the server env and the instance `environment` |
| Custom CA                                         | agy honours `SSL_CERT_FILE` and `SSL_CERT_DIR`. An explicit value stops T3 from auto-setting one (`antigravityEnvironment`). Otherwise T3 uses the first system bundle it finds on Linux (`resolveAntigravityCaBundle`, lines 242-265). | Set `SSL_CERT_FILE` to the corporate bundle          |

### 9.2 No service-account key path

R7 forbids key files. T3 strips `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_GENAI_USE_VERTEXAI` and related keys from agy's environment, case-insensitively (`removedEnvironmentKeys`, `antigravityAuthSupport.ts:62-81`, the credentials key at line 65). Instance environment cannot override that, because the removal runs after the merge. So the investigation's stripping patch, a new `credentialsFile` setting of about 20 lines, is **not part of this plan**. It is P-4 in §13, held in reserve.

**Risk:** workload identity _federation_ for non-GCP hosts points `GOOGLE_APPLICATION_CREDENTIALS` at a credential-configuration file. That is not a key file, but it is stripped. If the target needs federation, P-4 is required, and R7 must be read with IT. **(unverified: which path IT uses.)**

### 9.3 Private endpoint for Vertex AI

T3 has no setting for endpoints. agy picks them. The least-invasive option is DNS: Private Google Access or PSC so that `{region}-aiplatform.googleapis.com`, `oauth2.googleapis.com` and `sts.googleapis.com` resolve to private addresses. No code change. **(unverified: confirm agy's hosts with a network capture on a connected machine.)**

If agy honours a base-URL variable for Vertex, pass it through instance `environment`. It must not be in `removedEnvironmentKeys`. **(unverified.)**

### 9.4 Sign-in methods to avoid

- `agent-platform` needs no browser sign-in.
- `oauth-personal` ("Google account") and `oauth-business` ("Gemini Enterprise") call `accounts.google.com`. They violate R4 and R7.
- Seeding `authMethod` only sets the default. A user can still change it in the UI unless a policy lock covers it (§8.2, **unverified**). Treat this as a known gap until verified.

---

## 10. Phase 8: air-gap hardening

### 10.1 Environment for the spawned server and agy

```
T3CODE_TELEMETRY_ENABLED=false       # apps/server telemetry flag (packages/shared/src/otelEnvironment.ts:352)
DO_NOT_TRACK=1                       # cross-tool opt-out (otelEnvironment.ts:345-347)
OTEL_SDK_DISABLED=true               # OpenTelemetry off (otelEnvironment.ts:263)
NODE_USE_ENV_PROXY=1                 # only when a proxy is required
HTTPS_PROXY=http://proxy:3128        # only when required
NO_PROXY=127.0.0.1,localhost
NODE_EXTRA_CA_CERTS=/etc/ssl/corp-ca.pem
SSL_CERT_FILE=/etc/ssl/corp-ca.pem  # passed through to agy in the instance environment
AGY_CLI_DISABLE_AUTO_UPDATE=true    # set by T3 for agy (antigravityEnvironment); keep it
# T3CODE_NPM_RELEASE_CHECK=off      # after P-3 lands (§13)
```

### 10.2 Outbound inventory (non-test code)

Build time: no `.env` means no relay, Clerk or OTLP build values. `.env.example` says so ("remove or comment them out to build with cloud features disabled"). `scripts/lib/public-config.ts:24-40` reads `.env` and `.env.local` only. No build config bakes in a default relay or Clerk key.

Rows marked ✓ were checked against the cited line. The others use the investigation's ranges.

| #    | Outbound call                                  | Where                                                                                                                                                                                                                                                                              | Off-switch for this deployment                                                                                                                                                                                                                               |
| ---- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 ✓  | Product analytics to `https://ingest.t3.codes` | `apps/server/src/telemetry/AnalyticsService.ts:71-75` (host at 74-75, key at 71-72)                                                                                                                                                                                                | `T3CODE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1`. Redirect with `T3CODE_TELEMETRY_HOST`.                                                                                                                                                                 |
| 2    | Relay and T3 Connect                           | `apps/server/src/cloud/publicConfig.ts:105` (`T3CODE_RELAY_URL`), `CloudLink.ts:302`                                                                                                                                                                                               | No `.env` at build time. Never set `T3CODE_RELAY_URL`. Policy `connect:false`.                                                                                                                                                                               |
| 3    | Relay tracing (Axiom)                          | `publicConfig.ts:85-101`                                                                                                                                                                                                                                                           | No build values. `OTEL_SDK_DISABLED=true`.                                                                                                                                                                                                                   |
| 4 ✓  | Model manifest from GitHub raw                 | `apps/server/src/provider/ModelManifest.ts:28-29`, gate at `:254`                                                                                                                                                                                                                  | `enableProviderUpdateChecks:false`. The bundled manifest still works.                                                                                                                                                                                        |
| 5 ✓  | Antigravity CLI manifest and download          | `antigravityCliRelease.ts:3-4, 43`; `AntigravityInstallation.ts:158` (gate), `1497-1502` (skips when not explicit), `1520` (fetch), `1180-1320` (download)                                                                                                                         | Background checks stop with `enableProviderUpdateChecks:false`. **An explicit user check still fetches.** `binaryPath` set means `resolve` never reaches the managed download (`AntigravityInstallation.ts:919-944`). Hide Install and explicit checks: P-5. |
| 6 ✓  | Vendor install scripts                         | `packages/shared/src/vendorCliInstall.ts:8-20` (claude, codex, antigravity)                                                                                                                                                                                                        | Never run Install. Hide with P-5.                                                                                                                                                                                                                            |
| 7 ✓  | Other provider installers and maintenance      | `CodexInstallation.ts:44-45`, `Drivers/CodexDriver.ts:120`, `Drivers/ClaudeMaintenance.ts:21`, `packages/provider-fx/src/server/maintenance.ts:19`, `packages/provider-muse/src/server/maintenance.ts:104`                                                                         | Disable those instances (§8.1)                                                                                                                                                                                                                               |
| 8 ✓  | ACP registry index                             | `packages/provider-acp-registry/src/server/AcpRegistrySupport.ts:53`                                                                                                                                                                                                               | Keep `acpRegistry` out of `allowedDrivers`                                                                                                                                                                                                                   |
| 9 ✓  | npm release check                              | `apps/server/src/cloud/npmRelease.ts:66` (fallback `https://registry.npmjs.org/t3/<spec>`, 15 s timeout). Runs `npm view` first when npm is on PATH. RPC `serverGetNpmRelease` in `ws.ts:3569`. Client poll every 5 min (`packages/client-runtime/src/state/server.ts:2109-2114`). | **Policy does not stop it.** `policy/managedUpdates.ts` is used only by `cloud/selfUpdate.ts` and `cli/update.ts`. Needs **P-3**, or an internal registry via `npm_config_registry`.                                                                         |
| 10   | Server self-update (GitHub)                    | `packages/shared/src/cliRelease.ts`                                                                                                                                                                                                                                                | Not used by an extension-spawned server                                                                                                                                                                                                                      |
| 11   | LiteLLM prices (GitHub raw)                    | `apps/server/src/usage/UsageService.ts:86-88`                                                                                                                                                                                                                                      | Fails gracefully. Costs show as unknown.                                                                                                                                                                                                                     |
| 12 ✓ | Preview browser download                       | `apps/server/src/preview/PreviewBrowser.ts:88` (chrome-for-testing on `storage.googleapis.com`)                                                                                                                                                                                    | Do not use the preview feature                                                                                                                                                                                                                               |
| 13   | Speech (cloud and local models)                | `apps/server/src/speech/*`, `packages/audio-cpp/src/runtime.ts:28,89`                                                                                                                                                                                                              | Do not enable voice                                                                                                                                                                                                                                          |
| 14   | Usage readers for other providers              | `apps/server/src/usage/cliproxyApi.ts`                                                                                                                                                                                                                                             | Deny usage access for those providers                                                                                                                                                                                                                        |
| 15   | Codex ChatGPT auth                             | `CodexChatGptAuth.ts`                                                                                                                                                                                                                                                              | Disable Codex                                                                                                                                                                                                                                                |
| 16   | Source-control and issue trackers              | `packages/source-control-*`, `packages/issue-tracker-*`                                                                                                                                                                                                                            | Don't connect them                                                                                                                                                                                                                                           |
| 17 ✓ | Expo device hosts                              | `apps/server/src/device/ExpoApi.ts:26`                                                                                                                                                                                                                                             | Off by default (`enableDeviceSupport:false`)                                                                                                                                                                                                                 |
| 18 ✓ | Favicons (Google s2, GitHub CDN)               | `packages/shared/src/favicon.ts:18-19, 81`                                                                                                                                                                                                                                         | The webview CSP blocks them. An optional patch can return null.                                                                                                                                                                                              |
| 19   | Open VSX theme search                          | `apps/web/src/openVsxThemes.ts`                                                                                                                                                                                                                                                    | Only when browsing themes                                                                                                                                                                                                                                    |
| 20   | Static outbound links                          | `apps/web/src/branding.ts`, `legalLinks.ts`                                                                                                                                                                                                                                        | Click-only. Harmless.                                                                                                                                                                                                                                        |
| 21   | agy's own traffic (model, auth, any telemetry) | inside agy                                                                                                                                                                                                                                                                         | Use `agent-platform` over the private route (§9). agy's telemetry switches are **unknown**.                                                                                                                                                                  |

Not shipped in the extension: desktop-only updaters, Clerk, and crash-telemetry file descriptors (`apps/desktop/src/updates`, `apps/desktop/src/telemetry`).

### 10.3 Packaging gate

Before shipping, list every URL in the built server and confirm each is in the table above:

```bash
grep -RhoE 'https?://[a-zA-Z0-9.-]+' apps/vscode/server/dist | sort | uniq -c | sort -rn
```

**(unverified: not run.)**

---

## 11. Phase 9: package the linux-x64 VSIX

```bash
cd /workspaces/t3code-agy-rtl/apps/vscode
node scripts/stage.ts --platform linux --arch x64     # new script: builds server/ from §4 outputs
# bundle src/extension.ts -> dist/extension.js (bundler choice open: vp pack or esbuild) (unverified)
npx @vscode/vsce package --target linux-x64 --out ../../release/t3code-linux-x64.vsix
```

- `@vscode/vsce` is not a repo dependency today. Add it as a `devDependency` of `apps/vscode` first. **(unverified: `--target` on the pinned version.)**
- Build on linux-x64 so the staged native addons match the target. The repo's `pnpm-workspace.yaml` `allowBuilds` already sets `node-pty: true` and `koffi: false`.
- Install with `code --install-extension t3code-linux-x64.vsix`. No marketplace. Remote-SSH and dev containers need the same VSIX in the remote extension host.

Not in this phase: SBOM and signing (spec `006`, §2.1).

---

## 12. Phase 10: offline verification checklist

Run on a machine with no public internet, only the private GCP route.

- [ ] `binaryPath` points to an installed agy at 1.5.1 or newer. No `agy update` and no install prompt appear.
- [ ] The extension starts the server. `GET http://127.0.0.1:<port>/.well-known/t3/environment` answers.
- [ ] The token exchange returns an access token. The webview shows the T3 UI, not a blank frame (P-1 in place).
- [ ] The composer defaults to Antigravity. Codex and Claude instances are off.
- [ ] A prompt completes through Vertex AI. Confirm the route with `ss -tnp` or the proxy log.
- [ ] A network capture shows no connection to `ingest.t3.codes`, `raw.githubusercontent.com`, `registry.npmjs.org` (until P-3), `antigravity.google`, `accounts.google.com`, or any public `storage.googleapis.com` host.
- [ ] Remote-SSH: the frame loads through `asExternalUri`.
- [ ] "Open link" works through the bridge (§7).
- [ ] The state directory is under `globalStorageUri`, not `~/.t3`.

For a first check with no fork patches, run `t3 serve --base-dir <isolated> --port <p> --host 127.0.0.1` (`apps/server/src/cli/server.ts:83`). This is Architecture 0 in investigation §A5. It shows whether the air-gap and agy setup work before the iframe exists.

---

## 13. Upstream sync and the patch register

- New code lives only in `apps/vscode/`. It can't conflict with upstream.
- Prefer config: seeded settings, managed policy, environment variables, and a build with no `.env`.
- Keep the upstream diff to the patches below. Each is small and leaves the default behaviour unchanged unless its env var is set.

| ID  | Where                                                                                                           | Change                                                              | Status                                                                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-1 | `apps/server/src/http.ts:885-888` (applied at 990, 1019)                                                        | `T3CODE_FRAME_ANCESTORS` replaces `frame-ancestors 'none'`/DENY     | Required (§6.3)                                                                                                                                   |
| P-2 | `apps/web/src/environments/primary/{embeddedHost (new), desktopAuth, httpLayer}.ts`, `apps/web/src/localApi.ts` | Bearer mode for embedded hosts                                      | Required (§6.4)                                                                                                                                   |
| P-3 | `apps/server/src/cloud/npmRelease.ts` (`get`, used by `ws.ts:3569`)                                             | Env-gated off switch, e.g. `T3CODE_NPM_RELEASE_CHECK=off`           | Required for R8. Policy does not cover it (§10 row 9).                                                                                            |
| P-4 | `apps/server/src/provider/antigravityAuthSupport.ts` and `packages/contracts/src/settings.ts`                   | `credentialsFile` pass-through for `GOOGLE_APPLICATION_CREDENTIALS` | Contingent. Only if R7 is overruled (§9.2).                                                                                                       |
| P-5 | `apps/web` settings and `apps/server` provider routes                                                           | Hide Install and explicit update checks for Antigravity             | Conditional. Use policy first. Verify whether `allowedDrivers` or `binaryPath` hides them. If not, this patch is needed for R6. **(unverified.)** |

Avoid in the fork:

- reordering `BUILT_IN_DRIVERS`, changing the default-enabled sets in contracts, or deleting provider packages (constant conflicts; policy and settings do the same job);
- setting `VITE_HTTP_URL` or `VITE_WS_URL` (bakes in localhost; AGENTS.md "three ways to hurt yourself");
- faking `window.desktopBridge` (§6.4).

Sync: `git remote add upstream https://github.com/pingdotgg/t3code.git` (the checkout has only `origin`, which points at the fork). Rebase the patches onto release tags. Follow `docs/user/custom-frontends.md`, section "Keep your fork up to date". Run `vp run check:changed` before pushing (AGENTS.md).

Upstreamable later: embedded bearer mode with configurable `frame-ancestors`; a `T3CODE_POLICY_FILE` override; a configurable Antigravity manifest mirror (`antigravityCliRelease.ts:43` only accepts the public storage prefix).

---

## 14. Known unknowns and risks

1. **What agy supports** (closed source): a Vertex base-URL override, which hosts it contacts, whether it reads ADC from the gcloud file, whether it honours `SSL_CERT_FILE`, and its telemetry. Capture the network on a connected machine before rollout.
2. **Re-hosting agy:** Google's licence for internal mirrors of the `antigravity-public` artifacts is unknown.
3. **Frame and cookie behaviour** in VS Code's Electron (`SameSite`, `Secure` on `http://127.0.0.1`). The bearer path avoids cookies. Verify in a real build.
4. **Bearer lifetime:** how long a desktop-bootstrap exchange lasts. Check `SessionStore` TTLs. If it expires, the extension must exchange again.
5. **Native addons on VS Code's runtime** (node-pty, koffi, ffi-rs). `node_modules` is not installed in this checkout, so this is untested.
6. **VSIX size** after pruning (§4.1).
7. **Multi-window:** one server per base dir (exit 78), or one shared server. Pick one before §5 ships.
8. **Windows:** out of scope (R3). The parent-loss watcher is off on win32, so the extension must kill the child itself.
9. **Policy vs. npm poll:** answered. `updates.mode: "off"` does not stop it. P-3 is needed (§10 row 9).
10. **Workload identity federation** needs P-4 (§9.2).
11. **Workers and `import.meta.url` URLs** inside a cross-origin frame in a webview. Expected to work, unverified.
12. **Electron Node version** must satisfy `>=24.10` (§2, §5.3). Verify in the extension host.
13. **Text generation** via agy is off when the profile has `config/hooks.json` or `config/mcp_config.json` (§8.1).

---

## 15. Future work

- RTL and Hebrew UI support is a separate user story. Not covered here.
