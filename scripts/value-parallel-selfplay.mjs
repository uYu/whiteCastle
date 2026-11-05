// Independent training games share a frozen model and keep disjoint seed slots.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const [folder, modelPath, seedText, countText, deadlineText] = process.argv.slice(2);
const dir = resolve(folder);
const root = resolve(dir, "../..");
const count = Number(countText);
const firstSeed = Number(seedText);
const config = JSON.parse(readFileSync(resolve(root, "config.json"), "utf8"));
const actionBudgetMs = config.trainingActionBudgetMs ?? 5000;
const opponentPolicy = config.opponentPolicy ?? "baseline-and-selfplay";
const workers = Math.min(config.selfplayWorkers, count);
assert.ok(Number.isInteger(workers) && workers > 0);
assert.ok(Number.isSafeInteger(firstSeed) && Number.isInteger(count) && count > 0);
const modelHash = createHash("sha256").update(readFileSync(modelPath)).digest("hex");
const script = fileURLToPath(new URL("./value-longrun-selfplay.ts", import.meta.url));
const extraArgs = process.argv.slice(7);
mkdirSync(dir, { recursive: true });

function atomic(name, data) {
  const file = resolve(dir, name);
  writeFileSync(file + ".tmp", JSON.stringify(data));
  renameSync(file + ".tmp", file);
}

function publish() {
  const games = [];
  for (let i = 0; i < count; ++i) {
    const path = resolve(dir, `games/game-${firstSeed + i}.json`);
    if (!existsSync(path)) continue;
    const game = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(game.seed, firstSeed + i);
    assert.equal(game.modelSha256, modelHash);
    assert.equal(game.actionBudgetMs ?? 5000, actionBudgetMs);
    assert.equal(game.opponentPolicy ?? "baseline-initial-selfplay", opponentPolicy);
    games.push(game);
  }
  if (games.length) atomic("summary.json", {
    planned: count, completed: games.length, firstSeed, modelSha256: modelHash,
    workers, actionBudgetMs, opponentPolicy, games,
    samples: Array.from({ length: Math.min(10, count) },
      (_, i) => firstSeed + Math.floor(i * count / Math.min(10, count))),
  });
  const progress = [];
  for (let worker = 0; worker < workers; ++worker) {
    const file = resolve(dir, `progress-worker-${worker}.json`);
    if (existsSync(file)) progress.push(JSON.parse(readFileSync(file, "utf8")));
  }
  progress.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (progress.length) atomic("progress.json", {
    ...progress[0], completed: games.length, workers, workerProgress: progress,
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
