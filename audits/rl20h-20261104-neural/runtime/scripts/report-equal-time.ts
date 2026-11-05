import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { score, total } from "./native-runtime.ts";
import { replay } from "../src/game/storage.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const runPath =
  process.argv[2] ?? "audits/equal-time-normal-31000-1ba82d982885";
const directory = resolve(root, runPath);
const report = JSON.parse(
  readFileSync(resolve(directory, "summary.json"), "utf8"),
);
if (report.mode === "strategy-vs-frozen-current") {
  const { writeStrategyReport } = await import("./report-strategy.ts");
  await writeStrategyReport(directory, report);
  process.exit(0);
}
assert.equal(report.completed, report.plannedGames);
assert.equal(report.samples.length, 10);
assert.equal(
  report.productionCurrentSha256 ?? report.currentSha256,
  createHash("sha256")
    .update(readFileSync(resolve(root, "src/game/wasm/white-castle.wasm")))
    .digest("hex"),
);
const paired = Array.from({ length: report.pairs }, (_, i) => {
  const games = report.games.filter(
    (g: any) => g.seed === report.firstSeed + i,
  );
  assert.equal(games.length, 2);
  const actions = games.map(
    (g: any) =>
      JSON.parse(readFileSync(resolve(directory, g.replay), "utf8")).actions,
  );
  return {
    seed: report.firstSeed + i,
    identicalActions: JSON.stringify(actions[0]) === JSON.stringify(actions[1]),
    actionCounts: actions.map((a: unknown[]) => a.length),
  };
});
const samples = report.samples.map((selected: any) => {
  const game = report.games.find((g: any) => g.number === selected.number);
  assert.ok(game);
  assert.equal(game.seed, selected.seed);
  assert.equal(game.currentSeat, selected.currentSeat);
  const state = replay(
    JSON.parse(readFileSync(resolve(directory, game.replay), "utf8")),
  );
  assert.equal(state.phase, "over");
  assert.deepEqual(game.scores, [total(state, 0), total(state, 1)]);
  assert.deepEqual(game.breakdown, [score(state, 0), score(state, 1)]);
  const base = `screenshots/sample-${String(selected.sample).padStart(2, "0")}`;
  const paths = {
    blue: `${base}-blue-full.jpg`,
    red: `${base}-red-full.jpg`,
    score: `${base}-score-full.jpg`,
    table: `${base}-score.tsv`,
  };
  for (const name of [paths.blue, paths.red, paths.score]) {
    const bytes = readFileSync(resolve(directory, name));
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
  }
  const rows = readFileSync(resolve(directory, paths.table), "utf8")
    .trim()
    .split("\n")
    .slice(1);
  assert.equal(rows.length, 8);
  for (const row of rows) {
    const [key, blue, red] = row.split("\t");
    assert.equal(
      Number(blue),
      key === "合计" ? game.scores[0] : game.breakdown[0][key],
    );
    assert.equal(
      Number(red),
      key === "合计" ? game.scores[1] : game.breakdown[1][key],
    );
  }
  return { ...selected, ...game, screenshots: paths };
});
report.pairedReplayChecks = paired;
report.samplesWithEvidence = samples;
writeFileSync(
  resolve(directory, "summary.json"),
  JSON.stringify(report, null, 2) + "\n",
);
const f = (n: number) => n.toFixed(2);
const sourceName = (seat: number, currentSeat: number) =>
  seat === currentSeat ? "提速后" : "首次提交版";
const keys = Object.keys(samples[0].breakdown[0]);
const overview = report.games
  .map(
    (g: any) =>
      `<tr><td>${g.number}</td><td>${g.seed}</td><td>${g.currentSeat === 0 ? "青岚" : "赤松"}</td><td>${g.baselineScore}</td><td>${g.currentScore}</td><td>${g.currentScore - g.baselineScore}</td><td>${g.winnerVersion === "after" ? "提速后" : "首次提交版"}</td><td><a href="${g.replay}">存档</a></td></tr>`,
  )
  .join("");
