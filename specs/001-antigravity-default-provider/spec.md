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
4. **Given** no administrator rule allows another provider, **When** the developer tries to enable
   one, **Then** it stays disabled and the product says an administrator controls this.
5. **Given** an administrator rule allows another provider, **When** the developer enables it,
   **Then** it works alongside Antigravity, and Antigravity stays the default.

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
   told it is missing and to ask IT, and no install or download is offered.
2. **Given** no Google Cloud project or region is configured, **When** the developer opens the
   product, **Then** they are told which of the two is missing and where it is set.
3. **Given** the machine has no usable organization identity, **When** the developer sends a message,
   **Then** they are told sign-in failed, and no personal-account or API-key sign-in is offered as a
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
- An administrator has set the project or region centrally: the central value applies and the
  developer cannot silently override a locked one.
- The machine has API keys or personal Google sign-in left over from other tools: the product does
  not pick them up.
- Antigravity is unavailable and another provider happens to be installed: the product does not
  switch to it on its own.
- The first start is interrupted: the next start still ends with the same defaults.
- An administrator withdraws permission for a provider that is in use: it stops being available, and
  its saved settings are kept.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: On a fresh install, Antigravity MUST be enabled and selected for new conversations.
- **FR-002**: On a fresh install, Antigravity MUST be used for text the product generates on its own.
- **FR-003**: On a fresh install, every other provider MUST be disabled.
- **FR-004**: Other providers MUST remain part of the product, and MUST be usable only when an
  administrator has allowed them through central policy. A developer MUST NOT be able to allow them,
  and with no administrator rule none of them can be enabled.
- **FR-005**: Antigravity MUST sign in with the organization's Google Cloud identity, using the
  project and region set by an administrator or in settings.
- **FR-006**: The product MUST NOT offer key files, API keys or personal Google sign-in as a default.
- **FR-007**: The product MUST use the Antigravity already installed on the machine, and MUST NOT
  download or update it.
- **FR-008**: The first-run experience MUST NOT offer to install any provider.
- **FR-009**: When a prerequisite is missing, the product MUST name it and say how to get it fixed.
- **FR-010**: The product MUST NOT switch to another provider on its own when Antigravity is
  unavailable.
- **FR-011**: The new defaults MUST NOT change settings that an existing installation already saved.
  The administrator-only rule in FR-004 still applies to existing installations.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a machine that meets the prerequisites, a first-time user gets a first answer within
  2 minutes of opening the product, with zero provider setup steps.
- **SC-002**: In 100% of fresh installs with no administrator rule, Antigravity is the only provider
  that is enabled or can be enabled.
- **SC-003**: For each missing prerequisite, the message shown identifies that prerequisite, with no
  need to read logs.
- **SC-004**: A first run makes zero connections outside the machine and the organization's approved
  Google Cloud endpoints.
- **SC-005**: Upgrading an existing installation changes none of its saved provider settings.

## Assumptions

- "Fresh install" means the product starts with no saved settings of its own.
- IT installs Antigravity and provides the machine's Google Cloud identity before the user's first
  start.
- The region and any data-residency rule are not yet known. The product takes the region from
  configuration and assumes none.
- The defaults apply to this fork only. Upstream T3 Code behavior is not changed.
- Out of scope: packaging the VS Code extension, provisioning Antigravity onto machines, turning off
  network traffic unrelated to providers, and right-to-left support. Each has its own feature.
