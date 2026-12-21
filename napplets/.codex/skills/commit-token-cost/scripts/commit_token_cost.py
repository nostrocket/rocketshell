#!/usr/bin/env python3
"""Estimate API-equivalent Codex token cost per Git commit."""

import argparse
import json
import sqlite3
import subprocess
import sys
from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_HALF_UP
from pathlib import Path


USAGE_KEYS = (
    "input_tokens",
    "cached_input_tokens",
    "output_tokens",
    "reasoning_output_tokens",
    "total_tokens",
)
BTC_SPOT_URL = "https://api.coinbase.com/v2/prices/BTC-USD/spot"
BTC_SPOT_DOCS_URL = "https://docs.cdp.coinbase.com/coinbase-business/track-apis/prices"
SATS_PER_BTC = Decimal("100000000")
USD_CENT = Decimal("0.01")
MINIMAX_LEDGER_RELATIVE = Path("v2") / "sqlite" / "runtime-state.sqlite"
MINIMAX_MODEL_PREFIX = "minimax/"
CODEX_DIAGNOSTIC_KEYS = (
    "logs_found",
    "usage_samples",
    "events_in_repo",
    "invalid_json_lines",
    "unreadable_logs",
    "dropped_outside_repo",
    "dropped_missing_timestamp",
    "dropped_missing_model",
    "dropped_empty",
    "duplicates",
)
MINIMAX_DIAGNOSTIC_KEYS = (
    "rows",
    "events_in_repo",
    "dropped_missing_workspace",
    "dropped_outside_repo",
    "dropped_missing_timestamp",
    "dropped_missing_model",
    "dropped_empty",
    "duplicates",
)


class ReportError(Exception):
    """Expected input or repository error."""


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Estimate API-equivalent USD cost per Git commit from Codex logs."
    )
    selector = parser.add_mutually_exclusive_group()
    selector.add_argument("--commit", default=None, help="Single Git revision (default: HEAD).")
    selector.add_argument("--range", dest="commit_range", help="Revision range accepted by git rev-list.")
    parser.add_argument("--repo", default=".", help="Git worktree path (default: current directory).")
    parser.add_argument(
        "--codex-home",
        default=str(Path.home() / ".codex"),
        help="Codex data directory (default: ~/.codex).",
    )
    parser.add_argument(
        "--minimax-home",
        default=str(Path.home() / ".minimax"),
        help="MiniMax Code data directory (default: ~/.minimax).",
    )
    parser.add_argument(
        "--prices",
        default=str(Path(__file__).resolve().parent.parent / "references" / "prices.json"),
        help="Pinned pricing JSON path.",
    )
    parser.add_argument(
        "--btc-usd",
        default=None,
        help="BTC/USD spot-price override; skips live Coinbase lookup.",
    )
    parser.add_argument("--format", choices=("human", "json"), default="human")
    return parser.parse_args(argv)


def run_git(repo, *args):
    result = subprocess.run(
        ["git", "-C", str(repo), *args],
        text=True,
        capture_output=True,
        check=False,
    )
    if result.returncode:
        detail = result.stderr.strip().splitlines()
        raise ReportError(detail[-1] if detail else "git command failed")
    return result.stdout.strip()


def resolve_repo(path):
    root = run_git(Path(path).expanduser().resolve(), "rev-parse", "--show-toplevel")
    return Path(root).resolve()


def commit_record(repo, revision):
    raw = run_git(repo, "show", "-s", "--format=%H%x00%P%x00%ct%x00%cI%x00%s", revision)
    parts = raw.split("\0", 4)
    if len(parts) != 5:
        raise ReportError(f"could not read commit metadata for {revision}")
    parents = parts[1].split()
    parent_timestamp = None
    if parents:
        parent_timestamp = int(run_git(repo, "show", "-s", "--format=%ct", parents[0]))
    return {
        "hash": parts[0],
        "parents": parents,
        "parent_timestamp": parent_timestamp,
        "timestamp": int(parts[2]),
        "committed_at": parts[3],
        "subject": parts[4],
    }