const sections = samples
  .map(
    (g: any) =>
      `<section id="sample-${g.sample}"><h2>样本 ${g.sample} · 第 ${g.number} 局 · 种子 ${g.seed}</h2><p>青岚：${sourceName(0, g.currentSeat)} ${g.scores[0]} 分；赤松：${sourceName(1, g.currentSeat)} ${g.scores[1]} 分。两个席位均由 AI 控制，游戏界面沿用“你／AI”的席位称呼。</p><img src="${g.screenshots.blue}" alt="样本${g.sample}完整主版图、青岚个人领地与终局比分"><details><summary>查看赤松家完整终局视角</summary><img src="${g.screenshots.red}" alt="样本${g.sample}完整主版图、赤松个人领地与终局比分"></details><table><thead><tr><th>计分项目</th><th>青岚 · ${sourceName(0, g.currentSeat)}</th><th>赤松 · ${sourceName(1, g.currentSeat)}</th></tr></thead><tbody>${keys.map((k) => `<tr><td>${k}</td><td>${g.breakdown[0][k]}</td><td>${g.breakdown[1][k]}</td></tr>`).join("")}<tr><th>合计</th><th>${g.scores[0]}</th><th>${g.scores[1]}</th></tr></tbody></table><p><a href="${g.replay}" download>可重放存档</a> · <a href="${g.screenshots.blue}">青岚整页原图</a> · <a href="${g.screenshots.red}">赤松整页原图</a> · <a href="${g.screenshots.score}">实际计分面板整页截图</a></p></section>`,
  )
  .join("");
