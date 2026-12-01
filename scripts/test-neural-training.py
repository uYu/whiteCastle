"""Focused split/phase tests. Run with the bundled Python (NumPy required)."""
import importlib.util
import pathlib
import tempfile
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location("neural_training", pathlib.Path(__file__).with_name("train-neural-value.py"))
training = importlib.util.module_from_spec(spec)
spec.loader.exec_module(training)


class SplitTests(unittest.TestCase):
    def test_cross_language_golden_seeds(self):
        expected = {0: "train", 1: "train", 2: "validation", 3: "train", 4: "validation",
                    1000000: "train", 1000001: "train", 1000002: "train", 1000003: "validation", 1000004: "train"}
        self.assertEqual({seed: training.default_split(seed) for seed in expected}, expected)

    def test_fixed_validation_list_is_complete_policy(self):
        policy = training.split_policy({"validationSeeds": [1000000]})
        self.assertEqual(training.game_split({"seed": 1000000}, policy), "validation")
        self.assertEqual(training.game_split({"seed": 2}, policy), "train")

    def test_split_conflicts_rejected(self):
        for manifest in ({"validationSeeds": [2], "trainSeeds": [2]},
                         {"validationSeeds": [2], "seedSplits": {"2": "train"}},
                         {"validationSeeds": [2], "seedSplits": {"4": "validation"}}):
            with self.assertRaises(ValueError):
                training.split_policy(manifest)
        with self.assertRaises(ValueError):
            training.game_split({"seed": 2, "dataSplit": "train"}, training.split_policy({}))

    def test_reserved_seeds_and_purpose_cannot_enter_either_group(self):
        for key in training.RESERVED_KEYS:
            for seed in (0, 2):
                with self.assertRaises(ValueError):
                    training.game_split({"seed": seed}, training.split_policy({key: [seed]}))
        for purpose in ("evaluation", "diagnostic", "confirmation"):
            with self.assertRaises(ValueError):
                training.game_split({"seed": 0, "purpose": purpose}, training.split_policy({}))


class PhaseTests(unittest.TestCase):
    def test_previous_is_eligible_and_td_starts_from_terminal_best(self):
        # Tiny arrays exercise the phase state machine without training a large
        # synthetic feature network. The real C++ feature encoder is separate.
        trainer = training.Trainer.__new__(training.Trainer)
        with tempfile.TemporaryDirectory() as directory:
            trainer.root = pathlib.Path(directory)
            trainer.params = {"w1": np.array([[0.]], dtype="f")}
            trainer.previous = "previous.json"
            trainer.previous_hash = "source-hash"
            trainer.previous_train_seeds = [0]
            trainer.previous_seen_seeds = [0]
            trainer.train = [{"seed": 0}]
            trainer.valid = [{"seed": 2}]
            trainer.data_hash = "data-hash"
            trainer.validation_hash = "valid-hash"
            trainer.x = np.zeros((0, 1), dtype="f")
            trainer.y = np.zeros((0, 7), dtype="f")
            trainer.slices = []
            trainer.metric_epoch = 0
            trainer.phase = "previous"
            trainer.history = []
            trainer.stage_best = {}
            trainer.selected = None
            trainer.options = {"terminalEpochs": 2, "tdIterations": 1, "tdEpochs": 1}
            # Previous=1, terminal epoch1=2, epoch2=3, TD=4: previous wins;
            # the TD transition still needs epoch1's frozen terminal weights.
            errors = iter([1., 2., 3., 4.])
            trainer.validation = lambda: (next(errors), {}, {})
            td_start = []

            def epoch(target, lr=.0007):
                if trainer.phase == "TD-lambda":
                    td_start.append(float(trainer.params["w1"][0, 0]))
                trainer.params["w1"] += 1
                trainer.metric_epoch += 1

            trainer.epoch = epoch
            summary = trainer.run()
            self.assertEqual(td_start, [1.])
            self.assertEqual(summary["selectedPhase"], "previous")
            self.assertFalse(summary["battleValidated"])
            self.assertEqual(set(trainer.stage_best), {"previous", "terminal-fit", "TD-lambda"})
            self.assertEqual(len(list(trainer.root.glob("*-model.json"))), 3)
            self.assertEqual(float(trainer.selected["params"]["w1"][0, 0]), 0.)


if __name__ == "__main__":
    unittest.main()
