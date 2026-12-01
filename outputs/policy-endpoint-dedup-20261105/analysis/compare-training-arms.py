"""Audit two one-batch candidate-policy arms without claiming playing strength.

Compare logged candidate distributions on each arm's own trajectories. Pair only
the environment seeds and decision ordinal RNG streams, never pretend diverged
action contexts are the same state. All game scores/replays remain in the JSON.
"""
import argparse
import gzip
import hashlib
import html
import importlib.util
import json
import os
import pathlib
import sys

import numpy as np

sys.dont_write_bytecode = True


def read(path):
    return json.loads(path.read_bytes())


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_arm(root, expected_policy):
    config, status = read(root / "config.json"), read(root / "status.json")
    assert status["status"] == "complete" and status["completedBatches"] == 1
    assert config.get("candidatePolicy", "prefix-v1") == expected_policy
    assert config["opponentPolicy"] == "selfplay-only" and config["batchGames"] == 10
    assert config["trainingActionBudgetMs"] == 2000 and config["temperature"] == 1
    assert not (root / "initial/policy-optimizer.npz").exists()
    initial, core = root / "initial/policy-model.json", root / "initial/after.wasm"
    batch, checkpoint = root / "selfplay/generation-0001", root / "checkpoints/generation-0001"
    build = read(root / "initial/wasm-build.json")
    assert build.get("candidatePolicy", "prefix-v1") == expected_policy
    assert build["policyModelSha256"] == sha(initial)
    assert sha(batch / "input-policy-model.json") == sha(initial)
    assert sha(batch / "input-policy.wasm") == sha(core)
    trainer = root / "runtime/scripts/train-policy.py"
    assert sha(trainer) == config["runtime"]["files"]["scripts/train-policy.py"]
    spec = importlib.util.spec_from_file_location("frozen_arm_trainer", trainer)
    training = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(training)
    before = training.load_params(read(initial))
    after = training.load_params(read(checkpoint / "policy-model.json"))
    manifest = read(checkpoint / "policy-training-manifest.json")
    metrics = read(checkpoint / "training-metrics.json")
    records, groups, provenance = training.read_batch(manifest, sha(initial), before)
    gradients, pre, baseline, rewards, decisions, macros = training.accumulate_gradients(before, records, groups, metrics["training"])
    post = training.assess_update(before, after, records, groups, metrics["training"], baseline, rewards)
    errors = [abs(float(metrics[key]) - value) for key, value in {**pre, **post}.items() if value is not None]
    assert max(errors) < 1e-10
    assert not metrics["optimizerRestored"]
    assert metrics["optimizerStep"] == int(metrics["updateAccepted"])
    gradient_norm = float(np.sqrt(sum(np.sum(value * value) for value in gradients.values())))
    clip = min(1., metrics["training"]["gradientClip"] / max(gradient_norm, 1e-15))
    moment_error = parameter_error = 0.
    with np.load(checkpoint / "policy-optimizer.npz") as optimizer:
        assert str(optimizer["modelSha256"]) == sha(checkpoint / "policy-model.json")
        assert int(optimizer["step"]) == metrics["optimizerStep"]
        for key in before:
            gradient = gradients[key] * clip
            m = .1 * gradient if metrics["updateAccepted"] else np.zeros_like(gradient)
            v = .001 * gradient**2 if metrics["updateAccepted"] else np.zeros_like(gradient)
            moment_error = max(moment_error, float(np.max(np.abs(optimizer["m_" + key] - m))),
                               float(np.max(np.abs(optimizer["v_" + key] - v))))
            expected = before[key]
            if metrics["updateAccepted"]:
                rate = metrics["training"]["learningRate"] * metrics["stepCalibration"]["selectedStepMultiplier"]
                expected = before[key] - rate * (m / .1) / (np.sqrt(v / .001) + 1e-8)
            parameter_error = max(parameter_error, float(np.max(np.abs(after[key] - expected))))
    assert moment_error < 1e-12 and parameter_error < 1e-12
    games = {}
    for source in manifest["games"]:
        path = pathlib.Path(source["path"])
        game = json.loads(gzip.decompress(path.read_bytes()) if path.suffix == ".gz" else path.read_bytes())
        assert game["seed"] not in games
        games[game["seed"]] = game
    assert len(games) == 10
    logged_records = [record for game in games.values() for record in game["records"]]
    assert len(logged_records) == len(records)
    distributions = {key: 0. for key in ("candidateCount", "legalRootCount", "completePrefixFraction", "revealPrefixFraction",
                                         "partialPrefixFraction", "inverseProbabilityHHI", "effectiveCandidateCountOverCount",
                                         "coreMsPerDecisionWithinMacro", "nodes")}
    probability_error = logit_error = 0.
    for record, logged in zip(records, logged_records):
        prediction = training.forward(before, record["state"], record["actions"], record["temperature"])
        candidates = logged["candidates"]
        probabilities = np.asarray([candidate["probability"] for candidate in candidates])
        weight = 1. / (macros * groups[record["group"]])
        count = len(candidates)
        effective = 1. / float(probabilities @ probabilities)
        values = {"candidateCount": count, "legalRootCount": logged["legalRootCount"],
                  "completePrefixFraction": sum(candidate["boundary"] == 1 for candidate in candidates) / count,
                  "revealPrefixFraction": sum(candidate["boundary"] == 2 for candidate in candidates) / count,
                  "partialPrefixFraction": sum(candidate["boundary"] == 0 for candidate in candidates) / count,
                  "inverseProbabilityHHI": effective, "effectiveCandidateCountOverCount": effective / count,
                  "coreMsPerDecisionWithinMacro": logged["coreElapsedMs"], "nodes": logged["nodes"]}
        for key in distributions:
            distributions[key] += weight * values[key]
        assert logged["representedRootCount"] == logged["legalRootCount"]
        probability_error = max(probability_error, float(np.max(np.abs(probabilities - prediction["probabilities"]))))
        logit_error = max(logit_error, float(np.max(np.abs(np.asarray([c["logit"] for c in candidates]) - prediction["logits"]))))
    assert probability_error < 2e-6 and logit_error < 2e-5
    dice_macros = [macro for game in games.values() for macro in game["macros"] if macro["kind"] == "dice"]
    assert len(dice_macros) == 180
    continuation_pairs = 0
    for game in games.values():
        last = {}
        for record in game["records"]:
            assert record["totalMacroBudgetMs"] <= 2000
            assert record["remainingAfterMs"] <= record["remainingBeforeMs"] + 1e-6
            identity = record["macroId"]
            if identity in last:
                assert record["remainingBeforeMs"] <= last[identity]["remainingAfterMs"] + 1e-6
                continuation_pairs += 1
            last[identity] = record
        for macro in game["macros"]:
            elapsed = sum(record["coreElapsedMs"] for record in game["records"] if record["macroId"] == macro["id"])
            assert abs(elapsed - macro["coreMs"]) < 1e-5
    assert max(macro["coreMs"] for macro in dice_macros) <= 2050
    labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"]
    mean_heads = {label: float(np.mean([game["breakdown"][actor][label] for game in games.values() for actor in (0, 1)]))
                  for label in labels}
    report = {"run": str(root), "candidatePolicy": expected_policy, "initialModelSha256": sha(initial),
              "initialCoreSha256": sha(core), "configSha256": sha(root / "config.json"),
              "runtimeTrainerSha256": sha(trainer), "games": 10, "decisions": decisions, "macros": macros,
              "cleanAdam": True, "optimizerStep": metrics["optimizerStep"], "updateAccepted": metrics["updateAccepted"],
              "selectedStepMultiplier": metrics["stepCalibration"]["selectedStepMultiplier"],
              "pre": pre, "post": post, "ownTrajectoryCandidateDistributions": distributions,
              "diceMacroCoreMs": {"mean": float(np.mean([macro["coreMs"] for macro in dice_macros])),
                                  "max": max(macro["coreMs"] for macro in dice_macros)},
              "maxTrainingMetricRecomputeResidual": max(errors),
              "maxAdamMomentRecomputeResidual": moment_error, "maxParameterUpdateRecomputeResidual": parameter_error,
              "maxLoggedCandidateProbabilityError": probability_error, "maxLoggedLogitError": logit_error,
              "allLegalRootsRepresented": True,
              "macroBudgetAudit": {"diceMacrosChecked": 180, "continuationPairsChecked": continuation_pairs,
                                   "sharedRemainingBudgetNeverIncreased": True, "recordedCoreTimesSumToMacroTime": True},
              "descriptivePerPlayerScores": {"sevenHeadMeans": mean_heads,
                                             "totalMean": float(np.mean([value for game in games.values() for value in game["scoreTotals"]]))},
              "allGames": [{"seed": seed, "scores": game["scoreTotals"], "breakdown": game["breakdown"],
                             "replay": game["replay"], "replaySha256": game["replaySha256"], "decisions": len(game["records"])}
                            for seed, game in sorted(games.items())]}
    return report, games, config


