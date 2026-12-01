// Policy-only sampling. TypeScript prepares opening data and supplies reproducible
// random units; C++ owns candidates, probabilities, legal moves, transitions and scores.
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync, gunzipSync } from "node:zlib";
import { CAP, Codec, Reader, decodeAction, instantiateCore } from "../src/game/wasm/bridge.ts";
import type { NativeCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "../src/game/engine.ts";
import type { Action, Game, Save } from "../src/game/types.ts";
import { assertSlotRecord, batchSummary, ensureBatchPlan, sha256, slotsForWorker } from "./value-batch-plan.mjs";

export type Sparse = [number, number][];
export type ProbabilityPolicy = "flat-v1" | "root-mean-exp-v1";
export type PolicyCandidate = { boundary: number; logit: number; probability: number; prefix: Action[]; actionFeatures: Sparse };
export type PolicyReply = {
  stateFeatures: Sparse; candidates: PolicyCandidate[]; chosenIndex: number;
  stateHash: number[]; nodes: number; elapsedMs: number;
  remainingBeforeMs: number; remainingAfterMs: number;
  legalRootCount: number; representedRootCount: number;
};
type ProposalOptions = { width: number; count: number; maxNodes: number; totalMacroBudgetMs: number; salt: number; temperature: number; unitRandom: number };
type PolicyKernel = Pick<NativeCore, "actions" | "advance" | "scores"> & {
  propose(state: Game, options: ProposalOptions): PolicyReply;
};

function sparse(reader: Reader, dimension: number): Sparse {
  const count = reader.n();
  assert.ok(Number.isInteger(count) && count >= 0 && count <= dimension);
  const values: Sparse = [];
  const used = new Set<number>();
  for (let i = 0; i < count; i++) {
    const index = reader.n(), value = reader.n();
    assert.ok(Number.isInteger(index) && index >= 0 && index < dimension && !used.has(index));
    assert.ok(Number.isFinite(value));
    values.push([index, value]); used.add(index);
  }
  return values;
}

export function policyCandidates(core: NativeCore, state: Game, options: ProposalOptions): PolicyReply {
  const input = new Codec(state).encode();
  input.push(options.width, options.count, options.maxNodes, options.totalMacroBudgetMs,
    options.salt, options.temperature, options.unitRandom);
  assert.ok(input.length <= CAP);
  new Float64Array(core.exports.memory.buffer, core.exports.input_ptr(), input.length).set(input);
  const length = core.exports.run(9, input.length, 1);
  assert.ok(length > 0, `C++ rejected policy operation (${length})`);
  const reader = new Reader(new Float64Array(core.exports.memory.buffer, core.exports.output_ptr(), length).slice());
  assert.equal(reader.n(), 1, "Unsupported policy ABI");
  assert.equal(reader.n(), 4096); assert.equal(reader.n(), 512); assert.equal(reader.n(), 16);
  const stateHash = [reader.n(), reader.n()], nodes = reader.n(), elapsedMs = reader.n();
  const remainingBeforeMs = reader.n(), remainingAfterMs = reader.n();
  const legalRootCount = reader.n(), representedRootCount = reader.n();
  const count = reader.n(), chosenIndex = reader.n();
  assert.ok(Number.isInteger(count) && count > 0 && count <= 4096);
  const stateFeatures = sparse(reader, 4096), candidates: PolicyCandidate[] = [];
  for (let i = 0; i < count; i++) {
    const boundary = reader.n(), logit = reader.n(), probability = reader.n(), pathLength = reader.n();
    assert.ok([0, 1, 2].includes(boundary));
    assert.ok(Number.isFinite(logit) && Number.isFinite(probability) && probability >= 0 && probability <= 1);
    assert.ok(Number.isInteger(pathLength) && pathLength >= 1 && pathLength <= 80);
    const prefix = Array.from({ length: pathLength }, () => decodeAction(reader));
    candidates.push({ boundary, logit, probability, prefix, actionFeatures: sparse(reader, 512) });
  }
  assert.equal(reader.index, reader.values.length, "Unexpected policy payload tail");
  assert.ok(Number.isInteger(chosenIndex) && chosenIndex >= 0 && chosenIndex < count);
  assert.ok(Math.abs(candidates.reduce((sum, candidate) => sum + candidate.probability, 0) - 1) < 1e-5);
  assert.ok(candidates[chosenIndex].probability > 0);
  return { stateFeatures, candidates, chosenIndex, stateHash, nodes, elapsedMs,
    remainingBeforeMs, remainingAfterMs, legalRootCount, representedRootCount };
}

export function nextPolicyRandom(state: number) {
  assert.ok(Number.isInteger(state) && state > 0 && state <= 0xffffffff);
  let next = state >>> 0;
  next ^= next << 13; next ^= next >>> 17; next ^= next << 5; next >>>= 0;
  return { state: next, unit: next / 0x100000000 };
}
export function initialPolicyRandom(seed: number, modelHash: string) {
  return Number.parseInt(sha256(`white-castle-policy-rng-v1:${seed}:${modelHash}`).slice(0, 8), 16) || 1;
}

type Macro = { id: string; kind: "setup" | "dice" | "round-end"; round: number; turn: number; actor: number;
  coreMs: number; calls: number; nodes: number; wallMs: number; budgetMs: number; revealedPrefixes: number };
export type PolicyCheckpoint = {
  actions: Action[]; records: any[]; macros: Macro[]; policyRng: number;
  nextMacroId: number; diceStarted: boolean;
};
type PlayOptions = {
  initialState: Game; kernel: PolicyKernel; policyModelSha256: string; coreSha256: string;
  batchPlanSha256: string; actionBudgetMs?: number; temperature?: number;
  probabilityPolicy?: ProbabilityPolicy;
  width?: number; count?: number; maxNodes?: number; checkpoint?: PolicyCheckpoint;
  now?: () => number; stopRequested?: () => boolean;
  onBoundary?: (checkpoint: PolicyCheckpoint, state: Game) => void | Promise<void>;
};
const actionKey = (action: Action) => JSON.stringify(action);
const counter = (state: Game) => (state.round - 1) * 6 + state.turn;
const revealed = (before: Game, after: Game) => before.rng !== after.rng || before.decks.some((deck, i) => deck.length !== after.decks[i].length);

export async function playPolicyGame(options: PlayOptions) {
  const { kernel } = options, now = options.now ?? (() => performance.now());
  const actionBudgetMs = options.actionBudgetMs ?? 2000, temperature = options.temperature ?? 1;
  const probabilityPolicy = options.probabilityPolicy ?? "flat-v1";
  assert.ok(["flat-v1", "root-mean-exp-v1"].includes(probabilityPolicy));
  assert.ok(Number.isInteger(actionBudgetMs) && actionBudgetMs >= 1 && actionBudgetMs <= 10000);
  assert.ok(Number.isFinite(temperature) && temperature >= 0);
  const checkpoint: PolicyCheckpoint = options.checkpoint ? structuredClone(options.checkpoint) : {
    actions: [], records: [], macros: [], policyRng: initialPolicyRandom(options.initialState.config.seed, options.policyModelSha256),
    nextMacroId: 0, diceStarted: false,
  };
  let state = options.initialState;
  for (const action of checkpoint.actions) {
    assert.ok(kernel.actions(state).some((legal) => actionKey(legal) === actionKey(action)), "Checkpoint contains an illegal C++ move");
    state = kernel.advance(state, action);
  }
  let macro: Macro | undefined, macroStarted = 0;
  while (state.phase !== "over") {
    assert.ok(checkpoint.actions.length < 1500, "Policy game failed to finish");
    if (!macro) {
      if (options.stopRequested?.()) return { complete: false, state, checkpoint };
      if (state.phase === "turn") checkpoint.diceStarted = true;
      const kind = state.phase === "round" || state.turn === 6 ? "round-end" : checkpoint.diceStarted ? "dice" : "setup";
      macro = { id: `${kind}:${checkpoint.nextMacroId++}`, kind, round: state.round, turn: state.turn, actor: state.actor,
        coreMs: 0, calls: 0, nodes: 0, wallMs: 0, budgetMs: actionBudgetMs, revealedPrefixes: 0 };
      macroStarted = now();
    }
    const before = state;
    let prefix: Action[], selected: PolicyCandidate | undefined, record: any;
    if (state.phase === "round") prefix = [{ type: "next" }];
    else {
      const wallBefore = now() - macroStarted;
      // C++ deducts its own accumulated work. Lower the total allowance by the
      // bridge/logging overhead so a continuation never receives a fresh budget.
      const totalMacroBudgetMs = Math.max(0, Math.floor(actionBudgetMs - Math.max(0, wallBefore - macro.coreMs)));
      const policyRngBefore = checkpoint.policyRng, random = nextPolicyRandom(policyRngBefore);
      checkpoint.policyRng = random.state;
      const reply = kernel.propose(state, { width: options.width ?? 64, count: options.count ?? 128,
        maxNodes: options.maxNodes ?? 1000000000, totalMacroBudgetMs,
        salt: Number.parseInt(sha256(`policy-public-candidates-v1:${state.config.seed}:${macro.id}:${macro.calls}`).slice(0, 8), 16),
        temperature, unitRandom: random.unit });
      assert.ok(reply.candidates.length && reply.chosenIndex >= 0 && reply.chosenIndex < reply.candidates.length);
      selected = reply.candidates[reply.chosenIndex]; prefix = selected.prefix;
      assert.ok(prefix.length > 0 && selected.probability > 0);
      assert.ok(reply.elapsedMs >= 0 && Number.isFinite(reply.elapsedMs));
      macro.coreMs += reply.elapsedMs; macro.calls++; macro.nodes += reply.nodes;
      record = {
        seed: state.config.seed, actor: state.actor, macroId: macro.id, macroKind: macro.kind,
        round: state.round, turn: state.turn, phase: state.phase, step: checkpoint.actions.length,
        inputModelSha256: options.policyModelSha256, coreSha256: options.coreSha256,
        batchPlanSha256: options.batchPlanSha256, stateFeatures: reply.stateFeatures, stateHash: reply.stateHash,
        candidates: reply.candidates, chosenIndex: reply.chosenIndex, behaviorProbability: selected.probability,
        probabilities: reply.candidates.map((candidate) => candidate.probability), softmaxTemperature: temperature,
        probabilityPolicy,
        policyRngBefore, policyRngAfter: checkpoint.policyRng, unitRandom: random.unit,
        macroBudgetMs: actionBudgetMs, totalMacroBudgetMs,
        remainingBudgetMs: Math.max(0, actionBudgetMs - wallBefore),
        remainingBeforeMs: reply.remainingBeforeMs, remainingAfterMs: reply.remainingAfterMs,
        coreElapsedMs: reply.elapsedMs, macroCoreElapsedMs: macro.coreMs,
        wallElapsedMs: now() - macroStarted - wallBefore,
        nodes: reply.nodes, legalRootCount: reply.legalRootCount, representedRootCount: reply.representedRootCount,
        executedActions: 0, executedPrefix: [], revealed: false,
      };
      checkpoint.records.push(record);
    }
    for (const action of prefix) {
      const actionStarted = now();
      const legal = kernel.actions(state);
      assert.ok(legal.some((candidate) => actionKey(candidate) === actionKey(action)), "C++ policy prefix contains an illegal action");
      const old = state;
      state = kernel.advance(state, action); checkpoint.actions.push(action);
      if (record) {
        record.executedActions++;
        record.executedPrefix.push({ step: checkpoint.actions.length - 1, actor: old.actor, phase: old.phase, action,
          remainingBeforeMs: Math.max(0, actionBudgetMs - (actionStarted - macroStarted)),
          remainingAfterMs: Math.max(0, actionBudgetMs - (now() - macroStarted)),
          legalAndAdvanceWallMs: now() - actionStarted });
      }
      const newInformation = revealed(old, state);
      const done = macro.kind === "dice" ? counter(state) !== counter(before) || state.phase === "over" || state.phase === "round"
        : macro.kind === "round-end" ? state.round !== macro.round || state.phase === "over"
        : state.phase === "turn" || state.actor !== macro.actor;
      if (newInformation) {
        macro.revealedPrefixes++;
        if (record) record.revealed = true;
      }
      // Even if an experimental core ever returns too long a prefix, never run
      // a hypothetical post-reveal move against the actual newly public state.
      if (newInformation || done) break;
    }
    if (record) record.wallRemainingAfterMs = Math.max(0, actionBudgetMs - (now() - macroStarted));
    const boundary = macro.kind === "dice" ? counter(state) !== counter(before) || state.phase === "over" || state.phase === "round"
      : macro.kind === "round-end" ? state.round !== macro.round || state.phase === "over"
      : state.phase === "turn" || state.actor !== macro.actor;
    if (boundary) {
      macro.wallMs = now() - macroStarted; checkpoint.macros.push(macro); macro = undefined;
      await options.onBoundary?.(checkpoint, state);
    }
    await new Promise<void>((done) => setImmediate(done));
  }
  assert.equal(checkpoint.actions.filter((action) => action.type === "place").length, 18);
  assert.equal(checkpoint.macros.filter((entry) => entry.kind === "dice").length, 18);
  return { complete: true, state, checkpoint };
}

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const readGzip = (path: string) => JSON.parse(gunzipSync(readFileSync(path)).toString());
const atomic = (path: string, value: unknown) => {
  writeFileSync(path + ".tmp", JSON.stringify(value)); renameSync(path + ".tmp", path);
};
const atomicGzip = (path: string, value: unknown) => {
  writeFileSync(path + ".tmp", gzipSync(JSON.stringify(value), { level: 1 })); renameSync(path + ".tmp", path);
};
export function validatePolicyData(data: any, slot: any, plan: any, policyModelSha256: string,
  probabilityPolicy: ProbabilityPolicy = "flat-v1") {
  assert.equal(data.seed, slot.seed); assert.equal(data.batchPlanSha256, plan.sha256);
  assert.equal(data.modelSha256, slot.modelSha256); assert.equal(data.coreSha256, slot.modelSha256);
  assert.equal(data.policyModelSha256, policyModelSha256); assert.equal(data.inputModelSha256, policyModelSha256);
  assert.equal(data.dataSplit, slot.dataSplit); assert.equal(data.purpose, "training");
  assert.ok(["flat-v1", "root-mean-exp-v1"].includes(probabilityPolicy));
  assert.equal(data.probabilityPolicy ?? "flat-v1", probabilityPolicy, "Game probability policy changed");
  assert.equal(data.sampling?.probabilityPolicy ?? "flat-v1", probabilityPolicy, "Sampling probability policy changed");
  for (const record of data.records) {
    assert.equal(record.inputModelSha256, policyModelSha256); assert.equal(record.coreSha256, slot.modelSha256);
    assert.equal(record.batchPlanSha256, plan.sha256); assert.equal(record.seed, slot.seed);
    assert.equal(record.probabilityPolicy ?? "flat-v1", probabilityPolicy, "Decision probability policy changed");
    if (probabilityPolicy === "root-mean-exp-v1")
      assert.ok(record.candidates.every((candidate: PolicyCandidate) => candidate.prefix?.length > 0), "Root policy needs C++ action prefixes");
    assert.ok(record.actor === 0 || record.actor === 1);
    assert.ok(record.candidates[record.chosenIndex]?.probability > 0);
    assert.equal(record.behaviorProbability, record.candidates[record.chosenIndex].probability);
  }
}

export async function runPolicySelfplay(args = process.argv.slice(2)) {
  const [folder, modelPath, seedText, countText, deadlineText] = args;
  assert.ok(folder && modelPath, "Expected batch directory and frozen policy Wasm");
  const dir = resolve(folder), root = resolve(dir, "../..");
  const config = readJson(resolve(root, "config.json"));
  assert.equal(config.opponentPolicy, "selfplay-only");
  assert.equal(config.trainingActionBudgetMs, 2000);
  const firstSeed = Number(seedText), count = Number(countText), deadline = Number(deadlineText ?? Infinity);
  assert.equal(count, 10);
  const workerText = args.find((arg) => arg.startsWith("--worker="));
  const worker = Number(workerText?.slice(9) ?? 0), workers = Number(args.find((arg) => arg.startsWith("--workers="))?.slice(10) ?? 1);
  const policyPath = resolve(args.find((arg) => arg.startsWith("--policy-model="))?.slice(15) ?? resolve(modelPath, "../policy-model.json"));
  const modelBytes = readFileSync(modelPath), coreSha256 = sha256(modelBytes), policyModelSha256 = sha256(readFileSync(policyPath));
  const sampling = { temperature: config.temperature ?? 1, width: config.policyCandidateWidth ?? 64,
    count: config.policyCandidateCount ?? 128, maxNodes: config.policyMaxNodes ?? 1000000000,
    probabilityPolicy: (config.probabilityPolicy ?? "flat-v1") as ProbabilityPolicy };
  assert.ok(["flat-v1", "root-mean-exp-v1"].includes(sampling.probabilityPolicy));
  const plan = ensureBatchPlan({ folder: dir, modelPath, firstSeed, count, runConfig: config });
  const policyIdentity = resolve(dir, "policy-input.json");
  const identity = { batchPlanSha256: plan.sha256, coreSha256, policyModelSha256, sampling };
  if (existsSync(policyIdentity)) assert.deepEqual(readJson(policyIdentity), identity, "Frozen policy model changed");
  else {
    // Publish a complete immutable identity atomically. A losing worker must not
    // observe the winning worker's file between exclusive create and write.
    const temporary = `${policyIdentity}.tmp-${process.pid}`;
    writeFileSync(temporary, JSON.stringify(identity));
    try { linkSync(temporary, policyIdentity); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      assert.deepEqual(readJson(policyIdentity), identity, "Concurrent workers chose different policy models");
    } finally { unlinkSync(temporary); }
  }
  for (const name of ["games", "replays", "data"]) mkdirSync(resolve(dir, name), { recursive: true });
  for (const slot of plan.slots) {
    const existing = resolve(dir, `data/game-${slot.seed}.json.gz`);
    if (existsSync(existing)) validatePolicyData(readGzip(existing), slot, plan, policyModelSha256, sampling.probabilityPolicy);
  }
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  const stopRequested = () => stopping || Date.now() >= deadline || existsSync(resolve(root, "STOP"));
  const summaryPath = resolve(dir, workerText ? `summary-worker-${worker}.json` : "summary.json");
  try {
    for (const slot of slotsForWorker(plan, worker, workers)) {
      const gameFile = resolve(dir, `games/game-${slot.seed}.json`), dataFile = resolve(dir, `data/game-${slot.seed}.json.gz`);
      const replayFile = resolve(dir, `replays/game-${slot.seed}.json`), partialFile = resolve(dir, `partial-${slot.seed}.json`);
      if (existsSync(gameFile)) {
        const game = readJson(gameFile); assertSlotRecord(game, slot, plan);
        assert.equal(game.policyModelSha256, policyModelSha256);
        assert.equal(game.dataSha256, sha256(readFileSync(dataFile)));
        const data = readGzip(dataFile); validatePolicyData(data, slot, plan, policyModelSha256, sampling.probabilityPolicy);
        assert.equal(data.replaySha256, sha256(readFileSync(replayFile)));
        continue;
      }
      if (stopRequested()) break;
      const partial = existsSync(partialFile) ? readJson(partialFile) : undefined;
      if (partial) {
        assertSlotRecord(partial, slot, plan, { partial: true });
        assert.equal(partial.policyModelSha256, policyModelSha256);
        assert.equal(partial.sampling?.probabilityPolicy ?? "flat-v1", sampling.probabilityPolicy);
        for (const record of partial.checkpoint.records) {
          assert.equal(record.inputModelSha256, policyModelSha256);
          assert.equal(record.coreSha256, coreSha256);
          assert.equal(record.batchPlanSha256, plan.sha256);
          assert.equal(record.probabilityPolicy ?? "flat-v1", sampling.probabilityPolicy);
        }
        const last = partial.checkpoint.records.at(-1);
        if (last) assert.equal(partial.checkpoint.policyRng, last.policyRngAfter);
      }
      const core = await instantiateCore(modelBytes);
      const kernel: PolicyKernel = { actions: (state) => core.actions(state), advance: (state, action) => core.advance(state, action),
        scores: (state) => core.scores(state), propose: (state, options) => policyCandidates(core, state, options) };
      const frozen = { ...identity, ...slot, batchPlanSha256: plan.sha256, policyModelSha256 };
      const result = await playPolicyGame({ initialState: newGame(slot.config), kernel, coreSha256, policyModelSha256,
        batchPlanSha256: plan.sha256, actionBudgetMs: slot.actionBudgetMs,
        temperature: sampling.temperature, width: sampling.width, count: sampling.count, maxNodes: sampling.maxNodes,
        probabilityPolicy: sampling.probabilityPolicy,
        checkpoint: partial?.checkpoint, stopRequested,
        onBoundary(checkpoint, state) {
          atomic(partialFile, { ...frozen, checkpoint });
          atomic(resolve(dir, workerText ? `progress-worker-${worker}.json` : "progress.json"), {
            seed: slot.seed, globalId: slot.globalId, worker, round: state.round, turn: state.turn,
            batchPlanSha256: plan.sha256, policyModelSha256, updatedAt: new Date().toISOString(),
          });
        },
      });
      if (!result.complete) break;
      const save: Save = { version: 1, rulesVersion: 2, config: slot.config, actions: result.checkpoint.actions };
      atomic(replayFile, save);
      const componentScores = kernel.scores(result.state), labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"];
      const scores = componentScores.map((values) => values.reduce((sum, value) => sum + value, 0));
      const breakdown = componentScores.map((values) => Object.fromEntries(labels.map((label, i) => [label, values[i]])));
      const data = { ...frozen, purpose: "training", inputModelSha256: policyModelSha256, probabilityPolicy: sampling.probabilityPolicy,
        records: result.checkpoint.records, macros: result.checkpoint.macros,
        scores, scoreTotals: scores, componentScores, breakdown, replay: replayFile,
        replaySha256: sha256(readFileSync(replayFile)), actions: save.actions.length,
        diceActions: 18, policyRng: result.checkpoint.policyRng };
      validatePolicyData(data, slot, plan, policyModelSha256, sampling.probabilityPolicy);
      atomicGzip(dataFile, data);
      // Replaying the persisted moves through C++ verifies the archive, rather
      // than comparing two copies of an in-memory game object.
      let replayed = newGame(slot.config);
      for (const action of readJson(replayFile).actions) {
        assert.ok(kernel.actions(replayed).some((legal) => actionKey(legal) === actionKey(action)));
        replayed = kernel.advance(replayed, action);
      }
      assert.equal(replayed.phase, "over"); assert.deepEqual(kernel.scores(replayed), componentScores);
      atomic(gameFile, { ...frozen, scores, breakdown, componentScores, actions: save.actions.length,
        diceActions: 18, records: data.records.length, replay: replayFile, replaySha256: data.replaySha256,
        data: dataFile, dataSha256: sha256(readFileSync(dataFile)), macros: data.macros,
        coreElapsedMs: data.macros.reduce((sum, macro) => sum + macro.coreMs, 0) });
      if (existsSync(partialFile)) unlinkSync(partialFile);
      atomic(summaryPath, batchSummary(dir, plan, { workers, policyModelSha256, coreSha256 }));
      console.log(JSON.stringify({ seed: slot.seed, scores, worker, policyModelSha256, completed: batchSummary(dir, plan).completed }));
    }
    atomic(summaryPath, batchSummary(dir, plan, { workers, policyModelSha256, coreSha256 }));
  } finally { process.off("SIGINT", stop); process.off("SIGTERM", stop); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await runPolicySelfplay();
