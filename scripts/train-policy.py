"""One on-policy REINFORCE update from C++ sparse policy decisions.

Only C++ defines states, legal candidates, action features and terminal scores.
The complete frozen batch contributes one gradient before any parameter update.
"""
import gzip
import hashlib
import json
import math
import pathlib
import sys

import numpy as np

ARCHITECTURE = [4096, 512, 16, 1]
PARAMETER_SHAPES = {"ws": (4096, 16), "wa": (512, 16), "b1": (16,), "w2": (16,), "b2": ()}
SPLIT_SALT = "white-castle-value-split-v1:"
RESERVED_KEYS = ("diagnosticSeeds", "evaluationSeeds", "confirmationSeeds")
PROBABILITY_POLICIES = ("flat-v1", "root-mean-exp-v1")


class PolicyParameters(dict):
    """Trainable arrays with fixed scorer metadata kept outside the gradient."""
    def __init__(self, values, policy_version=1, score_scale=1.):
        super().__init__(values)
        self.policy_version = policy_version
        self.score_scale = score_scale


def copy_parameters(params, values=None):
    return PolicyParameters(params if values is None else values,
                            getattr(params, "policy_version", 1), getattr(params, "score_scale", 1.))


def sha256(raw):
    return hashlib.sha256(raw).hexdigest()


