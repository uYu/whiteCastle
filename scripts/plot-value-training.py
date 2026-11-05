"""Plot completed training games. Separate rolling windows at budget changes."""
import json
import os
import pathlib
import sys

import matplotlib
matplotlib.use("Agg")
from matplotlib import pyplot as plt, font_manager

root = pathlib.Path(sys.argv[1]).resolve()
games = []
labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"]
for file in sorted((root / "selfplay").glob("*/games/game-*.json")):
    game = json.loads(file.read_text())
    own = game["currentSeat"]
    for player in range(2):
        assert sum(game["breakdown"][player].values()) == game["scores"][player]
    games.append({
        "index": len(games) + 1, "generation": file.parent.parent.name,
        "seed": game["seed"], "budgetMs": game.get("actionBudgetMs", 5000),
        "opponentPolicy": game.get("opponentPolicy", "baseline-initial-selfplay"),
        "own": game["scores"][own], "opponent": game["scores"][1 - own],
        "difference": game["scores"][own] - game["scores"][1 - own],
        "opponentType": {"baseline": "默认基线", "initial": "冻结初始模型", "self": "当前模型"}.get(
            game.get("opponentType"),
            ["默认基线", "冻结初始模型", "当前模型", "当前模型"][game["seed"] % 4]),
        "breakdown": game["breakdown"], "currentSeat": own,
        "replay": os.path.relpath(game["replay"], root),
        "details": str(file.relative_to(root)),
    })
assert games, "No completed training games"


def stats(rows):
    if not rows:
        return None
    count = len(rows)
    return {
        "games": count,
        **{key: sum(row[key] for row in rows) / count for key in ["own", "opponent", "difference"]},
        "components": [
            {"label": label,
             "own": sum(row["breakdown"][row["currentSeat"]][label] for row in rows) / count,
             "opponent": sum(row["breakdown"][1 - row["currentSeat"]][label] for row in rows) / count}
            for label in labels
        ],
    }


window = 20
segments = []
for game in games:
    if (not segments or segments[-1][0]["budgetMs"] != game["budgetMs"]
            or segments[-1][0]["opponentPolicy"] != game["opponentPolicy"]):
        segments.append([])
    segments[-1].append(game)
rolling = []
for segment in segments:
    for end in range(window, len(segment) + 1):
        rows = segment[end - window:end]
        rolling.append({"index": rows[-1]["index"], "budgetMs": rows[-1]["budgetMs"], **stats(rows)})

budgets = []
for budget in dict.fromkeys(game["budgetMs"] for game in games):
    rows = [game for game in games if game["budgetMs"] == budget]
    budgets.append({
        "budgetMs": budget, "all": stats(rows),
        "first20": stats(rows[:window]), "latest20": stats(rows[-window:]),
        "byOpponent": {
            kind: stats([game for game in rows if game["opponentType"] == kind])
            for kind in ["默认基线", "冻结初始模型", "当前模型"]
        },
    })
report = {
    "games": len(games), "window": window,
    "scope": "Completed training games ordered by batch and seed. Rolling windows reset at action-budget changes. Seeds, models and mixed opponents vary.",
    "budgets": budgets, "rolling": rolling, "records": games,
}
temp = root / f".sampling-trend-{os.getpid()}.json"
temp.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
data_temp = temp

font_path = pathlib.Path("/System/Library/Fonts/Supplemental/Arial Unicode.ttf")
if font_path.exists():
    font_manager.fontManager.addfont(str(font_path))
    plt.rcParams["font.family"] = font_manager.FontProperties(fname=str(font_path)).get_name()
plt.rcParams["axes.unicode_minus"] = False
plt.rcParams["font.size"] = 10
fig, axes = plt.subplots(2, 1, figsize=(10, 6.8), sharex=True, layout="constrained")
fig.patch.set_facecolor("#f5f2e9")
for ax in axes:
    ax.set_facecolor("#fffdf8")
    ax.spines[["top", "right"]].set_visible(False)
    ax.grid(axis="y", alpha=.2)
axes[0].scatter([g["index"] for g in games], [g["own"] for g in games],
                s=13, color="#26756c", alpha=.2, label="学习方单局得分")
for segment in segments:
    points = [point for point in rolling
              if segment[0]["index"] <= point["index"] <= segment[-1]["index"]]
    if not points:
        continue
    x = [point["index"] for point in points]
    budget = segment[0]["budgetMs"] / 1000
    policy = " · 基线与自弈" if segment[0]["opponentPolicy"] == "baseline-and-selfplay" else ""
    axes[0].plot(x, [point["own"] for point in points], color="#26756c", lw=2.2,
                 label=f"学习方近20局均分 · {budget:g}秒{policy}")
    axes[0].plot(x, [point["opponent"] for point in points], color="#c38135", lw=1.8,
                 linestyle="--", label=f"对手近20局均分 · {budget:g}秒{policy}")
    axes[1].plot(x, [point["difference"] for point in points], color="#5474a0", lw=2.2,
                 label=f"近20局平均分差 · {budget:g}秒{policy}")
axes[1].axhline(0, color="#7f8b81", lw=1, linestyle="--")
for previous, segment in zip(segments, segments[1:]):
    boundary = segment[0]["index"] - .5
    for ax in axes:
        ax.axvline(boundary, color="#777", lw=1, linestyle=":")
    change = (f'采样改为{segment[0]["budgetMs"] / 1000:g}秒'
              if previous[0]["budgetMs"] != segment[0]["budgetMs"] else "对手改为基线与自弈")
    axes[0].text(boundary + 1, axes[0].get_ylim()[1] - 4, change, color="#555", va="top")
axes[0].set_title(f"训练采样得分 · 已完成 {len(games)} 局", loc="left", fontsize=14)
axes[0].set_ylabel("终局得分")
axes[1].set_ylabel("学习方 − 对手（分）")
axes[1].set_xlabel("累计完成对局 · 按批次与种子排序")
axes[0].legend(loc="upper right", fontsize=8)
axes[1].legend(loc="best", fontsize=8)
fig.suptitle("混合对手训练记录，模型与种子随批次变化", fontsize=10, color="#555")
for extension in ["png", "svg"]:
    temp = root / f".sampling-trend-{os.getpid()}.{extension}"
    fig.savefig(temp, dpi=160)
    temp.replace(root / f"sampling-trend.{extension}")
plt.close(fig)
data_temp.replace(root / "sampling-trend.json")
print(json.dumps({"games": len(games), "budgets": [
    {"budgetMs": row["budgetMs"],
     "first20": row["first20"]["own"], "latest20": row["latest20"]["own"],
     "latestDifference": row["latest20"]["difference"]}
    for row in budgets
]}))
