"""Train C++ features, retaining each phase on one fixed validation set.

Usage: python train-neural-value.py CHECKPOINT_DIRECTORY
data-manifest.json may set training.terminalEpochs/tdIterations/tdEpochs for
small experiments. Production defaults remain 35 (8 when resuming), 5 and 3.
"""
import gzip
import hashlib
import json
import pathlib
import sys
import time

import numpy as np

FEATURE_VERSION = 3
ARCHITECTURE = (4096, 16, 7)
SPLIT_SALT = "white-castle-value-split-v1:"
HEAD_LABELS = ("家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁")
RESERVED_KEYS = ("diagnosticSeeds", "evaluationSeeds", "confirmationSeeds")


def canonical_bytes(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def digest(value):
    return hashlib.sha256(canonical_bytes(value)).hexdigest()


def write_json(path, value):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n")
    temporary.replace(path)


def checked_seed(value):
    if isinstance(value, bool) or not isinstance(value, int) or abs(value) > 2**53 - 1:
        raise ValueError(f"Invalid environment seed: {value!r}")
    return value


def default_split(seed):
    """Match value-training-plan.ts; independent of schedule and worker index."""
    prefix = hashlib.sha256((SPLIT_SALT + str(checked_seed(seed))).encode()).hexdigest()[:8]
    return "validation" if int(prefix, 16) % 5 == 0 else "train"


def split_policy(manifest):
    policy = dict(manifest.get("dataSplit", {}))
    if policy.get("salt", SPLIT_SALT) != SPLIT_SALT:
        raise ValueError("Unsupported dataSplit salt; keep the fixed cross-language seed mapping")
    for key in ("validationSeeds", "trainSeeds", "seedSplits", *RESERVED_KEYS):
        if key in manifest:
            if key in policy and policy[key] != manifest[key]:
                raise ValueError(f"Conflicting top-level and dataSplit.{key}")
            policy[key] = manifest[key]
    for key in ("validationSeeds", "trainSeeds", *RESERVED_KEYS):
        if key in policy:
            if not isinstance(policy[key], list):
                raise ValueError(f"{key} must be an array of environment seeds")
            policy[key] = set(checked_seed(seed) for seed in policy[key])
    explicit = {}
    for raw_seed, split in policy.get("seedSplits", {}).items():
        seed = checked_seed(int(raw_seed))
        if str(seed) != str(raw_seed) or split not in ("train", "validation"):
            raise ValueError(f"Invalid explicit data split: {raw_seed!r}: {split!r}")
        explicit[seed] = split
    overlap = policy.get("trainSeeds", set()) & policy.get("validationSeeds", set())
    if overlap:
        raise ValueError(f"Seeds assigned to both train and validation: {sorted(overlap)}")
    for split, key in (("train", "trainSeeds"), ("validation", "validationSeeds")):
        for seed in policy.get(key, set()):
            if seed in explicit and explicit[seed] != split:
                raise ValueError(f"Conflicting split declarations for seed {seed}")
            explicit[seed] = split
    if "validationSeeds" in policy:
        unexpected = {seed for seed, split in explicit.items()
                      if split == "validation" and seed not in policy["validationSeeds"]}
        if unexpected:
            raise ValueError(f"Validation seeds outside fixed validationSeeds: {sorted(unexpected)}")
    policy["seedSplits"] = explicit
    policy["reserved"] = set().union(*(policy.get(key, set()) for key in RESERVED_KEYS))
    if policy["reserved"] & set(explicit):
        raise ValueError("Reserved evaluation/diagnostic/confirmation seeds have a training split")
    return policy


def game_split(game, policy):
    seed = checked_seed(game["seed"])
    purpose = game.get("purpose", game.get("sourcePurpose", "training"))
    if seed in policy["reserved"] or purpose in ("evaluation", "eval", "diagnostic", "confirmation", "confirm"):
        raise ValueError(f"Reserved {purpose} seed {seed} cannot enter model fitting or validation")
    fixed_validation = policy.get("validationSeeds")
    split = policy["seedSplits"].get(seed, (
        ("validation" if seed in fixed_validation else "train")
        if fixed_validation is not None else default_split(seed)
    ))
    declared = game.get("dataSplit")
    if declared is not None and declared != split:
        raise ValueError(f"Trajectory seed {seed} declares {declared!r}, but manifest assigns {split!r}")
    return split


def load_games(manifest):
    policy = split_policy(manifest)
    sources = []
    games = []
    if manifest.get("historical"):
        sources.append((manifest["historical"], True))
    sources.extend((path, False) for path in manifest.get("replayFiles", []))
    records = []
    for source, historical in sources:
        path = pathlib.Path(source)
        raw = path.read_bytes()
        payload = json.loads(gzip.decompress(raw))
        if historical and payload.get("featureVersion") != FEATURE_VERSION:
            raise ValueError("Re-extract historical trajectories with the version 3 encoder")
        for game in payload["trajectories"] if historical else [payload]:
            if game.get("featureVersion") != FEATURE_VERSION:
                raise ValueError("Re-extract incompatible replay trajectories before training")
            split = game_split(game, policy)
            states = game["states"]
            if not states or sum(bool(state["boundary"]) for state in states) != 18:
                raise ValueError(f"Seed {game['seed']} needs all 18 completed action boundaries")
            target = np.asarray(game["target"], dtype="f")
            if target.shape != (2, 7) or not np.isfinite(target).all():
                raise ValueError(f"Invalid C++ seven-head target for seed {game['seed']}")
            records.append({"source": str(path.resolve()), "sourceSha256": hashlib.sha256(raw).hexdigest(),
                            "seed": game["seed"], "split": split, "trajectorySha256": digest(game),
                            "replay": game.get("path"), "replaySha256": game.get("sha256"),
                            "positions": len(states)})
            for state in states:
                state["x"] = np.asarray(state["x"], dtype="f")
                if state["x"].shape != (2, ARCHITECTURE[0]) or not np.isfinite(state["x"]).all():
                    raise ValueError(f"Invalid C++ feature shape for seed {game['seed']}")
            games.append((split, game))
    train = [game for split, game in games if split == "train"]
    valid = [game for split, game in games if split == "validation"]
    if not train or not valid:
        raise ValueError("Training requires nonempty train and validation seed groups")
    if set(game["seed"] for game in train) & set(game["seed"] for game in valid):
        raise ValueError("One environment seed cannot appear in both data groups")
    if "validationSeeds" in policy:
        missing = policy["validationSeeds"] - set(game["seed"] for game in valid)
        if missing:
            raise ValueError(f"Fixed validation seeds missing from data: {sorted(missing)}")
    return train, valid, records


def pack(games):
    xx, yy, ww, slices = [], [], [], []
    offset = 0
    for game in games:
        count = len(game["states"])
        xx.extend(row for state in game["states"] for row in state["x"])
        yy.extend(np.asarray(game["target"], dtype="f") / 50 for _ in range(count))
        ww.extend([1 / count] * (2 * count))
        slices.append((offset, offset + 2 * count, game))
        offset += 2 * count
    weights = np.asarray(ww, dtype="f")
    weights /= weights.mean()
    return np.asarray(xx, dtype="f"), np.asarray(yy, dtype="f").reshape(-1, 7), weights, slices


class Trainer:
    def __init__(self, root, manifest):
        self.root = root
        self.manifest = manifest
        train, valid, records = load_games(manifest)
        self.train, self.valid = train, valid
        self.x, self.y, self.w, self.slices = pack(train)
        self.vx, self.vy, self.vw, _ = pack(valid)
        self.data_hash = digest(records)
        validation_records = [record for record in records if record["split"] == "validation"]
        self.validation_hash = digest(sorted(
            ({key: record[key] for key in ("seed", "trajectorySha256", "positions")} for record in validation_records),
            key=lambda record: (record["seed"], record["trajectorySha256"])))
        common = {"featureVersion": FEATURE_VERSION, "salt": SPLIT_SALT, "dataHash": self.data_hash}
        write_json(root / "training-data-manifest.json", {**common, "records": records})
        write_json(root / "validation-manifest.json", {
            **common, "validationHash": self.validation_hash,
            "seeds": sorted(set(game["seed"] for game in valid)), "records": validation_records})
        self.rng = np.random.default_rng(20261104)
        self.params = {"w1": (self.rng.standard_normal((4096, 16)) * .025).astype("f"),
                       "b1": np.zeros(16, "f"),
                       "w2": (self.rng.standard_normal((16, 7)) * .06).astype("f"),
                       "b2": np.zeros(7, "f")}
        self.previous = manifest.get("previousModel")
        self.previous_hash = None
        self.previous_train_seeds = []
        self.previous_seen_seeds = []
        if self.previous:
            previous_bytes = pathlib.Path(self.previous).read_bytes()
            old = json.loads(previous_bytes)
            if old.get("featureVersion") != FEATURE_VERSION:
                raise ValueError("Start with fresh weights for the version 3 encoder")
            if list(old.get("architecture", ARCHITECTURE)) != list(ARCHITECTURE):
                raise ValueError("Incompatible previous model architecture")
            self.previous_train_seeds = old.get("trainSeeds", [])
            self.previous_seen_seeds = old.get("seenTrainingSeeds", self.previous_train_seeds)
            leaked = set(self.previous_seen_seeds) & set(game["seed"] for game in valid)
            if leaked:
                raise ValueError(f"Previous model trained on current validation seeds: {sorted(leaked)}")
            for key, expected in self.params.items():
                value = np.asarray(old[key], dtype="f")
                if value.shape != expected.shape or not np.isfinite(value).all():
                    raise ValueError(f"Invalid previous model parameter {key}")
                self.params[key] = value
            self.previous_hash = hashlib.sha256(previous_bytes).hexdigest()
        self.options = {"terminalEpochs": 8 if self.previous else 35, "tdIterations": 5, "tdEpochs": 3}
        overrides = manifest.get("training", {})
        if set(overrides) - set(self.options):
            raise ValueError(f"Unknown training options: {sorted(set(overrides) - set(self.options))}")
        self.options.update(overrides)
        for key, value in self.options.items():
            minimum = 0 if key == "tdIterations" else 1
            if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
                raise ValueError(f"training.{key} must be an integer >= {minimum}")
        self.reset_optimizer()
        self.metric_epoch = 0
        self.phase = "previous" if self.previous else "terminal-fit"
        self.history = []
        self.stage_best = {}
        self.selected = None

    def reset_optimizer(self):
        self.mm = {key: np.zeros_like(value) for key, value in self.params.items()}
        self.vv = {key: np.zeros_like(value) for key, value in self.params.items()}
        self.step = 0

    def record(self, metrics):
        with (self.root / "metrics.jsonl").open("a") as stream:
            stream.write(json.dumps({"time": time.time(), "phase": self.phase, "metrics": metrics}, ensure_ascii=False) + "\n")

    def forward(self, rows):
        hidden = np.maximum(rows @ self.params["w1"] + self.params["b1"], 0)
        return hidden, hidden @ self.params["w2"] + self.params["b2"]

    def validation(self):
        pred = np.concatenate([self.forward(self.vx[i:i + 512])[1] for i in range(0, len(self.vx), 512)])
        sums = pred.reshape(-1, 2, 7).sum(2)
        margins = (sums[:, 0] - sums[:, 1]) * 50
        truth_sums = self.vy.reshape(-1, 2, 7).sum(2)
        truth = (truth_sums[:, 0] - truth_sums[:, 1]) * 50
        error = float(np.average((margins - truth)**2, weights=self.vw[::2])**.5)
        if not np.isfinite(error):
            raise ValueError("Non-finite validation result; refusing to select invalid weights")
        head_error = (pred - self.vy) * 50
        head_rmse = np.sqrt(np.average(head_error * head_error, axis=0, weights=self.vw))
        total_error = head_error.sum(1)
        extras = {"验证/总分RMSE_分": float(np.average(total_error**2, weights=self.vw)**.5),
                  "验证/总分MAE_分": float(np.average(np.abs(total_error), weights=self.vw))}
        extras.update({f"验证七项得分/{label}_RMSE": float(head_rmse[i]) for i, label in enumerate(HEAD_LABELS)})
        indices = np.linspace(0, len(margins) - 1, min(128, len(margins)), dtype=int)
        preview = {"actual": truth[indices].tolist(), "predicted": margins[indices].tolist(),
                   "headRMSE": head_rmse.tolist(),
                   "sampleMethod": "128 evenly spaced validation positions; no outcome filtering"}
        return error, extras, preview

    def epoch(self, target, lr=.0007):
        loss_sum = weight_sum = active_sum = 0.
        batches = 0
        gradient_norms = {}
        for indices in np.array_split(self.rng.permutation(len(self.x)), max(1, int(np.ceil(len(self.x) / 256)))):
            rows = self.x[indices]
            hidden, pred = self.forward(rows)
            delta = pred - target[indices]
            grad = np.clip(delta, -.3, .3) * (self.w[indices, None] / len(indices))
            absolute = np.abs(delta)
            loss_sum += float(np.sum(np.where(absolute <= .3, .5 * delta * delta, .3 * (absolute - .15)) * self.w[indices, None]))
            weight_sum += float(self.w[indices].sum()) * 7
            active_sum += float(np.mean(hidden > 0))
            batches += 1
            grads = {"w2": hidden.T @ grad + 1e-5 * self.params["w2"], "b2": grad.sum(0)}
            back = (grad @ self.params["w2"].T) * (hidden > 0)
            grads.update(w1=rows.T @ back + 1e-5 * self.params["w1"], b1=back.sum(0))
            self.step += 1
            for key in self.params:
                gradient = grads[key]
                norm = float(np.linalg.norm(gradient))
                gradient_norms[key] = norm
                gradient = gradient * min(1., 5 / (norm + 1e-9))
                self.mm[key] = .9 * self.mm[key] + .1 * gradient
                self.vv[key] = .999 * self.vv[key] + .001 * gradient * gradient
                self.params[key] -= lr * (self.mm[key] / (1 - .9**self.step)) / (np.sqrt(self.vv[key] / (1 - .999**self.step)) + 1e-8)
        self.metric_epoch += 1
        phase_label = "终局拟合" if self.phase == "terminal-fit" else "TD目标"
        self.record({f"训练/{phase_label}_Huber损失": loss_sum / max(1e-12, weight_sum),
                     "训练/已完成轮数": self.metric_epoch, "训练/优化步": self.step, "训练/学习率": lr,
                     "模型诊断/隐藏单元激活比例": active_sum / max(1, batches),
                     **{f"梯度范数/{key}": value for key, value in gradient_norms.items()},
                     **{f"权重范数/{key}": float(np.linalg.norm(value)) for key, value in self.params.items()}})

    def consider(self):
        error, extras, preview = self.validation()
        entry = {"phase": self.phase, "epoch": self.metric_epoch, "validationMarginRMSE": error}
        self.history.append(entry)
        self.record({"验证/分差RMSE_分": error,
                     "验证/当前最优分差RMSE_分": min(error, self.selected["validationMarginRMSE"] if self.selected else error),
                     "训练/已完成轮数": self.metric_epoch, **extras})
        if self.phase not in self.stage_best or error < self.stage_best[self.phase]["validationMarginRMSE"]:
            self.stage_best[self.phase] = {**entry, "params": {key: value.copy() for key, value in self.params.items()},
                                           "validationMetrics": extras, "preview": preview}
        if self.selected is None or error < self.selected["validationMarginRMSE"]:
            self.selected = self.stage_best[self.phase]

    def model(self, candidate):
        trained = candidate["phase"] != "previous"
        train_seeds = sorted(set(game["seed"] for game in self.train)) if trained else self.previous_train_seeds
        seen_seeds = sorted(set(self.previous_seen_seeds) | set(train_seeds))
        return {"method": "pure learned MLP value; continual self-play fitted TD(lambda)",
                "architecture": list(ARCHITECTURE), "featureVersion": FEATURE_VERSION,
                "activation": "ReLU", "outputScale": 50, "lambda": .9,
                "weightsSelectedBy": "fixed environment-seed-grouped validation margin RMSE",
                "validationRMSE": candidate["validationMarginRMSE"], "selectedPhase": candidate["phase"],
                "selectedEpoch": candidate["epoch"], "dataHash": self.data_hash,
                "validationHash": self.validation_hash, "validationManifest": "validation-manifest.json",
                "trainSeeds": train_seeds, "seenTrainingSeeds": seen_seeds, "trainedThisRun": trained,
                "validationSeeds": sorted(set(game["seed"] for game in self.valid)),
                "training": self.options, "trainingRandomSeed": 20261104,
                "history": self.history, "handcraftedEvaluation": False,
                "selectionStatus": "training-candidate", "battleValidated": False,
                "previousModelSha256": self.previous_hash,
                **{key: value.tolist() for key, value in candidate["params"].items()}}

    def run(self):
        if self.previous:
            self.consider()
            write_json(self.root / "previous-model.json", self.model(self.stage_best["previous"]))
        self.phase = "terminal-fit"
        for _ in range(self.options["terminalEpochs"]):
            self.epoch(self.y)
            self.consider()
        terminal = self.stage_best["terminal-fit"]
        write_json(self.root / "terminal-fit-model.json", self.model(terminal))
        self.params = {key: value.copy() for key, value in terminal["params"].items()}
        # Adam moments from the last epoch do not describe the best snapshot.
        self.reset_optimizer()
        td_start_hash = digest({key: value.tolist() for key, value in self.params.items()})
        self.phase = "TD-lambda"
        for _ in range(self.options["tdIterations"]):
            target = np.empty_like(self.y)
            for start, end, game in self.slices:
                rows = self.x[start:end]
                values = np.concatenate([self.forward(rows[i:i + 512])[1] for i in range(0, len(rows), 512)]).reshape(-1, 2, 7)
                values[-1] = np.asarray(game["target"], dtype="f") / 50
                ret = values[-1].copy()
                returns = [ret.copy()]
                for i in range(len(values) - 2, -1, -1):
                    lam = .9 if game["states"][i + 1]["boundary"] else 1.
                    ret = (1 - lam) * values[i + 1] + lam * ret
                    returns.append(ret.copy())
                target[start:end] = np.asarray(returns[::-1]).reshape(-1, 7)
            for _ in range(self.options["tdEpochs"]):
                self.epoch(target, lr=.0004)
            self.consider()
        filenames = {"previous": "previous-model.json", "terminal-fit": "terminal-fit-model.json", "TD-lambda": "td-model.json"}
        candidates = []
        for phase, candidate in self.stage_best.items():
            write_json(self.root / filenames[phase], self.model(candidate))
            candidates.append({key: value for key, value in candidate.items() if key not in ("params", "preview")}
                              | {"path": filenames[phase], "modelSha256": hashlib.sha256((self.root / filenames[phase]).read_bytes()).hexdigest()})
        write_json(self.root / "model.json", self.model(self.selected))
        write_json(self.root / "selected-validation-preview.json", {
            **self.selected["preview"], "validationMarginRMSE": self.selected["validationMarginRMSE"],
            "epoch": self.selected["epoch"], "selectedPhase": self.selected["phase"], "validationHash": self.validation_hash})
        write_json(self.root / "phase-selection.json", {
            "selectedPhase": self.selected["phase"], "selectedEpoch": self.selected["epoch"],
            "selectionStatus": "training-candidate", "battleValidated": False,
            "selectionMetric": "fixed validation margin RMSE; no battle results used",
            "dataHash": self.data_hash, "validationHash": self.validation_hash,
            "validationManifest": "validation-manifest.json", "training": self.options,
            "previousModel": self.previous, "previousModelSha256": self.previous_hash,
            "tdInitializationPhase": "terminal-fit", "tdInitializationEpoch": terminal["epoch"],
            "tdInitializationWeightsSha256": td_start_hash, "candidates": candidates})
        # The selected epoch may precede the last optimizer iteration. Resume
        # with clean moments rather than a state from different weights.
        np.savez_compressed(self.root / "optimizer.npz", step=0,
                            **{"m_" + key: np.zeros_like(value) for key, value in self.selected["params"].items()},
                            **{"v_" + key: np.zeros_like(value) for key, value in self.selected["params"].items()})
        return {"games": len(self.train) + len(self.valid), "trainRows": len(self.x),
                "validationRMSE": self.selected["validationMarginRMSE"], "selectedPhase": self.selected["phase"],
                "architecture": list(ARCHITECTURE), "pureLearned": True, "battleValidated": False,
                "dataHash": self.data_hash, "validationHash": self.validation_hash}


def main():
    root = pathlib.Path(sys.argv[1])
    manifest = json.loads((root / "data-manifest.json").read_text())
    print(json.dumps(Trainer(root, manifest).run()), flush=True)


if __name__ == "__main__":
    main()
