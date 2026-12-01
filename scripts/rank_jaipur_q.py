"""Inspect learned action values at the start of a complete dice action."""
import argparse
import json
from pathlib import Path
import subprocess

from jaipur_q_inference import predict_candidates


REPO = Path(__file__).resolve().parents[1]
OUTCOME_KIND = "white-castle-outcome-q-v2"


def replay_candidates(replays, step, core=None):
    command = ["node", "--experimental-strip-types", "scripts/jaipur-q-replay.ts", "--step", str(step)]
    if core:
        command.extend(["--core", str(Path(core).resolve())])
    command.extend(str(Path(path).resolve()) for path in replays)
    result = subprocess.run(command, cwd=REPO, stdout=subprocess.PIPE, text=True, check=True)
    return [json.loads(line) for line in result.stdout.splitlines()]


def rank(model, position):
    candidates = position["candidates"]
    values = predict_candidates(model, position["board"], position["current"],
                                [c["actions"] for c in candidates])
    if len(values) != len(candidates):
        raise ValueError("模型输出数与候选数不同")
    exact_field = "terminalOutcome" if model["kind"] == OUTCOME_KIND else "terminalMargin"
    scored = []
    for candidate, value in zip(candidates, values):
        exact = candidate[exact_field]
        scored.append({**candidate, "q": float(value), "value": float(value) if exact is None else exact})
    return sorted(scored, key=lambda c: c["value"], reverse=True)


def main():
    parser = argparse.ArgumentParser(description="按整局胜负价值比较《白城》候选骰子行动")
    parser.add_argument("replay", type=Path)
    parser.add_argument("--step", default="first", help="存档动作下标（从 0 开始），或 first / last")
    parser.add_argument("--top", type=int, default=5)
    parser.add_argument("--model", type=Path, default=REPO / "outputs/jaipur-outcome-v2/model.json")
    parser.add_argument("--core", type=Path)
    args = parser.parse_args()
    if args.top < 1:
        parser.error("--top 必须大于零")
    with args.model.open() as f:
        model = json.load(f)
    pos, = replay_candidates([args.replay], args.step, args.core)
    ranked = rank(model, pos)
    print(f"第 {pos['round']} 轮 · 第 {pos['turn'] + 1} 手 · 座位 {pos['actor'] + 1}"
          f" · 存档第 {pos['step']} 步 · 当前分差 {pos['current']:+} · {len(ranked)} 条候选")
    for i, plan in enumerate(ranked[:args.top], 1):
        note = "到首次随机揭示" if plan["boundary"] == "reveal" else "本次行动结束"
        if model["kind"] == OUTCOME_KIND:
            value = f"Q {plan['q']:+.3f} · 估计胜率 {(1 + plan['q']) / 2:.1%}"
        else:
            value = f"预计终局分差 {plan['q']:+.2f} 分"
        if plan["terminalMargin"] is not None:
            note = f"C++ 终局 {plan['terminalMargin']:+} 分"
            if model["kind"] == OUTCOME_KIND:
                note += "，胜" if plan["terminalOutcome"] == 1 else "，负"
        print(f"{i:2d}. {value}  {' → '.join(plan['labels'])}  （{note}）")


if __name__ == "__main__":
    main()
