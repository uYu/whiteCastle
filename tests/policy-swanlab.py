"""Offline durability/privacy checks; never reads a real credential or imports SDK."""
import contextlib
import importlib.util
import io
import json
import pathlib
import subprocess
import sys
import tempfile
import threading
import time
import unittest

spec = importlib.util.spec_from_file_location("policy_swanlab", pathlib.Path(__file__).resolve().parents[1] / "scripts/policy-swanlab.py")
logger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(logger)


def entry(root, generation):
    metrics = root / f"metrics-{generation}.json"
    metrics.write_text(json.dumps({"weightedKLOldToNew": .001, "rootEntropy": 2.4,
        "entropy": 4.2, "gradientNorm": .02, "rewardMean": .05, "updateAccepted": True,
        "credentialFile": "NEVER_UPLOAD", "ws": ["NEVER_UPLOAD"], "stepCalibration": {"selectedStepMultiplier": 3}}))
    games = []
    for index in range(10):
        components = [[index % 3, 1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6, index % 3]]
        games.append({"seed": generation * 100 + index, "scores": list(map(sum, components)),
            "breakdown": [dict(zip(logger.LABELS, row)) for row in components]})
    return {"generation": generation, "games": 10, "scores": games, "metricsPath": str(metrics)}


class UploaderTests(unittest.TestCase):
    def test_old_score_alias_uses_explicit_source_seat_and_has_no_guessed_fallback(self):
        with tempfile.TemporaryDirectory() as directory:
            source = entry(pathlib.Path(directory), 1)
            metrics = logger.read(pathlib.Path(source["metricsPath"]))
            values = logger.batch_events(source, metrics, {100: {"currentSeat": 1}})
            first = values[1][1]
            self.assertEqual(first["自我对弈/己方总分"], source["scores"][0]["scores"][1])
            self.assertEqual(first["自我对弈七项得分/己方_家臣"], first["game/seat1_家臣"])
            self.assertEqual(first["自我对弈七项得分/对手_园丁"], first["game/seat0_园丁"])
            self.assertEqual(values[2][1]["game/currentSeatAvailable"], 0)
            self.assertNotIn("自我对弈/己方总分", values[2][1])

    def test_complete_batches_all_games_and_resume_do_not_duplicate(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            journal = root / "overnight-batches.jsonl"
            journal.write_text(json.dumps(entry(root, 1), ensure_ascii=False) + "\n")
            queue = logger.open_queue(root)
            self.assertEqual(logger.ingest(root, queue), 11)
            self.assertEqual(logger.ingest(root, queue), 0)
            payloads = [json.loads(row[0]) for row in queue.execute("SELECT payload FROM events ORDER BY step")]
            self.assertEqual(len(payloads), 11)
            for payload in payloads[1:]:
                for seat in [0, 1]:
                    for label in logger.LABELS:
                        self.assertIn(f"game/seat{seat}_{label}", payload)
            self.assertNotIn("NEVER_UPLOAD", json.dumps(payloads))
            queue.execute("UPDATE events SET submitted=1 WHERE step<=5"); queue.commit(); queue.close()
            queue = logger.open_queue(root)
            self.assertEqual(logger.ingest(root, queue), 0)
            self.assertEqual(logger.statistics(queue)["pendingEvents"], 6)
            serialized = json.dumps(entry(root, 2), ensure_ascii=False)
            with journal.open("a") as stream:
                stream.write(serialized[:30])
            self.assertEqual(logger.ingest(root, queue), 0)
            with journal.open("a") as stream:
                stream.write(serialized[30:] + "\n")
            self.assertEqual(logger.ingest(root, queue), 11)
            self.assertEqual(logger.statistics(queue)["completedGamesInQueue"], 20)
            queue.close()

    def test_dry_run_never_requires_vendor_or_credential_and_replays_cached_events(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "overnight-batches.jsonl").write_text(json.dumps(entry(root, 1)) + "\n")
            command = [sys.executable, str(pathlib.Path(logger.__file__)), str(root), "--vendor=/vendor-does-not-exist",
                       "--credential-file=/credential-does-not-exist", "--dry-run"]
            first = subprocess.run(command, capture_output=True, text=True, check=True)
            second = subprocess.run(command, capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(first.stdout)["addedEvents"], 11)
            self.assertEqual(json.loads(second.stdout)["addedEvents"], 0)
            self.assertFalse((root / "swanlab.json").exists())

    def test_safe_config_does_not_upload_arbitrary_runtime_config(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "overnight-config.json").write_text(json.dumps({"credentialFile": "NEVER_UPLOAD",
                "toolchain": {"path": "NEVER_UPLOAD"}, "runnerOptions": {"initialModel": "NEVER_UPLOAD", "head": "bilinear-tanh"}}))
            self.assertNotIn("NEVER_UPLOAD", json.dumps(logger.safe_config(root)))

    def test_finish_uses_main_thread_suppresses_error_bodies_and_is_bounded(self):
        class Finished:
            def finish(self, **_kwargs):
                assert threading.current_thread() is threading.main_thread()
                print("NEVER_UPLOAD")
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertTrue(logger.finish_bounded(Finished(), 1)["finished"])
        self.assertEqual(output.getvalue(), "")

        class Failed:
            def finish(self, **_kwargs):
                raise ValueError("NEVER_UPLOAD")
        result = logger.finish_bounded(Failed(), 1)
        self.assertEqual(result["errorType"], "ValueError")
        self.assertNotIn("NEVER_UPLOAD", json.dumps(result))

        class Slow:
            def finish(self, **_kwargs):
                time.sleep(.2)
        self.assertTrue(logger.finish_bounded(Slow(), .01)["finishTimedOut"])


if __name__ == "__main__":
    unittest.main()
