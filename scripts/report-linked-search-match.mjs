import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { formatAction } from '../src/game/action-labels.ts';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { renderMonitor } from './monitor-linked-search.mjs';

const root = resolve(process.argv[2]);
const read = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
const protocol = read('protocol.json');
const longMatch = protocol.longMatch === true;
const treeValue = protocol.treeValue === true;
const triple = protocol.triple === true;
const contrast = protocol.contrast === true;
const robust = protocol.robust === true;
const chain = protocol.chain === true;
const stockValue = protocol.stockValue === true;
const zeroEarlyStock = protocol.zeroEarlyStock === true;
const pooledStock = protocol.pooledStock === true;
const advanceCheck = protocol.advanceCheck === true;
const adaptiveReview = protocol.adaptiveReview === true;
const openingPick = protocol.openingPick === true;
const baselineDuel = protocol.baselineDuel === true;
const draftAudit = openingPick || baselineDuel;
assert(!baselineDuel || (adaptiveReview && !openingPick));
assert(!openingPick || adaptiveReview);
assert(!adaptiveReview || advanceCheck);
assert(!advanceCheck || (pooledStock && (protocol.budgets.after === 5000 || (baselineDuel && protocol.budgets.after === 10000))));
assert(!pooledStock || (stockValue && !zeroEarlyStock));
assert(!zeroEarlyStock || stockValue);
assert(!stockValue || (chain && protocol.stockScale === .8));
const tripleLabel = adaptiveReview ? '动态复评版' : advanceCheck ? '提前推进版' : pooledStock ? '未来收益合并版' : zeroEarlyStock ? '前两轮资源零估值版' : stockValue ? '资源重估版' : chain ? '链路三动版' : robust ? '稳健三动版' : contrast ? '衔接改进版' : '三动版';
const chainNames = {
  extraChains: '新增完整链候选数', reconsidered: '参加复查的行动链数', rescueBatches: '复查批数',
  rescued: '复查后重返短名单的行动链数', validationCuts: '复验中淘汰的行动链数',
  finalActive: '复验结束时剩余的行动链数', rescuedWin: '重返短名单后胜出次数', chainWin: '新增链胜出次数',
};
const robustNames = {
  replyTests: '复验对手首动次数', alternativeReplies: '偏离预计最强应手次数',
  distinctReplies: '不同对手首动数之和', distinctDice: '不同应手骰数之和',
  adaptiveFollows: '对手应手后己方首个续着次数', riskAdjusted: '考虑不同应手下的下行风险后改选次数',
  trainedReplies: '已有探索记录的对手首动次数', thirdOrLater: '测试第三种及以后应手次数',
};
const contrastNames = {
  diverseFinals: '派人或晋升与其他走法同批验证次数',
  crossRoundComparisons: '跨轮多方案比较次数', crossRoundChanges: '跨轮选择其他方案次数',
  pureIncumbent: '初筛首选纯拿次数', pureVsMain: '初筛纯拿与派人或晋升同批验证次数',
  pureToMain: '纯拿改选派人或晋升次数', mainToPure: '派人或晋升改选纯拿次数', pureSelected: '复评选中纯拿次数',
};
const tripleNames = {
  trainingBatches: '探索批数', deepBatches: '探索加深批数', thirdBranches: '己方第三动分支数',
  validationBatches: '独立验证批数', alternateBatches: '验证中切换对手应手的批数', changedByValidation: '验证改选次数',
  knownContinuations: '验证中沿用已探索续着的次数', validatedRoots: '入围验证的行动链数',
  ...(contrast && contrastNames),
  ...(robust && robustNames),
  ...(chain && chainNames),
  ...(advanceCheck && {
    stockProbe: '纯拿路线检查次数', goals: '下一动目标数', matched: '找到目标提前走法次数',
    added: '新增提前走法次数', protected: '保留推进进入复验次数', replyPairs: '同情景双应手复验批数',
    differentLanding: '改用不同落点的应手次数', protectedWin: '保留推进方案胜出次数',
  }),
};
const tripleFields = Object.keys(tripleNames);
assert(!contrast || triple);
assert(!robust || (triple && !contrast));
assert(!chain || (triple && !contrast && !robust));
assert(!triple || longMatch);
const compareReviews = longMatch || treeValue;
const roles = ['after', 'before'];
const { components, resources, completeDieBudgetMs: budget } = protocol;
const budgets = longMatch ? protocol.budgets : { after: budget, before: budget };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
if (longMatch) {
  assert(!treeValue);
  assert.equal(budget, null);
  assert([5000, 15000].includes(budgets.after) || (pooledStock && budgets.after === 10000));
  assert([5000, 8000, 15000].includes(budgets.before));
  assert(['normal', 'hard'].includes(protocol.difficulties.before));
  assert.equal(protocol.config.difficulty, protocol.difficulties.before);
  assert(['normal', 'hard'].includes(protocol.difficulties.after));
  assert.equal(protocol.versions.length, 2);
  assert(protocol.versions.every(name => typeof name === 'string' && name.trim()));
  assert.equal(typeof protocol.method, 'string');
  // Verify the frozen matchup before truncating a snapshot to its first N games.
  const bytes = readFileSync(join(root, 'long-build.json'));
  assert.equal(digest(bytes), protocol.longBuildHash);
  const build = JSON.parse(bytes.toString('utf8'));
  assert.equal(build.triple === true, triple);
  assert.equal(build.contrast === true, contrast);
  assert.equal(build.robust === true, robust);
  assert.equal(build.chain === true, chain);
  assert.equal(build.stockValue === true, stockValue);
  assert.equal(build.advanceCheck === true, advanceCheck);
  assert.equal(build.adaptiveReview === true, adaptiveReview);
  assert.equal(build.openingPick === true, openingPick);
  assert.equal(build.baselineDuel === true, baselineDuel);
  assert.equal(build.pooledStock === true, pooledStock);
  assert.equal(build.zeroEarlyStock === true, zeroEarlyStock);
  if (stockValue) assert.equal(build.stockScale,protocol.stockScale);
  if (triple) {
    assert.deepEqual(protocol.tripleFields, tripleFields);
    const extended = pooledStock && budgets.after === 10000;
    if (baselineDuel) {
      assert.deepEqual(protocol.versions,['老基线 5647a6f · 5 秒',extended?'新基线 · 10 秒':'新基线 · 5 秒']);
      assert.equal(protocol.baselineId,build.baselineId);
      assert.equal(protocol.dieEngine,protocol.hashes.die);
      if(extended){
        assert.equal(digest(readFileSync(join(root,'paired-5s.json'))),build.pairedSha256);
        assert.equal(protocol.pairedSha256,build.pairedSha256);
        assert.equal(protocol.draftBudgetMs,5000);
        assert.equal(protocol.hashes.after,build.originalBuilds.after.wasmSha256);
        assert.equal(protocol.hashes.before,build.originalBuilds.before.wasmSha256);
      }
      assert.equal(protocol.hashes.before,'898039d0d486091735895c72e5e45a0ce0d13353f9bbb690aeecc850608137f4');
      assert.equal(build.builds.die.wasmSha256,protocol.hashes.die);
      assert.equal(build.builds.die.sourceSha256,digest(readFileSync(join(root,'die.cpp'))));
    } else if (openingPick) {
      assert.deepEqual(protocol.versions,['原选牌 5 秒','联动选牌 5 秒']);
      assert.equal(protocol.dieEngine,protocol.hashes.before);
      assert.equal(protocol.dieEngine,'668bc45c373dd73e80e2d3193473597790f8ac6e50ec6cc41391444d61952617');
    } else assert.deepEqual(protocol.versions, ['初始基线 5 秒', tripleLabel + (extended ? ' 10 秒' : ' 5 秒')]);
    assert.deepEqual(budgets, { before: 5000, after: extended ? 10000 : 5000 });
    assert.deepEqual(protocol.difficulties, { before: 'normal', after: 'normal' });
  }
  assert.deepEqual(build.versions, protocol.versions);
  assert.equal(build.method, protocol.method);
  assert.equal(protocol.candidate, protocol.versions[1]);
  assert.deepEqual(build.budgets, budgets);
  assert.deepEqual(build.difficulties, protocol.difficulties);
  assert.deepEqual(build.seeds.slice(0, protocol.seeds.length), protocol.seeds);
  for (const role of roles) {
    assert.equal(build.builds[role].sourceSha256, digest(readFileSync(join(root, role + '.cpp'))));
    assert.equal(build.builds[role].wasmSha256, protocol.hashes[role]);
  }
} else {
  assert.equal(budget, 5000);
  assert.equal(protocol.config.difficulty, treeValue ? 'hard' : 'normal');
}
const planned = protocol.games.length;
const snapshot = process.argv[3] === '--through';
assert(process.argv.length === 3 || (snapshot && process.argv.length === 5));
const through = snapshot ? Number(process.argv[4]) : planned;
assert(through >= 10 && through <= planned && through % 10 === 0 && [10, 100].includes(planned));
const out = snapshot ? join(root, 'through-' + through) : root;
const relative = snapshot ? '../' : '';
if (snapshot) {
  // Only take complete, pre-ordered batches. Never split a seed across reports.
  protocol.games = protocol.games.filter(g => g.id <= through);
  protocol.seeds = protocol.seeds.slice(0, through / 2);
  assert.equal(protocol.games.length, through);
  mkdirSync(out, {recursive:true});
}
const write = (file, value) => writeFileSync(join(out, file), value);
// Protocol versions are stored baseline first. Report columns and all margins
// consistently show the candidate first, independent of the seat assignment.
const names = longMatch ? { after: protocol.versions[1], before: protocol.versions[0] }
  : treeValue ? { after: '估值版', before: '进阶基线' } : { after: '衔接版', before: '基线版' };
