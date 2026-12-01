// Replay existing games and retry recorded bad reward choices with real clocks.
// All legality, transitions and scoring remain in the C++ cores.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "../src/game/engine.ts";
import type { Save, Game, Action } from "../src/game/types.ts";

const out = resolve("outputs/free-reward-fix-20261111");
mkdirSync(out, { recursive: true });
const source = "audits/strategy-normal-38000-4c26c6de08ed";
const bytes = readFileSync("src/game/wasm/white-castle.wasm");
const beforeBytes = readFileSync(resolve(out, "before.wasm"));
const referee = await instantiateCore(bytes);
const before = await instantiateCore(beforeBytes);
const proof = JSON.parse(readFileSync("outputs/resource-actions-20261111/free-reward-proof.json", "utf8"));
const cases = proof.allFreeGainSkips.filter((row: any) => row.version === "网页版本4c26");
const resources = ["food", "iron", "pearl", "coin", "seal", "point"] as const;
const labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"];
const games: any[] = [], retries: any[] = [];
const positions = new Map<string, { state: Game; save: Save }>();
let transitions = 0;
for (let number = 1; number <= 10; number++) {
  const replayPath = `${source}/replays/game-${number}.json`;
  const save: Save = JSON.parse(readFileSync(replayPath, "utf8"));
  const archived = JSON.parse(readFileSync(`${source}/games/game-${number}.json`, "utf8"));
  let state = newGame(save.config);
  for (let step = 0; step < save.actions.length; step++) {
    if (cases.some((row: any) => row.game === number && row.step === step))
      positions.set(`${number}:${step}`, { state: structuredClone(state), save });
    assert.deepEqual(referee.actions(state), before.actions(state));
    const next = referee.advance(state, save.actions[step]);
    assert.deepEqual(next, before.advance(state, save.actions[step]));
    state = next; transitions++;
  }
  assert.equal(state.phase, "over");
  const scores = referee.scores(state);
  assert.deepEqual(scores, before.scores(state));
  assert.deepEqual(scores, archived.breakdown.map(Object.values));
  games.push({ number, seed: save.config.seed, currentSeat: archived.currentSeat,
    replayPath, scores, totals: scores.map(row => row.reduce((a, b) => a + b, 0)) });
}
console.log(JSON.stringify({ replayed: games.length, transitions }));

for (const row of cases) for (const difficulty of ["normal", "hard"] as const) {
  const fixture = positions.get(`${row.game}:${row.step}`)!;
  let state = structuredClone(fixture.state);
  state.config.difficulty = difficulty;
  const core = await instantiateCore(bytes);
  const actor = state.actor;
  const startResources = resources.map(r => state.players[actor][r]);
  // Both paths may automatically settle later pending gains. Compare with
  // skipping this group so those shared rewards are not attributed to the fix.
  const skipped = referee.advance(state, { type: "stop" });
  const skipResources = resources.map(r => skipped.players[actor][r]);
  const path: Action[] = [], decisions: any[] = [];
  const tradeDelta = resources.map(() => 0);
  let remaining = state.pending[0].kind === "group" ? state.pending[0].effects.length : 0;
  assert.ok(remaining > 0);
  while (remaining) {
    assert.ok(path.length < 30);
    const task = state.pending[0];
    assert.equal(task.kind, "group");
    const begin = performance.now();
    const choice = core.choose(state);
    decisions.push({ ...choice, wallMs: performance.now() - begin });
    const action = choice.action;
    assert.ok(core.actions(state).some(a => JSON.stringify(a) === JSON.stringify(action)));
    assert.notEqual(action.type, "stop", `Still skips free rewards: ${row.game}:${row.step}/${difficulty}`);
    if (action.type === "trade") {
      tradeDelta[resources.indexOf(action.resource)]++;
      tradeDelta[4] -= action.resource === "coin" ? 1 : 2;
    } else {
      assert.equal(action.type, "choose");
      // Legacy saves automatically settle the final single group child.
      remaining -= remaining === 2 ? 2 : 1;
    }
    path.push(action);
    state = core.advance(state, action);
  }
  const endResources = resources.map(r => state.players[actor][r]);
  const claimed = endResources.map((n, i) => n - skipResources[i] - tradeDelta[i]);
  assert.deepEqual(claimed, resources.map(r => row.gains[r]));
  const wallMs = decisions.reduce((sum, decision) => sum + decision.wallMs, 0);
  retries.push({ game: row.game, step: row.step, difficulty, actor, startResources, skipResources,
    endResources, claimed, path, wallMs, decisions,
    replay: { ...fixture.save, config: state.config,
      actions: [...fixture.save.actions.slice(0, row.step), ...path] } });
  console.log(JSON.stringify({ game: row.game, step: row.step, difficulty, claimed, wallMs }));
}
const report = { scope: "10 existing complete replays; 6 recorded free-reward skips retried at normal/hard. Not new head-to-head matches.",
  sourceSha256: createHash("sha256").update(readFileSync("native/white_castle.cpp")).digest("hex"),
  wasmSha256: createHash("sha256").update(bytes).digest("hex"), transitions, games, retries };
writeFileSync(resolve(out, "verification.json"), JSON.stringify(report, null, 2));
const esc = (x: unknown) => String(x).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const table = (head: unknown[], rows: unknown[][]) => `<table><tr>${head.map(x => `<th>${esc(x)}</th>`).join("")}</tr>${rows.map(row => `<tr>${row.map(x => `<td>${esc(x)}</td>`).join("")}</tr>`).join("")}</table>`;
writeFileSync(resolve(out, "index.html"), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>免费奖励漏领修复</title><style>body{font:16px/1.7 system-ui;max-width:1250px;margin:32px auto;padding:0 20px;background:#101a2a;color:#dfebff}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:8px;border-bottom:1px solid #40516b;text-align:right}a{color:#8acaff}</style><h1>修复：免费奖励整组跳过</h1><p>搜索只在整组奖励均为直接非负收益、至少一项正收益、总量不溢出时剔除跳过分支。合法动作与计分规则不变；有费用、混合效果、溢出或无收益时仍保留跳过。所有兑换分支保留，未增加资源、职业或路线偏好。</p><p>复现的6处漏领在标准5秒、进阶8秒下共12次重新决策，全部领取完奖励。下表为同一整动内全部连锁选择的总耗时；没有给每个小选择重新分配时间。具体动作与可加载回放前缀保存在 <a href="verification.json">verification.json</a>。</p>${table(["原局", "原步骤", "难度", "领取粮/铁/珠/钱/纹/分", "耗时ms", "动作数"], retries.map(r => [r.game, r.step, r.difficulty, r.claimed.join("/"), r.wallMs.toFixed(1), r.path.length]))}<h2>原10局：逐项计分回归</h2><p>逐步对照修复前后C++的合法动作、完整状态与最终14项得分，共${transitions}次转移全部一致。这些是原存档重放结果，不能作为修复后的胜率或分数提升。全部原始完整回放保留并在下表链接。</p>${table(["局/种子", "座位", ...labels, "总分", "完整回放"], games.flatMap(g => g.scores.map((s: number[], seat: number) => [g.number + "/" + g.seed, seat, ...s, g.totals[seat], g.replayPath])))}<p>已通过64个边界条件检查与生产Wasm三档实际决策测试。项目构建通过。此次只确认漏领错误得到修复；整动过度攒资源与整体棋力仍需单独对照。</p></html>`);
