import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  advance,
  DEFAULT_CONFIG,
  newGame,
  ranking,
  score,
  total,
} from "./native-runtime.ts";
import { replay } from "../src/game/storage.ts";
import { decodeAction, instantiateCore } from "../src/game/wasm/bridge.ts";
import type { Action, Config, Save } from "../src/game/types.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const baselinePath = resolve(
  process.argv[2] ?? "audits/engineering-storage-1ba82d982885/before.wasm",
);
const pairs = Number(process.argv[3] ?? 10);
const firstSeed = Number(process.argv[4] ?? 31000);
const difficulty = (process.argv[5] ?? "normal") as Config["difficulty"];
const fixedTime = process.argv.includes("--fixed-time");
const strategy = process.argv.includes("--strategy");
assert.ok(!(fixedTime && strategy));
const currentPath = process.argv
  .find((a) => a.startsWith("--current="))
  ?.slice("--current=".length);
assert.ok(Number.isInteger(pairs) && pairs >= (fixedTime || strategy ? 5 : 10));
assert.ok(Number.isSafeInteger(firstSeed));
assert.ok(difficulty === "normal" || difficulty === "hard");
const baselineBytes = readFileSync(baselinePath);
const currentBytes = readFileSync(
  resolve(root, currentPath ?? "src/game/wasm/white-castle.wasm"),
);
const hash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const baselineSha256 = hash(baselineBytes),
  currentSha256 = hash(currentBytes);
assert.notEqual(baselineSha256, currentSha256);
const outputPath = process.argv.find(a => a.startsWith("--output="))?.slice("--output=".length);
const runPath = outputPath ?? `audits/${strategy ? "strategy" : fixedTime ? "fixed-time" : "equal-time"}-${difficulty}-${firstSeed}-${currentSha256.slice(0, 12)}`;
const directory = resolve(root, runPath);
for (const sub of strategy ? ["games", "replays"] : ["games", "replays", "screenshots"])
  mkdirSync(resolve(directory, sub), { recursive: true });
const selection = {
  mode: strategy ? "strategy-vs-frozen-current" : fixedTime
    ? "current-vs-initial-fixed-time"
    : "current-vs-initial-equal-budget",
  productionCurrentSha256: hash(
    readFileSync(resolve(root, "src/game/wasm/white-castle.wasm")),
  ),
  baselineSha256,
  currentSha256,
  pairs,
  firstSeed,
  difficulty,
  diceBudgetMs: difficulty === "hard" ? 8000 : 5000,
  method: strategy
    ? "Declared frozen baseline Wasm versus strategy candidate; same real-clock complete-dice-action allowance (normal 5s, hard 8s), linked choices share the budget. Search algorithms, workloads and actual elapsed time may differ. Five predeclared seeds played with swapped seats; all ten games retain component scoring, search records and deterministic replays; screenshots are not generated unless requested. Every transition and final score checked by the C++ referee and both competing C++ cores."
    : fixedTime
    ? "Isolated test builds apply identical five-second dice-macro controls to both versions. Top-level scenario/node early caps removed; no primary reserve deduction or new budget for small choices. Forced sole-legal actions return immediately; expired unexpected branches use identical one-step fallback. Setup/round-end, widths and rollout policy retained. Real clock, sequential decisions, swapped seats and C++ referees; production binaries unchanged."
    : "Same real wall-clock allowance per complete dice action; existing cached continuations share that allowance. Original scenario/node caps and early stopping are retained. Independent Wasm instances; sequential decisions in one process; C++ referee and both competing C++ rule cores agree at every step. Identical seed/setup is played twice with versions swapping seats. No synthetic clock, bonus resources or score-floor acceptance.",
  samples: Array.from({ length: 10 }, (_, i) => {
    const pairIndex = strategy && pairs === 5 ? Math.floor(i / 2) : Math.floor((i * pairs) / 10);
    const currentSeat = i % 2;
    return {
      sample: i + 1,
      number: pairIndex * 2 + currentSeat + 1,
      seed: firstSeed + pairIndex,
      currentSeat,
    };
  }),
};
const selectionPath = resolve(directory, "selection.json");
if (existsSync(selectionPath))
  assert.deepEqual(JSON.parse(readFileSync(selectionPath, "utf8")), selection);
