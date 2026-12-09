# Spec Kit integration guide (fork-only)

This guide covers using [GitHub Spec Kit](https://github.com/github/spec-kit) (the `specify` CLI and
its `/speckit-*` commands) in this fork of T3 Code. The fork has three goals: ship as a VS Code
extension, make Antigravity (Google) the default provider, and run air-gapped or on-prem against
internal Google models or a specific GCP Antigravity setup.

Everything here is based on **specify-cli 1.4.5**, the version installed at
`~/.local/share/uv/tools/specify-cli` and recorded in `.specify/init-options.json`. Spec Kit changes
quickly. Before acting on anything below, compare it with `specify version` and with the files under
`.specify/`.

> This file lives in `docs/fork/` on purpose. Upstream (`pingdotgg/t3code`) has no such directory,
> so merging upstream changes never touches it. Keep every fork-only document here.

---

## 0. Current state

`specify init --here --integration claude` has already been run, using the `sh` scripts and
sequential numbering. It produced the following, none of it committed yet:

| Path                                       | What it is                                                                                     | Commit?                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `.specify/memory/constitution.md`          | The constitution. It still holds the raw template with `[PLACEHOLDER]` tokens.                  | Yes                                           |
| `.specify/templates/*.md`                  | Core spec, plan, tasks, checklist, and constitution templates (managed and hashed)             | Yes                                           |
| `.specify/templates/overrides/` (create it) | Project overrides. These **win over** core templates and are never touched by upgrades.        | Yes                                           |
| `.specify/scripts/bash/*`                  | Helper scripts the skills call (`create-new-feature.sh`, `setup-plan.sh`, ...)                  | Yes                                           |
| `.specify/workflows/speckit/workflow.yml`  | Optional `specify workflow run` pipeline (specify, plan, tasks, implement, with review gates)  | Yes                                           |
| `.specify/integrations/*.manifest.json`    | Hashes of managed files. `specify integration upgrade` uses them to detect local edits.        | Yes                                           |
| `.specify/init-options.json`, `integration.json` | Integration settings: `claude`, skills mode, `-` as the invoke separator                 | Yes                                           |
| `.specify/.gitignore`                      | Ignores `feature.json` (the per-checkout pointer to the active feature)                        | Yes                                           |
| `.agents/skills/speckit-*/SKILL.md`        | The nine commands, installed as Claude Code skills                                             | Yes                                           |
| `specs/NNN-short-name/`                    | Per-feature artifacts. Created by `/speckit-specify`; does not exist yet.                      | Yes (see section 1.4)                         |

Notes about this repo specifically:

- **`.claude/skills` is a symlink to `../.agents/skills`.** Upstream tracks that symlink. Spec Kit's
  Claude skills therefore landed in `.agents/skills/speckit-*`, next to upstream's own skills
  (`contribution-triage`, `launch-video`, `test-t3-app`, `test-t3-mobile`). The new skills sit in
  new subdirectories, so they do not conflict with upstream files. Antigravity (`agy`) and Codex
  also load project skills from `.agents/skills`, so the same `/speckit-*` skills work when you
  drive the repo from Antigravity. Spec Kit's `agy` integration targets the same directory, so you
  do not need to run `specify integration install agy`. If you do run it, review the diff, because
  both integrations claim the same files.
- **Claude invokes the commands with hyphens**, for example `/speckit-plan`, not `/speckit.plan`.
- **No extensions are installed.** In 1.4.5 the `git` extension (branch creation, auto-commit) and
  the `agent-context` extension (writes to `CLAUDE.md`/`AGENTS.md`) are both opt-in. `specify init`
  installed neither. This matters for sections 1.2 and 1.3.

---

## 1. How Spec Kit fits this repo

### 1.1 The command flow (1.4.5)

```
/speckit-constitution   once, then amend as needed    -> .specify/memory/constitution.md
/speckit-specify <what> per feature                   -> specs/NNN-slug/spec.md (+ checklists/requirements.md)
/speckit-clarify        up to 5 targeted questions    -> answers written back into spec.md
/speckit-plan <how>     design against the real repo  -> plan.md, research.md, data-model.md, contracts/, quickstart.md
/speckit-checklist      optional "unit tests for the spec" -> checklists/<topic>.md
/speckit-tasks          dependency-ordered, grouped by user story -> tasks.md
/speckit-analyze        read-only consistency check across spec/plan/tasks/constitution
/speckit-implement      executes tasks.md
/speckit-converge       new in 1.4.x: compares code with spec, plan, and tasks and appends missing work to tasks.md;
                        repeat implement -> converge until it reports Converged
```

`plan`, `tasks`, and `analyze` read the constitution **at runtime**. The plan template has a
"Constitution Check" gate, and `analyze` reports constitution violations as critical findings.
Since 1.x, `/speckit-constitution` writes only `.specify/memory/constitution.md` and no longer
rewrites the templates. The bundled `constitution-sync` preset brings that propagation back.
**Do not install it.** It re-materializes text into managed files that you would then have to
merge and keep in sync.

