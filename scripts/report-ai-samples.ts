import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { replay } from "../src/game/storage.ts";
import { score, total, ranking } from "../src/game/engine.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import type { Save } from "../src/game/types.ts";

const root = new URL("../", import.meta.url);
const selection = JSON.parse(
  readFileSync(new URL("audits/ai-sample-10-selection.json", root), "utf8"),
);
const bytes = readFileSync(new URL("src/game/wasm/white-castle.wasm", root));
assert.equal(
  createHash("sha256").update(bytes).digest("hex"),
  selection.currentSha256,
);
const core = await instantiateCore(bytes);
const games = [];
for (const selected of selection.games) {
  const save = JSON.parse(
    readFileSync(new URL(selected.replay, root), "utf8"),
  ) as Save;
  const s = replay(save);
  assert.equal(s.phase, "over");
  assert.equal(s.config.seed, selected.seed);
  assert.deepEqual(core.scores(s), [
    Object.values(score(s, 0)),
    Object.values(score(s, 1)),
  ]);
  const base = `screenshots/sample-${String(selected.number).padStart(2, "0")}-${selected.seed}`;
  const screenshot = `${base}-full.jpg`,
    scoreScreenshot = `${base}-score.jpg`;
  for (const name of [screenshot, scoreScreenshot]) {
    const image = readFileSync(new URL(`audits/${name}`, root));
    assert.equal(
      image.readUInt16BE(0),
      0xffd8,
      `${name} must be an actual JPEG screenshot`,
    );
  }
  // Cross-check every UI table cell against the independent replay referee.
  const rows = readFileSync(new URL(`audits/${base}-score.txt`, root), "utf8")
    .trim()
    .split("\n")
    .slice(1);
  for (const row of rows) {
    const [name, first, second] = row.split("\t");
    assert.equal(
      Number(first),
      name === "合计" ? total(s, 0) : score(s, 0)[name],
    );
    assert.equal(
      Number(second),
      name === "合计" ? total(s, 1) : score(s, 1)[name],
    );
  }
  assert.equal(rows.length, 8);
  games.push({
    number: selected.number,
    seed: selected.seed,
    seat: selected.seat,
    score: total(s, selected.seat),
    opponentScore: total(s, 1 - selected.seat),
    breakdown: score(s, selected.seat),
    opponentBreakdown: score(s, 1 - selected.seat),
    won: ranking(s)[0] === selected.seat,
    passed: total(s, selected.seat) >= 40,
    screenshot,
    scoreScreenshot,
    replay: selected.replay.replace(/^audits\//, ""),
  });
}
assert.equal(games.length, 10);
const summary = {
  currentSha256: selection.currentSha256,
  sampling: selection.method,
  count: 10,
  minimum: Math.min(...games.map((g) => g.score)),
  mean: games.reduce((n, g) => n + g.score, 0) / 10,
  passed: games.filter((g) => g.passed).length,
  wins: games.filter((g) => g.won).length,
  games,
};
writeFileSync(
  new URL("audits/ai-sample-10.json", root),
  JSON.stringify(summary, null, 2) + "\n",
);
const keys = Object.keys(games[0].breakdown);
const escape = (s: unknown) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
const header = `<tr><th>局</th><th>种子</th>${keys.map((k) => `<th>${escape(k)}</th>`).join("")}<th>新 AI 总分</th><th>对手</th><th>40 分线</th></tr>`;
const table = games
  .map(
    (g) =>
      `<tr class="${g.passed ? "" : "failed"}"><td><a href="#game-${g.number}">${g.number} · 图</a></td><td>${g.seed}</td>${keys.map((k) => `<td>${g.breakdown[k]}</td>`).join("")}<td><b>${g.score}</b></td><td>${g.opponentScore}</td><td>${g.passed ? "通过" : "未通过"}</td></tr>`,
  )
  .join("");
const cards = games
  .map(
    (g) =>
      `<section id="game-${g.number}"><div class="section-head"><h2>第 ${g.number} 局 · 种子 ${g.seed}</h2><span class="${g.passed ? "badge" : "badge fail"}">新 AI ${g.score} 分 · ${g.passed ? "≥40" : "未达到40"}</span></div><p>新 AI 为赤松家（红色），对手为旧版标准 AI 青岚家（蓝色）。比分：青岚 ${g.opponentScore} : 赤松 ${g.score}。</p><a href="${g.screenshot}" target="_blank"><img class="board" src="${g.screenshot}" alt="第${g.number}局完整终局：主版图、赤松家个人领地与最终总分" loading="lazy"></a><div class="score-wrap"><table><thead><tr><th>计分项目</th><th>新 AI · 赤松家</th><th>对手 · 青岚家</th></tr></thead><tbody>${keys.map((k) => `<tr><th>${escape(k)}</th><td>${g.breakdown[k]}</td><td>${g.opponentBreakdown[k]}</td></tr>`).join("")}<tr class="total"><th>合计</th><td>${g.score}</td><td>${g.opponentScore}</td></tr></tbody></table><div class="links"><a href="${g.screenshot}" target="_blank">查看完整原图</a><a href="${g.scoreScreenshot}" target="_blank">游戏计分面板原图</a><a href="${g.replay}" download>下载可重放存档</a></div></div></section>`,
  )
  .join("");
writeFileSync(
  new URL("audits/ai-sample-10.html", root),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>姬路城 · 10 局终局截图与计分</title><style>*{box-sizing:border-box}body{margin:0;background:#f2efe6;color:#233b35;font:15px/1.7 system-ui,sans-serif}main{max-width:1300px;margin:auto;padding:32px 24px}h1{font:600 32px/1.3 Georgia,serif;margin:0 0 12px}h2{font-size:23px;margin:0}p{color:#5b6a5f}a{color:#255f59;text-underline-offset:3px}.intro,section{background:#fffdf5;border:1px solid #d9d0b8;border-radius:10px;padding:24px;margin-bottom:28px;scroll-margin-top:20px}.stats{display:flex;gap:18px;flex-wrap:wrap}.stats div{border-left:3px solid #ac8452;padding:4px 18px}.stats b{display:block;font-size:26px}.warn{color:#aa382f;font-weight:600}.table-scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:10px 12px;border-bottom:1px solid #e3dccb;text-align:right;white-space:nowrap}th:first-child,td:first-child{text-align:left}thead{background:#eef0e6}.failed{background:#fae9e2}.section-head{display:flex;justify-content:space-between;gap:14px;align-items:center}.badge{background:#e8eee1;padding:5px 12px;border-radius:18px;font-weight:600;white-space:nowrap}.fail{background:#fae2d9;color:#a3332b}.board{display:block;width:100%;height:auto;border:1px solid #d9d0bd;border-radius:6px}.score-wrap{margin-top:22px;display:grid;grid-template-columns:minmax(0,3fr) minmax(180px,1fr);gap:24px}.total{font-weight:700;background:#eef0e6}.links{display:flex;flex-direction:column;gap:14px;align-self:center}.small{font-size:12px;color:#788075}footer{color:#788075;font-size:12px}@media(max-width:700px){main{padding:14px}section,.intro{padding:14px}.section-head{align-items:flex-start;flex-direction:column}.score-wrap{grid-template-columns:1fr}h1{font-size:26px}th,td{padding:8px}table{font-size:12px}}</style></head><body><main><div class="intro"><h1>10 局完整终局截图与逐项计分</h1><p>按预先选定的 10 个不同种子取样，未按分数筛选。标准档；红色赤松家使用本次新 AI，蓝色青岚家为旧版标准 AI。点击图片可查看完整原尺寸。</p><div class="stats"><div>样本数<b>10 局</b></div><div>最低分<b>${summary.minimum}</b></div><div>平均分<b>${summary.mean.toFixed(1)}</b></div><div>达到 40 分<b>${summary.passed}/10</b></div><div>胜局<b>${summary.wins}/10</b></div></div><p class="warn">本次样本有 ${10 - summary.passed} 局低于 40 分，40 分死线尚未全部通过。</p><div class="table-scroll"><table><thead>${header}</thead><tbody>${table}</tbody></table></div><p class="small">以下均为实际游戏终局整页截图；逐项分数已与游戏计分面板、独立 TS 回放及 C++ 计分交叉核对。AI 构建：${summary.currentSha256.slice(0, 12)}。</p></div>${cards}<footer>2026-11-03 · The White Castle · 非官方实现 · 原版美术 © Devir / Joan Guardiet</footer></main></body></html>`,
);
console.log(
  JSON.stringify(
    {
      count: summary.count,
      minimum: summary.minimum,
      mean: summary.mean,
      passed: summary.passed,
      wins: summary.wins,
      scores: games.map((g) => ({
        number: g.number,
        seed: g.seed,
        score: g.score,
        breakdown: g.breakdown,
      })),
    },
    null,
    2,
  ),
);
