# Research: VS Code extension, `agy acp`, air gap, inbox and RTL

Base: upstream v0.1.16. Consolidates three source-reading studies (ACP, packaging, inbox/RTL).
**[V]** verified in source or an installed artefact; **[I]** inferred, needs a test. `agy` is not
installed on the dev machine; nothing was run against it.

## R1 Runtime

- **Decision**: run the bundled server with `process.execPath` + `ELECTRON_RUN_AS_NODE=1`.
- **Rationale**: nothing to ship. VS Code 1.151.0 (desktop and server) has Node 24.22.3 with
  `node:sqlite` [V]; 1.125 is the first with Node 24 [V]. Server needs `^22.16 || ^23.11 || >=24.10`.
  Native modules are N-API or plain C libraries, so the module ABI does not matter [V].
- **Rejected**: bundling Node (30-50 MB, own CVE updates); upstream's single-executable archive (its
  Linux step needs `ldd`, `dpkg-query`, `patchelf`, Rust: not buildable on macOS) [V].

## R2 Build and staging

- **Decision**: `pnpm install --frozen-lockfile`, `vp run --filter t3 build`; stage with a fork script
  that installs prod externals for the target using pnpm `supportedArchitectures`.
- Reusable exports: `selectCliRuntimeExternalDependencies` (`scripts/lib/cli-external-packages.ts`),
  `resolveCatalogDependencies` (`scripts/lib/resolve-catalog.ts`), `createStageWorkspaceConfig`,
  `createStagePatchedDependencies`, `resolveFffNativeDependencies`, `STAGE_INSTALL_ARGS`
  (`scripts/build-desktop-artifact.ts`, `main` is guarded by `import.meta.main`) [V].
- linux-x64 binaries ship prebuilt in npm packages (`node-pty`, `fff-bin-linux-x64-gnu`, `ffi-rs`,
  `koffi`), so no compile [V]; that `node-pty`'s install script passes when cross-installing is [I].
- `libfff_c.so` needs GLIBC_2.30: RHEL/Rocky/Alma 8 are not supported; Alpine installs a different
  VS Code target [V requirement].
- Build with no `.env`, so relay and Clerk values compile to empty [V].
- `vsce package --no-dependencies` may drop `server/node_modules`; verify the file list [I].
- `resource-monitor` (Rust) is optional and skipped [I: degrades cleanly].
- `vp run --filter t3 build` passes with Node 26.14.0 [V]. Two things staging must handle: it copies
  upstream's _development_ icons into `dist/client`, and HEAD is past the tag, so server and client
  report the manifest version (0.1.15) unless `APP_VERSION=0.1.16` is set [V].

## R3 Embedding

- **Decision**: webview with an iframe of the loopback server, plus patches P1 and P2; open `/`, not
  `/pair`, with `#token=`.
- Blockers found [V]: `frame-ancestors 'none'` + `X-Frame-Options: DENY`
  (`apps/server/src/http.ts`), `SameSite=Lax` cookie (`apps/server/src/auth/http.ts`), no
  `allow-popups` in the webview sandbox (so links need a bridge). Effect cookies support
  `partitioned` [V].
- **Spike result: pass** [V] (VS Code 1.151.0 desktop, Chromium 150, macOS arm64, no fallback
  needed). `http://127.0.0.1` in the iframe with P1 and P2 loads the app; the cookie is stored as
  `SameSite=None; Secure; Partitioned`, partition `vscode-file://vscode-app`, and signs in a reload
  that carries no token; the websocket upgrades (101) and exchanges frames. The cookie is not in the
  profile's cookie database afterwards, and no profile or base-dir file contains either token.
  `asExternalUri` returns the loopback URL unchanged locally. Ancestors are two `vscode-webview://`
  frames under `vscode-file://vscode-app`, so both schemes are required. Without P1 the frame fails
  with `ERR_BLOCKED_BY_RESPONSE`. Not tried: Remote-SSH and dev containers.
- **Clipboard is broken in the nested frame** [V]: VS Code grants clipboard permissions only to
  `vscode-webview://` URLs, so `navigator.clipboard` is refused whatever `allow` says, and the
  Copy/Paste menu commands (macOS Cmd+C/V) do not reach a field inside the iframe, though they work
  in the webview's own document. `document.execCommand("copy")` with a user gesture does work. Real
  keystrokes were not tested. Likely fix, not yet in contracts §6-7 and needing no web-source edit:
  `fork-embed.js` relays copy and paste through the webview to `vscode.env.clipboard`.
- **Rejected**: loading the bundle directly in the webview (non-http origin, the web app throws) [V];
  a token-injecting proxy (any local user could use it); a `writeHead` preload (breaks silently);
  VS Code Simple Browser (same frame headers).
- A desktop-bootstrap exchange replaces earlier desktop sessions [V], so one webview panel.
- The server takes an exclusive lock on its state dir and exits with code 78 if owned [V], so two
  windows cannot each run a server. **Decision**: the second window shows a message. Attaching to the
  first window's server would need a shared secret on disk and dies with the owner; not done.
- Launcher-loss shutdown applies in desktop mode with a bootstrap token set
  (`apps/server/src/cli/server.ts`) [V].

## R4 Stable origin

- **Decision**: persist the port. A new port is a new origin, which empties `localStorage`: client
  settings, UI state, composer drafts, sidebar layout [V]. Pin/snooze/settle/unread are server-side.
- Remote-SSH may map the port differently between sessions [I].

## R5 Antigravity

- **Decision** (owner, 2026-12-18): a local ACP instance (`commandPath: agy`, `commandArgs: ["acp"]`)
  with upstream's behaviour, because more features work that way. Upstream already recognises a local
  `agy` command and has tests for it [V].