def select_commits(repo, revision=None, commit_range=None):
    if commit_range:
        hashes = run_git(repo, "rev-list", "--reverse", "--first-parent", commit_range).splitlines()
        if not hashes:
            raise ReportError(f"range selects no commits: {commit_range}")
        return [commit_record(repo, value) for value in hashes]
    return [commit_record(repo, revision or "HEAD")]


def session_id(path):
    stem = path.stem
    return stem.rsplit("-", 5)[-5:] if stem.startswith("rollout-") else [stem]


def iter_log_paths(codex_home):
    selected = {}
    for dirname in ("sessions", "archived_sessions"):
        root = codex_home / dirname
        if not root.exists():
            continue
        for path in root.rglob("*.jsonl"):
            key = tuple(session_id(path))
            selected.setdefault(key, path)
    yield from sorted(selected.values())


def inside_repo(cwd, repo):
    if not cwd:
        return False
    try:
        Path(cwd).expanduser().resolve().relative_to(repo)
        return True
    except (OSError, ValueError):
        return False


def canonical_model_name(model):
    if not model:
        return model
    name = str(model).strip()
    if name.startswith(MINIMAX_MODEL_PREFIX):
        return name[len(MINIMAX_MODEL_PREFIX):]
    return name


def parse_timestamp(value):
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except (ValueError, TypeError):
        return None


def usage_values(usage):
    return {key: int(usage.get(key) or 0) for key in USAGE_KEYS}


def usage_delta(current, previous):
    if previous is None:
        return dict(current), False
    if all(current[key] >= previous[key] for key in USAGE_KEYS):
        return {key: current[key] - previous[key] for key in USAGE_KEYS}, False
    return dict(current), True


def event_fingerprint(timestamp, usage):
    return (timestamp, *(usage[key] for key in USAGE_KEYS))


def init_diagnostics(existing, keys):
    stats = existing if existing is not None else {}
    for key in keys:
        stats.setdefault(key, 0)
    return stats


def iter_usage_events(codex_home, repo, diagnostics=None):
    stats = init_diagnostics(diagnostics, CODEX_DIAGNOSTIC_KEYS)
    seen = set()
    for path in iter_log_paths(codex_home):
        stats["logs_found"] += 1
        cwd = None
        model = None
        previous = None
        try:
            handle = path.open("r", encoding="utf-8", errors="replace")
        except OSError as error:
            stats["unreadable_logs"] += 1
            print(f"warning: cannot read Codex log {path}: {error}", file=sys.stderr)
            continue
        with handle:
            for line_number, line in enumerate(handle, 1):
                if not any(marker in line for marker in ('"session_meta"', '"turn_context"', '"token_count"')):
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError as error:
                    stats["invalid_json_lines"] += 1
                    print(
                        f"warning: invalid JSON in {path}:{line_number}: {error.msg}",
                        file=sys.stderr,
                    )
                    continue
                payload = obj.get("payload") or {}
                record_type = obj.get("type")
                if record_type == "session_meta":
                    cwd = cwd or payload.get("cwd")
                    continue
                if record_type == "turn_context":
                    cwd = payload.get("cwd") or cwd
                    model = canonical_model_name(payload.get("model") or model)
                    continue
                if record_type != "event_msg" or payload.get("type") != "token_count":
                    continue
                info = payload.get("info") or {}
                cumulative_raw = info.get("total_token_usage")
                if cumulative_raw:
                    cumulative = usage_values(cumulative_raw)
                    delta, reset = usage_delta(cumulative, previous)
                    previous = cumulative
                    fingerprint = event_fingerprint(obj.get("timestamp"), cumulative)
                    if fingerprint in seen:
                        stats["duplicates"] += 1
                        continue
                    seen.add(fingerprint)
                    stats["usage_samples"] += 1
                else:
                    last = info.get("last_token_usage")
                    if not last:
                        continue
                    delta = usage_values(last)
                    reset = False
                    fingerprint = event_fingerprint(obj.get("timestamp"), delta)
                    if fingerprint in seen:
                        stats["duplicates"] += 1
                        continue
                    seen.add(fingerprint)
                    stats["usage_samples"] += 1
                timestamp = parse_timestamp(obj.get("timestamp"))
                if not timestamp:
                    stats["dropped_missing_timestamp"] += 1
                    continue
                if not model:
                    stats["dropped_missing_model"] += 1
                    continue
                if not inside_repo(cwd, repo):
                    stats["dropped_outside_repo"] += 1
                    continue
                if not any(delta.values()):
                    stats["dropped_empty"] += 1
                    continue
                delta.update(
                    {
                        "timestamp": timestamp,
                        "model": model,
                        "counter_reset": reset,
                        "source": "codex",
                    }
                )
                stats["events_in_repo"] += 1
                yield delta


