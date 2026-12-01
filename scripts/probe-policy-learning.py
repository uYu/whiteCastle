"""Diagnostic supervised fit on C++ exact-terminal candidates, never actor replay.

This deliberately reuses fixed labels to test representational learnability.
Fitted weights are marked diagnostic-only and are not used for self-play.
"""
import argparse
import hashlib
import importlib.util
import json
import math
import pathlib

import numpy as np

spec = importlib.util.spec_from_file_location("policy_training", pathlib.Path(__file__).with_name("train-policy.py"))
training = importlib.util.module_from_spec(spec)
spec.loader.exec_module(training)


def prepare(raw):
    margins = np.array([candidate["margin"] for candidate in raw["candidates"]], dtype=float)
    best = margins == margins.max()
    return {"raw": raw, "state": training.sparse(raw["stateFeatures"], 4096),
            "actions": [training.sparse(candidate["actionFeatures"], 512) for candidate in raw["candidates"]],
            "margins": margins, "target": best.astype(float) / best.sum()}


def evaluate(params, scenarios):
    rows = []
    for item in scenarios:
        prediction = training.forward(params, item["state"], item["actions"])
        probabilities, logp = prediction["probabilities"], prediction["logp"]
        margins, target = item["margins"], item["target"]
        rows.append({"id": item["raw"]["id"], "seed": item["raw"]["seed"],
                     "bestMass": float(probabilities[target > 0].sum()),
                     "expectedRegret": float(margins.max() - probabilities @ margins),
                     "greedyRegret": float(margins.max() - margins[np.argmax(probabilities)]),
                     "crossEntropy": -float(target @ logp),
                     "normalizedEntropy": -float(probabilities @ logp) / math.log(len(probabilities)) if len(probabilities) > 1 else 1.,
                     "logitRange": float(np.ptp(prediction["logits"])),
                     "probabilities": probabilities.tolist()})
    keys = ["bestMass", "expectedRegret", "greedyRegret", "crossEntropy", "normalizedEntropy", "logitRange"]
    return {"positions": len(rows), **{key: float(np.mean([row[key] for row in rows])) if rows else None for key in keys}, "rows": rows}


def context_results(params, prepared, pairs):
    by_id = {item["raw"]["id"]: item for item in prepared}
    rows = []
    for pair in pairs:
        # Fixture producer writes explicit scenario IDs and candidate indices.
        ids = pair.get("scenarioIds", [pair.get("firstId"), pair.get("secondId")])
        indices = pair.get("candidateIndices")
        if not indices or any(identity not in by_id for identity in ids):
            continue
        correct = []
        for identity, selected in zip(ids, indices):
            item = by_id[identity]
            probability = training.forward(params, item["state"], item["actions"])["probabilities"]
            a, b = selected
            correct.append(bool((probability[a] - probability[b]) * (item["margins"][a] - item["margins"][b]) > 0))
        rows.append({"scenarioIds": ids, "split": by_id[ids[0]]["raw"]["split"],
                     "correctInBothContexts": all(correct), "correct": correct})
    return {"pairs": len(rows), "correctBoth": sum(row["correctInBothContexts"] for row in rows),
            "bySplit": {split: {"pairs": sum(row["split"] == split for row in rows),
                                 "correctBoth": sum(row["split"] == split and row["correctInBothContexts"] for row in rows)}
                        for split in ("train", "validation")}, "rows": rows}


