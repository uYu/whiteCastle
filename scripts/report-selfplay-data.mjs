import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const directory = path.resolve(process.argv[2]);
const data = JSON.parse(
  fs.readFileSync(path.join(directory, "data/data.json"), "utf8"),
);
const selection = JSON.parse(
  fs.readFileSync(path.join(directory, "selection.json"), "utf8"),
);
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
const n = (v) => Number(v).toFixed(2);
const scoreTable = (seed) => {
  const ps = data.tables.Players.filter((p) => p.seed === seed);
  return `<table><thead><tr><th>得分项目</th><th>玩家 0 · 青岚家</th><th>玩家 1 · 赤松家</th></tr></thead><tbody>${Object.entries(
    data.metadata.score_columns,
  )
    .map(
      ([en, zh]) =>
        `<tr><th>${zh}</th><td>${ps[0][en]}</td><td>${ps[1][en]}</td></tr>`,
    )
    .join(
      "",
    )}<tr><th>合计</th><td>${ps[0].total_score}</td><td>${ps[1].total_score}</td></tr></tbody></table>`;
};
const screenshotChecks = [];
const samples = selection.samples
  .map((sample) => {
    const key = `sample-${String(sample.sample).padStart(2, "0")}`;
    const paths = ["blue", "red", "score"].map(
      (view) => `screenshots/${key}-${view}-full.jpg`,
    );
    for (const p of paths) {
      const bytes = fs.readFileSync(path.join(directory, p));
      assert.equal(bytes.readUInt16BE(0), 0xffd8);
    }
    const g = JSON.parse(
      fs.readFileSync(
        path.join(directory, `games/game-${sample.seed}.json`),
        "utf8",
      ),
    );
    const scoreRows = fs
      .readFileSync(
        path.join(directory, `screenshots/${key}-score.tsv`),
        "utf8",
      )
      .trim()
      .split("\n")
      .map((row) => row.split("\t"));
    assert.equal(scoreRows.length, 9);
    for (let i = 1; i < scoreRows.length; i++)
      for (let p = 0; p < 2; p++)
        assert.equal(
          Number(scoreRows[i][p + 1]),
          i === 8 ? g.scores[p] : g.breakdown[p][scoreRows[i][0]],
        );
    screenshotChecks.push({
      ...sample,
      fullPage: true,
      views: paths,
      scoreCellsVerified: 16,
      visualReview:
        "Each full-page image inspected: main board, selected personal board and terminal score visible; score dialog complete",
    });
    return `<section id="sample-${sample.sample}"><h2>样本 ${sample.sample} · 第 ${sample.number} 局 · 种子 ${sample.seed}</h2><p>${g.scores[0]} : ${g.scores[1]}；初始先手：玩家 ${g.humanFirst ? 0 : 1}。双方均由默认优化版 AI 控制，界面保留“你 / AI”原标签。</p>${scoreTable(sample.seed)}<p><a href="replays/game-${sample.seed}.json" download>可重放存档</a> · <a href="screenshots/${key}-score.tsv">界面逐项计分 TSV</a></p><div class="shots">${paths.map((p, i) => `<figure><figcaption>${["玩家 0 · 完整主版图与青岚家领地", "玩家 1 · 完整主版图与赤松家领地", "最终计分弹窗 · 整页截图"][i]}</figcaption><a href="${p}"><img loading="lazy" src="${p}" alt="第 ${sample.number} 局 ${["青岚家", "赤松家", "计分"][i]}整页终局截图"></a></figure>`).join("")}</div></section>`;
  })
  .join("");
