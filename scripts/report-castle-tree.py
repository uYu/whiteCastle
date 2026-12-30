"""Render the offline margin predictor's evaluation and replay index."""

import csv
from html import escape
import json
import os
from pathlib import Path
from shlex import quote
from statistics import mean
import sys


ROOT = Path(__file__).resolve().parents[1]
SPLITS = {"train": "训练", "validation": "验证", "test": "内部测试", "external": "外部测试"}
SCORES = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"]
FEATURES = {
    "ply": "全局行动序号", "active_lantern": "当前可触发的灯笼估值", "influence": "影响力",
    "lanterns": "灯笼数量", "first": "本轮先手", "garden_future": "庭园估值 × 后续轮数",
    "active_income": "当前放骰最多获币", "active_right": "可选右骰最大点数",
    "lantern_food": "灯笼粮食奖励", "strength": "武士战力", "lantern_future": "灯笼估值 × 剩余行动数",
    "turns_left": "剩余行动数", "garden_points": "园丁得分", "lantern_pearl": "灯笼珍珠母奖励",
    "active_room": "当前可选房间最高估值", "heuristic": "原局面估值", "secured": "当前总分差",
}

STYLE = """
*{box-sizing:border-box}
body{margin:auto;padding:32px 22px 64px;max-width:1200px;background:#f6f7f1;color:#183c36;
font:15px/1.7 system-ui,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums}
header{padding:24px 28px;background:#163e36;color:#fafbf1;border-radius:12px}
header p,header small{color:#cbe4d9}header p{margin-bottom:0}h1,h2,h3{line-height:1.35}
h1{font-size:clamp(23px,4vw,36px);margin:4px 0 16px}h2{margin:34px 0 10px;font-size:22px}
h3{font-size:17px;margin:24px 0 8px}p{max-width:970px;margin:10px 0}
nav{display:flex;flex-wrap:wrap;gap:5px 20px;margin:12px 0}a{color:#10604f;text-underline-offset:3px}
.hero{display:grid;grid-template-columns:1fr 1fr;gap:20px}
.hero section{border-top:1px solid #568378;padding-top:10px}
.hero strong{font-size:clamp(22px,3vw,28px);display:block;font-weight:600}
.scroll{overflow:auto;border-radius:8px;border:1px solid #d1ded6;margin:10px 0}
table{width:100%;border-collapse:collapse;font-size:14px;background:#fff;white-space:nowrap}
td,th{text-align:right;padding:7px 10px;border-bottom:1px solid #e2eae4}
th{background:#dce9df;font-weight:600}td:first-child,th:first-child{text-align:left}
tr:last-child td{border-bottom:0}tr:hover td{background:#fff5d4}
tr.overall td{background:#edf4ec;font-weight:600}
.positive{color:#006348}.negative{color:#a54326}small,footer{color:#4e6962}
.features{display:grid;grid-template-columns:1fr 1fr;gap:6px 36px;padding:16px;background:white;border-radius:8px}
.feature{display:grid;grid-template-columns:minmax(154px,1fr) 3fr 60px;gap:10px;align-items:center;font-size:14px}
.feature code{display:block;color:#4e6962}
.track,.track i{display:block;height:9px;border-radius:3px;background:#e8efeb}.track i{background:#28745e}
.feature b{text-align:right;font-weight:500}code{font-size:13px}
pre{overflow:auto;border-radius:8px;background:#163e36;color:#f8faee;padding:14px}
.scores td[rowspan]{background:#f2f6f1;border-bottom:1px solid #c7d8cb}
.scores tr:nth-child(even) td{border-bottom:1px solid #c7d8cb}
footer{border-top:1px solid #cadbd0;margin-top:24px;padding-top:14px}
@media(max-width:760px){body{padding:16px 12px}header{padding:16px}.hero,.features{grid-template-columns:1fr}
td,th{padding:6px 8px}.feature{gap:6px}.features{padding:10px}}
"""


def relative(path, start):
    return Path(os.path.relpath(ROOT / path, start)).as_posix()


