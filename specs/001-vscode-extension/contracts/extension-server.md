# Contract: extension, server, staged client

This is the shared interface between the parallel task groups. Change it here first.

## 1. Staged package layout (and `.vsix` content)

```text
package.json            from apps/vscode/extension.manifest.json, version from the release tag
dist/extension.js       bundled from apps/vscode/src
media/                  own icons
README.md, LICENSE      unofficial-fork statement; upstream MIT licence
server/package.json     runtime externals only
server/node_modules/    prod install for the target platform
server/dist/bin.mjs     upstream server build
server/dist/client/     upstream web build, modified by stage.ts (section 6)
```

`vp run` never sees `apps/vscode` as a package: it has no `package.json`, so the lockfile is untouched.

## 2. Data

Under `context.globalStorageUri` (on the machine running the extension host):

| Path                        | Content                                      |
| --------------------------- | -------------------------------------------- |
| `t3/`                       | server `--base-dir`; state in `t3/userdata/` |
| `t3/userdata/settings.json` | seeded once (section 3)                      |
| `port`                      | decimal port, reused on every launch         |
| `server.log`                | server stdout/stderr, truncated per launch   |

## 3. Seeded settings

Written atomically (temp file, rename) before the server starts, only if the file does not exist.

```json
{
  "providerInstances": {
    "antigravity": {
      "driver": "acpRegistry",
      "displayName": "Antigravity",
      "enabled": true,
      "config": {
        "source": "local",
        "commandPath": "agy",
        "commandArgs": ["acp", "--process-per-session", "--disable-telemetry"]
      }
    },
    "codex": { "driver": "codex", "enabled": false },
    "claudeAgent": { "driver": "claudeAgent", "enabled": false }
  },
  "defaultModelSelection": { "instanceId": "antigravity", "model": "default" },
  "textGenerationModelSelection": { "instanceId": "antigravity", "model": "default" },
  "enableProviderUpdateChecks": false,
  "enableAgentBrowserAccess": false,
  "automaticGitFetchInterval": 0
}
```

The instance id `antigravity` deliberately replaces the built-in driver's default instance, so its
installer and sign-in UI do not appear. The seeded instance has the sign-in controls of any local ACP
command. All other drivers are disabled by upstream default.

## 4. Launch

```text
process.execPath server/dist/bin.mjs --bootstrap-fd 3 --mode desktop --host 127.0.0.1
  --port <port> --base-dir <globalStorage>/t3 --no-browser
  [--auto-bootstrap-project-from-cwd]          only when a folder is open
cwd = first workspace folder, else globalStorage
```

fd 3 receives one `DesktopBackendBootstrap` JSON line
(`packages/contracts/src/desktopBootstrap.ts`): `mode:"desktop"`, `noBrowser:true`, `port`, `host`,
`t3Home`, `desktopBootstrapToken`, `desktopBootstrapSecret` (random per launch),
`shellEnvironmentPrepared:true`, `tailscaleServeEnabled:false`, `tailscaleServePort`.

- Flags are used (not only bootstrap) because a user's `T3CODE_*` variables outrank bootstrap values.
- A fresh webview load derives a token with `currentDesktopBootstrapToken(secret, now)`
  (`packages/shared/src/desktopBootstrapToken.ts`).
- Ready when `GET /.well-known/t3/environment` returns 200.
- Exit code 78 (`SERVER_EXIT_CODE_STATE_DIR_OWNED`): another window owns the data. Retry briefly (a
  reload may still be shutting down), then show "open in another window" with Retry.
- The server exits by itself when the extension host dies; `deactivate()` also stops the captured
  child.

## 5. Server environment

```text
serverEnv = copy of the extension host env
delete every T3CODE_* and VITE_* key
set ELECTRON_RUN_AS_NODE=1
    T3CODE_EMBED_FRAME_ANCESTORS="vscode-webview: vscode-file:"
    T3CODE_AIRGAP=1
    T3CODE_TELEMETRY_ENABLED=false
    DO_NOT_TRACK=1
    OTEL_SDK_DISABLED=true
set T3CODE_HOST_ENV_RESTORE = JSON { <every key deleted or set above>: <original value or null> }
```

### Gates read by the server (all off when unset)

