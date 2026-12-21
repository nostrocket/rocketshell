#!/usr/bin/env python3
import contextlib
import importlib.util
import io
import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from subprocess import CompletedProcess


SCRIPT = Path(__file__).with_name("commit_token_cost.py")
PRICES = SCRIPT.parent.parent / "references" / "prices.json"
SPEC = importlib.util.spec_from_file_location("commit_token_cost", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def write_record(handle, timestamp, record_type, payload):
    handle.write(json.dumps({"timestamp": timestamp, "type": record_type, "payload": payload}) + "\n")


def token_payload(input_tokens, cached, output, reasoning, total=None):
    usage = {
        "input_tokens": input_tokens,
        "cached_input_tokens": cached,
        "output_tokens": output,
        "reasoning_output_tokens": reasoning,
        "total_tokens": total if total is not None else input_tokens + output,
    }
    return {"type": "token_count", "info": {"total_token_usage": usage}}


def write_minimax_ledger(minimax_home, sessions, rows):
    path = minimax_home / "v2" / "sqlite" / "runtime-state.sqlite"
    path.parent.mkdir(parents=True)
    connection = sqlite3.connect(path)
    connection.execute(
        "CREATE TABLE local_runtime_sessions ("
        "session_id TEXT, workspace_dir TEXT, project_workspace_dir TEXT)"
    )
    connection.execute(
        "CREATE TABLE local_runtime_token_usage ("
        "id INTEGER PRIMARY KEY, session_id TEXT, agent_name TEXT, "
        "framework_type TEXT, turn_id TEXT, model TEXT, ts INTEGER, "
        "input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER, "
        "cache_read_tokens INTEGER, cache_write_tokens INTEGER, cost_usd REAL, raw TEXT)"
    )
    connection.executemany(
        "INSERT INTO local_runtime_sessions VALUES (?, ?, ?)", sessions
    )
    connection.executemany(
        "INSERT INTO local_runtime_token_usage "
        "(session_id, agent_name, framework_type, turn_id, model, ts, "
        "input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, "
        "cache_write_tokens, cost_usd, raw) "
        "VALUES (?, 'mavis', 'pi-agent', ?, ?, ?, ?, ?, ?, ?, ?, 0.0, NULL)",
        rows,
    )
    connection.commit()
    connection.close()
    return path


def git_commit(repo, when):
    repo.mkdir(parents=True, exist_ok=True)
    for args in (
        ("init", "-q"),
        ("config", "user.email", "test@example.com"),
        ("config", "user.name", "Test"),
    ):
        subprocess.run(
            ["git", "-C", str(repo), *args],
            check=True,
            capture_output=True,
            text=True,
        )
    env = os.environ.copy()
    env["GIT_AUTHOR_DATE"] = when
    env["GIT_COMMITTER_DATE"] = when
    subprocess.run(
        ["git", "-C", str(repo), "commit", "--allow-empty", "-q", "-m", "problem: test commit"],
        check=True,
        capture_output=True,
        text=True,
        env=env,
    )


class CommitTokenCostTests(unittest.TestCase):
    def make_log(self, codex_home, repo):
        folder = codex_home / "sessions" / "2026" / "01" / "01"
        folder.mkdir(parents=True)
        path = folder / "rollout-2026-01-01T00-00-00-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl"
        with path.open("w", encoding="utf-8") as handle:
            write_record(
                handle,
                "1970-01-01T00:02:00Z",
                "session_meta",
                {"cwd": str(repo), "model_provider": "openai"},
            )
            write_record(handle, "1970-01-01T00:02:01Z", "turn_context", {"cwd": str(repo), "model": "gpt-5"})
            write_record(handle, "1970-01-01T00:02:30Z", "event_msg", token_payload(100, 40, 20, 10))
            # Repeated cumulative sample must add zero, not double-count.
            write_record(handle, "1970-01-01T00:02:31Z", "event_msg", token_payload(100, 40, 20, 10))
            write_record(handle, "1970-01-01T00:02:40Z", "event_msg", token_payload(180, 60, 50, 20))
            # Counter decrease means reset; current totals become next delta.
            write_record(handle, "1970-01-01T00:02:50Z", "turn_context", {"cwd": str(repo), "model": "gpt-4.1"})
            write_record(handle, "1970-01-01T00:02:50Z", "event_msg", token_payload(20, 5, 10, 3))
            # Update cumulative state outside repo, but do not yield event.
            write_record(handle, "1970-01-01T00:02:55Z", "turn_context", {"cwd": str(repo.parent / "elsewhere"), "model": "gpt-4.1"})
            write_record(handle, "1970-01-01T00:02:55Z", "event_msg", token_payload(30, 5, 12, 3))
        return path

    def test_repo_filter_cumulative_delta_reset_and_models(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            repo.mkdir()
            codex_home = root / "codex"
            self.make_log(codex_home, repo)
            events = list(MODULE.iter_usage_events(codex_home, repo.resolve()))

        self.assertEqual(len(events), 3)
        self.assertEqual(events[0]["input_tokens"], 100)
        self.assertEqual(events[1]["input_tokens"], 80)
        self.assertEqual(events[1]["cached_input_tokens"], 20)
        self.assertEqual(events[2]["input_tokens"], 20)
        self.assertEqual(events[2]["model"], "gpt-4.1")
        self.assertTrue(events[2]["counter_reset"])

    def test_commit_boundaries_are_parent_exclusive_commit_inclusive(self):
        commits = [
            {"hash": "one", "parent_timestamp": 100, "timestamp": 160},
            {"hash": "two", "parent_timestamp": 160, "timestamp": 180},
        ]
        events = [
            {"timestamp": 100},
            {"timestamp": 150},
            {"timestamp": 160},
            {"timestamp": 170},
            {"timestamp": 181},
        ]
        buckets = MODULE.attribute_events(commits, events)
        self.assertEqual([row["timestamp"] for row in buckets["one"]], [150, 160])
        self.assertEqual([row["timestamp"] for row in buckets["two"]], [170])

    def test_cached_cost_and_reasoning_not_double_counted(self):
        prices = {
            "unit_tokens": 100,
            "long_context_threshold_input_tokens": 272000,
            "rates": {"gpt-5": {"input": "2", "cached_input": "0.5", "output": "10"}},
        }
        event = {
            "model": "gpt-5",
            "input_tokens": 100,
            "cached_input_tokens": 40,
            "output_tokens": 20,
            "reasoning_output_tokens": 10,
            "counter_reset": False,
        }
        result = MODULE.summarize_events([event], prices)
        self.assertEqual(result["uncached_input_tokens"], 60)
        self.assertEqual(result["api_equivalent_cost_usd"], "3.40")
        self.assertEqual(result["models"][0]["output_cost_usd"], "2.00")

    def test_multiple_models_aggregate(self):
        prices = {
            "unit_tokens": 100,
            "long_context_threshold_input_tokens": 272000,
            "rates": {
                "gpt-5": {"input": "1", "cached_input": "0.1", "output": "2"},
                "gpt-4.1": {"input": "2", "cached_input": "0.2", "output": "4"},
            },
        }
        base = {
            "input_tokens": 10,
            "cached_input_tokens": 0,
            "output_tokens": 10,
            "reasoning_output_tokens": 0,
            "counter_reset": False,
        }
        result = MODULE.summarize_events(
            [{**base, "model": "gpt-5"}, {**base, "model": "gpt-4.1"}], prices
        )
        self.assertEqual(len(result["models"]), 2)
        self.assertEqual(result["api_equivalent_cost_usd"], "0.90")

    def test_unknown_model_fails(self):
        event = {
            "model": "unpriced-model",
            "input_tokens": 1,
            "cached_input_tokens": 0,
            "output_tokens": 1,
            "reasoning_output_tokens": 0,
            "counter_reset": False,
        }
        with self.assertRaisesRegex(MODULE.ReportError, "unknown model pricing: unpriced-model"):
            MODULE.summarize_events([event], {"unit_tokens": 1000000, "rates": {}})

    def test_long_context_rate_is_selected_per_call(self):
        prices = {
            "unit_tokens": 100,
            "long_context_threshold_input_tokens": 20,
            "rates": {
                "gpt-5": {
                    "input": "1",
                    "cached_input": "0.1",
                    "output": "2",
                    "long_input": "2",
                    "long_cached_input": "0.2",
                    "long_output": "3",
                }
            },
        }
        event = {
            "model": "gpt-5",
            "input_tokens": 30,
            "cached_input_tokens": 10,
            "output_tokens": 10,
            "reasoning_output_tokens": 4,
            "counter_reset": False,
        }
        result = MODULE.summarize_events([event], prices)
        self.assertEqual(result["models"][0]["context"], "long")
        self.assertEqual(result["api_equivalent_cost_usd"], "0.72")

    def test_usd_costs_round_up_to_two_decimal_places(self):
        self.assertEqual(MODULE.format_usd("0"), "0.00")
        self.assertEqual(MODULE.format_usd("0.000001"), "0.01")
        self.assertEqual(MODULE.format_usd("1.230000"), "1.23")
        self.assertEqual(MODULE.format_usd("1.230001"), "1.24")

    def test_reported_total_sums_ceiling_rounded_components(self):
        prices = {
            "unit_tokens": 1000,
            "long_context_threshold_input_tokens": 272000,
            "rates": {"gpt-5": {"input": "1", "cached_input": "1", "output": "1"}},
        }
        event = {
            "model": "gpt-5",
            "input_tokens": 2,
            "cached_input_tokens": 1,
            "output_tokens": 1,
            "reasoning_output_tokens": 0,
            "counter_reset": False,
        }
        result = MODULE.summarize_events([event], prices)
        model = result["models"][0]
        self.assertEqual(model["uncached_input_cost_usd"], "0.01")
        self.assertEqual(model["cached_input_cost_usd"], "0.01")
        self.assertEqual(model["output_cost_usd"], "0.01")
        self.assertEqual(model["api_equivalent_cost_usd"], "0.03")
        self.assertEqual(result["api_equivalent_cost_usd"], "0.03")

    def test_inside_repo_rejects_sibling_prefix(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            repo.mkdir()
            sibling = root / "repo-other"
            sibling.mkdir()
            self.assertTrue(MODULE.inside_repo(repo / "nested", repo.resolve()))
            self.assertFalse(MODULE.inside_repo(sibling, repo.resolve()))

    def test_bitcoin_quote_reads_coinbase_spot_response(self):
        def runner(command, **options):
            self.assertEqual(command[0], "curl")
            self.assertIn(MODULE.BTC_SPOT_URL, command)
            self.assertEqual(options["text"], True)
            return CompletedProcess(
                command,
                0,
                stdout='{"data":{"amount":"50000.00","currency":"USD"}}',
                stderr="",
            )

        now = datetime(2026, 9, 6, tzinfo=timezone.utc)
        quote = MODULE.bitcoin_quote(runner=runner, now=now)
        self.assertEqual(quote["btc_usd"], "50000.00")
        self.assertEqual(quote["source_url"], MODULE.BTC_SPOT_URL)
        self.assertEqual(quote["source_documentation_url"], MODULE.BTC_SPOT_DOCS_URL)
        self.assertEqual(quote["retrieved_at"], "2026-09-06T00:00:00+00:00")

    def test_bitcoin_override_and_sats_conversion(self):
        quote = MODULE.bitcoin_quote(
            "50000", now=datetime(2026, 9, 6, tzinfo=timezone.utc)
        )
        report = {
            "commits": [
                {"usage": {"api_equivalent_cost_usd": "1.25"}},
                {"usage": {"api_equivalent_cost_usd": "0.00025"}},
            ]
        }
        result = MODULE.add_bitcoin_estimates(report, quote)
        self.assertEqual(result["commits"][0]["usage"]["api_equivalent_cost_sats"], 2500)
        self.assertEqual(result["commits"][1]["usage"]["api_equivalent_cost_sats"], 1)
        self.assertEqual(result["bitcoin_quote"]["source_url"], None)

    def test_bitcoin_rate_rejects_non_positive_or_non_finite_values(self):
        for value in ("0", "-1", "NaN", "Infinity", "nope"):
            with self.subTest(value=value):
                with self.assertRaises(MODULE.ReportError):
                    MODULE.bitcoin_quote(value)

    def test_bitcoin_quote_reports_curl_failure(self):
        def runner(command, **options):
            return CompletedProcess(command, 60, stdout="", stderr="curl: operation timed out\n")

        with self.assertRaisesRegex(MODULE.ReportError, "operation timed out"):
            MODULE.bitcoin_quote(runner=runner)

    def test_codex_non_openai_provider_is_not_dropped_and_copies_deduplicate(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            repo.mkdir()
            codex_home = root / "codex"
            folder = codex_home / "sessions" / "2026" / "01" / "01"
            folder.mkdir(parents=True)
            for suffix in ("11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"):
                path = folder / f"rollout-2026-01-01T00-00-00-{suffix}.jsonl"
                with path.open("w", encoding="utf-8") as handle:
                    write_record(
                        handle,
                        "1970-01-01T00:02:00Z",
                        "session_meta",
                        {"cwd": str(repo), "model_provider": "unsloth_api"},
                    )
                    write_record(
                        handle,
                        "1970-01-01T00:02:01Z",
                        "turn_context",
                        {"cwd": str(repo), "model": "gpt-5"},
                    )
                    write_record(
                        handle,
                        "1970-01-01T00:02:30Z",
                        "event_msg",
                        token_payload(100, 40, 20, 10),
                    )
            stats = {}
            events = list(MODULE.iter_usage_events(codex_home, repo.resolve(), stats))
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["model"], "gpt-5")
        self.assertEqual(events[0]["source"], "codex")
        self.assertEqual(stats["logs_found"], 2)
        self.assertEqual(stats["duplicates"], 1)

    def test_minimax_ledger_normalizes_usage_deduplicates_and_filters_workspace(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            repo.mkdir()
            elsewhere = root / "elsewhere"
            elsewhere.mkdir()
            minimax_home = root / "minimax"
            base_ts = 1700000000000
            rows = [
                ("s-repo", "t1", "minimax/DeepSeek-Flash", base_ts, 100, 20, 10, 40, 0),
                # Copied ledger row with a different id must not double-count.
                ("s-repo", "t1", "minimax/DeepSeek-Flash", base_ts, 100, 20, 10, 40, 0),
                ("s-repo", "t2", "minimax/MiniMax-M4", base_ts + 1000, 50, 5, 0, 200, 7),
                ("s-out", "t3", "minimax/DeepSeek-Flash", base_ts + 2000, 9, 9, 0, 0, 0),
                ("s-nocwd", "t4", "minimax/DeepSeek-Flash", base_ts + 3000, 9, 9, 0, 0, 0),
                ("s-repo", "t5", "minimax/DeepSeek-Flash", base_ts + 4000, 0, 0, 0, 0, 0),
                ("s-repo", "t6", "minimax/DeepSeek-Flash", 0, 9, 9, 0, 0, 0),
                ("missing-session", "t7", "minimax/DeepSeek-Flash", base_ts + 5000, 9, 9, 0, 0, 0),
            ]
            write_minimax_ledger(
                minimax_home,
                [
                    ("s-repo", str(repo), str(repo)),
                    ("s-out", str(elsewhere), str(elsewhere)),
                    ("s-nocwd", None, None),
                ],
                rows,
            )
            stats = {}
            events = list(MODULE.iter_minimax_usage(minimax_home, repo.resolve(), stats))

        self.assertEqual(len(events), 2)
        first = events[0]
        self.assertEqual(first["model"], "DeepSeek-Flash")
        self.assertEqual(first["input_tokens"], 140)
        self.assertEqual(first["cached_input_tokens"], 40)
        self.assertEqual(first["output_tokens"], 20)
        self.assertEqual(first["reasoning_output_tokens"], 10)
        self.assertEqual(first["total_tokens"], 160)
        self.assertEqual(first["timestamp"], 1700000000.0)
        self.assertFalse(first["counter_reset"])
        self.assertEqual(first["source"], "minimax")
        second = events[1]
        self.assertEqual(second["model"], "MiniMax-M4")
        # MiniMax reports uncached input separately; cache reads and cache writes
        # are normalized into the total/cached input representation.
        self.assertEqual(second["input_tokens"], 50 + 7 + 200)
        self.assertEqual(second["cached_input_tokens"], 200)
        self.assertEqual(second["total_tokens"], 257 + 5)
        self.assertEqual(stats["rows"], 8)
        self.assertEqual(stats["events_in_repo"], 2)
        self.assertEqual(stats["duplicates"], 1)
        self.assertEqual(stats["dropped_outside_repo"], 1)
        self.assertEqual(stats["dropped_missing_workspace"], 2)
        self.assertEqual(stats["dropped_missing_timestamp"], 1)
        self.assertEqual(stats["dropped_empty"], 1)

    def test_minimax_negative_counter_fails_clearly(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            repo.mkdir()
            minimax_home = root / "minimax"
            write_minimax_ledger(
                minimax_home,
                [("s-repo", str(repo), str(repo))],
                [("s-repo", "t1", "minimax/DeepSeek-Flash", 1700000000000, -1, 1, 0, 0, 0)],
            )
            with self.assertRaisesRegex(MODULE.ReportError, "negative MiniMax token counter"):
                list(MODULE.iter_minimax_usage(minimax_home, repo.resolve()))

    def test_pricing_snapshot_pins_minimax_rates(self):
        prices = MODULE.load_prices(PRICES)
        self.assertEqual(prices["rates"]["MiniMax-M4"]["input"], "0.80")
        self.assertEqual(prices["rates"]["MiniMax-M4"]["cached_input"], "0.05")
        self.assertEqual(prices["rates"]["MiniMax-M4"]["output"], "3.10")
        self.assertEqual(prices["rates"]["DeepSeek-Flash"]["input"], "0.30")
        self.assertEqual(prices["rates"]["DeepSeek-Flash"]["off_peak"]["input"], "0.15")
        self.assertIn(
            "https://platform.minimax.io/docs/pricing/overview",
            [source["url"] for source in prices["sources"]],
        )

    def test_minimax_provider_prefix_and_official_rates(self):
        prices = MODULE.load_prices(PRICES)
        event = {
            "model": "minimax/MiniMax-M4",
            "input_tokens": 1000000,
            "cached_input_tokens": 0,
            "output_tokens": 1000000,
            "reasoning_output_tokens": 0,
            "counter_reset": False,
        }
        result = MODULE.summarize_events([event], prices)
        self.assertEqual(result["api_equivalent_cost_usd"], "3.90")
        self.assertEqual(result["models"][0]["period"], "standard")

    def test_deepseek_flash_peak_and_off_peak_pricing(self):
        prices = MODULE.load_prices(PRICES)

        def event(timestamp, input_tokens=1000000, cached=0, output=1000000):
            return {
                "model": "DeepSeek-Flash",
                "timestamp": timestamp,
                "input_tokens": input_tokens,
                "cached_input_tokens": cached,
                "output_tokens": output,
                "reasoning_output_tokens": 0,
                "counter_reset": False,
            }

        peak_start = datetime(2026, 12, 21, 1, 0, tzinfo=timezone.utc).timestamp()
        peak_end = datetime(2026, 12, 21, 4, 0, tzinfo=timezone.utc).timestamp()
        weekday_off_peak = datetime(2026, 12, 21, 12, 0, tzinfo=timezone.utc).timestamp()
        weekend_peak_hours = datetime(2026, 12, 20, 2, 0, tzinfo=timezone.utc).timestamp()
        second_peak_window = datetime(2026, 12, 21, 6, 0, tzinfo=timezone.utc).timestamp()

        peak = MODULE.summarize_events([event(peak_start)], prices)
        self.assertEqual(peak["api_equivalent_cost_usd"], "1.50")
        self.assertEqual(peak["models"][0]["period"], "peak")
        self.assertEqual(peak["models"][0]["rates_usd_per_million"]["input"], "0.30")

        for timestamp in (peak_end, weekday_off_peak, weekend_peak_hours):
            with self.subTest(timestamp=timestamp):
                off_peak = MODULE.summarize_events([event(timestamp)], prices)
                self.assertEqual(off_peak["api_equivalent_cost_usd"], "0.75")
                self.assertEqual(off_peak["models"][0]["period"], "off_peak")
                self.assertEqual(
                    off_peak["models"][0]["rates_usd_per_million"]["input"], "0.15"
                )

        second = MODULE.summarize_events([event(second_peak_window)], prices)
        self.assertEqual(second["models"][0]["period"], "peak")

        peak_cached = MODULE.summarize_events(
            [event(peak_start, input_tokens=10000000, cached=10000000, output=0)], prices
        )
        off_peak_cached = MODULE.summarize_events(
            [event(peak_end, input_tokens=10000000, cached=10000000, output=0)], prices
        )
        self.assertEqual(peak_cached["api_equivalent_cost_usd"], "0.06")
        self.assertEqual(off_peak_cached["api_equivalent_cost_usd"], "0.03")

        mixed = MODULE.summarize_events(
            [event(peak_start), event(peak_end)], prices
        )
        self.assertEqual(len(mixed["models"]), 2)
        self.assertEqual(mixed["api_equivalent_cost_usd"], "2.25")

    def test_main_fails_clearly_when_no_runtime_usage_is_attributable(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            git_commit(repo, "2026-12-21T12:00:00Z")
            stdout = io.StringIO()
            stderr = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = MODULE.main(
                    [
                        "--repo",
                        str(repo),
                        "--commit",
                        "HEAD",
                        "--codex-home",
                        str(root / "missing-codex"),
                        "--minimax-home",
                        str(root / "missing-minimax"),
                        "--btc-usd",
                        "50000",
                        "--format",
                        "json",
                    ]
                )
        self.assertEqual(code, 2)
        self.assertEqual(stdout.getvalue(), "")
        self.assertIn("no attributable token usage", stderr.getvalue())
        self.assertIn("MiniMax ledger found=False", stderr.getvalue())
        self.assertIn("Codex logs scanned=0", stderr.getvalue())

    def test_main_reports_minimax_commit_usage_end_to_end(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            repo = root / "repo"
            git_commit(repo, "2026-12-21T12:00:00Z")
            minimax_home = root / "minimax"
            event_ms = int(
                datetime(2026, 12, 21, 11, 59, tzinfo=timezone.utc).timestamp() * 1000
            )
            write_minimax_ledger(
                minimax_home,
                [("s-repo", str(repo), str(repo))],
                [
                    (
                        "s-repo",
                        "t1",
                        "minimax/DeepSeek-Flash",
                        event_ms,
                        1000000,
                        1000000,
                        0,
                        0,
                        0,
                    )
                ],
            )
            stdout = io.StringIO()
            stderr = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = MODULE.main(
                    [
                        "--repo",
                        str(repo),
                        "--commit",
                        "HEAD",
                        "--codex-home",
                        str(root / "missing-codex"),
                        "--minimax-home",
                        str(minimax_home),
                        "--btc-usd",
                        "50000",
                        "--format",
                        "json",
                    ]
                )
        self.assertEqual(code, 0, stderr.getvalue())
        report = json.loads(stdout.getvalue())
        usage = report["commits"][0]["usage"]
        self.assertEqual(usage["input_tokens"], 1000000)
        self.assertEqual(usage["output_tokens"], 1000000)
        self.assertEqual(usage["api_equivalent_cost_usd"], "0.75")
        self.assertEqual(usage["api_equivalent_cost_sats"], 1500)
        self.assertEqual(report["diagnostics"]["usage_events_attributed"], 1)
        self.assertEqual(report["bitcoin_quote"]["btc_usd"], "50000")


if __name__ == "__main__":
    unittest.main()
