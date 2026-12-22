---
name: commit-token-cost
description: Estimate Codex or MiniMax Code token usage and API-equivalent cost in USD and bitcoin sats for individual Git commits from local Codex JSONL logs or MiniMax Code runtime token counters, pinned official Standard API prices, and a live BTC/USD spot quote. Use when asked for token counts, dollar or sat value, AI cost, or model usage per commit, revision, or commit range.
---

# Commit Token Cost

Use bundled deterministic script. Report USD and sat values as **API-equivalent estimates**, never actual billing.

## Workflow

1. Check the pricing snapshot sources, URLs, and retrieval dates in `references/prices.json`. If current official Standard API prices changed, update the snapshot and retrieval dates before calculating.
2. Run script from target repository:

```bash
python3 /absolute/path/to/commit-token-cost/scripts/commit_token_cost.py --repo . --commit HEAD
python3 /absolute/path/to/commit-token-cost/scripts/commit_token_cost.py --repo . --range 'main~5..main'
python3 /absolute/path/to/commit-token-cost/scripts/commit_token_cost.py --repo . --range 'main~5..main' --format json
python3 /absolute/path/to/commit-token-cost/scripts/commit_token_cost.py --repo . --commit HEAD --btc-usd 50000
```

The script scans both Codex logs (default `~/.codex`, override with `--codex-home`) and the MiniMax Code runtime ledger (default `~/.minimax`, override with `--minimax-home`). If you are using another agent harness, see [Other agent harnesses](#other-agent-harnesses) before calculating.
3. Use live unauthenticated [Coinbase `BTC-USD` spot price](https://docs.cdp.coinbase.com/coinbase-business/track-apis/prices) by default. Use `--btc-usd` only for reproducible or offline runs.
4. Report attribution method, usage source diagnostics, uncovered limitations, API pricing sources/dates, and BTC quote source/time with result.
5. Stop on unknown model pricing, an unavailable BTC quote, or no attributable usage. Never substitute a similar model, stale quote, or invented rate. When no usage can be attributed to the selected commit intervals, the script exits nonzero and reports which sources were scanned and why events were dropped instead of silently emitting `$0.00`.

## Accounting

- **Codex JSONL**: Read `sessions` and `archived_sessions` logs using the recorded working directory inside the worktree and the model from each turn. Do not filter out non-OpenAI providers. Derive per-call usage from cumulative counter deltas; treat decreasing counters as reset and ignore unchanged cumulative samples. Fall back to `last_token_usage` only when cumulative usage is absent. Deduplicate copied JSONL events by timestamp and usage fingerprint.
- **MiniMax Code ledger**: Read the SQLite ledger at `<minimax-home>/v2/sqlite/runtime-state.sqlite` (read-only), joining `local_runtime_token_usage` to `local_runtime_sessions.workspace_dir` (falling back to `project_workspace_dir`). Ledger rows are per-call counters, not cumulative. Convert epoch-millisecond timestamps to seconds, strip the `minimax/` model-provider prefix, and deduplicate rows by session, turn, model, timestamp, and counters.
- MiniMax ledger `input_tokens` is new uncached input; `cache_read_tokens` and `cache_write_tokens` are reported separately. Normalize total input to `input + cache_write + cache_read`, cached input to `cache_read`, and uncached input to `input + cache_write`.
- Calculate uncached input as `input_tokens - cached_input_tokens`; price cached input separately.
- Price `output_tokens` once. `reasoning_output_tokens` is a reported subset of output, not extra billable output.
- Select official long-context rates per call when input exceeds snapshot threshold and that model has a published long-context rate.
- Price time-of-day models from each event timestamp using the schedule in the snapshot. `DeepSeek-Flash` uses peak rates on UTC Monday–Friday 01:00–04:00 and 06:00–10:00 and off-peak rates at all other times and weekends; Chinese public holidays are not modeled by the snapshot.
- Calculate each USD price component with full precision, round it upward to two decimal places, then sum reported components for totals.
- Convert each rounded reported USD estimate with `USD / BTC-USD * 100,000,000`, rounded to nearest sat.

For routine calculations, use the script's attribution label and diagnostics without loading more
context. Read [attribution details](references/attribution.md) only when asked to
explain, assess, or interpret commit attribution or its accuracy.

## Other agent harnesses

If you are running under a harness other than Codex or MiniMax Code, implement a
read-only adapter for that harness's local token usage metadata in
`scripts/commit_token_cost.py` before calculating trailers. Include:

- workspace and timestamp filtering in the same parent-exclusive,
  commit-inclusive intervals;
- model normalization and per-call usage or cumulative-delta handling with
  reset and deduplication behavior;
- cached input, cache-write, output, and reasoning-token accounting;
- regression tests for the discovered log format and failure modes; and
- documentation of the new source and its attribution limits here and in
  [attribution.md](references/attribution.md).

Keep pricing pinned to authoritative snapshots and follow the privacy rules
below. Never invent token counts or model prices, skip the calculation, or emit
a silent `$0.00`; if the harness logs cannot supply attributable usage, fail
clearly and report the blocker.

## Privacy

Read only metadata, timestamps, model names, working directories, and token counters. For MiniMax Code, query only those ledger columns and session workspace paths; never read message content. For other harnesses, read only equivalent metadata and counters, never prompts, responses, tool payloads, or credentials. Never print prompts, responses, tool payloads, credentials, or full session records.