def encoded(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()


def write_json(path, value):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_bytes(encoded(value))
    temporary.replace(path)


def load_params(model):
    version = model.get("policyVersion")
    if model.get("architecture") != ARCHITECTURE or model.get("featureVersion") != 3 or isinstance(version, bool) or version not in (1, 2):
        raise ValueError("Expected C++ policyVersion 1 or 2, featureVersion 3, architecture [4096,512,16,1]")
    score_scale = model.get("scoreScale", None if version == 2 else 1.)
    if version == 2 and (model.get("head") != "bilinear-tanh" or isinstance(score_scale, bool)
                         or not isinstance(score_scale, (int, float)) or not math.isfinite(score_scale) or score_scale <= 0):
        raise ValueError("Policy version 2 requires head bilinear-tanh and a positive finite scoreScale")
    params = PolicyParameters({}, version, score_scale if version == 2 else 1.)
    for key, shape in PARAMETER_SHAPES.items():
        value = np.asarray(model[key], dtype="float64")
        if value.shape != shape or not np.isfinite(value).all():
            raise ValueError(f"Invalid policy parameter {key}")
        params[key] = value
    return params


def sparse(pairs, dimension):
    if not isinstance(pairs, list):
        raise ValueError("C++ sparse features must be an array of [index,value] pairs")
    indices, values = [], []
    for pair in pairs:
        if not isinstance(pair, list) or len(pair) != 2:
            raise ValueError("Malformed C++ sparse feature pair")
        index, value = pair
        if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < dimension:
            raise ValueError(f"Sparse index outside C++ feature dimensions: {index!r}")
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError("Non-finite C++ sparse feature value")
        indices.append(index)
        values.append(value)
    if len(indices) != len(set(indices)):
        raise ValueError("C++ sparse feature indices must be unique")
    return np.asarray(indices, dtype=np.intp), np.asarray(values, dtype="float64")


def candidate_root_groups(candidates):
    """Group recorded C++ first-action JSON; this does not define legal actions."""
    keys, mapping, groups = [], {}, []
    for candidate in candidates:
        prefix = candidate.get("prefix")
        if not isinstance(prefix, list) or not prefix or not isinstance(prefix[0], dict) or not prefix[0]:
            raise ValueError("Root probability policy requires every recorded candidate prefix[0]")
        try:
            key = json.dumps(prefix[0], sort_keys=True, separators=(",", ":"), allow_nan=False)
        except (TypeError, ValueError) as error:
            raise ValueError("Malformed recorded first-action JSON") from error
        if key not in mapping:
            mapping[key] = len(keys)
            keys.append(key)
        groups.append(mapping[key])
    groups = np.asarray(groups, dtype=np.intp)
    sizes = np.bincount(groups)
    return sizes[groups], groups


def forward(params, state_features, action_features, temperature=1., root_counts=None):
    if not math.isfinite(temperature) or temperature <= 0:
        raise ValueError("Invalid behavior softmax temperature")
    si, sv = state_features
    shared = sv @ params["ws"][si] + params["b1"]
    if getattr(params, "policy_version", 1) == 2:
        state_hidden = np.tanh(shared)
        action_pre = np.asarray([av @ params["wa"][ai] for ai, av in action_features])
        action_hidden = np.tanh(action_pre)
        hidden = state_hidden * action_hidden
        logits = (params.score_scale / math.sqrt(params["w2"].size)) * (hidden @ params["w2"]) + params["b2"]
        intermediates = {"stateHidden": state_hidden, "actionHidden": action_hidden, "actionPre": action_pre}
    else:
        pre = np.asarray([shared + av @ params["wa"][ai] for ai, av in action_features])
        hidden = np.maximum(pre, 0)
        logits = hidden @ params["w2"] + params["b2"]
        intermediates = {"pre": pre}
    scaled = logits / temperature
    if root_counts is not None:
        counts = np.asarray(root_counts, dtype="float64")
        if counts.shape != logits.shape or not np.isfinite(counts).all() or np.any(counts < 1) or np.any(counts > len(logits)) or np.any(counts != np.floor(counts)):
            raise ValueError("Invalid per-candidate recorded root counts")
        sizes, frequencies = np.unique(counts, return_counts=True)
        if any(frequency % int(size) for size, frequency in zip(sizes, frequencies)):
            raise ValueError("Per-candidate root counts do not describe complete groups")
        scaled -= np.log(counts)
    shifted = scaled - np.max(scaled)
    logp = shifted - np.log(np.exp(shifted).sum())
    return {**intermediates, "hidden": hidden, "logits": logits, "logp": logp, "probabilities": np.exp(logp)}


def behavior_metrics(prediction):
    probabilities, logp = prediction["probabilities"], prediction["logp"]
    entropy = -float(probabilities @ logp)
    maximum_entropy = math.log(len(probabilities))
    return {"entropy": entropy,
            "normalizedEntropy": entropy / maximum_entropy if maximum_entropy else 1.,
            "maxProbUniformRatio": float(probabilities.max()) * len(probabilities),
            "klCurrentToUniform": max(0., maximum_entropy - entropy)}


def root_behavior_metrics(prediction, root_groups):
    if root_groups is None:
        return None
    probabilities = np.bincount(root_groups, weights=prediction["probabilities"])
    positive = probabilities > 0
    entropy = -float(probabilities[positive] @ np.log(probabilities[positive]))
    maximum_entropy = math.log(len(probabilities))
    return {"rootEntropy": entropy,
            "rootNormalizedEntropy": entropy / maximum_entropy if maximum_entropy else 1.,
            "rootMaxProbUniformRatio": float(probabilities.max()) * len(probabilities),
            "rootKLCurrentToUniform": max(0., maximum_entropy - entropy)}


def backward(params, state, actions, prediction, logit_gradient):
    """Differentiate unscaled scorer logits, shared by actor and diagnostic probes."""
    grads = {key: np.zeros_like(value) for key, value in params.items()}
    grads["b2"] = np.asarray(logit_gradient.sum())
    if getattr(params, "policy_version", 1) == 2:
        factor = params.score_scale / math.sqrt(params["w2"].size)
        grads["w2"] = factor * (prediction["hidden"].T @ logit_gradient)
        state_hidden, action_hidden = prediction["stateHidden"], prediction["actionHidden"]
        shared_gradient = factor * logit_gradient[:, None] * params["w2"]
        grads["b1"] = ((shared_gradient * action_hidden).sum(0)) * (1. - state_hidden**2)
        action_gradients = shared_gradient * state_hidden * (1. - action_hidden**2)
    else:
        grads["w2"] = prediction["hidden"].T @ logit_gradient
        action_gradients = logit_gradient[:, None] * params["w2"] * (prediction["pre"] > 0)
        grads["b1"] = action_gradients.sum(0)
    si, sv = state
    grads["ws"][si] += sv[:, None] * grads["b1"]
    for (ai, av), gradient in zip(actions, action_gradients):
        grads["wa"][ai] += av[:, None] * gradient
    return grads


def distribution_gradient(params, state, actions, target_probabilities, temperature=1., root_counts=None):
    """Cross-entropy diagnostic only; terminal actor rewards are unchanged."""
    prediction = forward(params, state, actions, temperature, root_counts)
    target = np.asarray(target_probabilities, dtype="float64")
    if target.shape != prediction["probabilities"].shape or not np.isfinite(target).all() or np.any(target < 0) or not math.isclose(float(target.sum()), 1., abs_tol=1e-9):
        raise ValueError("Diagnostic target must be a finite candidate probability distribution")
    grads = backward(params, state, actions, prediction, (prediction["probabilities"] - target) / temperature)
    loss = -float(target @ prediction["logp"])
    return grads, {**behavior_metrics(prediction), "loss": loss, "crossEntropy": loss}, prediction


def decision_gradient(params, state, actions, selected, advantage, entropy_coefficient, temperature=1., root_counts=None):
    prediction = forward(params, state, actions, temperature, root_counts)
    probabilities, logp = prediction["probabilities"], prediction["logp"]
    entropy = -float(probabilities @ logp)
    logit_gradient = advantage * probabilities.copy()
    logit_gradient[selected] -= advantage
    logit_gradient += entropy_coefficient * probabilities * (logp + entropy)
    grads = backward(params, state, actions, prediction, logit_gradient / temperature)
    policy_loss = -advantage * float(logp[selected])
    return grads, {**behavior_metrics(prediction), "policyLoss": policy_loss,
                   "loss": policy_loss - entropy_coefficient * entropy,
                   "chosenProbability": float(probabilities[selected])}, prediction


def environment_split(game, manifest):
    seed = game["seed"]
    if isinstance(seed, bool) or not isinstance(seed, int) or abs(seed) > 2**53 - 1:
        raise ValueError("Invalid environment seed")
    policy = dict(manifest.get("dataSplit", {}))
    for key in ("validationSeeds", "trainSeeds", "seedSplits", *RESERVED_KEYS):
        if key in manifest:
            if key in policy and policy[key] != manifest[key]:
                raise ValueError(f"Conflicting split declaration {key}")
            policy[key] = manifest[key]
    if policy.get("salt", SPLIT_SALT) != SPLIT_SALT:
        raise ValueError("Policy split salt must match the frozen sampling plan")
    if any(seed in policy.get(key, []) for key in RESERVED_KEYS) or game.get("purpose") in ("diagnostic", "evaluation", "eval", "confirmation", "confirm"):
        raise ValueError(f"Reserved evaluation/diagnostic/confirmation seed {seed} cannot enter training")
    train, valid = policy.get("trainSeeds", []), policy.get("validationSeeds")
    if set(train) & set(valid or []):
        raise ValueError("A seed cannot be both train and validation")
    split = ("validation" if seed in valid else "train") if valid is not None else (
        "validation" if int(sha256((SPLIT_SALT + str(seed)).encode())[:8], 16) % 5 == 0 else "train")
    if seed in train:
        split = "train"
    explicit = policy.get("seedSplits", {}).get(str(seed))
    if explicit is not None:
        if explicit not in ("train", "validation"):
            raise ValueError("Only train and validation are accepted policy data groups")
        if (seed in train and explicit != "train") or (valid is not None and (seed in valid) != (explicit == "validation")):
            raise ValueError(f"Conflicting explicit split for seed {seed}")
        split = explicit
    if game.get("dataSplit", split) != split:
        raise ValueError(f"Seed {seed} has a conflicting frozen dataSplit")
    return split


def read_batch(manifest, expected_model_hash, params):
    records, provenance = [], []
    probability_policy = manifest.get("probabilityPolicy", "flat-v1")
    if probability_policy not in PROBABILITY_POLICIES:
        raise ValueError("Unsupported frozen probabilityPolicy")
    groups = {}
    seen_files = set()
    for entry in manifest.get("games", []):
        path = pathlib.Path(entry["path"])
        raw = path.read_bytes()
        source_hash = sha256(raw)
        if entry.get("sha256") != source_hash:
            raise ValueError(f"Game hash mismatch or missing game sha256: {path}")
        if source_hash in seen_files:
            raise ValueError("Duplicate policy game file in batch")
        seen_files.add(source_hash)
        game = json.loads(gzip.decompress(raw) if path.suffix == ".gz" else raw)
        if game.get("probabilityPolicy", "flat-v1") != probability_policy:
            raise ValueError("Game probabilityPolicy disagrees with the frozen manifest")
        if game.get("sampling", {}).get("probabilityPolicy", "flat-v1") != probability_policy:
            raise ValueError("Sampling probabilityPolicy disagrees with the frozen manifest")
        if game.get("policyModelSha256") != expected_model_hash:
            raise ValueError("Game was not sampled by this frozen policy JSON model")
        core_hash = game.get("coreSha256", game.get("modelSha256"))
        if manifest.get("expectedCoreSha256") is not None and core_hash != manifest["expectedCoreSha256"]:
            raise ValueError("Game was not sampled by the frozen C++ policy core")
        split = environment_split(game, manifest)
        scores = game.get("scoreTotals", game.get("scores"))
        if not isinstance(scores, list) or len(scores) != 2 or any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) for value in scores):
            raise ValueError("Game needs both C++ terminal total scores")
        replay_hash = game.get("replaySha256")
        if entry.get("replaySha256") is not None and entry["replaySha256"] != replay_hash:
            raise ValueError("Manifest/game replay hash mismatch")
        if game.get("replay"):
            if not replay_hash or sha256(pathlib.Path(game["replay"]).read_bytes()) != replay_hash:
                raise ValueError("Persisted replay does not match its frozen trajectory hash")
        breakdown = game.get("breakdown")
        if breakdown is not None:
            for actor in range(2):
                heads = breakdown[actor]
                if isinstance(heads, dict):
                    heads = list(heads.values())
                if len(heads) != 7 or not math.isclose(sum(heads), scores[actor], abs_tol=1e-6):
                    raise ValueError("Seven C++ scoring heads disagree with terminal total")
        provenance.append({"path": str(path.resolve()), "sha256": source_hash, "seed": game["seed"],
                           "split": split, "replaySha256": replay_hash, "policyModelSha256": expected_model_hash,
                           "coreSha256": game.get("coreSha256", game.get("modelSha256")),
                           "batchPlanSha256": game.get("batchPlanSha256"), "scores": scores,
                           "breakdown": breakdown})
        decisions = game.get("records", [])
        if not decisions:
            raise ValueError("Policy game contains no recorded C++ decisions")
        for record in decisions:
            if record.get("probabilityPolicy", "flat-v1") != probability_policy:
                raise ValueError("Decision probabilityPolicy disagrees with the frozen manifest; explicit declaration required for root normalization")
            actor = record["actor"]
            if actor not in (0, 1) or isinstance(actor, bool) or not isinstance(actor, int):
                raise ValueError("Policy actor must be player 0 or 1")
            if record.get("inputModelSha256") != expected_model_hash:
                raise ValueError("Decision was not sampled by the frozen input policy")
            if record.get("coreSha256", core_hash) != core_hash:
                raise ValueError("Decision C++ core differs from its frozen game")
            if record.get("batchPlanSha256", game.get("batchPlanSha256")) != game.get("batchPlanSha256"):
                raise ValueError("Decision plan differs from its frozen game")
            if "seed" in record and record["seed"] != game["seed"]:
                raise ValueError("Decision seed does not match its replay")
            state = sparse(record["stateFeatures"], 4096)
            actions = [sparse(candidate["actionFeatures"], 512) for candidate in record["candidates"]]
            root_counts, root_groups = None, None
            if probability_policy == "root-mean-exp-v1" or any("prefix" in candidate for candidate in record["candidates"]):
                counts, root_groups = candidate_root_groups(record["candidates"])
                if probability_policy == "root-mean-exp-v1":
                    root_counts = counts
            selected = record["chosenIndex"]
            if not actions or isinstance(selected, bool) or not isinstance(selected, int) or not 0 <= selected < len(actions):
                raise ValueError("Invalid selected C++ candidate")
            temperature = record.get("softmaxTemperature", game.get("softmaxTemperature", 1.))
            prediction = forward(params, state, actions, temperature, root_counts)
            probability = record["behaviorProbability"]
            if not isinstance(probability, (int, float)) or not 0 < probability <= 1 or not math.isclose(
                probability, float(prediction["probabilities"][selected]), rel_tol=2e-4, abs_tol=2e-6
            ):
                raise ValueError("Behavior probability disagrees with frozen C++ policy; off-policy batch rejected")
            for candidate, actual in zip(record["candidates"], prediction["logits"]):
                if "logit" in candidate and not math.isclose(candidate["logit"], float(actual), rel_tol=2e-4, abs_tol=2e-5):
                    raise ValueError("Candidate logit disagrees with the frozen input model")
            for index, candidate in enumerate(record["candidates"]):
                if "probability" in candidate and not math.isclose(candidate["probability"], float(prediction["probabilities"][index]), rel_tol=2e-4, abs_tol=2e-6):
                    raise ValueError("Candidate probability disagrees with the frozen input model")
            if "macroId" not in record:
                raise ValueError("Every policy decision needs a complete-action macroId")
            group = (source_hash, actor, str(record["macroId"]))
            sample = {"state": state, "actions": actions, "selected": selected, "temperature": temperature,
                      "actor": actor, "scores": scores, "group": group, "split": split,
                      "root_counts": root_counts, "root_groups": root_groups, "probabilityPolicy": probability_policy}
            records.append(sample)
            groups[group] = groups.get(group, 0) + 1
    if not any(record["split"] == "train" for record in records):
        raise ValueError("No training seed groups in the frozen on-policy batch")
    return records, groups, provenance


