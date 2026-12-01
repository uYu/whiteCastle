// Freeze score-independent public positions from every completed paired game.
// C++ is the only legality, state-transition, and scoring implementation here.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';

const scriptPath = fileURLToPath(import.meta.url);
const project = resolve(dirname(scriptPath), '..');
const output = resolve(process.argv[2] ?? resolve(project, 'outputs/policy-search-gap-20261106'));
const archiveRoot = resolve(process.argv[3] ?? resolve(project, 'outputs/policy-paired-search-20261106'));
const arms = ['heuristic-extra', 'policy-extra'];
const labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const refereeSha256 = '1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value);
const sum = values => values.reduce((total, value) => total + value, 0);
const mean = values => values.length ? sum(values) / values.length : null;
const quantile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), at = (sorted.length - 1) * p;
  const lo = Math.floor(at), hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
};
const stats = values => ({count: values.length, sum: sum(values), mean: mean(values),
  minimum: values.length ? Math.min(...values) : null, p10: quantile(values, .1), median: quantile(values, .5),
  p90: quantile(values, .9), maximum: values.length ? Math.max(...values) : null});
const ref = (path, bytes = readFileSync(path)) => ({path: relative(output, path), sha256: sha(bytes)});
const finite = (value, name) => assert.ok(Number.isFinite(value), `Nonfinite archived ${name}`);
// Keep a complete bridge-compatible object, but remove all real future order.
// The unordered remaining card set is required by C++ sampleHidden. Its RNG
// and card order are never used as analysis features or decision targets.
function canonicalSearchState(source) {
  const state = structuredClone(source);
  state.rng = 1;
  state.decks = state.decks.map(deck => [...deck].sort((a, b) => a.id.localeCompare(b.id, 'en')));
  return state;
}
function publicView(source) {
  const state = structuredClone(source);
  state.deckCounts = state.decks.map(deck => deck.length);
  delete state.rng;
  delete state.decks;
  return state;
}
function decisionSummary(decision) {
  if (!decision) return null;
  const fields = ['step', 'actor', 'phase', 'round', 'turn', 'controller', 'action', 'nodes', 'elapsedMs', 'wallMs',
    'allowanceMs', 'remainingMs', 'allocatedMs', 'reservedMs', 'generationMs', 'inferenceMs', 'rolloutMs',
    'legalRoots', 'poolCount', 'selectedCount', 'comparedRoots', 'completeWorlds', 'rollouts', 'incompleteWorlds',
    'cacheHit', 'inferenceCalls', 'chosenPoolId', 'activeCount', 'eliminatedCount', 'fallback', 'exactStop',
    'generationNodes', 'generationComplete', 'poolHashLo', 'poolHashHi'];
  const summary = Object.fromEntries(fields.filter(field => field in decision).map(field => [field, decision[field]]));
  const selected = (decision.pool ?? []).filter(candidate => candidate.selectionRole > 0);
  const winner = (decision.pool ?? [])[decision.chosenPoolId];
  summary.selectedBaselineCount = selected.filter(candidate => candidate.selectionRole === 1).length;
  summary.selectedExtraCount = selected.filter(candidate => candidate.selectionRole === 2).length;
  summary.visits = stats(selected.map(candidate => candidate.visits));
  summary.activeVisits = stats(selected.filter(candidate => candidate.active).map(candidate => candidate.visits));
  summary.chosen = winner ? {rootIndex: winner.rootIndex, selectionRole: winner.selectionRole,
    visits: winner.visits, mean: winner.mean, active: Boolean(winner.active), exact: Boolean(winner.exact),
    publicPrefix: winner.path} : null;
  return summary;
}