const samePairs = paired.filter((p) => p.identicalActions).length;
writeFileSync(
  resolve(directory, "index.html"),
  `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 相同思考预算对照</title><style>*{box-sizing:border-box}body{max-width:1240px;margin:auto;padding:28px;background:#f4f1e8;color:#263f35;font:16px/1.7 system-ui}section,.intro{background:#fffdf6;padding:24px;margin:24px 0;border:1px solid #d6cdbb;border-radius:8px}img{display:block;width:100%;height:auto;margin:18px 0}table{border-collapse:collapse;width:100%;font-size:14px}th,td{border-bottom:1px solid #ddd;padding:9px;text-align:right}th:first-child,td:first-child{text-align:left}a{color:#245e59}summary{cursor:pointer;padding:10px;background:#eef0e6}.overflow{overflow:auto}.note{background:#f5eddc;padding:14px}</style><h1>首次提交版与提速后 · 相同思考预算对照</h1><div class="intro"><p>真实运行 ${report.completed} 局：种子 ${report.firstSeed}–${report.firstSeed + report.pairs - 1}，每个种子交换座位各打一局。双方均为 ${report.difficulty}，每次完整骰子行动预算 ${report.diceBudgetMs / 1000} 秒，小选择共用计划及剩余预算。使用真实时钟，保留原来的采样／节点上限和提前停止；没有为了凑满时间而空等。独立 TS 引擎及两个 C++ 核心逐步核对全部对局，全部保存七项计分和存档。</p><table><thead><tr><th>指标</th><th>首次提交版</th><th>提速后</th></tr></thead><tbody><tr><td>胜局（同分按规则裁定）</td><td>${report.before.wins}/${report.completed}</td><td>${report.after.wins}/${report.completed}</td></tr><tr><td>平均终局分</td><td>${f(report.before.meanScore)}</td><td>${f(report.after.meanScore)}</td></tr><tr><td>最低／最高分</td><td>${report.before.minimumScore}／${report.before.maximumScore}</td><td>${report.after.minimumScore}／${report.after.maximumScore}</td></tr><tr><td>完整骰子行动平均实际耗时</td><td>${f(report.before.diceCoreMs.mean / 1000)} 秒</td><td>${f(report.after.diceCoreMs.mean / 1000)} 秒</td></tr><tr><td>骰子行动耗时 P95／最大值</td><td>${f(report.before.diceCoreMs.p95 / 1000)}／${f(report.before.diceCoreMs.max / 1000)} 秒</td><td>${f(report.after.diceCoreMs.p95 / 1000)}／${f(report.after.diceCoreMs.max / 1000)} 秒</td></tr><tr><td>骰子行动搜索节点</td><td>${report.before.diceNodes.toLocaleString("en-US")}</td><td>${report.after.diceNodes.toLocaleString("en-US")}</td></tr><tr><td>超出预算 50ms 以上的骰子行动</td><td>${report.before.diceActionsOverBudget}</td><td>${report.after.diceActionsOverBudget}</td></tr></tbody></table><p class="note">同一预算上限不代表实际耗时相同：算法可能先完成有限情景或达到其他停止条件。交换座位后，${samePairs}/${report.pairs} 组种子的完整行动记录相同。平均得分差（提速后−首次提交版）为 ${f(report.meanScoreDifference)} 分。本批次用于观察实际效果，样本量较小，不据此推断普遍棋力差异。</p><p>固定抽取 10 个种子中各一局、提速版本的席位交替；样本在运行前确定，无按结果筛选。以下均为本次对局导入实际游戏后的整页截图，逐张检查，并核对游戏计分面板的每个单元格。</p><p><a href="summary.json">完整数据、实际计时与全部计分</a> · <a href="selection.json">预先确定的采样及预算协议</a></p><details><summary>全部 ${report.completed} 局结果</summary><div class="overflow"><table><thead><tr><th>局</th><th>种子</th><th>提速后席位</th><th>首次提交版</th><th>提速后</th><th>分差</th><th>胜者</th><th>回放</th></tr></thead><tbody>${overview}</tbody></table></div></details><p>首次提交版 ${report.baselineSha256}<br>提速后 ${report.currentSha256}</p></div>${sections}</html>`,
);
if (report.mode === "current-vs-initial-fixed-time") {
  const build = JSON.parse(
    readFileSync(
      resolve(root, "audits/fixed-time-builds/manifest.json"),
      "utf8",
    ),
  );
  assert.equal(build.builds[0].wasmSha256, report.baselineSha256);
  assert.equal(build.builds[1].wasmSha256, report.currentSha256);
  report.fixedTimeBuild = build;
  writeFileSync(
    resolve(directory, "summary.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  const page = resolve(directory, "index.html");
  let html = readFileSync(page, "utf8");
  html = html
    .replaceAll("相同思考预算对照", "固定 5 秒实际思考对照")
    .replace(
      "使用真实时钟，保留原来的采样／节点上限和提前停止；没有为了凑满时间而空等。",
      "两版均使用独立的固定时间测试构建：每次骰子行动实际搜索 5 秒，解除顶层情景数及节点数的提前封顶，不扣除主搜索预留时间；小选择共用剩余预算，超时后的意外分支只做相同的一步回退。唯一合法动作可立即返回。开局和轮末选择沿用原控制，候选生成、模拟策略、随机情景生成方式及估值不变。正式游戏源码和 Wasm 未作这些时间控制修改。",
    )
    .replace(
      "同一预算上限不代表实际耗时相同：算法可能先完成有限情景或达到其他停止条件。",
      "本轮以真实搜索截止时间为主要停止条件；表中累计耗时用来核实两版确实使用相同思考时间。",
    )
    .replace(
      "固定抽取 10 个种子中各一局、提速版本的席位交替；样本在运行前确定，无按结果筛选。",
      `共 ${report.pairs} 个种子、每个种子交换座位各打一局，全部 ${report.completed} 局均交付终局截图和计分，无按结果筛选。`,
    )
    .replace(
      "<tr><td>骰子行动搜索节点</td>",
      `<tr><td>每次骰子行动完成情景批次中位数</td><td>${report.before.diceWorlds.median}</td><td>${report.after.diceWorlds.median}</td></tr><tr><td>骰子行动搜索节点</td>`,
    );
  writeFileSync(page, html);
}
console.log(
  JSON.stringify(
    {
      output: runPath,
      wins: [report.before.wins, report.after.wins],
      means: [report.before.meanScore, report.after.meanScore],
      samePairs,
    },
    null,
    2,
  ),
);