def fit(model, prepared, epochs, learning_rate, pairs):
    params = training.load_params(model)
    train = [item for item in prepared if item["raw"]["split"] == "train"]
    valid = [item for item in prepared if item["raw"]["split"] == "validation"]
    assert train, "A supervised fit requires training positions"
    moments = {key: np.zeros_like(value) for key, value in params.items()}
    variances = {key: np.zeros_like(value) for key, value in params.items()}
    history = []
    for epoch in range(epochs + 1):
        if epoch == 0 or epoch == epochs or epoch % 25 == 0:
            tr, va = evaluate(params, train), evaluate(params, valid)
            history.append({"epoch": epoch, "train": {k: v for k, v in tr.items() if k != "rows"},
                            "validation": {k: v for k, v in va.items() if k != "rows"}})
        if epoch == epochs:
            break
        gradients = {key: np.zeros_like(value) for key, value in params.items()}
        for item in train:
            grads, _, _ = training.distribution_gradient(params, item["state"], item["actions"], item["target"])
            for key in gradients:
                gradients[key] += grads[key] / len(train)
        norm = float(np.sqrt(sum(np.sum(value * value) for value in gradients.values())))
        scale = min(1., 1. / max(norm, 1e-15))
        updated = {}
        for key, value in params.items():
            gradient = gradients[key] * scale
            moments[key] = .9 * moments[key] + .1 * gradient
            variances[key] = .999 * variances[key] + .001 * gradient**2
            updated[key] = value - learning_rate * (moments[key] / (1 - .9**(epoch + 1))) / (
                np.sqrt(variances[key] / (1 - .999**(epoch + 1))) + 1e-8)
        params = training.copy_parameters(params, updated)
    return params, {"history": history, "train": evaluate(params, train), "validation": evaluate(params, valid),
                    "context": context_results(params, prepared, pairs)}