def external_rows(metrics, records, rows):
    """Join by replay identity, not by the historical offset of the match."""
    if len(records) != len(rows):
        raise ValueError("games.csv and manifest.json have different game counts")
    seeds, games = {}, []
    for index, (record, row) in enumerate(zip(records, rows), 1):
        seed, split = record["seed"], row["split"]
        if (int(row["index"]), int(row["seed"]), row["replay"]) != (index, seed, record["replay"]):
            raise ValueError(f"Game {index} does not match the replay manifest")
        if seeds.setdefault(seed, split) != split:
            raise ValueError(f"Seed {seed} occurs in multiple splits")
        if (split == "external") != (record["source"] == "external"):
            raise ValueError(f"Wrong external assignment for game {index}")
        if split == "external":
            game_id = int(Path(record["replay"]).stem.removeprefix("game-"))
            games.append(dict(record, id=game_id, base=float(row["baseMae"]),
                              mae=float(row["mae"]), gain=float(row["gain"])))
    games.sort(key=lambda g: g["id"])
    if [g["id"] for g in games] != list(range(1, metrics["splits"]["external"]["games"] + 1)):
        raise ValueError("Missing or duplicate external replay")
    return games


def table(headers, rows, style=""):
    head = "".join(f'<th scope="col">{escape(label)}</th>' for label in headers)
    return (f'<div class="scroll"><table class="{style}"><thead><tr>{head}</tr></thead>'
            f'<tbody>{"".join(rows)}</tbody></table></div>')


def tr(cells, style=""):
    return f'<tr class="{style}">' + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>"


def change(value):
    color = "positive" if value > 0 else "negative" if value < 0 else ""
    return f'<span class="{color}">{value:+.3f}</span>'


def headline(name, split):
    m = split["overall"]
    lo, hi = m["ci"]
    return f"""<section>{name} · {split["games"]:,} 局
        <strong>MAE　{m["baseMae"]:.3f} → {m["mae"]:.3f}</strong>
        RMSE　{m["baseRmse"]:.3f} → {m["rmse"]:.3f}<br>
        <small>MAE 改善 {m["gain"]:+.3f} 分 · 95% 区间 [{lo:+.3f}, {hi:+.3f}]</small></section>"""


def errors(splits):
    rows = []
    for key in ("test", "external"):
        split = splits[key]
        for i, m in enumerate([split["overall"], *split["rounds"]]):
            label = f"第 {i} 轮" if i else "全局"
            lo, hi = m["ci"]
            rows.append(tr([SPLITS[key], label, f'{m["baseMae"]:.3f}', f'{m["mae"]:.3f}',
                            change(m["gain"]), f"[{lo:+.3f}, {hi:+.3f}]",
                            f'{m["baseRmse"]:.3f}', f'{m["rmse"]:.3f}'], "" if i else "overall"))
    return table(["样本", "范围", "原 MAE", "模型 MAE", "MAE 改善", "改善的 95% 区间",
                  "原 RMSE", "模型 RMSE"], rows)


def resource_comparison(results):
    if not results:
        return ""
    labels = {"next": "双方中下一次骰子行动前", "own": "同一玩家下一次骰子行动前"}
    rows = []
    for key, m in results.items():
        lo, hi = m["ci"]
        rows.append(tr([labels[key], m["n"], f'{m["base"]:.3f}', f'{m["model"]:.3f}',
                        change(m["gain"]), f"[{lo:+.3f}, {hi:+.3f}]"]))
    return ("<h2>纯拿资源之后，估分是否更准</h2>"
            "<p>从外测双方行动中选取只增加库存、没有派人、晋升或其他进展的行动，分别检查两个时间点。"
            "没有相应后续行动的样本予以排除。两个时间点可能落在同一局面，样本数不能相加。</p>"
            + table(["观察时间", "局面数", "原 MAE", "模型 MAE", "改善", "改善的 95% 区间"], rows)
            + "<small>这是模型冻结后的分组检查。它反映已走路线的预测误差，不能据此判定当时是否应该拿资源。</small>")