const title = longMatch ? names.after + ' 对 ' + names.before
  : treeValue ? '估值版对进阶基线' : '两动衔接与应手搜索';
const labels = compareReviews ? names.after + ' / ' + names.before : '衔接 / 基线';
const resourceNames = ['粮食', '铁', '珍珠母', '钱币', '印章'];
const sum = values => values.reduce((s, v) => s + v, 0);
const mean = values => sum(values) / values.length;
const count = (rows, test) => rows.filter(test).length;
function verifyTriple(d) {
  const t = d.triple;
  for (const key of tripleFields) assert(Number.isSafeInteger(t[key]) && t[key] >= 0, key);
  assert(t.deepBatches <= t.trainingBatches);
  assert.equal(t.trainingBatches + t.validationBatches, d.linkedWorlds);
  assert(t.alternateBatches <= t.validationBatches);
  assert([0, 1].includes(t.changedByValidation));
  assert((contrast || chain ? [0, 2, 3, 4] : [0, 2]).includes(t.validatedRoots));
  if (chain) {
    assert(t.rescuedWin <= 1 && t.chainWin <= 1);
    assert(t.finalActive <= t.validatedRoots);
    if (advanceCheck) {
      assert(t.protectedWin <= t.protected && t.protected <= t.stockProbe);
      assert(t.added <= t.matched && t.matched <= t.stockProbe);
      assert(t.replyPairs <= Math.max(0, t.validationBatches - (adaptiveReview ? 3 : 0)));
    }
  }
  if (robust) {
    assert(t.riskAdjusted <= 1);
    assert(t.distinctDice <= t.distinctReplies && t.distinctReplies <= t.replyTests);
    assert(t.thirdOrLater <= t.alternativeReplies && t.alternativeReplies <= t.replyTests);
  }
  if (contrast) {
    for (const key of ['diverseFinals', 'pureIncumbent', 'pureVsMain', 'pureToMain', 'mainToPure', 'pureSelected'])
      assert(t[key] <= 1, key);
    assert(t.crossRoundChanges <= t.crossRoundComparisons);
  }
}
function sumTriple(records) {
  return Object.fromEntries(tripleFields.map(key => [key, sum(records.map(t => t[key]))]));
}
const median = values => {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
};

const pairCount = protocol.seeds.length;
const gameCount = protocol.games.length;
const turnsPerRole = gameCount * 9;
const batchSize = 10;
assert.equal(pairCount, through / 2);
assert.equal(new Set(protocol.seeds).size, pairCount);
assert.equal(gameCount, 2 * pairCount);
assert.equal(new Set(protocol.games.map(g => g.id)).size, gameCount);
assert.deepEqual(resources, ['food', 'iron', 'pearl', 'coin', 'seal']);
assert.equal(components.length, 7);
const cores = {};
for (const role of (baselineDuel ? [...roles,'die'] : roles)) {
  const bytes = readFileSync(join(root, role + '.wasm'));
  assert.equal(digest(bytes), protocol.hashes[role]);
  cores[role] = await instantiateCore(bytes);
}

function verifyGame(game, save) {
  assert.deepEqual(save.config, { ...protocol.config, seed: game.seed });
  assert.equal(save.rulesVersion, 2);
  assert.equal(save.version, 1);
  assert.equal(game.actionsVerified, save.actions.length);
  assert.equal(count(save.actions, a => a.type === 'place'), 18);
  assert.equal(count(save.actions, a => a.type === 'draft'), 2);
  const states = [newGame(save.config)];
  for (const action of save.actions) {
    const state = states.at(-1);
    const legal = cores.before.actions(state);
    assert.deepEqual(legal, cores.after.actions(state));
    assert(legal.some(a => isDeepStrictEqual(a, action)));
    const next = cores.before.advance(state, action);
    assert.deepEqual(next, cores.after.advance(state, action));
    if(baselineDuel){
      assert.deepEqual(legal,cores.die.actions(state));
      assert.deepEqual(next,cores.die.advance(state,action));
    }
    states.push(next);
  }
  const end = states.at(-1);
  assert.equal(end.phase, 'over');
  for (const core of Object.values(cores)) assert.deepEqual(core.scores(end), game.scores);
  assert.deepEqual(game.scores.map(sum), game.totals);
  const [left, right] = game.totals;
  assert.equal(game.winner, left === right ? end.order[0] : Number(right > left));
  return states;
}

// Keep the original die, placement and costs. Remove only positive net gains,
// then follow the recorded continuation while every other state field agrees.
function withoutStock(state, seat) {
  const { log, players, ...rest } = state;
  const player = { ...players[seat] };
  for (const key of resources) delete player[key];
  return { ...rest, players: players.map((p, i) => i === seat ? player : p) };
}

function checkDependency(m, nextMove, states, actions) {
  if (!m.net.some(n => n > 0)) return { status: '无净增' };
  let state = structuredClone(states[m.endStep]);
  resources.forEach((key, i) => { state.players[m.seat][key] -= Math.max(0, m.net[i]); });
  for (let step = m.endStep; step < actions.length; step++) {
    const action = actions[step];
    if (!cores.before.actions(state).some(a => isDeepStrictEqual(a, action))) {
      return {
        status: '后续受阻', step, label: formatAction(states[step], action).label,
        byNext: !!nextMove && step < nextMove.endStep,
      };
    }
    state = cores.before.advance(state, action);
    if (!isDeepStrictEqual(withoutStock(state, m.seat), withoutStock(states[step + 1], m.seat))) {
      return { status: '其他状态改变', step };
    }
  }
  const equalScores = isDeepStrictEqual(cores.before.scores(state), cores.before.scores(states.at(-1)));
  return { status: equalScores ? '七项同分' : '终分改变' };
}

