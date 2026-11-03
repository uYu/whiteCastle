import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  advance,
  DEFAULT_CONFIG,
  newGame,
  legalActions,
  ranking,
  score,
  total,
} from "../src/game/engine.ts";
import { replay } from "../src/game/storage.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import type { Action, Config, Game, Save } from "../src/game/types.ts";

const count = Number(process.argv[2] ?? 50);
const firstSeed = Number(process.argv[3] ?? 20000);
const difficulty = (process.argv[4] ?? "normal") as Config["difficulty"];
const runSeed = Number(process.argv[5] ?? firstSeed);
const runCount = Number(process.argv[6] ?? count);
assert.ok(Number.isInteger(count) && count > 0);
assert.ok(Number.isSafeInteger(firstSeed) && Number.isSafeInteger(runSeed));
assert.ok(Number.isInteger(runCount) && runCount >= count);
assert.ok(firstSeed >= runSeed && firstSeed + count <= runSeed + runCount);
assert.ok(["easy", "normal", "hard"].includes(difficulty));
const root = new URL("../", import.meta.url);
const bytes = readFileSync(new URL("src/game/wasm/white-castle.wasm", root));
const currentSha256 = createHash("sha256").update(bytes).digest("hex");
const runPath = `audits/selfplay-${difficulty}-${runSeed}-${currentSha256.slice(0, 12)}`;
const directory = new URL(`${runPath}/`, root);
for (const sub of ["games/", "replays/", "screenshots/"])
  mkdirSync(new URL(sub, directory), { recursive: true });