- That path: offers T3's MCP server and the user's MCP servers to every session; wraps the first
  prompt in `<t3_code_instructions>` and appends runtime instructions; adds `T3CODE_THREAD_ID` and
  `T3_ACP_MCP_*` (sessions) and `MISE_OFFLINE` (probes) to the environment; calls `authenticate` on
  `auth_required`; shows sign-in when the agent advertises a method [V].
- T3's MCP server is a stdio process that `agy` starts from the entry's command and
  `ELECTRON_RUN_AS_NODE=1`, so it works with VS Code's own runtime. It talks to loopback only [V].
- **Rejected**: slimming the built-in driver. It manages a private profile folder, flags, environment
  removal and injection, sign-in, install/update and usage probing; patching it means hundreds of
  lines in files built around the profile folder [V].
- Spawn: resolved command, configured args, no shell; env = server env plus instance entries,
  `extendEnv:false`; all spawns (sessions, probe, session manager, auth discovery, text generation) go
  through `AcpRegistryCatalog.resolve` [V]. The sign-in terminal also layered the server env under it.
- Disabling others needs only `codex` and `claudeAgent` entries; the rest are off by default [V].
- Lost compared with the built-in driver [I]: child-subagent tracking, usage limits, skill discovery,
  some tool heuristics, steering with prompt.

## R6 Environment fidelity

- **Decision**: the extension records the original value of every variable it sets or deletes in
  `T3CODE_HOST_ENV_RESTORE`; the server applies it to local ACP spawns only.
- **Rationale**: one variable, one function, other children keep what they need
  (`ELECTRON_RUN_AS_NODE`).
- **Rejected**: deleting variables from the whole server; a wrapper script as `commandPath` (persists a
  versioned extension path, hides the `agy` name); passing a full environment snapshot (size limit per
  variable on Linux, and it would drop the user's instance variables).
- `shellEnvironmentPrepared:true` stops the server rewriting `PATH` from a login shell
  (`apps/server/src/os-jank.ts`) [V].

## R7 First run

- **Decision**: the staged script writes `onboardingCompletedAt` into client settings if absent; open
  folder becomes a project through `--auto-bootstrap-project-from-cwd`.
- **Rationale**: the welcome wizard shows Claude Code and Codex with Set up buttons that download CLIs
  [V]; completion is a browser-side setting [V]; zero upstream lines.
- **Rejected**: patching `__root.tsx`; managed policy `allowedDrivers` (would forbid enabling others);
  seeding server-side projects to look non-fresh.

## R8 Air gap

| Call                                                                 | Trigger                  | Closed by                          |
| -------------------------------------------------------------------- | ------------------------ | ---------------------------------- |
| Telemetry, OTLP                                                      | default                  | env                                |
| Model manifest, provider version and Antigravity release checks      | default refresh          | `enableProviderUpdateChecks:false` |
| git auto-fetch                                                       | every 30 s               | `automaticGitFetchInterval:0`      |
| Agent preview browser                                                | agent tools              | `enableAgentBrowserAccess:false`   |
| Preview browser download                                             | user opens preview       | P8                                 |
| LiteLLM price table                                                  | opening Usage            | P7                                 |
| ACP registry CDN                                                     | provider registry UI     | P3                                 |
| Google/GitHub favicons, remote images, Open VSX                      | web client               | CSP in staged `index.html`         |
| T3 Connect, cloudflared, Clerk                                       | only when configured     | build without `.env`               |
| `gh`/`glab` against repo remotes; speech downloads; runtime installs | git state or user action | **not closed**, plan item 3        |

`agy`'s own traffic and self-update are its configuration and are not touched.

## R9 Inbox

- **Decision**: change nothing. One sidebar; all sections exist and are the default [V]. Below 768 px
  it becomes a slide-over with the same content [V].

## R10 Right-to-left

- **Decision**: one fork CSS file added to the staged client; no translation, no mirroring, no
  cherry-picks.
- Already works at v0.1.16: per-block direction in markdown and composer, sidebar and header titles,
  question prompts, diff comments; code stays LTR [V].
- Gaps: reasoning, tool and answer previews, expanded answers, failure messages, work labels,
  child-approval title, plan title, search and generic inputs [V]. CSS covers all but elements with
  none of the targeted classes (child-approval title).
- CSS (selectors only match elements upstream left without `dir`; checked in Chromium on reduced
  markup, not the full app):

```css
input:not([dir], [dir] *, [type="password"], .font-mono),
textarea:not([dir], [dir] *, .font-mono),
:is(.truncate, .text-ellipsis, [class*="line-clamp-"], .whitespace-pre-wrap):not(
  [dir],
  [dir] *,
  code,
  pre,
  .font-mono,
  [class*="[direction:rtl]"]
) {
  unicode-bidi: plaintext;
}
```

- **Rejected**: a global `unicode-bidi: plaintext` (overrides upstream's majority-of-words detection);
  per-component `dir` edits or cherry-picking the ~90 upstream commits after the tag (they arrive with
  the next stable release).

## R11 Branding

- `TRADEMARK.md` and principle IV require own name and icons. Name and `T3Wordmark` are compiled into
  the client [V], so they are replaced at staging. Replacing source text can drop a translation for
  that string in non-English locales (falls back to English) [I].

## R12 Testing

- No egress test or VS Code test exists [V]. `packages/provider-acp/testing` does not exist; the
  stand-in `agy` wraps `apps/server/scripts/acp-mock-agent.ts` (request log, auth-required switch).
- Tests are black-box from `apps/vscode/test`, so no upstream test file changes.
- The activation test launches a VS Code binary directly with `--extensionDevelopmentPath` and
  `--extensionTestsPath`; no test package is needed.

## Cannot be verified without a real `agy`

See [quickstart.md](quickstart.md) §5.
