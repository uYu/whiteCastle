// Durable sampling identities. Workers consume this file; they never choose seats,
// opponents, seeds, or model versions from their local loop counter.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const VALUE_SPLIT_SALT = "white-castle-value-split-v1:";
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const fileHash = (path) => sha256(readFileSync(path));
const safeInteger = (n) => Number.isSafeInteger(n) && n >= 0;

export function valueDataSplit(seed, options = {}) {
  assert.ok(safeInteger(seed));
  assert.equal(options.salt ?? VALUE_SPLIT_SALT, VALUE_SPLIT_SALT, "Frozen split salt cannot change");
  const listedTrain = options.trainSeeds?.includes(seed);
  const listedValidation = options.validationSeeds?.includes(seed);
  const explicit = options.seedSplits?.[String(seed)];
  assert.ok(!explicit || ["train", "validation"].includes(explicit), "Invalid data split");
  assert.ok(!(listedTrain && listedValidation), `Conflicting split for seed ${seed}`);
  assert.ok(!explicit || !listedTrain || explicit === "train", `Conflicting split for seed ${seed}`);
  assert.ok(!explicit || !listedValidation || explicit === "validation", `Conflicting split for seed ${seed}`);
  assert.ok(!explicit || !options.validationSeeds || listedValidation === (explicit === "validation"), `Conflicting fixed validation set for seed ${seed}`);
  if (explicit) return explicit;
  if (listedTrain) return "train";
  if (listedValidation) return "validation";
  if (options.validationSeeds) return "train";
  const bucket = Number.parseInt(sha256(`${options.salt ?? VALUE_SPLIT_SALT}${seed}`).slice(0, 8), 16) % 5;
  return bucket === 0 ? "validation" : "train";
}

export function samplingAssignment(globalId, opponentPolicy = "baseline-and-selfplay") {
  assert.ok(safeInteger(globalId));
  assert.ok(["baseline-and-selfplay", "selfplay-only"].includes(opponentPolicy));
  return {
    currentSeat: globalId % 2,
    initialFirstSeat: Math.floor(globalId / 2) % 2,
    opponentType: opponentPolicy !== "selfplay-only" && [0, 5, 10, 15].includes(globalId % 16) ? "baseline" : "self",
  };
}

export function slotsForWorker(plan, worker = 0, workers = 1) {
  assert.ok(Number.isInteger(workers) && workers > 0);
  assert.ok(Number.isInteger(worker) && worker >= 0 && worker < workers);
  return plan.slots.filter((slot) => slot.index % workers === worker);
}

const planDigest = (plan) => {
  const { sha256: ignored, ...content } = plan;
  return sha256(JSON.stringify(content));
};

export function validateBatchPlan(plan) {
  assert.equal(plan.version, 1, "Unsupported batch plan version");
  assert.ok(["balanced-16-v1", "legacy-v0"].includes(plan.schedule));
  assert.equal(plan.sha256, planDigest(plan), "Batch plan was modified");
  assert.ok(safeInteger(plan.globalStart) && safeInteger(plan.firstSeed));
  assert.ok(Number.isInteger(plan.count) && plan.count > 0);
  assert.equal(plan.slots.length, plan.count);
  for (const [index, slot] of plan.slots.entries()) {
    assert.equal(slot.index, index);
    assert.equal(slot.globalId, plan.globalStart + index);
    assert.equal(slot.seed, plan.firstSeed + index);
    assert.equal(slot.modelSha256, plan.modelSha256);
    assert.equal(slot.actionBudgetMs, plan.actionBudgetMs);
    assert.equal(slot.opponentPolicy, plan.opponentPolicy);
    assert.equal(slot.config.seed, slot.seed);
    assert.equal(slot.config.humanFirst, slot.initialFirstSeat === 0);
    assert.equal(slot.dataSplit, valueDataSplit(slot.seed, plan.dataSplit));
    if (plan.schedule === "balanced-16-v1") {
      assert.ok(["baseline-and-selfplay", "selfplay-only"].includes(plan.opponentPolicy));
      const assignment = samplingAssignment(slot.globalId, plan.opponentPolicy);
      for (const key of Object.keys(assignment)) assert.equal(slot[key], assignment[key]);
    }
    if (slot.opponentType === "self") assert.equal(slot.opponentSha256, slot.modelSha256);
  }
  return plan;
}

