# agent-bus

> One local memory shared by Codex, Claude Code, WorkBuddy and DeepSeek Harness. One agent stops mid-task, the next picks it up — no re-briefing.

![Three agents, one local memory](docs/principle-3agents.png)

## The problem

Hand a half-finished task to another AI and you start by replaying the context: what you were doing, which folder it lives in, what you already tried. Even then it may not follow properly.

agent-bus does three things, entirely on your machine:

1. **Read** — it reads each agent's own session log (`*.jsonl.zstd` for DSH, `*.jsonl` for WorkBuddy, Codex and Claude Code), keeps a cursor per file, and picks up only what is new.
2. **Store** — normalizes everything into events in **one store per workspace tree**: `.agent-bus/events.ndjson`.
3. **Write back** — condenses the last 48 hours into a short "shared trail" and writes it into the file each agent **reads on startup** (`AGENTS.md` / `MEMORY.md` / `CLAUDE.md`).

So you never copy-paste, and the AI never has to remember to go looking. It opens its own entry file and already knows where the previous agent stopped.

![How it works](docs/principle-metaphor.png)

## Quick start

Requires **Node.js ≥ 22.15** (built-in zstd). Works on Windows, macOS and Linux.

```bash
git clone <this-repo> agent-bus
cd agent-bus
node bin/bus.mjs init --project /path/to/your/project
```

Then:

```bash
node bin/bus.mjs brief              # where it stopped / what's next / what's blocked
node bin/bus.mjs note "conclusion"  # log a conclusion
node bin/bus.mjs search "keyword"   # local BM25 search, no network
node bin/bus.mjs status             # state (--fast skips the session scan)
node bin/bus.mjs doctor             # one-shot self-check
```

### Scriptable self-check

`doctor` also takes `--json`, so cron jobs and status bars can read the result instead of parsing prose:

```bash
node bin/bus.mjs doctor --json
# { "project": "...", "checks": [{ "name": "事件库可读", "ok": true, "detail": "1234 条 · 0.6 MB" }, ...], "bad": 0 }
```

Exit status is `0` even when a check fails — read `bad` (count) or the `ok` flags, and alert on `bad > 0`.

## Daemon mode (optional)

`bus init` does **not** start anything in the background — run `bus capture` or `bus brief` when you want a refresh. If you switch between agents many times a day, let it run as a background service:

```bash
node bin/bus.mjs watch                   # foreground (Ctrl+C to stop)
node bin/bus.mjs watch --interval 5000   # poll interval (default 2000ms)
node bin/bus.mjs autostart               # start at login (Windows: Startup folder, no window)
node bin/bus.mjs autostart --off         # remove autostart
node bin/bus.mjs stop                    # stop a running daemon
```

The daemon is a **single-process poller**: no thread pool, no self-restart, no child processes. A `watch.lock` single-instance lock makes a second start exit immediately, so you never end up with several daemons fighting over the same store.

Measured (2026-12-07, one machine): 10 hours resident, 314 s CPU total (under 1% average), 68.7 MB RSS.

**Should you run it?**

| Your usage | Recommendation |
|---|---|
| Switching between 2+ agents all day | Run the daemon, skip the manual capture |
| One agent, occasionally | Not needed, `bus capture` is enough |
| No background processes at all | `bus init --no-daemon`; only the commands you type will ever run |

## Supported agents

| Agent | Reads its log from | Writes back to |
|---|---|---|
| DeepSeek Harness | `~/.dsh/sessions/**/*.jsonl.zstd` | `AGENTS.md` (+ `CLAUDE.md` copy) |
| WorkBuddy | `~/.workbuddy/projects/**/*.jsonl` | `MEMORY.md`, `SOUL.md` (when present) |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl[.zst]` | `AGENTS.md` |
| Claude Code | `~/.claude/projects/**/*.jsonl` | `AGENTS.md` / `CLAUDE.md` |

## Key mechanisms

| Mechanism | What it does |
|---|---|
| **Handoff note** | One per workspace tree: where it stopped / what's next / what's blocked. Anyone can update it. |
| **Delivery gate** | You cannot claim "done" without an existing artifact *and* a verify command that exits 0. |
| **Handoff pack** | Files + manifest + notes bundled into one folder the next agent can pick up. |
| **Local event store** | Append-only, deduped by id, aged out to `events.archive.ndjson` (archived, never deleted). |
| **Nested workspaces** | A subdirectory resolves to its root workspace's store, so changing folders doesn't split the memory. |

## Security boundaries (by design)

> The five rules below describe **default behaviour**. Resident mode and autostart are opt-in — you have to run `bus autostart` explicitly. See the previous section.

- **No network.** No HTTP client, no cloud calls.
- **No credentials.** It never touches `~/.dsh` credentials or browser cookies.
- **No autostart by default.** `bus init` writes no registry keys, creates no scheduled tasks, starts no daemon.
- **No child processes.** The daemon is a single poller that never restarts itself; `bus init --no-daemon` keeps it out entirely.
- **No host config edits.** It does not write WorkBuddy's `mcp.json` or trust file — add the MCP server yourself if you want it.

All data stays on your machine. `bus verify-security` and `expert/verify-security.mjs` enforce these boundaries at build time.

## Layout

```
bin/           CLI entry (bus.mjs)
src/           adapters, event store, rendering/injection, relay, gate, handoff, MCP
templates/     WorkBuddy skills and daemon templates
test/          Node native tests (81)
expert/        WorkBuddy expert package source (used for packaging)
docs/          diagrams
```

## Development

```bash
node --test "test/*.test.mjs"     # 81/81
node expert/verify-manifest.mjs   # validate the expert package manifest
```

## Relationship to the paid version

This repo is the **source and the reasoning** — MIT, use it, fork it, change it.

If you would rather skip the setup, there is a one-click package on the WorkBuddy expert marketplace (expert + skills + runtime, bundled). You pay for the packaging and the support, not for the license.

## Licence

MIT © 十六在思考 (Shiliuzai)

## Contact

- Email: pandaricklehe@gmail.com
- WeChat: pandarick916
