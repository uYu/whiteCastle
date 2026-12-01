"""Compare root probability mass only at each paired game's identical opening.

This audit reads already sampled decisions; it runs no extra games or inference.
It does not pair the later states after the action trajectories have diverged.
"""
import gzip
import hashlib
import json
import math
import pathlib


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    raw = path.read_bytes()
    return json.loads(gzip.decompress(raw) if path.suffix == ".gz" else raw)


def key(action):
    return json.dumps(action, sort_keys=True, separators=(",", ":"))


def total_variation(first, second):
    return sum(abs(first[root] - second[root]) for root in first) / 2.


def summarize(record, exponential_shift):
    result = {}
    for candidate in record["candidates"]:
        action = candidate["prefix"][0]
        root = key(action)
        row = result.setdefault(root, {"action": action, "count": 0, "probabilityMass": 0., "expSum": 0., "logits": []})
        row["count"] += 1
        row["probabilityMass"] += candidate["probability"]
        row["expSum"] += math.exp(candidate["logit"] / record["softmaxTemperature"] - exponential_shift)
        row["logits"].append(candidate["logit"])
    assert math.isclose(sum(row["probabilityMass"] for row in result.values()), 1., abs_tol=1e-12)
    assert len(result) == record["legalRootCount"] == record["representedRootCount"]
    for row in result.values():
        row["uniformCandidateMass"] = row["count"] / len(record["candidates"])
        row["meanExpShiftedLogit"] = row.pop("expSum") / row["count"]
        logits = row.pop("logits")
        row["minLogit"], row["maxLogit"] = min(logits), max(logits)
    return result


def main():
    output = pathlib.Path(__file__).resolve().parent
    root = output.parent
    protocol = read(root / "protocol.json")
    initial_control = root / "control/initial/policy-model.json"
    initial_treatment = root / "candidate/initial/policy-model.json"
    assert sha(initial_control) == sha(initial_treatment)
    rows, source_hashes = [], {}
    for seed in protocol["training"]["seeds"]:
        sources = [root / arm / "selfplay/generation-0001/data" / f"game-{seed}.json.gz" for arm in ("control", "candidate")]
        games = list(map(read, sources))
        for path in sources:
            source_hashes[str(path.relative_to(root))] = sha(path)
        assert games[0]["config"] == games[1]["config"]
        before, after = [game["records"][0] for game in games]
        for field in ("seed", "step", "actor", "phase", "stateHash", "stateFeatures", "inputModelSha256",
                      "policyRngBefore", "policyRngAfter", "unitRandom", "softmaxTemperature"):
            assert before[field] == after[field], (seed, field)
        assert before["step"] == 0 and before["seed"] == seed
        assert before["inputModelSha256"] == sha(initial_control)
        shift = max(candidate["logit"] / before["softmaxTemperature"] for record in (before, after) for candidate in record["candidates"])
        control, treatment = summarize(before, shift), summarize(after, shift)
        assert control.keys() == treatment.keys()
        control_mass = {action: row["probabilityMass"] for action, row in control.items()}
        treatment_mass = {action: row["probabilityMass"] for action, row in treatment.items()}
        uniform_control = {action: row["uniformCandidateMass"] for action, row in control.items()}
        uniform_treatment = {action: row["uniformCandidateMass"] for action, row in treatment.items()}
        # Hold each root's old mean exp(logit/T) fixed while changing only its
        # multiplicity. The residual also includes the representative's score.
        count_only = {action: treatment[action]["count"] * control[action]["meanExpShiftedLogit"] for action in control}
        normalizer = sum(count_only.values())
        count_only = {action: mass / normalizer for action, mass in count_only.items()}
        selected_before = before["candidates"][before["chosenIndex"]]
        selected_after = after["candidates"][after["chosenIndex"]]
        roots = [{"action": control[action]["action"], "control": control[action], "candidate": treatment[action],
                  "probabilityMassChangeCandidateMinusControl": treatment_mass[action] - control_mass[action],
                  "countOnlyCounterfactualProbabilityMass": count_only[action]} for action in control]
        max_change = max(roots, key=lambda row: abs(row["probabilityMassChangeCandidateMinusControl"]))
        rows.append({"seed": seed, "step": 0, "phase": before["phase"], "stateHash": before["stateHash"],
                     "identicalStateFeatures": True, "identicalPolicyRandomUniform": before["unitRandom"],
                     "controlCandidateCount": len(before["candidates"]), "candidateCandidateCount": len(after["candidates"]),
                     "legalRootCount": len(roots), "rootProbabilityTotalVariation": total_variation(control_mass, treatment_mass),
                     "rootUniformMultiplicityTotalVariation": total_variation(uniform_control, uniform_treatment),
                     "rootProbabilityVsUniformMultiplicityTV": {"control": total_variation(control_mass, uniform_control),
                                                               "candidate": total_variation(treatment_mass, uniform_treatment)},
                     "countOnlyCounterfactualRootTVFromControl": total_variation(control_mass, count_only),
                     "representativeLogitResidualTVFromCountOnlyCounterfactual": total_variation(count_only, treatment_mass),
                     "maxSingleRootAbsoluteProbabilityChange": abs(max_change["probabilityMassChangeCandidateMinusControl"]),
                     "maxChangeRoot": max_change["action"],
                     "sampledRoots": {"control": selected_before["prefix"][0], "candidate": selected_after["prefix"][0]},
                     "sameSampledRoot": selected_before["prefix"][0] == selected_after["prefix"][0],
                     "sameSampledFullPrefix": selected_before["prefix"] == selected_after["prefix"], "roots": roots})
    result = {"scope": "Same-state opening root mass audit of already sampled control/candidate decisions; no additional games",
              "initialModelJsonSha256": sha(initial_control), "protocolSha256": sha(root / "protocol.json"),
              "analysisSourceSha256": sha(pathlib.Path(__file__)), "sourceGameSha256": source_hashes,
              "openingDecisionsCompared": len(rows), "allAtStepZero": True, "allInputsAndRandomUniformsIdentical": True,
              "summary": {"meanRootProbabilityTotalVariation": sum(row["rootProbabilityTotalVariation"] for row in rows) / len(rows),
                          "meanRootUniformMultiplicityTotalVariation": sum(row["rootUniformMultiplicityTotalVariation"] for row in rows) / len(rows),
                          "meanRepresentativeLogitResidualTV": sum(row["representativeLogitResidualTVFromCountOnlyCounterfactual"] for row in rows) / len(rows),
                          "maxSingleRootAbsoluteProbabilityChange": max(row["maxSingleRootAbsoluteProbabilityChange"] for row in rows),
                          "differentSampledRoots": sum(not row["sameSampledRoot"] for row in rows),
                          "differentSampledFullPrefixes": sum(not row["sameSampledFullPrefix"] for row in rows)},
              "perSeed": rows,
              "interpretation": ["Identical input weights and state do not keep root probability fixed when candidate multiplicity and retained prefixes change the softmax denominator",
                                 "The count-only counterfactual fixes old per-root mean exp(logit/T); residual TV isolates the remaining representative-score effect for these openings",
                                 "A shared uniform samples the ordered candidate list, not an aggregated root CDF; changes in candidate ordering can also change the sampled root",
                                 "Later decisions on diverged trajectories are not paired as the same state; no route- or profession-specific tactical conclusion is drawn"]}
    path = output / "opening-root-distribution.json"
    path.write_text(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n")
    print(json.dumps({"output": str(path), **result["summary"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
