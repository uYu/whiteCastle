import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { newGame } from '../src/game/engine.ts';
import { formatAction } from '../src/game/action-labels.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';

const out = resolve(process.argv[2] ?? 'outputs/mcts-reuse-ab-20261121');
const read = name => JSON.parse(readFileSync(join(out, name), 'utf8'));
const write = (name, contents) => writeFileSync(join(out, name), contents);
const protocol = read('protocol.json');
const fixedOpening = protocol.openingMode === 'frozen-prefix';
const bytes = readFileSync(join(out, 'rules.wasm'));
assert.equal(createHash('sha256').update(bytes).digest('hex'), protocol.rulesHash);
const rules = await instantiateCore(bytes);
const resources = ['food', 'iron', 'pearl', 'coin', 'seal'];
const scoreNames = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const roleNames = protocol.versions ?? ['修复前', '修复后'];
const labels = {
  blocked:'后续存档动作不可执行', changed:'后续局面改变', scored:'终局计分改变',
  unused:'可撤回净增且七项分相同', noGain:'没有净增资源'
};
const personnelActions = new Set(['garden', 'warrior', 'gate', 'climb']);
const sum = values => values.reduce((a, b) => a + b, 0);
const csv = (name, header, rows) => write(name, '\uFEFF' + [header, ...rows]
  .map(row => row.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\n') + '\n');

function snapshot(s, seat) {
  const p = s.players[seat];
  return {
    stock:resources.map(r => p[r]),
    people:[p.gardeners.length, p.warriors.length, p.courtiers.length, sum(p.courtiers.map(c => c.floor))],
    point:p.point, influence:p.influence, card:p.card.id, lights:p.lanterns.length,
    favors:s.daimyo.taken.filter(x => x === seat).length
  };
}

// Logs are presentation text. All rule state except the investigated player's
// five inventories must follow the original line, including tasks and RNG.
function withoutOwnStock(state, seat) {
  const {log, players, ...game} = state;
  const player = {...players[seat]};
  for (const r of resources) delete player[r];
  return {...game, players:players.map((p, i) => i === seat ? player : p)};
}

function auditGains(states, actions, m, terminalScores) {
  const removed = m.net.map(n => Math.max(0, n));
  if (!removed.some(Boolean)) return {result:'noGain', removed};
  let altered = structuredClone(states[m.endStep]);
  resources.forEach((r, i) => { altered.players[m.seat][r] -= removed[i]; });
  for (let i = m.endStep; i < actions.length; i++) {
    const a = actions[i];
    if (!rules.actions(altered).some(x => isDeepStrictEqual(x, a))) {
      return {result:'blocked', removed, firstStep:i, action:a};
    }
    altered = rules.advance(altered, a);
    if (!isDeepStrictEqual(withoutOwnStock(altered, m.seat), withoutOwnStock(states[i + 1], m.seat))) {
      return {result:'changed', removed, firstStep:i, action:a};
    }
  }
  const scores = rules.scores(altered);
  const result = isDeepStrictEqual(scores, terminalScores) ? 'unused' : 'scored';
  return {result, removed, alteredScores:scores};
}

function firstPersonnelAlternative(states, m) {
  for (let step = m.firstStep; step < m.endStep; step++) {
    const s = states[step];
    if (s.actor !== m.seat) continue;
    for (const a of rules.actions(s)) {
      if (!personnelActions.has(a.type)) continue;
      const before = snapshot(s, m.seat), after = snapshot(rules.advance(s, a), m.seat);
      if (after.people.some((n, i) => n > before.people[i]))
        return {step, action:a, label:formatAction(s, a).label};
    }
  }
  return null;
}

const games = [], allMoves = [], scoreRows = [], replyDecisions=[], firstActionCoverage=[];
const pairedEndgames=[];
const searchCounts = roleNames.map(() => ({
  openingReused:0, openingIncomplete:0, openingGainedPaths:0, openingGainedCertificates:0,
  macroReused:0, macroWithRootPlans:0, macroOnlyLeafBefore:0, macroUnvisitedAtReturn:0, macroFallbackAtReturn:0,
  proposalDecisions:0, proposalsInserted:0, pairedComparisons:0, pairedPlanChanges:0, pairedFirstChanges:0
}));
for (let id = 1; id <= 10; id++) {
  const g = read('games/game-' + id + '.json');
  const replayPath = 'replays/game-' + id + '.json', replay = read(replayPath);
  const task = protocol.games.find(x => x.id === id);
  assert.equal(g.id, id);
  assert.equal(g.candidateSeat, task.candidateSeat);
  assert.equal(g.seed, task.seed);
  assert.equal(g.actionsVerified,replay.actions.length);
  assert.deepEqual(g.hashes, protocol.hashes);
  assert.deepEqual(replay.config, {...protocol.config, seed:task.seed});
  const states = [newGame(replay.config)], moves = [];
  let move;
  for (const [step, a] of replay.actions.entries()) {
    const s = states[step];
    if (!move && s.phase === 'turn') {
      move = {game:id, seed:replay.config.seed, round:s.round, turn:s.turn, seat:s.actor,
        role:Number(s.actor === g.candidateSeat), firstStep:step, labels:[], gross:resources.map(() => 0)};
    }
    assert.ok(rules.actions(s).some(x => isDeepStrictEqual(x, a)), 'Illegal original move at ' + id + '/' + step);
    const next = rules.advance(s, a);
    states.push(next);
    if (!move) continue;
    const seat = move.seat;
    resources.forEach((r, i) => { move.gross[i] += Math.max(0, next.players[seat][r] - s.players[seat][r]); });
    move.labels.push(formatAction(s, a).label);
    if (move.round === next.round && move.turn === next.turn && next.phase !== 'round' && next.phase !== 'over') continue;
    const start = snapshot(states[move.firstStep], seat), end = snapshot(next, seat);
    move.endStep = step + 1;
    move.main = end.people.some((n, i) => n > start.people[i]);
    const other = end.point > start.point || end.influence > start.influence || end.lights > start.lights ||
      end.favors > start.favors || end.card !== start.card;
    move.pure = !move.main && !other && move.gross.some(n => n > 0);
    move.category = move.main ? '人物推进' : other ? '其他进展' : move.pure ? '纯拿资源' : '无上述进展';
    move.net = end.stock.map((n, i) => n - start.stock[i]);
    moves.push(move);
    move = undefined;
  }
  assert.equal(move, undefined);
  assert.equal(states.at(-1).phase, 'over');
  assert.equal(moves.length, 18);
  const scores = rules.scores(states.at(-1));
  assert.deepEqual(scores, g.scores);
  const totals = scores.map(sum);
  assert.deepEqual(totals, g.totals);
  const winner = totals[0] === totals[1] ? states.at(-1).order[0] : Number(totals[1] > totals[0]);
  assert.equal(winner, g.winner);
  for (const d of g.decisions) {
    const counts = searchCounts[Number(d.seat === g.candidateSeat)];
    if(d.pairedEndgames) {
      const {pairs,compared}=d.pairedEndgames;
      assert.equal(pairs,sum(compared.map(e=>e.count)));
      pairedEndgames.push({game:id,step:d.step,wholeDieRoot:moves.some(m=>m.firstStep===d.step),
        hasFollowingDie:moves.some(m=>m.firstStep>d.step),pairs,challengers:compared.length});
    }
    if(d.replySearch) replyDecisions.push({game:id,step:d.step,wholeDieRoot:moves.some(m=>m.firstStep===d.step),
      hasFollowingDie:moves.some(m=>m.firstStep>d.step),
      ...d.replySearch});
    const review = d.pairedReview;
    if(review?.proposal.inserted>0) {
      counts.proposalDecisions++;
      counts.proposalsInserted+=review.proposal.inserted;
    }
    if (review?.rows.slice(1).some(r=>r.samples>0)) {
      counts.pairedComparisons++;
      if (review.original!==review.selected) {
        const before = review.rows.find(row => row.edge === review.original);
        const after = review.rows.find(row => row.edge === review.selected);
        assert(before && after, 'Missing reviewed candidate in game ' + id);
        counts.pairedPlanChanges++;
        if(before.group!==after.group) counts.pairedFirstChanges++;
      }
    }
    if (d.search === 'opening-link' && d.diagnostics.previousEdges >= 0) {
      const t = d.diagnostics;
      counts.openingReused++;
      if (t.incompleteRoot === 1) counts.openingIncomplete++;
      if (d.candidates.length > t.previousEdges) counts.openingGainedPaths++;
      if (t.certificates > t.previousCertificates) counts.openingGainedCertificates++;
    }
    if (d.search === 'stochastic-macro' && d.reusedVisits > 0) {
      counts.macroReused++;
      if (d.rootPlans > 0) counts.macroWithRootPlans++;
      if (d.rootLeafVisits === d.reusedVisits) counts.macroOnlyLeafBefore++;
      if (d.rootLeafVisits === d.rootVisits) {
        counts.macroUnvisitedAtReturn++;
        if (d.fallback) counts.macroFallbackAtReturn++;
      }
    }
  }
  for (const [i, m] of moves.entries()) {
    const record = g.moves[i];
    assert.equal(m.pure, record.resource);
    assert.equal(m.main, record.main);
    m.coreMs = record.coreMs;
    m.cpuMs = record.cpuMs;
    m.wallMs = record.wallMs;
    let spent = 0;
    const decisions = g.decisions.filter(d => d.step >= m.firstStep && d.step < m.endStep);
    assert.equal(decisions.length, m.endStep-m.firstStep);
    if(fixedOpening && m.round>1) {
      const root=decisions[0], legal=rules.actions(states[m.firstStep]);
      assert.equal(root.step,m.firstStep);
      const visits=root.roots.filter(group=>group.visits>0).map(group=>group.action);
      for(const action of visits)assert(legal.some(a=>isDeepStrictEqual(a,action)));
      const visited=legal.filter(a=>visits.some(b=>isDeepStrictEqual(a,b))).length;
      firstActionCoverage.push({game:id,step:m.firstStep,round:m.round,turn:m.turn,role:m.role,legal:legal.length,
        listed:root.roots.length,visited,uniqueLegalDecision:legal.length===1 && root.cacheHit===2});
    }
    for (const d of decisions) {
      const before = d.spentBeforeMs ?? d.diagnostics.spentBefore;
      const after = d.spentAfterMs ?? d.diagnostics.spentAfter;
      if(fixedOpening) {
        const allowance=d.allocatedMs ?? d.diagnostics.allowance;
        assert(allowance>=0 && allowance<=Math.max(0,protocol.completeDieBudgetMs-before)+.001,
          'Subchoice was granted more than its remaining complete-action budget');
      }
      assert.equal(before, spent, 'Whole-action budget reset in game ' + id + ' at ' + d.step);
      assert(after >= before);
      spent = after;
    }
    m.accountedMs = spent;
    if (m.pure) {
      m.audit = auditGains(states, replay.actions, m, scores);
      m.personnelAlternative = firstPersonnelAlternative(states, m);
    }
  }
  allMoves.push(...moves);
  const rows = roleNames.map((_, role) => {
    const seat = role === 1 ? g.candidateSeat : 1 - g.candidateSeat;
    const mine = moves.filter(m => m.seat === seat);
    const searched = mine.filter(m => m.round > 1);
    assert.equal(mine.length, 9);
    return {id, seed:replay.config.seed, role, seat, scores:scores[seat], total:totals[seat], win:winner === seat,
      ...(fixedOpening ? {searchedMain:searched.filter(m=>m.main).length, searchedPure:searched.filter(m=>m.pure).length,
        searchedUnused:searched.filter(m=>m.audit?.result==='unused').length} : {}),
      pure:mine.filter(m => m.pure).length, unused:mine.filter(m => m.audit?.result === 'unused').length, replayPath};
  });
  scoreRows.push(...rows);
  const round2 = states.findIndex(s=>s.round===2 && s.phase==='turn');
  assert(round2>0);
  const {log:openingLog,...round2State}=states[round2];
  const openingDecks=states[0].decks.map(cards=>cards.map(c=>c.id));
  const roundDice=[1,2,3].map(round=>{
    const bridges=states.find(s=>s.round===round).bridges;
    return ['coral','black','white'].map(color=>{
      assert.equal(bridges[color].length,3);
      return bridges[color].map(d=>d.value);
    });
  });
  games.push({id, seed:replay.config.seed, candidateSeat:g.candidateSeat, replayPath, steps:replay.actions.length,
    openingDecks,roundDice,
    openingActions:round2, openingActionsHash:createHash('sha256').update(JSON.stringify(replay.actions.slice(0,round2))).digest('hex'),
    round2StateHash:createHash('sha256').update(JSON.stringify(round2State)).digest('hex'),before:rows[0], after:rows[1]});
}

const summaries = roleNames.map((name, role) => {
  const ms = allMoves.filter(m => m.role === role), rows = scoreRows.filter(r => r.role === role);
  assert.equal(ms.length, 90);
  assert.equal(rows.length, 10);
  const pure = ms.filter(m => m.pure);
  const searched = ms.filter(m=>m.round>1);
  const roots=firstActionCoverage.filter(r=>r.role===role);
  return {name, actions:ms.length, pure:pure.length,
    ...(fixedOpening ? {searched:{actions:searched.length,pure:searched.filter(m=>m.pure).length,
      main:searched.filter(m=>m.main).length,unused:searched.filter(m=>m.audit?.result==='unused').length,
      maxAccountedMs:Math.max(...searched.map(m=>m.accountedMs)),firstActions:{roots:roots.length,
        allVisited:roots.filter(r=>r.visited===r.legal).length,legal:sum(roots.map(r=>r.legal)),
        visited:sum(roots.map(r=>r.visited)),uniqueLegalDecisions:roots.filter(r=>r.uniqueLegalDecision).length},
      cpuWallRatio:sum(searched.map(m=>m.cpuMs))/sum(searched.map(m=>m.wallMs))}} : {}),
    rounds:[1, 2, 3].map(r => pure.filter(m => m.round === r).length),
    main:ms.filter(m => m.main).length, personnelOffered:pure.filter(m => m.personnelAlternative).length,
    audit:Object.fromEntries(Object.keys(labels).map(k => [k, pure.filter(m => m.audit.result === k).length])),
    finalTurn:pure.filter(m => ms.filter(x => x.game === m.game).at(-1) === m).length,
    wins:rows.filter(r => r.win).length, meanScore:sum(rows.map(r => r.total)) / rows.length,
    maxDieCoreMs:Math.max(...ms.map(m => m.coreMs)), maxAccountedMs:Math.max(...ms.map(m => m.accountedMs)),
    cpuWallRatio:sum(ms.map(m=>m.cpuMs))/sum(ms.map(m=>m.wallMs)), search:searchCounts[role]};
});
const seeds = [...new Set(games.map(g => g.seed))];
assert.equal(seeds.length, 5);
const pairs = seeds.map(seed => {
  const set = games.filter(g => g.seed === seed);
  assert.deepEqual(set.map(g => g.candidateSeat).sort(), [0, 1]);
  assert.deepEqual(set[0].openingDecks,set[1].openingDecks);
  assert.deepEqual(set[0].roundDice,set[1].roundDice);
  if(fixedOpening) {
    const frozen=read('opening-prefixes/manifest.json').files[seed];
    for(const g of set) {
      assert.equal(g.openingActionsHash,frozen.actionHash);
      assert.equal(g.round2StateHash,frozen.round2StateHash);
      assert.equal(g.openingActions,frozen.steps);
    }
  }
  const difference = metric => sum(set.map(g => g.after[metric] - g.before[metric]));
  return {seed, games:set.map(g => g.id), sameOpeningLine:set[0].openingActionsHash===set[1].openingActionsHash,
    sameRound2Start:set[0].round2StateHash===set[1].round2StateHash,
    pureDelta:difference('pure'), unusedDelta:difference('unused'), meanMargin:difference('total') / 2};
});
write('resource-audit.json', JSON.stringify(allMoves.filter(m => m.pure), null, 2) + '\n');
const replyEvidence=replyDecisions.length ? {
  decisions:replyDecisions.length,wholeDieRoots:replyDecisions.filter(d=>d.wholeDieRoot).length,
  rootDecisionsWithReply:replyDecisions.filter(d=>d.wholeDieRoot && d.rootEdgesWithReply>0).length,
  rootsWithFollowingDie:replyDecisions.filter(d=>d.wholeDieRoot && d.hasFollowingDie).length,
  thoseWithReply:replyDecisions.filter(d=>d.wholeDieRoot && d.hasFollowingDie && d.rootEdgesWithReply>0).length,
  sharedPublicChildren:sum(replyDecisions.map(d=>d.transpositionHits)),opponentDecisionsTraversed:sum(replyDecisions.map(d=>d.opponentDecisions)),
  replans:sum(replyDecisions.map(d=>d.publicReplans)),worlds:sum(replyDecisions.map(d=>d.completedWorlds)),
  pairedDistinctEdges:sum(replyDecisions.map(d=>d.comparisons)),
  finalDiePairs:sum(replyDecisions.filter(d=>!d.hasFollowingDie).map(d=>d.comparisons)),
} : null;
const pairedEndgameEvidence=pairedEndgames.length?{
  measuredDecisions:pairedEndgames.length,decisionsCompared:pairedEndgames.filter(e=>e.pairs>0).length,
  rootsCompared:pairedEndgames.filter(e=>e.wholeDieRoot&&e.pairs>0).length,
  roots:pairedEndgames.filter(e=>e.wholeDieRoot).length,
  pairsBeforeLastDie:sum(pairedEndgames.filter(e=>e.hasFollowingDie).map(e=>e.pairs)),
  distinctChallenges:sum(pairedEndgames.map(e=>e.challengers)),completedPairs:sum(pairedEndgames.map(e=>e.pairs))
}:null;
write('summary.json', JSON.stringify({summaries, pairs, games, ...(replyEvidence?{replyEvidence}:{}),
  ...(pairedEndgameEvidence?{pairedEndgameEvidence}:{}),
  verifiedActions:sum(games.map(g => g.steps))}, null, 2) + '\n');
const actualSearchColumns=fixedOpening?['二三轮人物推进','二三轮纯资源','二三轮资源可撤回且同分']:[];
const actualSearchValues=row=>fixedOpening?[row.searchedMain,row.searchedPure,row.searchedUnused]:[];
csv('scores.csv', ['局', '种子', '版本', '座位', ...scoreNames, '总分', '胜负', '纯资源动', '可撤回净增且同分', '存档', ...actualSearchColumns],
  scoreRows.map(r => [r.id, r.seed, roleNames[r.role], r.seat, ...r.scores, r.total, r.win ? '胜' : '负', r.pure, r.unused, r.replayPath, ...actualSearchValues(r)]));
csv('moves.csv', ['局', '种子', '版本', '座位', '轮', '轮内第几动', '分类', '净增减（粮/铁/珠/钱/印）', '撤回结果', '实走链中可立即选择的人物推进', '开始步（0起）', '结束步（不含）', '整动'],
  allMoves.map(m => [m.game, m.seed, roleNames[m.role], m.seat, m.round, m.turn + 1, m.category, m.net.join('/'), labels[m.audit?.result], m.personnelAlternative?.label, m.firstStep, m.endStep, m.labels.join(' → ')]));
csv('pairs.csv', ['种子', '对局', '首轮实际行动一致', '第二轮起始规则状态一致', '纯资源动次数差（后−前，两局合计）', '可撤回净增且同分次数差（两局合计）', '场均净分（后−前）'],
  pairs.map(p => [p.seed, p.games.join('/'), p.sameOpeningLine, p.sameRound2Start, p.pureDelta, p.unusedDelta, p.meanMargin]));

const escape = x => String(x).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function table(head, rows) {
  return '<table><thead><tr>' + head.map(c => '<th>' + escape(c) + '</th>').join('') + '</tr></thead><tbody>' +
    rows.map(row => '<tr>' + row.map(c => '<td>' + escape(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
}
const metric = (title, f) => [title, ...summaries.map(f)];
const title = escape(protocol.title ?? 'MCTS 缓存与候选复用十局对照');
let html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + title + '</title><style>body{font:16px/1.6 system-ui;color:#172720;margin:2rem auto;padding:0 1rem;max-width:70rem}table{border-collapse:collapse;margin-bottom:1.1rem}th,td{border:1px solid #c2c9c5;text-align:right;padding:.3em .65em}th{background:#e8efea}a{color:#12534a}section{overflow-x:auto}</style><h1>' + title + '</h1>';
if(fixedOpening) {
  html += '<p>'+escape(protocol.method)+' 每场均从选牌起完整存档。五对换座共记录 180 次整动，其中第二、三轮每方实际决策 60 次。首轮耗时取自公共前缀的原始搜索记录。</p>';
  const ties=games.filter(g=>g.before.total===g.after.total);
  if(ties.length) html+='<p>有 '+ties.length+' 局终分相同，胜者按 C++ 规则的终局顺位确定。涉及第 '+ties.map(g=>g.id).join('、')+' 局。</p>';
} else {
  html += '<p>双方使用相同的搜索组合，首轮含选牌用开局 MCTS，第二、三轮用随机宏行动 MCTS。五个种子各交换座位一次，每次完整骰子行动及连锁选择共享 5 秒。</p>';
  if(protocol.sharedOpening) html += '<p>首轮双方使用同一个已修复的开局引擎。新版在第二、三轮启用扩展完整后续与配对终局复核。整场结果包括每方 90 次行动，其中每方 60 次处于启用新版宏行动搜索的轮次。</p><p><a href="cases/index.html">六个原局面的复测与行动链</a> · <a href="cases/scores.csv">局面复测逐项计分 CSV</a></p>';
}
html += '<p>“纯拿资源”指本次整动获得过粮、铁、珍珠母、钱币或印章，且没有派人、晋升、直接增加家族分或影响力、换卡、增加灯笼或领取大名奖励。</p>';
html += table(['指标', ...roleNames], [
  metric('纯拿资源 / 90 次整动', s => s.pure), ...[0, 1, 2].map(i => metric('第 ' + (i + 1) + ' 轮纯拿资源 / 30 次', s => s.rounds[i])),
  metric('人物推进 / 90 次', s => s.main), metric('纯资源动中，实走链内可立即选人物推进', s => s.personnelOffered),
  ...Object.entries(labels).map(([k, title]) => metric(title, s => s.audit[k])),
  metric('末次行动纯拿资源 / 10 局', s => s.finalTurn), metric('胜 / 10 局', s => s.wins), metric('场均得分', s => s.meanScore.toFixed(1))]);
if(fixedOpening) html+=table(['第二、三轮实际搜索',...roleNames],[
  metric('纯拿资源 / 60 次整动',s=>s.searched.pure),metric('人物推进 / 60 次整动',s=>s.searched.main),
  metric('资源可撤回且双方七项同分',s=>s.searched.unused),
  metric('整动起点覆盖全部合法首动作',s=>s.searched.firstActions.allVisited+' / '+s.searched.firstActions.roots),
  metric('已访问 / 所有合法首动作',s=>s.searched.firstActions.visited+' / '+s.searched.firstActions.legal),
  metric('最高整动累计用时（毫秒）',s=>s.searched.maxAccountedMs.toFixed(1)),
  metric('进程 CPU 时间 / 整动墙时',s=>(100*s.searched.cpuWallRatio).toFixed(1)+'%')]);
html += '<p>每次纯资源整动后，单独撤去该玩家五类库存各自的正净增量，保留已付成本、骰子占位与牌序。用冻结的 C++ 核心逐步重放剩余存档。只有后续动作全部合法、除该玩家库存外的规则状态逐步一致、双方终局七项分完全相同，才计入“可撤回净增且七项分相同”。此指标衡量实走路线对这笔资源的依赖；抢骰和对手改走其他路线的价值需要另外评估。</p>';
html += '<h2>五组换座开局</h2>' + table(['种子', '局', '纯资源次数差，后−前', '可撤回且同分次数差', '场均净分'], pairs.map(p => [p.seed, p.games.join(' / '), p.pureDelta, p.unusedDelta, p.meanMargin]));
if(fixedOpening) html += '<p>五对换座的首轮原子行动、第二轮起始规则状态、开局两层牌堆和三轮桥骰均已逐对核验。</p>';
else if(protocol.sharedOpening) html += '<p>五对换座对局中，有 '+pairs.filter(p=>p.sameOpeningLine).length+' 对在相同开局引擎下走出了相同的首轮行动序列，有 '+pairs.filter(p=>p.sameRound2Start).length+' 对在进入第二轮时规则状态完全一致。真实时间预算使相同种子的搜索也可能走出不同选择。</p>';
if(protocol.sharedOpening && !fixedOpening) html += '<h2>第二、三轮配对终局复核</h2>' +
  table(['新版决策','次数'],[
    ['至少加入一条新续接的决策',summaries[1].search.proposalDecisions],
    ['新加入的续接总数',summaries[1].search.proposalsInserted],
    ['至少一个替代方案获得配对样本',summaries[1].search.pairedComparisons],
    ['复核后改变所选行动链',summaries[1].search.pairedPlanChanges],
    ['其中立即执行的首动作也发生改变',summaries[1].search.pairedFirstChanges]
  ]);
if(replyEvidence) html += '<h2>对手应招与公共局面复用</h2>'+table(['新版搜索观测','次数'],[
  ['整动起手有搜索诊断',replyEvidence.wholeDieRoots],
  ['整动起手至少有一个候选实际展开到对手应招',replyEvidence.rootDecisionsWithReply],
  ['仍有后续骰子行动时，上述实测覆盖',replyEvidence.thoseWithReply+' / '+replyEvidence.rootsWithFollowingDie],
  ['树内经过对手有多种选择的节点',replyEvidence.opponentDecisionsTraversed],
  ['复用其他路径已达到的公共局面',replyEvidence.sharedPublicChildren],
  ['相同情景中比较不同根分支的配对',replyEvidence.pairedDistinctEdges],
  ['其中来自全局最后一次骰子行动',replyEvidence.finalDiePairs],
]);
if(pairedEndgameEvidence) html+='<h2>相同隐藏情景下的终局复核</h2>'+table(['新版搜索记录','数量'],[
  ['正式比较过替代方案的落骰局面 / 有搜索记录的落骰局面',pairedEndgameEvidence.rootsCompared+' / '+pairedEndgameEvidence.roots],
  ['至少完成一对比较的决策 / 记录决策',pairedEndgameEvidence.decisionsCompared+' / '+pairedEndgameEvidence.measuredDecisions],
  ['各决策中对基准完成过复核的候选数，逐决策相加',pairedEndgameEvidence.distinctChallenges],
  ['双方均走到终局的配对样本',pairedEndgameEvidence.completedPairs],
  ['其中当前行动之后仍有后续骰子行动的配对样本',pairedEndgameEvidence.pairsBeforeLastDie],
]);
html += '<h2>实战中的搜索树复用</h2>' + table(['指标', ...roleNames], [
  metric('开局树升根', s => s.search.openingReused), metric('升根后增加候选路径', s => s.search.openingGainedPaths),
  metric('升根后增加已验证人物路径', s => s.search.openingGainedCertificates),
  metric('宏行动树复用有访问的节点', s => s.search.macroReused), metric('其中执行根级候选生成', s => s.search.macroWithRootPlans),
  metric('其中升根前只有叶访问', s => s.search.macroOnlyLeafBefore),
  metric('其中返回时仍无出边访问', s => s.search.macroUnvisitedAtReturn),
    metric('此时执行单步回退', s => s.search.macroFallbackAtReturn), metric('最慢整动，核心毫秒', s => s.maxDieCoreMs.toFixed(1)),
    metric('逐步核对的最高整动已用预算，毫秒', s => s.maxAccountedMs.toFixed(1)),
    metric('进程 CPU 时间 / 整动墙时', s => (s.cpuWallRatio*100).toFixed(1)+'%')]);
html += '<h2>逐局七项计分</h2><p><a href="scores.csv">全部计分 CSV</a> · <a href="moves.csv">180 次行动明细</a> · <a href="resource-audit.json">逐次撤回验证</a> · <a href="protocol.json">对照设置</a></p>';
if(protocol.sharedOpening) html += '<p><a href="ten-game-report.zip">下载十局报告、计分、决策记录及重放存档</a> · <a href="mcts-build.json">构建指纹</a> · <a href="match-verification.json">公平性与重放校验</a></p>';
for (const g of games) {
  html += '<section><h3>第 ' + g.id + ' 局 · 种子 ' + g.seed + '</h3>' +
    table(['版本', '座位', ...scoreNames, '总分', '胜负', '纯资源动', '可撤回且同分', ...actualSearchColumns], [g.before, g.after].map(r =>
      [roleNames[r.role], r.seat, ...r.scores, r.total, r.win ? '胜' : '负', r.pure, r.unused, ...actualSearchValues(r)])) +
    '<a href="' + g.replayPath + '">本局重放存档</a> · <a href="games/game-' + g.id + '.json">逐步搜索记录</a></section>';
}
write('index.html', html + '</html>\n');
if (protocol.sharedOpening) {
  const build=read('mcts-build.json'), files=[];
  for (const [id, meta] of Object.entries(build.builds)) {
    for (const [ext, key] of [['wasm','wasmSha256'],['cpp','sourceSha256']]) {
      const name=id+'.'+ext;
      if(ext==='cpp' && !existsSync(join(out,name))) continue;
      assert.equal(createHash('sha256').update(readFileSync(join(out,name))).digest('hex'),meta[key]);
      if(ext==='wasm') assert.equal(protocol.hashes[id],meta[key]);
      files.push(name);
    }
  }
  assert.equal(protocol.hashes['opening-before'],protocol.hashes['opening-after']);
  assert.notEqual(protocol.hashes['macro-before'],protocol.hashes['macro-after']);
  assert.equal(protocol.completeDieBudgetMs,5000);
  assert.equal(build.rulesHash,protocol.rulesHash);
  const environments=pairs.map(pair=>{
    const game=games.find(g=>g.seed===pair.seed);
    return {seed:pair.seed,games:pair.games,deckOrderEqual:true,initialDecks:game.openingDecks,
      diceEqualEveryRound:true,bridgeOrder:['coral','black','white'],roundDice:game.roundDice,
      sameOpeningLine:pair.sameOpeningLine,sameRound2Start:pair.sameRound2Start};
  });
  const verification={games:games.length,seeds,swappedPairs:pairs.length,environments,rawActions:sum(games.map(g=>g.steps)),
    wholeDiceActions:allMoves.length,scoreRows:scoreRows.length,scoreComponents:scoreNames,startingBudgets:allMoves.length,
    controllerHashes:protocol.hashes,rulesHash:protocol.rulesHash,sharedOpening:true,
    budgetMs:protocol.completeDieBudgetMs,
    timing:summaries.map(s=>({name:s.name,maxCoreMs:s.maxDieCoreMs,maxSharedTimeMs:s.maxAccountedMs,cpuWallRatio:s.cpuWallRatio})),
    checks:['初始座位成对互换','全部操作在 C++ 裁判合法','逐局七项分及胜者与档案一致',
      '比赛时逐步比对四个搜索核心与 C++ 裁判的合法动作列表、状态转移与终分','整动中每次选择的累计已用预算与上一步连续']};
  if(fixedOpening) {
    const manifest=readFileSync(join(out,'opening-prefixes/manifest.json'));
    assert.equal(createHash('sha256').update(manifest).digest('hex'),protocol.openingManifestHash);
    verification.checks.push('每对两局在第二轮开始前逐步回放同一预录前缀，规则状态指纹一致');
    verification.openingPrefixManifestSha256=protocol.openingManifestHash;
    verification.firstActionCoverage=firstActionCoverage;
  }
  write('match-verification.json',JSON.stringify(verification,null,2)+'\n');
  const archive=['index.html','summary.json','scores.csv','moves.csv','pairs.csv','resource-audit.json','protocol.json',
    'mcts-build.json','match-verification.json','rules.wasm',...files,...games.flatMap(g=>[g.replayPath,'games/game-'+g.id+'.json'])];
  if(existsSync(join(out,'cases/index.html'))) archive.push('cases');
  if(fixedOpening) archive.push('opening-prefixes');
  const temporary='ten-game-report.'+process.pid+'.zip';
  const zip=spawnSync('zip',['-q','-X','-r',temporary,...archive],{cwd:out,encoding:'utf8'});
  if(zip.error) throw zip.error;
  assert.equal(zip.status,0,zip.stderr);
  const check=spawnSync('unzip',['-tq',temporary],{cwd:out,encoding:'utf8'});
  assert.equal(check.status,0,check.stderr);
  renameSync(join(out,temporary),join(out,'ten-game-report.zip'));
}
console.log(JSON.stringify({summaries, pairs, verifiedGames:games.length, verifiedActions:sum(games.map(g => g.steps))}));
