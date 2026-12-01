"""Independent scalar-only SwanLab uploader for completed ten-game policy batches.

Reads no model arrays or source files. Credentials are read only from the explicit
CLI file, never persisted in this uploader's config, metrics, state or output.
Training does not import or wait for this process. SQLite is a durable local outbox.
"""
import argparse
import contextlib
import fcntl
import json
import math
import os
import pathlib
import signal
import sqlite3
import sys
import threading
import time
import uuid

LABELS = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"]
METRICS = ["loss", "policyLoss", "postLoss", "entropy", "postEntropy", "normalizedEntropy", "postNormalizedEntropy",
           "rootEntropy", "postRootEntropy", "rootNormalizedEntropy", "postRootNormalizedEntropy",
           "klCurrentToUniform", "postKLCurrentToUniform", "rootKLCurrentToUniform", "postRootKLCurrentToUniform",
           "weightedKLOldToNew", "weightedRootKLOldToNew", "weightedProbabilityTotalVariation", "weightedRootProbabilityTotalVariation",
           "gradientNorm", "clippedGradientNorm", "totalParameterDeltaL2", "rewardMean", "rewardStd", "updateAccepted",
           "rejectedUpdate", "trainingDecisions", "trainingMacros", "optimizerStep", "optimizerRestored"]
TERMINAL = {"complete", "stopped", "failed"}
PRIOR_RUN_URL = "https://swanlab.cn/@franzyu/white-castle-rl/runs/7l3r2dq9"


def read(path):
    return json.loads(path.read_text())


