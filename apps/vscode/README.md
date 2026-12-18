# frosty-agy-rtl

A coding agent panel for VS Code, built around Antigravity.

This is an **unofficial fork** of [T3 Code](https://github.com/pingdotgg/t3code) (MIT). It is not
affiliated with, endorsed by, or maintained by T3 Tools, Inc. It is meant for internal sideload only.

## Requirements

- VS Code 1.125 or newer.
- `agy`, installed on the `PATH` of the machine that runs the extension. For Remote-SSH and dev
  containers that is the remote machine. The extension does not install or update `agy`. Sign in with
  `agy` itself, or in Settings if `agy` offers it there.

## Supported platforms

- Linux x64 with glibc 2.30 or newer, including Remote-SSH and dev containers. RHEL, Rocky and
  AlmaLinux 8 and Alpine are not supported.
- macOS on Apple silicon builds are for local testing only and are not distributed.

## Use

Run **frosty-agy-rtl: Open** from the command palette. The open folder becomes your project.

Only one VS Code window can use frosty-agy-rtl at a time. In a second window, close it in the first
one (or close that window) and choose **Retry**.

Its data stays in the extension's own VS Code storage, separate from any T3 Code installation.
`server.log` in that storage holds the output of the last start.
