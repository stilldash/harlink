# Adapters

An adapter connects one harness. It lives in `src/adapters/<harness>.ts` and implements:

```ts
interface Adapter {
  harness: string;
  support: "verified" | "experimental" | "community";
  confirmMs: number;                                    // how long to wait for a turn to start
  discover(): Promise<Peer[]>;                          // live sessions only
  status(peer: Peer): Promise<"idle" | "busy" | "gone" | "unknown">;
  deliver(peer: Peer, text: string): Promise<{ ok: boolean; detail?: string }>;
  turnStartedSince(peer: Peer, sinceMs: number): Promise<boolean>;
}
```

Rules:
- `deliver` must use the harness's own documented way to start a turn. No typing into terminals, no screen automation.
- `turnStartedSince` must observe the harness, not assume. It is what turns "sent" into "woke".
- An adapter is `verified` only after `matrix` passes with it as a receiver on a real machine. Put the run's table in the pull request.

## Shipped

| Harness | Status | Discovery | Wake |
|---|---|---|---|
| Claude Code (desktop app Code tab, CLI) | verified | `~/.claude/sessions/<pid>.json` | one JSON line to the session's `messagingSocketPath` |
| Codex (TUI, Codex app) | verified | `thread/loaded/list` on the shared app-server daemon's control socket, plus the open rollout file of `--no-daemon` sessions | `codex queue --thread <id> --message <text>` |
| T3 Code | verified | recent threads from T3's state database (read-only) | `t3 thread send <thread> <text>` |
| pi | verified | registry written by the bundled pi extension | the extension's Unix socket → `pi.sendMessage(..., {triggerTurn: true, deliverAs: "steer"})` |
| Antigravity (`agy`) | verified | `ConversationService/ListConversations` via the `harlink` sidecar's Unix socket | `agentapi send-message --as-user -- <id> <text>` via the sidecar |

## Wanted: community adapters

These harnesses document a way to start a turn in an existing session. None is shipped, because none was tested here. If you use one, an adapter is a single file plus a matrix run.

| Harness | Wake call | Notes |
|---|---|---|
| OpenCode | `POST /session/:id/prompt_async` (or plugin `promptAsync`) | Needs the server exposed (`opencode serve` or `--port`). |
| Kimi Code | KAP `POST /api/v1/sessions/{id}/prompts` | Bearer token in `~/.kimi-code/server.token`. |
| Qwen Code | `qwen serve` → `POST /session/:id/prompt` | Only sessions of the serve daemon, not a plain TUI. Enable its token. |
| Gemini CLI, Cursor, Copilot CLI | none known | No documented way to wake an idle interactive session from outside. They can still send with the MCP tools and read `inbox`. |

Agents inside Orca terminals need no adapter: they are the same Claude Code, Codex and pi sessions. Orca starts Codex with `--no-daemon`; those sessions are found through their rollout file and woken with `codex queue` (verified).
