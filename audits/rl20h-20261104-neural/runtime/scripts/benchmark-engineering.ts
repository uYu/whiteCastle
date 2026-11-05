import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { advance, newGame, score, total } from "./native-runtime.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import type { Game, Save } from "../src/game/types.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
assert.ok(
  process.argv[2],
  "Pass the pre-change Wasm path as the first argument",
);
const beforeBytes = readFileSync(resolve(process.argv[2]));
const afterOverride = process.argv.find(a => a.startsWith("--after="))?.slice("--after=".length);
const build = JSON.parse(readFileSync(resolve(root, "native/wasm-build.json"), "utf8"));
assert.ok(afterOverride || build.fixedWorkClockSafe !== false,
  "当前生产搜索按真实截止时间运行，不能注入停止时钟。相同工作量复测请用 --after=/path/to/frozen-bounded-work.wasm 指定保留原节点/采样上限的冻结工程构建；当前策略请使用 compare:equal-time。");
const afterBytes = readFileSync(resolve(root, afterOverride ?? "src/game/wasm/white-castle.wasm"));
const hash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const beforeHash = hash(beforeBytes),
  afterHash = hash(afterBytes);
assert.notEqual(beforeHash, afterHash, "Compare different builds");
const output = resolve(
  root,
  process.argv[3] ?? `audits/engineering-storage-${afterHash.slice(0, 12)}`,
);
assert.ok(
  !existsSync(output),
  "Choose a fresh output directory to preserve results",
);
mkdirSync(resolve(output, "replays"), { recursive: true });
writeFileSync(resolve(output, "before.wasm"), beforeBytes);
const samples = JSON.parse(
  readFileSync(resolve(root, "audits/ai-sample-10.json"), "utf8"),
).games;
assert.equal(samples.length, 10);
// A stopped clock prevents faster code from receiving a different amount of
// search work. Production's ordinary wall-clock deadlines are unchanged.
const before = await instantiateCore(beforeBytes, () => 0);
const after = await instantiateCore(afterBytes, () => 0);
const referee = await instantiateCore(afterBytes);
const games = [];
const checkpoints = [];
for (const sample of samples) {
  const save = JSON.parse(
    readFileSync(resolve(root, "audits", sample.replay), "utf8"),
  ) as Save;
  let state = newGame(save.config);
  let checkpoint: Game | undefined;
  for (const action of save.actions) {
    if (
      !checkpoint &&
      state.round === 2 &&
      state.phase === "turn" &&
      state.actor === sample.seat
    )
      checkpoint = structuredClone(state);
    const reference = advance(state, action);
    assert.deepEqual(
      referee.advance(state, action),
      reference,
      `transition seed=${sample.seed}, step=${state.steps}`,
    );
    assert.deepEqual(referee.scores(reference), [
      Object.values(score(reference, 0)),
      Object.values(score(reference, 1)),
    ]);
    state = reference;
  }
  assert.equal(state.phase, "over");
  assert.ok(checkpoint);
  assert.equal(total(state, sample.seat), sample.score);
  assert.deepEqual(score(state, sample.seat), sample.breakdown);
  const image = resolve(root, "audits", sample.screenshot);
  const scoreImage = resolve(root, "audits", sample.scoreScreenshot);
  for (const path of [image, scoreImage])
    assert.equal(readFileSync(path).readUInt16BE(0), 0xffd8);
  const uiRows = readFileSync(image.replace("-full.jpg", "-score.txt"), "utf8")
    .trim()
    .split("\n")
    .slice(1);
  assert.equal(uiRows.length, 8);
  for (const row of uiRows) {
    const [key, blue, red] = row.split("\t");
    assert.equal(
      Number(blue),
      key === "合计" ? total(state, 0) : score(state, 0)[key],
    );
    assert.equal(
      Number(red),
      key === "合计" ? total(state, 1) : score(state, 1)[key],
    );
  }
  const replay = `replays/game-${sample.seed}.json`;
  writeFileSync(resolve(output, replay), JSON.stringify(save, null, 2) + "\n");
  games.push({
    seed: sample.seed,
    seat: sample.seat,
    actions: save.actions.length,
    scores: [total(state, 0), total(state, 1)],
    breakdown: [score(state, 0), score(state, 1)],
    screenshot: relative(output, image),
    screenshotSha256: hash(readFileSync(image)),
    scoreScreenshot: relative(output, scoreImage),
    replay,
  });
  checkpoints.push(checkpoint);
}

