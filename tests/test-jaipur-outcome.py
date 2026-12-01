import gzip
import json
import math
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from jaipur_q import Dataset, errors
from jaipur_q_inference import predict_candidates
from rank_jaipur_q import rank


MOVE = [[1, 0, 0, 0, 0]]
OTHER = [[1, 0, 1, 0, 0]]


class OutcomeTests(unittest.TestCase):
    def model(self, kind="white-castle-outcome-q-v2"):
        return {"kind": kind, "boardWeights": [[1.]], "bias": [0.], "head": [1.],
                "actionWeights": {}, "intercept": 0., "scale": 50}

    def test_outcome_has_its_own_units_and_ignores_auxiliary_output(self):
        model = self.model()
        value = math.tanh(math.tanh(1.))
        model["auxiliaryMarginHead"] = {"weight": [-80.], "bias": -5., "scale": 50}
        predicted = predict_candidates(model, [[0, 1]], 72, [MOVE, OTHER])
        np.testing.assert_allclose(predicted, [value, value])
        model["auxiliaryMarginHead"] = {"weight": [80.], "bias": 5., "scale": 50}
        self.assertEqual(predicted, predict_candidates(model, [[0, 1]], -99, [MOVE, OTHER]))
        legacy, = predict_candidates(self.model("white-castle-action-q-v1"), [[0, 1]], 72, [MOVE])
        self.assertAlmostEqual(legacy, 72 + 50 * math.tanh(1.))

    def test_rank_exact_tied_points_and_preserve_prediction(self):
        c = lambda path, margin, outcome: {"actions": path, "terminalMargin": margin, "terminalOutcome": outcome}
        position = {"board": [], "current": 3, "candidates": [
            c(MOVE, 0, -1), c(OTHER, None, None), c(MOVE, 0, 1), c(OTHER, 60, 1)]}
        model = self.model()
        values = rank(model, position)
        self.assertEqual([v["value"] for v in values], [1, 1, 0, -1])
        self.assertEqual([v["q"] for v in values], [0] * 4)
        self.assertEqual([v["terminalMargin"] for v in values], [0, 60, None, 0])
        legacy = rank(self.model("white-castle-action-q-v1"), position)
        self.assertEqual([v["value"] for v in legacy], [60, 3, 0, 0])
        model["auxiliaryMarginHead"] = {"weight": [1000.], "bias": 100.}
        model["head"] = [0.]
        model["actionWeights"]["type/1"] = [2.]
        # Both unsolved candidates have the same win value but different auxiliary predictions.
        position["candidates"] = [c([[8, 2, 0, 0, 0]], None, None), c(MOVE, None, None)]
        self.assertEqual([v["actions"] for v in rank(model, position)],
                         [c["actions"] for c in position["candidates"]])

    def test_match_tiebreak_label_and_brier(self):
        base = {"id": "a", "seed": 1, "split": "train", "step": 1, "actor": 0, "margin": 0,
                "current": 0, "board": [[0, 1]], "actions": MOVE, "outcome": -1}
        second = {**base, "step": 2, "actor": 1, "outcome": 1}
        valid = {**base, "id": "b", "seed": 2, "split": "validation"}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "data.gz"

            def load(records):
                with gzip.open(path, "wt") as f:
                    for record in records:
                        f.write(json.dumps(record) + "\n")
                return Dataset(path, outcome=True)

            data = load([base, second, valid])
            stats = errors(data, data.splits["train"], np.array([0., 1.]))
            self.assertEqual(stats["brier"], .125)
            self.assertEqual(stats["accuracy"], .75)
            for replacement in [{**second, "outcome": -1}, {**second, "outcome": 0},
                                {k: v for k, v in second.items() if k != "outcome"}]:
                with self.assertRaises(ValueError):
                    load([base, replacement, valid])


if __name__ == "__main__":
    unittest.main()
