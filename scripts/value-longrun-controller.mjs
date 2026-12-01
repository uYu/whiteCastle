// Durable local fitted-policy-iteration runner. Never writes the production core.
import assert from "node:assert/strict";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  mkdirSync,
  cpSync,
  readdirSync,
  unlinkSync,
  appendFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { ensureBatchPlan, collectBatchGames, assertCompleteBatch } from "./value-batch-plan.mjs";
const root = resolve(process.argv[2]),
  config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
const stopAtMs = config.stopAt ? Date.parse(config.stopAt) : Infinity;
assert.ok(stopAtMs === Infinity || Number.isFinite(stopAtMs));
assert.equal(config.batchGames, 10, "Training updates require fixed ten-game batches");
const evaluationGames = config.evalGames ?? 10;
assert.ok(Number.isInteger(evaluationGames) && evaluationGames >= 10 && evaluationGames % 2 === 0);
const atomic = (p, x) => {
  writeFileSync(p + ".tmp", JSON.stringify(x, null, 2) + "\n");
  renameSync(p + ".tmp", p);
};
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const hash = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const lock = join(root, "controller.lock");
if (existsSync(lock)) {
  const old = read(lock);
  let live = true;
  try {
    process.kill(old.pid, 0);
  } catch (e) {
    if (e.code === "ESRCH") live = false;
    else throw e;
  }
  assert.ok(!live, "A controller is already running");
  unlinkSync(lock);
}
writeFileSync(lock, JSON.stringify({ pid: process.pid }), { flag: "wx" });
let state = existsSync(join(root, "status.json"))
  ? read(join(root, "status.json"))
  : {
      startedAt: new Date().toISOString(),
      startedAtMs: Date.now(),
      nextGeneration: 1,
      nextEvaluation: 1,
      latest: join(root, "initial.wasm"),
      trainingGames: 0,
      generations: 0,
      evaluations: [],
    };
const runtime = join(root, "runtime"),
  node = config.node,
  python = config.python;
let child;
function evaluationTime(number) {
  return config.evaluationTimes
    ? Date.parse(config.evaluationTimes[number - 1])
    : state.startedAtMs + number * config.evalEveryMs;
}
function save(patch = {}) {
  state = {
    ...state,
    ...patch,
    pid: process.pid,
    updatedAt: new Date().toISOString(),
    heartbeatAt: new Date().toISOString(),
    deadline: new Date(Math.min(stopAtMs, state.startedAtMs + config.durationMs)).toISOString(),
    nextEvaluationAt:
      state.nextEvaluation <= config.evaluations
        ? new Date(evaluationTime(state.nextEvaluation)).toISOString()
        : null,
  };
  atomic(join(root, "status.json"), state);
}
function event(type, metrics = {}, extra = {}) {
  const x = {
    time: new Date().toISOString(),
    type,
    elapsedHours: (Date.now() - state.startedAtMs) / 3600000,
    metrics,
    ...extra,
  };
  appendFileSync(join(root, "events.jsonl"), JSON.stringify(x) + "\n");
  console.log(JSON.stringify(x));
}
async function run(exe, args, phase) {
  save({ phase, childCommand: args[0] });
  await new Promise((done, fail) => {
    child = spawn(exe, args, {
      cwd: runtime,
      detached: true,
      stdio: ["ignore", "inherit", "inherit"],
      env: {
        ...process.env,
        OMP_NUM_THREADS: "1",
        OPENBLAS_NUM_THREADS: "1",
        VECLIB_MAXIMUM_THREADS: "1",
      },
    });
    child.on("error", fail);
    child.on("exit", (code, signal) => {
      child = undefined;
      code === 0 ? done() : fail(Error(`${phase} exited ${code ?? signal}`));
    });
  });
}
async function report() {
  await run(
    node,
    [join(runtime, "scripts/report-value-longrun.mjs"), root],
    "report",
  );
}
const timer = setInterval(() => save(), 15000);
timer.unref();
let stopping = false;
let deadlineReached = false;
function stopChild() {
  const active = child;
  if (!active) return;
  try { process.kill(-active.pid, "SIGTERM"); }
  catch (error) { if (error.code !== "ESRCH") throw error; }
  const force = setTimeout(() => {
    if (child !== active) return;
    try { process.kill(-active.pid, "SIGKILL"); }
    catch (error) { if (error.code !== "ESRCH") throw error; }
  }, 5000);
  force.unref();
}
const deadlineTimer = Number.isFinite(stopAtMs) ? setTimeout(() => {
  deadlineReached = true;
  stopping = true;
  save({ phase: "deadline" });
  stopChild();
}, Math.max(0, stopAtMs - Date.now())) : undefined;
deadlineTimer?.unref();
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, () => {
    stopping = true;
    save({ phase: "stopping" });
    stopChild();
  });
