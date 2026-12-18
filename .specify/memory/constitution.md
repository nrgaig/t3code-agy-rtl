# frosty-agy-rtl Constitution

frosty-agy-rtl is an internal VS Code extension. It is an unofficial fork based
on the T3 Code source code (MIT) from `pingdotgg/t3code`, and is not affiliated with, endorsed by,
or maintained by T3 Tools, Inc. It is Antigravity-first and built for air-gapped and on-premise machines.

## Core Principles

### I. Minimal Upstream Diff (NON-NEGOTIABLE)

- New code MUST live in fork-only paths (`apps/vscode`, `packages/fork-*`, `docs/fork`, `specs`).
- Behaviour changes MUST use, in order of preference: settings or managed policy, then environment
  variables, and only then code patches.
- Every patch to an upstream file MUST be env-gated, small, and listed in the patch register in
  `docs/fork/vscode-extension-export-guide.md` §13.
- Built-in drivers MUST NOT be reordered, contract defaults MUST NOT be changed, and provider
  packages MUST NOT be deleted.
- `AGENTS.md` and `CLAUDE.md` MUST stay identical to upstream. Fork rules go in a fork overlay.

Rationale: the fork has to keep merging from upstream.

### II. Default-Deny Egress

- In a default build and configuration, the only network destinations allowed are loopback and
  whatever the user's own `agy` setup connects to.
- Telemetry, update and release checks, model manifests, provider registries, favicon fetches and
  other public endpoints MUST be off by default.
- Every new outbound call MUST have a documented justification, a setting to turn it off, and an
  egress test.
- The extension MUST NOT download or update `agy` or any other binary on its own.

Rationale: target machines have no public internet.

### III. Antigravity Over ACP

- Antigravity MUST be the default provider and the default text-generation provider.
- Other providers MUST stay in the code and MUST be disabled by default. Users MAY enable them.
- Antigravity MUST run as upstream's local ACP command `agy acp`. Its sessions, instructions, MCP
  servers, authentication and sign-in controls behave as upstream ships them.
- `agy` MUST get the environment the VS Code extension host had. Variables that the extension or the
  server adds or rewrites for itself MUST NOT reach it.
- The fork MUST NOT add its own prompts, tools, MCP servers, profile folders or configuration files.
- `agy` is installed outside the extension and MUST be resolved from `PATH` or a configured path.

Rationale: upstream's local ACP command gives the most features. The fork adds nothing of its own.

### IV. Self-Contained VS Code Extension

- The extension MUST start its own bundled T3 server as a child process and show the UI in a
  webview.
- The `.vsix` MUST need nothing else installed except `agy`: no system Node.js, no package manager,
  and no download at install or first run.
- Releases MUST be built on an upstream stable release tag, not on `main` or a nightly.
- It MUST work with no other T3 install, MUST use an isolated state directory, and MUST NOT read or
  write `~/.t3`.
- The shipping target is one linux-x64 `.vsix`, including Remote-SSH and dev containers.
- Distribution MUST be internal sideload only.
- The product MUST use its own icons and assets, MUST NOT use T3 logos or wordmarks, and MUST
  prominently state that it is an unofficial fork (see `TRADEMARK.md`).

Rationale: users install one file on a machine that cannot fetch anything else.

### V. Secure Embedding

- Bearer tokens MUST stay in memory and MUST be passed only to the pinned webview origin.
- Any relaxation of framing rules (`frame-ancestors`) MUST be env-gated and limited to embedded
  mode.
- The host bridge MUST open only `http(s)` URLs externally, and MUST open only folders that the user
  picks.

Rationale: the app can approve agents and start threads, so embedding widens what an attacker could
reach.

### VI. Performance

- The `AGENTS.md` performance rules apply: no unnecessary websocket payloads, no continuously
  repainting animations, and lists that stay cheap to render.
- Extension activation MUST NOT block the VS Code extension host.

Rationale: performance is a core upstream promise.

### VII. Testing

- The upstream keep bar in `docs/internals/15_testing.md` applies.
- Every feature that touches startup, providers or networking MUST add or extend an egress test
  proving that no destination outside the allowlist is contacted.
- The extension MUST have an activation test that uses a VS Code test binary cached for offline use.
- Contributors MUST use `vp test run <files>` and `vp run check:changed`, and MUST NOT run repo-wide
  checks unless asked.

Rationale: the air-gap promise is only real if it is tested.

## Additional Constraints

- Spec-kit artifacts (`specs/`, `.specify/`) and fork docs (`docs/fork/`) MUST be committed on
  `specs1` or its feature branches, never on `main`. This overrides the `AGENTS.md` rule against
  committing plans.
- `main` MUST mirror upstream. `specs1` is the fork's working branch, rebased onto the latest
  upstream stable release tag. The fork rebases and MUST NOT merge.
- Right-to-left and Hebrew UI support is a user story with its own feature spec, not a principle.

## Development Workflow and Quality Gates

- Features follow specify, plan, tasks and implement, one spec directory per feature.
- Feature branches start from `specs1` and merge back into it. Upstream stable releases are
  taken by rebasing `specs1` onto the new tag.
- `/speckit-plan` and `/speckit-analyze` MUST check each feature against these principles.
- Research, planning and implementation are carried out by subagents.
- `AGENTS.md` applies to all work except where this constitution explicitly overrides it.

## Governance

- The repository owner approves amendments.
- Versioning is semantic: MAJOR for a removed or redefined principle, MINOR for a new principle or
  materially expanded guidance, PATCH for wording.
- A plan or analysis finding that violates a principle blocks implementation until the work is
  changed or the constitution is amended.

**Version**: 4.0.0 | **Ratified**: 2026-12-10 | **Last Amended**: 2026-12-18