def minimax_ledger_path(minimax_home):
    return minimax_home / MINIMAX_LEDGER_RELATIVE


def parse_ledger_timestamp(value):
    if value is None:
        return None
    try:
        numeric = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    if not numeric.is_finite() or numeric <= 0:
        return None
    if numeric >= Decimal("100000000000000"):
        numeric /= Decimal("1000000")
    elif numeric >= Decimal("100000000000"):
        numeric /= Decimal("1000")
    return float(numeric)


def ledger_counter(row, key, row_id):
    raw_value = row.get(key)
    try:
        value = int(raw_value or 0)
    except (TypeError, ValueError) as error:
        raise ReportError(
            f"invalid MiniMax token counter {key} in ledger row {row_id}"
        ) from error
    if value < 0:
        raise ReportError(f"negative MiniMax token counter {key} in ledger row {row_id}")
    return value


def iter_minimax_usage(minimax_home, repo, diagnostics=None):
    stats = init_diagnostics(diagnostics, MINIMAX_DIAGNOSTIC_KEYS)
    path = minimax_ledger_path(minimax_home)
    stats["ledger_path"] = str(path)
    stats["ledger_found"] = path.exists()
    if not path.exists():
        return
    try:
        connection = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5.0)
    except sqlite3.Error as error:
        raise ReportError(f"cannot open MiniMax token ledger {path}: {error}") from error
    try:
        connection.row_factory = sqlite3.Row
        tables = {
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
        if "local_runtime_token_usage" not in tables:
            raise ReportError(
                f"MiniMax token ledger {path} has no local_runtime_token_usage table"
            )
        workspace_expression = "NULL"
        join_clause = ""
        if "local_runtime_sessions" in tables:
            columns = {
                row[1]
                for row in connection.execute("PRAGMA table_info(local_runtime_sessions)")
            }
            workspace_columns = [
                column
                for column in ("workspace_dir", "project_workspace_dir")
                if column in columns
            ]
            if workspace_columns:
                workspace_expression = (
                    "COALESCE("
                    + ", ".join(f"s.{column}" for column in workspace_columns)
                    + ")"
                )
            join_clause = (
                "LEFT JOIN local_runtime_sessions AS s ON s.session_id = t.session_id"
            )
        try:
            rows = connection.execute(
                f"""
                SELECT t.id, t.session_id, t.turn_id, t.model, t.ts,
                       t.input_tokens, t.output_tokens, t.reasoning_tokens,
                       t.cache_read_tokens, t.cache_write_tokens,
                       {workspace_expression} AS workspace_dir
                FROM local_runtime_token_usage AS t
                {join_clause}
                ORDER BY t.ts, t.id
                """
            ).fetchall()
        except sqlite3.Error as error:
            raise ReportError(f"cannot read MiniMax token ledger {path}: {error}") from error
    finally:
        connection.close()

    seen = set()
    for raw_row in rows:
        row = dict(raw_row)
        stats["rows"] += 1
        row_id = row.get("id")
        model = canonical_model_name(row.get("model"))
        if not model:
            stats["dropped_missing_model"] += 1
            continue
        timestamp = parse_ledger_timestamp(row.get("ts"))
        if timestamp is None:
            stats["dropped_missing_timestamp"] += 1
            continue
        workspace = row.get("workspace_dir")
        if not workspace:
            stats["dropped_missing_workspace"] += 1
            continue
        if not inside_repo(workspace, repo):
            stats["dropped_outside_repo"] += 1
            continue
        input_tokens = ledger_counter(row, "input_tokens", row_id)
        output_tokens = ledger_counter(row, "output_tokens", row_id)
        reasoning_tokens = ledger_counter(row, "reasoning_tokens", row_id)
        cache_read_tokens = ledger_counter(row, "cache_read_tokens", row_id)
        cache_write_tokens = ledger_counter(row, "cache_write_tokens", row_id)
        fingerprint = (
            row.get("session_id"),
            row.get("turn_id"),
            model,
            row.get("ts"),
            input_tokens,
            output_tokens,
            reasoning_tokens,
            cache_read_tokens,
            cache_write_tokens,
        )
        if fingerprint in seen:
            stats["duplicates"] += 1
            continue
        seen.add(fingerprint)
        if not any((input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens)):
            stats["dropped_empty"] += 1
            continue
        uncached_input_tokens = input_tokens + cache_write_tokens
        cached_input_tokens = cache_read_tokens
        total_input_tokens = uncached_input_tokens + cached_input_tokens
        stats["events_in_repo"] += 1
        yield {
            "input_tokens": total_input_tokens,
            "cached_input_tokens": cached_input_tokens,
            "output_tokens": output_tokens,
            "reasoning_output_tokens": reasoning_tokens,
            "total_tokens": total_input_tokens + output_tokens,
            "timestamp": timestamp,
            "model": model,
            "counter_reset": False,
            "source": "minimax",
        }


def attribute_events(commits, events):
    buckets = {commit["hash"]: [] for commit in commits}
    for event in events:
        for commit in commits:
            lower = commit["parent_timestamp"]
            if (lower is None or event["timestamp"] > lower) and event["timestamp"] <= commit["timestamp"]:
                buckets[commit["hash"]].append(event)
                break
    return buckets


def load_prices(path):
    try:
        with path.open("r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, json.JSONDecodeError) as error:
        raise ReportError(f"cannot read pricing snapshot {path}: {error}") from error
    if data.get("tier") != "standard" or not data.get("rates"):
        raise ReportError("pricing snapshot must contain Standard rates")
    if "sources" not in data and data.get("source_url"):
        data["sources"] = [
            {
                "name": "OpenAI API pricing",
                "url": data["source_url"],
                "retrieved_on": data.get("retrieved_on"),
            }
        ]
    return data


def positive_decimal(value, label):
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError) as error:
        raise ReportError(f"{label} is not a valid decimal: {value}") from error
    if not amount.is_finite() or amount <= 0:
        raise ReportError(f"{label} must be a positive finite decimal")
    return amount


def bitcoin_quote(override=None, runner=subprocess.run, now=None):
    if override is not None:
        return {
            "btc_usd": str(positive_decimal(override, "--btc-usd")),
            "source_url": None,
            "source_documentation_url": BTC_SPOT_DOCS_URL,
            "source": "command-line --btc-usd override",
            "retrieved_at": (now or datetime.now(timezone.utc)).isoformat(),
        }

    try:
        response = runner(
            [
                "curl",
                "--fail",
                "--silent",
                "--show-error",
                "--max-time",
                "10",
                "--header",
                "Accept: application/json",
                BTC_SPOT_URL,
            ],
            text=True,
            capture_output=True,
            check=False,
        )
    except OSError as error:
        raise ReportError(f"Coinbase BTC/USD spot lookup failed: {error}") from error
    if response.returncode:
        detail = response.stderr.strip().splitlines()
        raise ReportError(
            f"Coinbase BTC/USD spot lookup failed: "
            f"{detail[-1] if detail else f'curl exited {response.returncode}'}"
        )
    try:
        payload = json.loads(response.stdout)
    except (TypeError, json.JSONDecodeError) as error:
        raise ReportError(f"Coinbase BTC/USD spot response is invalid JSON: {error}") from error
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict) or data.get("currency") != "USD":
        raise ReportError("Coinbase BTC/USD spot response has unexpected currency or shape")
    return {
        "btc_usd": str(positive_decimal(data.get("amount"), "Coinbase BTC/USD spot price")),
        "source_url": BTC_SPOT_URL,
        "source_documentation_url": BTC_SPOT_DOCS_URL,
        "source": "Coinbase BTC-USD spot price",
        "retrieved_at": (now or datetime.now(timezone.utc)).isoformat(),
    }


