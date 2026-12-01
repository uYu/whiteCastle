import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {basename, dirname, relative, resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';

// Read-only analysis of completed games. This script does not execute a game,
// train a model, or turn old results into new evaluation evidence.
const root = resolve(process.argv[2] ?? 'outputs/policy-paired-search-20261106');
assert.ok(existsSync(root), `Evaluation directory does not exist: ${root}`);
const labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const names = {'heuristic-extra': '启发式额外链＋共同情景搜索', 'policy-extra': '策略额外链＋共同情景搜索'};
const armNames = Object.keys(names), sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const sum = xs => xs.reduce((total, value) => total + value, 0);
const mean = xs => xs.length ? sum(xs) / xs.length : null;
const maximum = xs => xs.length ? Math.max(...xs) : null;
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
  assert.equal(result.arm, arm);assert.equal(result.mode, arm === 'policy-extra' ? 1 : 0);
  assert.ok([0, 1].includes(result.candidateSeat));
  assert.ok(result.seed >= 6500000 && result.seed <= 6500004);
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
  const calls = [], revealSeen = new Set(), macroStats = new Map();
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
          assert.deepEqual(baseline.path[0], entry.action);
          const available = decision.pool.filter(candidate => candidate.rootIndex === rootIndex).length - 1;
          assert.equal(entry.extraPoolIds.length, Math.min(protocol.extrasPerRoot, available));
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
  return {...result, resultFile: local(resultPath), replayFile: local(replayPath), dataFile: local(dataPath), operational,
    completeDiceActions: dice.map(macro => ({...macro, controller: macro.actor === result.candidateSeat ? arm : 'legacy-1041',
      search: macroStats.get(macro.id) ?? null}))};
}

const sumFields = ['calls', 'searchedCalls', 'cacheHits', 'completeWorlds', 'actualCompletedRollouts', 'committedCandidateOutcomes',
  'incompleteWorlds', 'eliminatedCandidates', 'exactStops', 'fullyComparedRootCalls', 'noCompleteWorldCalls', 'fallbackCalls',
  'generationCompleteCalls', 'generationTruncatedCalls', 'generationNodeLimitCalls', 'generationDeadlineCalls', 'zeroAllowanceCalls',
  'inferenceCalls', 'generationMs', 'inferenceMs', 'rolloutMs', 'diceActions', 'revealedDiceActions', 'revealedDiceActionsWithLaterWorlds',
  'afterRevealCalls', 'afterRevealCompleteWorlds', 'afterRevealCallsWithWorlds', 'afterRevealBranchCalls', 'afterRevealBranchCallsWithWorlds',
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
    assert.equal(protocol.completeDiceActionBudgetMs, 5000);assert.equal(protocol.extrasPerRoot, 1);
  }
  const gameFiles = files.filter(file => /^game-\d+-candidate-seat-[01]\.json$/.test(file)).sort();
  assert.ok(gameFiles.length <= 10);assert.ok(!gameFiles.length || protocol, `No protocol for ${arm}`);
  const games = gameFiles.map(file => analyzeGame(arm, read(resolve(dir, file)), resolve(dir, file), protocol))
    .sort((a, b) => a.seed - b.seed || a.candidateSeat - b.candidateSeat);
  assert.equal(new Set(games.map(game => `${game.seed}:${game.candidateSeat}`)).size, games.length);
  const seedRows = Array.from({length: 5}, (_, index) => {
    const seed = 6500000 + index, entries = games.filter(game => game.seed === seed);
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
  return {arm, label: names[arm], status: games.length === 10 ? 'complete' : 'incomplete', protocol, games: games.length,
    independentSeedsComplete: completeSeeds.length, expectedGames: 10, wins: games.filter(game => game.margin > 0).length,
    equalScoreGames: games.filter(game => game.margin === 0).length, losses: games.filter(game => game.margin < 0).length,
    winRateByRawMargin: games.length ? games.filter(game => game.margin > 0).length / games.length : null,
    candidateMean: mean(games.map(game => game.candidateScore)), baselineMean: mean(games.map(game => game.baselineScore)),
    meanMargin: mean(completeSeeds.map(row => row.meanMargin)), observedGameMeanMargin: mean(games.map(game => game.margin)),
    seedRows, operational, componentMeanMargins: Object.fromEntries(labels.map(label => [label,
      mean(games.map(game => game.breakdown[game.candidateSeat][label] - game.breakdown[1 - game.candidateSeat][label]))])), results: games};
});
if (arms.every(arm => arm.protocol)) for (const key of ['candidateHash', 'baselineHash', 'modelSha256', 'seedStart', 'uniqueOpenings',
  'completeDiceActionBudgetMs', 'candidateWidth', 'poolCount', 'extrasPerRoot']) assert.deepEqual(arms[0].protocol[key], arms[1].protocol[key], `Between-arm protocol mismatch: ${key}`);