export function assertSlotRecord(record, slot, plan, { partial = false } = {}) {
  const legacy = plan.schedule === "legacy-v0";
  if (!legacy || record.batchPlanSha256 !== undefined) {
    assert.equal(record.batchPlanSha256, plan.sha256, `Wrong batch plan for seed ${slot.seed}`);
    assert.equal(record.globalId, slot.globalId);
    assert.equal(record.dataSplit, slot.dataSplit);
    assert.equal(record.opponentType, slot.opponentType);
    assert.equal(record.currentSeat, slot.currentSeat);
    assert.equal(record.initialFirstSeat, slot.initialFirstSeat);
    assert.equal(record.opponentSha256, slot.opponentSha256);
  }
  if (!partial || record.seed !== undefined) assert.equal(record.seed, slot.seed);
  assert.deepEqual(record.config, slot.config, `Config changed for seed ${slot.seed}`);
  assert.equal(record.modelSha256, slot.modelSha256);
  assert.equal(record.actionBudgetMs ?? 5000, slot.actionBudgetMs);
  assert.equal(record.opponentPolicy ?? "baseline-initial-selfplay", slot.opponentPolicy);
  if (!partial || record.opponentType !== undefined) assert.equal(record.opponentType, slot.opponentType);
  if (!partial || record.currentSeat !== undefined) assert.equal(record.currentSeat, slot.currentSeat);
  if (record.opponentSha256 !== undefined) assert.equal(record.opponentSha256, slot.opponentSha256);
  return record;
}

export function collectBatchGames(folder, plan) {
  validateBatchPlan(plan);
  return plan.slots.flatMap((slot) => {
    const game = resolve(folder, `games/game-${slot.seed}.json`);
    return existsSync(game) ? [assertSlotRecord(read(game), slot, plan)] : [];
  });
}

export function assertCompleteBatch(folder, plan, summary) {
  const games = collectBatchGames(folder, plan);
  assert.equal(games.length, plan.count, "Training requires every planned game; incomplete batch must resume");
  assert.equal(summary.planned, plan.count);
  assert.equal(summary.completed, plan.count);
  assert.equal(summary.games.length, plan.count);
  assert.equal(summary.batchPlanSha256, plan.sha256);
  assert.deepEqual(summary.games.map((g) => g.seed).sort((a, b) => a - b), plan.slots.map((s) => s.seed));
  for (const slot of plan.slots) {
    assertSlotRecord(summary.games.find((g) => g.seed === slot.seed), slot, plan);
    assert.ok(existsSync(resolve(folder, `replays/game-${slot.seed}.json`)), "Missing replay");
    assert.ok(existsSync(resolve(folder, `data/game-${slot.seed}.json.gz`)), "Missing trajectory");
  }
  return games;
}

export function batchSummary(folder, plan, extra = {}) {
  const games = collectBatchGames(folder, plan);
  return {
    planned: plan.count, completed: games.length, firstSeed: plan.firstSeed,
    globalStart: plan.globalStart, modelSha256: plan.modelSha256,
    actionBudgetMs: plan.actionBudgetMs, opponentPolicy: plan.opponentPolicy,
    batchPlanSha256: plan.sha256, batchPlan: "batch-plan.json",
    games, samples: plan.slots.map((slot) => slot.seed), ...extra,
  };
}

