"""Replay the ten external games and check Q against exact same-position alternatives."""
import argparse
import csv
import gzip
import hashlib
from html import escape
import json
from pathlib import Path
from statistics import mean

from rank_jaipur_q import REPO, rank, replay_candidates


EXTERNAL = "new-5s-stopped-10"
COMPONENTS = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"]


def table(headers, rows):
    def cells(tag, row):
        return "".join(f"<{tag}>{escape(str(x))}</{tag}>" for x in row)
    return ("<table><thead><tr>" + cells("th", headers) + "</tr></thead><tbody>" +
            "".join("<tr>" + cells("td", row) + "</tr>" for row in rows) + "</tbody></table>")


def exact_check(ranked):
    # Retain distinct action paths. Q must rank them without the exact-score override.
    solved = [c for c in ranked if c["terminalMargin"] is not None]
    if not solved:
        return {"candidates": 0}
    best = max(c["terminalMargin"] for c in solved)
    highest_q = max(c["q"] for c in solved)
    tied = [c for c in solved if c["q"] == highest_q]
    return {"candidates": len(solved), "distinctScores": len({c["terminalMargin"] for c in solved}),
            "bestMargin": best, "topQRegret": best - mean(c["terminalMargin"] for c in tied),
            "uniformRegret": best - mean(c["terminalMargin"] for c in solved)}


def outcome_check(ranked):
    solved = [c for c in ranked if c["terminalOutcome"] is not None]
    wins = sum(c["terminalOutcome"] == 1 for c in solved)
    losses = sum(c["terminalOutcome"] == -1 for c in solved)
    assert wins + losses == len(solved)
    row = {"candidates": len(solved), "winningCandidates": wins, "losingCandidates": losses}
    if wins and losses:
        # Use the raw network value, even when rank() knows the terminal result.
        best = max(c["q"] for c in solved)
        top = [c for c in solved if c["q"] == best]
        row.update(topQWinRate=mean(c["terminalOutcome"] == 1 for c in top),
                   uniformWinRate=wins / len(solved))
    return row


def margin_forecasts(rows):
    values = [[r["step"], r["actor"] + 1, r["current"], f"{r['boardOnly']:.2f}",
               f"{r['q']:.2f}", r["margin"]] for r in rows]
    return table(["存档步", "行动方", "当前分差", "仅看棋盘", "动作 Q", "最终分差"], values)


def outcome_forecasts(rows):
    values = [[r["step"], r["actor"] + 1, r["current"], f"{r['q']:+.3f}",
               f"{(1 + r['q']) / 2:.1%}", f"{(1 + r['boardOnly']) / 2:.1%}",
               "胜" if r["outcome"] == 1 else "负", r["margin"]] for r in rows]
    return table(["存档步", "行动方", "当前分差", "动作 Q", "预估胜率", "仅棋盘预估胜率",
                  "最终胜负", "最终分差"], values)


def outcome_summary(audit, training):
    valid = [r for r in audit if "topQWinRate" in r]
    check = {"scope": "Raw win/loss head, exact non-revealing alternatives at the final die",
             "games": audit, "comparableGames": len(valid),
             "sameOutcomeGames": sum(r["candidates"] > 0 and "topQWinRate" not in r for r in audit),
             "noExactCandidateGames": sum(r["candidates"] == 0 for r in audit)}
    if valid:
        for key in ("topQWinRate", "uniformWinRate"):
            check[key] = mean(r[key] for r in valid)
    page = """<p>模型根据公开棋盘和一条骰子行动链预测行动方的整局胜负。C++ 终局胜者的标签为 +1，负者为 −1，同分按终局顺位裁决。
模型输出 Q 的胜率换算是 (Q + 1) / 2。行动链到首次随机揭示即截断。双方七项分数均经 C++ 完整重放核对。</p>
<h2>实走行动的胜负预测</h2><p>Brier 分数是预估胜率与实际结果（胜 1、负 0）的平方误差，越低越好。
每个数据集先对同一局的行动求平均，再对整局等权平均。局数和独立种子数分别列出。以下十局为存档回测，实战胜率需要由模型执棋测量。</p>"""
    split_rows, aux_rows = [], []
    for name, stats in training["splits"].items():
        split_rows.append([name, stats["games"], stats["seeds"], stats["samples"],
                           *(f"{stats[k]['brier']:.4f}" for k in ("q", "boardOnly", "constant")),
                           f"{stats['q']['accuracy']:.1%}"])
        pure, multi = stats["qNoAux"]["brier"], stats["qAux"]["brier"]
        aux_rows.append([name, f"{pure:.4f}", f"{multi:.4f}", f"{multi-pure:+.4f}"])
    page += table(["数据集", "局数", "种子数", "行动数", "动作 Q · Brier", "仅棋盘 · Brier",
                   "常数 · Brier", "动作 Q · 胜负判断正确率"], split_rows)
    page += (f"<h2>辅助分差损失的对照</h2><p>两个模型使用相同的胜负主目标，其中一组以系数 {training['fits']['qAux']['auxWeight']:g} "
             "加入辅助损失，预测从当前到终局的分差变化。"
             f"验证集选出的辅助损失系数为 {training['selectedAuxWeight']:g}。"
             "表中差值为加入辅助损失后的 Brier 减去单用主损失的 Brier，负值表示改善。</p>")
    page += table(["数据集", "仅胜负", "胜负＋辅助", "差值"], aux_rows)
    page += ("<h2>最后一手能否选到赢棋的行动</h2><p>逐局比较无需随机揭示即可由 C++ 判定胜负的候选。"
             "每个合法首动作最多抽取三条续链。在同时存在赢法和输法的局面，按原始网络 Q 选最高项，"
             "并列最高时均匀选取。均匀对照等权选取该局所有已判定的候选。最后按局等权汇总。</p>")
    rank_rows = []
    for r in audit:
        rank_rows.append([r["seed"], r["allCandidates"], r["winningCandidates"], r["losingCandidates"],
                          *(f"{r[k]:.1%}" if k in r else "—" for k in ("topQWinRate", "uniformWinRate"))])
    page += (f"<p>可区分胜负的局面 {len(valid)} 局，可判定的候选全部同胜负 {check['sameOutcomeGames']} 局，"
             f"缺少可判定候选 {check['noExactCandidateGames']} 局。")
    if valid:
        page += (f"在 {len(valid)} 个可比较的局面中，Q 首选赢棋比例为 {check['topQWinRate']:.1%}，"
                 f"均匀选取为 {check['uniformWinRate']:.1%}。")
    page += "</p>" + table(["种子", "全部候选", "确定能赢", "确定会输", "Q 首选赢棋", "均匀选取赢棋"], rank_rows)
    return check, page