const draftReport = draftAudit ? await import('./linked-opening-report.mjs') : null;
const picks = [];
const games = [];
const moves = [];
const players = [];
const reviews = { after: [], before: [] };
function deployed(move) {
  return sum([0, 2, 3].map(k => move.end.personnel[k] - move.start.personnel[k]));
}
for (const task of [...protocol.games].sort((a, b) => a.id - b.id)) {
  const game = read('games/game-' + task.id + '.json');
  const { id, seed, candidateSeat, replayPath } = game;
  assert.deepEqual({ id, seed, candidateSeat }, task);
  assert.deepEqual(game.hashes, protocol.hashes);
  assert.equal(replayPath, 'replays/game-' + id + '.json');
  const save = read(replayPath);
  const states = verifyGame(game, save);
  if (draftAudit) picks.push(...draftReport.openingRows(game,states));
  const decisions = new Map(game.decisions.map(d => [d.step, d]));
  assert.equal(decisions.size, game.decisions.length);
  if (longMatch) {
    // Replay has one config. Difficulty is an input to each player's search,
    // including the draft and garden rewards outside the nine die actions.
    for (const [step, action] of save.actions.entries()) {
      if (action.type === 'next') continue;
      const d = decisions.get(step);
      const role = states[step].actor === candidateSeat ? 'after' : 'before';
      assert.equal(d.version, role);
      assert.equal(d.seat, states[step].actor);
      assert.equal(d.searchDifficulty, protocol.difficulties[role]);
      if (draftAudit) {
        const useDie=role==='after' && step>=game.moves[0].firstStep;
        assert.equal(d.engineHash,useDie ? protocol.dieEngine : protocol.hashes[role]);
        if (action.type==='draft' && role==='after') {
          assert.equal(d.draft.pickIndex,action.index);
          assert.equal(d.draft.cards,states[step].starts.length);
          assert.equal(d.draft.responses,states[step].draftOrder.length===2 ? 2 : 1);
          assert(d.draft.screen>0 && d.draft.finalists>=d.draft.cards);
        }
      }
      assert.equal(d.diagnostics.treeEvaluations ?? 0, 0);
      if (triple && role === 'after') verifyTriple(d.diagnostics);
      else assert.equal(d.diagnostics.triple, undefined);
      assert.deepEqual(d.action, action);
    }
  }
  const entries = [];
  for (const role of roles) {
    const seat = role === 'after' ? candidateSeat : 1 - candidateSeat;
    const mine = game.moves.filter(m => m.seat === seat);
    assert.equal(mine.length, 9);
    let streak = 0, longest = 0, runs = 0, pureStreak = 0, longestPure = 0;
    for (const [i, move] of mine.entries()) {
      const { firstStep, endStep } = move;
      assert.equal(move.version, role);
      const start = states[firstStep], end = states[endStep];
      assert.equal(start.phase, 'turn');
      assert.equal(start.round, move.round);
      assert.equal(start.turn, move.turn);
      assert(end.turn !== start.turn || end.phase === 'over' || end.phase === 'round');
      if (compareReviews) {
        for (const core of Object.values(cores)) assert.equal(move.projection, sum(core.scores(end)[seat]));
      }
      const calls = [];
      let spent = 0;
      let maxReportedBudget = 0;
      let lastRemaining = Infinity;
      for (let step = firstStep; step < endStep; step++) {
        const d = decisions.get(step);
        assert.equal(d.version, role);
        assert.equal(d.seat, seat);
        assert.deepEqual(d.action, save.actions[step]);
        assert(Number.isFinite(d.elapsedMs) && d.elapsedMs >= 0);
        const { allowanceMs, remainingMs } = d.diagnostics;
        assert(allowanceMs >= 0 && allowanceMs <= remainingMs && remainingMs <= budgets[role]);
        if (longMatch && step === firstStep && d.diagnostics.candidates > 1) {
          assert.equal(remainingMs, budgets[role]);
          assert.equal(allowanceMs, budgets[role] - 600);
        }
        if (allowanceMs > 0) {
          // A cached or forced action reports zero and consumes no new allowance.
          if (longMatch) assert(remainingMs < lastRemaining, 'Renewed budget within one die action');
          lastRemaining = remainingMs;
          maxReportedBudget = Math.max(maxReportedBudget, spent + remainingMs);
        }
        spent += d.elapsedMs;
        calls.push(d);
      }
      assert(Math.abs(spent - move.coreMs) < 0.001);
      let treeEvaluations = 0;
      for (const call of calls) {
        const d = call.diagnostics;
        const evaluations = d.treeEvaluations ?? 0;
        assert(Number.isSafeInteger(evaluations) && evaluations >= 0);
        if (!treeValue || role === 'before') assert.equal(evaluations, 0);
        treeEvaluations += evaluations;
        if (longMatch && d.linkedCandidates !== undefined) {
          for (const n of [d.linkedCandidates, d.linkedWorlds, d.replyBranches, d.followBranches]) {
            assert(Number.isSafeInteger(n) && n >= 0);
          }
          assert(!d.linkedChanged || d.linkedWorlds >= 3);
        }
        if (!d.linkedCandidates) continue;
        if (!compareReviews) assert.equal(role, 'after');
        assert([0, 1].includes(d.linkedChanged));
        assert(!d.linkedChanged || d.linkedWorlds > 0);
        reviews[role].push({ game: id, number: i + 1, step: call.step, initial: call.step === firstStep,
          linkedCandidates: d.linkedCandidates, linkedWorlds: d.linkedWorlds, linkedChanged: d.linkedChanged,
          replyBranches: d.replyBranches, followBranches: d.followBranches });
      }
      const a = start.players[seat], b = end.players[seat];
      const main = b.gardeners.length > a.gardeners.length || b.warriors.length > a.warriors.length ||
        b.courtiers.length > a.courtiers.length || b.courtiers.some((c, k) => c.floor > a.courtiers[k].floor);
      const other = b.point > a.point || b.influence > a.influence || b.card.id !== a.card.id ||
        b.lanterns.length > a.lanterns.length || !isDeepStrictEqual(start.daimyo.taken, end.daimyo.taken);
      const gain = states.slice(firstStep, endStep).some((s, j) =>
        resources.some(key => states[firstStep + j + 1].players[seat][key] > s.players[seat][key]));
      assert.equal(main, move.main);
      assert.equal(!main && !other && gain, move.resource);
      const position = {
        id, seed, role, ...move, number: i + 1, net: resources.map(key => b[key] - a[key]),
        opening: calls[0].diagnostics, maxReportedBudget, treeEvaluations,
        ...(triple && role === 'after' && { triple: sumTriple(calls.map(c => c.diagnostics.triple)) }),
        replans: count(calls, d => d.diagnostics.replanning),
        cacheHits: count(calls.slice(1), d => d.diagnostics.cacheHit),
        followupCalls: calls.length - 1,
      };
      if (move.resource) {
        position.nextMain = mine[i + 1]?.main ?? null;
        position.nextDeployed = mine[i + 1] ? deployed(mine[i + 1]) : null;
        position.nextPersonnel = mine[i + 1] ? personnelChange(mine[i + 1]) : '无下一动';
        position.dependency = checkDependency(position, mine[i + 1], states, save.actions);
      }
      streak = main ? 0 : streak + 1;
      pureStreak = move.resource ? pureStreak + 1 : 0;
      longestPure = Math.max(longestPure, pureStreak);
      if (streak === 2) runs++;
      longest = Math.max(longest, streak);
      moves.push(position);
    }
    const entry = {
      id, seed, role, seat, scores: game.scores[seat], total: game.totals[seat],
      win: game.winner === seat, replayPath, main: count(mine, m => m.main),
      pure: count(mine, m => m.resource), runs, longest, longestPure,
      placed: sum(mine.map(deployed)), multi: count(mine, m => deployed(m) >= 2),
      adjacentPure: count(mine.slice(1).map((m, j) => m.resource && mine[j].resource), Boolean),
    };
    entries.push(entry);
    players.push(entry);
  }
  games.push({ id, seed, candidateSeat, entries, margin: entries[0].total - entries[1].total,
    transitions: save.actions.length, replayPath });
}

const pairs = protocol.seeds.map(seed => {
  const pair = games.filter(g => g.seed === seed).sort((a, b) => a.candidateSeat - b.candidateSeat);
  assert.deepEqual(pair.map(g => g.candidateSeat), [0, 1]);
  const margins = pair.map(g => g.margin);
  return { seed, games: pair.map(g => g.id), margins, meanMargin: mean(margins) };
});
const meanMargin = mean(pairs.map(p => p.meanMargin));
// Treat the swapped games as a single observation. Use the 97.5th percentile of Student t.
const degreesOfFreedom = pairCount - 1;
const tCritical = { 4: 2.776445105, 9: 2.262157163, 14: 2.144786688, 19: 2.093024054,
  24: 2.063898562, 29: 2.045229642, 34: 2.032244509, 39: 2.022690920, 44: 2.015367574,
  49: 2.00957523449 }[degreesOfFreedom];
const standardError = Math.sqrt(sum(pairs.map(p => (p.meanMargin - meanMargin) ** 2)) /
  (pairCount * degreesOfFreedom));
const radius = tCritical * standardError;
const interval = [meanMargin - radius, meanMargin + radius];
function compareBaselineClocks() {
  const prior=read('paired-5s.json');
  assert.equal(prior.length,planned);
  const rows=games.map(g=>{
    const p=prior[g.id-1];
    assert.deepEqual([p.id,p.seed,p.seat],[g.id,g.seed,g.candidateSeat]);
    const now=g.entries[0];
    return {id:g.id,seed:g.seed,seat:p.seat,win5:p.won,win10:now.win,
      net5:p.margin,net10:g.margin,change:g.margin-p.margin,pure5:p.pure,pure10:now.pure};
  });
  const deltas=protocol.seeds.map(seed=>{
    const pair=rows.filter(x=>x.seed===seed);
    assert.deepEqual(pair.map(x=>x.seat),[0,1]);
    return mean(pair.map(x=>x.change));
  });
  const diff=mean(deltas);
  const half=tCritical*Math.sqrt(sum(deltas.map(d=>(d-diff)**2))/(pairCount*degreesOfFreedom));
  return {rows,change:diff,interval:[diff-half,diff+half],net5:mean(rows.map(x=>x.net5)),
    wins5:count(rows,x=>x.win5),wins10:count(rows,x=>x.win10),
    gained:count(rows,x=>!x.win5 && x.win10),lost:count(rows,x=>x.win5 && !x.win10),
    pure5:sum(rows.map(x=>x.pure5)),pure10:sum(rows.map(x=>x.pure10))};
}
const clockComparison=baselineDuel && budgets.after===10000 ? compareBaselineClocks() : null;
const batches = Array.from({ length: gameCount / batchSize }, (_, index) => {
  const group = games.slice(index * batchSize, (index + 1) * batchSize);
  const wins = count(group, g => g.entries[0].win);
  const net = sum(group.map(g => g.margin));
  return {
    number: index + 1, first: group[0].id, last: group.at(-1).id,
    wins, losses: group.length - wins, net, meanMargin: net / group.length,
  };
});
const largest = games.reduce((a, b) => Math.abs(a.margin) >= Math.abs(b.margin) ? a : b);
const net = sum(games.map(g => g.margin));
const sensitivity = {
  net, largestGame: largest.id, largestMargin: largest.margin, remainingNet: net - largest.margin,
  favorablePairs: count(pairs, p => p.meanMargin > 0),
  medianMargin: median(games.map(g => g.margin)),
  ties: count(games, g => g.margin === 0),
  tiesWon: count(games, g => g.margin === 0 && g.entries[0].win),
};