mkdirSync(output, {recursive: true});
const refereePath = resolve(archiveRoot, 'frozen/strongest-legacy.wasm');
const refereeBytes = readFileSync(refereePath);
assert.equal(sha(refereeBytes), refereeSha256, 'Frozen C++ referee checksum changed');
// A fixed clock is safe here: these instances only replay, enumerate legal
// actions, and score. This script never invokes a deadline-based search.
const referee = await instantiateCore(refereeBytes, () => 0);
const sources = [], probes = [], diceMacros = [];
let replayTransitions = 0;
for (const arm of arms) for (let seed = 6500000; seed <= 6500004; seed++) for (const candidateSeat of [0, 1]) {
  const id = `${arm}-seed-${seed}-seat-${candidateSeat}`;
  const stem = resolve(archiveRoot, arm, `game-${seed}-candidate-seat-${candidateSeat}`);
  const scoreBytes = readFileSync(stem + '.json'), replayBytes = readFileSync(stem + '.replay.json'), dataBytes = readFileSync(stem + '.data.json.gz');
  const result = JSON.parse(scoreBytes), replay = JSON.parse(replayBytes), data = JSON.parse(gunzipSync(dataBytes));
  assert.equal(result.arm, arm); assert.equal(result.seed, seed); assert.equal(result.candidateSeat, candidateSeat);
  assert.equal(data.protocol.arm, arm); assert.equal(data.candidateSeat, candidateSeat); assert.equal(replay.config.seed, seed);
  assert.equal(result.baselineHash, refereeSha256); assert.equal(data.protocol.baselineHash, refereeSha256);
  assert.equal(sha(replayBytes), result.replaySha256); assert.equal(sha(dataBytes), result.dataSha256);
  assert.equal(data.execution.length, data.decisions.length);
  const states = [newGame(replay.config)];
  for (const action of replay.actions) {
    const before = states.at(-1);
    assert.ok(referee.actions(before).some(legal => json(legal) === json(action)), `C++ illegal archived action: ${id}/${states.length - 1}`);
    states.push(referee.advance(before, action));
  }
  assert.equal(states.at(-1).phase, 'over');
  const score7 = referee.scores(states.at(-1)), totals = score7.map(sum);
  assert.deepEqual(totals, result.scores);
  assert.deepEqual(score7, result.breakdown.map(row => labels.map(label => row[label])));
  assert.equal(replay.actions.length, result.cppReplayTransitions);
  replayTransitions += replay.actions.length;
  const source = {id, arm, seed, candidateSeat, candidateHash: result.candidateHash,
    modelSha256: result.modelSha256, result: ref(stem + '.json', scoreBytes), replay: ref(stem + '.replay.json', replayBytes),
    data: ref(stem + '.data.json.gz', dataBytes), cppReplayTransitions: replay.actions.length,
    scoreLabels: labels, score7, totals, candidateScore: totals[candidateSeat], baselineScore: totals[1 - candidateSeat],
    margin: totals[candidateSeat] - totals[1 - candidateSeat]};
  sources.push(source);
  const dice = data.macros.filter(macro => macro.kind === 'dice');
  assert.equal(dice.length, 18); assert.equal(dice.filter(macro => macro.actor === candidateSeat).length, 9);
  const own = dice.filter(macro => macro.actor === candidateSeat), selected = new Map();
  for (const round of [1, 2, 3]) {
    const first = own.find(macro => macro.round === round); assert.ok(first);
    selected.set(first.id, [`round-${round}-first`]);
  }
  const last = own.at(-1);
  selected.set(last.id, [...(selected.get(last.id) ?? []), 'last-public']);
  for (const macro of dice) {
    const entries = data.execution.flatMap((execution, index) => execution.macroId === macro.id ? [{execution, decision: data.decisions[index]}] : []);
    assert.ok(entries.length, `No execution data for ${id}/${macro.id}`);
    assert.equal(entries.length, macro.calls);
    const startStep = entries[0].execution.step, start = states[startStep];
    assert.equal(start.phase, 'turn'); assert.equal(start.actor, macro.actor);
    assert.equal(start.round, macro.round); assert.equal(start.turn, macro.turn);
    const candidateControlled = macro.actor === candidateSeat;
    const ownCalls = entries.filter(entry => entry.decision.controller === arm).map(entry => decisionSummary(entry.decision));
    for (const {execution, decision} of entries) {
      assert.equal(execution.actor, decision.actor);
      assert.equal(decision.step, states[execution.step].steps);
      assert.equal(decision.round, states[execution.step].round);
      assert.equal(decision.turn, states[execution.step].turn);
      for (const run of execution.executedPrefix) assert.deepEqual(run.action, replay.actions[run.step]);
    }
    const searched = ownCalls.filter(call => call.poolCount > 0);
    for (const call of ownCalls) for (const key of ['completeWorlds', 'rollouts', 'rolloutMs', 'activeCount', 'elapsedMs']) finite(call[key], key);
    const rollouts = sum(ownCalls.map(call => call.rollouts)), rolloutMs = sum(ownCalls.map(call => call.rolloutMs));
    const firstCandidateMacroOfRound = candidateControlled && own.find(entry => entry.round === macro.round)?.id === macro.id;
    const aggregate = {sourceId: id, arm, seed, candidateSeat, macroId: macro.id, round: macro.round, turn: macro.turn,
      actor: macro.actor, controller: candidateControlled ? arm : 'legacy-1041', startStep,
      firstCandidateMacroOfRound, lastCandidateMacro: candidateControlled && macro.id === last.id,
      coreMs: macro.coreMs, wallMs: macro.wallMs, calls: macro.calls, nodes: macro.nodes,
      revealedPrefixes: macro.revealedPrefixes, budgetMs: macro.budgetMs,
      searchedCalls: searched.length, completeWorlds: sum(ownCalls.map(call => call.completeWorlds)),
      rollouts, rolloutMs, rolloutsPerRolloutSecond: rolloutMs > 0 ? rollouts * 1000 / rolloutMs : null,
      rolloutsPerMacroCoreSecond: macro.coreMs > 0 ? rollouts * 1000 / macro.coreMs : null,
      selectedBaselineWins: searched.filter(call => call.chosen?.selectionRole === 1).length,
      selectedExtraWins: searched.filter(call => call.chosen?.selectionRole === 2).length,
      selectedBaselineSlots: sum(searched.map(call => call.selectedBaselineCount)),
      selectedExtraSlots: sum(searched.map(call => call.selectedExtraCount)),
      activeCounts: searched.map(call => call.activeCount), chosenVisits: searched.map(call => call.chosen?.visits).filter(Number.isFinite),
      callsByStep: ownCalls};
    diceMacros.push(aggregate);
    if (!selected.has(macro.id)) continue;
    assert.ok(candidateControlled);
    const state = canonicalSearchState(start), visible = publicView(start);
    assert.deepEqual(referee.actions(state), referee.actions(start), 'Canonical hidden input changed public legal actions');
    assert.deepEqual(referee.scores(state), referee.scores(start), 'Canonical hidden input changed public score');
    probes.push({id: `${id}-step-${startStep}`, sourceId: id, arm, seed, candidateSeat, kinds: selected.get(macro.id),
      step: startStep, stateStep: start.steps, macroId: macro.id, round: start.round, turn: start.turn,
      actor: start.actor, phase: start.phase, legalActions: referee.actions(start).length,
      sourceStateSha256: sha(json(start)), stateSha256: sha(json(state)), publicStateSha256: sha(json(visible)),
      state, publicState: visible, oldPaired: decisionSummary(entries[0].decision), oldMacro: aggregate});
  }
  console.log(JSON.stringify({sourceId: id, cppReplayTransitions: replay.actions.length, positions: [...selected.keys()].length, score7Verified: true}));
}
assert.equal(sources.length, 20); assert.equal(diceMacros.length, 360); assert.equal(probes.length, 80);
assert.equal(new Set(probes.map(probe => `${probe.sourceId}:${probe.step}`)).size, probes.length);