| Variable                       | Effect                                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `T3CODE_EMBED_FRAME_ANCESTORS` | HTML: `frame-ancestors <value>`, no `X-Frame-Options`. Session cookie: `SameSite=None; Secure; Partitioned`, no `Expires` |
| `T3CODE_HOST_ENV_RESTORE`      | Local ACP commands, `agy` included, get the extension host's environment back: see below                                  |
| `T3CODE_AIRGAP`                | No ACP registry fetch, no price-table fetch, no preview-browser download, no `codex` run or managed Codex update at boot  |

The restore is applied where `AcpRegistryCatalog.resolve` builds the local spawn (every `agy` process
goes through it):

1. Start from the environment upstream would pass (server env plus the instance's own variables).
2. For each entry of `T3CODE_HOST_ENV_RESTORE`: set the original value, or delete when `null`.
   Variables the provider instance itself overrides are left as configured.
3. Delete `T3CODE_HOST_ENV_RESTORE`.

The sign-in terminal uses that resolved environment too, without the server's underneath.

Everything upstream adds afterwards stays: `MISE_OFFLINE` for probes, and `T3CODE_THREAD_ID` and
`T3_ACP_MCP_*` for sessions. Sessions, MCP servers (T3's and the user's), instructions,
authentication and sign-in are upstream's, unchanged.

`T3CODE_EMBED_FRAME_ANCESTORS` is confirmed in VS Code desktop: the frame's ancestors are two
`vscode-webview://` documents under `vscode-file://vscode-app`, so both schemes are needed. P1 and P2
read it once at server start.

Expected residue on `agy`'s environment: what `/bin/sh` itself exports (`PWD`, `SHLVL`, `_`) and
`XDG_RUNTIME_DIR` from the existing process-scope launcher.

## 6. Staged client changes (packaging time, no web source edits)

`stage.ts` edits the copied `server/dist/client`. Every edit asserts that it matched; a miss fails
the build.

1. First in `<head>` of `index.html`: CSP meta
   `img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:`
   then `<script src="/fork-embed.js"></script>`.
2. Last in `<head>`: `<link rel="stylesheet" href="/fork-rtl.css">`.
3. Branding: replace icons and manifest names; replace "T3 Code" with "frosty-agy-rtl", "T3 Connect"
   with "Connect", and the `T3Wordmark` SVG path and viewBox with an own glyph, in all text assets.

`fork-embed.js` (classic script, runs before the app):

- If `localStorage["t3code:client-settings:v1"]` is absent, write
  `{"onboardingCompletedAt":"<now ISO>"}`.
- When framed (`window.parent !== window`), route `a[target=_blank]` clicks and `window.open` to the
  parent. `window.open("")` returns a stub that supports what `apps/web/src/localApi.ts`
  `openExternal` does with it.
- When framed, `navigator.clipboard` (`writeText`, `readText`, text-only `write`) goes through the
  §7 clipboard messages, because VS Code refuses clipboard access to the nested frame. On macOS it
  also handles Cmd+C/X/V, which never reach the frame. It accepts a read result only when
  `event.source` is the parent.

## 7. Webview messages

| From                 | Message                                                          | Handling                                                                                                                                                                          |
| -------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| iframe to webview    | `{ "type": "t3fork:open-external", "url": string }`              | accept only if `event.source` is the iframe and `event.origin` is the pinned origin; forward                                                                                      |
| webview to extension | same                                                             | `openExternal` only for `http:` and `https:`                                                                                                                                      |
| webview to extension | `{ "type": "t3fork:retry" }`                                     | restart the launch                                                                                                                                                                |
| iframe to webview    | `{ "type": "fork:clipboard-write", "text": string }`             | same source and origin check; forward                                                                                                                                             |
| iframe to webview    | `{ "type": "fork:clipboard-read", "id": number \| string }`      | same source and origin check; forward                                                                                                                                             |
| webview to extension | the two above                                                    | `vscode.env.clipboard`                                                                                                                                                            |
| iframe to webview    | `{ "type": "fork:clipboard-read-image", "id" }`                  | same source and origin check; the webview itself reads the image (`vscode.env.clipboard` is text-only) and replies `fork:clipboard-read-result` with `image` to the pinned origin |
| extension to webview | `{ "type": "fork:clipboard-read-result", "id", "text": string }` | accept only with the webview's own `event.origin` and not from the iframe; post to the iframe with the pinned origin as target                                                    |

The iframe: `src = <asExternalUri origin>/#token=<token>`,
`allow="clipboard-read; clipboard-write; local-network-access"`. Webview CSP:
`default-src 'none'; frame-src <origin>; script-src 'nonce-<n>'; style-src 'unsafe-inline'`.
The token is never written to disk, webview state or logs.