else writeFileSync(selectionPath, JSON.stringify(selection, null, 2) + "\n");
writeFileSync(resolve(directory, "before.wasm"), baselineBytes);
writeFileSync(resolve(directory, "after.wasm"), currentBytes);
const games: any[] = [];
const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    mean: values.reduce((a, b) => a + b, 0) / Math.max(1, values.length),
    median: sorted[Math.floor(sorted.length * 0.5)] ?? 0,
    p95:
      sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ??
      0,
    max: sorted.at(-1) ?? 0,
  };
};
function summarize() {
  const version = (name: "before" | "after") => {
    const index = name === "before" ? 0 : 1;
    const scores = games.map((g) =>
      name === "after" ? g.currentScore : g.baselineScore,
    );
    const macros = games.flatMap((g) =>
      g.macros.filter((m: any) => m.version === name),
    );
    return {
      games: games.length,
      wins: games.filter((g) => g.winnerVersion === name).length,
      meanScore: scores.reduce((a, b) => a + b, 0) / Math.max(1, scores.length),
      minimumScore: Math.min(...scores),
      maximumScore: Math.max(...scores),
      nodes: games.reduce((n, g) => n + g.nodes[index], 0),
      decisions: games.reduce((n, g) => n + g.decisions[index], 0),
      diceNodes: macros.reduce((n: number, m: any) => n + m.nodes, 0),
      diceCoreMs: stats(macros.map((m: any) => m.coreMs)),
      diceWallMs: stats(macros.map((m: any) => m.wallMs)),
      diceCpuMs: stats(macros.map((m: any) => m.cpuMs)),
      diceWorlds: stats(macros.map((m: any) => m.worlds ?? 0)),
      diceTreeEvaluations: stats(macros.map((m: any) => m.treeEvaluations ?? 0)),
      diceNodesByRound: [1, 2, 3].map((round) => ({
        round,
        ...stats(
          macros.filter((m: any) => m.round === round).map((m: any) => m.nodes),
        ),
      })),
      diceActionsOverBudget: macros.filter(
        (m: any) => m.coreMs > selection.diceBudgetMs + 50,
      ).length,
    };
  };
  return {
    ...selection,
    plannedGames: pairs * 2,
    completed: games.length,
    before: version("before"),
    after: version("after"),
    tiedScoreGames: games.filter((g) => g.currentScore === g.baselineScore)
      .length,
    meanScoreDifference:
      games.reduce((n, g) => n + g.currentScore - g.baselineScore, 0) /
      Math.max(1, games.length),
    pairMeanScoreDifferences: Array.from({ length: pairs }, (_, i) => {
      const paired = games.filter((g) => g.seed === firstSeed + i);
      return {
        seed: firstSeed + i,
        completed: paired.length,
        meanDifference:
          paired.reduce((n, g) => n + g.currentScore - g.baselineScore, 0) /
          Math.max(1, paired.length),
      };
    }),
    games,
  };
}
for (let pairIndex = 0; pairIndex < pairs; pairIndex++) {
  const seed = firstSeed + pairIndex;
  for (const currentSeat of [0, 1]) {
    const number = pairIndex * 2 + currentSeat + 1;
    const gamePath = resolve(directory, `games/game-${number}.json`);
    if (existsSync(gamePath)) {
      const saved = JSON.parse(readFileSync(gamePath, "utf8"));
      assert.equal(saved.baselineSha256, baselineSha256);
      assert.equal(saved.currentSha256, currentSha256);
      assert.equal(saved.seed, seed);
      assert.equal(saved.currentSeat, currentSeat);
      games.push(saved);
      console.log(JSON.stringify({ resumed: number, scores: saved.scores }));
      continue;
    }
    const [before, after] = await Promise.all([
      instantiateCore(baselineBytes),
      instantiateCore(currentBytes),
    ]);
    const config: Config = { ...DEFAULT_CONFIG, seed, difficulty };
    let state = newGame(config);
    const actions: Action[] = [];
    const decisions = [0, 0],
      nodes = [0, 0],
      zeroSearch = [0, 0];
    const timings: any[] = [];
    const macroMap = new Map<string, any>();
    let diceStarted = false;
    const started = performance.now();
    while (state.phase !== "over") {
      assert.ok(actions.length < 1500, `stuck ${seed}/${currentSeat}`);
      if (state.phase === "turn") diceStarted = true;
      let action: Action;
      if (state.phase === "round") action = { type: "next" };
      else {
        const version = state.actor === currentSeat ? "after" : "before";
        const index = version === "before" ? 0 : 1;
        const core = version === "before" ? before : after;
        const cpuStart = process.cpuUsage(),
          start = performance.now();
        const decision = fixedTime
          ? (() => {
              const { reader } = core.run(
                state,
                3,
                undefined,
                difficulty === "hard" ? 2 : 1,
              );
              return {
                action: decodeAction(reader),
                nodes: reader.n(),
                elapsedMs: reader.n(),
                worlds: reader.n(),
              };
            })()
          : (() => { const d = core.choose(state); return { ...d, worlds: d.diagnostics?.worlds ?? 0 }; })();
        const wallMs = performance.now() - start,
          cpu = process.cpuUsage(cpuStart);
        const cpuMs = (cpu.user + cpu.system) / 1000;
        action = decision.action;
        decisions[index]++;
        nodes[index] += decision.nodes;
        zeroSearch[index] += Number(decision.nodes === 0);
        const kind = !diceStarted
          ? "setup"
          : state.turn === 6
            ? "roundEnd"
            : "dice";
        timings.push({
          step: actions.length,
          action,
          version,
          actor: state.actor,
          round: state.round,
          turn: state.turn,
          phase: state.phase,
          kind,
          coreMs: decision.elapsedMs,
          wallMs,
          cpuMs,
          nodes: decision.nodes,
          worlds: decision.worlds,
          diagnostics: "diagnostics" in decision ? decision.diagnostics : undefined,
        });
        if (kind === "dice") {
          const key = `${state.round}/${state.turn}/${state.actor}`;
          const entry = macroMap.get(key) ?? {
            key,
            version,
            actor: state.actor,
            round: state.round,
            turn: state.turn,
            coreMs: 0,
            wallMs: 0,
            cpuMs: 0,
            nodes: 0,
            calls: 0,
            worlds: 0,
            treeEvaluations: 0,
          };
          entry.coreMs += decision.elapsedMs;
          entry.treeEvaluations += "diagnostics" in decision ? decision.diagnostics?.simulations ?? 0 : 0;
          entry.wallMs += wallMs;
          entry.cpuMs += cpuMs;
          entry.nodes += decision.nodes;
          entry.calls++;
          entry.worlds += decision.worlds;
          macroMap.set(key, entry);
        }
      }
      const reference = advance(state, action);
      assert.deepEqual(
        before.advance(state, action),
        reference,
        `before/C++ referee ${number}/${actions.length}`,
      );
      assert.deepEqual(
        after.advance(state, action),
        reference,
        `after/C++ referee ${number}/${actions.length}`,
      );
      actions.push(action);
      if (reference.round !== state.round)
        console.log(
          JSON.stringify({
            progress: number,
            seed,
            currentSeat,
            completedRound: state.round,
            elapsedMs: Math.round(performance.now() - started),
          }),
        );
      state = reference;
      // Yield outside the search clock; no two decisions run concurrently.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(actions.filter((a) => a.type === "place").length, 18);
    const save: Save = { version: 1, rulesVersion: 2, config, actions };
    assert.deepEqual(replay(save), state);
    const breakdown = [score(state, 0), score(state, 1)];
    assert.deepEqual(before.scores(state), breakdown.map(Object.values));
    assert.deepEqual(after.scores(state), breakdown.map(Object.values));
    const scores = [total(state, 0), total(state, 1)];
    const replayPath = `replays/game-${number}.json`;
    writeFileSync(
      resolve(directory, replayPath),
      JSON.stringify(save, null, 2) + "\n",
    );
    const game = {
      number,
      seed,
      currentSeat,
      baselineSha256,
      currentSha256,
      difficulty,
      scores,
      currentScore: scores[currentSeat],
      baselineScore: scores[1 - currentSeat],
      breakdown,
      winner: ranking(state)[0],
      winnerVersion: ranking(state)[0] === currentSeat ? "after" : "before",
      decisions,
      nodes,
      zeroSearch,
      timings,
      macros: [...macroMap.values()],
      elapsedMs: Math.round(performance.now() - started),
      actions: actions.length,
      replay: replayPath,
    };
    assert.equal(game.macros.length, 18);
    writeFileSync(gamePath, JSON.stringify(game, null, 2) + "\n");
    games.push(game);
    writeFileSync(
      resolve(directory, "summary.json"),
      JSON.stringify(summarize(), null, 2) + "\n",
    );
    console.log(
      JSON.stringify({
        completed: number,
        seed,
        currentSeat,
        scores,
        winnerVersion: game.winnerVersion,
        elapsedMs: game.elapsedMs,
      }),
    );
  }
}
writeFileSync(
  resolve(directory, "summary.json"),
  JSON.stringify(summarize(), null, 2) + "\n",
);
console.log(
  JSON.stringify(
    {
      complete: true,
      runPath,
      before: summarize().before,
      after: summarize().after,
    },
    null,
    2,
  ),
);
