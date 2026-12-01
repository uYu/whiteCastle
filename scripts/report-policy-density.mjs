import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {basename, dirname, relative, resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';

// Read-only analysis of completed games. This script does not execute a game,
// train a model, or turn old results into new evaluation evidence.
const root = resolve(process.argv[2] ?? 'outputs/policy-density-20261106');
assert.ok(existsSync(root), `Evaluation directory does not exist: ${root}`);
const labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const names = {'one-chain': '每根一条保底链', 'two-chain': '每根保底＋一条额外链'};
const armNames = Object.keys(names), sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const sum = xs => xs.reduce((total, value) => total + value, 0);
const mean = xs => xs.length ? sum(xs) / xs.length : null;
const maximum = xs => xs.length ? Math.max(...xs) : null;
const median = xs => {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const densityStats = rows => ({calls: rows.length,
  meanSelectedCount: mean(rows.map(row => row.selectedCount)), meanLegalRoots: mean(rows.map(row => row.legalRoots)),
  medianCompleteWorlds: median(rows.map(row => row.completeWorlds)), meanCompleteWorlds: mean(rows.map(row => row.completeWorlds)),
  minimumCompleteWorlds: rows.length ? Math.min(...rows.map(row => row.completeWorlds)) : null,
  belowSixWorlds: rows.filter(row => row.completeWorlds < 6).length,
  noEliminationCalls: rows.filter(row => row.eliminatedCount === 0).length});
const f = (value, digits = 2) => value === null || value === undefined ? '—' : Number(value).toFixed(digits);
const sign = value => value === null || value === undefined ? '—' : `${value > 0 ? '+' : ''}${f(value, 1)}`;
const integer = value => Number(value).toLocaleString('en-US');
const ratio = (numerator, denominator) => denominator ? `${f(numerator / denominator * 100, 1)}%` : '—';
const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const link = (path, label) => `<a href="${esc(path)}">${esc(label)}</a>`;
const csvCell = value => /[",\r\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value);
const csv = rows => '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\n') + '\n';
const finite = (value, label) => assert.ok(Number.isFinite(value), `Nonfinite ${label}`);
const local = path => relative(root, path).split('\\').join('/');
const artifact = (dir, name) => {
  assert.equal(typeof name, 'string');
  const path = resolve(dir, name), rel = relative(dir, path);
  assert.ok(rel && !rel.startsWith('..') && !rel.startsWith('/'), `Artifact must remain in its arm: ${name}`);
  assert.ok(existsSync(path), `Missing game artifact: ${path}`);
  return path;
};
const maybe = path => existsSync(path) ? read(path) : null;
const build = maybe(resolve(root, 'core/manifest.json'));
const verification = maybe(resolve(root, 'verification.json'));

function analyzeGame(arm, result, resultPath, protocol) {
  const dir = dirname(resultPath);
  assert.equal(result.arm, arm);assert.equal(result.mode, 0);
  assert.ok([0, 1].includes(result.candidateSeat));
  assert.ok(result.seed >= 6600000 && result.seed <= 6600004);
  assert.equal(result.candidateHash, build?.wasmSha256 ?? protocol.candidateHash);
  assert.equal(result.baselineHash, protocol.baselineHash);
  assert.equal(result.modelSha256, build?.policyModelSha256 ?? protocol.modelSha256);
  assert.equal(result.breakdown.length, 2);assert.equal(result.scores.length, 2);
  for (const [seat, row] of result.breakdown.entries()) {
    for (const label of labels) finite(row[label], `score ${label}`);
    assert.equal(sum(labels.map(label => row[label])), result.scores[seat], `Seven-component sum mismatch: ${resultPath}`);
  }
  assert.equal(result.candidateScore, result.scores[result.candidateSeat]);
  assert.equal(result.baselineScore, result.scores[1 - result.candidateSeat]);
  assert.equal(result.margin, result.candidateScore - result.baselineScore);
  const replayPath = artifact(dir, result.replay), dataPath = artifact(dir, result.data);
  const replayBytes = readFileSync(replayPath), dataBytes = readFileSync(dataPath);
  assert.equal(sha(replayBytes), result.replaySha256, `Replay checksum mismatch: ${resultPath}`);
  assert.equal(sha(dataBytes), result.dataSha256, `Data checksum mismatch: ${resultPath}`);
  const replay = JSON.parse(replayBytes), data = JSON.parse(gunzipSync(dataBytes));
  assert.equal(replay.config.seed, result.seed);assert.equal(data.config.seed, result.seed);
  assert.equal(data.candidateSeat, result.candidateSeat);assert.equal(data.protocol.arm, arm);
  assert.equal(data.protocol.candidateHash, result.candidateHash);
  assert.equal(data.protocol.baselineHash, result.baselineHash);
  assert.equal(replay.actions.length, result.cppReplayTransitions);
  assert.equal(data.decisions.length, data.execution.length, 'Each actual proposal must have one execution record');
  const dice = data.macros.filter(macro => macro.kind === 'dice');
  assert.equal(dice.length, 18, `Expected 18 complete dice actions: ${resultPath}`);
  const ownDice = dice.filter(macro => macro.actor === result.candidateSeat);
  const otherDice = dice.filter(macro => macro.actor !== result.candidateSeat);
  assert.equal(ownDice.length, 9);assert.equal(otherDice.length, 9);
  const macroById = new Map(data.macros.map(macro => [macro.id, macro]));
  const calls = [], revealSeen = new Set(), macroStats = new Map(), firstSearchedDice = new Set();
  const initialDiceSearches = [];
  for (let index = 0; index < data.decisions.length; index++) {
    const decision = data.decisions[index], execution = data.execution[index];
    assert.equal(decision.actor, execution.actor, 'Decision/execution actor order mismatch');
    assert.ok(macroById.has(execution.macroId), 'Missing complete-action metadata');
    const afterReveal = revealSeen.has(execution.macroId);
    if (decision.controller === arm) {
      for (const field of ['elapsedMs', 'allowanceMs', 'remainingMs', 'allocatedMs', 'reservedMs', 'generationMs', 'inferenceMs', 'rolloutMs', 'completeWorlds', 'rollouts']) finite(decision[field], field);
      assert.equal(decision.pool.length, decision.poolCount);
      assert.equal(decision.roots.length, decision.legalRoots);
      assert.equal(decision.inferenceCalls, decision.poolCount, 'Both modes must infer the entire generated pool');
      const selected = decision.pool.filter(candidate => candidate.selectionRole > 0);
      const active = decision.pool.filter(candidate => candidate.active);
      assert.equal(selected.length, decision.selectedCount);assert.equal(active.length, decision.activeCount);
      for (const candidate of decision.pool) {
        finite(candidate.mean, 'candidate mean');finite(candidate.logit, 'policy logit');finite(candidate.firstOutcome, 'first common-world outcome');
        assert.ok(Number.isInteger(candidate.rootIndex) && candidate.rootIndex >= 0 && candidate.rootIndex < decision.legalRoots);
        assert.ok(candidate.path.length);
        if (!candidate.selectionRole) assert.equal(candidate.visits, 0, 'Unselected candidate received a rollout');
        if (candidate.active) assert.equal(candidate.visits, decision.completeWorlds, 'Final survivors have unequal common-world counts');
        assert.ok(candidate.visits <= decision.completeWorlds);
      }
      if (decision.poolCount) {
        decision.roots.forEach((entry, rootIndex) => {
          assert.ok(entry.baselinePoolId >= 0 && entry.baselinePoolId < decision.poolCount);
          const baseline = decision.pool[entry.baselinePoolId];
          assert.equal(baseline.rootIndex, rootIndex);assert.equal(baseline.selectionRole, 1);
          assert.equal(entry.baselinePoolId, decision.pool.findIndex(candidate => candidate.rootIndex === rootIndex), 'Safety must be the original first prefix of its root');
          assert.deepEqual(baseline.path[0], entry.action);
          const available = decision.pool.filter(candidate => candidate.rootIndex === rootIndex).length - 1;
          assert.equal(entry.extraPoolIds.length, Math.min(protocol.extrasPerRoot, available));
          assert.deepEqual(entry.extraPoolIds, decision.pool.map((candidate, id) => ({candidate, id}))
            .filter(({candidate, id}) => candidate.rootIndex === rootIndex && id !== entry.baselinePoolId)
            .slice(0, protocol.extrasPerRoot).map(({id}) => id), 'Mode 0 extras must follow the original pool order');
          for (const id of entry.extraPoolIds) {
            assert.ok(id >= 0 && id < decision.poolCount);
            assert.equal(decision.pool[id].rootIndex, rootIndex);assert.equal(decision.pool[id].selectionRole, 2);
          }
        });
      }
      if (decision.completeWorlds > 0) {
        assert.equal(decision.comparedRoots, decision.legalRoots);
        const winner = decision.pool[decision.chosenPoolId];
        assert.ok(winner?.active, 'An eliminated or unevaluated candidate won');
        assert.equal(winner.visits, decision.completeWorlds);
        assert.ok(active.every(candidate => candidate.mean <= winner.mean + 1e-9));
        assert.deepEqual(winner.path[0], decision.action);
      } else assert.equal(decision.chosenPoolId, -1);
      const macro = macroById.get(execution.macroId);
      if (macro.kind === 'dice' && decision.poolCount > 0 && !firstSearchedDice.has(macro.id)) {
        firstSearchedDice.add(macro.id);
        initialDiceSearches.push({macroId: macro.id, round: macro.round, turn: macro.turn, step: decision.step,
          selectedCount: decision.selectedCount, legalRoots: decision.legalRoots, poolCount: decision.poolCount,
          completeWorlds: decision.completeWorlds, eliminatedCount: decision.eliminatedCount});
      }
      const call = {decision, macroId: macro.id, dice: macro.kind === 'dice', afterReveal,
        branchingReplan: afterReveal && macro.kind === 'dice' && decision.legalRoots > 1 && !decision.cacheHit};
      calls.push(call);
      if (!macroStats.has(macro.id)) macroStats.set(macro.id, {completeWorlds: 0, afterRevealWorlds: 0, searchedCalls: 0, fallbackCalls: 0});
      const aggregate = macroStats.get(macro.id);
      aggregate.completeWorlds += decision.completeWorlds;
      aggregate.afterRevealWorlds += afterReveal ? decision.completeWorlds : 0;
      aggregate.searchedCalls += Number(decision.poolCount > 0);
      aggregate.fallbackCalls += Number(Boolean(decision.fallback));
    }
    if (execution.revealed) revealSeen.add(execution.macroId);
  }
  const searched = calls.filter(call => call.decision.poolCount > 0);
  const revealCalls = calls.filter(call => call.dice && call.afterReveal);
  const branchingReveal = calls.filter(call => call.branchingReplan);
  const revealedDice = ownDice.filter(macro => macro.revealedPrefixes > 0);
  const dsum = (entries, field) => sum(entries.map(call => call.decision[field]));
  const operational = {
    calls: calls.length, searchedCalls: searched.length, cacheHits: calls.filter(call => call.decision.cacheHit).length,
    completeWorlds: dsum(calls, 'completeWorlds'), actualCompletedRollouts: dsum(calls, 'rollouts'),
    committedCandidateOutcomes: sum(calls.map(call => sum(call.decision.pool.map(candidate => candidate.visits)))),
    incompleteWorlds: dsum(calls, 'incompleteWorlds'), eliminatedCandidates: dsum(calls, 'eliminatedCount'),
    exactStops: calls.filter(call => call.decision.exactStop).length,
    fullyComparedRootCalls: searched.filter(call => call.decision.comparedRoots === call.decision.legalRoots).length,
    noCompleteWorldCalls: searched.filter(call => call.decision.completeWorlds === 0).length,
    fallbackCalls: calls.filter(call => call.decision.fallback).length,
    generationCompleteCalls: searched.filter(call => call.decision.generationComplete).length,
    generationTruncatedCalls: searched.filter(call => !call.decision.generationComplete).length,
    generationNodeLimitCalls: searched.filter(call => !call.decision.generationComplete && call.decision.generationNodes >= Math.max(20000, call.decision.legalRoots * 1200)).length,
    generationDeadlineCalls: searched.filter(call => !call.decision.generationComplete && call.decision.generationNodes < Math.max(20000, call.decision.legalRoots * 1200)).length,
    zeroAllowanceCalls: calls.filter(call => call.decision.allowanceMs <= 0).length,
    inferenceCalls: dsum(calls, 'inferenceCalls'), generationMs: dsum(calls, 'generationMs'),
    inferenceMs: dsum(calls, 'inferenceMs'), rolloutMs: dsum(calls, 'rolloutMs'),
    diceActions: ownDice.length, revealedDiceActions: revealedDice.length,
    revealedDiceActionsWithLaterWorlds: revealedDice.filter(macro => (macroStats.get(macro.id)?.afterRevealWorlds ?? 0) > 0).length,
    afterRevealCalls: revealCalls.length, afterRevealCompleteWorlds: dsum(revealCalls, 'completeWorlds'),
    afterRevealCacheCalls: revealCalls.filter(call => call.decision.cacheHit).length,
    afterRevealUniqueCalls: revealCalls.filter(call => !call.decision.cacheHit && call.decision.legalRoots === 1).length,
    afterRevealCallsWithWorlds: revealCalls.filter(call => call.decision.completeWorlds > 0).length,
    afterRevealBranchCalls: branchingReveal.length,
    afterRevealBranchCallsWithWorlds: branchingReveal.filter(call => call.decision.completeWorlds > 0).length,
    afterRevealBranchFallbackCalls: branchingReveal.filter(call => call.decision.fallback).length,
    afterRevealBranchZeroAllowanceCalls: branchingReveal.filter(call => call.decision.allowanceMs <= 0).length,
    meanPoolCount: mean(searched.map(call => call.decision.poolCount)),
    meanSelectedCount: mean(searched.map(call => call.decision.selectedCount)),
    meanLegalRoots: mean(searched.map(call => call.decision.legalRoots)),
    meanDiceCoreMs: mean(ownDice.map(macro => macro.coreMs)), meanDiceWallMs: mean(ownDice.map(macro => macro.wallMs)),
    meanBaselineDiceCoreMs: mean(otherDice.map(macro => macro.coreMs)),
    maximumOwnDiceCoreMs: maximum(ownDice.map(macro => macro.coreMs)), maximumOwnDiceWallMs: maximum(ownDice.map(macro => macro.wallMs)),
    maximumBaselineDiceCoreMs: maximum(otherDice.map(macro => macro.coreMs)), maximumBaselineDiceWallMs: maximum(otherDice.map(macro => macro.wallMs)),
    nominalOwnCoreOver5000: ownDice.filter(macro => macro.coreMs > 5000).length,
    nominalOwnWallOver5000: ownDice.filter(macro => macro.wallMs > 5000).length,
    ownBudgetViolations: ownDice.filter(macro => macro.coreMs > 5050 || macro.wallMs > 5100),
    baselineBudgetViolations: otherDice.filter(macro => macro.coreMs > 5050 || macro.wallMs > 5100),
    allSurvivorsShareCompleteWorlds: true, allWinnersActiveAndFullyCompared: true,
    allDeclaredRootsRetained: true, allPoolLogitsComputed: true,
  };
  assert.equal(result.completeWorlds, operational.completeWorlds);
  assert.equal(result.completedTerminalRollouts, operational.actualCompletedRollouts);
  assert.equal(result.inferenceCalls, operational.inferenceCalls);
  assert.equal(result.fallbackCalls, operational.fallbackCalls);
  assert.equal(operational.afterRevealCalls, operational.afterRevealCacheCalls + operational.afterRevealUniqueCalls + operational.afterRevealBranchCalls,
    'Reveal calls must partition into cache, unique action, and branching replanning');
  return {...result, resultFile: local(resultPath), replayFile: local(replayPath), dataFile: local(dataPath), operational,
    initialDiceSearches,
    completeDiceActions: dice.map(macro => ({...macro, controller: macro.actor === result.candidateSeat ? arm : 'legacy-1041',
      search: macroStats.get(macro.id) ?? null}))};
}

const sumFields = ['calls', 'searchedCalls', 'cacheHits', 'completeWorlds', 'actualCompletedRollouts', 'committedCandidateOutcomes',
  'incompleteWorlds', 'eliminatedCandidates', 'exactStops', 'fullyComparedRootCalls', 'noCompleteWorldCalls', 'fallbackCalls',
  'generationCompleteCalls', 'generationTruncatedCalls', 'generationNodeLimitCalls', 'generationDeadlineCalls', 'zeroAllowanceCalls',
  'inferenceCalls', 'generationMs', 'inferenceMs', 'rolloutMs', 'diceActions', 'revealedDiceActions', 'revealedDiceActionsWithLaterWorlds',
  'afterRevealCalls', 'afterRevealCacheCalls', 'afterRevealUniqueCalls', 'afterRevealCompleteWorlds', 'afterRevealCallsWithWorlds', 'afterRevealBranchCalls', 'afterRevealBranchCallsWithWorlds',
  'afterRevealBranchFallbackCalls', 'afterRevealBranchZeroAllowanceCalls', 'nominalOwnCoreOver5000', 'nominalOwnWallOver5000'];
const arms = armNames.map(arm => {
  const dir = resolve(root, arm);
  const files = existsSync(dir) ? readdirSync(dir) : [];
  const protocols = files.filter(file => /^protocol-worker-\d+\.json$/.test(file)).sort().map(file => read(resolve(dir, file)));
  const protocol = protocols[0] ?? null;
  for (const item of protocols) for (const key of ['arm', 'mode', 'candidateHash', 'baselineHash', 'modelSha256', 'seedStart', 'uniqueOpenings', 'games',
    'completeDiceActionBudgetMs', 'candidateWidth', 'poolCount', 'extrasPerRoot']) assert.deepEqual(item[key], protocol[key], `Worker protocol mismatch: ${arm}/${key}`);
  if (protocol) {
    assert.equal(protocol.arm, arm);assert.equal(protocol.games, 10);assert.equal(protocol.uniqueOpenings, 5);
    assert.equal(protocol.completeDiceActionBudgetMs, 5000);assert.equal(protocol.extrasPerRoot, arm === 'one-chain' ? 0 : 1);assert.equal(protocol.mode, 0);
    assert.equal(protocol.seedStart, 6600000);assert.equal(protocol.candidateWidth, 128);assert.equal(protocol.poolCount, 256);
  }
  const gameFiles = files.filter(file => /^game-\d+-candidate-seat-[01]\.json$/.test(file)).sort();
  assert.ok(gameFiles.length <= 10);assert.ok(!gameFiles.length || protocol, `No protocol for ${arm}`);
  const games = gameFiles.map(file => analyzeGame(arm, read(resolve(dir, file)), resolve(dir, file), protocol))
    .sort((a, b) => a.seed - b.seed || a.candidateSeat - b.candidateSeat);
  assert.equal(new Set(games.map(game => `${game.seed}:${game.candidateSeat}`)).size, games.length);
  const seedRows = Array.from({length: 5}, (_, index) => {
    const seed = 6600000 + index, entries = games.filter(game => game.seed === seed);
    return {seed, games: entries.length, complete: entries.length === 2,
      meanMargin: entries.length === 2 ? mean(entries.map(game => game.margin)) : null,
      seat0Margin: entries.find(game => game.candidateSeat === 0)?.margin ?? null,
      seat1Margin: entries.find(game => game.candidateSeat === 1)?.margin ?? null};
  });
  const completeSeeds = seedRows.filter(row => row.complete);
  const operational = Object.fromEntries(sumFields.map(field => [field, sum(games.map(game => game.operational[field]))]));
  for (const field of ['meanPoolCount', 'meanSelectedCount', 'meanLegalRoots']) {
    operational[field] = operational.searchedCalls ? sum(games.map(game => (game.operational[field] ?? 0) * game.operational.searchedCalls)) / operational.searchedCalls : null;
  }
  for (const field of ['meanDiceCoreMs', 'meanDiceWallMs', 'meanBaselineDiceCoreMs']) operational[field] = mean(games.map(game => game.operational[field]));
  for (const field of ['maximumOwnDiceCoreMs', 'maximumOwnDiceWallMs', 'maximumBaselineDiceCoreMs', 'maximumBaselineDiceWallMs']) operational[field] = maximum(games.map(game => game.operational[field]));
  operational.ownBudgetViolations = games.flatMap(game => game.operational.ownBudgetViolations.map(macro => ({seed: game.seed, candidateSeat: game.candidateSeat, ...macro})));
  operational.baselineBudgetViolations = games.flatMap(game => game.operational.baselineBudgetViolations.map(macro => ({seed: game.seed, candidateSeat: game.candidateSeat, ...macro})));
  const initialDiceSearches = games.flatMap(game => game.initialDiceSearches.map(row => ({seed: game.seed, candidateSeat: game.candidateSeat, ...row})));
  return {arm, label: names[arm], status: games.length === 10 ? 'complete' : 'incomplete', protocol, games: games.length,
    independentSeedsComplete: completeSeeds.length, expectedGames: 10, wins: games.filter(game => game.margin > 0).length,
    equalScoreGames: games.filter(game => game.margin === 0).length, losses: games.filter(game => game.margin < 0).length,
    winRateByRawMargin: games.length ? games.filter(game => game.margin > 0).length / games.length : null,
    candidateMean: mean(games.map(game => game.candidateScore)), baselineMean: mean(games.map(game => game.baselineScore)),
    meanMargin: mean(completeSeeds.map(row => row.meanMargin)), observedGameMeanMargin: mean(games.map(game => game.margin)),
    seedRows, operational, initialDiceSearches, initialDiceSearchDensity: densityStats(initialDiceSearches),
    roundInitialDiceSearchDensity: [1, 2, 3].map(round => ({round, ...densityStats(initialDiceSearches.filter(row => row.round === round))})),
    componentMeanMargins: Object.fromEntries(labels.map(label => [label,
      mean(games.map(game => game.breakdown[game.candidateSeat][label] - game.breakdown[1 - game.candidateSeat][label]))])), results: games};
});
if (arms.every(arm => arm.protocol)) for (const key of ['candidateHash', 'baselineHash', 'modelSha256', 'seedStart', 'uniqueOpenings',
  'completeDiceActionBudgetMs', 'candidateWidth', 'poolCount', 'mode']) assert.deepEqual(arms[0].protocol[key], arms[1].protocol[key], `Between-arm protocol mismatch: ${key}`);
const [oneChain, twoChain] = arms;
const pairedSeeds = twoChain.seedRows.map((row, index) => {
  const other = oneChain.seedRows[index], complete = row.complete && other.complete;
  return {seed: row.seed, complete, twoChainMargin: row.meanMargin, oneChainMargin: other.meanMargin,
    oneMinusTwo: complete ? other.meanMargin - row.meanMargin : null,
    seat0OneMinusTwo: row.seat0Margin !== null && other.seat0Margin !== null ? other.seat0Margin - row.seat0Margin : null,
    seat1OneMinusTwo: row.seat1Margin !== null && other.seat1Margin !== null ? other.seat1Margin - row.seat1Margin : null};
});
const completePairs = pairedSeeds.filter(row => row.complete), gains = completePairs.map(row => row.oneMinusTwo);
const complete = arms.every(arm => arm.status === 'complete');
if (complete) assert.equal(completePairs.length, 5);
const totalGames = sum(arms.map(arm => arm.games)), gain = mean(gains);
const existingProbes = [];
for (const entry of readdirSync(root, {withFileTypes: true})) {
  if (!entry.isDirectory() || !entry.name.startsWith('probe')) continue;
  const path = resolve(root, entry.name, 'report.json');
  if (existsSync(path)) {
    const probe = read(path);
    existingProbes.push({file: local(path), passed: probe.passed, positions: probe.positions,
      budgetMs: probe.budgetMs ?? null, coreSha256: probe.core?.sha256 ?? null, summary: probe.summary ?? null,
      limitations: probe.limitations ?? []});
  }
}
const summary = {schemaVersion: 1, generatedAt: new Date().toISOString(), status: complete ? 'complete' : 'incomplete',
  scope: 'One versus two heuristic public prefixes per legal root against frozen legacy 1041; identical full-pool inference, no training',
  independentUnits: 'Five independent opening seeds; each arm swaps seats within each seed. Twenty games are not twenty independent observations.',
  rawMarginConvention: 'Positive/zero/negative terminal score margin; equal-score games are listed without inferring the initiative tiebreak winner.',
  frozen: build ? {coreSha256: build.wasmSha256, sourceSha256: build.sourceSha256, modelSha256: build.policyModelSha256,
    headerSha256: build.policySearchPairedHeaderSha256, parentCheckpoint: build.parentCheckpoint} : null,
  protocol: {gamesPerArm: 10, independentSeeds: 5, seeds: [6600000, 6600001, 6600002, 6600003, 6600004], swappedSeats: true,
    totalMacroBudgetMs: 5000, width: 128, poolCount: 256, mode: 0, extrasPerRoot: {'one-chain': 0, 'two-chain': 1},
    onlyArmDifference: 'Compare one heuristic safety prefix per legal root with the same safety plus one heuristic extra prefix; mode 0 and all other work unchanged',
    commonSearch: 'Complete shared hidden-world batches, raw actor-view terminal margin, paired elimination, active equal-sample final winner',
    generationLimit: 'max(20000,legalRoots*1200) nodes for pool generation only; whole-action deadline is the exceptional guard',
    budget: 'First actual search reserves up to 600ms (12% for smaller allowance); linked replanning shares the same balance and reserves up to 100ms/10%',
    budgetAnomalyThresholds: {coreMs: 5050, wallMs: 5100}, nominalBudgetMs: 5000},
  observedGames: totalGames, completePairedSeeds: completePairs.length,
  densityNetContribution: {meanPairedMarginDifference: gain,
    seedsImproved: gains.filter(value => value > 0).length, seedsEqual: gains.filter(value => value === 0).length,
    seedsWorsened: gains.filter(value => value < 0).length, pairedSeeds}, arms,
  mechanisms: {perGameSevenComponentSumsChecked: true, replayAndDataSha256Checked: true,
    allRecordedSurvivorsShareCommittedWorldCount: true, allRecordedFinalWinnersAreActiveAndComparable: true,
    allRecordedLegalRootsHaveSafetyPrefixes: true, allGeneratedPoolLogitsComputedInBothArms: true,
    crossArmSameStatePoolEvidence: existingProbes,
    separateCppVerification: verification ? {file: 'verification.json', passed: verification.passed ?? null} : null},
  limitations: ['Five independent opening seeds, real-clock simulations, and one frozen policy snapshot do not establish stable general superiority.',
    'The two arms each face legacy 1041; they do not directly play each other. After their trajectories diverge, their positions and simulation counts differ.',
    'The same frozen generator and full-pool inference are configured in both arms. Identity of realized pools needs same-state probes; divergent full games cannot establish it.',
    'Rollouts count actual completed terminal simulations, including partial final worlds later discarded; committed candidate outcomes exclude discarded worlds and can reuse exact terminal values.',
    'A reveal followed only by unique/cache decisions needs no new comparison. Branching replanning and successful later common worlds are reported separately.',
    'More terminal simulations or common worlds are mechanism observations, not evidence of stronger play. Unselected or unequally sampled candidates are not equal-quality training labels.',
    'This is inference-time search with frozen weights. Search-supervised learning and search self-play training have not occurred in this evaluation.']};
writeFileSync(resolve(root, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');

const scoreRows = [['组别', '种子', '候选席位', '实际席位', '版本', ...labels, '总分', '候选终局分差', '重放', '原始数据']];
const diagnosticRows = [['组别', '种子', '候选席位', '候选分', '1041分', '分差', '完整共同情景', '已提交候选结果', '真实终局模拟',
  '搜索调用', '首动作全比较调用', '首情景未完成调用', '回退调用', '揭示后分支调用', '揭示后分支有比较调用', '揭示后完整情景',
  '生成截断调用', '生成截止截断调用', '本方平均整行动核心ms', '本方最大整行动核心ms', '本方最大整行动墙钟ms', '本方预算异常', '重放', '原始数据']];
for (const arm of arms) for (const game of arm.results) {
  for (const seat of [game.candidateSeat, 1 - game.candidateSeat]) scoreRows.push([arm.label, game.seed, game.candidateSeat, seat,
    seat === game.candidateSeat ? arm.label : '旧强AI 1041', ...labels.map(label => game.breakdown[seat][label]), game.scores[seat], game.margin, game.replayFile, game.dataFile]);
  const op = game.operational;
  diagnosticRows.push([arm.label, game.seed, game.candidateSeat, game.candidateScore, game.baselineScore, game.margin,
    op.completeWorlds, op.committedCandidateOutcomes, op.actualCompletedRollouts, op.searchedCalls, op.fullyComparedRootCalls, op.noCompleteWorldCalls,
    op.fallbackCalls, op.afterRevealBranchCalls, op.afterRevealBranchCallsWithWorlds, op.afterRevealCompleteWorlds,
    op.generationTruncatedCalls, op.generationDeadlineCalls, op.meanDiceCoreMs, op.maximumOwnDiceCoreMs, op.maximumOwnDiceWallMs,
    op.ownBudgetViolations.length, game.replayFile, game.dataFile]);
}
writeFileSync(resolve(root, 'all-game-scores.csv'), csv(scoreRows));
writeFileSync(resolve(root, 'game-diagnostics.csv'), csv(diagnosticRows));
writeFileSync(resolve(root, 'paired-seeds.csv'), csv([['独立开局种子', '双方均完成换座', '两条链换座平均分差', '一条链换座平均分差', '一条减两条净分差', '席位0净分差', '席位1净分差'],
  ...pairedSeeds.map(row => [row.seed, row.complete, row.twoChainMargin ?? '', row.oneChainMargin ?? '', row.oneMinusTwo ?? '',
    row.seat0OneMinusTwo ?? '', row.seat1OneMinusTwo ?? ''])]));
writeFileSync(resolve(root, 'initial-dice-searches.csv'), csv([['组别', '种子', '候选席位', '轮', '手', '宏行动', '步', '合法首动作', '公开池', '选入候选', '共同世界', '低于6世界', '淘汰数'],
  ...arms.flatMap(arm => arm.initialDiceSearches.map(row => [arm.label, row.seed, row.candidateSeat, row.round, row.turn, row.macroId,
    row.step, row.legalRoots, row.poolCount, row.selectedCount, row.completeWorlds, row.completeWorlds < 6, row.eliminatedCount]))]));
const macroRows = arms.flatMap(arm => arm.results.flatMap(game => game.completeDiceActions.map(macro => [arm.label, game.seed, game.candidateSeat,
  macro.id, macro.actor, macro.controller, macro.round, macro.turn, macro.coreMs, macro.wallMs, macro.revealedPrefixes,
  macro.search?.completeWorlds ?? '', macro.search?.afterRevealWorlds ?? '', macro.coreMs > 5000, macro.wallMs > 5000,
  macro.coreMs > 5050 || macro.wallMs > 5100])));
assert.equal(macroRows.length, totalGames * 18);
writeFileSync(resolve(root, 'complete-dice-budgets.csv'), csv([['组别', '种子', '候选席位', '宏行动', '执行席位', '执行控制器', '轮', '手', '核心ms', '墙钟ms',
  '揭示次数', '本方共同情景', '本方揭示后情景', '核心超过5000', '墙钟超过5000', '超过预设容差阈值'], ...macroRows]));

const table = (headers, rows) => `<div class="table-wrap"><table><thead><tr>${headers.map(header => `<th>${esc(header)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(value => `<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const metricTable = rows => table(['机制与预算', ...arms.map(arm => arm.label)], rows.map(([label, field, format]) => [esc(label), ...arms.map(arm => format ? format(arm.operational[field], arm.operational) : integer(arm.operational[field]))]));
let conclusion = `评测尚未完成：已归档 ${totalGames} / 20 局，完整配对开局 ${completePairs.length} / 5。此时不判断去掉第二条链的净收益。`;
if (complete) conclusion = gain > 0
  ? `每根一条链相对两条链，在本批换座平均分差高 ${f(gain, 1)} 分；五个开局中 ${gains.filter(value => value > 0).length} 个改善，仍需看对旧强 AI 的绝对水平与结果能否重复。`
  : gain < 0 ? `每根一条链相对两条链，在本批换座平均分差低 ${f(-gain, 1)} 分；减少候选没有直接转化为本批得分收益。`
  : '每根一条链与两条链的换座平均分差相同，本批未见净得分差异。';
const warnings = [];
if (arms.some(arm => arm.operational.ownBudgetViolations.length)) warnings.push('存在超过预设容差阈值的本方完整行动预算异常，先处理后再解释强度。');
if (arms.some(arm => arm.operational.generationDeadlineCalls)) warnings.push('部分候选生成碰到完整行动截止，已单列；不能假定这些局面的生成池始终相同。');
if (arms.some(arm => arm.operational.noCompleteWorldCalls)) warnings.push('部分搜索没有完成第一个共同情景，执行了通用回退，不能算成功比较。');
if (arms.some(arm => arm.operational.afterRevealBranchCalls > arm.operational.afterRevealBranchCallsWithWorlds)) warnings.push('部分揭示后的真实多选重规划没有完成新的共同情景。');
const strengthTable = table(['对同一旧强AI 1041', '完成局数', '领先 / 同分 / 落后', '原始分差胜率', '本方均分', '1041均分', '换座平均分差'], arms.map(arm => [esc(arm.label), `${arm.games} / 10`,
  `${arm.wins} / ${arm.equalScoreGames} / ${arm.losses}`, ratio(arm.wins, arm.games), f(arm.candidateMean, 1), f(arm.baselineMean, 1), sign(arm.meanMargin)]));
const pairedTable = table(['独立种子', '一条链席位0 / 1', '两条链席位0 / 1', '一条链换座均差', '两条链换座均差', '一条−两条净分差'], pairedSeeds.map((row, index) => [row.seed,
  `${sign(oneChain.seedRows[index].seat0Margin)} / ${sign(oneChain.seedRows[index].seat1Margin)}`,
  `${sign(twoChain.seedRows[index].seat0Margin)} / ${sign(twoChain.seedRows[index].seat1Margin)}`, sign(row.oneChainMargin), sign(row.twoChainMargin),
  `<strong class="${row.oneMinusTwo > 0 ? 'positive' : row.oneMinusTwo < 0 ? 'negative' : ''}">${sign(row.oneMinusTwo)}</strong>`]));
function pairedPlot() {
  if (!completePairs.length) return '';
  const scale = Math.max(5, ...gains.map(Math.abs)), center = 330, half = 215, height = 70 + completePairs.length * 42;
  return `<svg viewBox="0 0 660 ${height}" class="paired-plot" role="img" aria-label="五个独立开局的一条链减两条链净分差，右侧为改善，左侧为变差"><line x1="${center}" x2="${center}" y1="26" y2="${height - 24}" stroke="#80928c" stroke-dasharray="4 4"/><text x="${center - half}" y="18" text-anchor="middle">−${f(scale, 1)} 分</text><text x="${center}" y="18" text-anchor="middle">0</text><text x="${center + half}" y="18" text-anchor="middle">+${f(scale, 1)} 分</text>${completePairs.map((row, index) => {
    const y = 55 + index * 42, x = center + row.oneMinusTwo / scale * half;
    return `<text x="12" y="${y + 5}">${row.seed}</text><line x1="${center}" x2="${x}" y1="${y}" y2="${y}" stroke="${row.oneMinusTwo >= 0 ? '#16796b' : '#ba594a'}" stroke-width="9" stroke-linecap="round"/><circle cx="${x}" cy="${y}" r="5" fill="#172e2a"/><text x="${row.oneMinusTwo >= 0 ? Math.max(x + 15, center + 18) : Math.min(x - 15, center - 18)}" y="${y + 5}" text-anchor="${row.oneMinusTwo >= 0 ? 'start' : 'end'}">${sign(row.oneMinusTwo)}</text>`;
  }).join('')}</svg>`;
}
const densityTable = table(['组别', '轮次', '完整行动初次搜索', '平均合法首动作', '平均选入候选', '共同世界中位数', '平均共同世界', '不足6世界', '无淘汰'], arms.flatMap(arm => arm.roundInitialDiceSearchDensity.map(row => [esc(arm.label), row.round, row.calls,
  f(row.meanLegalRoots, 2), f(row.meanSelectedCount, 2), f(row.medianCompleteWorlds, 1), f(row.meanCompleteWorlds, 1), `${row.belowSixWorlds} / ${row.calls}`, `${row.noEliminationCalls} / ${row.calls}`])));
const diagnostics = metricTable([
  ['真正候选搜索调用', 'searchedCalls'], ['全部首动作完成终局比较', 'fullyComparedRootCalls', (value, op) => `${value} / ${op.searchedCalls}（${ratio(value, op.searchedCalls)}）`],
  ['完整共同情景批次', 'completeWorlds'], ['已提交候选×情景结果', 'committedCandidateOutcomes'], ['实际完成终局模拟', 'actualCompletedRollouts'],
  ['被整体丢弃的未完整情景', 'incompleteWorlds'], ['首情景未完成', 'noCompleteWorldCalls'], ['通用启发式回退', 'fallbackCalls'],
  ['缓存命中', 'cacheHits'], ['确定真实终局直接完成', 'exactStops'], ['配对淘汰候选数', 'eliminatedCandidates'],
  ['候选生成未触上限或截止', 'generationCompleteCalls', (value, op) => `${value} / ${op.searchedCalls}`],
  ['候选生成触节点上限', 'generationNodeLimitCalls'], ['候选生成触行动截止', 'generationDeadlineCalls'],
  ['平均公开池 / 选入候选', 'meanPoolCount', (value, op) => `${f(value, 1)} / ${f(op.meanSelectedCount, 1)}`],
  ['全量网络前向次数', 'inferenceCalls'],
  ['生成 / 推理 / 终局比较秒', 'generationMs', (value, op) => `${f(value / 1000, 2)} / ${f(op.inferenceMs / 1000, 2)} / ${f(op.rolloutMs / 1000, 2)}`],
]);
const revealTable = metricTable([
  ['本方完整骰子行动', 'diceActions'], ['发生揭示的行动', 'revealedDiceActions'],
  ['揭示后有新共同情景的行动', 'revealedDiceActionsWithLaterWorlds', (value, op) => `${value} / ${op.revealedDiceActions}`],
  ['揭示后所有调用', 'afterRevealCalls'], ['其中缓存命中', 'afterRevealCacheCalls'], ['其中非缓存的唯一合法动作', 'afterRevealUniqueCalls'],
  ['其中真实多选重规划 / 有新比较', 'afterRevealBranchCalls', (value, op) => `${value} / ${op.afterRevealBranchCallsWithWorlds}`],
  ['揭示后新共同情景', 'afterRevealCompleteWorlds'], ['多选重规划回退', 'afterRevealBranchFallbackCalls'], ['多选重规划零余额', 'afterRevealBranchZeroAllowanceCalls'],
]);
const budgetTable = metricTable([
  ['本方平均完整行动核心 / 墙钟 ms', 'meanDiceCoreMs', (value, op) => `${f(value, 2)} / ${f(op.meanDiceWallMs, 2)}`],
  ['本方最大完整行动核心 / 墙钟 ms', 'maximumOwnDiceCoreMs', (value, op) => `${f(value, 2)} / ${f(op.maximumOwnDiceWallMs, 2)}`],
  ['1041平均完整行动核心 ms', 'meanBaselineDiceCoreMs', value => f(value, 2)],
  ['1041最大完整行动核心 / 墙钟 ms', 'maximumBaselineDiceCoreMs', (value, op) => `${f(value, 2)} / ${f(op.maximumBaselineDiceWallMs, 2)}`],
  ['本方超过名义5000ms：核心 / 墙钟', 'nominalOwnCoreOver5000', (value, op) => `${value} / ${op.nominalOwnWallOver5000}`],
  ['本方超过5050核心/5100墙钟阈值', 'ownBudgetViolations', value => value.length], ['1041超过相同阈值', 'baselineBudgetViolations', value => value.length],
]);
const components = table(['七项平均分差：本方−1041', ...arms.map(arm => arm.label)], labels.map(label => [esc(label), ...arms.map(arm => sign(arm.componentMeanMargins[label]))]));
const gameTables = arms.map(arm => `<section><h2>${esc(arm.label)}：全部 ${arm.games} 局逐项计分</h2>${arm.results.map((game, index) => {
  const op = game.operational;
  const rows = [game.candidateSeat, 1 - game.candidateSeat].map(seat => [seat === game.candidateSeat ? `${esc(arm.label)}（席位 ${seat}）` : `旧强AI 1041（席位 ${seat}）`,
    ...labels.map(label => game.breakdown[seat][label]), `<strong>${game.scores[seat]}</strong>`]);
  return `<details open class="game" data-game-arm="${arm.arm}" data-seed="${game.seed}" data-seat="${game.candidateSeat}"><summary>第 ${index + 1} 局 · 种子 ${game.seed} · 候选席位 ${game.candidateSeat} · ${game.candidateScore} : ${game.baselineScore} · 分差 ${sign(game.margin)}</summary>${table(['版本', ...labels, '总分'], rows)}<p>${link(game.replayFile, '完整可重放存档')} · ${link(game.dataFile, '全部搜索与执行数据（gzip）')} · ${link(game.resultFile, '本局结果 JSON')}</p><p class="small">共同情景 ${integer(op.completeWorlds)}；已提交候选结果 ${integer(op.committedCandidateOutcomes)}；真实终局模拟 ${integer(op.actualCompletedRollouts)}；揭示后新情景 ${integer(op.afterRevealCompleteWorlds)}；回退 ${op.fallbackCalls} 次；C++ 重放 ${game.cppReplayTransitions} 步。</p><details><summary>本局全部 18 次完整骰子行动预算</summary>${table(['行动', '版本', '轮 / 手', '核心 ms', '墙钟 ms', '揭示次数', '情景 / 揭示后情景'], game.completeDiceActions.map((macro, macroIndex) => [macroIndex + 1, macro.controller === arm.arm ? '本方' : '旧AI 1041', `${macro.round} / ${macro.turn}`, f(macro.coreMs, 2), f(macro.wallMs, 2), macro.revealedPrefixes, macro.search ? `${macro.search.completeWorlds} / ${macro.search.afterRevealWorlds}` : '—']))}</details><details><summary>本局每次完整骰子行动的初次搜索</summary>${table(['轮 / 手', '步', '合法首动作', '公开池', '选入候选', '共同世界', '淘汰数'], game.initialDiceSearches.map(row => [`${row.round} / ${row.turn}`, row.step, row.legalRoots, row.poolCount, row.selectedCount, row.completeWorlds, row.eliminatedCount]))}</details></details>`;
}).join('')}</section>`).join('');
const probeLinks = existingProbes.map(probe => `${link(probe.file, `${probe.budgetMs ?? '?'}ms 同局面探针`)}：${probe.passed ? '通过' : '未通过'}，${probe.positions ?? '?'} 个局面。`).join('<br>');
const sourceLinks = [['summary.json', '完整汇总 JSON'], ['all-game-scores.csv', '全部双方七项得分 CSV'], ['game-diagnostics.csv', '逐局搜索诊断 CSV'],
  ['paired-seeds.csv', '五个独立开局配对 CSV'], ['initial-dice-searches.csv', '各轮初次搜索 CSV'], ['complete-dice-budgets.csv', '全部完整行动预算 CSV'],
  ['core/manifest.json', '冻结核心与模型哈希'], ['executor-manifest.json', '评测代码快照'], ['experiment-protocol.json', '预登记实验协议'], ['probe-manifest.json', '固定局面来源'], ['verification.json', '独立 C++ 核验'],
  ['../policy-search-gap-20261106/index.html', '搜索退化诊断'], ['../policy-paired-search-20261106/index.html', '上一轮策略额外链对照']]
  .filter(([path]) => existsSync(resolve(root, path))).map(([path, label]) => link(path, label)).join(' · ');
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>白城 AI · 候选数量与前期比较密度</title><style>
:root{color-scheme:light;--ink:#213d37;--muted:#61736c;--line:#d8e3dc;--paper:#fffef9;--green:#16796b;--red:#a8493d}*{box-sizing:border-box}body{margin:0;background:#f0f3eb;color:var(--ink);font:16px/1.75 system-ui,-apple-system,sans-serif}main{max-width:1280px;margin:38px auto;padding:0 22px 70px}h1{font-size:clamp(28px,4vw,43px);line-height:1.25;max-width:950px;margin:10px 0 20px}h2{font-size:23px;line-height:1.4}section{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:22px 25px;margin:22px 0}.eyebrow{font-size:13px;letter-spacing:.12em;color:var(--green);font-weight:750}.lead{font-size:22px;line-height:1.6;font-weight:650;max-width:1080px}.small{color:var(--muted);font-size:13px}.note{padding:16px 20px;border-left:4px solid #bc8b37;background:#fff2d4}.positive{color:var(--green)}.negative{color:var(--red)}.table-wrap{overflow:auto}table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums;white-space:nowrap}td,th{padding:10px 9px;text-align:right;border-bottom:1px solid var(--line)}td:first-child,th:first-child{text-align:left;white-space:normal;min-width:110px}thead{color:#37594f}a{color:#176b80;text-underline-offset:3px}code{font-size:12px;overflow-wrap:anywhere;white-space:normal}.game{border-top:1px solid var(--line);padding:18px 0}summary{cursor:pointer;font-weight:650}.game>summary{font-size:17px;margin-bottom:10px}.paired-plot{max-width:720px;width:100%;font:14px system-ui;fill:var(--ink)}.pill{display:inline-block;padding:3px 9px;border-radius:20px;background:#e1eee4;color:#37594f;font-size:12px}nav{font-size:14px}@media(max-width:700px){main{padding:0 12px}section{padding:16px 14px}td,th{padding:8px 6px}.lead{font-size:19px}}</style><main>
<div class="eyebrow">白城 AI · 通用搜索受控实验</div><h1>减少额外行动链，能否改善前期决策？</h1><span class="pill">${complete ? '二十局已完成' : '评测进行中'}</span><p class="lead">${esc(conclusion)}</p><nav>${sourceLinks}</nav>
<section><h2>结果先看真实对局</h2><p>两个版本分别对战冻结旧强 AI <code>1041</code>。一条链组每个合法首动作只保留同一条启发式保底前缀；两条链组再保留同根下一条启发式前缀。两组均使用 <code>mode=0</code>，没有由网络选额外链，也没有更新权重。</p>${strengthTable}<p class="small">领先与胜率按真实终局原始分差大于零统计，同分单列；不推断先手破同分。未完成换座的种子不进入主平均分差。</p></section>
<section><h2>五个独立开局配对</h2><p>新种子 <code>6600000–6600004</code>，每个种子两组都交换席位，各十局。净分差定义为“一条链对1041分差 − 两条链对1041分差”，先同种子同席位相减，再对两席平均，最后对五个种子等权平均：<strong>${sign(gain)}</strong>。完整配对 ${completePairs.length} / 5，改善 ${gains.filter(value => value > 0).length} 个，同值 ${gains.filter(value => value === 0).length} 个，变差 ${gains.filter(value => value < 0).length} 个。</p>${pairedPlot()}${pairedTable}<p class="note">独立样本是五个开局。真实计时搜索会有工作量波动；两组各自对1041，轨迹分叉后局面、候选和模拟数会不同。更多模拟或更多共同世界只能说明搜索资源分配变化，不能直接证明棋力提高。</p></section>
<section><h2>本轮只改变每根额外链数量</h2><p>同一冻结 C++ 核心、<code>prefix-v1</code> 公共前缀生成器、束宽128、公开池目标256、完整宏行动5000ms。两组仍生成相同规则的全量公开池，对池中每条前缀都做同样的冻结网络前向；唯一实验变量是 <code>extrasPerRoot=0 / 1</code>。合法首动作全部保留，无骰子、资源、职业或末手战术特判。</p><p>每组使用完整共同隐藏情景批次、原始终局分差和相同的配对淘汰；未完成最后一个情景对全部候选一起丢弃。最终只从仍活跃且具有相同已提交世界数的候选中选优。普通未决骰子比较使用剩余时间，缓存、唯一动作和全部确定真实终局可直接完成。</p><p>候选池固定生成工作量 <code>max(20000, 根数×1200)</code>；第一回真正搜索预留约600ms用于揭示后重规划，后续再预留最多100ms/10%。生成、全量推理、终局比较和所有连锁选择共享同一份完整行动预算。</p></section>
<section><h2>前期的比较密度是否改善</h2>${densityTable}<p>按每次完整骰子行动的第一次实际候选搜索统计；唯一动作或缓存命中不会冒充初次搜索。固定淘汰规则至少需要6个完整共同世界，因此单列不足6世界的调用。表中变化是机制观察；是否提高实际得分仍由上方五开局配对和对1041的结果决定。</p></section>
<section><h2>根覆盖、共同情景与推理工作量</h2>${diagnostics}<p class="small">完整情景要求当时所有活跃候选一起完成；已提交结果不含被丢弃尾批。真实终局模拟可能包含尾批已算完的候选，已知精确终局又可复用，因此这两项不要求相等。所有归档池的每个声明合法根均核对保底存在、合法首动作一致及额外名额；最终胜者活跃，存活候选访问数等于共同世界数，全量推理次数等于公开池大小。</p><p>${probeLinks || '此目录尚无同局面探针结果，不能仅凭分叉后的完整对局声称两组实际候选池逐条相同。'}</p><p>独立 C++ 重放核验${verification ? `：${link('verification.json', 'verification.json')}，状态 ${verification.passed === true ? '通过' : '见核验文件'}` : '文件尚未生成；报告自身已核对七项加总、回放与数据校验和，不能替代独立 C++ 重放'}。</p></section>
<section><h2>揭示后真实重规划</h2>${revealTable}<p>从真实执行记录识别揭示，再在同一宏行动中追踪后续调用。所有揭示后调用严格分成缓存命中、非缓存唯一合法动作和真实多选重规划三类；仅最后一类需要新的候选比较。一次行动可多次揭示，调用数与行动数不同。</p></section>
<section><h2>双方完整骰子行动预算</h2>${budgetTable}<p class="small">每局双方合计18次完整骰子行动，全量预算可展开每局或下载CSV。名义额度5000ms，另报告核心5050ms/墙钟5100ms容差阈值；领取、支付、奖励选择均复用同一宏行动余额。</p></section>
<section><h2>这一轮能回答什么</h2><p>本轮检验“每根第二条链是否挤占前期基本比较”，没有进行新训练，也没有检验网络排序收益。即使一条链获得更多共同世界，仍要同时看独立开局净分差、对1041的绝对分差、七项得分与真实揭示后的比较。若仍落后旧强AI，下一步应继续核查候选召回与完整行动规划；机制和教师质量可信后再采集短程监督数据。</p>${warnings.length ? `<ul>${warnings.map(warning => `<li>${esc(warning)}</li>`).join('')}</ul>` : '<p>当前归档未发现预设预算异常、生成截止截断或首个完整情景缺失；以全部二十局和独立核验为准。</p>'}<p>未采样候选、淘汰后世界数较少的候选均值不能直接作为等可信训练标签。本文不以新旧两批种子不同的平均分差作因果比较。</p></section>
<section><h2>七项得分差</h2>${components}<p class="small">这里只汇总已完成的本方减1041；下方逐项展示每局双方全部七项得分，没有抽选最好或最低分局。</p></section>${gameTables}
<section><h2>冻结版本与完整资料</h2><p>${sourceLinks}</p>${build ? `<p>搜索Wasm：<code>${esc(build.wasmSha256)}</code><br>冻结模型：<code>${esc(build.policyModelSha256)}</code><br>源码：<code>${esc(build.sourceSha256)}</code><br>旧强AI：<code>${esc(arms.find(arm => arm.protocol)?.protocol.baselineHash ?? '')}</code></p>` : ''}<p class="small">本页从本地全量结果生成，无联网依赖，不生成截图。生成时间 ${esc(summary.generatedAt)}（UTC）。</p></section></main></html>`;
writeFileSync(resolve(root, 'index.html'), html);
const links = [...html.matchAll(/href="([^"]+)"/g)].map(match => match[1]);
for (const path of links) assert.ok(existsSync(resolve(root, path)), `Broken report link: ${path}`);
const reportValidation = {passed: true, status: summary.status, observedGames: totalGames, expectedGames: 20,
  completeIndependentPairedSeeds: completePairs.length, gameTables: [...html.matchAll(/data-game-arm=/g)].length,
  scoreRows: scoreRows.length - 1, allLocalLinksExist: true, replayAndDataHashesChecked: true, allSevenComponentTotalsChecked: true,
  allRecordedSurvivorsComparable: true, generatedBy: basename(process.argv[1])};
assert.equal(reportValidation.gameTables, totalGames);assert.equal(reportValidation.scoreRows, totalGames * 2);
writeFileSync(resolve(root, 'report-validation.json'), JSON.stringify(reportValidation, null, 2) + '\n');
console.log(JSON.stringify({root, ...reportValidation, arms: arms.map(arm => ({arm: arm.arm, games: arm.games, wins: arm.wins,
  equalScoreGames: arm.equalScoreGames, losses: arm.losses, meanMargin: arm.meanMargin})), densityNetMargin: gain}, null, 2));