### 1.2 Where things live and how branches are named

- **Specs:** `specs/NNN-short-name/`. `create-new-feature.sh` picks NNN by scanning `specs/` for
  the highest 3-digit prefix and adding 1. When two people create features at the same time on
  different branches, they can get the same number. Either agree on numbers in advance and pass
  `--number N` (the skill forwards it), or switch to `"feature_numbering": "timestamp"` in
  `.specify/init-options.json`.
- **Active feature:** `.specify/feature.json` (gitignored) or the
  `SPECIFY_FEATURE_DIRECTORY` environment variable. In 1.4.5 the spec directory name and the git
  branch name are **independent**.
- **Branches:** the core commands do **not** create branches. You have two options:
  1. **Recommended: create branches by hand.** This matches AGENTS.md ("if on the default
     branch, branch first"; "commit or push only when the user asks"). Use
     `git switch -c fork/001-antigravity-default-provider`.
  2. **Install the git extension, which needs no network:** `specify extension add git`, then in
     `.specify/extensions/git/git-config.yml` set:
     ```yaml
     branch_prefix: "fork" # -> fork/001-slug; keeps fork branches apart from upstream's
     commit_style: conventional
     auto_commit:
       default: false # AGENTS.md: commit only when asked. Leave every entry false.
     ```
     The extension adds a **mandatory** `before_constitution` hook (`speckit.git.initialize`) and
     a mandatory `before_specify` hook (`speckit.git.feature`). In an existing repo the initialize
     step should do nothing. Confirm that once by reading the first `/speckit-constitution` run.

  Whichever option you choose, use one prefix (`fork/`) for all fork work. That keeps
  `git branch -r` easy to read and keeps upstream merge branches (`sync/upstream-YYYY-MM-DD`)
  separate.

### 1.3 Interaction with `AGENTS.md` and `CLAUDE.md`: what can clobber them

Older Spec Kit versions (0.0.x) ran `.specify/scripts/bash/update-agent-context.sh` from
`/speckit.plan`, which created or rewrote an agent file such as `CLAUDE.md`. **In 1.4.5 this is no
longer part of core:**

- `.specify/scripts/bash/update-agent-context.sh` **does not exist** in this checkout, and the
  `speckit-plan` skill has no reference to it. The plan step only reads `constitution.md` and the
  spec.
- That behavior now belongs to the opt-in **`agent-context` extension**. Its hooks run after
  `specify` and after `plan`. It writes **only** between `<!-- SPECKIT START -->` and
  `<!-- SPECKIT END -->` markers, which it appends to the file if they are missing. Its default
  target for the `claude` integration is `CLAUDE.md`, and for `agy`/`codex` it is `AGENTS.md`.

**Recommendation: do not install `agent-context`.** Here is why:

- Upstream's `CLAUDE.md` is the single line `@AGENTS.md`, and `AGENTS.md` is one of the
  most-edited files upstream. A managed block in either file turns every upstream edit into a
  possible merge conflict.
- The block only records "current plan path". The skills already find the active feature through
  `.specify/feature.json`.

If you later want that block, point it at a fork-only file rather than an upstream one. In
`.specify/extensions/agent-context/agent-context-config.yml`:

```yaml
context_file: docs/fork/AGENTS.fork.md # relative path; `..` and absolute paths are rejected
```

**Guardrail.** Add a check to the fork's CI or a local pre-push step:

```bash
git fetch upstream && git diff --exit-code upstream/main -- CLAUDE.md AGENTS.md \
  || echo "CLAUDE.md/AGENTS.md diverged from upstream: move fork rules to docs/fork/AGENTS.fork.md"
```

That check permits the one intended `CLAUDE.md` change described below. Once that change is in,
restrict the check to `AGENTS.md`, or compare against an allowlisted diff.

**Where fork-specific agent rules go.** Put them in a fork-only overlay so that `AGENTS.md` stays
byte-identical to upstream:

1. Create `docs/fork/AGENTS.fork.md` (in a later step; do not create it as part of this guide).
2. Load it in Claude Code with one of these:
   - **Preferred, if your Claude Code version supports project rule files:** add
     `.claude/rules/fork.md` containing `@docs/fork/AGENTS.fork.md`. `.claude/` contains only the
     `skills` symlink upstream, so no upstream file changes. Confirm the file loads with `/memory`.
     Note that `.claude/rules` sits next to a symlinked `skills` directory, and check that the
     upstream symlink is not disturbed.
   - **Fallback:** append one line, `@docs/fork/AGENTS.fork.md`, to `CLAUDE.md`. That gives a
     two-line file with a minimal, rarely conflicting diff. Protect it with the `.gitattributes`
     merge rule in section 1.5.
3. Antigravity and Codex read `AGENTS.md`, not `CLAUDE.md`. For Spec Kit work they still get the
   fork rules, because every `/speckit-*` skill loads the constitution. Put the rules that matter
   for spec-driven work **in the constitution**, and keep `AGENTS.fork.md` for everything else.

### 1.4 Conflicts between Spec Kit and `AGENTS.md` rules

Upstream `AGENTS.md` was written for upstream maintainers, not for a spec-driven fork. These rules
collide with Spec Kit. Each needs an explicit fork override in `docs/fork/AGENTS.fork.md` and in the
constitution's governance section.

| `AGENTS.md` rule                                                                                         | Conflict                                                                                                                              | Fork override                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Do not commit implementation plans, research notes, or agent scratch files." (`.plans/` is also gitignored) | `specs/**/plan.md`, `research.md`, and `tasks.md` are exactly those things.                                                           | "In this fork, `specs/**` and `.specify/memory/constitution.md` are durable design records and are committed. The upstream rule still applies to anything else, such as `.plans/` and scratch notes."                                                         |
| "Track active maintainer work in its GitHub issue... A merged PR is the implementation record."         | Spec Kit makes `specs/NNN` the record.                                                                                                | `specs/NNN/spec.md` is the source of truth. The issue links to it. Optionally use the bundled `github` extension (`/speckit-github-taskstoissues`), but only on connected machines.                                                                        |
| "One request is one PR."                                                                                 | One spec usually needs several PRs.                                                                                                   | One **user story** (P1, P2, ...) in `tasks.md` is one PR. The tasks template already groups tasks by story, with checkpoints.                                                                                                                                 |
| "Commit or push only when the user asks."                                                                | The git extension can auto-commit.                                                                                                    | Keep every `auto_commit` entry `false`.                                                                                                                                                                                                                        |
| "Do not run repo-wide checks (`vp check`, `vp run -r test`, ...)."                                       | `/speckit-implement` and `/speckit-converge` tend to "run the test suite".                                                            | The constitution states the verification commands: `vp test run <files>`, `vp run typecheck`, and `vp run check:changed`.                                                                                                                                     |
| Testing keep bar ([15_testing.md](../internals/15_testing.md)): "zero new tests is valid".                | The tasks template offers TDD-style test tasks ("write these tests first, ensure they fail").                                         | Test tasks appear only when the spec asks for them, and kept tests must clear the 15_testing keep bar. Air-gap egress tests are the explicit exception and are always required (see the constitution).                                                       |
| "Subagents do not launch dev servers." "Never `pkill -f`." "Never write to `~/.t3/userdata`."            | `/speckit-plan` dispatches research agents; `/speckit-implement` may try to "run the app".                                            | Carry these into the constitution as non-negotiable safety rules so that every Spec Kit step sees them.                                                                                                                                                       |
| "Docs: do not document every feature... `docs/internals` is for decisions."                             | `quickstart.md` and `research.md` can drift into `docs/`.                                                                             | Spec artifacts stay in `specs/`. Only durable fork architecture decisions go to `docs/fork/`, following the same discipline as `docs/internals`.                                                                                                               |
| "Hit every surface" (entry points, clients, providers, contracts, reverse states, connection modes, languages, docs) | Spec Kit's generic templates know nothing about this.                                                                                 | Encode it once as a plan-template override (section 1.6), and optionally as a reusable `/speckit-checklist surfaces` run.                                                                                                                                      |

### 1.5 Keeping upstream merges clean

The rule that makes this work: **fork code lives in fork-only paths, or behind adapter boundaries
that upstream already provides.** Spec Kit's own footprint already follows it, because
`.specify/`, `specs/`, `.agents/skills/speckit-*`, and `docs/fork/` do not exist upstream.

Path conventions to adopt in the constitution:

| Kind of change                              | Where                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VS Code extension                           | New `apps/vscode/` (or `apps/fork-vscode/`). It is a new workspace package, so it never conflicts.                                                                                                                                                                                                                                         |
| Fork-only libraries                         | `packages/fork-*` (for example `packages/fork-airgap`)                                                                                                                                                                                                                                                                                      |
| Defaults (default provider, telemetry off, allowed providers) | Prefer **configuration over code**. T3 already has [managed policy](../user/managed-policy.md), which sets defaults, locks settings, restricts allowed providers, and sets `telemetry: false`. Ship a fork policy file instead of editing upstream defaults wherever that is enough. |
| Unavoidable upstream-file edits             | Keep them small, put them behind a seam (a service layer, a settings key, a contract field), and list each one in the plan's "Complexity Tracking" table with the reason.                                                                                                                                                                    |
| Fork docs                                   | `docs/fork/**`. Never edit `docs/internals/**` or `docs/user/**` for fork-only behavior.                                                                                                                                                                                                                                                    |

`.gitattributes`: upstream owns this file, so add one clearly marked block at the end:

```gitattributes
# ---- fork (t3code-agy-rtl) ----
# Spec artifacts are docs, not code (keeps GitHub language stats and review diffs sane).
specs/** linguist-documentation
.specify/** linguist-vendored
.agents/skills/speckit-*/** linguist-vendored
# Fork-owned versions of upstream files: keep ours when both sides changed.
CLAUDE.md merge=ours
```

`merge=ours` requires a driver that every clone must configure, because git does not version it:
`git config merge.ours.driver true`. Git uses the driver only when **both** sides changed the file.
If only upstream changed it, upstream's version still wins without a conflict. Use this only for
the handful of files the fork deliberately owns. Never use it for source files, because it would
silently drop upstream fixes.

More merge hygiene:

- Turn on `git config rerere.enabled true` so repeated upstream-merge conflict resolutions are
  replayed automatically.
- Sync with merges, not rebases. Use `git fetch upstream && git switch -c sync/upstream-$(date +%F)
  && git merge upstream/main`, then open a PR into the fork's `main`. This keeps fork history and
  spec references stable.
- Never reformat, rename, or reorganize upstream files in fork PRs.
- **Formatter caveat (unverified here, because `node_modules` was not installed):** the repo's
  staged hook runs `vp fmt` (oxfmt) on every staged file, Markdown included. If it rewrites
  `.specify/templates/*.md` or `.agents/skills/speckit-*/SKILL.md`, their hashes stop matching
  `.specify/integrations/*.manifest.json`. `specify integration upgrade claude` will then refuse
  to refresh them unless you pass `--force`. After `vp i`, run
  `vp fmt --check .specify .agents/skills`. If it reports changes, either:
  - add `".specify/**"` and `".agents/skills/speckit-*/**"` to `fmt.ignorePatterns` in
    `vite.config.ts` (a two-line fork change to an upstream file), or
  - accept the formatting and always upgrade with `--force` followed by a diff review.

  Files in `specs/**` should be formatted normally, because CI's format check covers them.

### 1.6 Teach the templates about the monorepo (project overrides)

The core `plan-template.md` and `tasks-template.md` are generic. They show paths like `src/`,
`tests/`, and Python examples. 1.4.5 resolves templates in this order:
`.specify/templates/overrides/` first, then presets, then extensions, then core. Overrides are never
touched by upgrades.

Create `.specify/templates/overrides/plan-template.md`. Start from a copy of the core template and
change the following:

- **Project Structure:** replace the generic options with the real layout: `apps/server`,
  `apps/web`, `apps/desktop`, `apps/vscode` (fork), `packages/contracts`, `packages/client-runtime`,
  `packages/provider-*`, and `packages/fork-*`.
- **Technical Context defaults:** TypeScript and Effect, pnpm and `vp`, Vitest through `vp test`.
  Wire contracts go in `packages/contracts`.
- Add a required **"Surfaces"** section that mirrors AGENTS.md "Hit every surface": entry points,
  clients (web, desktop, mobile, **VS Code**), providers, agents/MCP, contracts, reverse states,
  connection modes (**including air-gapped**), languages, docs. Each surface gets a decision, even
  "not applicable".
- Add a required **"Upstream diff"** section that lists every upstream-owned file the plan touches,
  with the reason.
- Add a required **"Egress"** section that lists every network destination the feature adds or
  touches, or states "none".

Create `.specify/templates/overrides/tasks-template.md` in the same way. Use colocated
`*.test.ts` paths, verification tasks that call `vp test run <files>` and
`vp run check:changed`, and one PR per user-story phase.

---

## 2. Recommended workflow and feature breakdown

### 2.1 Working assumptions from the code

- An **Antigravity provider already exists**. See `apps/server/src/provider/AntigravityProvider.ts`,
  `AntigravityAuth.ts`, and [providers-antigravity.md](../user/providers-antigravity.md). It already
  supports **Gemini Enterprise** sign-in (browser, GCP project, location) and
  **Agent Platform / Vertex AI** sign-in (API key, or GCP project and location with Application
  Default Credentials). A lot of the GCP work is configuration and hardening rather than new code.
- **Managed policy** already exists ([managed-policy.md](../user/managed-policy.md)). It can set
  defaults, lock settings, allowlist providers and clients, and disable telemetry.
- **Known outbound traffic** that an air-gapped build must disable or redirect:
  - product telemetry (`ingest.t3.codes`)
  - relay traces (Axiom)
  - T3 Connect and relay (`app.t3.codes`)
  - update checks
  - provider CLI installers and managed-runtime downloads (`VendorCliInstallation.ts`,
    `AntigravityInstallation.ts`, `agy update`)
  - Google browser sign-in
  - MCP OAuth
  - triage and agent feedback
  - any remote fonts or CDNs in the web bundle

  This list is **not** exhaustive. Feature 002 exists to make it exhaustive.
- Upstream already follows the ACP rules in [03_providers.md](../internals/03_providers.md). Fork
  provider changes should stay inside the Antigravity driver package or in configuration, not in
  shared ACP code.

### 2.2 Proposed features, in order

Start with a small, bounded feature to prove the workflow, as the official brownfield guide
recommends. Then do the cross-cutting air-gap baseline **before** the VS Code shell, so the shell is
built offline-clean from day one instead of being retrofitted.

| #   | Spec dir                              | Outcome                                                                                                                                                                                                                                                                                         | Depends on | Main surfaces                                                       |
| --- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------- |
| 000 | _(no spec: governance)_               | Constitution ratified. `docs/fork/AGENTS.fork.md` overlay. Template overrides (section 1.6). Fork policy file skeleton.                                                                                                                                                                          | none       | repo meta                                                            |
| 001 | `001-antigravity-default-provider`    | New installs and new threads default to Antigravity. Other providers are hidden or disabled **through a shipped managed policy** wherever that is enough, with only minimal code seams where policy cannot express it.                                                                         | 000        | server settings, web/desktop settings UI, welcome page, contracts   |
| 002 | `002-airgap-egress-baseline`          | A single "offline" mode (policy and env) that default-denies outbound network. It includes an **egress inventory** in the spec, disables telemetry, updates, T3 Connect and relay, triage, and remote installers, and adds a test that runs the server with no network and fails on any connection attempt. | 000        | server, desktop, web bundle (fonts/CDN), CLI                         |
| 003 | `003-gcp-enterprise-auth`             | Antigravity with Vertex AI / Agent Platform using ADC or workload identity against the target GCP setup: project and location, custom or private endpoints (PSC, VPC-SC), corporate proxy and CA bundle, and no browser sign-in. Credentials come from the existing secret store, never from `settings.json`. | 001, 002   | Antigravity driver, settings/secrets, policy                         |
| 004 | `004-agy-runtime-provisioning`        | `agy` is provisioned without public downloads, either from an internal artifact mirror or pre-bundled. Managed-runtime downloads and `agy update` are disabled in offline mode, and version pinning is supported.                                                                               | 002, 003   | provider installation and maintenance                               |
| 005 | `005-vscode-extension-shell`          | A new `apps/vscode` extension that starts or attaches to the T3 server and hosts the web UI in a webview with a strict CSP and no remote resources. Auth uses the existing pairing and session model. The extension works locally and over VS Code Remote (SSH, containers).                     | 002        | new app, web (webview mode), server spawn and auth, desktop parity  |
| 006 | `006-vscode-offline-packaging`        | Platform-specific VSIX files that bundle the server, plus Node if needed. They install with no marketplace. The feature includes an SBOM and third-party license output (reusing the repo's `third-party-licenses` tooling) and a signing story.                                               | 005, 004   | build scripts, CI                                                    |
| 007 | `007-vscode-workspace-integration`    | _(Optional, later.)_ Opens files, diffs, and terminals in native VS Code editors instead of T3's internal views, and maps VS Code workspace folders to T3 projects.                                                                                                                              | 005        | web, extension                                                       |

Ordering notes:

- If the VS Code extension is the headline demo, 005 can run **in parallel** with 002 and 003. In
  that case its spec must list "no egress" as a requirement and reference 002's inventory.
- Each feature gets one `spec.md`, and **each P1/P2 user story becomes one PR.** Run
  `/speckit-analyze` before `/speckit-implement`. Run `/speckit-converge` until it reports
  `Converged` before you close the feature.
- Specs describe the **change**, not the whole existing system. Do not write a retroactive spec of
  T3 Code. The existing code and `docs/internals/` are the context.

### 2.3 Example invocations

```text
/speckit-specify Make Antigravity the default provider for new installs and new threads in this fork.
Prefer a shipped managed-policy file over code changes; other providers stay installable but are
disabled by default. Must not change upstream behaviour when the fork policy is absent. Covers web,
desktop and the welcome page; mobile is out of scope.

/speckit-clarify
/speckit-plan Use existing managed policy (apps/server/src/policy) and settings contracts; any change
to an upstream-owned file must be listed under "Upstream diff" with a reason.
/speckit-tasks
/speckit-analyze
/speckit-implement
/speckit-converge
```

---

## 3. How to write the constitution

### 3.1 What `/speckit-constitution` produces

- It writes `.specify/memory/constitution.md`, which is the only file it changes in 1.4.5. It
  resolves the scaffold from `constitution-template` through the override/preset stack, so you can
  pin a fork-specific scaffold at `.specify/templates/overrides/constitution-template.md`.
- The scaffold has a project name, about 5 **Core Principles** (each with a name, non-negotiable
  rules, and a rationale), two free sections (typically "Additional Constraints" and "Development
  Workflow"), **Governance**, and a version line:
  `Version | Ratified | Last Amended`.
- The constitution is versioned with semver. MAJOR means a principle was removed or redefined,
  MINOR means a principle or section was added, PATCH means a wording change. Each run prepends a
  **Sync Impact Report** as an HTML comment. Delete that comment before committing.
- It does **not** run feature work. Any implementation requests in your prompt come back as
  "Next Actions".
- Downstream effect: `/speckit-plan` fills its **Constitution Check** gate from this file, and
  `/speckit-analyze` reports violations as CRITICAL. Unjustified violations go in the plan's
  "Complexity Tracking" table. **Write principles as testable MUST and SHOULD statements**, because
  vague principles produce vague gates.

Guidance for brownfield repos, from the official existing-projects guide plus this repo's own
rules:

- Include only principles that are already true or that you have explicitly agreed to adopt. Do
  not invent standards to fill the template.
- **Reference `AGENTS.md`; do not copy it.** Anything copied will drift. Name AGENTS.md as the
  runtime guidance file and state precedence: constitution first for fork decisions, then
  `AGENTS.fork.md`, then upstream `AGENTS.md`.
- Keep it short. Every principle becomes a gate on every plan.

### 3.2 Draft constitution outline

This is a draft for the `/speckit-constitution` prompt, not the final file. Resolve each
`[NEEDS CLARIFICATION: ...]` item, then paste the result as the command argument.

```markdown
# <FORK PRODUCT NAME> Constitution
[NEEDS CLARIFICATION: product name. TRADEMARK.md forbids distributing a fork as "T3 Code" or with
T3 logos; an internal-only build may still count as distribution. Proposed: neutral internal name +
"unofficial fork of T3 Code" attribution.]

## Core Principles

### I. Upstream Compatibility and Minimal Diff (NON-NEGOTIABLE)
- Fork code MUST live in fork-only paths (`apps/vscode`, `packages/fork-*`, `docs/fork`, `specs`,
  `.specify`) or behind existing seams (managed policy, settings, provider adapter boundary).
- Every edit to an upstream-owned file MUST be listed in the plan's "Upstream diff" section with a
  reason and MUST NOT reformat, rename or reorganise upstream code.
- `AGENTS.md` MUST stay byte-identical to upstream; fork agent rules live in `docs/fork/AGENTS.fork.md`.
- Upstream `main` MUST be merged at least every [NEEDS CLARIFICATION: cadence; proposed 2 weeks],
  via a `sync/upstream-*` PR with checks green.
- Rationale: the fork's value depends on cheaply inheriting upstream fixes.
[NEEDS CLARIFICATION: will generic pieces (e.g. offline mode) be proposed upstream, or stay
fork-only? Upstream contribution policy is in CONTRIBUTING.md.]

### II. Air-Gap First: No Egress by Default (NON-NEGOTIABLE)
- In offline mode the product MUST make no outbound connection except to endpoints explicitly
  configured by the administrator (model endpoint, internal mirrors, internal OTLP).
- Every feature MUST declare its network destinations in the plan's "Egress" section; new
  destinations MUST be off in offline mode or configurable to an internal host.
- No runtime download of code, fonts, runtimes, models or updates from public hosts; telemetry,
  update checks, T3 Connect/relay, triage and agent-feedback upload MUST be disabled.
- An automated no-network test MUST cover server start, provider start and a full turn.
[NEEDS CLARIFICATION: what "air-gapped" means for the target: (a) fully disconnected with on-prem
Google models (e.g. Google Distributed Cloud air-gapped), or (b) restricted egress to GCP via
private connectivity (VPC-SC / Private Service Connect / proxy)? Is offline mode a build flavour,
a policy switch, or both?]

### III. Antigravity / Google as the Primary Provider
- Antigravity (`agy`, ACP) MUST be the default provider for new installs and threads in fork builds.
- Provider changes MUST stay inside the Antigravity driver or configuration; shared ACP code
  follows docs/internals/03_providers.md (no vendor special-casing).
- Other providers MAY remain available but MUST be disabled by the shipped policy by default.
[NEEDS CLARIFICATION: keep other providers compiled-in-but-disabled (minimal diff) or strip them
from fork builds? Is Claude-on-Vertex (via Antigravity or Claude Code) in scope?]
[NEEDS CLARIFICATION: which Antigravity sign-in method is canonical: Vertex AI / Agent Platform
with ADC, Gemini Enterprise, or a custom internal endpoint?]

### IV. Credential and Data Security
- Credentials MUST come from ADC / workload identity / the existing secret store (VS Code
  SecretStorage inside the extension) and MUST NOT be written to `settings.json`, policy files,
  logs, specs or test fixtures.
- Prompts, responses and file contents MUST NOT leave the machine except to the configured model
  endpoint.
- Changes touching auth, remote access or secrets MUST be reviewed against SECURITY.md and
  docs/internals/04_environment-auth.md.
[NEEDS CLARIFICATION: are long-lived service-account JSON keys forbidden? Is there a compliance
regime (e.g. internal security review, data-residency region) that plans must cite?]

### V. Inherited Engineering Standards
- `AGENTS.md` and `docs/internals/*` are binding runtime guidance: Effect services, contracts in
  `packages/contracts`, performance budgets (docs/internals/16_performance-regressions.md), i18n,
  no continuously repainting animations, and "The three ways to hurt yourself" (no pattern kills,
  never touch `~/.t3/userdata`, never set `VITE_HTTP_URL`/`VITE_WS_URL`).
- Every plan MUST complete the "Surfaces" section (AGENTS.md "Hit every surface", plus VS Code and
  air-gapped mode).
- Simplicity: smallest model that makes correct behaviour unsurprising; no speculative machinery.

### VI. Verification
- Iterate with `vp test run <files>` and `vp run typecheck`; before push `vp run check:changed`.
  Repo-wide checks only when explicitly requested.
- New permanent tests MUST clear the keep bar in docs/internals/15_testing.md; no-network egress
  tests (Principle II) and VS Code extension activation tests are always required.
- User-visible changes get one integrated pass in a real client (web via `test-t3-app`; VS Code via
  [NEEDS CLARIFICATION: extension test harness; @vscode/test-electron downloads VS Code, so an
  offline-cached VS Code build must be provisioned]).
[NEEDS CLARIFICATION: is test-first (TDD) mandatory, or follow the upstream keep bar? Proposed:
keep bar, not TDD.]

### VII. VS Code Extension Constraints
- The extension MUST work with no marketplace access (side-loaded VSIX) and with no remote
  resources in webviews (strict CSP, bundled assets only).
- The extension MUST NOT run arbitrary downloads at activation; activation MUST be lazy and cheap.
- Platform-specific VSIXs MUST bundle every native dependency for the supported targets.
[NEEDS CLARIFICATION: target hosts: VS Code stable (min version?), Code-OSS/VSCodium, the
Antigravity IDE (a VS Code fork), Cursor? Remote-SSH/Dev Containers required?]
[NEEDS CLARIFICATION: server runtime: spawn a bundled Node + server per platform, run inside the
extension host, or attach to an existing `t3` server?]
[NEEDS CLARIFICATION: supported OS/arch: proposed linux-x64 + win32-x64 first.]

## Additional Constraints
- Stack: TypeScript, Effect, pnpm + vite-plus (`vp`); Node version as pinned upstream.
- Surfaces in scope for fork features: [NEEDS CLARIFICATION: proposed VS Code + local web +
  desktop; mobile and T3 Connect out of scope and disabled in offline mode].
- Licensing/branding per LICENSE and TRADEMARK.md; ship third-party licenses and an SBOM with
  every VSIX.
- [NEEDS CLARIFICATION: does "rtl" in the repo name mean right-to-left UI support (Hebrew/Arabic)
  is a product requirement? If yes it becomes a principle and a "Languages" surface gate.]

## Development Workflow
- Spec Kit flow: specify, then clarify, plan, tasks, analyze, implement, converge. `specs/**` and
  the constitution are committed (fork override of the AGENTS.md "do not commit plans" rule).
- Branches `fork/NNN-slug`; one user story per PR; conventional commits; PR body per AGENTS.md.
- Agents never commit, push or open PRs unless asked; Spec Kit auto-commit stays off.

## Governance
- Precedence for fork work: this constitution, then `docs/fork/AGENTS.fork.md`, then upstream
  `AGENTS.md` / `docs/internals`. Conflicts are raised to the owner, not silently resolved.
- Amendments via `/speckit-constitution`, semver-bumped, reviewed in a PR by
  [NEEDS CLARIFICATION: approver(s)].
- Every plan's Constitution Check and every `/speckit-analyze` run gate implementation; violations
  need a Complexity Tracking justification.

**Version**: 1.0.0 | **Ratified**: [NEEDS CLARIFICATION: date] | **Last Amended**: same
```

Once the open items are answered, run:

```text
/speckit-constitution <paste the resolved outline above>
```

Review the diff and delete the Sync Impact Report comment. Commit it on the governance branch,
together with `docs/fork/AGENTS.fork.md` and the template overrides.

---

## 4. Running Spec Kit offline

### 4.1 What needs the network and what does not (1.4.5)

| Action                                                                   | Network?                                                                           |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `specify init` (all templates, scripts, and skills are bundled in the wheel) | **No.** The old `--offline` and `--github-token` flags are deprecated no-ops.      |
| `/speckit-*` skills in the agent                                         | **No** (only the agent's own model endpoint)                                       |
| Bundled extensions `git`, `agent-context`, `bug`, `assess`; bundled presets `lean`, `constitution-sync` | **No** (`specify extension add git`, and so on)                       |
| `specify integration upgrade <key>`, `specify extension update` for bundled items | **No.** They refresh from the installed wheel.                              |
| `specify self check` / `self upgrade`                                    | **Yes** (GitHub Releases). Do not use these on air-gapped hosts.                   |
| `extension`/`preset`/`workflow`/`bundle` `search` or `add <catalog-id>`  | **Yes** (catalog plus artifact download)                                           |
| `specify integration install <external adapter>`                         | **Yes.** It has no local-source option and needs an internal catalog.              |
| `github` extension (`taskstoissues`)                                     | **Yes** (GitHub)                                                                   |

**Most developers need no `specify` CLI at all.** The committed `.specify/` directory and
`.agents/skills/speckit-*` are the vendored templates. The skills only need `bash` and `git` on the
air-gapped machine. `python3` is a fallback and is required only for Unicode feature names.
`jq` is optional. Only the person who upgrades Spec Kit needs the CLI.

### 4.2 Building the offline bundle (on a connected machine)

Use the same OS, architecture, and Python minor version as the targets. Some dependencies ship
native wheels, such as `pydantic-core` and `PyYAML`. specify-cli requires Python 3.11 or later.

```bash
mkdir -p ~/speckit-offline && cd ~/speckit-offline
python3.12 -m pip download "specify-cli==1.4.5" -d wheels/
# Cross-target alternative (no local build):
python3 -m pip download "specify-cli==1.4.5" -d wheels-linux-x64/ \
  --only-binary=:all: --platform manylinux_2_17_x86_64 --python-version 3.12 --implementation cp
# Record hashes for review / --require-hashes installs
(cd wheels && sha256sum * > SHA256SUMS)
```

The official air-gapped guide builds from source instead: clone `github/spec-kit` at tag `v1.4.5`,
run `python -m build --wheel --outdir dist/`, then
`pip download -d dist/ dist/specify_cli-*.whl`. Use that route if policy requires building from
reviewed source.

If the targets have no Python 3.11+, you must transfer one too. `uv python install` downloads from
the internet, so use a system package or a vetted standalone Python build.

### 4.3 Installing on the air-gapped machine

```bash
# uv (matches how it is installed in this devcontainer)
uv tool install --offline --no-index --find-links ./wheels "specify-cli==1.4.5"
# or pipx
pipx install --pip-args="--no-index --find-links=./wheels" "specify-cli==1.4.5"
# or plain pip into a venv
python3 -m venv ~/.venvs/specify && ~/.venvs/specify/bin/pip install --no-index --find-links=./wheels "specify-cli==1.4.5"

specify version
specify check
```

### 4.4 Upgrading Spec Kit offline

1. Build a new wheel bundle (section 4.2) with the target version and transfer it.
2. Reinstall: `uv tool install --force --offline --no-index --find-links ./wheels "specify-cli==X.Y.Z"`.
3. In the repo, on a branch:
   ```bash
   specify integration status
   specify integration upgrade claude     # blocked on locally-modified managed files unless --force
   specify extension update               # bundled extensions only, if any are installed
   git diff -- .specify .agents/skills    # review; overrides in .specify/templates/overrides are untouched
   ```
   The constitution and `specs/` are never touched. Avoid `specify init --here --force` unless you
   are recovering, because it overwrites `.specify/scripts` and `.specify/templates`.
4. Re-run `vp fmt --check` on the refreshed files (see the formatter caveat in section 1.5).

### 4.5 Third-party extensions and presets offline

- Review an extension on a connected machine, transfer the directory, and install it with
  `specify extension add --dev /path/to/ext` (presets: `specify preset add --dev /path`).
- For a restricted network rather than a fully disconnected one, host a reviewed `catalog.json`
  and its artifacts on an internal HTTPS endpoint. Plain HTTP is accepted only for localhost.
  Register it with `specify extension catalog add` (written to
  `.specify/extension-catalogs.yml`), or set `SPECKIT_CATALOG_URL` (replaces all defaults),
  `SPECKIT_PRESET_CATALOG_URL`, or `SPECKIT_INTEGRATION_CATALOG_URL`.
- The agent itself also needs a model endpoint on air-gapped hosts, for example Claude Code through
  an internal Vertex AI or LLM gateway configuration. That is separate from Spec Kit, which has no
  model dependency.

---

## 5. Day-one checklist

1. Answer the open questions (the `[NEEDS CLARIFICATION]` items in section 3.2).
2. `git switch -c fork/000-speckit-governance`
3. Optional: `specify extension add git`, with `branch_prefix: fork` and auto-commit off. Do
   **not** add `agent-context`.
4. Create the `.specify/templates/overrides/` plan and tasks templates (section 1.6),
   `docs/fork/AGENTS.fork.md`, and the loader (`.claude/rules/fork.md` or one line in
   `CLAUDE.md`), plus the fork `.gitattributes` block.
5. Run `/speckit-constitution` with the resolved outline. Review it and delete the Sync Impact
   Report.
6. Run `vp fmt --check .specify .agents/skills specs` and `vp run check:changed`. Commit when asked.
7. Start `001-antigravity-default-provider` with `/speckit-specify`.

## Sources

- Spec Kit repository and README: <https://github.com/github/spec-kit>
- Docs site: <https://github.github.com/spec-kit/>. Relevant pages: existing projects
  (`how-to/existing-projects.html`), air-gapped install (`install/air-gapped.html`), upgrade
  (`upgrade.html`).
- Installed CLI 1.4.5: `specify_cli/core_pack/` under the uv tool environment, specifically the
  `extensions/agent-context`, `extensions/git`, and `presets/constitution-sync` READMEs, plus
  `.specify/scripts/bash/common.sh` for template resolution order.