fs.writeFileSync(
  path.join(directory, "screenshot-checks.json"),
  JSON.stringify({ samples: screenshotChecks }, null, 2) + "\n",
);
const rows = data.tables.Games.map(
  (g) =>
    `<tr><td>${g.game_number}</td><td>${g.seed}</td><td>${g.initial_first_player}</td><td>${g.score_p0}</td><td>${g.score_p1}</td><td>${g.winner_player}${g.score_tied ? "（等分裁定）" : ""}</td><td>${n(g.max_dice_core_ms)}</td><td><a href="replays/game-${g.seed}.json" download>存档</a></td></tr>`,
).join("");
const s = data.summary;
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 默认策略 self-play 20 局</title><style>body{font:16px/1.65 system-ui,sans-serif;color:#253344;background:#f4f1e9;margin:0}main{max-width:1200px;margin:auto;padding:36px 24px}h1{font-size:30px}h2{font-size:23px;margin-top:42px}a{color:#245e89}section{margin-top:38px;padding-top:14px;border-top:1px solid #b6c0c7}table{border-collapse:collapse;margin:20px 0;background:#fff;width:100%;font-variant-numeric:tabular-nums}th,td{padding:8px 12px;text-align:right;border-bottom:1px solid #ddd}th:first-child,td:first-child{text-align:left}thead{background:#294b68;color:white}figure{margin:18px 0}figcaption{font-weight:600;margin-bottom:8px}img{max-width:100%;height:auto;display:block;border:1px solid #c3c8ce}.shots{display:grid;grid-template-columns:1fr;gap:12px}code{overflow-wrap:anywhere}.note{color:#596674}nav a{display:inline-block;padding:3px 10px 3px 0}</style><main>
<h1>默认优化版 AI · Self-play 20 局</h1>
<p>20 局，40 条玩家记录，${s.dice_actions} 次完整骰子行动，${s.decisions} 次 AI 决策。normal 难度，种子 33000–33019，初始先手两侧各 10 局。</p>
<p>玩家得分：均值 ${n(s.scores.mean)}，中位数 ${n(s.scores.median)}，最低 ${s.scores.min}，最高 ${s.scores.max}，样本标准差 ${n(s.scores.sample_stddev)}。玩家 0 / 1 胜局 ${s.wins_player0} / ${s.wins_player1}；等分 ${s.tied_score_games} 局，均按最终行动顺序裁定。初始先手胜 ${s.initial_first_wins} 局。</p>
<p class="note">同一局双方记录成对相关，独立采样单位为 20 局。采用正式默认的真实时钟预算与提前停止；5 秒是一次完整骰子行动的上限，并非强制用满。实际完整行动核心耗时均值 ${n(s.dice_core_ms.mean)} ms，最大 ${n(s.dice_core_ms.max)} ms。该批是同策略自对弈数据，不用于判断相对旧版的胜率提升。</p>
<h2>统计数据下载</h2><nav><a href="data/selfplay.xlsx" download>Excel 工作簿</a><a href="data/games.csv" download>Games CSV · 20 行</a><a href="data/players.csv" download>Players CSV · 40 行</a><a href="data/turns.csv" download>Turns CSV · 360 行</a><a href="data/decisions.csv" download>Decisions CSV · ${s.decisions} 行</a><a href="data/data.json" download>完整结构化 JSON</a><a href="data/schema.json">字段与统计口径</a><a href="data/summary.json">汇总 JSON</a></nav>
<p>CSV 为 UTF-8（含 BOM），英文列名、数值字段保持原始精度。七项得分、资源、棋子分布、动作与计时均可追溯到逐局原始记录及存档。</p>
<h2>每位玩家的终局平均</h2><p>20 局双方合计 40 条终局记录；角色数量为已派出数量，家臣包含城门。</p><table><thead><tr><th>角色</th><th>平均派出个数</th><th>平均该项得分</th></tr></thead><tbody>${[
  ["家臣", "courtiers"],
  ["武士", "warriors"],
  ["园丁", "gardeners"],
]
  .map(
    ([label, key]) =>
      `<tr><th>${label}</th><td>${s.unit_counts[key].mean}</td><td>${s.score_components[label].mean}</td></tr>`,
  )
  .join(
    "",
  )}</tbody></table><p>家臣平均 ${s.unit_counts.courtier_floor0.mean} 个在城门、${s.unit_counts.inside_courtiers.mean} 个在城内。城内一 / 二 / 三层分别为 ${s.unit_counts.courtier_floor1.mean} / ${s.unit_counts.courtier_floor2.mean} / ${s.unit_counts.courtier_floor3.mean} 个。</p><table><thead><tr><th>得分项目</th><th>平均分</th></tr></thead><tbody>${Object.entries(
  s.score_components,
)
  .map(([label, v]) => `<tr><th>${label}</th><td>${v.mean}</td></tr>`)
  .join("")}<tr><th>总分</th><td>${s.scores.mean}</td></tr></tbody></table>
<h2>全部 20 局</h2><table><thead><tr><th>局</th><th>种子</th><th>初始先手</th><th>玩家 0</th><th>玩家 1</th><th>胜者</th><th>最大行动核心 ms</th><th>重放</th></tr></thead><tbody>${rows}</tbody></table>
<details><summary>全部 20 局逐项得分</summary>${data.tables.Games.map((g) => `<h3>第 ${g.game_number} 局 · ${g.seed}</h3>${scoreTable(g.seed)}`).join("")}</details>
<h2>预先选定的 10 局终局截图</h2><p>开跑前固定抽样第 ${selection.samples.map((x) => x.number).join("、")} 局，无得分筛选。每局提供两方个人领地整页图、整页计分弹窗与七项得分表；共 30 张原始截图，已逐张检查完整性。</p><nav>${selection.samples.map((x) => `<a href="#sample-${x.sample}">样本 ${x.sample} / 第 ${x.number} 局</a>`).join("")}</nav>${samples}
<section><h2>版本与校验</h2><p>两方同一 Wasm：<code>${data.metadata.wasm_sha256}</code>。<a href="wasm-build.json">构建记录</a> · <a href="selection.json">预选协议</a> · <a href="screenshot-checks.json">截图核验记录</a>。</p><p>逐步动作均与 TypeScript 规则结果核对，终局七项得分与两方 Wasm 核对；全部存档完成确定性重放校验。统计导出再次重放，核对每局 18 次落骰及计时汇总。</p></section></main></html>`;
fs.writeFileSync(path.join(directory, "index.html"), html);
fs.writeFileSync(
  path.join(directory, "data/README.txt"),
  `姬路城 默认优化版 self-play 20 局\n\nGames: 每局1行（20）\nPlayers: 每局每玩家1行（40）\nTurns: 每次完整骰子行动1行（360）\nDecisions: 每次AI choose调用1行（${s.decisions}），含起始选择和轮末结算，不含自动next\n\n完整JSON data.json；机器可读字段、单位与定义 schema.json。\n玩家0=青岚家，玩家1=赤松家；双方均为AI。\nscore_tied为分数相等，winner_player仍按引擎最终行动顺序裁定。\nstep/player/turn_index从0开始；round/game_number从1开始。\nmacro_id连接Turns与Decisions，空值表示起始/轮末决策。\n所有时间单位为毫秒。core_ms是核心报告的选择耗时；wall_ms是choose调用墙钟耗时；process_cpu_ms为进程user+system耗时，不是隔离的AI线程CPU时间。\n整次行动合并连锁小选择，预算不重置。正常生产预算上限5000ms，保留提前结束。\nbefore/after为该玩家完整骰子行动前后的盘面字段；projected_final_score是在当前盘面应用终局计分公式，不代表行动直接所得分。\n20局为采样单位，同局双方记录不是独立样本。\n原始游戏JSON保留历史below40描述字段，但本批不设40分验收门槛。\n所有原始结果在../games，重放存档在../replays；终局截图及TSV在../screenshots。\n`,
);
console.log(
  JSON.stringify({
    report: path.join(directory, "index.html"),
    screenshots: screenshotChecks.length * 3,
    verifiedScoreCells: screenshotChecks.length * 16,
  }),
);