export function ensureBatchPlan({ folder, modelPath, firstSeed, count, runConfig, globalStart }) {
  const dir = resolve(folder), root = resolve(dir, "../..");
  const file = resolve(dir, "batch-plan.json");
  const modelSha256 = fileHash(modelPath);
  const actionBudgetMs = runConfig.trainingActionBudgetMs ?? 5000;
  const opponentPolicy = runConfig.opponentPolicy ?? "baseline-and-selfplay";
  const dataSplit = runConfig.dataSplit ?? {};
  assert.ok(safeInteger(firstSeed) && Number.isInteger(count) && count > 0);
  assert.ok(Number.isInteger(actionBudgetMs) && actionBudgetMs >= 100 && actionBudgetMs <= 10000);
  globalStart ??= firstSeed - runConfig.trainFirstSeed;
  assert.ok(safeInteger(globalStart), "A monotonic global sampling ID is required");
  const reserved = new Set(["diagnosticSeeds", "evaluationSeeds", "confirmationSeeds"].flatMap((key) => [
    ...(runConfig[key] ?? []), ...(dataSplit[key] ?? []),
  ]));
  const evaluationGames = runConfig.evalGames ?? 10;
  if (Number.isSafeInteger(runConfig.evalFirstSeed) && Number.isInteger(runConfig.evaluations))
    for (let i = 0; i < runConfig.evaluations * evaluationGames / 2; i++) reserved.add(runConfig.evalFirstSeed + i);
  for (let index = 0; index < count; index++)
    assert.ok(!reserved.has(firstSeed + index), `Reserved assessment seed ${firstSeed + index} cannot enter sampling`);
  mkdirSync(dir, { recursive: true });
  if (existsSync(file)) {
    const plan = validateBatchPlan(read(file));
    assert.equal(plan.firstSeed, firstSeed);
    assert.equal(plan.count, count);
    assert.equal(plan.globalStart, globalStart);
    assert.equal(plan.modelSha256, modelSha256, "Batch input model changed");
    assert.equal(plan.actionBudgetMs, actionBudgetMs, "Batch action budget changed");
    assert.equal(plan.opponentPolicy, opponentPolicy, "Batch opponent policy changed");
    assert.deepEqual(plan.dataSplit, dataSplit, "Batch split configuration changed");
    for (const slot of plan.slots) {
      assert.equal(fileHash(slot.opponentPath), slot.opponentSha256, "Frozen opponent changed");
      const partial = resolve(dir, `partial-${slot.seed}.json`);
      if (existsSync(partial)) assertSlotRecord(read(partial), slot, plan, { partial: true });
    }
    collectBatchGames(dir, plan);
    return plan;
  }
  // Old archives retain their old parity/seed schedule. Only a fresh directory
  // opts in to the balanced schedule; existing games are never reinterpreted.
  const legacy = readdirSync(dir).some((name) => {
    if (/^(partial-\d+\.json|summary(?:-worker-\d+)?\.json|progress(?:-worker-\d+)?\.json)$/.test(name)) return true;
    return ["games", "replays", "data"].includes(name) && readdirSync(resolve(dir, name)).length > 0;
  });
  if (!legacy) {
    assert.equal(count, 10, "New sampling batches contain exactly ten games");
    assert.ok(["baseline-and-selfplay", "selfplay-only"].includes(opponentPolicy), "New batches require current-model self-play or baseline/current-model mixture");
  }
  const slots = Array.from({ length: count }, (_, index) => {
    const globalId = globalStart + index, seed = firstSeed + index;
    const assignment = legacy ? {
      currentSeat: index % 2, initialFirstSeat: index % 2,
      opponentType: seed % 4 === 0 ? "baseline" : opponentPolicy === "baseline-initial-selfplay" && seed % 4 === 1 ? "initial" : "self",
    } : samplingAssignment(globalId, opponentPolicy);
    const opponentPath = assignment.opponentType === "self" ? resolve(modelPath)
      : resolve(root, assignment.opponentType === "baseline"
        ? actionBudgetMs === 5000 ? "before.wasm" : "sampling-baseline.wasm"
        : actionBudgetMs === 5000 ? "initial.wasm" : "sampling-initial.wasm");
    const oldGame = resolve(dir, `games/game-${seed}.json`), partial = resolve(dir, `partial-${seed}.json`);
    const old = existsSync(oldGame) ? read(oldGame) : existsSync(partial) ? read(partial) : undefined;
    return {
      index, globalId, seed, ...assignment, modelSha256,
      opponentPath, opponentSha256: fileHash(opponentPath), actionBudgetMs, opponentPolicy,
      dataSplit: valueDataSplit(seed, dataSplit),
      config: old?.config ?? { seed, difficulty: "normal", humanFirst: assignment.initialFirstSeat === 0, yardSetup: "random" },
    };
  });
  const content = {
    version: 1, schedule: legacy ? "legacy-v0" : "balanced-16-v1",
    createdAt: new Date().toISOString(), globalStart, firstSeed, count,
    modelPath: resolve(modelPath), modelSha256, actionBudgetMs, opponentPolicy, dataSplit, slots,
  };
  const plan = { ...content, sha256: planDigest(content) };
  validateBatchPlan(plan);
  for (const slot of slots) {
    const game = resolve(dir, `games/game-${slot.seed}.json`), partial = resolve(dir, `partial-${slot.seed}.json`);
    if (existsSync(game)) assertSlotRecord(read(game), slot, plan);
    if (existsSync(partial)) assertSlotRecord(read(partial), slot, plan, { partial: true });
  }
  // Exclusive creation prevents two independent launches from choosing different
  // identities. The controller or parallel parent creates this before workers.
  writeFileSync(file, JSON.stringify(plan, null, 2) + "\n", { flag: "wx" });
  return plan;
}
