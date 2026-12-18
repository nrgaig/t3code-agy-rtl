---
description: "Task list for the Antigravity-first VS Code extension"
---

# Tasks: T3 Code as an Antigravity-first VS Code extension

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md),
[contracts/extension-server.md](contracts/extension-server.md), [quickstart.md](quickstart.md)

**Tests**: required by constitution VII (egress and activation). All tests are fork-only.

## Format: `[ID] [P?] [Story] (group) Description`

`[P]` = no dependency on an unfinished task and no file shared with another `[P]` task in the phase.

## Groups and file ownership

One subagent per group. A group edits only its own files; anything else goes through its owner.

| Group                             | Owns                                                                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **S** spike (single agent, first) | `apps/server/src/http.ts`, `apps/server/src/auth/http.ts`; scratch harness outside the repo                                                                        |
| **A** extension                   | `apps/vscode/{extension.manifest.json,tsconfig.json,.gitignore,README.md}`, `apps/vscode/src/**`, `apps/vscode/test/unit/{launcher,env,seed,port,webview}.test.ts` |
| **B** agy patches                 | `packages/provider-acp-registry/src/server/{AcpRegistrySupport,auth}.ts`                                                                                           |
| **C** air-gap patches             | `apps/server/src/usage/UsageService.ts`, `apps/server/src/preview/PreviewBrowser.ts`                                                                               |
| **D** packaging and staged client | `apps/vscode/{scripts,overlay,media}/**`, `apps/vscode/test/unit/{embed,brand}.test.ts`                                                                            |
| **E** verification                | `apps/vscode/test/e2e/**`                                                                                                                                          |
| **Lead**                          | `docs/fork/vscode-extension-export-guide.md`, `specs/001-vscode-extension/**`                                                                                      |

Rules for every agent: read `AGENTS.md`; never touch `~/.t3`; kill only PIDs you started; do not
change `apps/web`, contracts, the lockfile or upstream tests.

---

## Phase 1: Spike - can the webview load and sign in? (blocks everything)

**Goal**: prove on this Mac that a VS Code webview iframe loads the loopback UI, authenticates and
holds a websocket.

- [x] T001 (S) Build server and web once: `pnpm exec vp run --filter t3 build` after the dependency install has finished; record any build-step deviation in `specs/001-vscode-extension/research.md`
- [x] T002 [P] (S) P1 in `apps/server/src/http.ts`: when `T3CODE_EMBED_FRAME_ANCESTORS` is set, HTML responses (both `SPA_FRAME_HEADERS` uses) send `frame-ancestors <value>` and no `X-Frame-Options`; unset behaves as today
- [x] T003 [P] (S) P2 in `apps/server/src/auth/http.ts`: under the same variable, the session cookie is `SameSite=None; Secure; Partitioned` with no `Expires`; unset behaves as today
- [x] T004 (S) Spike harness in a scratch folder outside the repo: a minimal extension that starts `apps/server/dist/bin.mjs` per `contracts/extension-server.md` §4-5 with a temporary `--base-dir` and temporary `HOME`, shows the iframe per §7; run VS Code with temporary `--user-data-dir`/`--extensions-dir` and `--remote-debugging-port`, inspect over CDP. Check: UI loads, session cookie accepted and not persisted to disk, websocket live, `ancestorOrigins` values, clipboard, keyboard copy/paste
- [x] T005 (Lead) Record the result and the final `frame-ancestors` value in `research.md` R3 and `contracts/extension-server.md` §5

**Gate**: all of load, cookie, websocket pass. If not, try in order: `localhost` origin, no
`Partitioned`, the `asExternalUri` result. If still failing, **stop and ask the owner**; the proposed
fallback is bearer-token mode with small web-source patches (research R3), which needs approval. Do
not start Phase 2 before this gate.

---

## Phase 2: Foundational

- [x] T006 (A) Scaffold `apps/vscode/extension.manifest.json` (name `frosty-agy-rtl`, publisher `internal`, `engines.vscode ^1.125.0`, `extensionKind ["workspace"]`, command "frosty-agy-rtl: Open", unofficial-fork description), `tsconfig.json`, `.gitignore` (`dist/`, `.vscode-test/`), `src/vscode.d.ts` (only the API used). No `package.json`. Confirm `vp run check apps/vscode` type-checks and lints it and `vp test run` picks up `apps/vscode/test/unit`

**Checkpoint**: groups A-E can now run in parallel against the contracts file.

---

## Phase 3: User Story 1 - the app inside VS Code from one file (P1, MVP)

**Goal**: install one `.vsix`, open, use the inbox.
**Independent test**: quickstart §3 steps 1-4, 6, 7 and `activation.ts`.

