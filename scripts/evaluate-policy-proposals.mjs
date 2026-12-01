// Proposal-quality ablation: only the per-root selected public prefix differs.
// Both arms use the same frozen op11 core, same union-pool NN inference,
// complete common-world terminal comparisons, and complete-action deadline.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {gzipSync, gunzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {playPolicyGame} from './policy-selfplay.ts';
import {proposalDecision} from './policy-search-proposals.ts';

const root = resolve(process.argv[2] ?? 'outputs/policy-proposals-20261107');
const armIndex = Number(process.argv[3]), worker = Number(process.argv[4] ?? 0), workers = Number(process.argv[5] ?? 1);
assert.ok(armIndex === 0 || armIndex === 1, 'ARM must be 0 (one-chain) or 1 (two-chain)');
assert.ok(Number.isInteger(worker) && Number.isInteger(workers) && workers > 0 && worker >= 0 && worker < workers);
const arm = armIndex ? 'proposal-safety' : 'original-safety', mode = armIndex, extrasPerRoot = 0;
const out = resolve(root, arm); mkdirSync(out, {recursive: true});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const atomic = (path, bytes) => {writeFileSync(path + `.tmp-${worker}`, bytes); renameSync(path + `.tmp-${worker}`, path);};
const atomicJson = (path, value) => atomic(path, JSON.stringify(value, null, 2) + '\n');
const expectedCandidateHash = '2556259f1a8c3d802db6cf227d90a4786c7a7a822978f9daea3251fbab0ba9a3';
const expectedBaselineHash = '1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6';
const expectedModelHash = '6f427cb02e4a1ad53549fe322f2d6b4aeabc6002a59e32fd4074b21e6888cb30';
const candidatePath = resolve(root, 'core/after.wasm'), baselinePath = resolve(root, 'frozen/strongest-legacy.wasm');
const candidateBytes = readFileSync(candidatePath), baselineBytes = readFileSync(baselinePath);
const candidateHash = sha(candidateBytes), baselineHash = sha(baselineBytes), build = read(resolve(root, 'core/manifest.json'));
const modelHash = build.policyModelSha256 ?? build.modelSha256;
assert.equal(candidateHash, expectedCandidateHash); assert.equal(candidateHash, build.wasmSha256);
assert.equal(baselineHash, expectedBaselineHash); assert.equal(modelHash, expectedModelHash);
const identity = {experiment: 'policy-proposals-20261107-v1', arm, armIndex, mode, extrasPerRoot,
  candidateHash, baselineHash, modelSha256: modelHash, seedStart: 6700000,
  seeds: [6700000, 6700001, 6700002, 6700003, 6700004], uniqueOpenings: 5, games: 10,
  swappedSeats: true, completeDiceActionBudgetMs: 5000, candidateWidth: 128, poolCount: 256};
const evaluationIdentitySha256 = sha(JSON.stringify(identity));
const protocolPath = resolve(out, `protocol-worker-${worker}.json`);
let protocol = {...identity, evaluationIdentitySha256, candidatePath, baselinePath, worker, workers,
  selection: 'Both arms generate the same union pool and retain one chain per legal first action. Mode0 uses original public safety; mode1 uses the first original-order legacy full-plan public proposal for that root, falling back to original safety where absent.',
  comparison: 'Same complete common-hidden-world terminal-margin batches, paired elimination, and final active-candidate objective; no fixed world or terminal-comparison node cap.',
  inference: 'Same frozen model and full generated-pool forward pass in both arms; no model training or policy-ranked extra selection.',
  budget: 'Both controllers receive one 5000 ms budget per complete dice action; linked resource, payment, reward and post-reveal choices share the remaining allowance. Op11 reserves linked-replanning time.',
  fallback: 'Same generic network-independent heuristic fallback in both arms.',
  hypothesis: 'Legacy complete-action proposals may improve candidate quality at identical root coverage and chain count. This is an experiment, not an established improvement.',
  startedAt: new Date().toISOString()};
if (existsSync(protocolPath)) {
  const saved = read(protocolPath);
  for (const [key, value] of Object.entries(identity)) assert.deepEqual(saved[key], value, `Existing worker protocol changed: ${key}`);
  assert.equal(saved.evaluationIdentitySha256, evaluationIdentitySha256);
  assert.equal(saved.worker, worker); assert.equal(saved.workers, workers);
  protocol = saved;
} else atomicJson(protocolPath, protocol);