const stoppingRequested = () => stopping || Date.now() >= stopAtMs || existsSync(join(root, "STOP"));
try {
  save({ status: "running" });
  event("started", { resume: Number(state.generations > 0) });
  while (state.nextEvaluation <= config.evaluations) {
    if (stoppingRequested()) {
      save({ status: "stopped", phase: "stopped" });
      event("stopped");
      break;
    }
    const due = evaluationTime(state.nextEvaluation);
    if (Date.now() + 30000 >= due) {
      if (Date.now() < due)
        await new Promise((done) => setTimeout(done, due - Date.now()));
      const hour = (due - state.startedAtMs) / 3600000,
        folder = join(
          root,
          "evaluations",
          config.evaluationTimes ? `stage-${String(state.nextEvaluation).padStart(2, "0")}`
            : `hour-${String(hour).padStart(2, "0")}`,
        );
      mkdirSync(folder, { recursive: true });
      // The chosen model is frozen before the first game of this assessment.
      const frozen = join(folder, "frozen-model.wasm");
      if (!existsSync(frozen)) cpSync(state.latest, frozen);
      const origin = join(folder, "checkpoint.json");
      if (!existsSync(origin))
        atomic(origin, {
          model: state.latest,
          sha256: hash(frozen),
          scheduledHour: hour,
          frozenAt: new Date().toISOString(),
          usedForTraining: false,
        });
      event(
        "evaluation-start",
        { scheduled_hour: hour, games: evaluationGames },
        { model: hash(frozen) },
      );
      await run(
        node,
        [
          "--experimental-strip-types",
          join(runtime, "scripts/compare-equal-time.ts"),
          join(root, "before.wasm"),
          String(evaluationGames / 2),
          String(config.evalFirstSeed + (state.nextEvaluation - 1) * evaluationGames / 2),
          "normal",
          "--strategy",
          `--current=${frozen}`,
          `--output=${folder}`,
        ],
        `evaluation-${hour}h`,
      );
      const summary = read(join(folder, "summary.json"));
      assert.equal(summary.completed, evaluationGames);
      assert.equal(summary.baselineSha256, config.baselineSha256);
      // Re-run the referee over every stored move and seven-component final score.
      await run(
        node,
        [
          "--experimental-strip-types",
          join(runtime, "scripts/check-longrun-evaluation.ts"),
          folder,
        ],
        `verify-evaluation-${hour}h`,
      );
      const result = {
        hour,
        folder,
        modelSha256: summary.currentSha256,
        wins: summary.after.wins,
        meanScore: summary.after.meanScore,
        baselineMeanScore: summary.before.meanScore,
        meanDifference: summary.meanScoreDifference,
      };
      save({
        nextEvaluation: state.nextEvaluation + 1,
        evaluations: [...state.evaluations, result],
      });
      event(
        "evaluation-complete",
        {
          scheduled_hour: hour,
          wins: result.wins,
          win_rate: result.wins / evaluationGames,
          mean_score: result.meanScore,
          baseline_mean_score: result.baselineMeanScore,
          mean_difference: result.meanDifference,
          dice_ms: summary.after.diceCoreMs.mean,
          over_budget: summary.after.diceActionsOverBudget,
        },
        { report: folder },
      );
      await report();
      continue;
    }
    // Leave enough time for one complete game. The wall-clock assessment schedule
    // is anchored to the initial start, not shifted by assessment duration.
    if (Date.now() + 180000 >= due) {
      save({ phase: "waiting-for-evaluation" });
      await new Promise((done) =>
        setTimeout(done, Math.min(30000, due - Date.now())),
      );
      continue;
    }
    const generation = state.nextGeneration,
      tag = `generation-${String(generation).padStart(4, "0")}`;
    const batch = join(root, "selfplay", tag),
      checkpoint = join(root, "checkpoints", tag);
    mkdirSync(batch, { recursive: true });
    mkdirSync(checkpoint, { recursive: true });
    const input = join(batch, "input-model.wasm");
    if (!existsSync(input)) cpSync(state.latest, input);
    const globalStart = (generation - 1) * config.batchGames;
    const firstSeed = config.trainFirstSeed + globalStart;
    const plan = ensureBatchPlan({ folder: batch, modelPath: input, firstSeed,
      count: config.batchGames, globalStart, runConfig: config });
    // Evaluation never changes this generation's input model or its slot IDs.
    save({ activeBatch: batch, activeBatchPlanSha256: plan.sha256,
      activeBatchModelSha256: plan.modelSha256 });
    await run(
      node,
      [
        "--experimental-strip-types",
        join(runtime, config.selfplayWorkers > 1
          ? "scripts/value-parallel-selfplay.mjs"
          : "scripts/value-longrun-selfplay.ts"),
        batch,
        input,
        String(firstSeed),
        String(config.batchGames),
        String(due - 30000),
      ],
      "selfplay",
    );
    if (!existsSync(join(batch, "summary.json"))) {
      await new Promise((done) => setTimeout(done, 1000));
      continue;
    }
    const batchSummary = read(join(batch, "summary.json"));
    const completed = collectBatchGames(batch, plan).length;
    if (completed !== plan.count) {
      save({ phase: "incomplete-batch", activeBatchCompleted: completed });
      // Keep nextGeneration/input-model fixed. A due assessment runs at the top
      // of this loop, then these same missing slots resume with the same model.
      continue;
    }
    assertCompleteBatch(batch, plan, batchSummary);
    if (stoppingRequested()) continue;
    // Keep all archives, while fitting on a bounded replay buffer plus fixed
    // historical games. Evaluation seeds are excluded from this data source.
    const all = [];
    for (const name of readdirSync(join(root, "selfplay")).sort()) {
      const directory = join(root, "selfplay", name);
      const priorPlan = join(directory, "batch-plan.json");
      if (existsSync(priorPlan)) {
        const frozen = read(priorPlan);
        if (collectBatchGames(directory, frozen).length !== frozen.count) continue;
      }
      const p = join(directory, "data");
      if (existsSync(p))
        for (const n of readdirSync(p)
          .filter((n) => n.endsWith(".json.gz"))
          .sort())
          all.push(join(p, n));
    }
    const recent=all.slice(-config.replayBufferGames);
    const scheduledEvaluationSeeds = Array.from({ length: config.evaluations * evaluationGames / 2 }, (_, i) => config.evalFirstSeed + i);
    atomic(join(checkpoint,"data-manifest.json"), {
      historical: join(root,"historical-trajectories.json.gz"), replayFiles: recent,
      previousModel: state.latest.replace(/[^/]+$/, "model.json"),
      batchPlan: join(batch, "batch-plan.json"), batchPlanSha256: plan.sha256,
      dataSplit: config.dataSplit ?? {},
      diagnosticSeeds: config.diagnosticSeeds ?? [],
      evaluationSeeds: [...new Set([...(config.evaluationSeeds ?? []), ...scheduledEvaluationSeeds])],
      confirmationSeeds: config.confirmationSeeds ?? [],
    });
    for (const f of [
      "baseline-source.cpp",
      "baseline-build.json",
      "before.wasm",
    ])
      cpSync(join(root, f), join(checkpoint, f));
    await run(
      python,
      [join(runtime, "scripts/train-neural-value.py"), checkpoint],
      "train",
    );
    await run(
      node,
      [
        join(runtime, "scripts/build-neural-value.mjs"),
        checkpoint,
        config.modelBuildMode ?? "candidate",
        ...(config.simd ? ["--simd"] : []),
      ],
      "build",
    );
    await run(
      node,
      [
        "--experimental-strip-types",
        join(runtime, "scripts/check-longrun-model.ts"),
        root,
        checkpoint,
      ],
      "verify-model",
    );
    const model = read(join(checkpoint, "model.json"));
    const manifest = read(join(checkpoint, "wasm-build.json"));
    assert.equal(hash(join(checkpoint, "after.wasm")), manifest.wasmSha256);
    save({
      latest: join(checkpoint, "after.wasm"),
      nextGeneration: generation + 1,
      generations: state.generations + 1,
      trainingGames: state.trainingGames + completed,
      activeBatch: null,
      activeBatchPlanSha256: null,
      activeBatchModelSha256: null,
      activeBatchCompleted: null,
    });
    event(
      "checkpoint",
      {
        generation,
        training_games: state.trainingGames,
        buffer_games: recent.length,
        validation_rmse: model.validationRMSE,
        feature_version: model.featureVersion,
        hidden_units: model.architecture[1],
      },
      { model: manifest.wasmSha256 },
    );
    await report();
  }
  if (state.nextEvaluation > config.evaluations) {
    save({
      status: "complete",
      phase: "complete",
      finishedAt: new Date().toISOString(),
    });
    event("complete", {
      training_games: state.trainingGames,
      generations: state.generations,
      evaluations: state.evaluations.length,
    });
    await report();
    save({ phase: "complete" });
  }
} catch (e) {
  save({
    status: deadlineReached ? "complete" : stopping ? "stopped" : "failed",
    phase: deadlineReached ? "complete" : stopping ? "stopped" : "failed",
    error: String(e.stack ?? e),
  });
  event(stopping ? "stopped" : "failed", {}, { error: String(e) });
  process.exitCode = stopping ? 0 : 1;
} finally {
  clearInterval(timer);
  clearTimeout(deadlineTimer);
  if (Date.now() >= stopAtMs) save({ status: "complete", phase: "complete", finishedAt: new Date().toISOString() });
  // Always leave a readable report, including a deadline-interrupted game.
  const { spawnSync } = await import("node:child_process");
  spawnSync(node, [join(runtime, "scripts/report-value-longrun.mjs"), root], { cwd: runtime, stdio: "inherit" });
  if (existsSync(lock)) unlinkSync(lock);
}
