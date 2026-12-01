"""Fit a Monte Carlo action-value model on played, public decision prefixes."""
import argparse
from array import array
from collections import Counter, defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path

import numpy as np
import torch
from torch import nn
from jaipur_q_inference import action_tokens, predict_candidates


BOARD_SIZE = 4096
HIDDEN = 24
SCALE = 50
BATCH = 128
EPOCHS = 16
SEED = 20261122


class Bags:
    """Flattened sparse rows, gathered per mini-batch for EmbeddingBag."""
    def __init__(self, ptr, indices, values):
        self.ptr = np.asarray(ptr, dtype=np.int64)
        self.indices = np.asarray(indices, dtype=np.int32)
        self.values = np.asarray(values, dtype=np.float32)

    def batch(self, rows):
        starts = self.ptr[rows]
        lengths = self.ptr[rows + 1] - starts
        offsets = np.r_[np.int64(0), np.cumsum(lengths)]
        positions = np.repeat(starts - offsets[:-1], lengths) + np.arange(offsets[-1])
        return (torch.from_numpy(self.indices[positions]), torch.from_numpy(offsets),
                torch.from_numpy(self.values[positions]))


class Dataset:
    def __init__(self, path, outcome=False):
        self.rows = []
        board_indices, board_values, board_ptr = array("i"), array("f"), [0]
        seed_splits, game_keys, game_winners, seen = {}, {}, {}, set()
        splits = defaultdict(list)
        action_rows, vocabulary = [], set()
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            for line in stream:
                row = json.loads(line)
                seed, split, game = row["seed"], row["split"], row["id"]
                if seed_splits.setdefault(seed, split) != split:
                    raise ValueError(f"Seed {seed} appears in multiple splits")
                if game_keys.setdefault(game, (seed, split)) != (seed, split):
                    raise ValueError(f"Game {game} has inconsistent seed or split")
                key = (game, row["step"])
                if key in seen:
                    raise ValueError(f"Duplicate decision: {key}")
                seen.add(key)
                if row["actor"] not in (0, 1) or not all(math.isfinite(row[k]) for k in ("margin", "current")):
                    raise ValueError(f"Invalid perspective or score: {key}")
                board = row.pop("board")
                for index, value in board:
                    if type(index) is not int or not 0 <= index < BOARD_SIZE or not math.isfinite(value):
                        raise ValueError(f"Invalid board feature: {key}")
                    board_indices.append(index)
                    board_values.append(value)
                board_ptr.append(len(board_indices))
                actions = row.pop("actions")
                if not actions:
                    raise ValueError(f"Missing played action: {key}")
                tokens = tuple(action_tokens(actions))
                action_rows.append(tokens)
                if split == "train":
                    vocabulary.update(tokens)
                splits[split].append(len(self.rows))
                meta = {k: row[k] for k in ("id", "seed", "split", "step", "actor", "margin", "current")}
                if outcome:
                    terminal = row.get("outcome")
                    if type(terminal) is not int or terminal not in (-1, 1):
                        raise ValueError(f"Expected a C++ terminal outcome of +1 or -1: {key}")
                    winner = row["actor"] if terminal == 1 else 1 - row["actor"]
                    if game_winners.setdefault(game, winner) != winner or terminal * row["margin"] < 0:
                        raise ValueError(f"Contradictory terminal outcome: {key}")
                    meta["outcome"] = terminal
                self.rows.append(meta)
        if not {"train", "validation"} <= splits.keys():
            raise ValueError("Training requires nonempty train and validation splits")
        self.splits = {k: np.array(v, dtype=np.int64) for k, v in splits.items()}
        self.board = Bags(board_ptr, board_indices, board_values)
        self.tokens = sorted(vocabulary)
        token_index = {token: i for i, token in enumerate(self.tokens)}
        indices, ptr = array("i"), [0]
        for tokens in action_rows:
            indices.extend(token_index[t] for t in tokens if t in token_index)
            ptr.append(len(indices))
        self.actions = Bags(ptr, indices, np.ones(len(indices), dtype=np.float32))
        self.current = np.array([r["current"] for r in self.rows], dtype=np.float32)
        self.margin = np.array([r["margin"] for r in self.rows], dtype=np.float32)
        self.outcome = np.array([r["outcome"] for r in self.rows], dtype=np.float32) if outcome else None
        game_counts = Counter(r["id"] for r in self.rows)
        self.weight = np.array([1 / game_counts[r["id"]] for r in self.rows], dtype=np.float32)


