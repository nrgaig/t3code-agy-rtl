# Feature Specification: T3 Code as an Antigravity-first VS Code extension

**Feature Branch**: `001-vscode-extension`

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "i want to export stable release t3code to a vscode extension. make it
zero-dependency, air-gap-friendly, On-premise-friendly. make antigravity provider default, disable
others by default. antigravity proviser use the acp as i want it to be. keep the inbox style session
management. good Right-to-Left languages support. use speckit for consistency. use subagents for
research, planning, and implementing the mission." Also: remove all GCP-specific content; as few
upstream changes as possible so upstream releases are easy to take by rebase. Decided 2026-12-18:
`agy acp` runs as the base release's local ACP command, because more features work that way.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Use the app inside VS Code from one file (Priority: P1)

A developer sideloads one extension file, opens the app from VS Code and works with the familiar
inbox-style session list. Nothing else has to be installed or fetched, apart from `agy`.

**Why this priority**: Without this there is no product.

**Independent Test**: On a machine with only VS Code, install the file, open the app, add a project
and browse the session list.

**Acceptance Scenarios**:

1. **Given** VS Code with no Node.js, package manager or T3 install, **When** the developer installs
   the file and runs the open command, **Then** the app appears inside VS Code, signed in, with no
   pairing step.
2. **Given** a remote window (SSH or dev container), **When** the developer opens the app, **Then** it
   works the same and runs on the machine that holds the files.
3. **Given** the developer pinned, snoozed, settled or marked sessions and changed interface
   preferences, **When** VS Code restarts, **Then** all of it is as they left it.
4. **Given** the app is already open in another VS Code window, **When** the developer opens it here,
   **Then** they are told so and can retry, and no data is damaged.
5. **Given** a reply that contains a web link, **When** the developer clicks it, **Then** it opens in
   their browser.

---

### User Story 2 - Antigravity answers (Priority: P1)

A developer who has already set up `agy` on the machine sends a message without choosing or enabling
anything. The product uses `agy` as the base release uses any local ACP command.

**Why this priority**: This is the point of the fork.

**Independent Test**: With a stand-in agent named `agy`, send a message and inspect how it was started
and what it received.

**Acceptance Scenarios**:

1. **Given** a fresh install, **When** the developer starts a conversation, **Then** Antigravity is
   selected, every other provider is disabled, and no setup screen for other agents appears.
2. **Given** a conversation with Antigravity, **When** `agy` is started, **Then** it is run as
   `agy acp` with the environment VS Code had, and receives the base release's tool server, the
   user's MCP servers and the base release's instructions with the message.
3. **Given** `agy` asks for authentication and advertises a method, **Then** the product
   authenticates and continues, and settings offer sign-in and sign-out. A link to sign in with opens
   in the developer's browser.
4. **Given** the product generates a session title or a commit message, **Then** Antigravity does it.
5. **Given** the developer enables another provider in settings, **When** VS Code restarts, **Then**
   that choice is kept.

---

### User Story 3 - Works air-gapped and on-premise (Priority: P2)

The product runs on a machine with no public internet and never tries to reach it.

**Why this priority**: Target machines cannot reach the internet; a product that tries will hang,
error or raise security alerts.

**Independent Test**: Record every connection attempt during a full session with the default settings.

**Acceptance Scenarios**:

1. **Given** default settings, **When** the developer starts the app, holds a conversation and opens
   the settings, usage and provider pages, **Then** no connection leaves the machine.
2. **Given** a reply with external links or images, **Then** nothing is fetched from those sites.
3. **Given** a feature that needs a download (such as the built-in preview browser), **When** used,
   **Then** the product says it is unavailable and downloads nothing.

---

### User Story 4 - Read and write right-to-left languages (Priority: P2)

A developer writes and reads Hebrew or Arabic, often mixed with English terms and code.

**Why this priority**: Requested by the user; most of it already works in the base release.

**Independent Test**: Run a mixed Hebrew/English session and inspect each surface.

**Acceptance Scenarios**:

1. **Given** Hebrew text in a reply, the composer, a session title, a tool or reasoning preview, a
   question, a failure message or a search box, **Then** it reads right-to-left, and a truncated label
   keeps its first words.
2. **Given** code, paths, commands, diffs, tool output or the terminal, **Then** they stay
   left-to-right.
3. **Given** an English-only session, **Then** it looks the same as before.

### Edge Cases