const manifest = {schemaVersion: 1,
  purpose: 'Score-independent fixed public dice-action positions for search-mechanism diagnosis; no playing-strength evidence is produced.',
  selection: 'Include all 20 archived paired games: both arms, seeds 6500000–6500004, candidate seats 0 and 1. In each game select the candidate first complete dice-action start in each of rounds 1, 2 and 3, plus the candidate last complete dice-action start of the game; deduplicate by source and replay step. Selection reads only macro ordering, round, actor and step; scores, winners, margins, model values and AI disagreement do not enter selection.',
  hiddenInformation: 'state is a complete C++-bridge Game object, with rng replaced by 1 and each hidden deck sorted by card.id. This retains the unordered remaining card set needed by C++ sampleHidden and never exposes the actual future order. publicState removes rng and decks, retaining only deckCounts. sourceStateSha256 authenticates the original C++ replay state without serializing its true hidden order. Analysis and reports must use publicState or search diagnostics, never serialized canonical deck order as a feature.',
  referee: {...ref(refereePath, refereeBytes), implementation: 'Unmodified frozen C++ 1041 rules, transitions, legality and seven-component scoring'},
  preparer: ref(scriptPath), archiveRoot: relative(output, archiveRoot),
  scoreLabels: labels, sourceCount: sources.length, positionCount: probes.length,
  cppReplayTransitions: replayTransitions, sources, probes};
const manifestPath = resolve(output, 'position-manifest.json'), manifestText = JSON.stringify(manifest, null, 2) + '\n';
if (existsSync(manifestPath)) assert.equal(readFileSync(manifestPath, 'utf8'), manifestText, 'Refuse to alter frozen gap positions');
else writeFileSync(manifestPath, manifestText);

