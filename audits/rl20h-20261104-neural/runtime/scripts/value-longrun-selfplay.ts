import assert from "node:assert/strict";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame, DEFAULT_CONFIG, core as referee } from "./native-runtime.ts";
import {neuralTrajectory,writeNeuralData} from "./value-neural-data.ts";
import type { Save, Action } from "../src/game/types.ts";
const [folder, modelPath, seedText, countText, deadlineText] =
  process.argv.slice(2);
const dir = resolve(folder),
  firstSeed = Number(seedText),
  count = Number(countText),
  deadline = Number(deadlineText ?? Infinity);
const importPath = process.argv
  .find((a) => a.startsWith("--import="))
  ?.slice(9);
assert.ok(Number.isSafeInteger(firstSeed) && count > 0);
for (const s of ["games", "replays", "data"])
  mkdirSync(resolve(dir, s), { recursive: true });
const atomic = (p: string, x: unknown) => {
  writeFileSync(p + ".tmp", JSON.stringify(x));
  renameSync(p + ".tmp", p);
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const modelBytes = readFileSync(modelPath),
  modelHash = sha(modelBytes);
const runRoot = resolve(dir, "../..");
const featureCore = await instantiateCore(
  readFileSync(resolve(runRoot, "extract.wasm")),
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
const results: any[] = [];
for (let i = 0; i < count; i++) {
  const seed = firstSeed + i,
    gameFile = resolve(dir, `games/game-${seed}.json`),
    partial = resolve(dir, `partial-${seed}.json`);
  if (existsSync(gameFile)) {
    const g = JSON.parse(readFileSync(gameFile, "utf8"));
    assert.equal(g.modelSha256, modelHash);
    results.push(g);
    continue;
  }
  if (!importPath && (Date.now() + 180000 > deadline || existsSync(resolve(runRoot,"STOP")))) break;
  const imported: Save | undefined = importPath
    ? JSON.parse(readFileSync(importPath, "utf8"))
    : undefined;
  const config = imported?.config ?? {
    ...DEFAULT_CONFIG,
    seed,
    difficulty: "normal" as const,
    humanFirst: i % 2 === 0,
  };
  // Generic opponent mixture: current self-play, frozen baseline, frozen starting model.
  const opponentPath =
    seed % 4 === 0
      ? resolve(runRoot, "before.wasm")
      : seed % 4 === 1
        ? resolve(runRoot, "initial.wasm")
        : modelPath;
  const opponentBytes = readFileSync(opponentPath),
    currentSeat = i % 2;
  const cores = await Promise.all(
    [0, 1].map((p) =>
      instantiateCore(p === currentSeat ? modelBytes : opponentBytes),
    ),
  );
  let s = newGame(config),
    actions: Action[] = [],
    timings: any[] = [];
  if (existsSync(partial) && !imported) {
    const p = JSON.parse(readFileSync(partial, "utf8"));
    assert.equal(p.modelSha256, modelHash);
    assert.deepEqual(p.config, config);
    actions = p.actions;
    timings = p.timings;
    for (const a of actions) s = referee.advance(s, a);
  }
  const started = Date.now();
  while (s.phase !== "over") {
    assert.ok(actions.length < 1500, "stuck self-play");
    const old = s,
      completed = (s.round - 1) * 6 + s.turn;
    let a: Action;
    if (imported) a = imported.actions[actions.length];
    else if (s.phase === "round") a = { type: "next" };
    else {
      const d = cores[s.actor].choose(s);
      a = d.action;
      timings.push({
        step: actions.length,
        actor: s.actor,
        round: s.round,
        turn: s.turn,
        phase: s.phase,
        elapsedMs: d.elapsedMs,
        nodes: d.nodes,
        diagnostics: d.diagnostics,
      });
    }
    assert.ok(a, "replay ended early");
    const next = referee.advance(s, a);
    for (const c of cores) assert.deepEqual(c.advance(s, a), next);
    s = next;
    actions.push(a);
    // Only persist between whole dice actions (or after round-end resolution).
    // An interrupted atomic continuation is replayed from the previous macro boundary.
    if ((s.round - 1) * 6 + s.turn > completed || s.round !== old.round) {
      atomic(partial, { config, actions, timings, modelSha256: modelHash });
      atomic(resolve(dir, "progress.json"), {
        seed,
        completed: results.length,
        round: s.round,
        turn: s.turn,
        updatedAt: new Date().toISOString(),
      });
    }
    await new Promise<void>((done) => setImmediate(done));
  }
  assert.equal(actions.filter((a) => a.type === "place").length, 18);
  const save: Save = { version: 1, rulesVersion: 2, config, actions };
  const replayPath = resolve(dir, `replays/game-${seed}.json`);
  atomic(replayPath, save);
  const scores = referee.scores(s);
  for (const c of cores) assert.deepEqual(c.scores(s), scores);
  const breakdown = scores.map((v) =>
    Object.fromEntries(labels.map((l, i) => [l, v[i]])),
  );
  const result = {
    seed,
    config,
    modelSha256: modelHash,
    opponentSha256: sha(opponentBytes),
    currentSeat,
    scores: scores.map((v) => v.reduce((a, b) => a + b, 0)),
    breakdown,
    timings,
    actions: actions.length,
    replay: replayPath,
    elapsedMs: Date.now() - started,
  };
  writeNeuralData(resolve(dir, `data/game-${seed}.json.gz`),neuralTrajectory(featureCore,save,replayPath));
  atomic(gameFile, result);
  if (existsSync(partial)) unlinkSync(partial);
  results.push(result);
  atomic(resolve(dir, "summary.json"), {
    planned: count,
    completed: results.length,
    firstSeed,
    modelSha256: modelHash,
    games: results,
    samples: Array.from(
      { length: Math.min(10, count) },
      (_, i) => firstSeed + Math.floor((i * count) / Math.min(10, count)),
    ),
  });
  console.log(
    JSON.stringify({
      seed,
      scores: result.scores,
      completed: results.length,
      elapsedMs: result.elapsedMs,
    }),
  );
}