- [x] T007 [P] [US1] (A) `apps/vscode/src/port.ts`: saved port in global storage, free-check, new port with a warning flag if taken; test in `test/unit/port.test.ts`
- [x] T008 [US1] (A) `apps/vscode/src/launcher.ts` (no `vscode` import): spawn per contracts §4 with bootstrap on fd 3, log file, readiness check, optional extra `execArgv` for tests, exit-78 retry then "other window" result, crash notification, stop of the captured child; minimal env here, extended by T021; test in `test/unit/launcher.test.ts`
- [x] T009 [P] [US1] (A) `apps/vscode/src/webview.ts`: HTML per contracts §7 (CSP, pinned origin, iframe `allow`, message relay, loading/error/other-window states with Retry and the unofficial-fork line); test in `test/unit/webview.test.ts`
- [x] T010 [US1] (A) `apps/vscode/src/extension.ts`: activation returns immediately; open command reveals a single panel (`retainContextWhenHidden`), `asExternalUri`, fresh token per load, `openExternal` for `http(s)` only, `deactivate` stops the server
- [x] T011 [P] [US1] (D) `apps/vscode/overlay/fork-embed.js` link bridge per contracts §6 (read `apps/web/src/localApi.ts` first); test with a fake window in `test/unit/embed.test.ts`
- [x] T012 [P] [US1] (D) `apps/vscode/scripts/brand.ts`, `overlay/brand/**`, `media/**`: own icons, name and glyph replacements per contracts §6.3 with match assertions; test in `test/unit/brand.test.ts`
- [x] T013 [US1] (D) `apps/vscode/scripts/stage.ts`: `--target linux-x64|darwin-arm64 --out <dir>` (default a temp dir outside the repo): bundle `src` with `vp pack` (CJS, `vscode` external), copy server dist, write runtime `package.json` and `pnpm-workspace.yaml` with target `supportedArchitectures`, copy `patches/`, prod install, version from the tag, apply `brand.ts` and HTML edits (contracts §6.1-6.2; an empty `fork-rtl.css` until T033), copy `LICENSE` and `README.md`
- [x] T014 [US1] (D) `apps/vscode/scripts/package.ts`: stage then `npx -y @vscode/vsce@4 package --target <t> --no-dependencies`; assert the file list contains `server/node_modules/node-pty` and the client; add a `.vscodeignore` in the stage if vsce drops it
- [x] T015 [P] [US1] (A) `apps/vscode/README.md`: what it is, unofficial fork of T3 Code (MIT), requires `agy`, supported platforms
- [x] T016 [P] [US1] (E) `apps/vscode/test/e2e/cdp.mjs`: dependency-free CDP client over Node's `WebSocket` (launch `CHROME_BINARY`, navigate, type, click, record network)
- [x] T017 [US1] (E) `apps/vscode/test/e2e/activation.ts` and `activation/suite.cjs`: run `VSCODE_TEST_BINARY` with the staged folder as `--extensionDevelopmentPath`, temporary `HOME`, user-data and extensions dirs, `VSCODE_*`/`ELECTRON_RUN_AS_NODE` cleared; assert quickstart §2 row `activation.ts`; download nothing

**Checkpoint**: a darwin `.vsix` opens the app in VS Code.

---

## Phase 4: User Story 2 - Antigravity answers (P1)

**Goal**: fresh install talks to `agy acp` as upstream's local ACP command.
**Independent test**: `agy.ts`; quickstart §3 step 5.

