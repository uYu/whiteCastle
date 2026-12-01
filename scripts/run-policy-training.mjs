// Explicit finite policy-training runs. No baseline battles or background jobs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, cpSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { assertCompleteBatch, batchSummary, ensureBatchPlan } from "./value-batch-plan.mjs";
import { policyRuntimeManifest, verifyPolicyRuntime, drainPolicyWorkers } from "./policy-run-lifecycle.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2), folder = args[0];
assert.ok(folder && !folder.startsWith("--"), "Usage: node scripts/run-policy-training.mjs ROOT --batches=1 [--workers=4] [--seed=4300000] [--python=python3]");
const option = (name) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const root = resolve(folder), batches = Number(option("batches") ?? 1);
assert.ok(Number.isInteger(batches) && batches >= 1);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const read = path => JSON.parse(readFileSync(path, "utf8"));
const atomic = (path, data) => {
  writeFileSync(path + ".tmp", JSON.stringify(data, null, 2) + "\n");
  renameSync(path + ".tmp", path);
};
mkdirSync(root, { recursive: true });
const lock = resolve(root, "policy-controller.lock");
if (existsSync(lock)) {
  const previous = read(lock);
  let live = true;
  try { process.kill(previous.pid, 0); } catch (error) { if (error.code === "ESRCH") live = false; else throw error; }
  assert.ok(!live, "A policy training controller is already running");
  unlinkSync(lock);
}
writeFileSync(lock, JSON.stringify({ pid: process.pid }), { flag: "wx" });
const children = new Set();
let stopping = false;
const stop = () => { stopping = true; for (const child of children) child.kill("SIGTERM"); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
async function run(executable, arguments_) {
  assert.ok(!stopping, "Training stopped; resume the same run directory");
  await new Promise((done, fail) => {
    const child = spawn(executable, arguments_, { cwd: repository, stdio: "inherit", env: {
      ...process.env, PYTHONDONTWRITEBYTECODE: "1", OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1", VECLIB_MAXIMUM_THREADS: "1",
    } });
    children.add(child);
    child.on("error", error => { children.delete(child); fail(error); });
    child.on("exit", (code, signal) => {
      children.delete(child);
      code === 0 ? done() : fail(new Error(`${executable} exited ${code ?? signal}`));
    });
  });
}
function freeze(source, target) {
  if (existsSync(target)) assert.equal(sha(readFileSync(source)), sha(readFileSync(target)), `Frozen file changed: ${target}`);
  else cpSync(source, target);
}
function assertBuiltCore(folder, candidatePolicy = "prefix-v1", probabilityPolicy = "flat-v1") {
  const build = read(resolve(folder, "wasm-build.json"));
  assert.equal(build.policyModelSha256, sha(readFileSync(resolve(folder, "policy-model.json"))), "Wasm was built from different policy weights");
  assert.equal(build.wasmSha256, sha(readFileSync(resolve(folder, "after.wasm"))), "Frozen policy Wasm changed");
  assert.equal(build.sourceSha256, sha(readFileSync(resolve(folder, "policy-source.cpp"))), "Frozen policy source changed");
  assert.equal(build.candidatePolicy ?? "prefix-v1", candidatePolicy, "Frozen candidate generator changed");
  assert.equal(build.probabilityPolicy ?? "flat-v1", probabilityPolicy, "Frozen probability policy changed");
}
function initialPolicy(seed, config) {
  let state = seed >>> 0;
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return (state / 4294967296 - .5) * .04; };
  const matrix = size => Array.from({ length: size }, () => Array.from({ length: 16 }, random));
  const fresh = { architecture: [4096, 512, 16, 1], featureVersion: 3, policyVersion: 1,
    method: "Public-state and public action-prefix shared scorer; on-policy REINFORCE", initializationSeed: seed,
    battleValidated: false, ws: matrix(4096), wa: matrix(512), b1: Array(16).fill(0), w2: Array.from({ length: 16 }, random), b2: 0 };
  const imported = config.initialModel ? read(config.initialModel.path) : fresh;
  if (config.initialModel) assert.equal(sha(readFileSync(config.initialModel.path)), config.initialModel.sha256, "Initial policy weights changed");
  assert.notEqual(imported.purpose, "diagnostic-supervised-fit-only", "Diagnostic fitting weights cannot silently become an on-policy initialization");
  return { ...imported, policyVersion: config.policyHead === "bilinear-tanh" ? 2 : 1,
    head: config.policyHead, scoreScale: config.scoreScale,
    ...(config.initialModel && { parentPolicyModelSha256: config.initialModel.sha256, initialization: "Imported parameter arrays; clean Adam state in a new frozen run" }) };
}
function report(config, status) {
  const labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"];
  const sections = [];
  const firstReported = config.reportMode === "latest" ? Math.max(1, status.completedBatches ?? 0) : 1;
  for (let generation = firstReported; generation <= (status.completedBatches ?? 0); generation++) {
    const tag = `generation-${String(generation).padStart(4, "0")}`;
    const summary = read(resolve(root, "selfplay", tag, "summary.json"));
    const metrics = read(resolve(root, "checkpoints", tag, "training-metrics.json"));
    const tables = summary.games.map(game => {
      const scores = game.scoreTotals ?? game.scores;
      const components = game.breakdown;
      const component = (player, index) => Array.isArray(components[player]) ? components[player][index] : components[player][labels[index]];
      const replay = `selfplay/${tag}/replays/game-${game.seed}.json`;
      return `<details><summary>种子 ${game.seed} · ${scores.join(" / ")}</summary><a href="${replay}">C++可重放存档</a><table><tr><th>项目</th><th>席位0</th><th>席位1</th></tr>${labels.map((label, i) => `<tr><td>${label}</td><td>${component(0, i)}</td><td>${component(1, i)}</td></tr>`).join("")}<tr><th>总分</th><td>${scores[0]}</td><td>${scores[1]}</td></tr></table></details>`;
    }).join("");
    const escaped = JSON.stringify(metrics, null, 2).replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    const format = value => Number.isFinite(value) ? value.toPrecision(6) : "未记录";
    const behavior = metrics.normalizedEntropy === undefined ? "" : `<table><tr><th>更新指标</th><th>采样模型</th><th>更新后（同候选重算）</th></tr><tr><td>归一化熵，1 为均匀</td><td>${format(metrics.normalizedEntropy)}</td><td>${format(metrics.postNormalizedEntropy)}</td></tr><tr><td>最大概率／均匀概率</td><td>${format(metrics.maxProbUniformRatio)}</td><td>${format(metrics.postMaxProbUniformRatio)}</td></tr><tr><td>本次 KL（旧→新）</td><td colspan="2">${format(metrics.weightedKLOldToNew)}</td></tr><tr><td>平均概率总变差</td><td colspan="2">${format(metrics.weightedProbabilityTotalVariation)}</td></tr><tr><td>接受更新／步长倍数</td><td colspan="2">${metrics.updateAccepted ?? true} / ${metrics.stepCalibration?.selectedStepMultiplier ?? "未记录"}</td></tr></table>`;
    sections.push(`<section><h2>${tag} · 全部十局</h2><p>纯当前模型自弈；每次完整骰子行动 ${config.trainingActionBudgetMs / 1000} 秒，连锁选择共享余额。策略头：${config.policyHead ?? "additive-relu"}。候选生成：${config.candidatePolicy ?? "prefix-v1"}。概率：${config.probabilityPolicy ?? "flat-v1"}。</p>${behavior}<a href="selfplay/${tag}/summary.json">逐局搜索和计分</a> · <a href="checkpoints/${tag}/training-metrics.json">策略更新指标</a><details><summary>完整训练指标</summary><pre>${escaped}</pre></details>${tables}</section>`);
  }
  writeFileSync(resolve(root, "index.html"), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>完整行动策略训练</title><style>body{max-width:1050px;margin:30px auto;padding:20px;font:16px/1.6 system-ui;background:#f5f3eb;color:#213c36}section{padding:20px;margin:25px 0;background:white}table{border-collapse:collapse;width:100%}th,td{padding:6px;border-bottom:1px solid #ddd;text-align:right}td:first-child,th:first-child{text-align:left}pre{white-space:pre-wrap;overflow-wrap:anywhere}details{padding:10px}</style><h1>完整行动策略训练</h1><p>当前模型独立自弈，用实际C++终局分差训练行动概率。以下自弈分数用于检查训练分布，不能证明对外棋力提升。本运行不执行基线对战。</p><p>完成 ${status.completedBatches ?? 0} 批，每批十局。<a href="config.json">配置</a> · <a href="status.json">状态</a>${config.reportMode === "latest" ? ' · <a href="overnight.html">全部批次与夜间训练状态</a>（此页只展示最新完整十局）' : ""}</p>${sections.join("")}</html>`);
}
let status;
try {
  const configPath = resolve(root, "config.json");
  if (!existsSync(configPath)) {
    const workers = Number(option("workers") ?? 4), seed = Number(option("seed") ?? 4300000);
    const policyHead = option("head") ?? "additive-relu", scoreScale = Number(option("score-scale") ?? 8);
    const candidatePolicy = option("candidate-policy") ?? "prefix-v1";
    const probabilityPolicy = option("probability-policy") ?? "flat-v1";
    const reportMode = option("report-mode") ?? "all";
    const learningRate = Number(option("learning-rate") ?? .001), calibrate = args.includes("--calibrate");
    const initialModel = option("initial-model") ? resolve(option("initial-model")) : null;
    assert.ok(Number.isInteger(workers) && workers >= 1 && workers <= 16);
    assert.ok(Number.isSafeInteger(seed) && seed >= 0);
    assert.ok(["additive-relu", "bilinear-tanh"].includes(policyHead));
    assert.ok(["prefix-v1", "root-deterministic-endpoint-v1"].includes(candidatePolicy));
    assert.ok(["flat-v1", "root-mean-exp-v1"].includes(probabilityPolicy));
    assert.ok(["all", "latest"].includes(reportMode));
    assert.ok(Number.isFinite(scoreScale) && scoreScale > 0 && Number.isFinite(learningRate) && learningRate > 0);
    atomic(configPath, { schemaVersion: 1, name: "完整行动策略训练", opponentPolicy: "selfplay-only", batchGames: 10,
      selfplayWorkers: workers, trainFirstSeed: seed, trainingActionBudgetMs: 2000, temperature: 1,
      policyHead, scoreScale, candidatePolicy, probabilityPolicy, reportMode,
      ...(initialModel && { initialModel: { path: initialModel, sha256: sha(readFileSync(initialModel)) } }),
      // An actor update uses the entire fresh batch. Held-out battle seeds may
      // be reserved separately; no outcome-prediction model is selected here.
      dataSplit: { validationSeeds: [] }, python: option("python") ?? "python3", simd: true,
      training: { learningRate, entropyCoefficient: .01, reward: "tanh-margin", rewardScale: 20, epochs: 1, gradientClip: 1,
        ...(calibrate && { candidateStepMultipliers: [1, 3, 10, 30, 100], targetUpdateKL: .001, maxUpdateKL: .003 }) },
      sourceSha256: sha(readFileSync(resolve(repository, "native/white_castle.cpp"))),
      runtime: policyRuntimeManifest(repository), createdAt: new Date().toISOString() });
  }
  const config = read(configPath);
  if (config.runtime) verifyPolicyRuntime(repository, root, config.runtime);
  else {
    const old = read(resolve(root, "status.json"));
    assert.ok(old.completedBatches >= batches, "This development archive predates runtime freezing; start a new run directory for further training");
  }
  assert.equal(config.opponentPolicy, "selfplay-only");
  assert.equal(config.batchGames, 10);
  assert.equal(config.trainingActionBudgetMs, 2000);
  for (const [name, field] of [["seed", "trainFirstSeed"], ["workers", "selfplayWorkers"], ["python", "python"]])
    if (option(name)) assert.equal(String(config[field]), option(name), `Resume configuration changed: ${name}`);
  if (option("head")) assert.equal(config.policyHead, option("head"));
  if (option("candidate-policy")) assert.equal(config.candidatePolicy ?? "prefix-v1", option("candidate-policy"));
  if (option("probability-policy")) assert.equal(config.probabilityPolicy ?? "flat-v1", option("probability-policy"));
  if (option("report-mode")) assert.equal(config.reportMode ?? "all", option("report-mode"));
  if (option("score-scale")) assert.equal(config.scoreScale, Number(option("score-scale")));
  if (option("learning-rate")) assert.equal(config.training.learningRate, Number(option("learning-rate")));
  if (option("initial-model")) assert.equal(config.initialModel?.path, resolve(option("initial-model")));
  if (args.includes("--calibrate")) assert.ok(config.training.candidateStepMultipliers, "Calibration configuration changed");
  assert.equal(config.sourceSha256, sha(readFileSync(resolve(repository, "native/white_castle.cpp"))), "C++ rules source changed during the run");
  const initial = resolve(root, "initial");
  mkdirSync(initial, { recursive: true });
  freeze(resolve(repository, "native/white_castle.cpp"), resolve(initial, "baseline-source.cpp"));
  freeze(resolve(repository, "native/wasm-build.json"), resolve(initial, "baseline-build.json"));
  if (!existsSync(resolve(initial, "policy-model.json"))) atomic(resolve(initial, "policy-model.json"), initialPolicy(config.trainFirstSeed, config));
  const candidatePolicy = config.candidatePolicy ?? "prefix-v1";
  const probabilityPolicy = config.probabilityPolicy ?? "flat-v1";
  const policyBuildOptions = [`--candidate-policy=${candidatePolicy}`, `--probability-policy=${probabilityPolicy}`, ...(config.simd ? ["--simd"] : [])];
  if (!existsSync(resolve(initial, "after.wasm"))) await run(process.execPath, [resolve(repository, "scripts/build-policy-core.mjs"), initial, ...policyBuildOptions]);
  assertBuiltCore(initial, candidatePolicy, probabilityPolicy);
  const statePath = resolve(root, "status.json");
  status = existsSync(statePath) ? read(statePath) : { completedBatches: 0, latest: initial, startedAt: new Date().toISOString() };
  const save = patch => { status = { ...status, ...patch, updatedAt: new Date().toISOString() }; atomic(statePath, status); };
  save({ status: "running", requestedBatches: batches });
  while (status.completedBatches < batches && !stopping && !existsSync(resolve(root, "STOP"))) {
    verifyPolicyRuntime(repository, root, config.runtime);
    const generation = status.completedBatches + 1, tag = `generation-${String(generation).padStart(4, "0")}`;
    assertBuiltCore(status.latest, candidatePolicy, probabilityPolicy);
    const batch = resolve(root, "selfplay", tag), checkpoint = resolve(root, "checkpoints", tag);
    mkdirSync(batch, { recursive: true }); mkdirSync(checkpoint, { recursive: true });
    freeze(resolve(status.latest, "after.wasm"), resolve(batch, "input-policy.wasm"));
    freeze(resolve(status.latest, "policy-model.json"), resolve(batch, "input-policy-model.json"));
    const firstSeed = config.trainFirstSeed + (generation - 1) * 10;
    const plan = ensureBatchPlan({ folder: batch, modelPath: resolve(batch, "input-policy.wasm"), firstSeed,
      count: 10, runConfig: config, globalStart: (generation - 1) * 10 });
    save({ phase: "selfplay", activeGeneration: generation });
    const workers = Math.min(config.selfplayWorkers, 10);
    await Promise.all(Array.from({ length: workers }, (_, worker) => run(process.execPath, [
      "--experimental-strip-types", resolve(repository, "scripts/policy-selfplay.ts"), batch,
      resolve(batch, "input-policy.wasm"), String(firstSeed), "10", "Infinity",
      `--policy-model=${resolve(batch, "input-policy-model.json")}`, `--worker=${worker}`, `--workers=${workers}`,
    ])));
    const summary = batchSummary(batch, plan, { workers, policyModelSha256: sha(readFileSync(resolve(batch, "input-policy-model.json"))) });
    atomic(resolve(batch, "summary.json"), summary);
    assertCompleteBatch(batch, plan, summary);
    for (const file of ["baseline-source.cpp", "baseline-build.json"]) freeze(resolve(initial, file), resolve(checkpoint, file));
    const manifest = { model: resolve(batch, "input-policy-model.json"), expectedModelSha256: summary.policyModelSha256,
      expectedCoreSha256: sha(readFileSync(resolve(batch, "input-policy.wasm"))), probabilityPolicy,
      games: plan.slots.map(slot => { const path = resolve(batch, `data/game-${slot.seed}.json.gz`); return { path, sha256: sha(readFileSync(path)) }; }),
      training: config.training, dataSplit: config.dataSplit,
      ...(config.confirmationSeeds && { confirmationSeeds: config.confirmationSeeds }) };
    atomic(resolve(checkpoint, "policy-training-manifest.json"), manifest);
    const optimizer = resolve(status.latest, "policy-optimizer.npz");
    if (existsSync(optimizer)) freeze(optimizer, resolve(batch, "policy-optimizer.npz"));
    save({ phase: "train" });
    await run(config.python, [resolve(repository, "scripts/train-policy.py"), checkpoint]);
    save({ phase: "build" });
    verifyPolicyRuntime(repository, root, config.runtime);
    await run(process.execPath, [resolve(repository, "scripts/build-policy-core.mjs"), checkpoint, ...policyBuildOptions]);
    assertBuiltCore(checkpoint, candidatePolicy, probabilityPolicy);
    save({ completedBatches: generation, latest: checkpoint, phase: "batch-complete", trainingGames: generation * 10 });
    report(config, status);
  }
  save({ status: stopping || existsSync(resolve(root, "STOP")) ? "stopped" : "complete", phase: "idle" });
  report(config, status);
  console.log(JSON.stringify({ root, status: status.status, trainingGames: status.trainingGames ?? 0, report: resolve(root, "index.html") }));
} catch (error) {
  const wasStopping = stopping;
  stop();
  await drainPolicyWorkers(children);
  if (status) atomic(resolve(root, "status.json"), { ...status, status: wasStopping ? "stopped" : "failed", error: String(error.stack ?? error) });
  throw error;
} finally {
  await drainPolicyWorkers(children);
  process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop);
  if (existsSync(lock)) unlinkSync(lock);
}