def atomic(path, value):
    value = {**value, "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    temporary.replace(path)


def scalar(value):
    return isinstance(value, (int, float)) and math.isfinite(value)


def batch_events(entry, metrics, source_metadata=None):
    """Only whitelist numeric data; neither arbitrary config nor paths go online."""
    generation = entry["generation"]
    assert isinstance(generation, int) and generation > 0
    assert entry["games"] == 10 and len(entry["scores"]) == 10
    values = {"batch/generation": generation, "batch/completedGames": generation * 10}
    for name in METRICS:
        if scalar(metrics.get(name)):
            values["batch/" + name] = metrics[name]
    for name in ["durationMs", "artifactBytes", "artifactFiles"]:
        if scalar(entry.get(name)):
            values["batch/" + name] = entry[name]
    selected = metrics.get("stepCalibration", {}).get("selectedStepMultiplier")
    if scalar(selected):
        values["batch/selectedStepMultiplier"] = selected
    result = [(f"batch:{generation}", values)]
    source_metadata = source_metadata or {}
    seen = set()
    for game in entry["scores"]:
        seed = game["seed"]
        assert isinstance(seed, int) and seed not in seen
        seen.add(seed)
        totals = game["scores"]
        assert len(totals) == 2 and all(scalar(value) for value in totals)
        game_values = {"game/generation": generation, "game/seed": seed,
                       "game/seat0_total": totals[0], "game/seat1_total": totals[1],
                       "game/seat0_margin": totals[0] - totals[1]}
        for seat in [0, 1]:
            components = game.get("componentScores", [])[seat] if game.get("componentScores") else [game["breakdown"][seat][name] for name in LABELS]
            assert len(components) == 7 and all(scalar(value) for value in components)
            assert sum(components) == totals[seat]
            for name, value in zip(LABELS, components):
                game_values[f"game/seat{seat}_{name}"] = value
        current_seat = source_metadata.get(seed, {}).get("currentSeat")
        game_values["game/currentSeatAvailable"] = int(current_seat in [0, 1])
        if current_seat in [0, 1]:
            # Reuse only the old score metric names. Loss/RMSE definitions from
            # the previous value experiment are deliberately not aliased.
            game_values.update({"game/currentSeat": current_seat,
                "自我对弈/己方总分": totals[current_seat], "自我对弈/对手总分": totals[1 - current_seat],
                "自我对弈/分差": totals[current_seat] - totals[1 - current_seat], "自我对弈/种子": seed})
            for name in LABELS:
                game_values[f"自我对弈七项得分/己方_{name}"] = game_values[f"game/seat{current_seat}_{name}"]
                game_values[f"自我对弈七项得分/对手_{name}"] = game_values[f"game/seat{1 - current_seat}_{name}"]
        result.append((f"game:{generation}:{seed}", game_values))
    return result


def open_queue(root):
    connection = sqlite3.connect(root / "swanlab-queue.sqlite3")
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("CREATE TABLE IF NOT EXISTS events(step INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,payload TEXT NOT NULL,submitted INTEGER NOT NULL DEFAULT 0)")
    connection.execute("CREATE TABLE IF NOT EXISTS metadata(name TEXT PRIMARY KEY,value TEXT NOT NULL)")
    connection.commit()
    return connection


def ingest(root, connection):
    journal = root / "overnight-batches.jsonl"
    if not journal.exists():
        return 0
    row = connection.execute("SELECT value FROM metadata WHERE name='offset'").fetchone()
    offset = int(row[0]) if row else 0
    if offset > journal.stat().st_size:
        offset = 0  # Re-read is safe: stable event IDs are unique in SQLite.
    added = 0
    with journal.open("rb") as stream:
        stream.seek(offset)
        while True:
            start = stream.tell()
            line = stream.readline()
            if not line or not line.endswith(b"\n"):
                break  # A partially appended record does not advance the cursor.
            entry = json.loads(line)
            metrics_path = pathlib.Path(entry["metricsPath"])
            if not metrics_path.is_absolute():
                metrics_path = root / metrics_path
            metrics = read(metrics_path)
            summary_path = pathlib.Path(entry.get("summaryPath", root / "selfplay" / f"generation-{entry['generation']:04d}" / "summary.json"))
            if not summary_path.is_absolute():
                summary_path = root / summary_path
            metadata = {}
            for game in entry["scores"]:
                game_path = summary_path.parent / "games" / f"game-{game['seed']}.json"
                if game_path.exists():
                    source = read(game_path)
                    assert source["seed"] == game["seed"]
                    assert source.get("scoreTotals", source.get("scores")) == game["scores"]
                    metadata[game["seed"]] = {"currentSeat": source.get("currentSeat")}
            events = batch_events(entry, metrics, metadata)
            with connection:
                for identity, payload in events:
                    before = connection.total_changes
                    connection.execute("INSERT OR IGNORE INTO events(id,payload) VALUES(?,?)", (identity, json.dumps(payload, ensure_ascii=False, allow_nan=False)))
                    added += connection.total_changes - before
                offset = stream.tell()
                connection.execute("INSERT OR REPLACE INTO metadata(name,value) VALUES('offset',?)", (str(offset),))
            assert offset > start
    return added


def statistics(connection):
    total, submitted = connection.execute("SELECT COUNT(*),COALESCE(SUM(submitted),0) FROM events").fetchone()
    return {"queuedEvents": total, "submittedEvents": submitted, "pendingEvents": total - submitted,
            "completedBatchesInQueue": connection.execute("SELECT COUNT(*) FROM events WHERE id LIKE 'batch:%'").fetchone()[0],
            "completedGamesInQueue": connection.execute("SELECT COUNT(*) FROM events WHERE id LIKE 'game:%'").fetchone()[0]}


class QuietStream:
    # SDK terminal capture is disabled too. Never echo SDK exceptions/requests.
    encoding = "utf-8"

    def write(self, _value):
        return 0

    def flush(self):
        pass

    def isatty(self):
        return False


def safe_config(root):
    path = root / "overnight-config.json"
    config = read(path) if path.exists() else {}
    options = config.get("runnerOptions", {})
    return {"training_hours": config.get("hours", 20), "batch_games": 10,
            "complete_action_budget_ms": 2000, "head": options.get("head", "bilinear-tanh"),
            "candidatePolicy": options.get("candidatePolicy", "prefix-v1"),
            "probabilityPolicy": options.get("probabilityPolicy", "flat-v1"),
            "calibrate": options.get("calibrate", True), "architecture": [4096, 512, 16, 1],
            "prior_run_url": PRIOR_RUN_URL,
            "opponentPolicy": "selfplay-only", "telemetry": "Scalar batch and every game's two-seat seven-component scores; no strength claim"}


def connect(root, vendor, credential_file, state):
    # The only credential read in this program. Never include it in error text.
    secret = credential_file.read_text().strip()
    if not secret:
        raise ValueError("Empty explicit credential")
    sys.path.insert(0, str(vendor))
    private = root / "telemetry" / "settings"
    private.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.environ["SWANLAB_ROOT"] = str(private)
    for name in ["OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"]:
        os.environ[name] = "1"
    # Suppress all SDK console output, including exception bodies that could
    # contain request data. Our status files report exception class only.
    with contextlib.redirect_stdout(QuietStream()), contextlib.redirect_stderr(QuietStream()):
        import swanlab
        swanlab.login(api_key=secret, save=False, relogin=True, timeout=20)
        settings = swanlab.Settings(interactive=False,
            terminal=swanlab.Settings.Terminal(proxy_type="none"),
            probe=swanlab.Settings.Probe(monitor=False, hardware=False, runtime=False,
                requirements=False, conda=False, git=False, swanlab=False))
        run = swanlab.init(project="white-castle-rl", name="policy-overnight-20261105", public=False,
            id=state["runId"], resume="allow", log_dir=str(root / "telemetry" / "swanlog"),
            mode="online", on_online_error="raise", settings=settings, config=safe_config(root))
    del secret
    return swanlab, run


def finish_bounded(run, timeout):
    # SDK finish restores Python signal handlers; call it on the main thread.
    # A POSIX alarm bounds its network flush without moving SDK teardown threads.
    def expired(_signal, _frame):
        raise TimeoutError("Telemetry flush deadline")
    previous = signal.getsignal(signal.SIGALRM)
    signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, timeout)
    try:
        with contextlib.redirect_stdout(QuietStream()), contextlib.redirect_stderr(QuietStream()):
            run.finish(async_log_timeout=max(1, int(timeout)))
        return {"finished": True, "finishTimedOut": False}
    except TimeoutError:
        return {"finished": False, "finishTimedOut": True}
    except BaseException as exc:
        return {"finished": False, "finishTimedOut": False, "errorType": type(exc).__name__}
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=pathlib.Path)
    parser.add_argument("--vendor", type=pathlib.Path, required=True)
    parser.add_argument("--credential-file", type=pathlib.Path)
    parser.add_argument("--poll-seconds", type=float, default=10)
    parser.add_argument("--finish-timeout", type=float, default=45)
    parser.add_argument("--dry-run", action="store_true", help="Ingest local events once; never imports SDK or reads credentials")
    args = parser.parse_args()
    assert args.poll_seconds > 0 and args.finish_timeout > 0
    root = args.root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    lock = (root / "swanlab-logger.lock").open("a+")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("SwanLab logger already active", flush=True)
        return 1
    lock.seek(0); lock.truncate(); lock.write(str(os.getpid()) + "\n"); lock.flush()
    queue = open_queue(root)
    if args.dry_run:
        added = ingest(root, queue)
        print(json.dumps({"dryRun": True, "addedEvents": added, **statistics(queue)}), flush=True)
        queue.close()
        return 0
    assert args.credential_file, "--credential-file is required for online mode"
    state_file = root / "swanlab.json"
    state = read(state_file) if state_file.exists() else {}
    state.update({"schemaVersion": 1, "runId": state.get("runId") or uuid.uuid4().hex[:8],
                  "project": "white-castle-rl", "name": "policy-overnight-20261105", "private": True,
                  "previousUrl": PRIOR_RUN_URL,
                  "status": "starting", "pid": os.getpid(), "scalarOnly": True,
                  "submissionSemantics": "SDK accepted events with stable IDs/steps; SQLite and SDK local logs retained. Not per-event server acknowledgements."})
    atomic(state_file, state)
    stopping = threading.Event()
    handler = lambda _signal, _frame: stopping.set()
    signal.signal(signal.SIGTERM, handler); signal.signal(signal.SIGINT, handler)
    sdk = run = None
    failures = 0
    try:
        while True:
            try:
                ingest(root, queue)
                state.update(statistics(queue))
                if run is None and not stopping.is_set():
                    sdk, run = connect(root, args.vendor.resolve(), args.credential_file.resolve(), state)
                    signal.signal(signal.SIGTERM, handler); signal.signal(signal.SIGINT, handler)
                    state.update({"status": "online", "runId": run.id, "url": run.url, "lastErrorType": None})
                    failures = 0
                    atomic(state_file, state)
                    print(json.dumps({"swanlab": "online", "runId": run.id, "url": run.url}), flush=True)
                if run is not None:
                    # Small bounded chunks keep signal/status handling responsive.
                    for step, _identity, payload in queue.execute("SELECT step,id,payload FROM events WHERE submitted=0 ORDER BY step LIMIT 128").fetchall():
                        with contextlib.redirect_stdout(QuietStream()), contextlib.redirect_stderr(QuietStream()):
                            sdk.log(json.loads(payload), step=step)
                        with queue:
                            queue.execute("UPDATE events SET submitted=1 WHERE step=?", (step,))
                        state["lastSubmittedStep"] = step
                    state.update(statistics(queue))
                supervisor_path = root / "overnight-status.json"
                supervisor = read(supervisor_path) if supervisor_path.exists() else {}
                terminal = supervisor.get("status") in TERMINAL
                # Never finish because the per-batch runner says 'complete'.
                if (terminal or stopping.is_set()) and state.get("pendingEvents", 0) == 0:
                    state["status"] = "finishing"
                    atomic(state_file, state)
                    result = finish_bounded(run, args.finish_timeout) if run else {"finished": False}
                    state.update(result)
                    state["status"] = "finished" if result.get("finished") else "stopped-with-local-cache"
                    state["supervisorStatus"] = supervisor.get("status")
                    atomic(state_file, state)
                    if result.get("finishTimedOut"):
                        queue.close(); os._exit(0)  # SDK shutdown cannot hold training supervision open.
                    return 0
                if stopping.is_set() and run is None:
                    state.update({"status": "stopped-with-local-cache", **statistics(queue)})
                    atomic(state_file, state)
                    return 0
                atomic(state_file, state)
                stopping.wait(args.poll_seconds if state.get("pendingEvents", 0) == 0 else .1)
            except Exception as exc:
                # No exception body, argument, request, credential path or secret
                # is printed/persisted. All original event data remains on disk.
                failures += 1
                state.update({"status": "retrying", "lastErrorType": type(exc).__name__, "consecutiveFailures": failures,
                              "retryAfterSeconds": min(60, 5 * 2 ** min(failures - 1, 4)), **statistics(queue)})
                atomic(state_file, state)
                print(json.dumps({"swanlab": "retrying", "errorType": type(exc).__name__}), flush=True)
                if stopping.is_set():
                    if run:
                        state.update(finish_bounded(run, args.finish_timeout))
                    state["status"] = "stopped-with-local-cache"
                    atomic(state_file, state)
                    return 0
                # The process is independent of the trainer. Backoff is bounded;
                # online initialization can be retried while local batches persist.
                stopping.wait(state["retryAfterSeconds"])
    finally:
        queue.close()
        fcntl.flock(lock, fcntl.LOCK_UN)
        lock.close()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"swanlab": "startup-error", "errorType": type(exc).__name__}), flush=True)
        sys.exit(1)