const [heuristic, policy] = arms;
const pairedSeeds = heuristic.seedRows.map((row, index) => {
  const other = policy.seedRows[index], complete = row.complete && other.complete;
  return {seed: row.seed, complete, heuristicMargin: row.meanMargin, policyMargin: other.meanMargin,
    policyMinusHeuristic: complete ? other.meanMargin - row.meanMargin : null,
    seat0PolicyMinusHeuristic: row.seat0Margin !== null && other.seat0Margin !== null ? other.seat0Margin - row.seat0Margin : null,
    seat1PolicyMinusHeuristic: row.seat1Margin !== null && other.seat1Margin !== null ? other.seat1Margin - row.seat1Margin : null};
});
const completePairs = pairedSeeds.filter(row => row.complete), gains = completePairs.map(row => row.policyMinusHeuristic);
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
  scope: 'Two controlled candidate-selector arms against the same frozen legacy 1041 opponent; no additional training',
  independentUnits: 'Five independent opening seeds; each arm swaps seats within each seed. Twenty games are not twenty independent observations.',
  rawMarginConvention: 'Positive/zero/negative terminal score margin; equal-score games are listed without inferring the initiative tiebreak winner.',
  frozen: build ? {coreSha256: build.wasmSha256, sourceSha256: build.sourceSha256, modelSha256: build.policyModelSha256,
    headerSha256: build.policySearchPairedHeaderSha256, parentCheckpoint: build.parentCheckpoint} : null,
  protocol: {gamesPerArm: 10, independentSeeds: 5, seeds: [6500000, 6500001, 6500002, 6500003, 6500004], swappedSeats: true,
    totalMacroBudgetMs: 5000, width: 128, poolCount: 256, extrasPerRoot: 1,
    onlyArmDifference: 'Rank extra public prefixes within each root by original pool order versus frozen network logit; common heuristic baseline retained',
    commonSearch: 'Complete shared hidden-world batches, raw actor-view terminal margin, paired elimination, active equal-sample final winner',
    generationLimit: 'max(20000,legalRoots*1200) nodes for pool generation only; whole-action deadline is the exceptional guard',
    budget: 'First actual search reserves up to 600ms (12% for smaller allowance); linked replanning shares the same balance and reserves up to 100ms/10%',
    budgetAnomalyThresholds: {coreMs: 5050, wallMs: 5100}, nominalBudgetMs: 5000},
  observedGames: totalGames, completePairedSeeds: completePairs.length,
  policyExtraNetContribution: {meanPairedMarginDifference: gain,
    seedsImproved: gains.filter(value => value > 0).length, seedsEqual: gains.filter(value => value === 0).length,
    seedsWorsened: gains.filter(value => value < 0).length, pairedSeeds}, arms,
  mechanisms: {perGameSevenComponentSumsChecked: true, replayAndDataSha256Checked: true,
    allRecordedSurvivorsShareCommittedWorldCount: true, allRecordedFinalWinnersAreActiveAndComparable: true,
    allRecordedLegalRootsHaveSafetyPrefixes: true, allGeneratedPoolLogitsComputedInBothModes: true,
    crossArmSameStatePoolEvidence: existingProbes,
    separateCppVerification: verification ? {file: 'verification.json', passed: verification.passed ?? null} : null},
  limitations: ['Five independent opening seeds, real-clock simulations, and one frozen policy snapshot do not establish stable general superiority.',
    'The two arms each face legacy 1041; they do not directly play each other. After their trajectories diverge, their positions and simulation counts differ.',
    'Cross-arm identical-pool and extra-slot checks come from same-state probes, not an assumption that divergent full games have the same pools.',
    'Rollouts count actual completed terminal simulations, including partial final worlds later discarded; committed candidate outcomes exclude discarded worlds and can reuse exact terminal values.',
    'A reveal followed only by unique/cache decisions needs no new comparison. Branching replanning and successful later common worlds are reported separately.',
    'With only one extra slot per root, these games cannot supervise rankings among multiple alternative extra chains. Unselected prefixes and eliminated candidates with fewer worlds are not valid equal-quality labels.',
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
writeFileSync(resolve(root, 'paired-seeds.csv'), csv([['独立开局种子', '双方均完成换座', '启发式换座平均分差', '策略换座平均分差', '策略净分差', '席位0策略净分差', '席位1策略净分差'],
  ...pairedSeeds.map(row => [row.seed, row.complete, row.heuristicMargin ?? '', row.policyMargin ?? '', row.policyMinusHeuristic ?? '',
    row.seat0PolicyMinusHeuristic ?? '', row.seat1PolicyMinusHeuristic ?? ''])]));

const table = (headers, rows) => `<div class="table-wrap"><table><thead><tr>${headers.map(header => `<th>${esc(header)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(value => `<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const metricTable = rows => table(['实际搜索与预算', '启发式额外链', '策略额外链'], rows.map(([label, field, format]) => [esc(label), ...arms.map(arm => format ? format(arm.operational[field], arm.operational) : integer(arm.operational[field]))]));
let conclusion = `评测尚未完成：已归档 ${totalGames} / 20 局，完整配对开局 ${completePairs.length} / 5。此时不判断策略净收益。`;
if (complete) conclusion = gain > 0 ? policy.wins < heuristic.wins
  ? `策略组平均分差仅高 ${f(gain, 1)} 分，但胜局为 ${policy.wins} / 10，少于启发式组的 ${heuristic.wins} / 10；本批没有显示一致的策略净收益。`
  : `策略挑选额外行动链在本批平均多 ${f(gain, 1)} 分；五个独立开局里 ${gains.filter(value => value > 0).length} 个改善，仍需验证能否重复。`
  : gain < 0 ? `本批未显示策略挑选额外行动链有收益：相对启发式对照平均少 ${f(-gain, 1)} 分。` : '两种额外行动链选择方式的换座平均分差相同，本批未见策略净收益。';
const warnings = [];
if (arms.some(arm => arm.operational.ownBudgetViolations.length)) warnings.push('存在超过预设容差阈值的本方完整行动预算异常，先处理后再解释强度。');
if (arms.some(arm => arm.operational.generationDeadlineCalls)) warnings.push('部分候选生成碰到完整行动截止时间；候选池可能因截断不同，已单列。');
if (arms.some(arm => arm.operational.noCompleteWorldCalls)) warnings.push('部分搜索未完成第一个全候选共同情景，执行相同启发式回退；这些调用不能算作成功的搜索比较。');
if (arms.some(arm => arm.operational.afterRevealBranchCalls > arm.operational.afterRevealBranchCallsWithWorlds)) warnings.push('仍有揭示后的多选重规划没有新的完整共同情景；预留了时间并不保证能完成比较。');
const strengthTable = table(['对同一旧强AI 1041', '完成局数', '领先 / 同分 / 落后', '原始分差胜率', '本方均分', '1041均分', '换座平均分差'], arms.map(arm => [esc(arm.label), `${arm.games} / 10`,
  `${arm.wins} / ${arm.equalScoreGames} / ${arm.losses}`, ratio(arm.wins, arm.games), f(arm.candidateMean, 1), f(arm.baselineMean, 1), sign(arm.meanMargin)]));
const pairedTable = table(['独立种子', '启发式席位0 / 1', '策略席位0 / 1', '启发式换座均差', '策略换座均差', '策略净贡献'], pairedSeeds.map((row, index) => [row.seed,
  `${sign(heuristic.seedRows[index].seat0Margin)} / ${sign(heuristic.seedRows[index].seat1Margin)}`,
  `${sign(policy.seedRows[index].seat0Margin)} / ${sign(policy.seedRows[index].seat1Margin)}`, sign(row.heuristicMargin), sign(row.policyMargin),
  `<strong class="${row.policyMinusHeuristic > 0 ? 'positive' : row.policyMinusHeuristic < 0 ? 'negative' : ''}">${sign(row.policyMinusHeuristic)}</strong>`]));
function pairedPlot() {
  if (!completePairs.length) return '';
  const scale = Math.max(5, ...gains.map(Math.abs)), center = 330, half = 215;
  const height = 70 + completePairs.length * 42;
  return `<svg viewBox="0 0 660 ${height}" class="paired-plot" role="img" aria-label="五个独立开局的策略净分差，右侧为改善，左侧为变差"><line x1="${center}" x2="${center}" y1="26" y2="${height - 24}" stroke="#80928c" stroke-dasharray="4 4"/><text x="${center - half}" y="18" text-anchor="middle">−${f(scale, 1)} 分</text><text x="${center}" y="18" text-anchor="middle">0</text><text x="${center + half}" y="18" text-anchor="middle">+${f(scale, 1)} 分</text>${completePairs.map((row, index) => {
    const y = 55 + index * 42, x = center + row.policyMinusHeuristic / scale * half;
    return `<text x="12" y="${y + 5}">${row.seed}</text><line x1="${center}" x2="${x}" y1="${y}" y2="${y}" stroke="${row.policyMinusHeuristic >= 0 ? '#16796b' : '#ba594a'}" stroke-width="9" stroke-linecap="round"/><circle cx="${x}" cy="${y}" r="5" fill="#172e2a"/><text x="${row.policyMinusHeuristic >= 0 ? Math.max(x + 15, center + 18) : Math.min(x - 15, center - 18)}" y="${y + 5}" text-anchor="${row.policyMinusHeuristic >= 0 ? 'start' : 'end'}">${sign(row.policyMinusHeuristic)}</text>`;
  }).join('')}</svg>`;
}
const diagnostics = metricTable([
  ['真正候选搜索调用', 'searchedCalls'], ['首动作全部得到终局比较', 'fullyComparedRootCalls', (value, op) => `${value} / ${op.searchedCalls}（${ratio(value, op.searchedCalls)}）`],
  ['完整共同情景批次', 'completeWorlds'], ['已提交候选×情景结果', 'committedCandidateOutcomes'], ['实际完成终局模拟', 'actualCompletedRollouts'],
  ['被整体丢弃的未完整情景', 'incompleteWorlds'], ['第一个情景也未完成的调用', 'noCompleteWorldCalls'], ['通用启发式回退调用', 'fallbackCalls'],
  ['缓存命中调用', 'cacheHits'], ['确定真实终局提前完成', 'exactStops'], ['配对淘汰候选数', 'eliminatedCandidates'],
  ['候选生成未触上限/截止', 'generationCompleteCalls', (value, op) => `${value} / ${op.searchedCalls}`],
  ['候选生成触节点上限', 'generationNodeLimitCalls'], ['候选生成触完整行动截止', 'generationDeadlineCalls'],
  ['平均公开池 / 选入比较候选', 'meanPoolCount', (value, op) => `${f(value, 1)} / ${f(op.meanSelectedCount, 1)}`],
  ['候选生成 / 网络推理 / 终局比较总秒', 'generationMs', (value, op) => `${f(value / 1000, 2)} / ${f(op.inferenceMs / 1000, 2)} / ${f(op.rolloutMs / 1000, 2)}`],
]);
const revealTable = metricTable([
  ['本方完整骰子行动', 'diceActions'], ['发生揭示的本方骰子行动', 'revealedDiceActions'],
  ['揭示后还有完整情景的行动', 'revealedDiceActionsWithLaterWorlds', (value, op) => `${value} / ${op.revealedDiceActions}`],
  ['揭示后所有本方调用', 'afterRevealCalls'], ['揭示后完整共同情景', 'afterRevealCompleteWorlds'],
  ['揭示后需多选重规划 / 成功比较', 'afterRevealBranchCalls', (value, op) => `${value} / ${op.afterRevealBranchCallsWithWorlds}`],
  ['揭示后多选重规划回退', 'afterRevealBranchFallbackCalls'], ['揭示后多选重规划零余额', 'afterRevealBranchZeroAllowanceCalls'],
]);
const budgetTable = metricTable([
  ['本方平均完整行动核心 / 墙钟 ms', 'meanDiceCoreMs', (value, op) => `${f(value, 2)} / ${f(op.meanDiceWallMs, 2)}`],
  ['本方最大完整行动核心 / 墙钟 ms', 'maximumOwnDiceCoreMs', (value, op) => `${f(value, 2)} / ${f(op.maximumOwnDiceWallMs, 2)}`],
  ['1041平均完整行动核心 ms', 'meanBaselineDiceCoreMs', value => f(value, 2)],
  ['1041最大完整行动核心 / 墙钟 ms', 'maximumBaselineDiceCoreMs', (value, op) => `${f(value, 2)} / ${f(op.maximumBaselineDiceWallMs, 2)}`],
  ['本方超过名义5000ms：核心 / 墙钟', 'nominalOwnCoreOver5000', (value, op) => `${value} / ${op.nominalOwnWallOver5000}`],
  ['本方超过5050核心/5100墙钟异常阈值', 'ownBudgetViolations', value => value.length],
  ['1041超过相同异常阈值', 'baselineBudgetViolations', value => value.length],
]);
const components = table(['七项平均分差：本方−1041', '启发式额外链', '策略额外链'], labels.map(label => [esc(label), ...arms.map(arm => sign(arm.componentMeanMargins[label]))]));
const gameTables = arms.map(arm => `<section><h2>${esc(arm.label)}：全部 ${arm.games} 局逐项计分</h2>${arm.results.map((game, index) => {
  const op = game.operational;
  const rows = [game.candidateSeat, 1 - game.candidateSeat].map(seat => [seat === game.candidateSeat ? `${esc(arm.label)}（席位 ${seat}）` : `旧强AI 1041（席位 ${seat}）`,
    ...labels.map(label => game.breakdown[seat][label]), `<strong>${game.scores[seat]}</strong>`]);
  return `<details open class="game" data-game-arm="${arm.arm}" data-seed="${game.seed}" data-seat="${game.candidateSeat}"><summary>第 ${index + 1} 局 · 种子 ${game.seed} · 候选席位 ${game.candidateSeat} · ${game.candidateScore} : ${game.baselineScore} · 分差 ${sign(game.margin)}</summary>${table(['版本', ...labels, '总分'], rows)}<p>${link(game.replayFile, '完整可重放存档')} · ${link(game.dataFile, '全部候选、情景、预算与执行数据（gzip）')} · ${link(game.resultFile, '本局结果 JSON')}</p><p class="small">共同情景 ${integer(op.completeWorlds)}；完整候选结果 ${integer(op.committedCandidateOutcomes)}；实际终局模拟 ${integer(op.actualCompletedRollouts)}；揭示后完整情景 ${integer(op.afterRevealCompleteWorlds)}；回退 ${op.fallbackCalls} 次；生成截止截断 ${op.generationDeadlineCalls} 次；C++ 重放 ${game.cppReplayTransitions} 步。</p><details><summary>本局全部 18 次完整骰子行动预算</summary>${table(['行动', '执行版本', '轮 / 手', '核心 ms', '墙钟 ms', '揭示次数', '完整情景 / 揭示后情景'], game.completeDiceActions.map((macro, macroIndex) => [macroIndex + 1,
    macro.controller === arm.arm ? '本方' : '旧AI 1041', `${macro.round} / ${macro.turn}`, f(macro.coreMs, 2), f(macro.wallMs, 2), macro.revealedPrefixes,
    macro.search ? `${macro.search.completeWorlds} / ${macro.search.afterRevealWorlds}` : '—']))}</details></details>`;
}).join('')}</section>`).join('');
const probeLinks = existingProbes.map(probe => `${link(probe.file, `${probe.budgetMs ?? '?'}ms 固定局面探针`)}：${probe.passed ? '核验通过' : '未通过'}，${probe.positions ?? '?'} 个局面，共同首情景见证 ${probe.summary?.commonFirstWorldWitnesses ?? '—'} 个。`).join('<br>');
const sourceLinks = [['summary.json', '完整汇总 JSON'], ['all-game-scores.csv', '全部双方七项得分 CSV'], ['game-diagnostics.csv', '逐局搜索诊断 CSV'],
  ['paired-seeds.csv', '五个独立开局配对 CSV'], ['core/manifest.json', '冻结构建和模型哈希'], ['executor-manifest.json', '评测代码快照'],
  ['probe-manifest.json', '固定局面来源与冻结哈希'], ['verification.json', '独立 C++ 重放与机制核验']]
  .filter(([path]) => existsSync(resolve(root, path))).map(([path, label]) => link(path, label)).join(' · ');
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>白城 AI · 等量候选与共同情景搜索对照</title><style>
:root{color-scheme:light;--ink:#213d37;--muted:#61736c;--line:#d8e3dc;--paper:#fffef9;--green:#16796b;--red:#a8493d}*{box-sizing:border-box}body{margin:0;background:#f0f3eb;color:var(--ink);font:16px/1.75 system-ui,-apple-system,sans-serif}main{max-width:1280px;margin:38px auto;padding:0 22px 70px}h1{font-size:clamp(28px,4vw,43px);line-height:1.25;max-width:950px;margin:10px 0 20px}h2{font-size:23px;line-height:1.4}h3{font-size:18px}section{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:22px 25px;margin:22px 0}.eyebrow{font-size:13px;letter-spacing:.12em;color:var(--green);font-weight:750}.lead{font-size:22px;line-height:1.6;font-weight:650;max-width:1080px}.muted,.small{color:var(--muted)}.small{font-size:13px}.note{padding:16px 20px;border-left:4px solid #bc8b37;background:#fff2d4}.positive{color:var(--green)}.negative{color:var(--red)}.table-wrap{overflow:auto}table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums;white-space:nowrap}td,th{padding:10px 9px;text-align:right;border-bottom:1px solid var(--line)}td:first-child,th:first-child{text-align:left;white-space:normal;min-width:110px}thead{color:#37594f}a{color:#176b80;text-underline-offset:3px}code{font-size:12px;overflow-wrap:anywhere;white-space:normal}.game{border-top:1px solid var(--line);padding:18px 0}summary{cursor:pointer;font-weight:650}.game>summary{font-size:17px;margin-bottom:10px}.paired-plot{max-width:720px;width:100%;font:14px system-ui;fill:var(--ink)}.flow{display:flex;gap:8px;align-items:stretch;flex-wrap:wrap}.flow span{padding:11px 15px;border:1px solid #bacfc3;border-radius:9px;background:#edf5ec}.flow b{align-self:center;color:#789186}.pill{display:inline-block;padding:3px 9px;border-radius:20px;background:#e1eee4;color:#37594f;font-size:12px}nav{font-size:14px}@media(max-width:700px){main{padding:0 12px}section{padding:16px 14px}td,th{padding:8px 6px}.lead{font-size:19px}}</style><main>
<div class="eyebrow">WHITE CASTLE · CONTROLLED POLICY + SEARCH</div><h1>策略挑选额外行动链，能否帮到搜索？</h1><span class="pill">${complete ? '二十局已完成' : '评测进行中'}</span><p class="lead">${esc(conclusion)}</p><nav>${sourceLinks}</nav>
<section><h2>先看两个不同的问题</h2><p><strong>搜索框架：</strong>两个新版本分别对战此前的旧强 AI <code>1041</code>，检验修正预算与共同情景比较后的实际水平。</p><p><strong>网络净贡献：</strong>每个合法首动作都保留同一条启发式保底链，再给相同的一个额外名额。控制组按原池顺序选额外链，策略组按夜训终版网络分数选；后续搜索全部一致。下面的“策略净贡献”按同种子、同席位的分差相减，再对两席取平均。</p>${strengthTable}<p class="small">胜率按真实终局原始分差大于零统计；同分单列，不由报告猜测先手破同分结果。未完成换座的种子不进入主平均分差。</p></section>
<section><h2>五个独立开局，而不是二十个独立样本</h2><p>预定新种子 <code>6500000–6500004</code>，每个种子两组都交换席位，各十局。五个开局的策略净分差等权平均为 <strong>${sign(gain)}</strong>；${completePairs.length} 个完整配对里改善 ${gains.filter(value => value > 0).length} 个、同值 ${gains.filter(value => value === 0).length} 个、变差 ${gains.filter(value => value < 0).length} 个。</p>${pairedPlot()}${pairedTable}<p class="note">只有五个独立开局、一个冻结网络版本，且搜索按真实时间运行。两组各自对 1041，并非直接对战；轨迹分叉后局面与实际模拟工作量会不同。本批均值可以描述结果，不能据此宣称稳定胜率或泛化收益。</p></section>
<section><h2>本轮控制了什么</h2><div class="flow"><span>C++ 公开合法前缀池</span><b>→</b><span>每根同一保底＋同量额外链</span><b>→</b><span>共同情景终局模拟</span><b>→</b><span>配对淘汰与同样本选优</span></div><p>固定 <code>prefix-v1</code>、束宽 128、公开池目标 256、每根一个额外槽、夜训第 12694 代模型。两组都对整个池执行相同网络前向，唯一差别是额外链的排序。网络没有价值头，不读真实隐藏牌序或采样终点；没有增加职业、资源、骰子或末手战术特判。</p><p>所有活跃候选在同一个隐藏情景下完成真实 C++ 终局模拟，只有整个情景完成才同时提交。统一比较原始终局分差；配对淘汰后仅在仍活跃、具有同一完整情景序列的候选里选优。普通骰子比较持续使用剩余时间，缓存、唯一动作和全部已确定真实终局允许提前完成。</p><p>候选生成使用固定 <code>max(20000, 根数×1200)</code> 节点工作量，完整行动截止只作异常护栏；生成、全量推理、终局比较、后续揭示重规划都扣同一份 5 秒预算。第一回真正搜索预留约 600ms；后续搜索再预留最多 100ms/10%。无可用比较时两组采用相同的通用启发式单步回退。</p></section>
<section><h2>机制可靠性与模拟工作量</h2>${diagnostics}<p class="small">搜索调用包含起手选择及行动内重规划；下方预算表只统计完整骰子行动。“完整共同情景”要求当前全部活跃候选同时完成；“已提交候选×情景结果”只计进入统计的结果。“实际完成终局模拟”还包含最后未完成情景中已算完的候选，而已知精确终局可复用，所以二者不要求相等。未完成候选没有被记作零分。</p><p>${probeLinks || '固定局面探针尚未写入本目录。'}</p><p>同局面探针用于确认两组公开池、logits、保底、配额及共同首情景结果相同；完整对局分叉后的池不强行当作相同。报告额外核对所有归档的活跃候选访问次数、最终选择资格、完整根覆盖、七项加总及 replay/data 校验和；独立 C++ 重放核验${verification ? `见 ${link('verification.json', 'verification.json')}` : '待独立核验文件生成后补入'}。</p></section>
<section><h2>揭示后是否真的还有搜索</h2>${revealTable}<p>按真实执行记录定位揭示，再沿同一个完整行动追踪后续调用；不把“留了预算”当作“已经完成终局比较”。唯一合法动作与缓存可直接执行，因而另列真正需要多选重规划的调用。一个行动可能多次揭示，后续调用数不等于揭示行动数。</p></section>
<section><h2>双方完整骰子行动预算</h2>${budgetTable}<p class="small">18 次完整骰子行动逐项归档，每方每局 9 次；连锁小选择共享预算。名义额度为 5000ms，桥接、规则推进与序列化可能增加少量墙钟开销；预设异常阈值为核心 5050ms 或墙钟 5100ms，报告同时展示名义超出次数。各局下方可展开全部 18 次核心/墙钟耗时。</p></section>
<section><h2>如何解释这轮，再决定下一步</h2><p><strong>对 1041 的分数与胜负</strong>回答新搜索框架目前能不能追上此前强 AI；<strong>五个开局的组间净分差</strong>回答额外链由网络挑选有没有帮助，不能混为一个结论。机制核验通过也不等于策略有棋力收益。</p>${warnings.length ? `<ul>${warnings.map(warning => `<li>${esc(warning)}</li>`).join('')}</ul>` : '<p>当前已完成记录未发现预设预算异常、生成截止截断或首个完整情景缺失；更细结论仍以全部二十局与独立核验为准。</p>'}<p>本轮没有更新网络，也没有启动下一轮长训。若两组仍明显弱于 1041，或共同情景、预算和揭示后的比较仍有缺口，先诊断搜索底座。机制可靠后再考虑短程搜索监督与未见开局验证，最后才决定是否进入搜索自弈训练。</p><p>本次每根只有一个额外槽，不能直接用这二十局教网络给“多条额外链”排序，也不能把未采样候选或已淘汰、情景次数不同候选的均值当作等可信标签。后续 teacher 需每根至少两个额外候选，保存共同情景的配对差及标准误或逐情景结果，并使用独立训练／留出开局，仅保留可信排序标签。</p></section>
<section><h2>七项得分差来自哪里</h2>${components}<p class="small">这里只汇总已完成对局的本方减 1041 得分；全部原始七项分数如下逐局展示，没有只展示最好或最低分局。</p></section>${gameTables}
<section><h2>冻结版本与完整资料</h2><p>${sourceLinks}</p>${build ? `<p>新搜索 Wasm：<code>${esc(build.wasmSha256)}</code><br>冻结策略模型：<code>${esc(build.policyModelSha256)}</code><br>新搜索源码：<code>${esc(build.sourceSha256)}</code><br>旧强AI Wasm：<code>${esc(arms.find(arm => arm.protocol)?.protocol.baselineHash ?? '')}</code></p>` : ''}<p class="small">本页由本地结果和全量诊断生成，可直接用文件方式打开，无联网依赖，不生成截图。生成时间 ${esc(summary.generatedAt)}（UTC）。</p></section></main></html>`;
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
  equalScoreGames: arm.equalScoreGames, losses: arm.losses, meanMargin: arm.meanMargin})), policyNetMargin: gain}, null, 2));