def add_bitcoin_estimates(report, quote):
    btc_usd = positive_decimal(quote["btc_usd"], "BTC/USD spot price")
    for commit in report["commits"]:
        cost_usd = Decimal(commit["usage"]["api_equivalent_cost_usd"])
        sats = cost_usd * SATS_PER_BTC / btc_usd
        commit["usage"]["api_equivalent_cost_sats"] = int(
            sats.to_integral_value(rounding=ROUND_HALF_UP)
        )
    report["bitcoin_quote"] = quote
    return report


def format_usd(amount):
    """Round a USD cost upward to cents and preserve two decimal places."""
    return format(Decimal(amount).quantize(USD_CENT, rounding=ROUND_CEILING), ".2f")


def parse_clock_minutes(value):
    try:
        parts = str(value).strip().split(":")
        if len(parts) != 2:
            raise ValueError
        hours = int(parts[0])
        minutes = int(parts[1])
    except (TypeError, ValueError) as error:
        raise ReportError(f"invalid schedule time: {value}") from error
    if hours < 0 or hours > 24 or minutes < 0 or minutes > 59 or (hours == 24 and minutes != 0):
        raise ReportError(f"invalid schedule time: {value}")
    return hours * 60 + minutes


def is_off_peak_timestamp(timestamp, schedule):
    if not isinstance(schedule, dict):
        raise ReportError("invalid off-peak schedule")
    zone = schedule.get("timezone", "UTC")
    if zone != "UTC":
        raise ReportError(f"unsupported off-peak schedule timezone: {zone}")
    weekdays = schedule.get("peak_weekdays")
    windows = schedule.get("peak_windows_utc")
    if not isinstance(weekdays, list) or not weekdays or not isinstance(windows, list) or not windows:
        raise ReportError("off-peak schedule must define peak_weekdays and peak_windows_utc")
    try:
        moment = datetime.fromtimestamp(float(timestamp), timezone.utc)
    except (TypeError, ValueError, OverflowError, OSError) as error:
        raise ReportError(f"invalid event timestamp for time-of-day pricing: {timestamp}") from error
    try:
        peak_days = {int(day) for day in weekdays}
    except (TypeError, ValueError) as error:
        raise ReportError("off-peak schedule has invalid peak weekdays") from error
    if moment.weekday() not in peak_days:
        return True
    seconds = moment.hour * 3600 + moment.minute * 60 + moment.second + moment.microsecond / 1000000
    for window in windows:
        try:
            start_text, end_text = str(window).split("-", 1)
        except ValueError as error:
            raise ReportError(f"invalid off-peak schedule window: {window}") from error
        start = parse_clock_minutes(start_text) * 60
        end = parse_clock_minutes(end_text) * 60
        if start <= seconds < end:
            return False
    return True


