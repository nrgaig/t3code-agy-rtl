# Feature Specification: Antigravity as the Default Provider

**Feature Branch**: `001-antigravity-default-provider`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "Make Antigravity the default provider on a fresh install"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Start working with Antigravity right away (Priority: P1)

A developer installs the product for the first time on a machine where IT has already installed
Antigravity and set up access to the organization's Google Cloud project. They open the product,
start a new conversation and send a message. Antigravity answers, without the developer choosing or
enabling a provider.

**Why this priority**: This is the point of the feature. Without it, a first-time user lands on
providers that cannot work on a restricted network.

**Independent Test**: On a clean machine that meets the prerequisites, install, open, send a message
and confirm Antigravity answers and no provider choice was required.

**Acceptance Scenarios**:

1. **Given** a fresh install with the prerequisites met, **When** the developer starts a new
   conversation, **Then** Antigravity is already selected.
2. **Given** a fresh install, **When** the product generates text on its own, such as a conversation
   title or a commit message, **Then** it uses Antigravity.
3. **Given** a fresh install, **When** the developer looks at the provider list, **Then** Antigravity
   is enabled and every other provider is disabled.
4. **Given** a fresh install, **When** the developer enables another provider in settings, **Then** it
   works alongside Antigravity, and Antigravity stays the default.

---

### User Story 2 - Understand what is missing (Priority: P2)

A developer opens the product on a machine where something Antigravity needs is not in place. The
product says what is missing and who can fix it, and does not try to fetch anything itself.

**Why this priority**: Setup on managed machines often has gaps. A clear message turns a dead end
into a request IT can act on.

**Independent Test**: Remove one prerequisite at a time on a clean machine, open the product and
confirm the message names that prerequisite.

**Acceptance Scenarios**:

1. **Given** Antigravity is not installed, **When** the developer opens the product, **Then** they are
   told it is missing and to ask IT, and nothing is downloaded unless the developer starts it.
2. **Given** Antigravity reports that its Google Cloud project or region is not configured, **When**
   the developer sends a message, **Then** the product shows the reason Antigravity gave.
3. **Given** Antigravity reports that it is not signed in, **When** the developer sends a message,
   **Then** the product shows that, and does not offer a personal-account or API-key sign-in as a
   fallback.

---

### User Story 3 - Keep earlier choices (Priority: P3)

A developer who has already used the product restarts or upgrades it. Their provider settings are
the same as they left them.

**Why this priority**: Defaults are for people who have not chosen. Overwriting a choice would break
trust.

**Independent Test**: Change a provider setting, restart and upgrade, and confirm the change remains.

**Acceptance Scenarios**:

1. **Given** the developer has changed the selected model, **When** the product restarts, **Then** the
   selected model is unchanged.
2. **Given** an existing installation with saved settings, **When** it is upgraded, **Then** no
   provider is enabled, disabled or reselected by the new defaults.

### Edge Cases

- Antigravity is installed but older than the product supports: the developer is told the version
  found and the minimum needed, and nothing is updated automatically.
- The project, region and sign-in are set in Antigravity's own configuration or the machine's
  environment: the product uses them as they are and does not override them.
- The machine has API keys or personal Google sign-in left over from other tools: the product passes
  the machine's environment to Antigravity untouched, and Antigravity decides which to use.
- Antigravity is unavailable and another provider happens to be installed: the product does not
  switch to it on its own.
- The first start is interrupted: the next start still ends with the same defaults.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: On a fresh install, Antigravity MUST be enabled and selected for new conversations.
- **FR-002**: On a fresh install, Antigravity MUST be used for text the product generates on its own.
- **FR-003**: On a fresh install, every other provider MUST be disabled.
- **FR-004**: Other providers MUST remain part of the product, and users MUST be able to enable them
  in settings as usual.
- **FR-005**: Antigravity MUST run with its own sign-in and its own configuration. The product MUST
  NOT manage the Google sign-in, and MUST NOT remove or rewrite the Google-related environment of the
  machine before it reaches Antigravity.
- **FR-006**: The product's defaults MUST NOT include key files, API keys or personal Google sign-in.
- **FR-007**: The product MUST use the Antigravity already installed on the machine, and MUST NOT
  download or update it on its own. The existing option to install it stays as it is.
- **FR-008**: The first-run experience MUST NOT start any download without the developer's action.
- **FR-009**: When Antigravity is missing or reports a setup problem, the product MUST show the
  reason and say who can fix it.
- **FR-010**: The product MUST NOT switch to another provider on its own when Antigravity is
  unavailable.
- **FR-011**: The new defaults MUST NOT change settings that an existing installation already saved.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a machine that meets the prerequisites, a first-time user gets a first answer within
  2 minutes of opening the product, with zero provider setup steps.
- **SC-002**: In 100% of fresh installs, Antigravity is the only enabled provider.
- **SC-003**: For each setup problem Antigravity reports, the message shown gives Antigravity's
  reason, with no need to read logs.
- **SC-004**: A first run makes zero connections outside the machine and the organization's approved
  Google Cloud endpoints.
- **SC-005**: Upgrading an existing installation changes none of its saved provider settings.

## Assumptions

- "Fresh install" means the product starts with no saved settings of its own.
- IT installs Antigravity and provides the machine's Google Cloud identity before the user's first
  start.
- The supported setup is Application Default Credentials or workload identity. The product does not
  enforce this, because sign-in belongs to Antigravity.
- The region and any data-residency rule are not yet known. The product assumes none.
- The defaults apply to this fork only. Upstream T3 Code behavior is not changed.
- Out of scope: packaging the VS Code extension, provisioning Antigravity onto machines, turning off
  network traffic unrelated to providers, and right-to-left support. Each has its own feature.
