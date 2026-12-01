// Recheck saved policy training against the unchanged production C++ referee.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { core as referee, newGame } from "./native-runtime.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { assertCompleteBatch, validateBatchPlan } from "./value-batch-plan.mjs";
import { validatePolicyData } from "./policy-selfplay.ts";
import type { Save } from "../src/game/types.ts";

const root = resolve(process.argv[2]);
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const status = read(resolve(root, "status.json"));
const config = read(resolve(root, "config.json"));
assert.equal(status.status, "complete", "Finish the requested run before sealing its archive");
const labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"];
const csv = [["代", "种子", "席位", ...labels, "总分"].join(",")];
let games = 0, transitions = 0, decisions = 0, diceMacros = 0, reveals = 0;
let maximumCoreMs = 0, maximumWallMs = 0, policyUpdates = 0, optimizerStep = 0;
const scores: any[] = [], checkpoints: any[] = [];
for (let generation = 1; generation <= status.completedBatches; generation++) {
  const tag = `generation-${String(generation).padStart(4, "0")}`;
  const dir = resolve(root, "selfplay", tag), checkpoint = resolve(root, "checkpoints", tag);
  const plan = validateBatchPlan(read(resolve(dir, "batch-plan.json")));
  assert.equal(plan.opponentPolicy, "selfplay-only");
  const summary = read(resolve(dir, "summary.json"));
  assertCompleteBatch(dir, plan, summary);
  const policyHash = sha(readFileSync(resolve(dir, "input-policy-model.json")));
  const policyCore = await instantiateCore(readFileSync(resolve(dir, "input-policy.wasm")));
  const metrics = read(resolve(checkpoint, "training-metrics.json"));
  assert.equal(metrics.inputModelSha256, policyHash);
  const accepted = metrics.updateAccepted ?? true;
  if (accepted) optimizerStep++;
  assert.equal(metrics.optimizerStep, optimizerStep);
  assert.equal(metrics.optimizerRestored, generation > 1);
  assert.ok(Number.isFinite(metrics.gradientNorm) && Number.isFinite(metrics.totalParameterDeltaL2));
  if (accepted) assert.ok(metrics.totalParameterDeltaL2 > 0, "Accepted policy update did not change weights");
  else assert.equal(metrics.totalParameterDeltaL2, 0, "Rejected update changed weights");
  if (metrics.stepCalibration?.enabled && accepted)
    assert.ok(metrics.weightedKLOldToNew <= metrics.training.maxUpdateKL + 1e-12, "Calibrated update exceeded its declared KL limit");
  assert.equal(metrics.outputModelSha256, sha(readFileSync(resolve(checkpoint, "policy-model.json"))));
  const build = read(resolve(checkpoint, "wasm-build.json"));
  assert.equal(build.candidatePolicy ?? "prefix-v1", config.candidatePolicy ?? "prefix-v1");
  assert.equal(build.probabilityPolicy ?? "flat-v1", config.probabilityPolicy ?? "flat-v1");
  assert.equal(metrics.probabilityPolicy ?? "flat-v1", config.probabilityPolicy ?? "flat-v1");
  if (config.runtime) {
    assert.equal(build.policySourceSha256, config.runtime.files["scripts/policy-core.hpp"]);
    assert.equal(build.stateEncoderSha256, config.runtime.files["scripts/value-neural-encoder.hpp"]);
  }
  assert.equal(build.policyModelSha256, metrics.outputModelSha256);
  assert.equal(build.wasmSha256, sha(readFileSync(resolve(checkpoint, "after.wasm"))));
  if (generation < status.completedBatches) {
    const next = resolve(root, "selfplay", `generation-${String(generation + 1).padStart(4, "0")}`);
    assert.equal(sha(readFileSync(resolve(next, "input-policy-model.json"))), metrics.outputModelSha256);
    assert.equal(sha(readFileSync(resolve(next, "input-policy.wasm"))), build.wasmSha256);
  }
  checkpoints.push({ generation, inputModelSha256: policyHash, outputModelSha256: metrics.outputModelSha256,
    gradientNorm: metrics.gradientNorm, parameterDeltaL2: metrics.totalParameterDeltaL2,
    entropy: metrics.entropy, normalizedEntropy: metrics.normalizedEntropy,
    postNormalizedEntropy: metrics.postNormalizedEntropy, kl: metrics.weightedKLOldToNew,
    accepted, selectedStepMultiplier: metrics.stepCalibration?.selectedStepMultiplier,
    optimizerStep: metrics.optimizerStep });
  if (accepted) policyUpdates++;
  for (const slot of plan.slots) {
    const game = read(resolve(dir, `games/game-${slot.seed}.json`));
    const replayBytes = readFileSync(resolve(dir, `replays/game-${slot.seed}.json`));
    assert.equal(game.replaySha256, sha(replayBytes));
    const save: Save = JSON.parse(replayBytes.toString());
    const dataBytes = readFileSync(resolve(dir, `data/game-${slot.seed}.json.gz`));
    assert.equal(game.dataSha256, sha(dataBytes));
    const data = JSON.parse(gunzipSync(dataBytes).toString());
    validatePolicyData(data, slot, plan, policyHash, config.probabilityPolicy ?? "flat-v1");
    assert.equal(data.replaySha256, sha(replayBytes));
    assert.equal(save.rulesVersion, 2);
    assert.deepEqual(save.config, slot.config);
    assert.equal(save.actions.filter(a => a.type === "place").length, 18);
    assert.equal(data.macros.filter((m: any) => m.kind === "dice").length, 18);
    for (const record of data.records) {
      const chosen = record.candidates[record.chosenIndex];
      assert.equal(record.representedRootCount, record.legalRootCount);
      assert.ok(record.remainingAfterMs <= record.remainingBeforeMs + 1e-6);
      assert.ok(record.coreElapsedMs >= 0);
      assert.ok(record.executedActions > 0 && record.executedActions <= chosen.prefix.length);
      assert.deepEqual(save.actions.slice(record.step, record.step + record.executedActions), chosen.prefix.slice(0, record.executedActions));
      assert.equal(record.executedPrefix.length, record.executedActions);
      for (const [i, executed] of record.executedPrefix.entries()) {
        assert.equal(executed.step, record.step + i);
        assert.deepEqual(executed.action, save.actions[executed.step]);
      }
      if (record.revealed) reveals++;
      decisions++;
    }
    for (const macro of data.macros) if (macro.kind === "dice") {
      const records = data.records.filter((r: any) => r.macroId === macro.id);
      assert.ok(Math.abs(records.reduce((sum: number, r: any) => sum + r.coreElapsedMs, 0) - macro.coreMs) < 1e-5);
      assert.ok(macro.coreMs <= 2050, "Complete dice action exceeded its 2-second C++ allowance");
      maximumCoreMs = Math.max(maximumCoreMs, macro.coreMs);
      maximumWallMs = Math.max(maximumWallMs, macro.wallMs);
      diceMacros++;
    }
    let state = newGame(save.config);
    for (const action of save.actions) {
      assert.ok(referee.actions(state).some(a => JSON.stringify(a) === JSON.stringify(action)));
      const next = referee.advance(state, action);
      assert.deepEqual(policyCore.advance(state, action), next, "Policy core changed a rule transition");
      state = next;
      transitions++;
    }
    assert.equal(state.phase, "over");
    const components = referee.scores(state);
    assert.deepEqual(components, data.componentScores);
    assert.deepEqual(components, policyCore.scores(state));
    assert.deepEqual(components.map(row => row.reduce((sum, n) => sum + n, 0)), game.scores);
    for (let player = 0; player < 2; player++) {
      assert.deepEqual(Object.fromEntries(labels.map((label, i) => [label, components[player][i]])), game.breakdown[player]);
      csv.push([generation, slot.seed, player, ...components[player], game.scores[player]].join(","));
    }
    scores.push({ generation, seed: slot.seed, scores: game.scores, components,
      replay: `selfplay/${tag}/replays/game-${slot.seed}.json`, replaySha256: sha(replayBytes) });
    games++;
  }
}
assert.equal(games, status.completedBatches * 10);
assert.equal(diceMacros, games * 18);
const result = { passed: true, scope: "Pure current-policy self-play training; no playing-strength claim", games, policyUpdates,
  cppTransitions: transitions, policyDecisions: decisions, diceMacros, revealedPrefixes: reveals,
  maximumCoreMs, maximumWallMs, allLegalRootsRepresented: true, allComponentScoresChecked: true,
  adamRestoredAcrossGenerations: true, completedAt: new Date().toISOString(), checkpoints, scores };
writeFileSync(resolve(root, "archive-validation.json"), JSON.stringify(result, null, 2) + "\n");
writeFileSync(resolve(root, "all-game-scores.csv"), csv.join("\n") + "\n");
assert.ok(existsSync(resolve(root, "index.html")));
const report = resolve(root, "index.html");
const html = readFileSync(report, "utf8");
if (!html.includes('id="archive-validation"')) writeFileSync(report, html.replace("</h1>", '</h1><p id="archive-validation"><a href="archive-validation.json">全部对局 C++ 收尾核验</a> · <a href="all-game-scores.csv">所有逐局七项计分 CSV</a></p>'));
console.log(JSON.stringify({ ...result, checkpoints: undefined, scores: undefined }));
