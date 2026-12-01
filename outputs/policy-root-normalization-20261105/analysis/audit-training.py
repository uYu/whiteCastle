"""Frozen-batch probability, actor gradient, Adam and budget audit of both arms."""
import gzip
import hashlib
import importlib.util
import json
import pathlib
import sys

import numpy as np

sys.dont_write_bytecode = True


def read(path):
    raw = path.read_bytes()
    return json.loads(gzip.decompress(raw) if path.suffix == ".gz" else raw)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def norm(values):
    return float(np.sqrt(sum(np.sum(value * value) for value in values.values())))


def audit(root, law):
    config, status = read(root / "config.json"), read(root / "status.json")
    assert status["status"] == "complete" and status["completedBatches"] == 1
    assert config["probabilityPolicy"] == law
    assert config["candidatePolicy"] == "root-deterministic-endpoint-v1"
    assert config["trainingActionBudgetMs"] == 2000 and config["temperature"] == 1
    assert not (root / "initial/policy-optimizer.npz").exists()
    trainer = root / "runtime/scripts/train-policy.py"
    assert sha(trainer) == config["runtime"]["files"]["scripts/train-policy.py"]
    spec = importlib.util.spec_from_file_location("frozen_training_audit", trainer)
    training = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(training)
    batch, checkpoint = root / "selfplay/generation-0001", root / "checkpoints/generation-0001"
    manifest, metrics = read(checkpoint / "policy-training-manifest.json"), read(checkpoint / "training-metrics.json")
    initial = root / "initial/policy-model.json"
    assert manifest["probabilityPolicy"] == law == metrics["probabilityPolicy"]
    assert sha(initial) == manifest["expectedModelSha256"] == sha(batch / "input-policy-model.json")
    assert sha(batch / "input-policy.wasm") == manifest["expectedCoreSha256"]
    before, after = training.load_params(read(initial)), training.load_params(read(checkpoint / "policy-model.json"))
    records, groups, provenance = training.read_batch(manifest, sha(initial), before)
    gradient, pre, baseline, rewards, decisions, macros = training.accumulate_gradients(before, records, groups, metrics["training"])
    post = training.assess_update(before, after, records, groups, metrics["training"], baseline, rewards)
    residuals = {key: abs(float(metrics[key]) - value) for key, value in {**pre, **post}.items() if value is not None}
    assert max(residuals.values()) < 1e-10
    unregularized, _, _, _, _, _ = training.accumulate_gradients(before, records, groups, {**metrics["training"], "entropyCoefficient": 0.})
    entropy_gradient = {key: gradient[key] - unregularized[key] for key in gradient}
    clipping = min(1., metrics["training"]["gradientClip"] / max(norm(gradient), 1e-15))
    moment_residual = parameter_residual = 0.
    accepted = metrics["updateAccepted"]
    assert metrics["optimizerRestored"] is False and metrics["optimizerStep"] == int(accepted)
    with np.load(checkpoint / "policy-optimizer.npz") as optimizer:
        assert str(optimizer["modelSha256"]) == sha(checkpoint / "policy-model.json")
        assert int(optimizer["step"]) == int(accepted)
        for key in before:
            g = gradient[key] * clipping
            m, v = (.1 * g, .001 * g**2) if accepted else (np.zeros_like(g), np.zeros_like(g))
            moment_residual = max(moment_residual, float(np.max(np.abs(optimizer["m_" + key] - m))),
                                  float(np.max(np.abs(optimizer["v_" + key] - v))))
            expected = before[key]
            if accepted:
                rate = metrics["training"]["learningRate"] * metrics["stepCalibration"]["selectedStepMultiplier"]
                expected = before[key] - rate * (m / .1) / (np.sqrt(v / .001) + 1e-8)
            parameter_residual = max(parameter_residual, float(np.max(np.abs(after[key] - expected))))
    assert moment_residual < 1e-12 and parameter_residual < 1e-12
    games, raw_records = {}, []
    for entry in manifest["games"]:
        game = read(pathlib.Path(entry["path"]))
        games[game["seed"]] = game
        raw_records.extend(game["records"])
    assert len(games) == 10 and len(records) == len(raw_records)
    probability_residual = logit_residual = 0.
    for record, raw in zip(records, raw_records):
        prediction = training.forward(before, record["state"], record["actions"], record["temperature"], record["root_counts"])
        probability_residual = max(probability_residual, float(np.max(np.abs(np.asarray([c["probability"] for c in raw["candidates"]]) - prediction["probabilities"]))))
        logit_residual = max(logit_residual, float(np.max(np.abs(np.asarray([c["logit"] for c in raw["candidates"]]) - prediction["logits"]))))
        assert raw["representedRootCount"] == raw["legalRootCount"]
    assert probability_residual < 2e-6 and logit_residual < 2e-5
    continuations, dice_macros = 0, []
    for game in games.values():
        last = {}
        for record in game["records"]:
            assert record["totalMacroBudgetMs"] <= 2000
            assert record["remainingAfterMs"] <= record["remainingBeforeMs"] + 1e-6
            if record["macroId"] in last:
                assert record["remainingBeforeMs"] <= last[record["macroId"]]["remainingAfterMs"] + 1e-6
                continuations += 1
            last[record["macroId"]] = record
        for macro in game["macros"]:
            total = sum(record["coreElapsedMs"] for record in game["records"] if record["macroId"] == macro["id"])
            assert abs(total - macro["coreMs"]) < 1e-5
            if macro["kind"] == "dice":
                assert macro["coreMs"] <= 2050
                dice_macros.append(macro)
    assert len(dice_macros) == 180
    scores = [{"seed": seed, "scores": game["scoreTotals"], "breakdown": game["breakdown"],
               "replay": game["replay"], "replaySha256": game["replaySha256"]} for seed, game in sorted(games.items())]
    result = {"probabilityPolicy": law, "candidatePolicy": config["candidatePolicy"], "run": str(root),
              "initialModelSha256": sha(initial), "outputModelSha256": sha(checkpoint / "policy-model.json"),
              "trainerSha256": sha(trainer), "allDeclarationsConsistent": True,
              "games": 10, "decisions": decisions, "macros": macros, "cleanAdam": True,
              "accepted": accepted, "optimizerStep": metrics["optimizerStep"],
              "stepMultiplier": metrics["stepCalibration"]["selectedStepMultiplier"], "pre": pre, "post": post,
              "recomputedMaxMetricResidual": max(residuals.values()), "maxAdamMomentResidual": moment_residual,
              "maxParameterUpdateResidual": parameter_residual,
              "maxLoggedProbabilityResidual": probability_residual, "maxLoggedRawLogitResidual": logit_residual,
              "gradientDecompositionL2": {"rewardOnly": norm(unregularized), "candidateEntropyTerm": norm(entropy_gradient),
                                           "total": norm(gradient), "interpretation": "Candidate-level entropy is unchanged and can favor roots with more candidates"},
              "sharedBudget": {"diceMacrosChecked": 180, "continuationPairsChecked": continuations,
                                "remainingNeverRefreshed": True, "maxDiceCoreMs": max(m["coreMs"] for m in dice_macros)},
              "allLegalRootsRepresented": True, "allGameScores": scores,
              "descriptivePerPlayerMeanScore": float(np.mean([s for game in scores for s in game["scores"]]))}
    return result, games