// Use one observation per seed for each paired difference. The two seats of
// the same setup can be highly correlated, especially for deployment counts.
const balance = pairs.map(p => {
  const group = games.filter(g => g.seed === p.seed);
  return { wins: count(group, g => g.entries[0].win), group };
});
const seatResults = [0,1].map(seat => {
  const group = games.filter(g => g.candidateSeat === seat);
  return { seat, wins: count(group, g => g.entries[0].win), meanMargin: mean(group.map(g => g.margin)) };
});
const pairWins = [0,1,2].map(n => count(balance, p => p.wins === n));
function compareMetric(name, get) {
  const averages = [0, 1].map(i => mean(games.map(g => get(g.entries[i]))));
  const diffs = balance.map(p => mean(p.group.map(g => get(g.entries[0]) - get(g.entries[1]))));
  const difference = mean(diffs);
  const halfWidth = tCritical * Math.sqrt(sum(diffs.map(d => (d - difference) ** 2)) /
    (pairCount * degreesOfFreedom));
  return { name, averages, difference, interval: [difference - halfWidth, difference + halfWidth] };
}
const comparisons = [
  compareMetric('终局得分', p => p.total),
  ...components.map((label, j) => compareMetric(label, p => p.scores[j])),
  compareMetric('纯资源行动次数', p => p.pure),
  compareMetric('相邻两动都纯拿资源的次数', p => p.adjacentPure),
  compareMetric('派人或晋升的行动次数', p => p.main),
  compareMetric('骰子行动中新派出的人数', p => p.placed),
  compareMetric('一动派出至少两人的次数', p => p.multi),
];

function personnelChange(move) {
  const [court, floors, warriors, gardeners] = move.end.personnel.map((n, i) => n - move.start.personnel[i]);
  return [court && '家臣 +' + court, floors && '家臣共升 ' + floors + ' 层',
    warriors && '武士 +' + warriors, gardeners && '园丁 +' + gardeners].filter(Boolean).join('、') || '未派人或晋升';
}

function summarize(role) {
  const results = players.filter(p => p.role === role);
  const turns = moves.filter(m => m.role === role);
  const pure = turns.filter(m => m.resource);
  const timing = turns.map(m => m.coreMs).sort((a, b) => a - b);
  assert.equal(turns.length, turnsPerRole);
  const perRound = [1, 2, 3].map(round => {
    const subset = turns.filter(m => m.round === round);
    assert.equal(subset.length, turnsPerRole / 3);
    return { round, pure: count(subset, m => m.resource), main: count(subset, m => m.main),
      medianWorlds: median(subset.map(m => m.opening.worlds)),
      medianActive: median(subset.map(m => m.opening.active)) };
  });
  return {
    role, wins: count(results, p => p.win), meanScore: mean(results.map(p => p.total)),
    meanItems: components.map((_, i) => mean(results.map(p => p.scores[i]))),
    pure: pure.length, main: count(turns, m => m.main), perRound,
    consecutivePure: count(results, p => p.longestPure >= 2),
    longestPure: Math.max(...results.map(p => p.longestPure)),
    adjacentPure: sum(results.map(p => p.adjacentPure)),
    placed: sum(results.map(p => p.placed)), multi: sum(results.map(p => p.multi)),
    multiNext: count(pure, m => m.nextDeployed >= 2),
    placedNext: sum(pure.map(m => m.nextDeployed ?? 0)),
    runs: sum(results.map(p => p.runs)), gamesWithRuns: count(results, p => p.runs > 0),
    longest: Math.max(...results.map(p => p.longest)),
    hasNext: count(pure, m => m.nextMain !== null), nextMain: count(pure, m => m.nextMain),
    nextBlocked: count(pure, m => m.dependency.byNext),
    laterBlocked: count(pure, m => m.dependency.status === '后续受阻'),
    sameScores: count(pure, m => m.dependency.status === '七项同分'),
    legal: sum(turns.map(m => m.opening.legalActions)),
    compared: sum(turns.map(m => m.opening.comparedRoots)),
    medianCandidates: median(turns.map(m => m.opening.candidates)),
    zeroBatches: count(turns, m => m.opening.candidates > 1 && !m.opening.worlds),
    cacheHits: sum(turns.map(m => m.cacheHits)), followupCalls: sum(turns.map(m => m.followupCalls)),
    replans: sum(turns.map(m => m.replans)),
    meanMs: mean(timing), maxMs: timing.at(-1), p95Ms: timing[Math.ceil(.95 * timing.length) - 1],
    ...(longMatch && { budgetMs: budgets[role], difficulty: protocol.difficulties[role] }),
    overBudget: count(timing, n => n > budgets[role]), maxWallMs: Math.max(...turns.map(m => m.wallMs)),
    maxReportedBudget: Math.max(...turns.map(m => m.maxReportedBudget)),
  };
}

const summaries = roles.map(summarize);
const [candidate, baseline] = summaries;
function summarizeTriple(turns) {
  function aggregate(records) {
    return {
      ...sumTriple(records),
      thirdTurns: count(records, t => t.thirdBranches > 0),
      validationTurns: count(records, t => t.validationBatches > 0),
      validationChangedTurns: count(records, t => t.changedByValidation > 0),
    };
  }
  const initial = group => aggregate(group.map(m => m.opening.triple));
  return {
    ...aggregate(turns.map(m => m.triple)),
    initial: initial(turns),
    byRound: [1, 2, 3].map(round => ({ round, ...initial(turns.filter(m => m.round === round)) })),
    byMove: Array.from({length: 9}, (_, i) => ({ number: i + 1,
      ...initial(turns.filter(m => m.number === i + 1)) })),
  };
}
function summarizeReview(role) {
  const calls = reviews[role];
  const turns = moves.filter(m => m.role === role);
  return {
    ...(longMatch && {
      reported: turns.some(m => m.opening.linkedCandidates !== undefined),
      initialEligible: count(calls, r => r.initial && r.linkedWorlds >= 3),
      byMove: Array.from({ length: 9 }, (_, i) => {
        const group = turns.filter(m => m.number === i + 1);
        assert.equal(group.length, gameCount);
        return {
          number: i + 1, score: mean(group.map(m => m.projection)),
          meanSeconds: mean(group.map(m => m.coreMs)) / 1000,
          screened: median(group.map(m => m.opening.worlds)),
          reviewed: median(group.map(m => m.opening.linkedWorlds ?? 0)),
          eligible: count(group, m => m.opening.linkedWorlds >= 3),
          changed: count(group, m => m.opening.linkedChanged),
          pure: count(group, m => m.resource),
        };
      }),
    }),
    attempted: calls.length, completed: count(calls, r => r.linkedWorlds > 0),
    initialCompleted: count(calls, r => r.initial && r.linkedWorlds > 0),
    changed: count(calls, r => r.linkedChanged), initialChanged: count(calls, r => r.initial && r.linkedChanged),
    pairedWorlds: sum(calls.map(r => r.linkedWorlds)),
    replyBranches: sum(calls.map(r => r.replyBranches)), followBranches: sum(calls.map(r => r.followBranches)),
    ...(triple && role === 'after' && { triple: summarizeTriple(turns) }),
    ...(treeValue && {
      treeEvaluations: sum(turns.map(m => m.treeEvaluations)),
      initialTreeEvaluations: sum(turns.map(m => m.opening.treeEvaluations ?? 0)),
      evaluatedTurns: count(turns, m => m.treeEvaluations > 0),
    }),
    byRound: [1, 2, 3].map(round => {
      const group = turns.filter(m => m.round === round);
      return { round, completed: count(group, m => m.opening.linkedWorlds > 0),
        changed: count(group, m => m.opening.linkedChanged),
        replies: count(group, m => m.opening.replyBranches > 0),
        follows: count(group, m => m.opening.followBranches > 0),
        ...(treeValue && { initialTreeEvaluations: sum(group.map(m => m.opening.treeEvaluations ?? 0)) }) };
    }),
  };
}
// Keep the original one-sided summary shape for the normal-difficulty experiment.
const review = compareReviews ? { after: summarizeReview('after'), before: summarizeReview('before') }
  : summarizeReview('after');
