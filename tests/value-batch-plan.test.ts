import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  ensureBatchPlan, samplingAssignment, slotsForWorker, valueDataSplit,
  batchSummary, assertCompleteBatch, sha256,
} from "../scripts/value-batch-plan.mjs";

function fixture(t: any, firstSeed = 3100000) {
  const root = mkdtempSync(resolve(tmpdir(), "white-castle-batch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(resolve(root, "sampling-baseline.wasm"), "frozen baseline");
  writeFileSync(resolve(root, "before.wasm"), "frozen 5s baseline");
  writeFileSync(resolve(root, "initial.wasm"), "frozen initial");
  const modelPath = resolve(root, "model.wasm");
  writeFileSync(modelPath, "frozen current");
  const runConfig = { trainFirstSeed: firstSeed, trainingActionBudgetMs: 2000, opponentPolicy: "baseline-and-selfplay" };
  const options = (globalStart = 0) => ({
    folder: resolve(root, "selfplay", `generation-${globalStart / 10 + 1}`),
    modelPath, firstSeed: firstSeed + globalStart, count: 10, runConfig, globalStart,
  });
  return { root, modelPath, runConfig, options };
}

function record(slot: any, plan: any) {
  return {
    seed: slot.seed, config: slot.config, globalId: slot.globalId,
    batchPlanSha256: plan.sha256, dataSplit: slot.dataSplit,
    modelSha256: slot.modelSha256, opponentSha256: slot.opponentSha256,
    actionBudgetMs: slot.actionBudgetMs, opponentPolicy: slot.opponentPolicy,
    currentSeat: slot.currentSeat, initialFirstSeat: slot.initialFirstSeat,
    opponentType: slot.opponentType, actions: [], timings: [],
  };
}

function complete(folder: string, slot: any, plan: any) {
  for (const directory of ["games", "replays", "data"])
    mkdirSync(resolve(folder, directory), { recursive: true });
  writeFileSync(resolve(folder, `games/game-${slot.seed}.json`), JSON.stringify(record(slot, plan)));
  writeFileSync(resolve(folder, `replays/game-${slot.seed}.json`), JSON.stringify({ config: slot.config, actions: [] }));
  writeFileSync(resolve(folder, `data/game-${slot.seed}.json.gz`), "test trajectory artifact");
}

test("80 global slots balance opponent/seat/first player independently across ten-game batches and workers", (t) => {
  const f = fixture(t), slots: any[] = [];
  for (let globalStart = 0; globalStart < 80; globalStart += 10) {
    const plan = ensureBatchPlan(f.options(globalStart));
    assert.equal(plan.schedule, "balanced-16-v1");
    assert.equal(plan.slots.length, 10);
    const dispatched = Array.from({ length: 4 }, (_, worker) => slotsForWorker(plan, worker, 4)).flat();
    assert.equal(new Set(dispatched.map((slot) => slot.globalId)).size, 10);
    assert.deepEqual(dispatched.map((slot) => slot.globalId).sort((a, b) => a - b), plan.slots.map((slot: any) => slot.globalId));
    slots.push(...plan.slots);
  }
  assert.deepEqual(slots.map((slot) => slot.globalId), Array.from({ length: 80 }, (_, i) => i));
  assert.equal(slots.filter((slot) => slot.opponentType === "baseline").length, 20);
  assert.equal(slots.filter((slot) => slot.opponentType === "self").length, 60);
  const baselinePairs = new Map<string, number>();
  for (const slot of slots.filter((slot) => slot.opponentType === "baseline")) {
    const key = `${slot.currentSeat}/${slot.initialFirstSeat}`;
    baselinePairs.set(key, (baselinePairs.get(key) ?? 0) + 1);
  }
  assert.deepEqual([...baselinePairs.values()].sort(), [5, 5, 5, 5]);
  assert.equal(slots.filter((slot) => slot.currentSeat === slot.initialFirstSeat).length, 40);
  for (const slot of slots) {
    assert.deepEqual(samplingAssignment(slot.globalId), {
      currentSeat: slot.currentSeat, initialFirstSeat: slot.initialFirstSeat, opponentType: slot.opponentType,
    });
    assert.equal(slot.config.humanFirst, slot.initialFirstSeat === 0);
    assert.equal(slot.dataSplit, valueDataSplit(slot.seed));
  }
});

test("seed grouping is independent of schedule/worker and agrees with the published cross-language hash", (t) => {
  const f = fixture(t);
  const a = ensureBatchPlan(f.options());
  for (const slot of a.slots) {
    const expected = Number.parseInt(sha256(`white-castle-value-split-v1:${slot.seed}`).slice(0, 8), 16) % 5 === 0 ? "validation" : "train";
    assert.equal(slot.dataSplit, expected);
    for (const workerCount of [1, 2, 4, 7]) {
      const assigned = slotsForWorker(a, slot.index % workerCount, workerCount).find((s: any) => s.seed === slot.seed);
      assert.equal(assigned.dataSplit, expected);
    }
  }
  assert.equal(valueDataSplit(17, { validationSeeds: [17] }), "validation");
  assert.equal(valueDataSplit(18, { validationSeeds: [17] }), "train");
  assert.throws(() => valueDataSplit(17, { validationSeeds: [17], trainSeeds: [17] }), /Conflicting split/);
  assert.throws(() => valueDataSplit(17, { validationSeeds: [17], seedSplits: { "17": "train" } }), /Conflicting split/);
  assert.throws(() => valueDataSplit(18, { validationSeeds: [17], seedSplits: { "18": "validation" } }), /Conflicting fixed validation set/);
  assert.throws(() => valueDataSplit(18, { salt: "changed-salt" }), /split salt cannot change/);
});

test("explicit selfplay-only policy freezes the current model in both seats without needing baseline artifacts", (t) => {
  const f = fixture(t), options = f.options();
  rmSync(resolve(f.root, "sampling-baseline.wasm"));
  rmSync(resolve(f.root, "before.wasm"));
  options.runConfig = { ...options.runConfig, opponentPolicy: "selfplay-only" };
  const plan = ensureBatchPlan(options);
  assert.equal(plan.opponentPolicy, "selfplay-only");
  for (const slot of plan.slots) {
    assert.equal(slot.opponentType, "self");
    assert.equal(slot.opponentSha256, slot.modelSha256);
    assert.equal(slot.opponentPath, f.modelPath);
  }
  assert.equal(ensureBatchPlan(options).sha256, plan.sha256);
});

test("3/10 interruption resumes the exact frozen slots; no training until all ten records and artifacts exist", (t) => {
  const f = fixture(t), options = f.options(), plan = ensureBatchPlan(options);
  const planBefore = readFileSync(resolve(options.folder, "batch-plan.json"), "utf8");
  for (const slot of plan.slots.slice(0, 3)) complete(options.folder, slot, plan);
  const pending = plan.slots[3];
  writeFileSync(resolve(options.folder, `partial-${pending.seed}.json`), JSON.stringify(record(pending, plan)));
  const partialBefore = readFileSync(resolve(options.folder, `partial-${pending.seed}.json`), "utf8");
  const first = batchSummary(options.folder, plan, { workers: 4 });
  assert.equal(first.completed, 3);
  assert.throws(() => assertCompleteBatch(options.folder, plan, first), /every planned game/);
  // Simulate an intervening assessment and a different worker count. Its model
  // output cannot affect this generation: the input model and plan stay frozen.
  writeFileSync(resolve(f.root, "assessment-output.wasm"), "a different checkpoint");
  const resumed = ensureBatchPlan(options);
  assert.equal(resumed.sha256, plan.sha256);
  assert.equal(readFileSync(resolve(options.folder, "batch-plan.json"), "utf8"), planBefore);
  assert.equal(readFileSync(resolve(options.folder, `partial-${pending.seed}.json`), "utf8"), partialBefore);
  const alreadyDone = new Set(first.games.map((game: any) => game.seed));
  const remaining = slotsForWorker(resumed, 0, 1).filter((slot: any) => !alreadyDone.has(slot.seed));
  assert.deepEqual(remaining.map((slot: any) => slot.globalId), [3, 4, 5, 6, 7, 8, 9]);
  for (const slot of remaining) complete(options.folder, slot, resumed);
  assert.equal(assertCompleteBatch(options.folder, resumed, batchSummary(options.folder, resumed)).length, 10);
  rmSync(resolve(options.folder, `data/game-${pending.seed}.json.gz`));
  assert.throws(() => assertCompleteBatch(options.folder, resumed, batchSummary(options.folder, resumed)), /Missing trajectory/);
});

test("resume rejects changed model, opponent bytes, budget, split configuration, and any slot identity", (t) => {
  const f = fixture(t), options = f.options(), plan = ensureBatchPlan(options);
  complete(options.folder, plan.slots[0], plan);
  assert.throws(() => ensureBatchPlan({ ...options, runConfig: { ...f.runConfig, trainingActionBudgetMs: 5000 } }), /budget changed/);
  assert.throws(() => ensureBatchPlan({ ...options, runConfig: { ...f.runConfig, dataSplit: { validationSeeds: [plan.firstSeed] } } }), /split configuration changed/);
  const gamePath = resolve(options.folder, `games/game-${plan.firstSeed}.json`);
  writeFileSync(gamePath, JSON.stringify({ ...record(plan.slots[0], plan), currentSeat: 1 }));
  assert.throws(() => ensureBatchPlan(options));
  writeFileSync(gamePath, JSON.stringify(record(plan.slots[0], plan)));
  const partial = resolve(options.folder, `partial-${plan.slots[4].seed}.json`);
  writeFileSync(partial, JSON.stringify({ ...record(plan.slots[4], plan), opponentSha256: "wrong" }));
  assert.throws(() => ensureBatchPlan(options));
  rmSync(partial);
  writeFileSync(resolve(f.root, "sampling-baseline.wasm"), "changed baseline");
  assert.throws(() => ensureBatchPlan(options), /Frozen opponent changed/);
  writeFileSync(f.modelPath, "changed current model");
  assert.throws(() => ensureBatchPlan(options), /input model changed/);
});

test("legacy records retain old seed/parity schedule without rewriting the archive", (t) => {
  const f = fixture(t), options = f.options();
  mkdirSync(resolve(options.folder, "games"), { recursive: true });
  const seed = options.firstSeed + 1;
  const old = {
    seed, config: { seed, difficulty: "normal", humanFirst: false, yardSetup: "random" },
    currentSeat: 1, opponentType: "self", opponentPolicy: "baseline-and-selfplay",
    modelSha256: sha256(readFileSync(f.modelPath)), opponentSha256: sha256(readFileSync(f.modelPath)), actionBudgetMs: 2000,
  };
  const path = resolve(options.folder, `games/game-${seed}.json`), before = JSON.stringify(old, null, 3);
  writeFileSync(path, before);
  const plan = ensureBatchPlan(options);
  assert.equal(plan.schedule, "legacy-v0");
  assert.equal(plan.slots[1].initialFirstSeat, 1);
  assert.equal(samplingAssignment(1).initialFirstSeat, 0);
  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(batchSummary(options.folder, plan).completed, 1);
  assert.equal(ensureBatchPlan(options).sha256, plan.sha256);
});

test("reserved assessment seeds cannot become sampling slots and plan edits cannot pass resume validation", (t) => {
  const f = fixture(t), options = f.options();
  assert.throws(() => ensureBatchPlan({ ...options, runConfig: { ...f.runConfig, diagnosticSeeds: [options.firstSeed + 2] } }), /Reserved assessment seed/);
  const plan = ensureBatchPlan(options);
  const path = resolve(options.folder, "batch-plan.json");
  const changed = structuredClone(plan);
  changed.slots[0].currentSeat = 1;
  writeFileSync(path, JSON.stringify(changed));
  assert.throws(() => ensureBatchPlan(options), /Batch plan was modified/);
});