def reward_for(record, options):
    actor, scores = record["actor"], record["scores"]
    margin = scores[actor] - scores[1 - actor]
    return math.tanh(margin / options["rewardScale"]) if options["reward"] == "tanh-margin" else float(np.sign(margin))


def accumulate_gradients(params, records, groups, options):
    train_records = [record for record in records if record["split"] == "train"]
    train_groups = {record["group"] for record in train_records}
    macro_rewards = {record["group"]: reward_for(record, options) for record in train_records}
    baseline = float(np.mean(list(macro_rewards.values())))
    gradients = {key: np.zeros_like(value) for key, value in params.items()}
    metrics = {"policyLoss": 0., "entropy": 0., "loss": 0., "chosenProbability": 0.,
               "normalizedEntropy": 0., "maxProbUniformRatio": 0., "klCurrentToUniform": 0.}
    root_metrics = {key: 0. for key in ("rootEntropy", "rootNormalizedEntropy", "rootMaxProbUniformRatio", "rootKLCurrentToUniform")}
    root_coverage = 0.
    for record in train_records:
        weight = 1. / (len(train_groups) * groups[record["group"]])
        advantage = macro_rewards[record["group"]] - baseline
        grads, diagnostic, prediction = decision_gradient(params, record["state"], record["actions"], record["selected"],
                                                           advantage, options["entropyCoefficient"], record["temperature"], record.get("root_counts"))
        for key in gradients:
            gradients[key] += weight * grads[key]
        for key in metrics:
            metrics[key] += weight * diagnostic[key]
        root = root_behavior_metrics(prediction, record.get("root_groups"))
        if root is not None:
            root_coverage += weight
            for key in root_metrics:
                root_metrics[key] += weight * root[key]
    metrics.update({key: value if root_coverage >= 1. - 1e-9 else None for key, value in root_metrics.items()})
    metrics["rootMetricsMacroWeightCoverage"] = root_coverage
    return gradients, metrics, baseline, macro_rewards, len(train_records), len(train_groups)