def resolve_event_rate(model, prices, event):
    base = prices["rates"].get(model)
    if base is None:
        raise ReportError(f"unknown model pricing: {event.get('model', model)}")
    schedule = base.get("off_peak_schedule")
    if schedule is None:
        return base, "standard"
    if event.get("timestamp") is None:
        raise ReportError(f"model {model} requires an event timestamp for time-of-day pricing")
    if is_off_peak_timestamp(event["timestamp"], schedule):
        off_peak = base.get("off_peak")
        if not isinstance(off_peak, dict):
            raise ReportError(f"pricing snapshot missing off-peak rates for model {model}")
        selected = dict(base)
        selected.update(off_peak)
        return selected, "off_peak"
    return base, "peak"


def summarize_events(events, prices):
    totals = defaultdict(int)
    for key in (
        "input_tokens",
        "cached_input_tokens",
        "uncached_input_tokens",
        "output_tokens",
        "reasoning_output_tokens",
        "calls",
        "counter_resets",
    ):
        totals[key] = 0
    models = defaultdict(lambda: defaultdict(int))
    effective_rates = {}
    for event in events:
        model = canonical_model_name(event["model"])
        uncached = event["input_tokens"] - event["cached_input_tokens"]
        if uncached < 0:
            raise ReportError(f"cached input exceeds input for model {model}")
        rate, period = resolve_event_rate(model, prices, event)
        effective_rates[(model, period)] = rate
        threshold = prices.get("long_context_threshold_input_tokens")
        long_context = bool(
            threshold and event["input_tokens"] > threshold and rate.get("long_input") is not None
        )
        context = "long" if long_context else "short"
        row = models[(model, context, period)]
        row["input_tokens"] += event["input_tokens"]
        row["cached_input_tokens"] += event["cached_input_tokens"]
        row["uncached_input_tokens"] += uncached
        row["output_tokens"] += event["output_tokens"]
        row["reasoning_output_tokens"] += event["reasoning_output_tokens"]
        row["calls"] += 1
        row["counter_resets"] += int(event["counter_reset"])
    unit = Decimal(str(prices["unit_tokens"]))
    model_rows = []
    total_cost = Decimal("0")
    for (model, context, period), counts in sorted(models.items()):
        rate = effective_rates[(model, period)]
        prefix = "long_" if context == "long" else ""
        input_rate = rate[f"{prefix}input"]
        cached_rate = rate[f"{prefix}cached_input"]
        output_rate = rate[f"{prefix}output"]
        if counts["cached_input_tokens"] and cached_rate is None:
            raise ReportError(f"official snapshot has no cached-input rate for model {model}")
        uncached_cost = Decimal(counts["uncached_input_tokens"]) * Decimal(input_rate) / unit
        cached_cost = (
            Decimal(counts["cached_input_tokens"]) * Decimal(cached_rate) / unit
            if cached_rate is not None
            else Decimal("0")
        )
        output_cost = Decimal(counts["output_tokens"]) * Decimal(output_rate) / unit
        reported_uncached_cost = format_usd(uncached_cost)
        reported_cached_cost = format_usd(cached_cost)
        reported_output_cost = format_usd(output_cost)
        reported_cost = format_usd(
            Decimal(reported_uncached_cost)
            + Decimal(reported_cached_cost)
            + Decimal(reported_output_cost)
        )
        total_cost += Decimal(reported_cost)
        row = dict(counts)
        row.update(
            {
                "model": model,
                "context": context,
                "period": period,
                "rates_usd_per_million": {
                    "input": input_rate,
                    "cached_input": cached_rate,
                    "output": output_rate,
                },
                "uncached_input_cost_usd": reported_uncached_cost,
                "cached_input_cost_usd": reported_cached_cost,
                "output_cost_usd": reported_output_cost,
                "api_equivalent_cost_usd": reported_cost,
            }
        )
        model_rows.append(row)
        for key in (
            "input_tokens",
            "cached_input_tokens",
            "uncached_input_tokens",
            "output_tokens",
            "reasoning_output_tokens",
            "calls",
            "counter_resets",
        ):
            totals[key] += counts[key]
    result = dict(totals)
    result["api_equivalent_cost_usd"] = format_usd(total_cost)
    result["models"] = model_rows
    return result


