# Changelog

## 0.1.0 (2026-12-03)

First release.

- `peers`, `send`, `inbox`, `reply`, `whoami` as MCP tools and as a CLI.
- Wakes idle sessions through each harness's own mechanism:
  - Claude Code (desktop app and CLI): the session's messaging socket.
  - Codex (TUI, app, and `--no-daemon` sessions such as Orca's): `codex queue`.
  - pi: a bundled extension that calls `pi.sendMessage(..., {triggerTurn: true})`.
  - T3 Code (its Claude, Codex and pi threads): `t3 thread send`.
- Receipts say whether the receiver's turn actually started (`woke`), or the message was queued, held or only stored.
- Sender identity comes from the harness, not from the agent.
- Guards: hop limit, per-pair and per-receiver wake budgets, duplicate drop.
- `install` / `uninstall` edit only what they add, with backups and a manifest. `doctor` checks the setup.
- `matrix` runs the wake test against your own live sessions.
