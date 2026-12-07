# ROADMAP (internal — not shipped in the buyer package)

> Updated 2026-12-07 · current release 2.2.14 · pricing ¥15 one-off
> Constraint: WorkBuddy asset uploads are capped at **20 MB**, and every file inside the buyer zip is security-scanned.

## Done (main line)

| Version | Change |
|---|---|
| 2.2.6 | Expert installed but not listed: write the WorkBuddy marketplace directory and `marketplace.json` as well |
| 2.2.7 | Nested workspaces: `brief` / `BRIEF.md` in a subdirectory merges the root space |
| 2.2.8 | Global memory: one event store per workspace tree + `bus link-root` migration + archiving instead of deletion |
| 2.2.9 | Stripped `bus.mjs.bak` from the package (−29 KB), fixed doc escaping, added the "what to say first" prompt |
| 2.2.10 | `status` 1.1 s → 0.29 s (line counting + tail parsing + cwd disk cache) |
| 2.2.12 | `status --fast` (185 ms), skipping the session scan |
| 2.2.13 | `bus doctor` self-checks with `--json` |
| 2.2.14 | Documented the optional daemon mode; English docs and diagrams |

## Planned

### A. Offline semantic search (**experimented, verdict: deferred** — see `experiments/local-embed/FINDINGS.md`)

**Goal:** "search by meaning" without network access and without reading credentials.

**Hard constraints**
- Total upload ≤ 20 MB: the package is about 130 KB, so the model must be ≤ 19 MB. `onnxruntime` native dependencies push it over; pure JS or precompiled is required.
- No HTTP/`fetch` code anywhere in the package, or it fails the security scan — so the model ships with the package or the user drops it in by hand.
- The vector store is generated **locally by the user** and never ships.

**Candidate models (quantised)**

| Model | Params | int8 size | 384/512 dims | Note |
|---|---|---|---|---|
| bge-micro-zh | ~8M | **~8–10 MB** | 384 | First choice, size is workable |
| MiniLM-L3 | ~17M | ~12–17 MB | 384 | Second choice |
| bge-small-zh-v1.5 | ~24M | ~24 MB | 512 | Over budget, would need external hosting |

**Runtime dependency:** `onnxruntime-node` is a native module (~20 MB+) and blows the budget outright, so evaluate `onnxruntime-web` (WASM, ~2–5 MB) or pure-JS inference.

**Storage**
- Embed only `HIGH_VALUE` events (note / handoff / decision) — a few thousand rows.
- `vectors.ndjson`: 384 dims at float32 ≈ 1.5 KB/row → 5000 rows ≈ 7.5 MB; float16 halves that.

**Retrieval:** BM25 top 50 ∪ vector top 50 → RRF fusion; falls back to pure BM25 when the model is missing.

**Experiment result (run 2026-12-02):** technically sound (192 ms offline model load, 25 ms per 5-hit query, synonym 0.561 vs unrelated 0.364), but **the size budget fails**: model 22.9 MB + WASM 13.6 MB + code 1.3 MB ≈ **38 MB**, 1.9× the 20 MB ceiling. q4 made it worse (50 MB). Getting under 20 MB needs a Chinese model ≤ 5 MB, which does not exist today. **Revisit when:** ① the upload cap reaches ≥ 40 MB, ② a usable ≤ 5 MB Chinese model appears, ③ the platform allows distributing models separately.

**Acceptance test (once the constraints allow it)**
1. Take 500 real local events and craft 20 synonym-only queries.
2. Measure: BM25-only hit rate vs hybrid hit rate, index build time, per-query latency, package size delta.
3. Schedule only if the hit-rate gain is ≥ 15% **and** the delta stays ≤ 19 MB.

### B. Experience
- Setup guide: "common errors" (not initialised / runtime not found / WorkBuddy cannot see the memory).
- `bus doctor`: one-command self-check (runtime, event store, BRIEF freshness, expert registration).

### C. Performance
- `bus brief` 413 ms → target < 150 ms (derive the byte range from the 48 h window).
- Warn about the archiving policy when the store passes 64 MB.

### D. Commercial
- Watch conversion for 10–14 days after 2.2.10 ships; no price change.
- Only with volume: subscription / team edition / local-model edition.

## Explicitly out of scope

- Cloud model APIs (review red line: no network in the buyer package, no data leaving the machine).
- A resident daemon or autostart **inside the marketplace package** (review red line). The source tree offers it as an explicit opt-in; the packaged expert does not ship it.
- Rewriting the host's WorkBuddy `mcp.json` or trust file (review red line).