def report(directory, core):
    manifest = json.loads((directory / "manifest.json").read_text())
    assert manifest["version"] in (1, 2), "Unknown sample version"
    outcome = manifest["version"] == 2
    source = REPO / manifest["sourceManifest"]
    assert hashlib.sha256(source.read_bytes()).hexdigest() == manifest["sourceManifestSha256"]
    dataset = json.loads(source.read_text())
    games = [g for g in dataset["games"] if g["split"] == EXTERNAL]
    assert len(games) == 10 and len({g["seed"] for g in games}) == 10
    weights = (directory / "model.json").read_bytes()
    model = json.loads(weights)
    training = json.loads((directory / "metrics.json").read_text())
    assert hashlib.sha256(weights).hexdigest() == training["modelSha256"]
    assert training["samplesSha256"] == manifest["samplesSha256"]
    metrics = training["splits"]
    predicted = {}
    with gzip.open(directory / "predictions.jsonl.gz", "rt") as f:
        for line in f:
            row = json.loads(line)
            if row["split"] == EXTERNAL:
                predicted.setdefault(row["id"], []).append(row)
    positions = replay_candidates([source.parent / g["replay"] for g in games], "last", core)
    assert len(positions) == len(games) and len(predicted) == len(games)
    (directory / "replays").mkdir(exist_ok=True)
    audit, sections = [], []
    game_briers = []
    with (directory / "scores.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        headers = ["座位", *COMPONENTS, "总分"]
        writer.writerow(["种子", *headers, "存档"])
        for g, pos in zip(games, positions):
            rows = sorted(predicted[g["id"]], key=lambda x: x["step"])
            assert (len(rows), pos["seed"], pos["step"]) == (18, g["seed"], rows[-1]["step"])
            assert (pos["round"], pos["turn"], pos["current"]) == (3, 5, rows[-1]["current"])
            score_rows = [[seat + 1, *scores, sum(scores)] for seat, scores in enumerate(g["target"])]
            for r in rows:
                assert r["margin"] == g["scores"][r["actor"]] - g["scores"][1-r["actor"]]
            winner_note = ""
            if outcome:
                winners = {r["actor"] if r["outcome"] == 1 else 1-r["actor"] for r in rows}
                assert len(winners) == 1
                winner_note = f"<p>C++ 终局胜者为座位 {next(iter(winners)) + 1}。</p>"
                for r in rows:
                    assert r["outcome"] in (1, -1)
                    if r["margin"]:
                        assert (r["outcome"] > 0) == (r["margin"] > 0)
                fields = ("q", "boardOnly", "constant", "qNoAux", "qAux")
                assert all(-1 <= r[k] <= 1 for k in fields for r in rows)
                game_briers.append({k: mean(((r[k] - r["outcome"])/2)**2 for r in rows) for k in fields})
            replay_name = f"replays/{g['seed']}.json"
            raw = (source.parent / g["replay"]).read_bytes()
            assert hashlib.sha256(raw).hexdigest() == g["replaySha256"]
            (directory / replay_name).write_bytes(raw)
            for score_row in score_rows:
                writer.writerow([g["seed"], *score_row, replay_name])
            ranked = rank(model, pos)
            diagnostic = outcome_check(ranked) if outcome else exact_check(ranked)
            audit.append({"seed": g["seed"], "scores": g["target"], "replay": replay_name,
                          "lastDiceStep": pos["step"], "allCandidates": len(pos["candidates"]), **diagnostic})
            forecasts = outcome_forecasts(rows) if outcome else margin_forecasts(rows)
            sections.append(f"<section><h2>种子 {g['seed']}</h2>{winner_note}{table(headers, score_rows)}"
                            f"<p><a href='{replay_name}'>可重放存档</a></p>"
                            "<details><summary>18 次实际骰子行动的估值</summary>" +
                            forecasts + "</details></section>")
    if outcome:
        for k in game_briers[0]:
            assert abs(mean(game[k] for game in game_briers) - metrics[EXTERNAL][k]["brier"]) < 1e-6
        check, main = outcome_summary(audit, training)
    else:
        check, main = margin_summary(audit, metrics)
    (directory / "terminal-ranking.json").write_text(json.dumps(check, ensure_ascii=False, indent=2) + "\n")
    title = "白城整局胜负动作价值 · 十局回测" if outcome else "白城动作价值模型 · 十局回测"
    page = f'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{title}</title>'
    page += """<style>
body{max-width:72rem;margin:2rem auto;padding:0 1rem;color:#25302d;font:16px/1.6 system-ui,sans-serif}
h1,h2{line-height:1.25}section{border-top:1px solid #adbdb7;padding:.8rem 0}table{border-collapse:collapse;
display:block;overflow-x:auto;text-align:right}td,th{border-bottom:1px solid #dde5df;padding:.32rem .75rem;
white-space:nowrap;font-variant-numeric:tabular-nums}th{color:#315948}summary,a{color:#22674b}
</style>"""
    page += f"<h1>{title}</h1>" + main
    page += "<p><a href='scores.csv'>十局双方逐项得分 CSV</a></p>" + "".join(sections) + "</html>\n"
    (directory / "report.html").write_text(page, encoding="utf-8")
    print(directory / "report.html")


def margin_summary(audit, metrics):
    valid = [r for r in audit if r.get("distinctScores", 0) >= 2]
    check = {"scope": "Retrospective exact, non-revealing terminal alternatives before the last die",
             "games": audit, "comparableGames": len(valid)}
    if valid:
        for key in ("topQRegret", "uniformRegret"):
            check[key] = mean(r[key] for r in valid)
    split_rows = [[name, stats["games"], stats["samples"], *(f"{stats[k]['mae']:.2f}" for k in ("q", "boardOnly", "current")),
                   f"{stats['q']['rmse']:.2f}"] for name, stats in metrics.items()]
    rank_rows = [[r["seed"], r["allCandidates"], r["candidates"], r.get("distinctScores", 0),
                  *(f"{r[k]:.2f}" if k in r else "—" for k in ("topQRegret", "uniformRegret"))] for r in audit]
    page = """<p>模型在每次完整骰子行动开始时估计行动方的终局分差。一条候选包含落骰、兑换与后续公开选择，遇到随机揭示即截断。
下列十局沿用存档中实际玩家的行动，双方得分由 C++ 重放核验。所有预测以当时行动方为正。</p>
<h2>实走行动的终局分差误差</h2><p>每局等权，单位为游戏分。MAE 是平均绝对误差，RMSE 对大误差赋予更高权重。
仅看棋盘的对照独立训练。train 用于拟合，validation 用于选择轮次，其余数据用于回测。</p>"""
    page += table(["数据集", "局数", "行动数", "Q 的 MAE", "仅棋盘 MAE", "当前分差 MAE", "Q 的 RMSE"], split_rows)
    page += "<h2>同一局面下的行动排序</h2><p>逐局取最后一手，只比较候选池中无需揭示即可到达终局的行动链。"
    page += "每个合法首动作最多抽取三条续链。失分是这些可计分候选中最高真实分差减去所选链的真实分差，越低越好。Q 只用预测选取，同值时均分。均匀对照取候选平均。"
    page += "本表衡量末手排序，整局胜率还需让模型实际执棋评测。</p>"
    if valid:
        page += (f"<p>{len(valid)} 个局面有至少两种真实终局分差。模型首选平均失分 {check['topQRegret']:.2f}，"
                 f"均匀选取平均失分 {check['uniformRegret']:.2f}。</p>")
    page += table(["种子", "全部候选", "可精确计分", "不同分差", "Q 首选失分", "均匀选取失分"], rank_rows)
    return check, page


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--core", type=Path)
    args = parser.parse_args()
    report(args.directory.resolve(), args.core)