class Network(nn.Module):
    def __init__(self, token_count, outcome=False, aux_weight=0.):
        super().__init__()
        self.board = nn.EmbeddingBag(BOARD_SIZE, HIDDEN, mode="sum", include_last_offset=True)
        self.action = nn.EmbeddingBag(token_count, HIDDEN, mode="sum", include_last_offset=True) if token_count else None
        self.bias = nn.Parameter(torch.zeros(HIDDEN))
        self.head = nn.Linear(HIDDEN, 1)
        nn.init.normal_(self.board.weight, std=.012)
        if self.action is not None:
            nn.init.normal_(self.action.weight, std=.02)
        nn.init.normal_(self.head.weight, std=.04)
        nn.init.zeros_(self.head.bias)
        self.outcome = outcome
        self.margin_head = nn.Linear(HIDDEN, 1) if aux_weight else None

    def encode(self, data, rows):
        hidden = self.board(*data.board.batch(rows)) + self.bias
        if self.action is not None:
            hidden = hidden + self.action(*data.actions.batch(rows))
        return hidden.tanh()

    def value(self, hidden):
        value = self.head(hidden).squeeze(-1)
        return value.tanh() if self.outcome else value

    def forward(self, data, rows):
        return self.value(self.encode(data, rows))


@torch.no_grad()
def predict(net, data, indices):
    net.eval()
    batches = [net(data, rows).numpy() for rows in np.array_split(indices, math.ceil(len(indices) / BATCH))]
    values = np.concatenate(batches)
    return values if net.outcome else data.current[indices] + SCALE * values


def errors(data, rows, values):
    if data.outcome is not None:
        y = data.outcome[rows]
        weight = data.weight[rows]
        mse = float(np.average((values.astype(np.float64) - y)**2, weights=weight))
        correct = (np.sign(values) * y + 1) / 2
        return {"mse": mse, "brier": mse / 4, "accuracy": float(np.average(correct, weights=weight)),
                "meanValue": float(np.average(values, weights=weight))}
    residual = values.astype(np.float64) - data.margin[rows]
    return {"mae": float(np.average(abs(residual), weights=data.weight[rows])),
            "rmse": float(np.sqrt(np.average(residual**2, weights=data.weight[rows])))}


def fit(data, use_actions, aux_weight=0.):
    torch.manual_seed(SEED)
    rng = np.random.default_rng(SEED)
    network = Network(len(data.tokens) if use_actions else 0, data.outcome is not None, aux_weight)
    optimizer = torch.optim.AdamW(network.parameters(), lr=.0015, weight_decay=.001)
    train, valid = data.splits["train"], data.splits["validation"]
    weight = data.weight / np.mean(data.weight[train])
    margin_target = (data.margin - data.current) / SCALE
    target = data.outcome if network.outcome else margin_target
    criterion = "mse" if network.outcome else "rmse"
    best_error = float("inf")
    history = []
    for epoch in range(1, EPOCHS + 1):
        network.train()
        order = rng.permutation(train)
        for begin in range(0, len(order), BATCH):
            rows = order[begin:begin+BATCH]
            hidden = network.encode(data, rows)
            error = (network.value(hidden) - torch.from_numpy(target[rows])).square()
            if network.margin_head is not None:
                margin = network.margin_head(hidden).squeeze(-1)
                error = error + aux_weight * (margin - torch.from_numpy(margin_target[rows])).square()
            loss = (error * torch.from_numpy(weight[rows])).mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        stats = errors(data, valid, predict(network, data, valid))
        if not math.isfinite(stats[criterion]):
            raise RuntimeError("Nonfinite validation error")
        history.append({"epoch": epoch, **stats})
        if stats[criterion] < best_error:
            best_error = stats[criterion]
            checkpoint = {k: v.clone() for k, v in network.state_dict().items()}
            selected = epoch
    network.load_state_dict(checkpoint)
    return network, {"selectedEpoch": selected, "validationByEpoch": history,
                     "selectionError": best_error, "auxWeight": aux_weight}


def export_model(network, tokens):
    weights = network.state_dict()
    actions = weights["action.weight"].tolist() if "action.weight" in weights else []
    model = {"boardWeights": weights["board.weight"].tolist(), "actionWeights": dict(zip(tokens, actions)),
             "bias": weights["bias"].tolist(), "head": weights["head.weight"][0].tolist(),
             "intercept": float(weights["head.bias"][0])}
    if not network.outcome:
        return {"kind": "white-castle-action-q-v1", "scale": SCALE, **model}
    auxiliary = None
    if network.margin_head is not None:
        auxiliary = {"target": "(terminalMargin-currentMargin)/50", "scale": SCALE,
                     "weight": weights["margin_head.weight"][0].tolist(),
                     "bias": float(weights["margin_head.bias"][0])}
    return {"kind": "white-castle-outcome-q-v2", "output": "tanh", "labels": {"win": 1, "loss": -1},
            "auxiliaryMarginHead": auxiliary, **model}