const summary = {
  ...(clockComparison && {clockComparison}),
  hashes: protocol.hashes, budget, planned, summaries, batches, pairs, meanMargin, interval, sensitivity, review,
  ...(longMatch && { longMatch, names, budgets, difficulties: protocol.difficulties, method: protocol.method,
    longBuildHash: protocol.longBuildHash, verifiedProjections: moves.length }),
  ...(triple && { triple, tripleFields }),
  ...(contrast && { contrast }),
  ...(chain && { chain }),
  ...(advanceCheck && {advanceCheck}),
  ...(adaptiveReview && {adaptiveReview}),
  ...(openingPick && {openingPick,dieEngine:protocol.dieEngine}),
  ...(baselineDuel && {baselineDuel,baselineId:protocol.baselineId,dieEngine:protocol.dieEngine}),
  ...(pooledStock && {pooledStock}),
  ...(zeroEarlyStock && {zeroEarlyStock}),
  ...(stockValue && {stockValue,stockScale:protocol.stockScale}),
  ...(robust && { robust, robustForecast: protocol.robustForecast }),
  ...(treeValue && { treeValue, names, modelSha256: protocol.modelSha256, modelWeight: protocol.modelWeight,
    verifiedProjections: moves.length }),
  pairCount, degreesOfFreedom, tCritical, standardError, turnsPerRole, comparisons, pairWins, seatResults,
  gamesVerified: games.length, transitions: sum(games.map(g => g.transitions)),
  verifiedScoreComponents: players.length * components.length, games,
};

function csv(filename, columns, rows) {
  const escape = v => '"' + String(v ?? '').replaceAll('"', '""') + '"';
  write(filename, '\uFEFF' + [columns, ...rows].map(row => row.map(escape).join(',')).join('\r\n') + '\r\n');
}
const category = m => m.main ? '派人或晋升' : m.resource ? '纯拿资源' : m.other ? '其他进展' : '无进展';
const gains = m => m.net.map((v, i) => v > 0 ? resourceNames[i] + '+' + v : '').filter(Boolean).join('、');
const dependency = m => {
  const d = m.dependency;
  if (!d) return '';
  if (d.status !== '后续受阻') return d.status;
  return (d.byNext ? '下动结束前' : '更晚') + '受阻 · ' + d.label + '（步 ' + d.step + '）';
};
const header = ['局', '种子', '版本', '座位', ...components, '总分', '胜负'];
function scoreCells(p) {
  return [p.id, p.seed, names[p.role], p.seat, ...p.scores, p.total, p.win ? '胜' : '负'];
}

if (draftAudit) {
  summary.opening=draftReport.openingSummary(picks,summary);
  const pick=summary.opening.recommended;
  if (openingPick && pick && !snapshot) {
    const spec=read('long-build.json');
    const engine=role=>({cpp:role+'.cpp',wasm:role+'.wasm',...spec.builds[role]});
    const choice={
      name:pick==='after'?'动态复评版 + 联动选牌':'动态复评版 + 原选牌',
      draftAndStartingRewards:engine(pick), fromFirstDie:engine('before'),
      completeDieBudgetMs:5000,difficulty:'normal',rule:summary.opening.policy,
      evidence:{games:gameCount,pairedSeeds:pairCount,wins:candidate.wins,
        margin:meanMargin,interval,comparison:'联动选牌相对原选牌'},
      protocol:'protocol.json',report:'index.html',scores:'scores.csv',drafts:'opening.csv'
    };
    write('baseline.json', JSON.stringify(choice,null,2)+'\n');
  }
}
write('summary.json', JSON.stringify(summary, null, 2) + '\n');
csv('scores.csv', [...header, '纯资源', '派人或晋升', '连续未推进段数', '最长连续未推进', '回放'],
  players.map(p => [...scoreCells(p), p.pure, p.main, p.runs, p.longest, relative + p.replayPath]));
csv('moves.csv', ['局', '种子', '版本', '座位', '自己的第几动', '轮', '存档步', '整动类型', '库存净增', '下一动派人或晋升',
  '撤去正净增后', '核心毫秒', '墙钟毫秒', '合法首动作', '比较首动作', '候选链', '初筛情景', '复评候选', '复评情景',
  '复评改选', '对手分支', '己方后续分支', '重规划', '行动链', '新派出人数', '纯拿资源后下一动新派出人数',
  ...(treeValue ? ['首决策 CatBoost 估值次数', '整动 CatBoost 估值次数'] : []),
  ...(longMatch ? ['难度', '整动预算毫秒'] : []),
  ...(triple ? ['首决策', '整动'].flatMap(scope => tripleFields.map(key => scope + tripleNames[key])) : []),
  ...(compareReviews ? ['整动结束时己方投影分'] : [])],
  moves.map(m => [m.id, m.seed, names[m.role], m.seat, m.number, m.round, m.firstStep, category(m), gains(m), m.nextMain,
    dependency(m), m.coreMs, m.wallMs, m.opening.legalActions, m.opening.comparedRoots, m.opening.candidates, m.opening.worlds,
    m.opening.linkedCandidates, m.opening.linkedWorlds, m.opening.linkedChanged, m.opening.replyBranches, m.opening.followBranches,
    m.replans, m.labels.join(' → '), deployed(m), m.nextDeployed,
    ...(treeValue ? [m.opening.treeEvaluations ?? 0, m.treeEvaluations] : []),
    ...(longMatch ? [protocol.difficulties[m.role], budgets[m.role]] : []),
    ...(triple ? [m.opening.triple, m.triple].flatMap(record => tripleFields.map(key => record?.[key])) : []),
    ...(compareReviews ? [m.projection] : [])]));