def write_html(path, report):
    labels = list(report["control"]["descriptivePerPlayerScores"]["sevenHeadMeans"])
    sections = []
    for key, title in (("control", "旧候选 prefix-v1"), ("treatment", "确定性终点去重")):
        arm = report[key]
        tables = []
        for game in arm["allGames"]:
            rows = "".join(f'<tr><td>{label}</td><td>{game["breakdown"][0][label]}</td><td>{game["breakdown"][1][label]}</td></tr>' for label in labels)
            link = html.escape(os.path.relpath(game["replay"], path.parent), quote=True)
            tables.append(f'<details><summary>种子 {game["seed"]}：{game["scores"][0]} / {game["scores"][1]}</summary><a href="{link}">C++ 重放</a><table><tr><th>项目</th><th>席位 0</th><th>席位 1</th></tr>{rows}<tr><th>总分</th><td>{game["scores"][0]}</td><td>{game["scores"][1]}</td></tr></table></details>')
        sections.append(f'<section><h2>{title}</h2><p>本批单人均分 {arm["descriptivePerPlayerScores"]["totalMean"]:.2f}；候选数宏加权均值 {arm["ownTrajectoryCandidateDistributions"]["candidateCount"]:.2f}；更新 KL {arm["post"]["weightedKLOldToNew"]:.6f}。</p>{"".join(tables)}</section>')
    path.write_text('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>候选去重训练机制对照</title><style>body{font:16px/1.7 system-ui;max-width:1000px;margin:25px auto;padding:20px}table{border-collapse:collapse;width:100%}th,td{padding:6px;border-bottom:1px solid #ddd;text-align:right}td:first-child{text-align:left}details{padding:8px}</style><h1>候选去重训练机制对照</h1><p>相同权重 JSON、十个环境种子和逐决策序号的策略随机数。每臂纯自弈十局，各自执行一次干净 Adam 更新。下面诚实记录全部二十局七项得分；去重臂本批均分更低，因双方轨迹和候选池已分叉，不能据此认定棋力下降。</p><p><a href="training-arm-comparison.json">概率、Adam、预算和逐局审计 JSON</a></p>'+''.join(sections)+'</html>')


