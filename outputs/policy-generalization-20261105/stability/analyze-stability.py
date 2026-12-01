"""Recompute frozen actor updates and logged behavior without changing runtime.

This is an archive audit, not an estimate of playing strength. Each actor update
is measured on its own fixed input candidates; cross-batch state changes are
reported separately. All output is confined to this diagnostic directory.
"""
import argparse
import gzip
import hashlib
import importlib.util
import json
import pathlib
import sys

import numpy as np

sys.dont_write_bytecode = True


def read(path):
    return json.loads(path.read_bytes())


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n")


def behavior_summary(training, params, records, groups):
    macros = {record["group"] for record in records}
    result = {key: 0. for key in ("entropy", "normalizedEntropy", "maxProbUniformRatio", "klCurrentToUniform")}
    result["chosenProbability"] = 0.
    for record in records:
        prediction = training.forward(params, record["state"], record["actions"], record["temperature"])
        metrics = training.behavior_metrics(prediction)
        weight = 1. / (len(macros) * groups[record["group"]])
        for key in result:
            result[key] += weight * (float(prediction["probabilities"][record["selected"]])
                                     if key == "chosenProbability" else metrics[key])
    return result


def main():
    repository = pathlib.Path(__file__).resolve().parents[3]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=pathlib.Path, default=repository / "outputs/policy-interaction-20261105")
    parser.add_argument("--output", type=pathlib.Path, default=pathlib.Path(__file__).resolve().parent)
    args = parser.parse_args()
    run, output = args.run.resolve(), args.output.resolve()
    status, config = read(run / "status.json"), read(run / "config.json")
    assert status["status"] == "complete"
    trainer = run / "runtime/scripts/train-policy.py"
    assert sha(trainer) == config["runtime"]["files"]["scripts/train-policy.py"]
    spec = importlib.util.spec_from_file_location("frozen_training", trainer)
    training = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(training)
    initial_path = run / "initial/policy-model.json"
    initial = training.load_params(read(initial_path))
    assert not (run / "initial/policy-optimizer.npz").exists(), "The new actor run must start without old Adam moments"
    imported = config.get("initialModel")
    initialization = {"cleanAdam": True, "sourceModelSha256": sha(initial_path)}
    if imported:
        source = pathlib.Path(imported["path"])
        assert sha(source) == imported["sha256"]
        arrays = training.load_params(read(source))
        for key in initial:
            np.testing.assert_array_equal(initial[key], arrays[key])
        initialization.update({"importedParameterArraysIdentical": True, "parentPolicyModelSha256": imported["sha256"]})
    previous_model_path, previous_core_path = initial_path, run / "initial/after.wasm"
    previous_moments = {key: np.zeros_like(value) for key, value in initial.items()}
    previous_variances = {key: np.zeros_like(value) for key, value in initial.items()}
    previous_step = 0
    generations, all_scores, batches, models = [], [], [], [("initial", initial)]
    for generation in range(1, status["completedBatches"] + 1):
        tag = f"generation-{generation:04d}"
        batch, checkpoint = run / "selfplay" / tag, run / "checkpoints" / tag
        manifest = read(checkpoint / "policy-training-manifest.json")
        metrics = read(checkpoint / "training-metrics.json")
        input_path, output_path = batch / "input-policy-model.json", checkpoint / "policy-model.json"
        assert sha(input_path) == sha(previous_model_path) == metrics["inputModelSha256"]
        assert sha(batch / "input-policy.wasm") == sha(previous_core_path)
        assert sha(output_path) == metrics["outputModelSha256"]
        before, after = training.load_params(read(input_path)), training.load_params(read(output_path))
        records, groups, provenance = training.read_batch(manifest, sha(input_path), before)
        gradients, pre, baseline, rewards, decisions, macros = training.accumulate_gradients(before, records, groups, metrics["training"])
        post = training.assess_update(before, after, records, groups, metrics["training"], baseline, rewards)
        metric_residuals = {key: abs(float(metrics[key]) - value) for key, value in {**pre, **post}.items()
                            if value is not None}
        assert max(metric_residuals.values()) < 1e-10, metric_residuals
        gradient_norm = float(np.sqrt(sum(np.sum(value * value) for value in gradients.values())))
        clipping = min(1., metrics["training"]["gradientClip"] / max(gradient_norm, 1e-15))
        gradients = {key: value * clipping for key, value in gradients.items()}
        accepted = metrics.get("updateAccepted", True)
        step = previous_step + int(accepted)
        moment_residuals, parameter_residuals = {}, {}
        with np.load(checkpoint / "policy-optimizer.npz") as optimizer:
            assert str(optimizer["modelSha256"]) == sha(output_path)
            assert int(optimizer["step"]) == metrics["optimizerStep"] == step
            assert metrics["optimizerRestored"] == (generation > 1)
            for key in before:
                m = .9 * previous_moments[key] + .1 * gradients[key] if accepted else previous_moments[key]
                v = .999 * previous_variances[key] + .001 * gradients[key]**2 if accepted else previous_variances[key]
                moment_residuals[key] = max(float(np.max(np.abs(optimizer["m_" + key] - m))),
                                            float(np.max(np.abs(optimizer["v_" + key] - v))))
                expected = before[key]
                if accepted:
                    rate = metrics["training"]["learningRate"] * metrics["stepCalibration"]["selectedStepMultiplier"]
                    expected = before[key] - rate * (m / (1 - .9**step)) / (np.sqrt(v / (1 - .999**step)) + 1e-8)
                parameter_residuals[key] = float(np.max(np.abs(after[key] - expected)))
                previous_moments[key], previous_variances[key] = m, v
        assert max(moment_residuals.values()) < 1e-12
        assert max(parameter_residuals.values()) < 1e-12
        logged_records = []
        for entry in manifest["games"]:
            path = pathlib.Path(entry["path"])
            game = json.loads(gzip.decompress(path.read_bytes()) if path.suffix == ".gz" else path.read_bytes())
            logged_records.extend(game["records"])
            all_scores.append({"generation": generation, "seed": game["seed"], "scores": game["scoreTotals"],
                               "breakdown": game["breakdown"], "replay": game["replay"], "replaySha256": game["replaySha256"]})
        assert len(records) == len(logged_records)
        probability_error = logit_error = selected_error = behavior_kl = 0.
        logged_behavior = {key: 0. for key in ("entropy", "normalizedEntropy", "maxProbUniformRatio", "klCurrentToUniform")}
        per_decision_kl = []
        for record, logged in zip(records, logged_records):
            prediction = training.forward(before, record["state"], record["actions"], record["temperature"])
            proposal = training.forward(after, record["state"], record["actions"], record["temperature"])
            probabilities = np.asarray([candidate["probability"] for candidate in logged["candidates"]])
            logp = np.log(probabilities)
            weight = 1. / (macros * groups[record["group"]])
            for key, value in training.behavior_metrics({"probabilities": probabilities, "logp": logp}).items():
                logged_behavior[key] += weight * value
            probability_error = max(probability_error, float(np.max(np.abs(probabilities - prediction["probabilities"]))))
            logit_error = max(logit_error, float(np.max(np.abs(np.asarray([c["logit"] for c in logged["candidates"]]) - prediction["logits"]))))
            selected_error = max(selected_error, abs(logged["behaviorProbability"] - float(prediction["probabilities"][record["selected"]])))
            behavior_kl += weight * max(0., float(probabilities @ (logp - prediction["logp"])))
            per_decision_kl.append(max(0., float(prediction["probabilities"] @ (prediction["logp"] - proposal["logp"]))))
        assert probability_error < 2e-6 and logit_error < 2e-5 and selected_error < 2e-6
        entry = {"generation": generation, "games": len(provenance), "decisions": decisions, "macros": macros,
                 "inputModelSha256": sha(input_path), "outputModelSha256": sha(output_path),
                 "accepted": accepted, "optimizerStep": step, "selectedStepMultiplier": metrics["stepCalibration"]["selectedStepMultiplier"],
                 "pre": pre, "post": post, "loggedCppBehavior": logged_behavior,
                 "recomputeMaxMetricResidual": max(metric_residuals.values()),
                 "maxAdamMomentResidual": max(moment_residuals.values()), "maxParameterUpdateResidual": max(parameter_residuals.values()),
                 "loggedVsInputModel": {"maxCandidateProbabilityAbsoluteError": probability_error,
                                         "maxSelectedProbabilityAbsoluteError": selected_error,
                                         "maxLogitAbsoluteError": logit_error, "macroWeightedKLCppToPython": behavior_kl},
                 "updateKLDecisionQuantilesUnweighted": dict(zip(("median", "p90", "p99", "max"),
                                                                map(float, np.quantile(per_decision_kl, [.5, .9, .99, 1.])))),
                 "calibrationCandidates": [{key: trial[key] for key in ("stepMultiplier", "accepted", "weightedKLOldToNew", "objectiveImprovement")}
                                            for trial in metrics["stepCalibration"]["candidates"]]}
        if generations:
            previous = generations[-1]
            entry["newBatchDistributionDifference"] = {
                "meaning": "Same policy on different batches; these differences are not inference residuals or decay",
                "normalizedEntropyNewPreMinusPreviousPost": pre["normalizedEntropy"] - previous["post"]["postNormalizedEntropy"],
                "uniformKLNewPreMinusPreviousPost": pre["klCurrentToUniform"] - previous["post"]["postKLCurrentToUniform"],
                "maxRatioNewPreMinusPreviousPost": pre["maxProbUniformRatio"] - previous["post"]["postMaxProbUniformRatio"]}
        generations.append(entry)
        batches.append((records, groups))
        models.append((tag, after))
        previous_model_path, previous_core_path, previous_step = output_path, checkpoint / "after.wasm", step
    fixed_distribution = []
    for name, params in models:
        by_batch = [behavior_summary(training, params, records, groups) for records, groups in batches]
        fixed_distribution.append({"policy": name,
                                   "meanAcrossBatches": {key: float(np.mean([value[key] for value in by_batch])) for key in by_batch[0]},
                                   "perBatch": by_batch})
    result = {"scope": "Three frozen actor updates and C++ recorded probabilities; no playing-strength claim",
              "run": str(run), "runStatusSha256": sha(run / "status.json"), "runtimeTrainerSha256": sha(trainer),
              "analysisSourceSha256": sha(pathlib.Path(__file__)), "initialization": initialization,
              "games": len(all_scores), "acceptedUpdates": sum(item["accepted"] for item in generations),
              "allModelAndCoreHashesContinuous": True, "allAdamUpdatesRecomputed": True,
              "generations": generations, "fixedCandidateDistribution": fixed_distribution,
              "fixedDistributionWeighting": "Equal weight per batch, then equal macro weights within each batch; all 730 recorded decisions are fixed across models",
              "scoringHeads": ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"],
              "allGameScoresAndReplays": all_scores,
              "limitations": ["Training objective improvement is measured on the same sampled batch used for its gradient",
                              "New seeds and changing state/candidate counts make raw cross-batch score and entropy trends non-causal",
                              "The KL cap is a macro-weighted mean, not a bound on every single decision",
                              "No diagnostic-supervised model was used to initialize actor sampling"]}
    output.mkdir(parents=True, exist_ok=True)
    write(output / "stability-analysis.json", result)
    print(json.dumps({"games": result["games"], "acceptedUpdates": result["acceptedUpdates"],
                      "modelAndCoreChainContinuous": True, "adamRecomputed": True,
                      "output": str(output / "stability-analysis.json")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
