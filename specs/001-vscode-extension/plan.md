# Implementation Plan: T3 Code as an Antigravity-first VS Code extension

**Branch**: `001-vscode-extension` | **Date**: 2026-12-17 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-vscode-extension/spec.md`

## Summary

`apps/vscode` starts the unmodified-in-structure upstream server with VS Code's own Node and shows its
web UI in a webview iframe on loopback. Antigravity is a seeded "local ACP command" instance running
`agy acp` with upstream's behaviour. Upstream source gets a few env-gated patches; everything on the UI side is applied to the
built client when the `.vsix` is staged. Decisions and evidence: [research.md](research.md).
Interfaces: [contracts/extension-server.md](contracts/extension-server.md).

## Technical Context

**Language/Version**: TypeScript. Build with Node 26.14.0 and pnpm 12.26.0; run on VS Code's Node
(24.x, `engines.vscode ^1.125.0`).

**Primary Dependencies**: none added. Extension code uses `node:*` and `vscode` only (hand-written
type subset). Staging reuses helpers from `scripts/`; `@vscode/vsce` is run with `npx` at build time.

**Storage**: upstream SQLite under the extension's global storage.

**Testing**: `vp test run apps/vscode/test/unit`; plain Node end-to-end scripts in
`apps/vscode/test/e2e` against a staged build (fake `agy`, connection guard, CDP browser, VS Code
activation).

**Target Platform**: `linux-x64` `.vsix` (glibc >= 2.30), built on macOS arm64. `darwin-arm64` build
from the same script, for local testing only.

**Project Type**: VS Code extension wrapping an existing server and web client.

**Performance Goals**: activation under 1 s (server start is async); no added websocket payloads.

**Constraints**: no egress by default; no new workspace dependencies; small rebase surface.

**Scale/Scope**: one user, one VS Code window at a time.

## Constitution Check

Gate run against constitution v4.0.0.

| Principle                   | Result                | Notes                                                                                                                                                                            |
| --------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I Minimal upstream diff     | Pass, with items 1-2  | New code in `apps/vscode` only. 7 upstream files, ~70 lines, all env-gated (register below). No driver reordered, no contract default changed, `AGENTS.md`/`CLAUDE.md` untouched |
| II Default-deny egress      | **Open**, item 3      | Settings, env gates and CSP close every call found by research; egress test included                                                                                             |
| III Antigravity over ACP    | Pass                  | `agy acp` as upstream's local ACP command, in the extension host's environment                                                                                                   |
| IV Self-contained extension | Pass                  | Bundled server, own base dir, own branding, one linux-x64 `.vsix`. The darwin build is never distributed                                                                         |
| V Secure embedding          | Pass, items 5-6       | Token in memory, pinned origin, framing env-gated, links `http(s)` only, no folder bridge                                                                                        |
| VI Performance              | Pass                  | Nothing on the hot path; async activation                                                                                                                                        |
| VII Testing                 | Pass                  | Egress test and activation test; no repo-wide runs                                                                                                                               |
| Additional constraints      | **Deviation**, item 7 |                                                                                                                                                                                  |

### Unresolved items and interpretations (owner sign-off)

1. **Patch register location**: the constitution names
   `docs/fork/vscode-extension-export-guide.md` §13, inside a file now marked Superseded. A task
   rewrites §13 as the live register. A cleaner home needs an amendment.
2. **Staged client edits** (CSP, script, CSS, branding strings) change upstream build output without
   touching upstream source. Read as compliant: they exist only in the `.vsix`.
3. **Git hosts and user-clicked downloads**: T3 polls pull-request state with `gh`/`glab` against the
   repository's own remotes when a thread has a linked PR or branch PR, and status checks may do the
   same. Principle II's allowlist (loopback plus `agy`) does not mention the user's git remotes.
   Similarly, explicit user actions (speech model download, installing Codex or another runtime after
   enabling it) still go out. This plan leaves both. Either amend II to allow them or add gates.
4. **MCP bridge**: `agy` starts T3's stdio MCP server, which connects to the T3 server on loopback.
   The egress test runs it under the same guard.
5. **Session cookie**: the browser session is a cookie, not a pure in-memory bearer. P2 drops its
   expiry so it is not meant to reach disk; confirm in the spike.
6. **Framing**: `vscode-webview:` also admits other extensions' webviews. They hold no token, and an
   installed extension already has full user access.
7. **RTL spec**: the constitution says RTL is "a user story with its own feature spec". The owner
   asked for one feature, so RTL is User Story 4 here, independently buildable and testable.

No item blocks starting; 3 and 7 need an answer before release.

## Project Structure

### Documentation (this feature)

```text
specs/001-vscode-extension/
├── spec.md  plan.md  research.md  quickstart.md  tasks.md
├── contracts/extension-server.md     # also covers the data model
└── checklists/requirements.md
```

### Source Code (repository root)

```text
apps/vscode/                      # fork-only; deliberately no package.json
├── extension.manifest.json       # staged as package.json
├── tsconfig.json  .gitignore  README.md
├── media/                        # own icons
├── src/
│   ├── extension.ts  webview.ts  vscode.d.ts
│   └── launcher.ts  env.ts  seed.ts  port.ts      # no vscode import; reused by tests
├── overlay/                      # fork-embed.js, fork-rtl.css, brand/
├── scripts/                      # stage.ts, brand.ts, package.ts
└── test/
    ├── unit/
    └── e2e/                      # fake-agy, connection guard, CDP, activation, linux smoke