def importance_chart(items):
    ranked = sorted(items, key=lambda x: x["value"], reverse=True)[:12]
    scale = max((i["value"] for i in ranked), default=0) or 1
    return '<div class="features">' + "".join(
        f'<div class="feature"><span>{FEATURES.get(item["name"], "")}<code>{escape(item["name"])}</code></span>'
        f'<span class="track"><i style="width:{100 * item["value"] / scale:.2f}%"></i></span>'
        f'<b>{item["value"]:.2f}%</b></div>'
        for item in ranked) + "</div>"


def score_table(games, out):
    rows = []
    for game in games:
        link = escape(relative(game["replay"], out))
        for seat, scores in enumerate(game["scores"]):
            cells = [f"<td>{seat}</td>", *(f"<td>{n}</td>" for n in scores),
                     f"<td><strong>{sum(scores)}</strong></td>"]
            if seat == 0:
                cells.insert(0, f'<td rowspan="2">{game["id"]}<br><small>{game["seed"]}</small></td>')
                for value in (f'{game["base"]:.3f}', f'{game["mae"]:.3f}', change(game["gain"]),
                              f'<a href="{link}" download>存档</a>'):
                    cells.append(f'<td rowspan="2">{value}</td>')
            rows.append("<tr>" + "".join(cells) + "</tr>")
    return table(["局 / 种子", "席", *SCORES, "总分", "原 MAE", "模型 MAE", "改善", "回放"], rows, "scores")


def batches(games, out):
    groups = [games[i:i + 10] for i in range(0, len(games), 10)]
    index, content = [], []
    for number, group in enumerate(groups, 1):
        label = f'第 {group[0]["id"]}–{group[-1]["id"]} 局'
        base, model = mean(g["base"] for g in group), mean(g["mae"] for g in group)
        index.append(tr([f'<a href="#batch-{number}">{label}</a>', f"{base:.3f}", f"{model:.3f}",
                         change(base - model), sum(g["gain"] > 0 for g in group)]))
        content.append(f'<h3 id="batch-{number}">{label}</h3>' + score_table(group, out) +
                       '<small><a href="#games">返回批次目录</a></small>')
    return table(["批次", "原 MAE", "模型 MAE", "改善", "误差下降局数"], index) + "".join(content)


def render(out, metrics, manifest, rows):
    records = manifest["records"]
    games = external_rows(metrics, records, rows)
    splits = metrics["splits"]
    external = splits["external"]
    uncertain = [f"第 {i} 轮" for i, m in enumerate(external["rounds"], 1) if m["ci"][0] <= 0 <= m["ci"][1]]
    caveat = "其中外测" + "、".join(uncertain) + "的区间包含零，尚无法确认这些轮次的改善方向。" if uncertain else ""
    sample_table = table(["用途", "对局", "种子", "局面", "误差下降局数"], [
        tr([label, f'{s["games"]:,}', f'{s["seeds"]:,}', f'{s["positions"]:,}',
            f'{s["improved"]:,} / {s["games"]:,}'])
        for key, label in SPLITS.items() for s in [splits[key]]
    ])
    historical = len(records) - len(games)
    match = escape(relative(manifest["match"], out))
    command = ("node --experimental-strip-types scripts/predict-castle-tree.mjs "
               f'{quote(relative(out, ROOT))} {quote(games[0]["replay"])} 7')
    return f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>姬路城 · 终局分差预测</title><style>{STYLE}</style></head>
