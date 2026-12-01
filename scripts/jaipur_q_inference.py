"""Score public White Castle action chains with exported weights and the standard library."""
import math


def action_tokens(actions):
    for position, action in enumerate(actions):
        if len(action) != 5 or any(type(x) is not int for x in action):
            raise ValueError(f"Invalid action tuple: {action}")
        move = ",".join(map(str, action))
        yield f"type/{action[0]}"
        yield f"move/{move}"
        yield f"at/{min(position, 7)}/{move}"
    yield f"length/{min(len(actions), 8)}"


def predict_candidates(model, board, current, actions):
    """Return actor-relative signed outcome values (v2) or expected margins (v1)."""
    kind = model.get("kind")
    if kind not in ("white-castle-action-q-v1", "white-castle-outcome-q-v2"):
        raise ValueError(f"无法识别动作价值权重 {kind!r}")
    hidden = model["bias"].copy()
    for index, value in board:
        for h, weight in enumerate(model["boardWeights"][index]):
            hidden[h] += value * weight
    scores = []
    for path in actions:
        candidate = hidden.copy()
        for token in action_tokens(path):
            for h, weight in enumerate(model["actionWeights"].get(token, ())):
                candidate[h] += weight
        logit = model["intercept"] + sum(w * math.tanh(z) for w, z in zip(model["head"], candidate))
        if kind == "white-castle-outcome-q-v2":
            scores.append(math.tanh(logit))
        else:
            scores.append(current + model["scale"] * logit)
    return scores
