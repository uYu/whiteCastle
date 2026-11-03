import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { replay } from "../src/game/storage.ts";
import { score, total } from "../src/game/engine.ts";
import type { Save } from "../src/game/types.ts";

const root = new URL("../", import.meta.url);
const runPath = process.argv[2] ?? "audits/selfplay-normal-20000-0ae1bd21816d";
const directory = new URL(`${runPath}/`, root);
const selection = JSON.parse(
  readFileSync(new URL("selection.json", directory), "utf8"),
);
const hash = createHash("sha256")
  .update(readFileSync(new URL("src/game/wasm/white-castle.wasm", root)))
  .digest("hex");
assert.equal(selection.currentSha256, hash);
const games = readdirSync(new URL("games/", directory))
  .filter((n) => n.endsWith(".json"))
  .map((n) =>
    JSON.parse(readFileSync(new URL(`games/${n}`, directory), "utf8")),
  )
  .sort((a, b) => a.number - b.number);
assert.equal(games.length, 50);
assert.equal(new Set(games.map((g) => g.seed)).size, 50);
for (const game of games) {
  assert.equal(game.currentSha256, hash);
  assert.deepEqual(game.players, ["new AI", "new AI"]);
  const s = replay(
    JSON.parse(readFileSync(new URL(game.replay, root), "utf8")) as Save,
  );
  assert.equal(s.phase, "over");
  assert.deepEqual(game.scores, [total(s, 0), total(s, 1)]);
  assert.deepEqual(game.breakdown, [score(s, 0), score(s, 1)]);
  assert.equal(game.number, game.seed - selection.firstSeed + 1);
}
const samples = selection.samples.map(
  (selected: { sample: number; number: number; seed: number }) => {
    const game = games.find((g) => g.seed === selected.seed);
    assert.ok(game);
    const base = `screenshots/sample-${String(selected.sample).padStart(2, "0")}-${selected.seed}`;
    const blueImage = `${base}-blue-full.jpg`,
      redImage = `${base}-red-full.jpg`,
      scoreImage = `${base}-score.jpg`;
    for (const name of [blueImage, redImage, scoreImage])
      assert.equal(
        readFileSync(new URL(name, directory)).readUInt16BE(0),
        0xffd8,
      );
    const uiRows = readFileSync(new URL(`${base}-score.txt`, directory), "utf8")
      .trim()
      .split("\n")
      .slice(1);
    assert.equal(uiRows.length, 8);
    for (const row of uiRows) {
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
    return {
      sample: selected.sample,
      ...game,
      blueImage,
      redImage,
      scoreImage,
    };
  },
);
assert.equal(samples.length, 10);
const points = games.flatMap((g) => g.scores);
const wins = [
  games.filter((g) => g.winner === 0).length,
  games.filter((g) => g.winner === 1).length,
];
const below40 = games.flatMap((g) =>
  g.below40.map((p: { player: number; score: number }) => ({
    number: g.number,
    seed: g.seed,
    ...p,
  })),
);
const rawOutliers = games.flatMap((g) =>
  g.decisionTimings
    .filter((t: { elapsedMs: number }) => t.elapsedMs > 10000)
    .map((t: object) => ({ seed: g.seed, ...t })),
);
const macroTimes = games.flatMap(
  (g) => Object.values(g.macroTimesMs) as number[],
);
const timingDiagnostics = JSON.parse(
  readFileSync(new URL("timing-diagnostics.json", directory), "utf8"),
);
const bestGame = games.reduce((a, b) =>
  Math.max(...a.scores) >= Math.max(...b.scores) ? a : b,
);
const bestPlayer = bestGame.scores[0] >= bestGame.scores[1] ? 0 : 1;
const summary = {
  mode: "new-vs-new",
  difficulty: selection.difficulty,
  currentSha256: hash,
  count: games.length,
  playerScores: points.length,
  minimum: Math.min(...points),
  maximum: Math.max(...points),
  mean: points.reduce((a, b) => a + b, 0) / points.length,
  meansByPlayer: [0, 1].map(
    (i) => games.reduce((n, g) => n + g.scores[i], 0) / games.length,
  ),
  wins,
  firstPlayerWins: games.filter((g) => g.winner === (g.humanFirst ? 0 : 1))
    .length,
  tiedScoreGames: games.filter((g) => g.scores[0] === g.scores[1]).length,
  scoreFloor: 40,
  below40,
  matchesWithBelow40: games.filter((g) => g.below40.length > 0).length,
  floorPassed: below40.length === 0,
  dicePlacements: games.length * 18,
  timing: {
    rawMaximumDiceActionMs: Math.max(...macroTimes),
    rawOutlierCalls: rawOutliers.length,
    maximumDiceActionMsWithoutOutlier: Math.max(
      ...macroTimes.filter((n) => n <= 10000),
    ),
    remeasurements: timingDiagnostics.results,
    note: "Raw wall-clock measurements contain long correlated gaps. Representative decisions were remeasured separately; original actions, scores and timing records are retained. Remeasurements do not replace played games.",
  },
  sampling: selection.selectionMethod,
  samples,
  games,
};
writeFileSync(
  new URL("summary.json", directory),
  JSON.stringify(summary, null, 2) + "\n",
);
const keys = Object.keys(games[0].breakdown[0]);
const rows = games
  .map(
    (g) =>
      `<tr class="${g.below40.length ? "failed" : ""}"><td>${g.number}</td><td>${g.seed}</td><td>${g.humanFirst ? "青岚" : "赤松"}</td><td>${g.scores[0]}</td><td>${g.scores[1]}</td><td>${g.winner === 0 ? "青岚" : "赤松"}${g.scores[0] === g.scores[1] ? "（同分先手裁定）" : ""}</td><td>${g.below40.length ? "未通过" : "双方通过"}</td><td><a href="${g.replay.replace(runPath + "/", "")}" download>回放</a></td></tr>`,
  )
  .join("");
const sampleRows = samples
  .map(
    (g) =>
      `<tr><td><a href="#sample-${g.sample}">${g.sample} · 图</a></td><td>${g.number}</td><td>${g.seed}</td><td>${g.scores[0]}</td><td>${g.scores[1]}</td></tr>`,
  )
  .join("");
const cards = samples
  .map(
    (g) =>
      `<section id="sample-${g.sample}"><div class="section-head"><h2>样本 ${g.sample} · 第 ${g.number} 局 · 种子 ${g.seed}</h2><span class="badge">青岚 ${g.scores[0]} : 赤松 ${g.scores[1]}</span></div><p>双方均为同一版本新 AI（标准档）。图中“你的领地”是界面沿用的青岚席位名称，本次由 AI 自动操作。</p><a href="${g.blueImage}" target="_blank"><img class="board" src="${g.blueImage}" alt="样本${g.sample}完整终局及青岚家个人领地" loading="lazy"></a><details><summary>查看赤松家完整领地视角</summary><a href="${g.redImage}" target="_blank"><img class="board" src="${g.redImage}" alt="样本${g.sample}完整终局及赤松家个人领地" loading="lazy"></a></details><div class="score-wrap"><table><thead><tr><th>得分来源</th><th>青岚 · 新 AI</th><th>赤松 · 新 AI</th></tr></thead><tbody>${keys.map((k) => `<tr><th>${k}</th><td>${g.breakdown[0][k]}</td><td>${g.breakdown[1][k]}</td></tr>`).join("")}<tr class="total"><th>合计</th><td>${g.scores[0]}</td><td>${g.scores[1]}</td></tr></tbody></table><div class="links"><a href="${g.blueImage}" target="_blank">青岚视角原图</a><a href="${g.redImage}" target="_blank">赤松视角原图</a><a href="${g.scoreImage}" target="_blank">实际计分面板</a><a href="${g.replay.replace(runPath + "/", "")}" download>可重放存档</a></div></div></section>`,
  )
  .join("");
const baselineStyle =
  readFileSync(new URL("audits/ai-sample-10.html", root), "utf8").match(
    /<style>([\s\S]*?)<\/style>/,
  )?.[1] ??
  "body{font-family:system-ui}img{max-width:100%}table{border-collapse:collapse}td,th{padding:8px;border:1px solid #ccc}";
const timingRange = timingDiagnostics.results.map(
  (r: { remeasuredWallMs: number }) => r.remeasuredWallMs / 1000,
);
writeFileSync(
  new URL("index.html", directory),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 新 AI 自对弈 50 局</title><style>${baselineStyle}details{margin:20px 0}summary{cursor:pointer;font-weight:600;padding:12px;background:#eef0e6;border-radius:5px}details .board{margin-top:12px}.timing-note{background:#f8edd7;padding:12px 16px;border-left:3px solid #b68643}.stats{margin:20px 0}</style></head><body><main><div class="intro"><h1>新 AI 对打 · 50 局</h1><p>双方运行同一份新版 C++ / WebAssembly 核心，标准档；种子 ${selection.firstSeed}–${selection.lastSeed}，每局初始先手交替。每步与独立 TypeScript 规则交叉核对，全部对局保存回放及双方七项得分。</p><div class="stats"><div>完整对局<b>50 局</b></div><div>个人得分范围<b>${summary.minimum}–${summary.maximum}</b></div><div>平均个人得分<b>${summary.mean.toFixed(2)}</b></div><div>低于 40 分<b>${below40.length}/100</b></div><div>青岚 : 赤松胜局<b>${wins[0]} : ${wins[1]}</b></div></div><p>${summary.floorPassed ? "本批次 100 份个人得分均达到 40 分。" : `本批次有 ${below40.length} 份个人得分未达到 40 分。`}最高分为第 ${bestGame.number} 局种子 ${bestGame.seed} 的${bestPlayer === 0 ? "青岚家" : "赤松家"} ${summary.maximum} 分。总共完成 ${summary.dicePlacements} 次落骰；${summary.tiedScoreGames} 局总分相同，已按规则用终局先手顺序裁定。</p><p class="timing-note">计时说明：原始墙钟记录有 ${rawOutliers.length} 次异常长间隔。选取 ${timingRange.length} 个代表局面独立复测，耗时 ${Math.min(...timingRange).toFixed(2)}–${Math.max(...timingRange).toFixed(2)} 秒。原始对局得分、行动和计时均保留；这批数据无法直接用异常墙钟值验证思考预算。<a href="timing-diagnostics.json">计时复测记录</a></p><details><summary>展开全部 50 局逐局比分</summary><div class="table-scroll"><table><thead><tr><th>局</th><th>种子</th><th>初始先手</th><th>青岚</th><th>赤松</th><th>胜者</th><th>40 分线</th><th>存档</th></tr></thead><tbody>${rows}</tbody></table></div></details><h2>固定抽样 10 局 · 完整截图与计分</h2><p>每隔 5 局取一局，样本在对局开始前确定，没有按分数挑选。每局保留双方个人领地视角和原始计分面板。</p><table><thead><tr><th>样本</th><th>比赛局号</th><th>种子</th><th>青岚</th><th>赤松</th></tr></thead><tbody>${sampleRows}</tbody></table><p class="small">双方 AI 哈希：${hash}。<a href="summary.json">完整统计与50局计分明细</a></p></div>${cards}<footer>2026-11-03 · The White Castle · 非官方实现 · 原版美术 © Devir / Joan Guardiet</footer></main></body></html>`,
);
console.log(
  JSON.stringify(
    {
      count: summary.count,
      minimum: summary.minimum,
      maximum: summary.maximum,
      mean: summary.mean,
      wins: summary.wins,
      firstPlayerWins: summary.firstPlayerWins,
      below40: summary.below40,
      timingOutliers: rawOutliers.length,
      sampleScores: samples.map((g) => ({
        sample: g.sample,
        number: g.number,
        seed: g.seed,
        scores: g.scores,
        breakdown: g.breakdown,
      })),
    },
    null,
    2,
  ),
);
