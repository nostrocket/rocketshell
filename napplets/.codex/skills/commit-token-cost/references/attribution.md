# Commit attribution

## Plain-language meaning

Treat each commit as a time window. For a commit made at 10:30 whose first
parent was made at 10:00, select token events that:

- record a working directory inside the selected Git worktree;
- occurred after 10:00; and
- occurred at or before 10:30.

Assign all selected usage to the 10:30 commit. Use the first parent's commit
time as the lower boundary for merge commits. The interval is therefore
`(first-parent committer time, commit committer time]`. An event exactly at
the parent commit time belongs to the parent window; an event exactly at the
commit time belongs to that commit.

## Usage sources

Codex JSONL logs record cumulative counters under a session working directory
and model. Subtract each prior cumulative counter from the next before summing,
so repeated snapshots are not counted again. Treat a decreasing counter as a
reset. Use the model recorded with each turn. Events are accepted from any
configured Codex model provider; provider allowlisting previously dropped
local or third-party provider sessions. Identical copied events are
deduplicated by timestamp and usage fingerprint.

MiniMax Code stores per-call counters in the SQLite ledger at
`<minimax-home>/v2/sqlite/runtime-state.sqlite`. The script reads
`local_runtime_token_usage` joined to `local_runtime_sessions` for the
session workspace directory, without reading message content. Rows are already
per-call deltas: `input_tokens` is new uncached input, `cache_read_tokens`
is cached input, and `cache_write_tokens` is normalized into uncached input.
Reasoning tokens are a reported subset of output and are not added twice.
Epoch-millisecond row timestamps are converted to seconds, model names such as
`minimax/DeepSeek-Flash` are normalized to their pricing key, and duplicate
rows are removed by session, turn, model, timestamp, and counters.

DeepSeek-Flash peak/off-peak selection uses each event's UTC timestamp against
the pinned schedule: peak is Monday–Friday 01:00–04:00 and 06:00–10:00 UTC;
other hours and weekends are off-peak. Chinese public holidays are not modeled,
so a holiday weekday inside a peak window is estimated at peak rates.

The script ships with Codex and MiniMax Code sources. Agents running under a
different harness must add a read-only adapter for that harness's local token
metadata, with regression tests and updated skill documentation, rather than
skipping the calculation, inventing usage, or reporting a silent zero.

## What the estimate establishes

The result establishes how much recorded Codex or MiniMax Code usage falls
inside that worktree and time interval. It does not establish that every
selected prompt caused the commit or that every line in the commit came from
one runtime. The script does not inspect diffs or infer prompt-to-file
causality.

Attribution can skew when:

- concurrent work uses the same worktree during the interval;
- relevant work happened before the parent commit or after the target commit;
- a session recorded a working directory outside the selected worktree, or a
  MiniMax session has no recorded workspace;
- commit times changed through amend or rebase;
- clocks differ;
- uncommitted work overlaps the interval; or
- a Chinese public holiday changes DeepSeek-Flash peak/off-peak pricing.

Cost trailers use a two-pass workflow because a commit must exist before its
time window can be measured. Calculate the provisional commit, then amend only
its message with the estimate. The final commit time can differ slightly, so
the trailer describes the pre-amend commit's near-final interval.

Cache-write tokens remain in the uncached-input bucket. When no usage event can
be attributed, the script fails with source diagnostics rather than reporting a
silent zero. Report every value as an API-equivalent estimate, not invoice
parity or actual Codex/MiniMax billing; MiniMax uses standard pay-as-you-go
published rates even when work ran through a subscription plan.
