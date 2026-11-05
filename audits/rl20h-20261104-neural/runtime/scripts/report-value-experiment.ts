import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "./native-runtime.ts";
const dir = resolve(process.argv[2] ?? "audits/rl-value-20261104");
const read = (p: string) => JSON.parse(readFileSync(resolve(dir, p), "utf8"));
const hash = (p: string) =>
  createHash("sha256")
    .update(readFileSync(resolve(dir, p)))
    .digest("hex");
const s = read("summary.json"),
  m = read("model.json"),
  validation = read("validation.json"),
  trainingAnalysis = read("training-analysis.json");
assert.equal(s.completed, 10);
assert.equal(s.plannedGames, 10);
assert.equal(s.samples.length, 10);
assert.equal(hash("before.wasm"), s.baselineSha256);
assert.equal(hash("after.wasm"), s.currentSha256);
assert.equal(
  hash("candidate-source.cpp"),
  read("wasm-build.json").sourceSha256,
);
const [before, after] = await Promise.all(
  ["before.wasm", "after.wasm"].map((n) =>
    instantiateCore(readFileSync(resolve(dir, n))),
  ),
);
const labels = [
  "家族分",
  "钱币与印章",
  "剩余资源",
  "岁时影响力",
  "家臣",
  "武士",
  "园丁",
];
let replayedTransitions = 0;
for (const g of s.games) {
  const save = read(g.replay);
  let state = newGame(save.config);
  for (const a of save.actions) {
    const n = before.advance(state, a);
    assert.deepEqual(after.advance(state, a), n);
    state = n;
    replayedTransitions++;
  }
  assert.equal(state.phase, "over");
  const sc = before.scores(state);
  assert.deepEqual(after.scores(state), sc);
  assert.deepEqual(
    sc.map((v) => v.reduce((a, b) => a + b, 0)),
    g.scores,
  );
  assert.deepEqual(
    sc.map((v) => Object.fromEntries(labels.map((l, i) => [l, v[i]]))),
    g.breakdown,
  );
  assert.equal(g.macros.length, 18);
  assert.ok(!m.trainSeeds.includes(g.seed));
  assert.ok(!m.validationSeeds.includes(g.seed));
}
const paired = s.pairMeanScoreDifferences.map((p: any) => {
  assert.equal(p.completed, 2);
  return p.meanDifference;
});
const se = Math.sqrt(
  paired.reduce(
    (n: number, v: number) => n + (v - s.meanScoreDifference) ** 2,
    0,
  ) /
    4 /
    5,
);
const ci = [
  s.meanScoreDifference - 2.776 * se,
  s.meanScoreDifference + 2.776 * se,
];
const rootCoverage = Object.fromEntries(
  ["before", "after"].map((version) => {
    const roots = s.games
      .flatMap((g: any) => g.timings)
      .filter(
        (t: any) =>
          t.version === version &&
          t.kind === "dice" &&
          t.phase === "turn" &&
          t.nodes > 0,
      );
    const sum = (field: string) =>
      roots.reduce((n: number, t: any) => n + (t.diagnostics?.[field] ?? 0), 0);
    return [
      version,
      {
        searched: roots.length,
        legalFirstActions: sum("legalActions"),
        generatedRoots: sum("generatedRoots"),
        retainedRoots: sum("retainedRoots"),
        comparedRoots: sum("comparedRoots"),
        noCompleteCommonScenario: roots.filter(
          (t: any) =>
            t.diagnostics.candidates > 1 && t.diagnostics.worlds === 0,
        ).length,
        fixedSamplingStops: roots.filter((t: any) => t.diagnostics.reason === 2)
          .length,
        exactTerminalStops: roots.filter((t: any) => t.diagnostics.reason === 5)
          .length,
      },
    ];
  }),
);
const reason =
  s.meanScoreDifference <= 0
    ? "新种子实战平均分差未改善，保留为实验，不替换默认 AI。"
    : "十局探索样本不足以确立稳定提升，保留为实验，不替换默认 AI。";