def write_json(path, data):
    path.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False, allow_nan=False) + "\n")


def train(directory):
    torch.set_num_threads(2)
    manifest = json.loads((directory / "manifest.json").read_text())
    path = directory / manifest["samplesFile"]
    if hashlib.sha256(path.read_bytes()).hexdigest() != manifest["samplesSha256"]:
        raise ValueError("Training samples do not match the extraction manifest")
    if manifest["version"] not in (1, 2):
        raise ValueError(f"Unsupported sample version: {manifest['version']}")
    outcome = manifest["version"] == 2
    data = Dataset(path, outcome=outcome)
    models, fits = {}, {}
    for name, use_actions in (("q", True), ("boardOnly", False)):
        if outcome:
            variants = [name + "NoAux", name + "Aux"]
            for variant, aux_weight in zip(variants, (0., .1)):
                models[variant], fits[variant] = fit(data, use_actions, aux_weight)
            winner = min(variants, key=lambda k: fits[k]["selectionError"])
            models[name], fits[name] = models[winner], fits[winner]
        else:
            models[name], fits[name] = fit(data, use_actions)
    model = export_model(models["q"], data.tokens)
    write_json(directory / "model.json", model)
    write_json(directory / "board-only.json", export_model(models["boardOnly"], []))
    predictions = {name: np.empty(len(data.rows), dtype=np.float64) for name in models}
    metrics = {}
    if outcome:
        train_rows = data.splits["train"]
        prior = np.average(data.outcome[train_rows], weights=data.weight[train_rows])
    for split, rows in data.splits.items():
        scores = {}
        if outcome:
            scores["constant"] = errors(data, rows, np.full(len(rows), prior))
        else:
            scores["current"] = errors(data, rows, data.current[rows])
        for name, network in models.items():
            values = predict(network, data, rows)
            predictions[name][rows] = values
            scores[name] = errors(data, rows, values)
        metrics[split] = {"games": len({data.rows[i]["id"] for i in rows}),
                          "seeds": len({data.rows[i]["seed"] for i in rows}), "samples": len(rows), **scores}
    max_error = 0.
    with gzip.open(path, "rt") as stream:
        for i, line in enumerate(stream):
            if i == 24:
                break
            row = json.loads(line)
            result, = predict_candidates(model, row["board"], row["current"], [row["actions"]])
            max_error = max(max_error, abs(result - predictions["q"][i]))
    if max_error > .001:
        raise RuntimeError(f"Exported model differs from training inference by {max_error} points")
    with gzip.open(directory / "predictions.jsonl.gz", "wt", encoding="utf-8") as stream:
        for i, row in enumerate(data.rows):
            scores = {k: float(v[i]) for k, v in predictions.items()}
            if outcome:
                scores["constant"] = float(prior)
            stream.write(json.dumps({**row, **scores},
                                    separators=(",", ":"), ensure_ascii=False) + "\n")
    if outcome:
        description = {
            "evaluation": "Acting seat's terminal win (+1) or loss (-1); game-weighted. Brier uses (1+value)/2.",
            "selection": "Minimum game-weighted validation outcome MSE across epochs and auxiliary weights (0, 0.1), independently for Q and board-only V. Ties prefer zero auxiliary weight.",
            "target": "C++ terminal outcome including initiative tiebreak",
            "loss": "MSE(tanh(valueLogit),outcome) + auxWeight*MSE(auxMarginResidual,(terminalMargin-currentMargin)/50)",
            "selectedAuxWeight": fits["q"]["auxWeight"], "selectedBoardAuxWeight": fits["boardOnly"]["auxWeight"],
            "constantTrainValue": float(prior), "exportMaxAbsoluteValueError": max_error,
        }
    else:
        description = {
            "evaluation": "Played-action terminal-margin prediction, equal weight per game within each split.",
            "selection": "Minimum game-weighted validation RMSE, separately for each model.",
            "target": "Actor-relative final margin; current margin plus a fitted residual in points.",
            "exportMaxAbsoluteErrorPoints": max_error,
        }
    write_json(directory / "metrics.json", {
        **description,
        "seedDisjoint": True, "scale": SCALE, "hidden": HIDDEN, "epochs": EPOCHS, "seed": SEED,
        "samplesSha256": manifest["samplesSha256"], "modelSha256": hashlib.sha256((directory / "model.json").read_bytes()).hexdigest(),
        "vocabularySize": len(data.tokens), "fits": fits, "splits": metrics})
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["train"])
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    train(args.directory)