const measurements = [];
for (const [index, state] of checkpoints.entries()) {
  const results: Record<
    string,
    { wallMs: number; cpuMs: number; nodes: number; chain: unknown[] }
  > = {};
  // Alternate execution order to reduce systematic ordering bias. Each build
  // gets a cold plan cache at a new game seed, with otherwise retained memory.
  for (const [label, core] of index % 2
    ? ([
        ["after", after],
        ["before", before],
      ] as const)
    : ([
        ["before", before],
        ["after", after],
      ] as const)) {
    const cpuStart = process.cpuUsage(),
      wallStart = performance.now();
    const decision = core.choose(state);
    const wallMs = performance.now() - wallStart,
      cpu = process.cpuUsage(cpuStart);
    let next = core.advance(state, decision.action);
    const chain = [decision.action];
    for (
      let guard = 0;
      next.actor === state.actor &&
      next.turn === state.turn &&
      next.round === state.round &&
      next.phase !== "round" &&
      next.phase !== "over";
      guard++
    ) {
      assert.ok(guard < 100);
      const continuation = core.choose(next);
      chain.push(continuation.action);
      next = core.advance(next, continuation.action);
    }
    results[label] = {
      wallMs,
      cpuMs: (cpu.user + cpu.system) / 1000,
      nodes: decision.nodes,
      chain,
    };
  }
  assert.equal(
    results.before.nodes,
    results.after.nodes,
    `node count seed ${state.config.seed}`,
  );
  assert.deepEqual(
    results.before.chain,
    results.after.chain,
    `action chain seed ${state.config.seed}`,
  );
  const measured = {
    seed: state.config.seed,
    actor: state.actor,
    round: state.round,
    turn: state.turn,
    step: state.steps,
    ...results,
  };
  measurements.push(measured);
  console.log(JSON.stringify(measured));
}
const sum = (label: string, field: "wallMs" | "cpuMs") =>
  measurements.reduce(
    (n, m) =>
      n +
      (m[label as "before" | "after"] as { wallMs: number; cpuMs: number })[
        field
      ],
    0,
  );
const report = {
  mode: "fixed-work-engineering",
  beforeHash,
  afterHash,
  method:
    "Ten pre-existing game replays; every transition and score checked by C++. Ten round-two snapshots, one timed decision per build, alternating order, stopped search clock, original scenario and node limits. Complete action chains and initial node counts match. This is not new self-play or playing-strength acceptance.",
  screenshotProvenance:
    "Original full-page terminal screenshots from the saved games; reused only after exact transition and final-score replay validation. No newly played match is claimed.",
  count: measurements.length,
  beforeMs: sum("before", "wallMs"),
  afterMs: sum("after", "wallMs"),
  speedup: sum("before", "wallMs") / sum("after", "wallMs"),
  beforeCpuMs: sum("before", "cpuMs"),
  afterCpuMs: sum("after", "cpuMs"),
  measurements,
  games,
};
writeFileSync(
  resolve(output, "summary.json"),
  JSON.stringify(report, null, 2) + "\n",
);
const columns = Object.keys(games[0].breakdown[0]);
const sections = games
  .map(
    (g, i) =>
      `<section><h2>${i + 1}. 种子 ${g.seed} · 青岚 ${g.scores[0]} : 赤松 ${g.scores[1]}</h2><img src="${g.screenshot}" alt="种子 ${g.seed} 的原始完整终局截图"><table><thead><tr><th>计分项目</th><th>青岚</th><th>赤松</th></tr></thead><tbody>${columns.map((k) => `<tr><td>${k}</td><td>${g.breakdown[0][k]}</td><td>${g.breakdown[1][k]}</td></tr>`).join("")}<tr><th>合计</th><th>${g.scores[0]}</th><th>${g.scores[1]}</th></tr></tbody></table><p><a href="${g.replay}">可重放存档</a> · <a href="${g.screenshot}">整页原图</a> · <a href="${g.scoreScreenshot}">原始计分面板</a></p></section>`,
  )
  .join("");
writeFileSync(
  resolve(output, "index.html"),
  `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>姬路城 · 工程提速核验</title><style>body{max-width:1200px;margin:auto;padding:28px;background:#f4f1e8;color:#263f35;font:16px/1.7 system-ui}section{background:#fffdf6;padding:24px;margin:30px 0;border:1px solid #d6cdbb;border-radius:8px}img{display:block;width:100%;height:auto}table{border-collapse:collapse;width:100%;margin-top:20px}th,td{border-bottom:1px solid #ddd;padding:8px;text-align:right}th:first-child,td:first-child{text-align:left}a{color:#245e59}</style><h1>工程提速 · 固定工作量与 10 局存档回放核验</h1><p>同样的随机情景、搜索节点数与完整行动链。当前核心逐步回放核验了以下 10 局的状态、事件日志及七项计分。截图是这些存档已有的真实整页终局截图；本报告没有重新进行自对弈，也不据此声明棋力提升。</p><p>Wasm：${(report.beforeMs / 1000).toFixed(2)} 秒 → ${(report.afterMs / 1000).toFixed(2)} 秒，固定工作量初测 ${report.speedup.toFixed(2)} 倍。每个局面各计时一次，顺序交替；真实思考预算另由正常时钟测试检查。</p><p>原构建 ${beforeHash}<br>当前构建 ${afterHash}<br><a href="summary.json">逐局计时、计分明细与核验方法</a></p>${sections}</html>`,
);
console.log(
  JSON.stringify(
    {
      output,
      beforeMs: report.beforeMs,
      afterMs: report.afterMs,
      speedup: report.speedup,
    },
    null,
    2,
  ),
);