def build_report(repo, commits, events, prices, diagnostics=None):
    buckets = attribute_events(commits, events)
    attributed_events = sum(len(bucket) for bucket in buckets.values())
    rows = []
    for commit in commits:
        row = dict(commit)
        row["usage"] = summarize_events(buckets[commit["hash"]], prices)
        rows.append(row)
    pricing = {
        key: prices.get(key)
        for key in (
            "source_url",
            "retrieved_on",
            "tier",
            "currency",
            "unit_tokens",
            "long_context_threshold_input_tokens",
        )
    }
    pricing["sources"] = prices.get("sources") or []
    return {
        "label": "API-equivalent estimate; not actual runtime billing",
        "repository": str(repo),
        "attribution": "recorded worktree/cwd inside repository; first-parent committer-time interval",
        "pricing": pricing,
        "diagnostics": {
            "usage_events_scanned": len(events),
            "usage_events_attributed": attributed_events,
            "sources": diagnostics or {},
        },
        "commits": rows,
    }


def format_source_summary(report):
    sources = (report.get("diagnostics") or {}).get("sources") or {}
    parts = []
    codex = sources.get("codex") or {}
    if codex:
        parts.append(
            f"Codex {codex.get('logs_found', 0)} log(s), "
            f"{codex.get('events_in_repo', 0)} worktree event(s)"
        )
    minimax = sources.get("minimax") or {}
    if minimax:
        state = "found" if minimax.get("ledger_found") else "missing"
        parts.append(
            f"MiniMax ledger {state} at {minimax.get('ledger_path')}, "
            f"{minimax.get('rows', 0)} row(s), "
            f"{minimax.get('events_in_repo', 0)} worktree event(s)"
        )
    return "; ".join(parts)