def compare_streams(control, treatment):
    assert control.keys() == treatment.keys()
    rows = []
    for seed in sorted(control):
        before, after = control[seed]["records"], treatment[seed]["records"]
        first_context_difference = first_chosen_prefix_difference = None
        matched_states = matched_candidate_pools = 0
        for ordinal, (a, b) in enumerate(zip(before, after)):
            # Decision ordinal couples the random stream even after contexts
            # diverge. It does not establish comparable policy decisions.
            for key in ("policyRngBefore", "policyRngAfter", "unitRandom"):
                assert a[key] == b[key], (seed, ordinal, key, a[key], b[key])
            same_context = a["stateHash"] == b["stateHash"] and a["stateFeatures"] == b["stateFeatures"]
            matched_states += int(same_context)
            if not same_context and first_context_difference is None:
                first_context_difference = ordinal
            paths_a = [candidate["prefix"] for candidate in a["candidates"]]
            paths_b = [candidate["prefix"] for candidate in b["candidates"]]
            matched_candidate_pools += int(same_context and paths_a == paths_b)
            if paths_a[a["chosenIndex"]] != paths_b[b["chosenIndex"]] and first_chosen_prefix_difference is None:
                first_chosen_prefix_difference = ordinal
        rows.append({"seed": seed, "controlDecisions": len(before), "treatmentDecisions": len(after),
                     "ordinalRngPairsChecked": min(len(before), len(after)), "samePublicContextPairs": matched_states,
                     "samePublicContextAndOrderedCandidatePoolPairs": matched_candidate_pools,
                     "firstPublicContextDifferenceDecisionOrdinalZeroBased": first_context_difference,
                     "firstChosenPrefixDifferenceDecisionOrdinalZeroBased": first_chosen_prefix_difference})
    return {"sameInitialRandomStream": True, "allOverlappingDecisionOrdinalRandomValuesIdentical": True,
            "meaning": "Random uniforms match by ordinal; diverged action contexts and candidate pools remain different",
            "ordinalRngPairsChecked": sum(row["ordinalRngPairsChecked"] for row in rows), "perSeed": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--control", type=pathlib.Path, required=True)
    parser.add_argument("--treatment", type=pathlib.Path, required=True)
    parser.add_argument("--output", type=pathlib.Path, default=pathlib.Path(__file__).with_name("training-arm-comparison.json"))
    args = parser.parse_args()
    control, control_games, control_config = load_arm(args.control.resolve(), "prefix-v1")
    treatment, treatment_games, treatment_config = load_arm(args.treatment.resolve(), "root-deterministic-endpoint-v1")
    assert control["initialModelSha256"] == treatment["initialModelSha256"]
    assert control["initialCoreSha256"] != treatment["initialCoreSha256"]
    for key in ("training", "selfplayWorkers", "trainingActionBudgetMs", "temperature", "trainFirstSeed"):
        assert control_config[key] == treatment_config[key], key
    result = {"scope": "Candidate-policy training-distribution control: two pure-selfplay ten-game arms; not a playing-strength evaluation",
              "analysisSourceSha256": sha(pathlib.Path(__file__)), "control": control, "treatment": treatment,
              "pairedRandomStreams": compare_streams(control_games, treatment_games),
              "limitations": ["Each arm's entropy and gradient are measured on its own resulting states and candidate pool",
                              "Even shared environment seeds and decision-ordinal uniforms do not keep contexts fixed after branching",
                              "Candidate count is not a count of distinct semantic endpoints; use same-state structural audits for dedup verification",
                              "Scores and all seven scoring heads are archived distribution summaries, not cross-arm head-to-head win rates"]}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n")
    write_html(args.output.with_name("index.html"), result)
    print(json.dumps({"games": 20, "sameInitialModelJson": True,
                      "rngOrdinalPairs": result["pairedRandomStreams"]["ordinalRngPairsChecked"], "output": str(args.output.resolve())}))


if __name__ == "__main__":
    main()
