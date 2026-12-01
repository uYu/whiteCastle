"""Fixed-protocol generalization diagnostics; these weights never enter self-play."""
import argparse
import hashlib
import importlib.util
import json
import pathlib

SPEC = importlib.util.spec_from_file_location("policy_probe", pathlib.Path(__file__).with_name("probe-policy-learning.py"))
probe = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(probe)
training = probe.training


def sha(data):
    return hashlib.sha256(data).hexdigest()


def compact(evaluation):
    return {key: value for key, value in evaluation.items() if key != "rows"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=pathlib.Path)
    parser.add_argument("original_fixtures", type=pathlib.Path)
    parser.add_argument("initial_model", type=pathlib.Path)
    parser.add_argument("output", type=pathlib.Path)
    parser.add_argument("--actor-run", type=pathlib.Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    source_bytes = {"fixtures": args.fixtures.read_bytes(), "originalFixtures": args.original_fixtures.read_bytes(),
                    "initialModel": args.initial_model.read_bytes()}
    fixture, original, initial = [json.loads(source_bytes[key]) for key in ("fixtures", "originalFixtures", "initialModel")]
    scenarios = fixture["scenarios"]
    assert all(not item.get("statePatch") for item in scenarios), "Natural replay positions only"
    assert len({item["seed"] for item in scenarios}) == len(scenarios), "One last-turn position per source seed"
    by_seed = {item["seed"]: item for item in scenarios}
    old_train = set(original["selection"]["selectedSeeds"]["train"])
    old_valid = set(original["selection"]["selectedSeeds"]["validation"])
    assert len(old_train) == 24 and len(old_valid) == 12 and not old_train & old_valid
    train = {item["seed"] for item in scenarios if item["split"] == "train"}
    valid = {item["seed"] for item in scenarios if item["split"] == "validation"}
    ood = {item["seed"] for item in scenarios if item["split"] == "ood"}
    assert old_train <= train and old_valid <= valid
    assert not (train & valid or train & ood or valid & ood)
    assert train | valid == set(range(4500000, 4500100))
    assert ood == set(range(4600000, 4600010))
    assert all(seed % 3 != 2 for seed in train) and all(seed % 3 == 2 for seed in valid)
    # Original 24/12 natural positions must be identical, apart from IDs and
    # archive-relative replay references. No new label-driven candidate filter.
    for item in original["scenarios"]:
        if item.get("statePatch"):
            continue
        current = by_seed[item["seed"]]
        for key in ("step", "actor", "stateHash", "stateFeatures", "candidates", "bestMargin", "replaySha256"):
            assert current[key] == item[key], f"Changed original input/label: {item['seed']} {key}"
    protocol = {"purpose": "diagnostic-supervised-fit-only", "fixtureSha256": sha(source_bytes["fixtures"]),
                "initialModelSha256": sha(source_bytes["initialModel"]),
                "cohorts": {"smallTrain": sorted(old_train), "expandedTrain": sorted(train),
                            "originalValidation": sorted(old_valid), "newValidation": sorted(valid - old_valid),
                            "allValidation": sorted(valid), "ood": sorted(ood)},
                "epochs": 300, "learningRate": .01, "scoreScale": 8.,
                "headOrder": ["additive-relu", "bilinear-tanh"], "trainOrder": ["small24", "expanded67"],
                "selection": "Fixed final epoch, no validation/OOD model or epoch selection; same initialization and Adam steps; expanded run uses more labels and compute",
                "label": "Exact C++ terminal margin on retained chance-free candidate chains; not playing strength",
                "actorInitialization": "Diagnostic fitted weights never enter actor training"}
    training.write_json(args.output / "protocol.json", protocol)
    for filename in ("probe-policy-generalization.py", "probe-policy-learning.py", "train-policy.py"):
        (args.output / filename).write_bytes(pathlib.Path(__file__).with_name(filename).read_bytes())
    prepared = {item["seed"]: probe.prepare(item) for item in scenarios}
    cohorts = {key: [prepared[seed] for seed in seeds] for key, seeds in protocol["cohorts"].items()}
    results = []
    for version, head in ((1, "additive-relu"), (2, "bilinear-tanh")):
        for size, selected_train in (("small24", old_train), ("expanded67", train)):
            model = {**initial, "policyVersion": version, "head": head, "scoreScale": protocol["scoreScale"],
                     "purpose": "diagnostic-supervised-fit-only", "battleValidated": False}
            # fit() sees only training positions plus the common validation
            # group. OOD labels are never passed into its optimization loop.
            fitting = [prepared[seed] for seed in sorted(selected_train | valid)]
            params, fit_result = probe.fit(model, fitting, protocol["epochs"], protocol["learningRate"], [])
            initial_params = training.load_params(model)
            evaluations = {key: probe.evaluate(params, values) for key, values in cohorts.items()}
            initial_evaluations = {key: compact(probe.evaluate(initial_params, values)) for key, values in cohorts.items()}
            row = {"head": head, "trainSize": size, "trainingSeeds": sorted(selected_train),
                   "initial": initial_evaluations, "evaluations": evaluations, "history": fit_result["history"]}
            results.append(row)
            trained = {**model, **{key: value.tolist() for key, value in params.items()}}
            training.write_json(args.output / f"{head}-{size}-diagnostic-model.json", trained)
            print(json.dumps({"head": head, "trainSize": size, "evaluations": {key: compact(value) for key, value in evaluations.items()}}, allow_nan=False), flush=True)
    actor = []
    if args.actor_run:
        status = json.loads((args.actor_run / "status.json").read_bytes())
        assert status["status"] == "complete"
        folders = [args.actor_run / "initial"] + [args.actor_run / "checkpoints" / f"generation-{i:04d}" for i in range(1, status["completedBatches"] + 1)]
        for generation, folder in enumerate(folders):
            raw = (folder / "policy-model.json").read_bytes()
            params = training.load_params(json.loads(raw))
            actor.append({"generation": generation, "policyModelSha256": sha(raw),
                          "evaluations": {key: probe.evaluate(params, cohorts[key]) for key in ("originalValidation", "newValidation", "allValidation", "ood")}})
    report = {"protocol": protocol,
              "actorDiagnosticLimitations": "OOD10 is held out only from supervised diagnostic fitting. It is training-source data for actual actor generations 1-3, not held-out actor generalization. Historical validation33 never enters the actor updates.",
              "sourceSha256": {filename: sha((args.output / filename).read_bytes()) for filename in
              ("probe-policy-generalization.py", "probe-policy-learning.py", "train-policy.py")}, "fits": results, "actorTerminalDiagnostics": actor}
    # Strict JSON also covers empty cohort metrics, which must be null.
    json.dumps(report, allow_nan=False)
    training.write_json(args.output / "generalization.json", report)
    rows = []
    for result in results:
        for cohort in ("smallTrain" if result["trainSize"] == "small24" else "expandedTrain", "originalValidation", "newValidation", "allValidation", "ood"):
            start, end = result["initial"][cohort], result["evaluations"][cohort]
            rows.append(f'<tr><td>{result["head"]}</td><td>{result["trainSize"]}</td><td>{cohort} ({end["positions"]})</td><td>{start["expectedRegret"]:.3f} → {end["expectedRegret"]:.3f}</td><td>{end["bestMass"]:.2%}</td><td>{end["greedyRegret"]:.3f}</td></tr>')
    actor_rows = []
    for checkpoint in actor:
        for cohort in ("allValidation", "ood"):
            end = checkpoint["evaluations"][cohort]
            label = "监督拟合 OOD；actor 训练来源" if cohort == "ood" else "actor 未训练的历史验证"
            actor_rows.append(f'<tr><td>{checkpoint["generation"]}</td><td>{label} ({end["positions"]})</td><td>{end["expectedRegret"]:.3f}</td><td>{end["bestMass"]:.2%}</td><td>{end["normalizedEntropy"]:.6f}</td></tr>')
    html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>扩大自然局面的泛化诊断</title><style>body{font:16px/1.7 system-ui;max-width:1200px;margin:25px auto;padding:20px}table{border-collapse:collapse;width:100%}td,th{padding:7px;text-align:right;border-bottom:1px solid #ddd}td:first-child{text-align:left}</style><h1>扩大自然局面的泛化诊断</h1><p>固定原始 100 个自然末手：67 训练、33 验证。另取新自弈首十局的末手全部作为 OOD，不参与拟合。比较原 24 训练种子与扩大 67 训练种子，在相同初始化、超参数及 300 轮下的结果；扩大数据使用更多标签和计算。全部固定最终轮，不按验证或 OOD 挑模型。标签仅代表保留的无随机揭示候选链的 C++ 真终局分差，不是棋力评测。所有拟合权重仅诊断，不进入自弈。</p><p><a href="protocol.json">固定协议</a> · <a href="generalization.json">逐局面概率、全部过程及指标</a></p><table><tr><th>策略头</th><th>训练组</th><th>评估组</th><th>期望失分 初始→最终</th><th>最优候选概率</th><th>贪心失分</th></tr>'+''.join(rows)+'</table><h2>实际 actor 检查点在同一终局集上的概率</h2><p>这些是终局离线诊断，不是重新拟合或完整对局评测。</p><table><tr><th>更新代数</th><th>评估组</th><th>期望失分</th><th>最优候选概率</th><th>归一化熵</th></tr>'+''.join(actor_rows)+'</table></html>'
    (args.output / "index.html").write_text(html)


if __name__ == "__main__":
    main()
