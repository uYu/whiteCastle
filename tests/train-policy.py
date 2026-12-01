"""Numerical actor-gradient checks using tiny sparse mathematical fixtures."""
import importlib.util
import json
import pathlib
import tempfile
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location("policy_training", pathlib.Path(__file__).parents[1] / "scripts/train-policy.py")
training = importlib.util.module_from_spec(spec)
spec.loader.exec_module(training)


class PolicyGradientTests(unittest.TestCase):
    def setUp(self):
        # The production hidden width is 16. Sparse inputs use just a few
        # dimensions so numerical differentiation remains fast and inspectable.
        rng = np.random.default_rng(418)
        self.params = {"ws": rng.normal(0, .2, (2, 16)), "wa": rng.normal(0, .6, (3, 16)),
                       "b1": rng.normal(.1, .1, 16), "w2": rng.normal(0, .3, 16), "b2": np.array(.2)}
        self.state = training.sparse([[0, 1.], [1, .5]], 2)
        self.actions = [training.sparse([[index, 1.]], 3) for index in range(3)]

    def test_full_entropy_and_policy_gradient_matches_finite_difference(self):
        grads, _, _ = training.decision_gradient(self.params, self.state, self.actions, 0, .7, .08, .9)
        epsilon = 1e-6
        for key in self.params:
            for index in np.ndindex(self.params[key].shape):
                original = self.params[key][index]
                self.params[key][index] = original + epsilon
                _, positive, _ = training.decision_gradient(self.params, self.state, self.actions, 0, .7, .08, .9)
                self.params[key][index] = original - epsilon
                _, negative, _ = training.decision_gradient(self.params, self.state, self.actions, 0, .7, .08, .9)
                self.params[key][index] = original
                numeric = (positive["loss"] - negative["loss"]) / (2 * epsilon)
                self.assertAlmostEqual(float(grads[key][index]), numeric, places=7, msg=f"{key}{index}")

    def test_positive_advantage_increases_selected_probability(self):
        grads, before, _ = training.decision_gradient(self.params, self.state, self.actions, 0, 1., 0.)
        updated = {key: value - .01 * grads[key] for key, value in self.params.items()}
        actual = training.forward(updated, self.state, self.actions)["probabilities"][0]
        self.assertGreater(actual, before["chosenProbability"])

    def test_bilinear_parameters_with_temperature_entropy_match_finite_difference(self):
        params = training.PolicyParameters(self.params, policy_version=2, score_scale=3.7)
        epsilon = 1e-6
        for temperature, entropy_coefficient in ((.6, .08), (1.4, 0.)):
            grads, _, _ = training.decision_gradient(params, self.state, self.actions, 1, -.7,
                                                      entropy_coefficient, temperature)
            for key in params:
                for index in np.ndindex(params[key].shape):
                    original = params[key][index]
                    params[key][index] = original + epsilon
                    _, positive, _ = training.decision_gradient(params, self.state, self.actions, 1, -.7,
                                                                 entropy_coefficient, temperature)
                    params[key][index] = original - epsilon
                    _, negative, _ = training.decision_gradient(params, self.state, self.actions, 1, -.7,
                                                                 entropy_coefficient, temperature)
                    params[key][index] = original
                    numeric = (positive["loss"] - negative["loss"]) / (2 * epsilon)
                    self.assertAlmostEqual(float(grads[key][index]), numeric, places=7,
                                           msg=f"temperature={temperature}: {key}{index}")

    def test_bilinear_soft_target_gradient_matches_finite_difference(self):
        params = training.PolicyParameters(self.params, policy_version=2, score_scale=2.1)
        target = [.2, .7, .1]
        grads, _, _ = training.distribution_gradient(params, self.state, self.actions, target, .7)
        epsilon = 1e-6
        for key in params:
            for index in np.ndindex(params[key].shape):
                original = params[key][index]
                params[key][index] = original + epsilon
                _, positive, _ = training.distribution_gradient(params, self.state, self.actions, target, .7)
                params[key][index] = original - epsilon
                _, negative, _ = training.distribution_gradient(params, self.state, self.actions, target, .7)
                params[key][index] = original
                numeric = (positive["loss"] - negative["loss"]) / (2 * epsilon)
                self.assertAlmostEqual(float(grads[key][index]), numeric, places=7, msg=f"{key}{index}")

    def test_root_normalized_gradients_with_temperature_entropy_match_finite_difference(self):
        counts = np.asarray([2, 2, 1])
        epsilon = 1e-6
        for version, temperature, entropy in ((1, .7, .04), (2, 1.3, .09)):
            params = training.PolicyParameters(self.params, policy_version=version, score_scale=3.2)
            grads, _, _ = training.decision_gradient(params, self.state, self.actions, 1, -.6, entropy, temperature, counts)
            for key in params:
                for index in np.ndindex(params[key].shape):
                    original = params[key][index]
                    params[key][index] = original + epsilon
                    _, positive, _ = training.decision_gradient(params, self.state, self.actions, 1, -.6, entropy, temperature, counts)
                    params[key][index] = original - epsilon
                    _, negative, _ = training.decision_gradient(params, self.state, self.actions, 1, -.6, entropy, temperature, counts)
                    params[key][index] = original
                    numeric = (positive["loss"] - negative["loss"]) / (2 * epsilon)
                    self.assertAlmostEqual(float(grads[key][index]), numeric, places=7, msg=f"v{version}: {key}{index}")

    def test_root_normalized_soft_target_gradient_matches_finite_difference(self):
        params = training.PolicyParameters(self.params, policy_version=2, score_scale=2.1)
        target, counts, epsilon = [.2, .7, .1], [2, 2, 1], 1e-6
        grads, _, _ = training.distribution_gradient(params, self.state, self.actions, target, .7, counts)
        for key in params:
            for index in np.ndindex(params[key].shape):
                original = params[key][index]
                params[key][index] = original + epsilon
                _, positive, _ = training.distribution_gradient(params, self.state, self.actions, target, .7, counts)
                params[key][index] = original - epsilon
                _, negative, _ = training.distribution_gradient(params, self.state, self.actions, target, .7, counts)
                params[key][index] = original
                numeric = (positive["loss"] - negative["loss"]) / (2 * epsilon)
                self.assertAlmostEqual(float(grads[key][index]), numeric, places=7, msg=f"{key}{index}")

    def test_root_duplicate_invariance_equal_roots_and_within_root_ratio(self):
        params = training.PolicyParameters(self.params, policy_version=2, score_scale=4.)
        original = training.forward(params, self.state, self.actions, .6, [1, 2, 2])
        copied_actions = [self.actions[0], self.actions[0], self.actions[1], self.actions[2]]
        copied = training.forward(params, self.state, copied_actions, .6, [2, 2, 2, 2])
        self.assertAlmostEqual(float(original["probabilities"][0]), float(copied["probabilities"][:2].sum()))
        np.testing.assert_allclose(original["probabilities"][1:], copied["probabilities"][2:], atol=1e-15)
        self.assertAlmostEqual(float(original["probabilities"][1] / original["probabilities"][2]),
                               float(np.exp((original["logits"][1] - original["logits"][2]) / .6)))
        zeros = training.copy_parameters(params, {key: np.zeros_like(value) for key, value in params.items()})
        prediction = training.forward(zeros, self.state, self.actions, 1.7, [2, 2, 1])
        np.testing.assert_allclose(prediction["probabilities"], [.25, .25, .5])
        root = training.root_behavior_metrics(prediction, np.asarray([0, 0, 1]))
        self.assertAlmostEqual(root["rootEntropy"], np.log(2.))
        self.assertAlmostEqual(root["rootNormalizedEntropy"], 1.)
        self.assertAlmostEqual(root["rootMaxProbUniformRatio"], 1.)
        self.assertAlmostEqual(root["rootKLCurrentToUniform"], 0.)

    def test_root_groups_canonical_json_and_invalid_counts_rejected(self):
        candidates = [{"prefix": [{"type": "place", "die": 3}]},
                      {"prefix": [{"die": 3, "type": "place"}]}, {"prefix": [{"type": "stop"}]}]
        counts, groups = training.candidate_root_groups(candidates)
        np.testing.assert_array_equal(counts, [2, 2, 1])
        np.testing.assert_array_equal(groups, [0, 0, 1])
        for malformed in ([0, 1, 1], [2, 1, 1], [4, 4, 4], [1, 1], [float("nan"), 1, 1]):
            with self.assertRaisesRegex(ValueError, "root counts"):
                training.forward(self.params, self.state, self.actions, root_counts=malformed)
        for malformed in ({}, {"prefix": []}, {"prefix": [None]}):
            with self.assertRaisesRegex(ValueError, "prefix"):
                training.candidate_root_groups([malformed])

    def test_root_probability_declarations_prefix_and_behavior_are_strict(self):
        counts = [2, 2, 1]
        prediction = training.forward(self.params, self.state, self.actions, root_counts=counts)
        record = {"actor": 0, "macroId": "root-one", "inputModelSha256": "frozen", "probabilityPolicy": "root-mean-exp-v1",
                  "stateFeatures": [[0, 1.], [1, .5]], "chosenIndex": 0,
                  "behaviorProbability": float(prediction["probabilities"][0]),
                  "candidates": [{"actionFeatures": [[index, 1.]], "prefix": [{"type": "test", "root": 0 if index < 2 else 1}],
                                  "logit": float(prediction["logits"][index]), "probability": float(prediction["probabilities"][index])}
                                 for index in range(3)]}
        game = {"seed": 0, "policyModelSha256": "frozen", "scores": [40, 30], "records": [record],
                "probabilityPolicy": "root-mean-exp-v1", "sampling": {"probabilityPolicy": "root-mean-exp-v1"}}
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "root.json"
            def read():
                raw = training.encoded(game)
                path.write_bytes(raw)
                return training.read_batch({"probabilityPolicy": "root-mean-exp-v1", "games": [{"path": str(path), "sha256": training.sha256(raw)}]}, "frozen", self.params)
            records, _, _ = read()
            np.testing.assert_array_equal(records[0]["root_counts"], counts)
            for storage in (game, game["sampling"], record):
                del storage["probabilityPolicy"]
                with self.assertRaisesRegex(ValueError, "probabilityPolicy"):
                    read()
                storage["probabilityPolicy"] = "root-mean-exp-v1"
            prefix = record["candidates"][0].pop("prefix")
            with self.assertRaisesRegex(ValueError, "prefix"):
                read()
            record["candidates"][0]["prefix"] = prefix
            record["behaviorProbability"] = float(training.forward(self.params, self.state, self.actions)["probabilities"][0])
            with self.assertRaisesRegex(ValueError, "off-policy"):
                read()

    def test_root_metrics_and_update_kl_use_the_recorded_probability_law(self):
        params, options, records, groups, _, _, _, _ = self.calibration_fixture()
        for record in records:
            record.update({"root_counts": np.asarray([2, 2, 1]), "root_groups": np.asarray([0, 0, 1])})
        grads, metrics, baseline, rewards, _, _ = training.accumulate_gradients(params, records, groups, options)
        updated = training.copy_parameters(params, {key: value - .1 * grads[key] for key, value in params.items()})
        post = training.assess_update(params, updated, records, groups, options, baseline, rewards)
        self.assertAlmostEqual(metrics["rootMetricsMacroWeightCoverage"], 1.)
        self.assertIsNotNone(metrics["rootNormalizedEntropy"])
        self.assertGreaterEqual(post["weightedRootKLOldToNew"], 0.)
        self.assertLessEqual(post["weightedRootKLOldToNew"], post["weightedKLOldToNew"] + 1e-12)
        self.assertLess(post["postLoss"], metrics["loss"])

    def test_bilinear_can_learn_context_reversal(self):
        params = training.PolicyParameters({"ws": np.full((1, 16), .15), "wa": np.full((1, 16), .15),
                                             "b1": np.zeros(16), "w2": np.full(16, .15), "b2": np.array(0.)},
                                            policy_version=2, score_scale=4.)
        actions = [training.sparse([[0, 1.]], 1), training.sparse([[0, -1.]], 1)]
        positive = training.sparse([[0, 1.]], 1)
        negative = training.sparse([[0, -1.]], 1)
        for _ in range(100):
            first, _, _ = training.distribution_gradient(params, positive, actions, [1., 0.])
            second, _, _ = training.distribution_gradient(params, negative, actions, [0., 1.])
            params = training.copy_parameters(params, {key: value - .2 * (first[key] + second[key]) / 2
                                                       for key, value in params.items()})
        self.assertGreater(training.forward(params, positive, actions)["probabilities"][0], .97)
        self.assertGreater(training.forward(params, negative, actions)["probabilities"][1], .97)
        self.assertEqual(params.policy_version, 2)

    def test_uniform_behavior_metadata_and_bilinear_model_validation(self):
        uniform = {"probabilities": np.full(4, .25), "logp": np.full(4, np.log(.25))}
        metrics = training.behavior_metrics(uniform)
        self.assertAlmostEqual(metrics["normalizedEntropy"], 1.)
        self.assertAlmostEqual(metrics["maxProbUniformRatio"], 1.)
        self.assertAlmostEqual(metrics["klCurrentToUniform"], 0.)
        model = {"architecture": training.ARCHITECTURE, "featureVersion": 3, "policyVersion": 2,
                 "head": "bilinear-tanh", "scoreScale": 8.,
                 **{key: np.zeros(shape).tolist() for key, shape in training.PARAMETER_SHAPES.items()}}
        self.assertEqual(training.load_params(model).policy_version, 2)
        for value in (0., -1., float("nan"), True):
            with self.assertRaisesRegex(ValueError, "positive finite scoreScale"):
                training.load_params({**model, "scoreScale": value})
        with self.assertRaisesRegex(ValueError, "bilinear-tanh"):
            training.load_params({**model, "head": "relu"})
        del model["scoreScale"]
        with self.assertRaisesRegex(ValueError, "scoreScale"):
            training.load_params(model)

    def calibration_fixture(self):
        params = training.PolicyParameters(self.params, policy_version=2, score_scale=4.)
        options = {"reward": "tanh-margin", "rewardScale": 20., "entropyCoefficient": .01,
                   "learningRate": 1., "candidateStepMultipliers": [.1, 1., 10., 100.],
                   "targetUpdateKL": .01, "maxUpdateKL": .03}
        common = {"state": self.state, "actions": self.actions, "selected": 0, "temperature": 1.,
                  "scores": [50, 30], "split": "train"}
        records = [{**common, "actor": 0, "group": ("game", 0, "macro1")},
                   {**common, "actor": 1, "group": ("game", 1, "macro2"), "selected": 1}]
        groups = {record["group"]: 1 for record in records}
        gradients, metrics, baseline, rewards, _, _ = training.accumulate_gradients(params, records, groups, options)
        return params, options, records, groups, gradients, metrics, baseline, rewards

    def test_calibration_trials_are_independent_and_target_kl_is_operational(self):
        params, options, records, groups, direction, metrics, baseline, rewards = self.calibration_fixture()
        original = {key: value.copy() for key, value in params.items()}
        updated, actual, calibration = training.calibrate_update(params, direction, records, groups, options,
                                                                 baseline, rewards, metrics["loss"])
        self.assertTrue(calibration["updateAccepted"])
        self.assertLess(actual["postLoss"], metrics["loss"])
        self.assertLessEqual(actual["weightedKLOldToNew"], options["maxUpdateKL"])
        for trial in calibration["candidates"]:
            multiplier = trial["stepMultiplier"]
            proposal = training.copy_parameters(params, {key: value - multiplier * direction[key] for key, value in params.items()})
            expected = training.assess_update(params, proposal, records, groups, options, baseline, rewards)
            self.assertAlmostEqual(trial["weightedKLOldToNew"], expected["weightedKLOldToNew"])
        for key in params:
            np.testing.assert_array_equal(params[key], original[key])
            np.testing.assert_allclose(updated[key], params[key] - calibration["selectedStepMultiplier"] * direction[key])
        feasible = [trial for trial in calibration["candidates"] if trial["accepted"]]
        if len(feasible) > 1:
            near = min(feasible, key=lambda trial: trial["weightedKLOldToNew"])
            far = max(feasible, key=lambda trial: trial["weightedKLOldToNew"])
            _, _, low_target = training.calibrate_update(params, direction, records, groups,
                                                          {**options, "targetUpdateKL": near["weightedKLOldToNew"]},
                                                          baseline, rewards, metrics["loss"])
            _, _, high_target = training.calibrate_update(params, direction, records, groups,
                                                           {**options, "targetUpdateKL": far["weightedKLOldToNew"]},
                                                           baseline, rewards, metrics["loss"])
            self.assertNotEqual(low_target["selectedStepMultiplier"], high_target["selectedStepMultiplier"])

    def test_calibration_rejects_without_parameter_change(self):
        params, options, records, groups, direction, metrics, baseline, rewards = self.calibration_fixture()
        options.update({"maxUpdateKL": 1e-20, "targetUpdateKL": 1e-21})
        updated, actual, calibration = training.calibrate_update(params, direction, records, groups, options,
                                                                 baseline, rewards, metrics["loss"])
        self.assertFalse(calibration["updateAccepted"])
        self.assertIsNone(calibration["selectedStepMultiplier"])
        self.assertEqual(actual["weightedKLOldToNew"], 0.)
        for key in params:
            np.testing.assert_array_equal(params[key], updated[key])

    def test_rejected_training_preserves_adam_step_and_moments(self):
        model = {"architecture": training.ARCHITECTURE, "featureVersion": 3, "policyVersion": 2,
                 "head": "bilinear-tanh", "scoreScale": 8.,
                 **{key: np.zeros(shape).tolist() for key, shape in training.PARAMETER_SHAPES.items()}}
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            source = root / "input.json"
            raw = training.encoded(model)
            expected = training.sha256(raw)
            source.write_bytes(raw)
            moments = {key: np.full(shape, .02) for key, shape in training.PARAMETER_SHAPES.items()}
            variances = {key: np.full(shape, .03) for key, shape in training.PARAMETER_SHAPES.items()}
            optimizer = root / "input-optimizer.npz"
            np.savez_compressed(optimizer, modelSha256=expected, step=7,
                                **{"m_" + key: value for key, value in moments.items()},
                                **{"v_" + key: value for key, value in variances.items()})
            record = {"actor": 0, "macroId": "one", "inputModelSha256": expected,
                      "stateFeatures": [[0, 1.]], "candidates": [{"actionFeatures": [[0, 1.]]}, {"actionFeatures": [[1, 1.]]}],
                      "chosenIndex": 0, "behaviorProbability": .5}
            game = {"seed": 0, "policyModelSha256": expected, "scores": [40, 30], "records": [record]}
            game_path = root / "game.json"
            game_raw = training.encoded(game)
            game_path.write_bytes(game_raw)
            manifest = {"model": str(source), "expectedModelSha256": expected, "optimizer": str(optimizer),
                        "games": [{"path": str(game_path), "sha256": training.sha256(game_raw)}],
                        "training": {"candidateStepMultipliers": [1., 3., 10.]}}
            report = training.train(root / "result", manifest)
            self.assertTrue(report["rejectedUpdate"])
            self.assertEqual(report["optimizerStep"], 7)
            self.assertEqual(report["totalParameterDeltaL2"], 0.)
            with np.load(root / "result" / "policy-optimizer.npz") as restored:
                self.assertEqual(int(restored["step"]), 7)
                for key in moments:
                    np.testing.assert_array_equal(restored["m_" + key], moments[key])
                    np.testing.assert_array_equal(restored["v_" + key], variances[key])

    def test_accepted_v2_training_keeps_schema_and_consumes_only_one_adam_step(self):
        params, _, records, _, _, _, _, _ = self.calibration_fixture()
        model = {"architecture": training.ARCHITECTURE, "featureVersion": 3, "policyVersion": 2,
                 "head": "bilinear-tanh", "scoreScale": params.score_scale}
        for key, shape in training.PARAMETER_SHAPES.items():
            value = np.zeros(shape)
            if key in ("ws", "wa"):
                value[:len(params[key])] = params[key]
            else:
                value = params[key]
            model[key] = value.tolist()
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            source = root / "input.json"
            source.write_bytes(training.encoded(model))
            expected = training.sha256(source.read_bytes())
            decisions = []
            for index, record in enumerate(records):
                prediction = training.forward(params, record["state"], record["actions"])
                decisions.append({"actor": record["actor"], "macroId": str(index), "inputModelSha256": expected,
                                  "stateFeatures": [[int(i), float(v)] for i, v in zip(*record["state"])],
                                  "candidates": [{"actionFeatures": [[int(i), float(v)] for i, v in zip(*action)]}
                                                 for action in record["actions"]],
                                  "chosenIndex": record["selected"],
                                  "behaviorProbability": float(prediction["probabilities"][record["selected"]])})
            game = {"seed": 0, "policyModelSha256": expected, "scores": [50, 30], "records": decisions}
            path = root / "game.json"
            path.write_bytes(training.encoded(game))
            manifest = {"model": str(source), "expectedModelSha256": expected,
                        "games": [{"path": str(path), "sha256": training.sha256(path.read_bytes())}],
                        "training": {"candidateStepMultipliers": [1., 3., 10., 30., 100.],
                                     "targetUpdateKL": .001, "maxUpdateKL": .003}}
            report = training.train(root / "result", manifest)
            self.assertTrue(report["updateAccepted"])
            self.assertEqual(report["optimizerStep"], 1)
            self.assertGreater(report["totalParameterDeltaL2"], 0.)
            self.assertLessEqual(report["weightedKLOldToNew"], .003)
            self.assertEqual(len(report["stepCalibration"]["candidates"]), 5)
            result = json.loads((root / "result" / "policy-model.json").read_bytes())
            loaded = training.load_params(result)
            self.assertEqual(loaded.policy_version, 2)
            self.assertEqual(loaded.score_scale, params.score_scale)

    def test_entropy_only_gradient_increases_entropy(self):
        grads, before, _ = training.decision_gradient(self.params, self.state, self.actions, 0, 0., .1)
        updated = {key: value - .1 * grads[key] for key, value in self.params.items()}
        _, after, _ = training.decision_gradient(updated, self.state, self.actions, 0, 0., .1)
        self.assertGreater(after["entropy"], before["entropy"])

    def test_chain_length_does_not_multiply_macro_weight(self):
        options = {"reward": "tanh-margin", "rewardScale": 20., "entropyCoefficient": .01}
        common = {"state": self.state, "actions": self.actions, "selected": 0, "temperature": 1.,
                  "scores": [50, 30], "split": "train"}
        first = {**common, "actor": 0, "group": ("game", 0, "macro1")}
        second = {**common, "actor": 1, "group": ("game", 1, "macro2"), "selected": 1}
        short, metrics, _, _, _, macros = training.accumulate_gradients(
            self.params, [first, second], {first["group"]: 1, second["group"]: 1}, options)
        long, other, _, _, _, count = training.accumulate_gradients(
            self.params, [first] * 7 + [second], {first["group"]: 7, second["group"]: 1}, options)
        self.assertEqual(macros, count)
        for key in short:
            np.testing.assert_allclose(short[key], long[key], atol=1e-15)
        self.assertAlmostEqual(metrics["loss"], other["loss"])

    def test_validation_rows_have_no_gradient_effect(self):
        options = {"reward": "tanh-margin", "rewardScale": 20., "entropyCoefficient": .01}
        base = {"state": self.state, "actions": self.actions, "selected": 0, "temperature": 1.,
                "scores": [50, 30], "split": "train", "actor": 0, "group": ("train", 0, "macro")}
        valid = {**base, "split": "validation", "group": ("validation", 0, "macro"), "selected": 2}
        one, _, _, _, _, _ = training.accumulate_gradients(self.params, [base], {base["group"]: 1}, options)
        two, _, _, _, _, _ = training.accumulate_gradients(self.params, [base, valid], {base["group"]: 1, valid["group"]: 1}, options)
        for key in one:
            np.testing.assert_array_equal(one[key], two[key])

    def test_reserved_and_conflicting_seed_groups_rejected(self):
        for key in training.RESERVED_KEYS:
            with self.assertRaises(ValueError):
                training.environment_split({"seed": 2}, {key: [2]})
        with self.assertRaises(ValueError):
            training.environment_split({"seed": 2, "dataSplit": "train"}, {})
        self.assertEqual(training.environment_split({"seed": 2}, {}), "validation")
        self.assertEqual(training.environment_split({"seed": 2}, {"validationSeeds": [4]}), "train")

    def test_sparse_features_reject_duplicates_and_invalid_indices(self):
        for pairs in ([[[0, 1], [0, 2]]], [[[2, 1]]], [[[0, float("nan")]]]):
            with self.assertRaises(ValueError):
                training.sparse(pairs[0], 2)

    def test_wrong_behavior_probability_or_input_model_is_rejected(self):
        prediction = training.forward(self.params, self.state, self.actions)
        good_record = {"actor": 0, "macroId": "round1-turn0", "inputModelSha256": "frozen",
                       "stateFeatures": [[0, 1.], [1, .5]],
                       "candidates": [{"actionFeatures": [[index, 1.]], "logit": float(prediction["logits"][index])} for index in range(3)],
                       "chosenIndex": 0, "behaviorProbability": float(prediction["probabilities"][0])}
        game = {"seed": 0, "policyModelSha256": "frozen", "scores": [40, 30], "records": [good_record]}
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "mathematical-decision.json"

            def read():
                raw = training.encoded(game)
                path.write_bytes(raw)
                return training.read_batch({"games": [{"path": str(path), "sha256": training.sha256(raw)}]}, "frozen", self.params)

            self.assertEqual(len(read()[0]), 1)
            good_record["behaviorProbability"] *= .5
            with self.assertRaisesRegex(ValueError, "off-policy"):
                read()
            good_record["behaviorProbability"] = float(prediction["probabilities"][0])
            good_record["inputModelSha256"] = "different-actor"
            with self.assertRaisesRegex(ValueError, "frozen input policy"):
                read()


if __name__ == "__main__":
    unittest.main()