def assess_update(params, updated, records, groups, options, baseline, macro_rewards):
    """Measure one proposal on the same frozen batch, using unchanged advantages."""
    train_macros = len(macro_rewards)
    summary = {"weightedKLOldToNew": 0., "postEntropy": 0., "postLoss": 0.,
               "postNormalizedEntropy": 0., "postMaxProbUniformRatio": 0., "postKLCurrentToUniform": 0.,
               "weightedProbabilityTotalVariation": 0.}
    positive_delta = negative_delta = positive_weight = negative_weight = 0.
    root_summary = {key: 0. for key in ("postRootEntropy", "postRootNormalizedEntropy", "postRootMaxProbUniformRatio",
                                       "postRootKLCurrentToUniform", "weightedRootKLOldToNew", "weightedRootProbabilityTotalVariation")}
    root_coverage = 0.
    for record in records:
        if record["split"] != "train":
            continue
        weight = 1. / (train_macros * groups[record["group"]])
        old = forward(params, record["state"], record["actions"], record["temperature"], record.get("root_counts"))
        new = forward(updated, record["state"], record["actions"], record["temperature"], record.get("root_counts"))
        behavior = behavior_metrics(new)
        advantage = macro_rewards[record["group"]] - baseline
        summary["weightedKLOldToNew"] += weight * float(old["probabilities"] @ (old["logp"] - new["logp"]))
        summary["postLoss"] += weight * (-advantage * float(new["logp"][record["selected"]])
                                         - options["entropyCoefficient"] * behavior["entropy"])
        for output, source in (("postEntropy", "entropy"), ("postNormalizedEntropy", "normalizedEntropy"),
                               ("postMaxProbUniformRatio", "maxProbUniformRatio"), ("postKLCurrentToUniform", "klCurrentToUniform")):
            summary[output] += weight * behavior[source]
        summary["weightedProbabilityTotalVariation"] += weight * float(np.abs(new["probabilities"] - old["probabilities"]).sum()) / 2.
        root_groups = record.get("root_groups")
        if root_groups is not None:
            root_coverage += weight
            root = root_behavior_metrics(new, root_groups)
            for output, source in (("postRootEntropy", "rootEntropy"), ("postRootNormalizedEntropy", "rootNormalizedEntropy"),
                                   ("postRootMaxProbUniformRatio", "rootMaxProbUniformRatio"), ("postRootKLCurrentToUniform", "rootKLCurrentToUniform")):
                root_summary[output] += weight * root[source]
            old_mass = np.bincount(root_groups, weights=old["probabilities"])
            new_mass = np.bincount(root_groups, weights=new["probabilities"])
            positive = old_mass > 0
            root_summary["weightedRootKLOldToNew"] += weight * max(0., float(old_mass[positive] @ np.log(old_mass[positive] / new_mass[positive])))
            root_summary["weightedRootProbabilityTotalVariation"] += weight * float(np.abs(new_mass - old_mass).sum()) / 2.
        change = float(new["probabilities"][record["selected"]] - old["probabilities"][record["selected"]])
        if advantage > 0:
            positive_delta += weight * change
            positive_weight += weight
        elif advantage < 0:
            negative_delta += weight * change
            negative_weight += weight
    summary["weightedKLOldToNew"] = max(0., summary["weightedKLOldToNew"])
    summary["positiveAdvantageChosenProbabilityChange"] = positive_delta / positive_weight if positive_weight else None
    summary["negativeAdvantageChosenProbabilityChange"] = negative_delta / negative_weight if negative_weight else None
    summary.update({key: value if root_coverage >= 1. - 1e-9 else None for key, value in root_summary.items()})
    return summary