def print_human(report):
    pricing = report["pricing"]
    quote = report["bitcoin_quote"]
    print(report["label"])
    print(f"Repository: {report['repository']}")
    print(f"Attribution: {report['attribution']}")
    source_summary = format_source_summary(report)
    if source_summary:
        print(f"Usage sources: {source_summary}")
    print(f"Pricing: {pricing['tier']}, retrieved {pricing['retrieved_on']}")
    print(f"Source: {pricing['source_url']}")
    for source in pricing.get("sources", []):
        if source.get("url") == pricing.get("source_url"):
            continue
        print(
            f"Pricing source: {source.get('name') or 'additional source'}, "
            f"{source.get('url')}, retrieved {source.get('retrieved_on')}"
        )
    print(
        f"BTC/USD: ${Decimal(quote['btc_usd']):,.2f}, "
        f"{quote['source']}, retrieved {quote['retrieved_at']}"
    )
    print()
    print("Commit       Cost USD   Cost sats       Input      Cached     Output  Subject")
    for commit in report["commits"]:
        usage = commit["usage"]
        cost = Decimal(usage["api_equivalent_cost_usd"])
        print(
            f"{commit['hash'][:10]:10}  ${cost:>11.2f}  "
            f"{usage['api_equivalent_cost_sats']:>10,}  "
            f"{usage.get('input_tokens', 0):>10,}  {usage.get('cached_input_tokens', 0):>10,}  "
            f"{usage.get('output_tokens', 0):>9,}  {commit['subject']}"
        )
    print()
    print("Reasoning tokens are included in output tokens and are not added twice.")


def format_no_usage_error(commits, events, diagnostics):
    targets = ", ".join(
        f"{commit['hash'][:10]} ({commit['committed_at']})" for commit in commits
    )
    parts = [f"no attributable token usage for selected commit(s): {targets}"]
    codex = diagnostics.get("codex") or {}
    if codex:
        parts.append(
            f"Codex logs scanned={codex.get('logs_found', 0)}, "
            f"worktree events={codex.get('events_in_repo', 0)}, "
            f"outside-repo drops={codex.get('dropped_outside_repo', 0)}, "
            f"missing-model drops={codex.get('dropped_missing_model', 0)}"
        )
    minimax = diagnostics.get("minimax") or {}
    if minimax:
        parts.append(
            f"MiniMax ledger found={bool(minimax.get('ledger_found'))} "
            f"path={minimax.get('ledger_path')}, rows={minimax.get('rows', 0)}, "
            f"worktree events={minimax.get('events_in_repo', 0)}, "
            f"missing-workspace drops={minimax.get('dropped_missing_workspace', 0)}"
        )
    if events:
        parts.append(
            f"{len(events)} worktree usage event(s) discovered outside selected commit intervals"
        )
    else:
        parts.append("no usage events matched the worktree from any supported runtime source")
    return "; ".join(parts)


def main(argv=None):
    try:
        args = parse_args(argv)
        repo = resolve_repo(args.repo)
        commits = select_commits(repo, args.commit, args.commit_range)
        prices = load_prices(Path(args.prices).expanduser().resolve())
        diagnostics = {"codex": {}, "minimax": {}}
        codex_events = list(
            iter_usage_events(
                Path(args.codex_home).expanduser().resolve(), repo, diagnostics["codex"]
            )
        )
        minimax_events = list(
            iter_minimax_usage(
                Path(args.minimax_home).expanduser().resolve(), repo, diagnostics["minimax"]
            )
        )
        events = codex_events + minimax_events
        events.sort(key=lambda event: event["timestamp"])
        buckets = attribute_events(commits, events)
        if not any(buckets.values()):
            raise ReportError(format_no_usage_error(commits, events, diagnostics))
        report = build_report(repo, commits, events, prices, diagnostics=diagnostics)
        report = add_bitcoin_estimates(report, bitcoin_quote(args.btc_usd))
        if args.format == "json":
            print(json.dumps(report, indent=2, ensure_ascii=False))
        else:
            print_human(report)
        return 0
    except ReportError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