const selectionPath = new URL("selection.json", directory);
if (!existsSync(selectionPath)) {
  const sampleCount = Math.min(10, runCount);
  writeFileSync(
    selectionPath,
    JSON.stringify(
      {
        mode: "default-self-play",
        currentSha256,
        difficulty,
        count: runCount,
        firstSeed: runSeed,
        lastSeed: runSeed + runCount - 1,
        timeControl:
          "Production default, real clock, original early stopping; one shared allowance per complete dice action",
        diceBudgetMs:
          difficulty === "hard" ? 8000 : difficulty === "normal" ? 5000 : null,
        selectionMethod:
          "Ten stratified samples chosen before play, alternating initial first-player parity where possible; no score filtering",
        samples: Array.from({ length: sampleCount }, (_, i) => {
          let index = Math.floor((i * runCount) / sampleCount);
          const end = Math.floor(((i + 1) * runCount) / sampleCount);
          if (index % 2 !== i % 2 && index + 1 < end) index++;
          return { sample: i + 1, number: index + 1, seed: runSeed + index };
        }),
      },
      null,
      2,
    ) + "\n",
  );
}
writeFileSync(new URL("core.wasm", directory), bytes);
writeFileSync(
  new URL("wasm-build.json", directory),
  readFileSync(new URL("native/wasm-build.json", root)),
);
for (let seed = firstSeed; seed < firstSeed + count; seed++) {
  assert.ok(
    !existsSync(new URL(`games/game-${seed}.json`, directory)),
    `Result already exists for seed ${seed}; choose a fresh seed range to preserve the recorded games.`,
  );
}
// Independent instances retain each player's own macro plan. Both load the
// exact same bytes; no baseline, bonus resources or altered rules are involved.
const cores = await Promise.all([
  instantiateCore(bytes),
  instantiateCore(bytes),
]);
const results = [];
const started = performance.now();
for (let seed = firstSeed; seed < firstSeed + count; seed++) {
  const config: Config = {
    ...DEFAULT_CONFIG,
    seed,
    difficulty,
    humanFirst: (seed - runSeed) % 2 === 0,
  };
  let s = newGame(config);
  const actions: Action[] = [];
  const timings: Array<{
    actor: number;
    round: number;
    turn: number;
    elapsedMs: number;
    cpuMs: number;
    step: number;
    phase: Game["phase"];
    wallMs: number;
    nodes: number;
    legalActionCount: number;
    action: Action;
  }> = [];
  const macro = new Map<string, number>();
  const decisions = [0, 0],
    nodes = [0, 0],
    zeroSearch = [0, 0];
  const gameStart = performance.now();
  while (s.phase !== "over") {
    assert.ok(actions.length < 1500, `stuck seed ${seed}`);
    let action: Action;
    if (s.phase === "round") action = { type: "next" };
    else {
      const actor = s.actor;
      const legalActionCount = legalActions(s).length;
      const cpuStart = process.cpuUsage();
      const wallStart = performance.now();
      const result = cores[actor].choose(s);
      const wallMs = performance.now() - wallStart;
      const cpuSpent = process.cpuUsage(cpuStart);
      action = result.action;
      decisions[actor]++;
      nodes[actor] += result.nodes;
      zeroSearch[actor] += Number(result.nodes === 0);
      if (
        s.phase === "turn" ||
        (s.phase === "resolve" &&
          s.turn < 6 &&
          Object.keys(s.occupied).length > 0)
      ) {
        const key = `${s.round}/${s.turn}/${actor}`;
        macro.set(key, (macro.get(key) ?? 0) + result.elapsedMs);
      }
      timings.push({
        actor,
        round: s.round,
        turn: s.turn,
        elapsedMs: result.elapsedMs,
        cpuMs: (cpuSpent.user + cpuSpent.system) / 1000,
        step: actions.length,
        phase: s.phase,
        wallMs,
        nodes: result.nodes,
        legalActionCount,
        action,
      });
    }
    const reference = advance(s, action);
    const native = cores[0].advance(s, action);
    assert.deepEqual(
      native,
      reference,
      `native/TS seed ${seed}, step ${actions.length}`,
    );
    actions.push(action);
    s = native;
    for (const p of s.players) {
      assert.ok(p.coin >= 0 && p.seal >= 0 && p.seal <= 5);
      for (const r of ["food", "iron", "pearl"] as const)
        assert.ok(p[r] >= 0 && p[r] <= 7);
      assert.ok(
        p.courtiers.length <= 5 &&
          p.gardeners.length <= 5 &&
          p.warriors.length <= 5,
      );
      assert.equal(new Set(p.gardeners).size, p.gardeners.length);
    }
  }
  assert.equal(s.round, 3);
  assert.equal(s.turn, 6);
  assert.deepEqual(
    s.players.map((p) => p.turns),
    [3, 3],
  );
  assert.equal(actions.filter((a) => a.type === "place").length, 18);
  const save: Save = { version: 1, rulesVersion: 2, config, actions };
  assert.deepEqual(replay(save), s);
  const breakdown = [score(s, 0), score(s, 1)];
  assert.deepEqual(cores[0].scores(s), breakdown.map(Object.values));
  assert.deepEqual(cores[1].scores(s), breakdown.map(Object.values));
  const scores = [total(s, 0), total(s, 1)];
  const result = {
    number: seed - runSeed + 1,
    seed,
    difficulty,
    humanFirst: config.humanFirst,
    currentSha256,
    policy: "optimized-default",
    players: ["new AI", "new AI"],
    scores,
    breakdown,
    winner: ranking(s)[0],
    below40: scores
      .map((n, player) => ({ player, score: n }))
      .filter((p) => p.score < 40),
    actions: actions.length,
    decisions,
    nodes,
    zeroSearch,
    zeroSearchDefinition: "cached plans or a single forced legal action",
    decisionTimings: timings,
    macroTimesMs: Object.fromEntries(macro),
    maxDiceActionMs: Math.max(0, ...macro.values()),
    elapsedMs: Math.round(performance.now() - gameStart),
    replay: `${runPath}/replays/game-${seed}.json`,
  };
  writeFileSync(
    new URL(`replays/game-${seed}.json`, directory),
    JSON.stringify(save, null, 2) + "\n",
  );
  writeFileSync(
    new URL(`games/game-${seed}.json`, directory),
    JSON.stringify(result, null, 2) + "\n",
  );
  results.push(result);
  writeFileSync(
    new URL(`batch-${firstSeed}.json`, directory),
    JSON.stringify(
      {
        currentSha256,
        backend: "C++ / WebAssembly",
        mode: "new-vs-new",
        runSeed,
        runCount,
        firstSeed,
        planned: count,
        completed: results.length,
        elapsedMs: Math.round(performance.now() - started),
        games: results,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    JSON.stringify({
      number: result.number,
      seed,
      scores,
      below40: result.below40,
      steps: actions.length,
      maxDiceActionMs: Math.round(result.maxDiceActionMs),
    }),
  );
}
console.log(
  JSON.stringify({
    complete: count,
    firstSeed,
    runPath,
    elapsedMs: Math.round(performance.now() - started),
  }),
);