def calibrate_update(params, adam_direction, records, groups, options, baseline, macro_rewards, old_loss):
    """Try independent step sizes along one frozen Adam direction; never reuse a trial."""
    multipliers = options["candidateStepMultipliers"]
    candidates = []
    accepted = []
    for multiplier in multipliers:
        updated = copy_parameters(params, {key: value - options["learningRate"] * multiplier * adam_direction[key]
                                           for key, value in params.items()})
        if not all(np.isfinite(value).all() for value in updated.values()):
            candidates.append({"stepMultiplier": multiplier, "accepted": False, "reason": "non-finite parameters"})
            continue
        summary = assess_update(params, updated, records, groups, options, baseline, macro_rewards)
        improved = summary["postLoss"] < old_loss - 1e-12
        bounded = summary["weightedKLOldToNew"] <= options["maxUpdateKL"]
        candidate = {"stepMultiplier": multiplier, "accepted": improved and bounded,
                     "objectiveImprovement": old_loss - summary["postLoss"], **summary}
        candidates.append(candidate)
        if candidate["accepted"]:
            # A target makes calibration meaningful even when every safe trial
            # lowers the training loss. A small numerical KL is far from it.
            distance = abs(math.log(max(summary["weightedKLOldToNew"], 1e-15) / options["targetUpdateKL"]))
            accepted.append((distance, -candidate["objectiveImprovement"], multiplier, updated, summary))
    if not accepted:
        updated = copy_parameters(params, {key: value.copy() for key, value in params.items()})
        summary = assess_update(params, updated, records, groups, options, baseline, macro_rewards)
        return updated, summary, {"enabled": True, "updateAccepted": False, "selectedStepMultiplier": None,
                                  "selectionRule": "improve frozen objective and KL <= max; choose closest logarithmic distance to target KL",
                                  "reason": "No independent step improved the frozen objective within maxUpdateKL", "candidates": candidates}
    _, _, multiplier, updated, summary = min(accepted, key=lambda value: value[:2])
    return updated, summary, {"enabled": True, "updateAccepted": True, "selectedStepMultiplier": multiplier,
                              "selectionRule": "improve frozen objective and KL <= max; choose closest logarithmic distance to target KL",
                              "candidates": candidates}