const results = [], labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const sum = values => values.reduce((total, value) => total + value, 0);
const mean = values => values.length ? sum(values) / values.length : 0;
const actionKey = action => JSON.stringify(action);
for (let pair = 0; pair < 5; pair++) for (const candidateSeat of [0, 1]) {
  if ((pair * 2 + candidateSeat) % workers !== worker) continue;
  const seed = 6700000 + pair, tag = `game-${seed}-candidate-seat-${candidateSeat}`;
  const resultPath = resolve(out, tag + '.json');
  if (existsSync(resultPath)) {
    const saved = read(resultPath);
    for (const key of ['arm', 'armIndex', 'mode', 'extrasPerRoot', 'candidateHash', 'baselineHash', 'modelSha256']) {
      assert.deepEqual(saved[key], identity[key], `Resume identity mismatch: ${key}`);
    }
    assert.equal(saved.evaluationIdentitySha256, evaluationIdentitySha256);
    assert.equal(saved.seed, seed); assert.equal(saved.candidateSeat, candidateSeat);
    assert.equal(saved.replay, tag + '.replay.json'); assert.equal(saved.data, tag + '.data.json.gz');
    const replayBytes = readFileSync(resolve(out, saved.replay)), dataBytes = readFileSync(resolve(out, saved.data));
    assert.equal(sha(replayBytes), saved.replaySha256, 'Resume replay checksum mismatch');
    assert.equal(sha(dataBytes), saved.dataSha256, 'Resume data checksum mismatch');
    const replay = JSON.parse(replayBytes), data = JSON.parse(gunzipSync(dataBytes));
    assert.equal(replay.config.seed, seed); assert.equal(data.config.seed, seed); assert.equal(data.candidateSeat, candidateSeat);
    assert.equal(data.protocol.evaluationIdentitySha256, evaluationIdentitySha256);
    for (const [key, value] of Object.entries(identity)) assert.deepEqual(data.protocol[key], value, `Resume archive protocol mismatch: ${key}`);
    assert.equal(data.macros.filter(macro => macro.kind === 'dice').length, 18);
    assert.equal(replay.actions.length, saved.cppReplayTransitions);
    const referee = await instantiateCore(baselineBytes); let state = newGame(replay.config);
    for (const action of replay.actions) {
      assert.ok(referee.actions(state).some(legal => actionKey(legal) === actionKey(action)));
      state = referee.advance(state, action);
    }
    assert.equal(state.phase, 'over');
    const components = referee.scores(state);
    assert.deepEqual(components.map(sum), saved.scores);
    assert.deepEqual(components, saved.breakdown.map(row => labels.map(label => row[label])));
    results.push(saved); console.log(JSON.stringify({resumed: true, arm, worker, seed, candidateSeat})); continue;
  }
  const [candidate, baseline, referee] = await Promise.all([
    instantiateCore(candidateBytes), instantiateCore(baselineBytes), instantiateCore(baselineBytes)]);
  const decisions = [];
  const kernel = {actions: state => referee.actions(state), scores: state => referee.scores(state),
    advance: (state, action) => {
      const next = referee.advance(state, action);
      assert.deepEqual(candidate.advance(state, action), next, 'Independent C++ transition mismatch');
      return next;
    }, propose: (state, options) => {
      const own = state.actor === candidateSeat, started = performance.now();
      const decision = own ? proposalDecision(candidate, state, {total: options.totalMacroBudgetMs,
        mode, width: identity.candidateWidth, count: identity.poolCount, extrasPerRoot}) : baseline.choose(state);
      const wallMs = performance.now() - started;
      if (own) {
        assert.equal(decision.inferenceCalls, decision.poolCount, 'Both density arms must infer the full generated pool');
        for (const entry of decision.roots) assert.ok(entry.extraPoolIds.length <= extrasPerRoot);
        if (decision.completeWorlds > 0) {
          assert.equal(decision.comparedRoots, decision.legalRoots);
          assert.ok(decision.pool[decision.chosenPoolId]?.active);
          assert.ok(decision.pool.filter(entry => entry.active).every(entry => entry.visits === decision.completeWorlds));
        }
      }
      decisions.push({step: state.steps, actor: state.actor, phase: state.phase, round: state.round,
        turn: state.turn, controller: own ? arm : 'legacy-1041', wallMs, ...decision});
      console.log(JSON.stringify({arm, extrasPerRoot, worker, seed, candidateSeat, actor: state.actor,
        phase: state.phase, round: state.round, turn: state.turn, elapsedMs: decision.elapsedMs,
        completeWorlds: decision.completeWorlds, rollouts: decision.rollouts, allowanceMs: decision.allowanceMs,
        reservedMs: decision.reservedMs, fallback: decision.fallback, cacheHit: decision.cacheHit}));
      return {stateFeatures: [], candidates: [{boundary: 0, logit: 0, probability: 1,
        prefix: [decision.action], actionFeatures: []}], chosenIndex: 0, stateHash: [], nodes: decision.nodes,
        elapsedMs: decision.elapsedMs, remainingBeforeMs: decision.remainingBeforeMs ?? decision.diagnostics?.remainingMs ?? 5000,
        remainingAfterMs: decision.remainingAfterMs ?? 0, legalRootCount: 0, representedRootCount: 0};
    }};
  const config = {seed, difficulty: 'normal', humanFirst: true, yardSetup: 'random'}, started = performance.now();
  const played = await playPolicyGame({initialState: newGame(config), kernel,
    policyModelSha256: 'candidate-proposal-fresh-evaluation-v1', coreSha256: candidateHash,
    batchPlanSha256: evaluationIdentitySha256, actionBudgetMs: 5000, temperature: 1, probabilityPolicy: 'flat-v1'});
  assert.ok(played.complete);
  const components = referee.scores(played.state), totals = components.map(sum);
  assert.deepEqual(candidate.scores(played.state), components, 'C++ terminal scoring mismatch');
  let state = newGame(config), steps = 0;
  for (const action of played.checkpoint.actions) {
    assert.ok(referee.actions(state).some(legal => actionKey(legal) === actionKey(action)), 'Final C++ replay has an illegal action');
    state = referee.advance(state, action); steps++;
  }
  assert.equal(state.phase, 'over'); assert.deepEqual(referee.scores(state), components);
  const macros = played.checkpoint.macros.filter(macro => macro.kind === 'dice'); assert.equal(macros.length, 18);
  const own = macros.filter(macro => macro.actor === candidateSeat), other = macros.filter(macro => macro.actor !== candidateSeat);
  assert.equal(own.length, 9); assert.equal(other.length, 9);
  const calls = decisions.filter(decision => decision.controller === arm);
  const replayBytes = Buffer.from(JSON.stringify({rulesVersion: 2, config, actions: played.checkpoint.actions}));
  atomic(resolve(out, tag + '.replay.json'), replayBytes);
  const execution = played.checkpoint.records.map(record => ({actor: record.actor, macroId: record.macroId,
    step: record.step, executedPrefix: record.executedPrefix, coreElapsedMs: record.coreElapsedMs, revealed: record.revealed}));
  assert.equal(decisions.length, execution.length);
  const dataBytes = gzipSync(JSON.stringify({purpose: 'evaluation-only', protocol, config, candidateSeat,
    decisions, execution, macros: played.checkpoint.macros}), {level: 6});
  atomic(resolve(out, tag + '.data.json.gz'), dataBytes);
  const result = {arm, armIndex, mode, extrasPerRoot, seed, candidateSeat, candidateHash, baselineHash,
    modelSha256: modelHash, evaluationIdentitySha256, scores: totals, candidateScore: totals[candidateSeat],
    baselineScore: totals[1 - candidateSeat], margin: totals[candidateSeat] - totals[1 - candidateSeat],
    breakdown: components.map(row => Object.fromEntries(labels.map((label, index) => [label, row[index]]))),
    replay: tag + '.replay.json', replaySha256: sha(replayBytes), data: tag + '.data.json.gz', dataSha256: sha(dataBytes),
    durationMs: performance.now() - started, cppReplayTransitions: steps,
    candidateDiceCoreMeanMs: mean(own.map(macro => macro.coreMs)), baselineDiceCoreMeanMs: mean(other.map(macro => macro.coreMs)),
    maximumDiceCoreMs: Math.max(...macros.map(macro => macro.coreMs)), maximumDiceWallMs: Math.max(...macros.map(macro => macro.wallMs)),
    budgetViolations: macros.filter(macro => macro.coreMs > 5050 || macro.wallMs > 5100),
    completeWorlds: sum(calls.map(decision => decision.completeWorlds)), completedTerminalRollouts: sum(calls.map(decision => decision.rollouts)),
    inferenceCalls: sum(calls.map(decision => decision.inferenceCalls)), searchedCalls: calls.filter(decision => decision.selectedCount > 0).length,
    fullyComparedRootCalls: calls.filter(decision => decision.selectedCount > 0 && decision.comparedRoots === decision.legalRoots).length,
    incompleteWorlds: sum(calls.map(decision => decision.incompleteWorlds)), fallbackCalls: calls.filter(decision => decision.fallback).length,
    generationMs: sum(calls.map(decision => decision.generationMs)), inferenceMs: sum(calls.map(decision => decision.inferenceMs)),
    rolloutMs: sum(calls.map(decision => decision.rolloutMs))};
  atomicJson(resultPath, result); results.push(result);
  atomicJson(resolve(out, `progress-worker-${worker}.json`), {completed: results.length, latest: result});
  console.log(JSON.stringify({completed: true, arm, worker, ...result}));
}
atomicJson(resolve(out, `results-worker-${worker}.json`), {status: 'complete', worker, workers, protocol, results});