const report = {
  ...s,
  method: m.method,
  trainingGames: m.trainSeeds.length,
  validationGames: m.validationSeeds.length,
  validationMetrics: {
    baselineRMSE: m.baselineValidationRMSE,
    modelRMSE: m.validationRMSE,
  },
  acceptance: "not-adopted",
  acceptanceReason: reason,
  paired95Interval: ci,
  replayedTransitions,
  validation,
  rootCoverage,
  trainingAnalysis,
  limitations: [
    "离线历史混合策略的 TD 价值学习，尚未进行持续自我对弈迭代",
    "验证集用于选超参数；新种子对局才是独立测试",
    "五个种子对、十局，区间仅作探索描述",
    "48 个特征含原有静态效果估值，未直接编码公开骰子、点位占用与完整牌面组合，不能充分表达机会差异",
    "真实时钟实验，搜索工作量可因模型计算成本和路线而变化",
  ],
};
writeFileSync(
  resolve(dir, "report.json"),
  JSON.stringify(report, null, 2) + "\n",
);
const f = (n: number) => n.toFixed(2);
const overview = s.games
  .map(
    (g: any) =>
      `<tr><td><a href="#game-${g.number}">${g.number}</a></td><td>${g.seed}</td><td>${g.currentSeat + 1}</td><td>${g.baselineScore}</td><td>${g.currentScore}</td><td>${g.currentScore - g.baselineScore}</td><td>${g.winnerVersion === "after" ? "学习版" : "默认版"}</td><td><a href="${g.replay}">重放</a> · <a href="games/game-${g.number}.json">计分与搜索记录</a></td></tr>`,
  )
  .join("");
const details = s.games
  .map(
    (g: any) =>
      `<section id="game-${g.number}"><h2>第 ${g.number} 局 · 种子 ${g.seed}</h2><p>学习版席位 ${g.currentSeat + 1}。<a href="${g.replay}">完整可重放存档</a></p><table><tr><th>得分项目</th><th>默认版</th><th>学习版</th></tr>${labels.map((l) => `<tr><td>${l}</td><td>${g.breakdown[1 - g.currentSeat][l]}</td><td>${g.breakdown[g.currentSeat][l]}</td></tr>`).join("")}<tr><th>合计</th><th>${g.baselineScore}</th><th>${g.currentScore}</th></tr></table></section>`,
  )
  .join("");
const budget = ["before", "after"]
  .map(
    (v) =>
      `<tr><td>${v === "before" ? "默认版" : "学习版"}</td><td>${f(s[v].diceCoreMs.mean / 1000)}</td><td>${f(s[v].diceCoreMs.max / 1000)}</td><td>${s[v].diceActionsOverBudget}</td><td>${s[v].nodes}</td></tr>`,
  )
  .join("");
