# Writing the fork's constitution

> **Superseded (2026-12-17).** This file describes an earlier design (cloud sign-in managed by the
> product, older base commit). The current rules are in `.specify/memory/constitution.md` and
> `specs/`. Do not implement from this file.

This is how to create `.specify/memory/constitution.md` for this fork with spec-kit. It builds on
[speckit-integration-guide.md](speckit-integration-guide.md) (section 3). That section's open questions
are now answered below.

## 1. What the constitution is

`/speckit-constitution` fills in `.specify/memory/constitution.md` from the template. It holds the
fork's few non-negotiable principles. `/speckit-plan`, `/speckit-tasks` and `/speckit-analyze` read it on
every run and flag plans that break a principle. Keep it short and testable. Each principle should be a
rule that a reviewer, or the analyze step, can check a plan against. Implementation detail belongs in
specs, not in the constitution.

## 2. Decisions already made

| Topic            | Decision                                                                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product          | A VS Code extension made from T3 Code, with a neutral internal name and "based on T3 Code (MIT)" attribution. No T3 name or logos (TRADEMARK.md).                                                   |
| Runtime          | The extension starts a bundled T3 server as a child process and shows the T3 web UI in a webview panel.                                                                                             |
| Platform         | linux-x64 only: one platform-specific `.vsix`. Remote-SSH and dev containers are in scope.                                                                                                          |
| Distribution     | Internal sideload only. No Marketplace or Open VSX.                                                                                                                                                 |
| Default provider | Antigravity (`agy` over ACP). Other providers stay in the code but are disabled by default.                                                                                                         |
| Network model    | Restricted egress. No public internet; the only allowed route is to the organization's GCP project over private connectivity (VPC-SC, Private Service Connect, private.googleapis.com, or a proxy). |
| Model access     | The Antigravity CLI with enterprise GCP, and a Vertex AI private endpoint.                                                                                                                          |
| `agy` install    | Pre-installed by IT. The extension never downloads or updates it.                                                                                                                                   |
| Auth             | ADC or workload identity. No key files, API keys, or personal Google sign-in. Project and region come from policy or settings.                                                                      |
| Telemetry        | All upstream telemetry is off.                                                                                                                                                                      |
| Testing          | The upstream keep bar ([15_testing.md](../internals/15_testing.md)), plus required egress tests and a VS Code activation test.                                                                      |
| Spec artifacts   | Committed on the branch `specs1`, never on `main`. See §4.                                                                                                                                          |
| RTL / Hebrew UI  | A user story (its own feature spec), not a constitution principle.                                                                                                                                  |

## 3. Steps

1. Read §5, change anything that doesn't match your intent, and fill in the two placeholders:
   the extension name and the GCP region or data-residency rule.
2. In Claude Code, from the repo root on branch `specs1`, run `/speckit-constitution` with §5 as the
   argument.
3. Review the generated `.specify/memory/constitution.md`:
   - It should have no leftover `[PLACEHOLDER]` tokens.
   - Every principle should be phrased as MUST or MUST NOT.
   - It should include a Sync Impact Report comment at the top.
   - The version should be `1.0.0` and the ratification date today's date.
4. Commit it on `specs1` (`docs(fork): ratify constitution v1.0.0`).
5. Start the first feature with `/speckit-specify`. The feature order is in
   [speckit-integration-guide.md](speckit-integration-guide.md) §2.

To amend the constitution later, run `/speckit-constitution` with the change. Bump the version as
semver: MAJOR when you remove or redefine a principle, MINOR when you add one, PATCH for wording.

## 4. The `specs1` branch

