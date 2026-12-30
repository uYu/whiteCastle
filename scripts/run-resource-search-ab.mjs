import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { formatAction } from '../src/game/action-labels.ts';
import { chooseOpeningLink } from './opening-link.ts';
import { uniformDecision } from './uct-uniform.ts';
import { renderMonitor } from './monitor-linked-search.mjs';

const output = resolve(process.argv[2]);
const dir = name => join(output, name);
const read = name => JSON.parse(readFileSync(dir(name), 'utf8'));
function save(name, value) {
  const target = dir(name), temp = target + '.' + process.pid;
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n');
  renameSync(temp, target);
}
const hash = data => createHash('sha256').update(data).digest('hex');
const sum = xs => xs.reduce((a, b) => a + b, 0);
const resources = ['food','iron','pearl','coin','seal'];
const versions = ['before','after'];
// --linked-search [workers] [10|100] runs two frozen normal-difficulty cores from draft.
const flags = process.argv.slice(process.argv[3] === 'worker' ? 5 : 3);
const treeValue = flags[0] === '--tree-value';
const longMatch = flags[0] === '--long-match';
const longBuild = longMatch ? read('long-build.json') : null;
const triple = longBuild?.triple === true;
const contrast = longBuild?.contrast === true;
const robust = longBuild?.robust === true;
const chain = longBuild?.chain === true;
const stockValue = longBuild?.stockValue === true;
const zeroEarlyStock = longBuild?.zeroEarlyStock === true;
const pooledStock = longBuild?.pooledStock === true;
const advanceCheck = longBuild?.advanceCheck === true;
const adaptiveReview = longBuild?.adaptiveReview === true;
const openingPick = longBuild?.openingPick === true;
const baselineDuel = longBuild?.baselineDuel === true;
assert(!baselineDuel || (adaptiveReview && !openingPick));
assert(!openingPick || adaptiveReview);
assert(!adaptiveReview || advanceCheck);
assert(!advanceCheck || (pooledStock && (longBuild?.budgets.after === 5000 || (baselineDuel && longBuild?.budgets.after === 10000))));
assert(!pooledStock || (stockValue && !zeroEarlyStock));
assert(!zeroEarlyStock || stockValue);
assert(!stockValue || (chain && longBuild.stockScale === .8));
assert(!contrast || triple);
assert(!robust || (triple && !contrast));
assert(!chain || (triple && !contrast && !robust));
const tripleFields = ['trainingBatches', 'deepBatches', 'thirdBranches', 'validationBatches',
  'alternateBatches', 'changedByValidation', 'knownContinuations', 'validatedRoots',
  ...(chain ? ['extraChains', 'reconsidered', 'rescueBatches', 'rescued',
    'validationCuts', 'finalActive', 'rescuedWin', 'chainWin'] : []),
  ...(advanceCheck ? ['stockProbe','goals','matched','added','protected','replyPairs','differentLanding','protectedWin'] : []),
  ...(robust ? ['replyTests', 'alternativeReplies', 'distinctReplies', 'distinctDice',
    'adaptiveFollows', 'riskAdjusted', 'trainedReplies', 'thirdOrLater'] : []),
  ...(contrast ? ['diverseFinals', 'crossRoundComparisons', 'crossRoundChanges', 'pureIncumbent',
    'pureVsMain', 'pureToMain', 'mainToPure', 'pureSelected'] : [])];