def main():
    folder = pathlib.Path(__file__).resolve().parent
    root = folder.parent
    control, control_games = audit(root / "control", "flat-v1")
    candidate, candidate_games = audit(root / "candidate", "root-mean-exp-v1")
    assert control["initialModelSha256"] == candidate["initialModelSha256"]
    assert control_games.keys() == candidate_games.keys()
    pairs = 0
    for seed in control_games:
        for a, b in zip(control_games[seed]["records"], candidate_games[seed]["records"]):
            for key in ("policyRngBefore", "policyRngAfter", "unitRandom"):
                assert a[key] == b[key]
            pairs += 1
    result = {"passed": True, "scope": "20 self-play games and two actual actor updates; not playing-strength evaluation",
              "analysisSourceSha256": sha(pathlib.Path(__file__)), "control": control, "candidate": candidate,
              "commonInitialJsonAndOrdinalRandomStreams": True, "overlappingOrdinalRngPairsChecked": pairs,
              "limitations": ["Two arms' later states/candidate pools differ; cross-arm score or entropy is not a paired same-state treatment effect",
                              "Both ten-game score distributions precede their corresponding gradient update",
                              "Actor loss and chosen-probability improvement on its own training batch do not demonstrate held-out return improvement",
                              "Candidate-level entropy regularization remains identical and can encourage larger root groups"]}
    path = folder / "training-audit.json"
    path.write_text(json.dumps(result, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n")
    print(json.dumps({"passed": True, "games": 20, "rngPairs": pairs, "output": str(path)}))


if __name__ == "__main__":
    main()