def train(root, manifest):
    source = pathlib.Path(manifest["model"])
    raw_model = source.read_bytes()
    expected = manifest["expectedModelSha256"]
    if sha256(raw_model) != expected:
        raise ValueError("Input policy model SHA-256 does not match the frozen batch")
    model = json.loads(raw_model)
    params = load_params(model)
    options = {"learningRate": .001, "entropyCoefficient": .01, "reward": "tanh-margin",
               "rewardScale": 20., "epochs": 1, "gradientClip": 1.,
               "candidateStepMultipliers": None, "targetUpdateKL": .01, "maxUpdateKL": .03}
    overrides = manifest.get("training", {})
    if set(overrides) - set(options):
        raise ValueError(f"Unknown policy training options: {sorted(set(overrides) - set(options))}")
    options.update(overrides)
    if isinstance(options["epochs"], bool) or options["epochs"] != 1:
        raise ValueError("A frozen on-policy batch supports exactly one gradient update; resample before another epoch")
    if options["reward"] not in ("tanh-margin", "win-loss"):
        raise ValueError("Policy reward must be tanh-margin or win-loss")
    for key in ("learningRate", "rewardScale", "gradientClip"):
        if isinstance(options[key], bool) or not isinstance(options[key], (int, float)) or not math.isfinite(options[key]) or options[key] <= 0:
            raise ValueError(f"Invalid policy training option {key}")
    if isinstance(options["entropyCoefficient"], bool) or not isinstance(options["entropyCoefficient"], (int, float)) or not math.isfinite(options["entropyCoefficient"]) or options["entropyCoefficient"] < 0:
        raise ValueError("Invalid entropy coefficient")
    for key in ("targetUpdateKL", "maxUpdateKL"):
        if isinstance(options[key], bool) or not isinstance(options[key], (int, float)) or not math.isfinite(options[key]) or options[key] <= 0:
            raise ValueError(f"Invalid policy calibration option {key}")
    if options["targetUpdateKL"] > options["maxUpdateKL"]:
        raise ValueError("targetUpdateKL cannot exceed maxUpdateKL")
    multipliers = options["candidateStepMultipliers"]
    if multipliers is not None and (not isinstance(multipliers, list) or not multipliers or
                                    any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0 for value in multipliers) or
                                    len(set(multipliers)) != len(multipliers)):
        raise ValueError("candidateStepMultipliers must be a nonempty array of distinct positive numbers")
    records, groups, provenance = read_batch(manifest, expected, params)
    gradients, metrics, baseline, macro_rewards, train_decisions, train_macros = accumulate_gradients(params, records, groups, options)
    gradient_norm = float(np.sqrt(sum(np.sum(value * value) for value in gradients.values())))
    scale = min(1., options["gradientClip"] / max(gradient_norm, 1e-15))
    for value in gradients.values():
        value *= scale
    moments = {key: np.zeros_like(value) for key, value in params.items()}
    variances = {key: np.zeros_like(value) for key, value in params.items()}
    optimizer_path = pathlib.Path(manifest.get("optimizer", source.with_name("policy-optimizer.npz")))
    step, optimizer_restored = 0, False
    if optimizer_path.exists():
        with np.load(optimizer_path) as optimizer:
            if str(optimizer["modelSha256"]) != expected:
                raise ValueError("Policy Adam state belongs to different weights")
            step = int(optimizer["step"])
            if step < 0:
                raise ValueError("Malformed policy Adam step")
            for key in params:
                for storage, prefix in ((moments, "m_"), (variances, "v_")):
                    value = np.asarray(optimizer[prefix + key], dtype="float64")
                    if value.shape != params[key].shape or not np.isfinite(value).all() or (prefix == "v_" and np.any(value < 0)):
                        raise ValueError("Malformed policy Adam moments")
                    storage[key] = value
            optimizer_restored = True
    next_step = step + 1
    next_moments, next_variances, direction = {}, {}, {}
    for key, value in params.items():
        next_moments[key] = .9 * moments[key] + .1 * gradients[key]
        next_variances[key] = .999 * variances[key] + .001 * gradients[key]**2
        direction[key] = (next_moments[key] / (1 - .9**next_step)) / (
            np.sqrt(next_variances[key] / (1 - .999**next_step)) + 1e-8)
    if multipliers is not None:
        updated, post_metrics, calibration = calibrate_update(params, direction, records, groups, options,
                                                               baseline, macro_rewards, metrics["loss"])
    else:
        updated = copy_parameters(params, {key: value - options["learningRate"] * direction[key] for key, value in params.items()})
        if not all(np.isfinite(value).all() for value in updated.values()):
            raise ValueError("Non-finite actor parameters after gradient update")
        post_metrics = assess_update(params, updated, records, groups, options, baseline, macro_rewards)
        calibration = {"enabled": False, "updateAccepted": True, "selectedStepMultiplier": 1., "candidates": []}
    if calibration["updateAccepted"]:
        moments, variances, step = next_moments, next_variances, next_step
    delta_norms = {key: float(np.linalg.norm(updated[key] - params[key])) for key in params}
    data_hash = sha256(encoded(provenance))
    metrics.update({"method": "REINFORCE with entropy regularization; one frozen-batch Adam update",
                    "inputModelSha256": expected, "training": options, "dataHash": data_hash,
                    "baseline": {"value": baseline, "formula": "mean actor-view terminal reward over training macros, computed before the update"},
                    "rewardMean": baseline, "rewardStd": float(np.std(list(macro_rewards.values()))),
                    "gradientNorm": gradient_norm, "clippedGradientNorm": gradient_norm * scale,
                    **post_metrics, "stepCalibration": calibration, "updateAccepted": calibration["updateAccepted"],
                    "rejectedUpdate": not calibration["updateAccepted"],
                    "policyVersion": model["policyVersion"], "head": model.get("head", "additive-relu"),
                    "scoreScale": params.score_scale, "probabilityPolicy": manifest.get("probabilityPolicy", "flat-v1"),
                    "parameterDeltaL2": delta_norms, "totalParameterDeltaL2": float(np.sqrt(sum(value**2 for value in delta_norms.values()))),
                    "optimizerStep": step, "optimizerRestored": optimizer_restored,
                    "trainingDecisions": train_decisions, "trainingMacros": train_macros,
                    "validationDecisions": len(records) - train_decisions,
                    "macroWeighting": "each macro total weight 1 / number of training macros; split equally among its policy decisions",
                    "provenance": provenance, "battleValidated": False,
                    "selectionStatus": "on-policy-training-candidate; no battle or RMSE selection" if calibration["updateAccepted"] else "update-rejected; parameter arrays and optimizer moments unchanged"})
    result = {**model, **{key: value.tolist() for key, value in updated.items()},
              "inputModelSha256": expected, "training": options, "trainingMetrics": "training-metrics.json",
              "dataHash": data_hash, "battleValidated": False,
              "selectionStatus": "on-policy-training-candidate" if calibration["updateAccepted"] else "update-rejected",
              "updateAccepted": calibration["updateAccepted"], "rejectedUpdate": not calibration["updateAccepted"],
              "handcraftedEvaluation": False}
    root.mkdir(parents=True, exist_ok=True)
    (root / "before-policy-model.json").write_bytes(raw_model)
    write_json(root / "policy-model.json", result)
    output_hash = sha256((root / "policy-model.json").read_bytes())
    metrics["outputModelSha256"] = output_hash
    write_json(root / "training-metrics.json", metrics)
    np.savez_compressed(root / "policy-optimizer.npz", modelSha256=output_hash, step=step,
                        **{"m_" + key: value for key, value in moments.items()},
                        **{"v_" + key: value for key, value in variances.items()})
    return metrics


def main():
    root = pathlib.Path(sys.argv[1])
    manifest = json.loads((root / "policy-training-manifest.json").read_text())
    metrics = train(root, manifest)
    print(json.dumps({key: metrics[key] for key in ("outputModelSha256", "probabilityPolicy", "policyLoss", "entropy", "normalizedEntropy", "maxProbUniformRatio", "rootEntropy", "rootNormalizedEntropy", "weightedRootKLOldToNew", "gradientNorm", "totalParameterDeltaL2", "trainingDecisions", "updateAccepted", "rejectedUpdate", "battleValidated")}))


if __name__ == "__main__":
    main()