```

**Structure Decision**: one fork-only folder. No `packages/fork-*` (it would add workspace
dependencies and lockfile churn). Patch helpers live inside the patched upstream files, not in new
files inside upstream packages.

## Patch register (planned)

| #   | File                                                                           | Change                                                                                             | Gate                                       | Lines |
| --- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----- |
| P1  | `apps/server/src/http.ts` (`SPA_FRAME_HEADERS`)                                | frame headers from env                                                                             | `T3CODE_EMBED_FRAME_ANCESTORS`             | 6     |
| P2  | `apps/server/src/auth/http.ts` (`sessionCookieOptions`, `appendSessionCookie`) | cross-site session cookie                                                                          | same                                       | 15    |
| P3  | `packages/provider-acp-registry/src/server/AcpRegistrySupport.ts`              | host-env restore at local resolve; no registry fetch                                               | `T3CODE_HOST_ENV_RESTORE`, `T3CODE_AIRGAP` | 30    |
| P4  | `packages/provider-acp-registry/src/server/auth.ts`                            | sign-in terminal does not bring the server's variables back                                        | `T3CODE_HOST_ENV_RESTORE`                  | 7     |
| P7  | `apps/server/src/usage/UsageService.ts`                                        | no price-table fetch                                                                               | `T3CODE_AIRGAP`                            | 1     |
| P8  | `apps/server/src/preview/PreviewBrowser.ts`                                    | no browser download                                                                                | `T3CODE_AIRGAP`                            | 6     |
| P9  | `apps/server/src/provider/CodexInstallation.ts`                                | no `codex` run and no managed-runtime update at boot (upstream does both even with Codex disabled) | `T3CODE_AIRGAP`                            | 6     |

No patch touches `apps/web`, `packages/contracts`, tests, the lockfile or workspace config.

## Surfaces (AGENTS.md "Hit every surface")

Web client inside the VS Code webview only. Desktop, mobile and `app.t3.codes` are not built or
changed. Providers: under the extension, local ACP commands get the extension host's environment;
nothing else differs. Reverse states:
closing the panel and reopening, stop on deactivate, Retry after failure, enabling and disabling other
providers in Settings. No web strings added, so no translation work.

## Rebase to a new stable release

Rebase `specs1` onto the tag, resolve conflicts in the seven files using the register, run the e2e
scripts. The staged-client assertions fail loudly if upstream changed what they rewrite.

## Complexity Tracking

| Violation                     | Why Needed                  | Simpler Alternative Rejected Because                 |
| ----------------------------- | --------------------------- | ---------------------------------------------------- |
| RTL inside this spec (item 7) | owner asked for one feature | a second spec directory contradicts that instruction |
