// Independent training games share a frozen model and keep disjoint seed slots.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureBatchPlan, batchSummary } from "./value-batch-plan.mjs";

const [folder, modelPath, seedText, countText, deadlineText] = process.argv.slice(2);
const dir = resolve(folder);
const root = resolve(dir, "../..");
const count = Number(countText);
const firstSeed = Number(seedText);
const config = JSON.parse(readFileSync(resolve(root, "config.json"), "utf8"));
const workers = Math.min(config.selfplayWorkers, count);
assert.ok(Number.isInteger(workers) && workers > 0);
assert.ok(Number.isSafeInteger(firstSeed) && Number.isInteger(count) && count > 0);
const script = fileURLToPath(new URL("./value-longrun-selfplay.ts", import.meta.url));
const extraArgs = process.argv.slice(7);
mkdirSync(dir, { recursive: true });
// Persist exactly once before concurrent workers can start or resume a slot.
const plan = ensureBatchPlan({ folder: dir, modelPath, firstSeed, count, runConfig: config });

function atomic(name, data) {
  const file = resolve(dir, name);
  writeFileSync(file + ".tmp", JSON.stringify(data));
  renameSync(file + ".tmp", file);
}

function publish() {
  const summary = batchSummary(dir, plan, { workers });
  atomic("summary.json", summary);
  const progress = [];
  for (let worker = 0; worker < workers; ++worker) {
    const file = resolve(dir, `progress-worker-${worker}.json`);
    if (existsSync(file)) progress.push(JSON.parse(readFileSync(file, "utf8")));
  }
  progress.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (progress.length) atomic("progress.json", {
    ...progress[0], completed: summary.completed, workers, workerProgress: progress,
    updatedAt: new Date().toISOString(),
  });
}

const children = [];
let publishError;
const timer = setInterval(() => {
  try { publish(); }
  catch (error) {
    publishError = error;
    for (const child of children) child.kill("SIGTERM");
  }
}, 5000);
try {
  await Promise.all(Array.from({ length: workers }, (_, worker) =>
    new Promise((done, fail) => {
      const child = spawn(process.execPath, [
        "--experimental-strip-types", script,
        dir, modelPath, seedText, countText, deadlineText,
        ...extraArgs,
        `--worker=${worker}`, `--workers=${workers}`,
      ], { stdio: "inherit", env: process.env });
      children.push(child);
      child.on("error", fail);
      child.on("exit", (code, signal) =>
        code === 0 ? done() : fail(new Error(`Self-play worker ${worker} exited ${code ?? signal}`)));
    })));
  if (publishError) throw publishError;
  publish();
} finally {
  clearInterval(timer);
  for (const child of children)
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
}