- `agy` is missing from `PATH`: the product says so; nothing is downloaded and no other provider is
  used.
- The developer already has `~/.t3`, or `T3CODE_*` variables set: the product neither reads nor writes
  that data.
- The port used last time is taken by another program: a new one is used and the developer is warned
  that interface preferences may reset.
- The window reloads while the previous instance is still shutting down: the product retries.
- The product's server stops unexpectedly: the developer sees it and can restart.
- The first start is interrupted: the next start ends with the same defaults.
- Saved settings already exist: no default overwrites them.
- A narrow panel: the session list becomes a slide-over, with nothing removed.

## Requirements _(mandatory)_

### Functional Requirements

**Extension**

- **FR-001**: The product MUST be one installable extension file that needs nothing else except `agy`,
  and MUST NOT download anything at install or first run.
- **FR-002**: The product MUST run its own local server with its own data location, and MUST NOT read
  or write `~/.t3`.
- **FR-003**: The interface MUST appear inside VS Code, in local, SSH and dev-container windows,
  without a sign-in or pairing step.
- **FR-004**: The product MUST be built from an upstream stable release and shipped for Linux x64.
- **FR-005**: Web links MUST open in the user's browser; only `http` and `https` links.
- **FR-006**: Interface preferences and drafts MUST survive restarts.
- **FR-007**: Inbox-style session management MUST behave as in the base release.
- **FR-008**: A second VS Code window MUST get a clear message instead of a second server.
- **FR-009**: The product MUST carry its own name and icons, MUST NOT use T3 names or logos as its
  branding, and MUST state that it is an unofficial fork.

**Antigravity**

- **FR-010**: With no saved settings, Antigravity MUST be the enabled default for conversations and
  generated text, and every other provider MUST be disabled but available to enable.
- **FR-011**: Antigravity MUST be run as `agy acp`, found on `PATH` or at a path the user sets.
- **FR-012**: Sessions, instructions, tool servers, authentication and sign-in controls MUST behave
  as for any local ACP command in the base release.
- **FR-013**: `agy` MUST receive the environment the VS Code extension host had, plus the variables
  the user set for that provider and those the base release sets for an agent.
- **FR-014**: The product MUST NOT add tools, instructions, profile folders or configuration files of
  its own.
- **FR-015**: A failure from `agy` MUST be shown. The product MUST NOT switch providers on its own.
- **FR-016**: First run MUST NOT offer to set up or download other agents.

**Air gap**

- **FR-017**: With default settings, the only destinations MUST be the machine itself and whatever
  `agy` connects to.
- **FR-018**: The product MUST NOT download binaries on its own.

**Right-to-left**

- **FR-019**: Text direction MUST follow the content, per block or label; code-like content MUST stay
  left-to-right. The interface itself is not mirrored or translated.

**Maintenance**

- **FR-020**: Changes to upstream files MUST be few, small, switched on only by the extension, and
  listed, so a newer stable release can be taken by rebase.

### Key Entities

- **Product data location**: the extension's own store of projects, sessions and settings.
- **Default provider settings**: written once, only when none exist.
- **Saved port**: keeps the interface's address, and so its local preferences, stable.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: From installing the file to a first answer takes under 2 minutes with zero provider
  setup steps, on a machine where `agy` already works.
- **SC-002**: A recorded full session with default settings shows zero connection attempts off the
  machine by the product.
- **SC-003**: The environment `agy` receives matches VS Code's, apart from the variables of FR-013.
- **SC-004**: `agy` is offered the base release's tool server and the user's MCP servers, and the tool
  server starts and lists its tools.
- **SC-005**: VS Code stays responsive: the extension finishes activating in under 1 second.
- **SC-006**: Every surface listed in User Story 4 reads correctly in the manual pass.
- **SC-007**: Upstream files changed: at most 8, about 100 lines.

## Assumptions

- The user (or their IT) installs `agy`. Signing in is done in `agy` itself, or in settings when `agy`
  advertises a method.
- VS Code 1.125 or newer. Linux targets have glibc 2.30 or newer (not RHEL 8, not Alpine).
- One VS Code window uses the app at a time.
- MCP servers the user adds are their own destinations, outside FR-017's default settings.
- The agent's browser tools and the preview browser download stay off for the air gap.
- Out of scope: marketplace publishing, macOS or Windows releases (a macOS build exists only for local
  testing), mobile and desktop apps, right-to-left in the terminal, mirrored layout, Hebrew
  translation, installing or updating `agy`.