const coverageTable = `<h2>合法首动作覆盖</h2><p>仅统计进入搜索的落骰前决策，缓存连锁不重复计数。覆盖率用于检查搜索范围，不能作为棋力指标。所有原始诊断保存在逐局 JSON 中。</p><table><tr><th>版本</th><th>搜索次数</th><th>合法首动作合计</th><th>生成完整链的首动作</th><th>保留首动作</th><th>完成终局比较的首动作</th><th>未完成共同情景</th><th>固定采样上限停止</th></tr>${[
  "before",
  "after",
]
  .map((v) => {
    const c = rootCoverage[v];
    return `<tr><td>${v === "before" ? "默认版" : "学习版"}</td><td>${c.searched}</td><td>${c.legalFirstActions}</td><td>${c.generatedRoots}</td><td>${c.retainedRoots}</td><td>${c.comparedRoots}</td><td>${c.noCompleteCommonScenario}</td><td>${c.fixedSamplingStops}</td></tr>`;
  })
  .join("")}</table>`;
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 离线 TD 价值学习实验</title><style>body{max-width:1100px;margin:32px auto;padding:0 24px;font:16px/1.7 system-ui;color:#203b36;background:#f5f3eb}section{background:white;padding:22px;margin:24px 0}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}td,th{padding:8px;border-bottom:1px solid #ddd;text-align:right}td:first-child,th:first-child{text-align:left}a{color:#186b62}.note{padding:18px;background:#e9e1cb}code{overflow-wrap:anywhere}</style><h1>姬路城 · 离线 TD(λ) 价值学习实验</h1><p class="note">${reason}</p><p>5 个新种子交换座位，共 10 局；所有对局均展示七项得分与重放，未生成截图。C++ 是唯一规则、合法动作、转移和计分实现。</p><h2>结果</h2><p>学习版胜 ${s.after.wins}/10，默认版胜 ${s.before.wins}/10（同分按规则裁定）；学习版平均分 ${f(s.after.meanScore)}，默认版 ${f(s.before.meanScore)}。学习版−默认版平均分差 <strong>${f(s.meanScoreDifference)}</strong>，按五个种子对计算的近似 95% t 区间 [${f(ci[0])}, ${f(ci[1])}]。同一对的两局相关，不能当十个独立样本。</p><h2>方法与数据</h2><p>70 局历史对局，按 seed % 5 == 0 留出 14 局验证，56 局训练，整局不跨集合。训练先拟合终局分差修正，再做 8 轮 fitted TD(λ)，λ=0.9，仅在完整行动边界衰减轨迹，连锁支付与领奖不各自衰减。每局训练总权重相同。线性模型包含 24 个公开特征的两个剩余行动阶段基，共 48 项；模型对双方使用同一组权重，终局修正严格为零。</p><p>特征包含七项当前计分、五类资源、影响力、各层人物数、园丁和武士数、灯笼／庭园效果估值、演武场倍率、剩余行动和行动玩家；其中效果估值沿用已有静态函数。无隐藏牌序、未来 RNG、种子或临时卡牌编号。模型只是修正搜索中途估值，候选覆盖、通用搜索、随机情景生成和最终真实计分保持原实现。</p><p>验证集用于挑选岭系数与修正强度：ridge=${m.ridge}，strength=${m.strength}。验证分差预测 RMSE ${f(m.baselineValidationRMSE)} → ${f(m.validationRMSE)}；该指标不等于胜率。新测试种子 47000–47004 均未参与训练或选择。该实验是历史策略的离线价值学习，尚未完成在线自我对弈改进闭环。</p><h2>完整行动预算</h2><p>双方沿用正式标准难度：一次完整骰子行动共 5 秒，连锁选择复用计划和剩余时间。保留缓存、唯一合法动作和确定终局的提前结束。搜索工作量受模型开销和实际路线影响；未开启随机情景生成复用。</p><table><tr><th>版本</th><th>平均秒</th><th>最大秒</th><th>超预算 50ms 次数</th><th>搜索节点</th></tr>${budget}</table><h2>全部 10 局</h2><table><tr><th>局</th><th>种子</th><th>学习席位</th><th>默认分</th><th>学习分</th><th>分差</th><th>胜者</th><th>存档</th></tr>${overview}</table>${details}<h2>验证与限制</h2><p>历史轨迹 ${validation.transitions} 次转移逐步核对合法动作、状态与计分；${validation.predictions} 次编译模型预测与导出系数核对，${validation.terminals} 次终局值严格等于真实分数；修改隐藏牌序及 RNG 不改变模型特征或预测。新测试全部 ${replayedTransitions} 次转移由两份 C++ 核心重放核对。训练与测试计分均未使用 TS 规则裁判。</p><ul>${report.limitations.map((l: string) => `<li>${l}</li>`).join("")}</ul><p><a href="report.json">完整报告数据</a> · <a href="model.json">权重与验证网格</a> · <a href="trajectories.json">训练轨迹及来源散列</a> · <a href="protocol.json">实验协议</a> · <a href="validation.json">验证结果</a> · <a href="selection.json">预定测试局</a> · <a href="candidate-source.cpp">候选 C++</a> · <a href="wasm-build.json">构建清单</a> · <a href="after.wasm">候选 Wasm</a> · <a href="before.wasm">默认 Wasm 快照</a></p><p>默认源文件和正式 Wasm 保持原样。默认散列 <code>${s.baselineSha256}</code>；候选散列 <code>${s.currentSha256}</code>。</p></html>`;
const trainingNote = `<h2>TD 更新的单独诊断</h2><p>在最终选定的同一岭系数下，仅做监督式终局拟合的热身模型，验证 RMSE 为 ${f(trainingAnalysis.mcWarmStartValidationRMSEAtChosenRidge)}；TD 更新后为 ${f(trainingAnalysis.frozenTDValidationRMSE)}。因此，TD 这一步并未改善这项验证指标，不能把本轮对战结果归因于强化学习更新。热身模型没有另做独立实战对照；该诊断也使用已参与调参的验证集。<a href="training-analysis.json">完整诊断</a></p>`;
writeFileSync(
  resolve(dir, "index.html"),
  html.replace(
    "<h2>全部 10 局</h2>",
    trainingNote + coverageTable + "<h2>全部 10 局</h2>",
  ),
);
console.log(
  JSON.stringify({
    games: 10,
    wins: s.after.wins,
    meanDifference: s.meanScoreDifference,
    ci,
    replayedTransitions,
    report: resolve(dir, "index.html"),
  }),
);