function checkTriple(d) {
  const t = d.triple;
  for (const key of tripleFields) assert(Number.isSafeInteger(t[key]) && t[key] >= 0, key);
  assert(t.deepBatches <= t.trainingBatches);
  assert.equal(d.linkedWorlds, t.trainingBatches + t.validationBatches);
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
function readRobustForecast(count) {
  const pairs = [];
  for (let i=0; i<132; i++) {
    const n = count(i);
    assert(Number.isSafeInteger(n) && n >= 0);
    if (n > 0) pairs.push([i,n]);
  }
  return pairs;
}
assert(longMatch || !existsSync(dir('long-build.json')), 'Use --long-match for frozen time comparisons');
const linkedSearch = flags[0] === '--linked-search' || treeValue || longMatch;
const treeBuild = treeValue ? read('tree-build.json') : null;
assert(treeValue || !existsSync(dir('tree-build.json')), 'Use --tree-value for advanced tree matches');
const mcts = existsSync(dir('mcts-build.json')) ? read('mcts-build.json') : null;
if (linkedSearch) assert(!mcts, 'Use a separate directory for the linked-search match');
const fixedOpening = mcts?.openingMode === 'frozen-prefix';
const decodePairedChoice = mcts?.sharedOpening && !fixedOpening
  ? (await import('./mcts-paired-choice.mjs')).decodePairedChoice : null;
const binaryIds = mcts ? Object.keys(mcts.builds) : baselineDuel ? [...versions,'die'] : versions;
const bytes = Object.fromEntries(binaryIds.map(id => [id, readFileSync(dir(id + '.wasm'))]));
const hashes = Object.fromEntries(binaryIds.map(id => [id, hash(bytes[id])]));
if (longMatch) {
  if (triple) {
    const extended = pooledStock && longBuild.budgets.after === 10000;
    if (baselineDuel) {
      assert.deepEqual(longBuild.versions,['老基线 5647a6f · 5 秒',extended?'新基线 · 10 秒':'新基线 · 5 秒']);
      assert.equal(hashes.before,'898039d0d486091735895c72e5e45a0ce0d13353f9bbb690aeecc850608137f4');
      assert.equal(hashes.die,longBuild.builds.die.wasmSha256);
      if(extended){
        assert.equal(hash(readFileSync(dir('paired-5s.json'))),longBuild.pairedSha256);
        assert.equal(hashes.after,longBuild.originalBuilds.after.wasmSha256);
        assert.equal(hashes.before,longBuild.originalBuilds.before.wasmSha256);
        assert.equal(longBuild.draftBudgetMs,5000);
      }
      assert.equal(hash(readFileSync(dir('die.cpp'))),longBuild.builds.die.sourceSha256);
    } else if (openingPick) {
      assert.deepEqual(longBuild.versions,['原选牌 5 秒','联动选牌 5 秒']);
      assert.equal(hashes.before,'668bc45c373dd73e80e2d3193473597790f8ac6e50ec6cc41391444d61952617');
    } else assert.deepEqual(longBuild.versions, ['初始基线 5 秒', adaptiveReview ? '动态复评版 5 秒' : advanceCheck ? '提前推进版 5 秒' : extended ? '未来收益合并版 10 秒' : pooledStock ? '未来收益合并版 5 秒' : zeroEarlyStock ? '前两轮资源零估值版 5 秒' : stockValue ? '资源重估版 5 秒' : chain ? '链路三动版 5 秒' : robust ? '稳健三动版 5 秒' : contrast ? '衔接改进版 5 秒' : '三动版 5 秒']);
    assert.deepEqual(longBuild.budgets, {before:5000, after:extended ? 10000 : 5000});
    assert.deepEqual(longBuild.difficulties, {before:'normal', after:'normal'});
  }
  assert([5000,15000].includes(longBuild.budgets.after) || (pooledStock && longBuild.budgets.after === 10000));
  assert([5000,8000,15000].includes(longBuild.budgets.before));
  assert.equal(new Set(longBuild.seeds).size, 50);
  for (const id of versions) {
    assert.equal(hashes[id], longBuild.builds[id].wasmSha256);
    assert.equal(hash(readFileSync(dir(id + '.cpp'))), longBuild.builds[id].sourceSha256);
    assert(['normal','hard'].includes(longBuild.difficulties[id]));
  }
}
if (treeValue) {
  assert.equal(treeBuild.difficulty, 'hard');
  assert.equal(treeBuild.completeDieBudgetMs, 5000);
  assert.equal(new Set(treeBuild.seeds).size, 50);
  for (const id of versions) {
    assert.equal(hashes[id], treeBuild.builds[id].wasmSha256);
    assert.equal(hash(readFileSync(dir(id + '.cpp'))), treeBuild.builds[id].sourceSha256);
  }
  for (const [name, expected] of Object.entries(treeBuild.headers))
    assert.equal(hash(readFileSync(dir(name))), expected);
}
if (mcts) {
  for (const id of binaryIds) assert.equal(hashes[id], mcts.builds[id].wasmSha256);
}
const productionFile = new URL('../src/game/wasm/white-castle.wasm', import.meta.url);
const frozenRulesHash = existsSync(dir('protocol.json')) ? read('protocol.json').rulesHash : null;
const frozenRules = versions.find(v=>hashes[v]===frozenRulesHash);
const official = linkedSearch ? bytes.before
  : mcts ? readFileSync(dir('rules.wasm')) : frozenRules ? bytes[frozenRules] : readFileSync(productionFile);
if (mcts) assert.equal(hash(official),mcts.rulesHash);
const linkedGames = Number(flags[2] ?? (treeValue || longMatch ? 100 : 10));
const seeds = treeValue || longMatch ? (treeBuild ?? longBuild).seeds.slice(0, linkedGames/2) : linkedSearch ? (linkedGames === 100
  ? Array.from({length:50}, (_, i) => 6123201 + i)
  : [6123101, 6123102, 6123103, 6123104, 6123105])
  : mcts?.seeds ?? [6112101, 6112102, 6112103, 6112104, 6112105];
const workers = linkedSearch ? Number(flags[1] ?? 4) : mcts?.workers ?? 4;
if (linkedSearch) {
  assert(flags.length <= 3 && [10, 100].includes(linkedGames) &&
    Number.isInteger(workers) && workers >= 1 && workers <= 10,
    'Usage: node scripts/run-resource-search-ab.mjs <directory> --linked-search [workers from 1 to 10] [10|100]');
}
const games = seeds.flatMap((seed, pair) => [0,1].map(candidateSeat => ({
  id: pair * 2 + candidateSeat + 1, seed, candidateSeat
})));
const components = ['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const spec = {seeds, games, workers, hashes, rulesHash:hash(official), components, resources, candidate:'资源兑现候选',
  config:{difficulty:'normal', humanFirst:true, dieSetup:'random-v1', yardSetup:'random'},
  completeDieBudgetMs:5000, method:'每个种子双方各执一席；每次完整骰子行动及连锁小选择共享 5 秒。每局独立 Wasm 实例，同局双方顺序搜索。各局开始选牌；记录全部合法操作与七项终分。'};
if (linkedSearch) Object.assign(spec, {
  candidate:'两动衔接与对手应手',
  versions:['当前基线','两动衔接与对手应手'],
  method:(linkedGames === 100 ? '50 个新种子各交换座位一次，按每 10 局分组。' : '五个新种子各交换座位一次。') +
    '每局从选牌开始，两个冻结的标准难度 Wasm 实例依次搜索。双方每次完整骰子行动和连锁选择共享 5 秒。两个核心逐步重放并核对合法动作、局面与七项终分。'
});
if (treeValue) {
  spec.config.difficulty = 'hard';
  Object.assign(spec, {treeValue, candidate:'估值版', versions:['进阶基线','估值版'],
    modelSha256:treeBuild.modelSha256, modelWeight:treeBuild.modelWeight,
    treeBuildHash:hash(readFileSync(dir('tree-build.json'))),
    method:'双方均启用进阶两动衔接搜索，按种子交换座位。每次完整骰子行动与连锁选择共用 5 秒。估值版在复评的下一行动起点用 CatBoost 估计分差，与推演终局分差等权。衔接已到终局时直接按实际计分。'});
}
if (longMatch) {
  const {versions, budgets, difficulties, method} = longBuild;
  spec.config.difficulty = difficulties.before;
  Object.assign(spec, {longMatch, versions, candidate:versions[1], budgets, difficulties, method,
    ...(triple ? {triple, tripleFields} : {}),
    ...(chain && {chain}),
    ...(advanceCheck && {advanceCheck}),
    ...(adaptiveReview && {adaptiveReview}),
    ...(openingPick && {openingPick, dieEngine:hashes.before}),
    ...(baselineDuel && {baselineDuel,baselineId:longBuild.baselineId,dieEngine:hashes.die}),
    ...(baselineDuel && budgets.after===10000 && {pairedSha256:longBuild.pairedSha256,draftBudgetMs:5000}),
    ...(pooledStock && {pooledStock}),
    ...(zeroEarlyStock && {zeroEarlyStock}),
    ...(stockValue && {stockValue,stockScale:longBuild.stockScale}),
    ...(contrast && {contrast}),
    ...(robust && {robust, robustForecast: '每动首次决策的 diagnostics.robustForecast 保存选中方案的复验样本（含备用应手），只记录非零的 [索引, 次数]。0–65 为对手首个放骰，66–131 为己方下一放骰。各段内按 (颜色 × 2 + 左右) × 11 + 点位编码，顺序同 C++ PlaceA。'}),
    completeDieBudgetMs:null, longBuildHash:hash(readFileSync(dir('long-build.json')))});
}
if (mcts) Object.assign(spec,{candidate:'MCTS 缓存与候选复用修复',routing:mcts.routing,
  source:'mcts-build.json',resourceDefinition:'完整骰子行动内五种资源有毛收入，且没有新增或晋升人物、家族分或影响力增加、新灯笼、换牌或新大名恩赏。开局选牌和轮末结算单独处理。'});
if (mcts?.sharedOpening) Object.assign(spec,{
  sharedOpening:true,
  candidate:mcts.candidate,
  versions:mcts.versions ?? ['旧版（缓存与候选复用已修复）','新版（扩展完整后续与配对终局复核）'],
  title:mcts.title ?? 'MCTS 完整后续与配对终局复核 · 十局换座对照',
});
const openingFiles = fixedOpening ? read('opening-prefixes/manifest.json') : null;
if (fixedOpening) {
  assert.deepEqual(openingFiles.seeds,seeds);
  assert.equal(openingFiles.openingSha256,hashes['opening-before']);
  assert.equal(openingFiles.rulesSha256,spec.rulesHash);
  assert.equal(openingFiles.completeDieBudgetMs,spec.completeDieBudgetMs);
  Object.assign(spec,{openingMode:mcts.openingMode,experiment:mcts.experiment,
    openingManifestHash:hash(readFileSync(dir('opening-prefixes/manifest.json'))),
    method:'每个种子用相同开局引擎完整下完一次选牌与首轮，双方每次完整骰子行动共享 5 秒。两场换座对局回放同一前缀，到达相同的第二轮起始局面才启用各自搜索。'});
}
function snapshot(state, seat) {
  const p = state.players[seat];
  return {resources:resources.map(r => p[r]), personnel:[p.courtiers.length, sum(p.courtiers.map(c => c.floor)), p.warriors.length, p.gardeners.length],
    point:p.point, influence:p.influence, lanterns:p.lanterns.length, card:p.card.id, favor:state.daimyo.taken.filter(i=>i===seat).length};
}
function isEnd(state, move) {
  return state.round !== move.round || state.turn !== move.turn || state.phase === 'round' || state.phase === 'over';
}
async function play(task) {
  const cores = Object.fromEntries(await Promise.all(binaryIds.map(async id => [id, await instantiateCore(bytes[id])])));
  const referee = await instantiateCore(official);
  // Keep separate per-seat caches even in a draft-only comparison.
  const candidateDie = openingPick ? await instantiateCore(bytes.before) : baselineDuel ? cores.die : null;
  const config = {...spec.config, seed:task.seed};
  const file=openingFiles?.files[task.seed];
  const prefix=file ? read('opening-prefixes/'+file.file) : null;
  if(prefix) {
    assert.equal(hash(readFileSync(dir('opening-prefixes/'+file.file))),file.sha256);
    assert.deepEqual(prefix.config,config);
  }
  let state = newGame(config), move;
  const actions = [], moves = [], decisions = [];
  const startTime = Date.now();
  const series = [[], []];
  const progress = () => save('live/' + task.id + '.json', {...task, moves:moves.length, step:actions.length,
    round:state.round, turn:state.turn, phase:state.phase, startTime, ...(treeValue || longMatch ? {series} : {})});
  progress();
  while (state.phase !== 'over') {
    assert(actions.length < 1800);
    const seat = state.actor, version = seat === task.candidateSeat ? 'after' : 'before';
    if (!move && state.phase === 'turn') {
      move = {seat, version, round:state.round, turn:state.turn, firstStep:actions.length,
        start:snapshot(state, seat), gain:resources.map(()=>0), spent:resources.map(()=>0), labels:[], coreMs:0, wallMs:0, cpuMs:0};
    }
    let action;
    if (state.phase === 'round') action = {type:'next'};
    else {
      const clock = performance.now(), cpu = process.cpuUsage();
      let decision;
      const diePhase=Boolean(move || moves.length);
      const engine=candidateDie && version==='after' && diePhase ? candidateDie : cores[version];
      // Difficulty is a search input. Never change the referee's state or the saved opening.
      if (longMatch) {
        const difficulty = spec.difficulties[version];
        decision = engine.choose({...state, config:{...state.config, difficulty}});
        if (openingPick || baselineDuel) {
          decision.engineHash=diePhase && version==='after' ? spec.dieEngine : hashes[version];
          if (!diePhase && state.phase==='draft' && version==='after') {
            const keys=['cards','packages','responses','screen','train','validate','rollouts','finalists','screenIndex','pickIndex'];
            decision.draft=Object.fromEntries(keys.map((key,i)=>[key,engine.exports.draft_stat(i)]));
            assert.equal(decision.draft.pickIndex,decision.action.index);
            assert.equal(decision.draft.cards,state.starts.length);
            assert.equal(decision.draft.responses,state.draftOrder.length===2 ? 2 : 1);
            assert.equal(decision.diagnostics.comparedRoots,state.starts.length);
          }
        }
        decision.searchDifficulty = difficulty;
      } else if (!mcts) decision=cores[version].choose(state);
      else if (state.round===1 && prefix) {
        decision=prefix.decisions[actions.length];
        assert.equal(decision.seat,seat);
        assert.equal(decision.phase,state.phase);
        assert.equal(decision.step,actions.length);
      } else if (state.round===1) {
        decision=chooseOpeningLink(cores['opening-'+version],state,true);
        decision.search='opening-link';
      } else {
        const core=cores['macro-'+version];
        decision=uniformDecision(core,state,spec.completeDieBudgetMs);
        decision.search='stochastic-macro';
        if (decision.roots.length) {
          assert.equal(decision.rootVisits,decision.rootLeafVisits+sum(decision.roots.map(r=>r.visits)));
          if (version==='after' && decision.rootVisits===decision.rootLeafVisits) assert.equal(decision.fallback,1);
        }
        if (decision.reusedVisits) {
          const r=core.run(state,14).reader;
          assert.equal(r.n(),1);
          decision.rootPlans=r.n();
        }
      }
      // Frozen opening decisions retain the timing of the single recorded search.
      const cpuUsed = process.cpuUsage(cpu);
      const wallMs = decision.wallMs ?? performance.now()-clock;
      const cpuMs = decision.cpuMs ?? (cpuUsed.user+cpuUsed.system)/1000;
      // Snapshot the last choose call before any further use of this Wasm instance.
      if (triple && version === 'after') {
        const stat = engine.exports.triple_stat;
        decision.diagnostics.triple = Object.fromEntries(tripleFields.map((key, i) => [key, stat(i)]));
        if (robust && move && actions.length === move.firstStep)
          decision.diagnostics.robustForecast = readRobustForecast(cores.after.exports.robust_count);
        checkTriple(decision.diagnostics);
      }
      if(decodePairedChoice && version==='after' && decision.search==='stochastic-macro' && decision.roots.length){
        const values=cores['macro-after'].run(state,21).reader.values;
        decision.pairedReview=decodePairedChoice(values);
      }
      if(mcts?.replyTrace && version==='after' && decision.search==='stochastic-macro' && decision.roots.length){
        const {op, fields}=mcts.replyTrace;
        const trace=cores['macro-after'].run(state,op).reader;
        assert.equal(trace.n(),1);
        decision.replySearch=Object.fromEntries(fields.map(field=>[field,trace.n()]));
        assert.equal(trace.index,trace.values.length);
      }
      if(mcts?.audit?.pairedDifferences && version==='after' && decision.search==='stochastic-macro' && decision.roots.length){
        const trace=cores['macro-after'].run(state,mcts.audit.pairedDifferences).reader;
        assert.equal(trace.n(),1);
        const node=trace.n(),reference=trace.n(),pairs=trace.n(),length=trace.n();
        const compared=[];
        for(let edge=0;edge<length;edge++) {
          const count=trace.n(),mean=trace.n(),error=trace.n();
          if(count)compared.push({edge,count,mean,error});
        }
        assert.equal(trace.index,trace.values.length);
        assert.equal(pairs,sum(compared.map(e=>e.count)));
        decision.pairedEndgames={node,reference,pairs,compared};
      }
      action = decision.action;
      if ((treeValue || longMatch) && move) {
        const d = decision.diagnostics;
        const budget = longMatch ? spec.budgets[version] : 5000;
        if (actions.length === move.firstStep && d.candidates > 1) {
          assert.equal(d.remainingMs, budget);
          assert.equal(d.allowanceMs, budget - 600);
        }
        assert(d.allowanceMs <= d.remainingMs && d.remainingMs <= budget);
        assert.equal(d.treeEvaluations !== undefined, treeValue && version === 'after');
      }
      decisions.push({step:actions.length, seat, version, round:state.round, turn:state.turn, phase:state.phase, wallMs, cpuMs, ...decision});
      if (move) {move.coreMs += decision.elapsedMs; move.wallMs += wallMs; move.cpuMs += cpuMs;}
    }
    if(prefix && state.round===1) assert.deepEqual(action,prefix.actions[actions.length]);
    const next = referee.advance(state, action);
    actions.push(action);
    if(prefix && state.round===1 && next.round===2) {
      assert.equal(actions.length,prefix.actions.length);
      const {log,...ruleState}=next;
      assert.equal(hash(JSON.stringify(ruleState)),prefix.round2StateHash);
    }
    if (move) {
      assert.equal(move.seat, seat);
      const old = snapshot(state, seat), end = snapshot(next, seat);
      for (let i=0; i<resources.length; i++) {
        const delta = end.resources[i] - old.resources[i];
        move.gain[i] += Math.max(0, delta);
        move.spent[i] += Math.max(0, -delta);
      }
      move.labels.push(formatAction(state, action).label);
      if (isEnd(next, move)) {
        move.end = end;
        move.endStep = actions.length;
        move.main = end.personnel.some((v,i)=>v>move.start.personnel[i]);
        move.other = end.point > move.start.point || end.influence > move.start.influence || end.lanterns > move.start.lanterns || end.card !== move.start.card || end.favor > move.start.favor;
        move.resource = !move.main && !move.other && move.gain.some(v=>v>0);
        if (treeValue || longMatch) {
          move.projection = sum(referee.scores(next)[seat]);
          series[seat === task.candidateSeat ? 0 : 1].push(move.projection);
        }
        moves.push(move);
        move = undefined;
      }
    }
    state = next;
    progress();
  }
  assert(!move);
  assert.equal(moves.length,18);
  if (treeValue || longMatch) {
    assert(series.every(row => row.length === 9));
    if (treeValue) assert(decisions.some(d => d.version === 'after' && d.diagnostics.treeEvaluations > 0));
  }
  for(const seat of [0,1]) assert.equal(moves.filter(m=>m.seat===seat).length,9);
  assert.equal(actions.filter(a=>a.type==='place').length,18);
  const scores = referee.scores(state), totals = scores.map(sum);
  const winner = totals[0] === totals[1] ? state.order[0] : Number(totals[1] > totals[0]);
  const saveData = {version:1, rulesVersion:2, config, actions};
  const replayPath = 'replays/game-' + task.id + '.json';
  save(replayPath, saveData);
  const check = verifyReplay(read(replayPath), referee, cores, scores);
  assert.deepEqual(check, state);
  save('games/game-' + task.id + '.json', {...task, hashes, scores, totals, winner, actionsVerified:actions.length, replayPath, moves, decisions, startTime, endTime:Date.now()});
  console.log(JSON.stringify({game:task.id, scores:totals, winner:winner===task.candidateSeat?'after':'before', verified:actions.length}));
}
function verifyReplay(replay, referee, cores, scores) {
  let check = newGame(replay.config);
  for (const action of replay.actions) {
    const legal = referee.actions(check);
    assert(legal.some(a=>JSON.stringify(a)===JSON.stringify(action)));
    const next = referee.advance(check, action);
    for (const id of binaryIds) {
      assert.deepEqual(cores[id].actions(check), legal);
      assert.deepEqual(cores[id].advance(check, action), next);
    }
    check = next;
  }
  assert.equal(check.phase, 'over');
  assert.deepEqual(referee.scores(check), scores);
  for(const id of binaryIds) assert.deepEqual(cores[id].scores(check), scores);
  return check;
}
async function verifyCompleted(task) {
  const game = read('games/game-' + task.id + '.json');
  assert.deepEqual(game.hashes, hashes);
  for (const key of Object.keys(task)) assert.equal(game[key], task[key]);
  assert.equal(game.replayPath, 'replays/game-' + task.id + '.json');
  const replay = read(game.replayPath);
  assert.deepEqual(replay.config, {...spec.config, seed:task.seed});
  assert.equal(replay.actions.length, game.actionsVerified);
  assert.equal(game.moves.length, 18);
  assert.deepEqual(game.decisions.map(d => d.action), replay.actions.filter(a => a.type !== 'next'));
  if (triple) {
    for (const decision of game.decisions) {
      if (decision.version === 'after') checkTriple(decision.diagnostics);
      else assert.equal(decision.diagnostics.triple, undefined);
    }
  }
  const cores = Object.fromEntries(await Promise.all(binaryIds.map(async id => [id,await instantiateCore(bytes[id])])));
  const end = verifyReplay(replay, cores.before, cores, game.scores);
  const totals = game.scores.map(sum);
  assert.deepEqual(game.totals, totals);
  assert.equal(game.winner, totals[0] === totals[1] ? end.order[0] : Number(totals[1] > totals[0]));
}
if (process.argv[3] === 'worker') {
  assert.deepEqual(read('protocol.json'), spec);
  await play(games[Number(process.argv[4])-1]);
} else {
  if (mcts) {
    if(mcts.sharedOpening) assert.equal(hashes['opening-before'],hashes['opening-after']);
    else assert.notEqual(hashes['opening-before'],hashes['opening-after']);
    assert.notEqual(hashes['macro-before'],hashes['macro-after']);
  } else assert.notEqual(hashes.before, hashes.after, 'The candidate and baseline must differ');
  for (const sub of ['games','replays','live']) mkdirSync(dir(sub), {recursive:true});
  if (existsSync(dir('protocol.json'))) assert.deepEqual(read('protocol.json'), spec);
  else save('protocol.json', spec);
  const pending = games.filter(g=>!existsSync(dir('games/game-' + g.id + '.json')));
  if (linkedSearch) {
    for (const task of games) if (!pending.includes(task)) await verifyCompleted(task);
  }
  const reports = chain
    ? (await import('./linked-chain-reports.mjs')).chainReports(output, games)
    : null;
  reports?.update();
  async function lane() {
    while (pending.length) {
      const task = pending.shift();
      await new Promise((done, fail) => {
        const child = spawn(process.execPath,[fileURLToPath(import.meta.url), output, 'worker', String(task.id), ...flags], {stdio:'inherit'});
        child.on('error', fail);
        child.on('exit', code=>code===0?done():fail(new Error('Game ' + task.id + ' exited ' + code)));
      });
      reports?.update();
    }
  }
  let monitor;
  if (linkedSearch) {
    renderMonitor(output);
    console.log('实时监控', dir('live.html'));
    if (process.env.WC_EXTERNAL_MONITOR !== '1')
      monitor = setInterval(() => renderMonitor(output), 2000);
  }
  try {
    await Promise.all(Array.from({length:workers}, lane));
  } finally {
    if (monitor) {
      clearInterval(monitor);
      renderMonitor(output);
    }
  }
  await reports?.finish();
}
