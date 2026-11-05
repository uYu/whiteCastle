import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { replay } from "../src/game/storage.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import type { Save } from "../src/game/types.ts";

const root = new URL("../", import.meta.url);
const run = process.argv[2] ?? "audits/selfplay-normal-20000-0ae1bd21816d";
const directory = new URL(`${run}/`, root);
const games = readdirSync(new URL("games/", directory))
  .filter((n) => n.endsWith(".json"))
  .map((n) =>
    JSON.parse(readFileSync(new URL(`games/${n}`, directory), "utf8")),
  )
  .sort((a, b) => a.seed - b.seed);
const outliers = games.flatMap((game) =>
  game.decisionTimings
    .map((t: { elapsedMs: number }, i: number) => ({
      game,
      timing: t,
      timingIndex: i,
    }))
    .filter(
      (x: { timing: { elapsedMs: number } }) => x.timing.elapsedMs > 10000,
    ),
);
const selected = new Map<number, (typeof outliers)[number]>();
for (const outlier of outliers)
  if (!selected.has(Math.floor(outlier.timing.elapsedMs / 10000)))
    selected.set(Math.floor(outlier.timing.elapsedMs / 10000), outlier);
const bytes = readFileSync(new URL("src/game/wasm/white-castle.wasm", root));
const results = [];
for (const { game, timing, timingIndex } of selected.values()) {
  const save = JSON.parse(
    readFileSync(new URL(game.replay, root), "utf8"),
  ) as Save;
  const indices = save.actions
    .map((action, index) => ({ action, index }))
    .filter((x) => x.action.type !== "next");
  assert.equal(indices.length, game.decisionTimings.length);
  const actionIndex = indices[timingIndex].index;
  const s = replay(save, actionIndex);
  const core = await instantiateCore(bytes);
  const beforeCpu = process.cpuUsage(),
    beforeWall = performance.now();
  const decision = core.choose(s);
  const wallMs = performance.now() - beforeWall,
    cpu = process.cpuUsage(beforeCpu);
  assert.ok(
    core
      .actions(s)
      .some((a) => JSON.stringify(a) === JSON.stringify(decision.action)),
  );
  const result = {
    seed: game.seed,
    actor: s.actor,
    round: s.round,
    turn: s.turn,
    actionIndex,
    originalElapsedMs: timing.elapsedMs,
    remeasuredWallMs: wallMs,
    remeasuredNativeMs: decision.elapsedMs,
    remeasuredCpuMs: (cpu.user + cpu.system) / 1000,
    nodes: decision.nodes,
    originalAction: save.actions[actionIndex],
    remeasuredAction: decision.action,
  };
  results.push(result);
  console.log(JSON.stringify(result));
}
writeFileSync(
  new URL("timing-diagnostics.json", directory),
  JSON.stringify(
    {
      rawOutlierCount: outliers.length,
      thresholdMs: 10000,
      sampleMethod:
        "First recorded outlier in each ten-second duration bucket; independent fresh-core decision remeasurement.",
      note: "Original matches, actions, scores and raw wall-clock timings are preserved. Remeasurements diagnose timing only and do not replace played games.",
      results,
    },
    null,
    2,
  ) + "\n",
);