<body><header><small>姬路城　/　CatBoost 离线评估</small>
<h1>从当前局面预测终局分差</h1>
<div class="hero">{headline("内部测试", splits["test"])}{headline("外部测试", splits["external"])}</div>
<p>箭头左侧是原 C++ 局面估值，右侧是用树模型修正后的估值。误差越小，预测越接近实战终局分差。</p>
</header>
<nav><a href="#errors">分轮误差</a><a href="#samples">样本划分</a><a href="#features">特征重要性</a>
<a href="#usage">C++ 校验与预测</a><a href="#games">外测逐局得分</a><a href="{match}/index.html">原始对战报告</a></nav>
<h2 id="errors">各轮的预测误差</h2>
<p>每局在 18 次完整骰子行动开始前各预测一次，每轮 6 次。目标为终局时 0 席总分减 1 席总分。MAE 取绝对误差的平均值，RMSE 对较大的偏差更敏感，单位均为分。</p>
{errors(splits)}
<p>改善量等于原 MAE 减去模型 MAE，正值表示误差下降。外部测试中有 <strong>{external["improved"]} / {external["games"]} 局</strong>的误差下降。{caveat}</p>
<p>95% 区间按开局种子整组重采样（bootstrap）5,000 次计算，同一种子的换座对局和局内各步始终一起抽取。外测的独立样本是 {external["seeds"]} 个种子。</p>
{resource_comparison(metrics.get("resourceCheck"))}
<h2 id="samples">样本如何划分</h2>
<p>历史样本为 Jaipur 完整批次中的 {historical:,} 局同模型自弈。按种子划分训练、验证与内部测试集。模型在训练集上最小化 RMSE，按验证集 MAE 选取最佳迭代，连续 {metrics.get("earlyStopping", 60)} 次迭代未改善时提前停止。外部测试来自另一次 {len(games)} 局换座对战，未参与拟合或选模。</p>
{sample_table}
<small>误差下降局数按每局 18 次预测的平均绝对误差比较。训练和验证数据参与模型开发，判断泛化表现应看两个测试集。</small>
<h2 id="features">模型依赖哪些局面特征</h2>
<p>CatBoost 用 {metrics["features"]} 个公开局面特征、{metrics["trees"]} 棵树估计原估值的偏差。除全局行动序号外，各特征取两席之差。预测时交换双方视角再计算一次，取两次修正值之差的一半，加回原估值。</p>
{importance_chart(metrics["importance"])}
<small>按模型重要性列出前 12 项，条形长度以最高项为准。重要性反映模型对特征的依赖，不能据此判断某个行动能多得几分。</small>
<h2 id="usage">C++ 导出校验与单局预测</h2>
<p>C++ 重放 {len(records):,} 局，共核对 {metrics["transitions"]:,} 步合法动作与双方七项终局计分。导出的 C++ 权重与 Python 模型在 {len(records) * 18:,} 个行动起点上的预测最大绝对差为 {metrics["cppMaxError"]:.3g} 分，校验容差为 0.000001 分。</p>
<p>在仓库根目录运行下面的命令，可查看外测第 1 局第 7 次骰子行动前的预测。末尾数字可改为 1 至 18，按双方实际行动顺序计数。</p>
<pre><code>{escape(command)}</code></pre>
<p>输出中的 <code>heuristic</code> 是原估值，<code>correction</code> 是树模型给出的修正量，<code>predicted</code> 是两者之和。正值预计 0 席领先，负值预计 1 席领先。</p>
<p>模型学习的是历史走法下的最终分差。回放误差下降不能证明换一种走法会更好，也不能直接推断接入搜索后的胜率。连锁支付、奖励等中间状态不在这次评估范围内。</p>
<nav><a href="games.csv" download>逐局误差 CSV</a><a href="positions.csv" download>逐步预测 CSV</a>
<a href="model.cbm" download>CatBoost 模型</a><a href="castle-tree-weights.hpp" download>C++ 权重</a>
<a href="metrics.json">指标 JSON</a><a href="manifest.json">存档清单</a></nav>
<h2 id="games">外测 {len(games)} 局的双方得分与预测误差</h2>
<p>每 10 局一批。点击批次查看每局双方的七项分数与回放。同局两席共享一组分差预测误差。实际胜负及搜索过程见<a href="{match}/index.html">原始对战报告</a>。</p>
{batches(games, out)}
<footer><a href="#errors">返回误差汇总</a>　<a href="#games">返回批次目录</a></footer>
</body></html>"""


def main():
    out = Path(sys.argv[1]).resolve()
    metrics = json.loads((out / "metrics.json").read_text(encoding="utf-8"))
    manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    with (out / "games.csv").open(encoding="utf-8-sig", newline="") as source:
        html = render(out, metrics, manifest, list(csv.DictReader(source)))
    (out / "index.html").write_text(html, encoding="utf-8")


if __name__ == "__main__":
    main()