def prepare_context_probe(prepared, pairs):
    by_id = {item["raw"]["id"]: item["raw"] for item in prepared}
    scenarios, reduced_pairs = [], []
    for pair in pairs:
        ids, indices = pair["scenarioIds"], pair["candidateIndices"]
        selected = []
        for identity, selection in zip(ids, indices):
            original = by_id[identity]
            candidates = [original["candidates"][index] for index in selection]
            assert len(candidates) == 2 and candidates[0]["margin"] != candidates[1]["margin"]
            selected.append(candidates)
            scenarios.append(prepare({**original, "candidates": candidates,
                                      "bestMargin": max(c["margin"] for c in candidates)}))
        for first, second in zip(selected[0], selected[1]):
            assert first["prefix"] == second["prefix"]
            assert first["actionFeatures"] == second["actionFeatures"]
        assert (selected[0][0]["margin"] - selected[0][1]["margin"]) * (selected[1][0]["margin"] - selected[1][1]["margin"]) < 0
        reduced_pairs.append({**pair, "candidateIndices": [[0, 1], [0, 1]]})
    return scenarios, reduced_pairs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=pathlib.Path)
    parser.add_argument("initial_model", type=pathlib.Path)
    parser.add_argument("output", type=pathlib.Path)
    parser.add_argument("--epochs", type=int, default=300)
    parser.add_argument("--learning-rate", type=float, default=.01)
    parser.add_argument("--score-scale", type=float, default=8.)
    args = parser.parse_args()
    fixture_bytes, model_bytes = args.fixtures.read_bytes(), args.initial_model.read_bytes()
    fixture = json.loads(fixture_bytes)
    assert fixture["schemaVersion"] == 1
    prepared = [prepare(item) for item in fixture["scenarios"]]
    train_seeds = {item["raw"]["seed"] for item in prepared if item["raw"]["split"] == "train"}
    valid_seeds = {item["raw"]["seed"] for item in prepared if item["raw"]["split"] == "validation"}
    assert train_seeds and valid_seeds and not train_seeds & valid_seeds
    assert args.epochs > 0 and args.learning_rate > 0 and args.score_scale > 0
    args.output.mkdir(parents=True, exist_ok=True)
    original = json.loads(model_bytes)
    context_scenarios, context_pairs = prepare_context_probe(prepared, fixture.get("contextPairs", []))
    results = []
    for version, head in [(1, "additive-relu"), (2, "bilinear-tanh")]:
        model = {**original, "policyVersion": version, "head": head, "scoreScale": args.score_scale,
                 "purpose": "diagnostic-supervised-fit-only", "battleValidated": False}
        params, result = fit(model, prepared, args.epochs, args.learning_rate, fixture.get("contextPairs", []))
        # The full-pool best-action task does not supervise the relative order
        # of two suboptimal candidates. Give reversal pairs a separate binary
        # task instead of misreporting unsupervised pair order as fit failure.
        if any(item["raw"]["split"] == "train" for item in context_scenarios):
            _, context_fit = fit(model, context_scenarios, args.epochs, args.learning_rate, context_pairs)
            result["contextProbe"] = {"scope": "Separate binary supervised task on identical action pairs in different public contexts",
                                      **context_fit}
        else:
            result["contextProbeUnavailable"] = "No training context reversals; no binary fit performed"
        result.update({"policyVersion": version, "head": head, "scoreScale": args.score_scale,
                       "epochs": args.epochs, "learningRate": args.learning_rate})
        results.append(result)
        trained = {**model, **{key: value.tolist() for key, value in params.items()}}
        training.write_json(args.output / f"{head}-diagnostic-model.json", trained)
        print(json.dumps({"head": head, "train": result["history"][-1]["train"],
                          "validation": result["history"][-1]["validation"],
                          "supervisedContext": result.get("contextProbe", {}).get("context")}))
    report = {"scope": "Diagnostic supervised fit on exact C++ terminal labels; not on-policy actor training or playing-strength evaluation",
              "fixtureSha256": hashlib.sha256(fixture_bytes).hexdigest(), "initialModelSha256": hashlib.sha256(model_bytes).hexdigest(),
              "fixtureSelection": fixture["selection"],
              "sourceSha256": {name: hashlib.sha256(pathlib.Path(__file__).with_name(name).read_bytes()).hexdigest()
                               for name in ("probe-policy-learning.py", "train-policy.py")},
              "selection": "Report fixed final epoch; validation never selects epochs, labels or seeds", "results": results}
    training.write_json(args.output / "learning-probe.json", report)
    for name in ("probe-policy-learning.py", "train-policy.py"):
        (args.output / name).write_bytes(pathlib.Path(__file__).with_name(name).read_bytes())
    rows = []
    context_rows = []
    for result in results:
        for split in ("train", "validation"):
            start, end = result["history"][0][split], result["history"][-1][split]
            rows.append(f'<tr><td>{result["head"]}</td><td>{split}</td><td>{start["expectedRegret"]:.3f} → {end["expectedRegret"]:.3f}</td><td>{start["bestMass"]:.3%} → {end["bestMass"]:.3%}</td><td>{end["greedyRegret"]:.3f}</td></tr>')
        if "contextProbe" in result:
            for split in ("train", "validation"):
                end = result["contextProbe"][split]
                count = result["contextProbe"]["context"]["bySplit"][split]
                mass = f'{end["bestMass"]:.3%}' if end["positions"] else "无样本"
                regret = f'{end["expectedRegret"]:.3f}' if end["positions"] else "无样本"
                context_rows.append(f'<tr><td>{result["head"]}</td><td>{split}</td><td>{mass}</td><td>{regret}</td><td>{count["correctBoth"]} / {count["pairs"]}</td></tr>')
    context_description = ("两状态仅一个公开资源字段不同。" if fixture["selection"].get("singleFieldContext") else
                           "每个派生状态相对原存档只修改一个资源字段，但一组的两个状态之间涉及两个字段。")
    html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>策略可学习性诊断</title><style>body{font:16px/1.7 system-ui;max-width:1050px;margin:30px auto;padding:20px}table{border-collapse:collapse;width:100%}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:right}td:first-child{text-align:left}</style><h1>策略可学习性诊断</h1><p>固定候选来自真实存档末手及公开资源变体，由 C++ 沿无随机揭示的合法链走至实际终局，标签为实际终局分差。这里有意重复拟合，用于检查表达能力，诊断权重不进入自弈训练。验证种子独立，固定最终轮数，不按验证成绩挑模型。</p><p><a href="learning-probe.json">原始指标、逐局面概率与训练过程</a></p><h2>全部候选最优选择任务</h2><table><tr><th>策略头</th><th>数据</th><th>期望失分（分）</th><th>最优候选概率总和</th><th>贪心失分</th></tr>'+''.join(rows)+'</table><h2>独立两候选上下文反转任务</h2><p>直接监督同两条走法在不同公开状态下的优劣；这与全部候选最优选择任务分开训练。'+context_description+'</p><table><tr><th>策略头</th><th>数据</th><th>正确候选概率</th><th>期望失分（分）</th><th>两状态排序均正确的组数</th></tr>'+''.join(context_rows)+'</table></html>'
    (args.output / "index.html").write_text(html)


if __name__ == "__main__":
    main()