const esc = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const signed = (n, digits = 1) => {
  const rounded = Number(n.toFixed(digits));
  return (rounded > 0 ? '+' : '') + rounded.toFixed(digits);
};
const rate = (n, total) => total ? n + ' / ' + total : '—';
const digits = gameCount === batchSize ? 1 : 2;
const batchLabel = b => `第 ${b.number} 批 · 第 ${b.first}–${b.last} 局`;
const metric = (title, value) => [title, ...summaries.map(value)];
const link = (path, text) => '<a href="' + esc(path) + '" download>' + esc(text) + '</a>';
const tr = (row, kind = '') => '<tr class="' + kind + '">' + row.map(cell => '<td>' + cell + '</td>').join('') + '</tr>';
function table(headers, rows, kind = '') {
  return '<div class="scroll"><table class="' + kind + '"><thead><tr>' +
    headers.map(h => '<th>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' +
    rows.map(row => Array.isArray(row) ? tr(row) : row).join('') + '</tbody></table></div>';
}
const difficultyNames = { normal: '标准', hard: '进阶' };
const conditions = longMatch
  ? roles.map(role => names[role] + '（' + difficultyNames[protocol.difficulties[role]] + '档，每动 ' +
      budgets[role] / 1000 + ' 秒）').join('，') + '。每次完整骰子行动内的兑换、支付及奖励共用本方预算。'
  : (treeValue ? '进阶' : '标准') + '难度，每次完整骰子行动共享 ' + budget / 1000 + ' 秒。';
const pages = [`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>姬路城 · ${title}</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;padding:36px 24px 64px;max-width:1190px;background:#f7f7f1;color:#203b35;
font:15px/1.7 system-ui,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums}
h1,h2{line-height:1.3;letter-spacing:-.02em}h1{font-size:clamp(24px,4.2vw,38px);margin:0}
h2{font-size:22px;margin:34px 0 14px}p{margin:12px 0;max-width:940px}a{color:#126956;text-underline-offset:3px}
nav{display:flex;flex-wrap:wrap;gap:6px 20px;font-size:14px}header{background:#183e37;color:#f9f9ec;padding:24px 30px;border-radius:9px}
header p{color:#e3ede6;margin-bottom:0}dl{display:flex;flex-wrap:wrap;gap:14px 42px;margin:22px 0 0}
dt{font-size:14px;color:#cfdfd8}dd{font-size:26px;font-weight:650;margin:0;line-height:1.4}small,footer{color:#536963}
.scroll{overflow-x:auto;border:1px solid #d4ded4;border-radius:7px;margin:10px 0 14px}
table{width:100%;border-collapse:collapse;font-size:14px;background:#fff;white-space:nowrap}
th,td{text-align:right;padding:7px 12px;border-bottom:1px solid #e7ece6}tr:last-child td{border:0}
th{font-weight:600;background:#dee9df}td:first-child,th:first-child{text-align:left}
.data tr:nth-child(odd),.after{background:#f0f6ed}.data td:nth-child(12){font-weight:700}
.data tr:nth-child(even){border-bottom:1px solid #b6cabb}tr:hover td{background:#fff6d8}
details{padding:12px 0;border-top:1px solid #d2dcd1}summary{cursor:pointer;font-weight:600}
details p,footer{font-size:14px}footer{margin-top:30px}ol{padding-left:24px}li{padding:5px 0}
@media(max-width:700px){body{padding:18px 12px}header{padding:20px}dd{font-size:22px}dl{gap:12px 22px}td,th{padding:7px 9px}}
</style>
<header><h1>${title}${snapshot ? ' · 前 ' + through + ' 局阶段报告' : ''}</h1>
<dl><div><dt>${names.after}胜负</dt><dd>${candidate.wins} 胜 ${baseline.wins} 负</dd></div>
<div><dt>平均净分</dt><dd>${signed(meanMargin, digits)} 分</dd></div>
<div><dt>场均得分 · ${labels}</dt><dd>${candidate.meanScore.toFixed(digits)} / ${baseline.meanScore.toFixed(digits)}</dd></div>
<div><dt>纯资源行动 · ${labels}</dt><dd>${candidate.pure} / ${baseline.pure} 次</dd></div></dl>
<p>${esc(conditions)}双方从选牌开始，${pairCount} 个种子各交换座位打 2 局。</p></header>
<p>净分按${names.after}减去${compareReviews ? names.before : '冻结基线'}计算。先对每组换座结果取平均，再按 ${pairCount} 组独立种子计算，平均净分的探索性 95% 区间为 ${signed(interval[0], 2)} 至 ${signed(interval[1], 2)} 分。${interval[0] <= 0 && interval[1] >= 0 ? '区间包含零，尚无法确认稳定的得分优势。' : '需要新种子验证结果能否复现。'}</p>
<p>换座后有 ${sensitivity.favorablePairs} 组平均净分为正。${gameCount} 局总净分 ${signed(net, 0)} 分，分差最大的是第 ${largest.id} 局（${signed(largest.margin, 0)} 分），其余 ${gameCount - 1} 局合计 ${signed(sensitivity.remainingNet, 0)} 分。以下统计包含全部 ${gameCount} 局。</p>
<p>${names.after}在 ${pairWins[2]} 组中两局全胜，${pairWins[1]} 组各赢一局，${pairWins[0]} 组两局全负。逐局净分中位数为 ${signed(sensitivity.medianMargin)} 分。${sensitivity.ties} 局同分，${names.after}按终局顺位赢下其中 ${sensitivity.tiesWon} 局。</p>
<nav><a href="live.html">监控页</a>${draftAudit ? '<a href="#opening">初始选牌</a>' : ''}<a href="#batches">分批战绩</a><a href="#scores">逐局计分及回放</a><a href="#means">分项均分与换座</a><a href="#gains">资源与衔接</a><a href="#search">搜索与计时</a><a href="#moves">行动链</a>
${link('scores.csv', '得分 CSV')}${link('moves.csv', moves.length + ' 动明细 CSV')}<a href="summary.json">汇总数据</a><a href="protocol.json">对战协议</a></nav>`];

if (clockComparison) {
  const c=clockComparison;
  const result=w=>w?'胜':'负';
  const header=['局','种子','新基线座位','5 秒胜负','10 秒胜负','5 秒净分','10 秒净分','净分变化','5 秒纯拿','10 秒纯拿'];
  const rows=c.rows.map(x=>[x.id,x.seed,x.seat,result(x.win5),result(x.win10),x.net5,x.net10,x.change,x.pure5,x.pure10]);
  csv('clocks.csv',header,rows);
  pages.push('<h2>多 5 秒对胜负的影响</h2>'+
    '<p>两场按开局和座位逐局配对，老基线始终为 5 秒。两次搜索独立运行，选牌和后续行动允许不同。</p>'+
    table(['新基线','胜场','场均净分','纯拿资源'],[
      ['5 秒',c.wins5,signed(c.net5,2),c.pure5],['10 秒',c.wins10,signed(meanMargin,2),c.pure10]])+
    '<p>负转胜 '+c.gained+' 局，胜转负 '+c.lost+' 局。每组换座先取平均，净分变化 '+signed(c.change,2)+
    ' 分，配对 95% 区间为 '+signed(c.interval[0],2)+' 至 '+signed(c.interval[1],2)+' 分。'+
    link('clocks.csv','下载逐局时间对照')+'</p><details><summary>逐局对照</summary>'+table(header,rows)+'</details>');
}
if (draftAudit) pages.push(draftReport.openingReport({rows:picks,summary,names,esc,table,csv,components,relative}));
pages.push(`<h2 id="batches">${names.after}每 ${batchSize} 局战绩</h2>`);
pages.push(table(['批次', '胜', '负', '总净分', '平均净分', '逐局详情'], batches.map(b => [
  `<a href="#batch-${b.number}">${batchLabel(b)}</a>`, b.wins, b.losses, signed(b.net, 0), signed(b.meanMargin),
  `<a href="#batch-${b.number}">得分及回放</a>　<a href="#moves-${b.number}">行动链</a>`,
])));
pages.push(`<h2 id="scores">${gameCount} 局双方七项得分</h2>`);
pages.push('<small>同局两行共用一份可导入的完整存档。同分时按终局行动顺位判胜。</small>');
for (const b of batches) {
  pages.push(`<h3 id="batch-${b.number}">${batchLabel(b)}</h3>`);
  const rows = players.filter(p => p.id >= b.first && p.id <= b.last);
  pages.push(table([...header, '纯资源', '回放'], rows.map(p =>
    [...scoreCells(p), p.pure, link(p.replayPath, '存档')]), 'data'));
  pages.push(`<nav><a href="#batches">返回分批战绩</a><a href="#moves-${b.number}">本批行动链</a></nav>`);
}
pages.push('<h2 id="means">平均分差来自哪些项目</h2>');
const means = s => [...s.meanItems, s.meanScore];
pages.push(table(['版本', ...components, '合计'], [
  ...summaries.map(s => [names[s.role], ...means(s).map(n => n.toFixed(digits))]),
  ['平均差', ...means(candidate).map((n, i) => signed(n - means(baseline)[i], digits))],
]));
pages.push(table(['按局平均', names.after, names.before, '差值', '差值的探索性 95% 区间'], comparisons.map(c =>
  [c.name, ...c.averages.map(x => x.toFixed(2)), signed(c.difference, 2), c.interval.map(x => signed(x, 2)).join(' 至 ')])));
pages.push('<small>先在各个种子内对两局差值求平均，再按种子计算区间。分项用于拆解表现，未做多重比较校正。新派出人数只计骰子行动内新增加的家臣、武士和园丁，晋升单独处理。</small>');
pages.push(table([names.after + '座位', '胜', '负', '场均净分'], seatResults.map(r =>
  [r.seat, r.wins, pairCount - r.wins, signed(r.meanMargin, 2)])));
pages.push(table(['种子', names.after + '第 0 席', '净分', names.after + '第 1 席', '净分', '换座平均净分'],
  pairs.map(p => [p.seed, '第 ' + p.games[0] + ' 局', signed(p.margins[0], 0), '第 ' + p.games[1] + ' 局',
    signed(p.margins[1], 0), signed(p.meanMargin)])));
pages.push(`<small>区间以各组平均净分的样本标准误计算，使用自由度为 ${degreesOfFreedom} 的双侧 t 区间。</small>`);

pages.push('<h2 id="gains">拿完资源，下一动能做什么</h2>');
pages.push('<p>纯资源行动指该次行动获得过资源、钱或印章，未派人、晋升、增加家族分或影响力，也未换牌、增加灯笼或取得大名奖励。按每方自己的 9 次行动计，跨轮连续两动及以上没有派人或晋升算一段。</p>');
pages.push(table(['指标', names.after, names.before], [
  metric('派人或晋升', s => rate(s.main, turnsPerRole)),
  metric('一动派出至少两人', s => rate(s.multi, turnsPerRole)),
  metric('纯资源行动', s => rate(s.pure, turnsPerRole)),
  metric('相邻两动都纯拿资源（连拿三动计两次）', s => s.adjacentPure),
  metric('连续至少两动纯拿资源的局数', s => rate(s.consecutivePure, gameCount)),
  metric('最长连续纯拿资源', s => s.longestPure + ' 动'),
  metric('各轮纯资源行动', s => s.perRound.map(r => r.pure).join(' / ')),
  metric('连续未推进段数 / 涉及局数', s => s.runs + ' 段 / ' + s.gamesWithRuns + ' 局'),
  metric('最长连续未推进', s => s.longest + ' 动'),
  metric('纯资源后下一动派人或晋升', s => rate(s.nextMain, s.hasNext)),
  metric('纯资源后下一动派出至少两人', s => rate(s.multiNext, s.hasNext)),
  metric('纯资源后下一动平均新派出人数', s => s.hasNext ? (s.placedNext / s.hasNext).toFixed(2) : '—'),
  metric('撤去净增后，下一动结束前受阻', s => rate(s.nextBlocked, s.hasNext)),
  metric('撤去净增后，全局后续均可执行且计分相同', s => rate(s.sameScores, s.pure)),
]));
pages.push('<p>从纯资源行动结束时扣除五类库存各自的正净增，保留原骰子、点位和成本，用 C++ 继续执行原存档。出现其他状态变化即停止检查。受阻说明原走法依赖该库存，其他走法仍可能更强。涉及下一动的比例仅统计还有后续行动的样本。</p>');
pages.push('<details open><summary>逐次检查纯资源行动</summary>');
pages.push(table(['局', '版本', '己方第几动', '净增加的库存', '下一动派人或晋升', '撤去净增后'],
  moves.filter(m => m.resource).map(m => [m.id, names[m.role], m.number, esc(gains(m) || '无'),
    esc(m.nextPersonnel), esc(dependency(m))])));
pages.push('</details>');

pages.push('<h2 id="search">复评、覆盖与用时</h2>');
if (treeValue) {
  pages.push('<p>双方都模拟对手应手和己方下一动。进阶基线继续推演到终局。估值版在己方下一动和必要的跨轮庭园结算完成后，若对局还在继续，就在新骰子行动起点用 CatBoost 预测终局分差。复评时，预测分差和继续推演得到的终局分差各占一半。若在两动衔接范围内已完赛，双方均按真实终局得分和顺位比较。</p>');
} else if (longMatch) {
  pages.push('<p>' + esc(protocol.method) + '</p>');
  if (budgets.after !== budgets.before && protocol.difficulties.after !== protocol.difficulties.before) {
    pages.push('<p>双方的搜索档位和每动预算都不同。这组结果反映两种配置的实际表现，无法分开判断档位或思考时间各自的影响。</p>');
  } else if (baselineDuel && budgets.after === 10000) {
    pages.push('<p>双方选牌与起始资源仍共享 5 秒。新基线仅延长完整骰子行动的时限，开局与座位逐局配对。两次限时搜索独立进行，具体走法可能不同。</p>');
  } else if (pooledStock && budgets.after === 10000) {
    pages.push('<p>合并版与初始基线的算法和预算均不同。请与合并版双 5 秒的同开局、同座位结果配对比较，评估额外思考时间的收益。</p>');
  } else if (budgets.after !== budgets.before) {
    pages.push('<p>双方使用同一档位，在相同开局中交换座位。结果反映本次选定时间预算的差异。</p>');
  } else if (protocol.difficulties.after !== protocol.difficulties.before) {
    pages.push('<p>双方的完整行动预算相同。这场直接比较标准档和进阶档在同一时限下的实际表现。</p>');
  }
  const noReview = roles.filter(role => !review[role].reported).map(role => names[role]);
  if (noReview.length) pages.push('<p>' + esc(noReview.join('、')) + '未报告两动衔接复评，复评栏用横线标记。</p>');
  if (triple) {
    const t = review.after.triple;
    pages.push('<h3>三动搜索与独立验证</h3>');
    pages.push(`<p>${tripleLabel}在 ${t.initial.thirdTurns} / ${turnsPerRole} 次首决策中模拟到了己方第三动。在 ${t.initial.validationTurns} 次完成独立验证的首决策中，有 ${t.initial.changedByValidation} 次最终选择与探索阶段的暂定胜者不同。其他表格中的复评改选以初筛首选为参照，两种改选次数不能相加。</p>`);
    if (robust) {
      const f = t.initial;
      pages.push(`<p>首决策复验两条入围方案时，实际模拟对手首动 ${f.replyTests} 次，其中偏离预计最强应手 ${f.alternativeReplies} 次，测试第三种及以后应手 ${f.thirdOrLater} 次。稳健评估在 ${f.riskAdjusted} 次首决策中改变了按配对平均净分差减去一个标准误得出的选择。</p>`);
      pages.push('<p>对手首动按骰色、左右和点位区分，应手骰只看骰色和左右。每条入围方案分别去重后求和，每动与重规划分别统计。原始行动记录还单独保存了每动首次决策时选中方案的落点预测，含备用应手。</p>');
      pages.push(table(['轮次', ...Object.values(robustNames)], t.byRound.map(r =>
        ['第 ' + r.round + ' 轮', ...Object.keys(robustNames).map(key => r[key])])));
    }
    if (contrast) {
      const first = t.initial;
      pages.push(`<p>整动首决策中，初筛首选纯拿资源 ${first.pureIncumbent} 次，其中 ${first.pureVsMain} 次与派人或晋升路线同批验证。${first.pureToMain} 次从纯拿改为派人或晋升，${first.mainToPure} 次反向改选。这里统计的是搜索中的行动链，揭牌或重规划可能改变实际执行结果。实战纯拿次数以整动结束后的记录为准。</p>`);
    }
    if (chain) {
      const f = t.initial;
      pages.push(`<p>每动首次决策共新增 ${f.extraChains} 条候选链，其中 ${f.chainWin} 条最终胜出。另有 ${f.reconsidered} 条候选链参加复查，${f.rescued} 条重返短名单，${f.rescuedWin} 条最终胜出。新增链和复查链可能重合。胜出指搜索选用该链，翻牌后的重规划仍可能改变走法。</p>`);
      pages.push('<p>入围验证的行动链数按每次决策的峰值累计。验证过程中可淘汰落后的候选，剩余候选共享本动尚可使用的时间。入围峰值乘以批数只给出各次决策的验证工作量上界。复查批数单列。</p>');
      pages.push(table(['轮次', ...Object.values(chainNames)], t.byRound.map(r =>
        ['第 ' + r.round + ' 轮', ...Object.keys(chainNames).map(key => r[key])])));
    }
    pages.push(table([tripleLabel + '统计', '每动首次决策', '整动合计（含重规划）'], [
      ...tripleFields.map(key => [tripleNames[key], t.initial[key], t[key]]),
      ['模拟到己方第三动的行动数', t.initial.thirdTurns, t.thirdTurns],
      ['完成独立验证的行动数', t.initial.validationTurns, t.validationTurns],
      ['验证后改选的行动数', t.initial.validationChangedTurns, t.validationChangedTurns],
    ]));
    const finalists = contrast || chain ? '比较两至四条' : '只比较两条';
    pages.push(`<p>独立验证每批${finalists}入围行动链，另行采样双方共享的局面。探索批数加独立验证批数等于总复评批数，改选门槛看两者合计是否达到 3 批。探索加深批数只统计探索中的加深，第三动分支数包括探索和验证里实际完成的己方第三动。</p>`);
    pages.push('<p>一批验证中，只要任一入围链实际换用了另一条对手应手，就记一次切换。沿用已探索续着指己方第一动结束后，在相同公开局面选用了探索阶段访问过的行动，包含揭牌后的连锁重规划，同一批可计多次。</p>');
    pages.push(table([tripleLabel + '首次决策', '探索批数', '加深批数', '模拟到第三动', '验证批数', '切换应手批数', '验证改选次数'],
      t.byRound.map(r => ['第 ' + r.round + ' 轮', r.trainingBatches, r.deepBatches, rate(r.thirdTurns, turnsPerRole / 3),
        r.validationBatches, r.alternateBatches, r.changedByValidation])));
  }
  pages.push('<h3>时间多花在了哪几动</h3>');
  const metrics = [
    ['该动结束时均分', 'score', 2], ['平均用时（秒）', 'meanSeconds', 2],
    ['初筛批数中位数', 'screened'], ['复评批数中位数', 'reviewed'],
    ['达到复评改选门槛的局数', 'eligible'], ['复评改选局数', 'changed'], ['纯资源局数', 'pure'],
  ];
  pages.push(table(['指标', '版本', ...Array.from({length:9}, (_,i) => '第 ' + (i+1) + ' 动')],
    metrics.flatMap(([label, key, digits]) => roles.map(role => [
      label, names[role], ...review[role].byMove.map(m => {
        if (!review[role].reported && ['reviewed','eligible','changed'].includes(key)) return '—';
        return digits ? m[key].toFixed(digits) : m[key];
      }),
    ]))));
  pages.push('<small>每列各方都有 ' + gameCount + ' 局。用时包含连锁小选择。情景批数和改选取每动首次决策，包含零批。每批中的候选数和搜索宽度可能不同。改选表示改变了自己初筛的首选，无法据此断定新选择更好。</small>');
  if (triple) {
    const byMove = review.after.triple.byMove;
    pages.push(table([tripleLabel + '首决策', ...byMove.map(m => '第 ' + m.number + ' 动')], [
      ['模拟到己方第三动的局数', ...byMove.map(m => m.thirdTurns)],
      ['完成独立验证的局数', ...byMove.map(m => m.validationTurns)],
      ['验证改选的局数', ...byMove.map(m => m.validationChangedTurns)],
      ...(contrast ? Object.entries(contrastNames).map(([key, label]) => [label, ...byMove.map(m => m[key])]) : []),
      ...(robust ? Object.entries(robustNames).map(([key, label]) => [label, ...byMove.map(m => m[key])]) : []),
      ...(chain ? Object.entries(chainNames).map(([key, label]) => [label, ...byMove.map(m => m[key])]) : []),
    ]));
  }
}
if (compareReviews) {
  const reviewMetric = (label, value) => [label, ...roles.map(role =>
    review[role].reported === false ? '—' : value(review[role]))];
  pages.push(table(['复评统计', names.after, names.before], [
    reviewMetric('首决策完成复评 / 整动数', r => rate(r.initialCompleted, turnsPerRole)),
    ...(longMatch ? [reviewMetric('首决策达到改选门槛（至少 3 批）', r => rate(r.initialEligible, turnsPerRole))] : []),
    reviewMetric('首决策改选行动链', r => r.initialChanged),
    reviewMetric('完成复评 / 尝试复评（含重规划）', r => rate(r.completed, r.attempted)),
    reviewMetric('改选行动链（含重规划）', r => r.changed),
    reviewMetric('配对情景批数', r => r.pairedWorlds),
    reviewMetric('对手应手分支', r => r.replyBranches),
    reviewMetric('己方后续分支', r => r.followBranches),
    ...(treeValue ? [
      reviewMetric('调用 CatBoost 的整动数', r => rate(r.evaluatedTurns, turnsPerRole)),
      reviewMetric('首决策 CatBoost 估值次数', r => r.initialTreeEvaluations),
      reviewMetric('CatBoost 估值总次数（含重规划）', r => r.treeEvaluations),
    ] : []),
  ]));
  pages.push('<small>同一情景的所有候选均完成后，才计入复评情景和分支数。' +
    (longMatch ? '至少完成 1 批就计为完成复评，达到 3 批后才允许改选。' : '') +
    (treeValue ? 'CatBoost 调用次数包含最后一批未完成的情景。' : '') +
    '改选比较复评结果与本方初筛首选，可能只改变支付或奖励。</small>');
}
const roundRoles = compareReviews ? roles.filter(role => review[role].reported !== false) : ['after'];
if (roundRoles.length) pages.push(table([...(compareReviews ? ['版本'] : []), '轮次', '完成复评', '复评改选', '模拟了对手应手', '模拟了己方下一动',
  ...(treeValue ? ['CatBoost 估值次数'] : [])],
  roundRoles.flatMap(role => (compareReviews ? review[role] : review).byRound.map(r => [
    ...(compareReviews ? [names[role]] : []), r.round, rate(r.completed, turnsPerRole / 3),
    r.changed, r.replies, r.follows, ...(treeValue ? [r.initialTreeEvaluations] : []),
  ]))));
pages.push('<small>按每动首次决策统计。跨轮可能直接轮到自己，临近终局可能没有己方下一动。日志只记录模拟次数，缺少对手预测动作及概率，无法计算预测命中率。</small>');
if (!longMatch) pages.push(`<p>首轮比较先覆盖不同骰子、点位和兑换。使用约 58% 的当次搜索时间后，若已有至少 3 批完整情景，最多保留 5 条路线继续比较。每条路线按实际先后手推演到己方下一动完成或游戏结束。重访相同公开局面时，双方各自按自身的${treeValue ? '复评分差' : '终局分差'}选择后续。每批中的路线使用相同的随机情景，只有全部完成才计入结果。</p>`);
if (!compareReviews) pages.push(`<p>衔接版在 ${review.initialCompleted} / ${turnsPerRole} 次整动首决策中完成了复评，其中 ${review.initialChanged} 次改选完整行动链。合并连锁重规划，共有 ${review.completed} 次完成复评，累计 ${review.pairedWorlds} 批配对情景，完成 ${review.replyBranches} 条对手应手和 ${review.followBranches} 条己方后续行动分支。改选可能仅改变支付或奖励，仍使用原骰子和点位。</p>`);
pages.push(table([`统计范围均为每方 ${turnsPerRole} 动`, names.after, names.before], [
  metric('比较过的首动作 / 合法首动作', s => rate(s.compared, s.legal)),
  metric('首决策候选链数量中位数', s => s.medianCandidates),
  metric('各轮完整初筛情景数中位数', s => s.perRound.map(r => r.medianWorlds).join(' / ')),
  metric('多候选但初筛零批次', s => s.zeroBatches),
  metric('连锁选择命中原计划', s => rate(s.cacheHits, s.followupCalls)),
  metric('连锁重规划次数', s => s.replans),
  metric('整动核心平均 / P95 / 最大毫秒', s => [s.meanMs, s.p95Ms, s.maxMs].map(v => v.toFixed(2)).join(' / ')),
  ...(longMatch ? [
    metric('搜索难度', s => difficultyNames[s.difficulty]),
    metric('每动预算（毫秒）', s => s.budgetMs.toLocaleString('zh-CN')),
  ] : []),
  metric(longMatch ? '整动核心超过本方预算的次数' : `整动核心超过 ${budget.toLocaleString('zh-CN')} 毫秒`, s => s.overBudget),
  metric('此前用时加本次剩余预算的最大值（毫秒）', s => s.maxReportedBudget.toFixed(2)),
  metric('含桥接的整动最大毫秒', s => s.maxWallMs.toFixed(2)),
]));
pages.push('<small>每动累计首次决策、兑换、领取、支付及重规划的核心计时。此前用时含函数调用开销，可能使加总略超过标称预算。选牌和轮末结算单列于原始日志。分支数按完成的复评情景累计，同一路线可能重复出现。</small>');
pages.push('<h2 id="moves">逐局行动链与决策日志</h2>');
if (compareReviews) pages.push(`<small>两份 C++ 核心核对了 ${summary.verifiedProjections} 次投影分，每次按该方行动结束时的局面计算七项得分之和。${treeValue ? 'CatBoost 估值次数按整动累计，包含连锁重规划。' : ''}<a href="live.html">查看逐局得分轨迹</a></small>`);
for (const [index, g] of games.entries()) {
  if (index % batchSize === 0) {
    const b = batches[index / batchSize];
    pages.push(`<h3 id="moves-${b.number}">${batchLabel(b)}</h3>
      <nav><a href="#batches">返回分批战绩</a><a href="#batch-${b.number}">本批得分及回放</a></nav>`);
  }
  const entries = moves.filter(m => m.id === g.id).sort((a, b) => a.firstStep - b.firstStep);
  pages.push(`<details><summary>第 ${g.id} 局 · 种子 ${g.seed} · ${names.after}净分 ${signed(g.margin, 0)}</summary>
    <p>${link(g.replayPath, '可导入存档')}　<a href="games/game-${g.id}.json">原始决策与计时</a></p><ol>`);
  for (const m of entries) {
    pages.push(`<li><strong>${names[m.role]} · 第 ${m.number} 动 · ${category(m)}</strong>　
      <small>${m.coreMs.toFixed(2)} 毫秒 · 存档步 ${m.firstStep}${compareReviews ? ' · 己方投影分 ' + m.projection : ''}${treeValue ? ' · CatBoost ' + m.treeEvaluations + ' 次' : ''}</small><br>${esc(m.labels.join(' → '))}</li>`);
  }
  pages.push('</ol></details>');
}
pages.push(`<footer>复核了 ${gameCount} 份存档的 ${summary.transitions} 步合法动作及状态转移。${baselineDuel ? "三份" : "两份"}冻结的 C++ Wasm 对双方共 ${summary.verifiedScoreComponents} 项计分的结果一致。存档步从 0 开始。</footer></html>`);
const html = pages.join('\n');
write('index.html', snapshot
  ? html.replace(/href="(live\.html|protocol\.json|replays\/|games\/)/g, 'href="../$1') : html);
if (!snapshot) renderMonitor(out);
console.log(JSON.stringify({ summaries, meanMargin, interval, review, transitions: summary.transitions }, null, 2));