- [x] T018 [US2] (B) P3 in `AcpRegistrySupport.ts`: apply contracts §5 environment steps to the spawn in the local branch of `resolve` (and the same env for `resolveExecutable`); P4 in `auth.ts` for the sign-in terminal
- T019, T020: dropped (owner decision 2026-12-18, `agy` keeps upstream's sessions)
- [x] T021 [US2] (A) `apps/vscode/src/env.ts`: server environment and `T3CODE_HOST_ENV_RESTORE` per contracts §5, wired into `launcher.ts`; test in `test/unit/env.test.ts` (restore of the output equals the input)
- [x] T022 [P] [US2] (A) `apps/vscode/src/seed.ts`: contracts §3, atomic, only if absent; test in `test/unit/seed.test.ts` that it decodes with the `ServerSettings` schema from `packages/contracts/src/settings.ts` and never overwrites
- T023: dropped (same decision, `agy` keeps upstream's sign-in)
- [x] T024 [P] [US2] (D) `fork-embed.js`: seed `onboardingCompletedAt` when client settings are absent (contracts §6); extend `test/unit/embed.test.ts`, including that the value decodes with `ClientSettingsSchema`
- [x] T025 [P] [US2] (E) `apps/vscode/test/e2e/fake-agy.mjs` plus a `sh` launcher named `agy`: record argv and env, tee ACP frames, proxy to `apps/server/scripts/acp-mock-agent.ts`
- [x] T026 [US2] (E) `apps/vscode/test/e2e/agy.ts`: start the staged server through `launcher.ts`, drive one turn and a title with `cdp.mjs`, assert quickstart §2 row `agy.ts`, run again with `T3_ACP_REQUIRE_AUTH`, and a restart keeps a changed setting

**Checkpoint**: MVP complete (US1 + US2).

---

## Phase 5: User Story 3 - air-gapped and on-premise (P2)

**Goal**: no connection leaves the machine.
**Independent test**: `egress.ts`, `linux-smoke.sh`.

- [x] T027 [P] [US3] (B) In `AcpRegistrySupport.ts`: under `T3CODE_AIRGAP`, registry load and refresh fail with "not available offline" without a request
- [x] T028 [P] [US3] (C) P7 in `UsageService.ts`: under `T3CODE_AIRGAP`, no price-table request (cached or empty rates)
- [x] T029 [P] [US3] (C) P8 in `PreviewBrowser.ts`: under `T3CODE_AIRGAP`, install fails with a clear message without downloading
- [x] T030 [US3] (E) `apps/vscode/test/e2e/egress-guard.mjs` (server preload: records and refuses non-loopback `net`, `dgram` and DNS use; passed as `--import`, never via `NODE_OPTIONS`) and `egress.ts`: full session over settings, providers, add-provider, usage and preview pages, a reply with an external link and a remote image; assert quickstart §2 row `egress.ts`; prove the guard fails on a deliberate request
- [ ] T031 [US3] (E) `apps/vscode/test/e2e/linux-smoke.sh`: unpack the linux `.vsix` in an amd64 Node 24 container, `--network none`; boot, terminal, file search; trace connects with `strace`

**Checkpoint**: egress proven for server, browser and the Linux artifact.

---

## Phase 6: User Story 4 - right-to-left (P2)

**Goal**: content direction on the surfaces upstream missed.
**Independent test**: quickstart §4.

- [x] T032 [US4] (E) `apps/vscode/test/e2e/rtl.ts`, after T033: with Hebrew fake content, assert computed `unicode-bidi: plaintext` on a truncated label and an input, and not on code
- [x] T033 [P] [US4] (D) `apps/vscode/overlay/fork-rtl.css` with the rule in research R10
- [ ] T034 [US4] (Lead) Run `specs/001-vscode-extension/quickstart.md` §4 in the built extension, narrow and wide; feed selector fixes to D

---

## Phase 7: Polish and release checks

- [ ] T035 [P] (Lead) Replace §13 of `docs/fork/vscode-extension-export-guide.md` with the patch register from `plan.md`, using the final line counts, and note there that the rest of the file is superseded but §13 is live
- [x] T036 (D) Build the linux-x64 `.vsix` into `apps/vscode/dist/`; check file list and size
- [ ] T037 (E) Run every command in `specs/001-vscode-extension/quickstart.md` §2 against the final builds
- [ ] T038 (Lead) `vp run check:changed`; run the upstream tests next to the patched files with `vp test run` (`AcpRegistryAdapterV2.test.ts`, `AcpRegistrySupport.test.ts`, `AcpAdapterV2.test.ts`, the registry `driver.test.ts`) to show ungated behaviour is unchanged
- [ ] T039 (Lead) `quickstart.md` §3 manual pass; hand `quickstart.md` §5 and `plan.md` items 3 and 7 to the owner

---

## Dependencies & Execution Order

- Phase 1 then T006; nothing else starts before the spike gate.
- After T006: A, B, C, D, E run in parallel against the contracts file.
- Cross-group joins: T013 needs T010. T017 needs T010, T013. T026 needs T013, T016, T018, T021, T022, T024, T025. T030 needs T026-T029.
  T031 needs T014. T032 needs T013, T033.
- Within a group, tasks sharing a file run in order: B `AcpRegistrySupport.ts` (T018, T027);
  D `fork-embed.js` (T011, T024); A `launcher.ts` (T008, T021).

### Parallel example (first wave after T006)

```text
A: T007, T009, T022, T015            B: T018
C: T028, T029                        D: T011, T012, T033
E: T016, T025
```

## Implementation Strategy

1. Spike. Stop on failure.
2. MVP: US1 + US2 as a darwin build, verified with the fake `agy`.
3. US3, US4, then the linux-x64 release checks.
4. Real-`agy` validation by the owner before wider use.