function aggregateRows(rows) {
  const searched = rows.flatMap(row => row.callsByStep).filter(call => call.poolCount > 0);
  const rolloutMs = sum(rows.map(row => row.rolloutMs)), rollouts = sum(rows.map(row => row.rollouts));
  const macroCoreMs = sum(rows.map(row => row.coreMs));
  return {macros: rows.length, searchedCalls: searched.length,
    completeWorldsPerMacro: stats(rows.map(row => row.completeWorlds)),
    terminalRolloutsPerMacro: stats(rows.map(row => row.rollouts)),
    rolloutsPerRolloutSecond: rolloutMs > 0 ? rollouts * 1000 / rolloutMs : null,
    rolloutsPerMacroCoreSecond: macroCoreMs > 0 ? rollouts * 1000 / macroCoreMs : null,
    macroRolloutsPerRolloutSecond: stats(rows.map(row => row.rolloutsPerRolloutSecond).filter(Number.isFinite)),
    completeWorldsPerSearchedCall: stats(searched.map(call => call.completeWorlds)),
    activeCountPerSearchedCall: stats(searched.map(call => call.activeCount)),
    selectedCountPerSearchedCall: stats(searched.map(call => call.selectedCount)),
    selectedBaselineWins: sum(rows.map(row => row.selectedBaselineWins)), selectedExtraWins: sum(rows.map(row => row.selectedExtraWins)),
    selectedBaselineSlots: sum(rows.map(row => row.selectedBaselineSlots)), selectedExtraSlots: sum(rows.map(row => row.selectedExtraSlots)),
    chosenVisits: stats(searched.map(call => call.chosen?.visits).filter(Number.isFinite)),
    chosenBaselineVisits: stats(searched.filter(call => call.chosen?.selectionRole === 1).map(call => call.chosen.visits)),
    chosenExtraVisits: stats(searched.filter(call => call.chosen?.selectionRole === 2).map(call => call.chosen.visits)),
    coreMsPerMacro: stats(rows.map(row => row.coreMs)), wallMsPerMacro: stats(rows.map(row => row.wallMs)),
    generationMs: sum(searched.map(call => call.generationMs)), inferenceMs: sum(searched.map(call => call.inferenceMs)), rolloutMs,
    generationTruncatedCalls: searched.filter(call => !call.generationComplete).length,
    selectedFirstCallRole: {baseline: rows.filter(row => row.callsByStep[0]?.chosen?.selectionRole === 1).length,
      extra: rows.filter(row => row.callsByStep[0]?.chosen?.selectionRole === 2).length,
      none: rows.filter(row => !row.callsByStep[0]?.chosen).length}};
}
const analysis = {schemaVersion: 1, purpose: 'Read-only diagnostics of all 20 completed games, aggregated by complete dice macro.',
  manifest: {path: 'position-manifest.json', sha256: sha(manifestText)}, refereeSha256,
  scoreLabels: labels, sourceGames: sources.length, cppReplayTransitions: replayTransitions, selectedPositions: probes.length,
  accounting: 'One macro is one complete dice action and all linked resource/payment/reward choices. completeWorlds and rollouts are summed across actual searches within that macro. rolloutsPerRolloutSecond uses terminal rollout time; rolloutsPerMacroCoreSecond includes candidate generation and inference. Chosen role/visit summaries count searched calls; selectedFirstCallRole separately counts one initial decision per macro. Legacy entries have no paired rollout diagnostics and are excluded from paired operational aggregates.',
  hiddenInformation: 'No actual hidden deck order or future RNG is present in this analysis. No score or search outcome selected any position.',
  sources, arms: arms.map(arm => {
    const rows = diceMacros.filter(row => row.arm === arm && row.controller === arm);
    return {arm, games: sources.filter(source => source.arm === arm).length,
      allCandidateDice: aggregateRows(rows),
      firstCandidateMacroOfRound: aggregateRows(rows.filter(row => row.firstCandidateMacroOfRound)),
      lastCandidateMacro: aggregateRows(rows.filter(row => row.lastCandidateMacro)),
      rounds: [1, 2, 3].map(round => ({round, allCandidateDice: aggregateRows(rows.filter(row => row.round === round)),
        firstCandidateMacroOfRound: aggregateRows(rows.filter(row => row.round === round && row.firstCandidateMacroOfRound))})),
      componentMeanMargins: Object.fromEntries(labels.map((label, index) => [label,
        mean(sources.filter(source => source.arm === arm).map(source => source.score7[source.candidateSeat][index] - source.score7[1 - source.candidateSeat][index]))]))};
  }), diceMacros};
writeFileSync(resolve(output, 'archive-analysis.json'), JSON.stringify(analysis, null, 2) + '\n');
console.log(JSON.stringify({prepared: true, sourceGames: sources.length, positions: probes.length, completeDiceMacros: diceMacros.length,
  cppReplayTransitions: replayTransitions, manifestSha256: sha(manifestText), output,
  arms: analysis.arms.map(arm => ({arm: arm.arm, ...arm.allCandidateDice}))}));