Interpretation (correct this if it's wrong): `main` stays a clean mirror of upstream
`pingdotgg/t3code`. `specs1` is the fork's working branch and holds everything fork-specific:

- `.specify/`, `.agents/skills/speckit-*`
- `specs/NNN-*/`, `docs/fork/`
- the implementation itself (`apps/vscode`, env-gated patches)

Feature work branches off `specs1` and merges back into it. Upstream sync goes
`upstream/main` → `main` → merge into `specs1`.

Spec-kit doesn't care which branch you're on. In 1.4.5 the scripts find the active feature through
`SPECIFY_FEATURE`, `SPECIFY_FEATURE_DIRECTORY` or `.specify/feature.json`
(`.specify/scripts/bash/common.sh:77-229`), not through the branch name. So `specs1` and any
sub-branch names work.

## 5. Input for `/speckit-constitution`

```text
Project: <EXTENSION_NAME>, an internal VS Code extension based on T3 Code (MIT), a fork of
pingdotgg/t3code. Antigravity-first, built for restricted-egress (air-gapped) enterprise machines.

Principles:

I. Minimal upstream diff (NON-NEGOTIABLE)
- New code MUST live in fork-only paths (apps/vscode, packages/fork-*, docs/fork, specs).
- Behaviour changes MUST use, in order of preference: settings or managed policy, then environment
  variables, and only then code patches.
- Every upstream-file patch MUST be env-gated, small, and listed in the patch register in
  docs/fork/vscode-extension-export-guide.md §13.
- MUST NOT reorder built-in drivers, change contract defaults, or delete provider packages.
- AGENTS.md and CLAUDE.md MUST stay identical to upstream. Fork rules go in the fork overlay.

II. Default-deny egress
- In a default build and configuration, the only allowed network destinations are the
  organization's GCP project endpoints over private connectivity, and loopback.
- Telemetry, update and release checks, model manifests, provider registries, CLI installers,
  favicon fetches and other public endpoints MUST be off by default.
- Any new outbound call MUST have a documented justification and a setting to turn it off, and MUST
  be covered by an egress test.
- The extension MUST NOT download or update agy or any other binary at runtime.

III. Antigravity on enterprise GCP
- Antigravity MUST be the default provider and the default text-generation model.
- Other providers stay in the code but MUST be disabled by default.
- Auth MUST use the agent-platform (Vertex AI) method with ADC or workload identity. Project and
  region come from policy or settings; region: <GCP_REGION / data-residency rule>.
- Service-account key files, API keys and personal Google OAuth MUST NOT be used or offered as
  defaults.
- agy MUST be resolved from PATH or a configured binaryPath, as installed by IT.

IV. Self-contained VS Code extension
- The extension MUST start its own bundled T3 server as a child process and show the UI in a webview.
- It MUST work with no other T3 install and MUST use an isolated state directory.
  It MUST NOT read or write ~/.t3.
- The shipping target is one linux-x64 .vsix, including Remote-SSH and dev containers.
- Distribution is internal sideload only.
- The name and assets MUST NOT use T3 trademarks (see TRADEMARK.md). Attribution to T3 Code (MIT) is
  required.

V. Secure embedding
- Bearer tokens MUST stay in memory and MUST be passed only to the pinned webview origin.
- Relaxing framing (frame-ancestors) MUST be env-gated and limited to the embedded mode.
- The host bridge MUST only open http(s) URLs externally, and MUST only open folders the user picks.

VI. Performance (inherited)
- The AGENTS.md performance rules apply: no extra websocket payloads, no continuously repainting
  animations, and lists must stay cheap to render.
- Extension activation MUST NOT block the VS Code extension host.

VII. Testing
- Follow the upstream keep bar (docs/internals/15_testing.md).
- Every feature that touches startup, providers or networking MUST add or extend an egress test
  that proves no non-allowlisted destination is contacted.
- The extension MUST have an activation test using a VS Code test binary that is cached for
  offline use.
- Use vp test run <files> and vp run check:changed. Do not run repo-wide checks.

Additional constraints:
- Spec-kit artifacts (specs/, .specify/, docs/fork/) are committed on branch specs1, never on main.
  main mirrors upstream.
- AGENTS.md applies to all work except where these principles explicitly override it, for example
  committing spec artifacts.

Governance:
- The repository owner approves amendments. Versioning is semver: MAJOR for a removed or redefined
  principle, MINOR for a new principle, PATCH for wording.
- /speckit-analyze findings that violate a principle block implementation until resolved or
  amended.
```

## 6. Still open

- `<EXTENSION_NAME>`: the internal name.
- `<GCP_REGION / data-residency rule>`: the region Vertex AI must use, and whether that is a hard
  residency requirement.
- Supported VS Code version range. Suggested: current stable minus 2 minors. It sets the minimum
  Electron/Node version, which matters because the server needs Node ≥ 24.10.
- Whether agy itself sends telemetry or contacts hosts outside the GCP project. This is unverified;
  confirm it with a network capture before claiming Principle II holds end to end.
