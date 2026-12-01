// Analyse completed match archives only; all legality, transitions and scores are C++.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync as read, writeFileSync as write, readdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import type {Game, Action, Save} from '../src/game/types.ts';

const out = resolve(process.argv[2] ?? 'outputs/main-action-match-20261116');
const protocol = JSON.parse(read(join(out, 'protocol.json'), 'utf8'));
const bytes = [read(join(out, 'before.wasm')), read(join(out, 'after.wasm'))];
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
assert.equal(sha(bytes[0]), protocol.baselineSha256);
assert.equal(sha(bytes[1]), protocol.currentSha256);
const [before, after] = await Promise.all(bytes.map(b => instantiateCore(b)));
const labels = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁'];
const resources = ['food', 'iron', 'pearl', 'coin', 'seal'] as const;
type Version = 'before' | 'after';
const names = {before: '基线', after: '新版'};
function snapshot(s: Game, actor: number) {
  const p = s.players[actor];
  return {res: resources.map(r => p[r]), people: [p.courtiers.length, p.warriors.length, p.gardeners.length],
    floors: p.courtiers.reduce((sum, c) => sum + c.floor, 0), point: p.point,
    influence: p.influence, card: p.card.id, lanterns: p.lanterns.length,
    favors: s.daimyo.taken.filter(p => p === actor).length};
}
type Snapshot = ReturnType<typeof snapshot>;
type Macro = {
  round: number; turn: number; actor: number; version: Version; startStep: number; endStep?: number;
  start: Snapshot; end?: Snapshot; gain: number[]; actions: Action[]; descriptions: string[];
  main?: boolean; resource?: boolean; other?: boolean; category?: string;
};
const games: any[] = [];
let transitions = 0;
for (const file of readdirSync(join(out, 'games')).filter(f => /^game-\d+\.json$/.test(f)).sort((a,b) => Number(a.match(/\d+/)![0])-Number(b.match(/\d+/)![0]))) {
  const game = JSON.parse(read(join(out, 'games', file), 'utf8'));
  assert.equal(game.currentSeat, (game.number-1)%2);
  assert.equal(game.seed, protocol.seeds[Math.floor((game.number-1)/2)]);
  assert.equal(game.baselineSha256, protocol.baselineSha256);
  assert.equal(game.currentSha256, protocol.currentSha256);
  const save: Save = JSON.parse(read(join(out, game.replay), 'utf8'));
  assert.equal(save.config.seed, game.seed);
  let s = newGame(save.config), macro: Macro | undefined;
  const macros: Macro[] = [];
  for (let step = 0; step < save.actions.length; step++) {
    const action = save.actions[step];
    assert.ok(before.actions(s).some(a => JSON.stringify(a) === JSON.stringify(action)), `Illegal saved action ${game.number}/${step}`);
    assert.deepEqual(before.actions(s), after.actions(s));
    if (!macro && s.phase === 'turn') {
      macro = {round: s.round, turn: s.turn, actor: s.actor,
        version: s.actor === game.currentSeat ? 'after' : 'before', startStep: step,
        start: snapshot(s, s.actor), gain: resources.map(() => 0), actions: [], descriptions: []};
    }
    const pre = macro && snapshot(s, macro.actor);
    const n = before.advance(s, action);
    assert.deepEqual(n, after.advance(s, action));
    if (macro) {
      assert.equal(s.actor, macro.actor, 'Round-end rewards must not enter a dice macro');
      const end = snapshot(n, macro.actor);
      resources.forEach((_, i) => macro!.gain[i] += Math.max(0, end.res[i] - pre!.res[i]));
      macro.actions.push(action);
      macro.descriptions.push(formatAction(s, action).label);
      if (n.round !== macro.round || n.turn !== macro.turn || n.phase === 'round' || n.phase === 'over') {
        macro.end = end; macro.endStep = step + 1;
        macro.main = end.people.some((v, i) => v > macro!.start.people[i]) || end.floors > macro.start.floors;
        macro.other = end.point > macro.start.point || end.influence > macro.start.influence ||
          end.card !== macro.start.card || end.lanterns > macro.start.lanterns || end.favors > macro.start.favors;
        macro.resource = !macro.main && !macro.other && macro.gain.some(v => v > 0);
        macro.category = macro.main ? '主行动' : macro.resource ? '只拿资源' : macro.other ? '其他进展' : '无上述进展';
        macros.push(macro); macro = undefined;
      }
    }
    s = n; transitions++;
  }
  assert.equal(s.phase, 'over'); assert.equal(macros.length, 18); assert.equal(macro, undefined);
  const scores = before.scores(s); assert.deepEqual(scores, after.scores(s));
  assert.deepEqual(scores.map(row => row.reduce((a,b) => a+b,0)), game.scores);
  assert.deepEqual(scores, game.breakdown.map((row: Record<string, number>) => labels.map(k => row[k])));
  const players = ([0,1] as const).map(actor => {
    const version: Version = actor === game.currentSeat ? 'after' : 'before';
    const mine = macros.filter(m => m.actor === actor), opening = mine.filter(m => m.round === 1);
    assert.equal(mine.length, 9); assert.equal(opening.length, 3);
    const resource = opening.filter(m => m.resource).length, main = opening.filter(m => m.main).length;
    return {actor, version, score: scores[actor], total: game.scores[actor], openingResource: resource,
      openingMain: main, openingNoMain: 3-main, allThreeResource: resource === 3, allThreeNoMain: main === 0};
  });
  games.push({number: game.number, seed: game.seed, currentSeat: game.currentSeat, players, macros,
    currentScore: game.currentScore, baselineScore: game.baselineScore, winnerVersion: game.winnerVersion,
    replay: game.replay, elapsedMs: game.elapsedMs, budget: game.macros.map((m: any) => ({version:m.version,round:m.round,turn:m.turn,coreMs:m.coreMs,wallMs:m.wallMs}))});
}
const sum = (xs: number[]) => xs.reduce((a,b) => a+b,0);
const mean = (xs: number[]) => xs.length ? sum(xs)/xs.length : 0;
const versions = (['before','after'] as const).map(version => {
  const players = games.flatMap(g => g.players.filter((p: any) => p.version === version));
  const times = games.flatMap(g => g.budget.filter((m: any) => m.version === version));
  const sorted = times.map((m:any) => m.coreMs).sort((a:number,b:number) => a-b);
  return {version, games: players.length, openingActions: players.length*3,
    openingResource: sum(players.map(p => p.openingResource)), openingNoMain: sum(players.map(p => p.openingNoMain)),
    openingMain: sum(players.map(p => p.openingMain)), allThreeResource: players.filter(p => p.allThreeResource).length,
    allThreeNoMain: players.filter(p => p.allThreeNoMain).length, meanScore: mean(players.map(p => p.total)),
    wins: games.filter(g => g.winnerVersion === version).length,
    meanScores: labels.map((_,i) => mean(players.map(p => p.score[i]))),
    meanDiceMs: mean(sorted), p95DiceMs: sorted[Math.floor(sorted.length*.95)] ?? 0,
    maxDiceMs: sorted.at(-1) ?? 0, overBudget50ms: sorted.filter((ms:number) => ms > 5050).length};
});
const seedPairs = protocol.seeds.map((seed: number) => {
  const pair = games.filter(g => g.seed === seed);
  const get = (v: Version) => pair.flatMap(g => g.players.filter((p:any) => p.version === v));
  const b = get('before'), a = get('after');
  const actions = pair.map(g => JSON.parse(read(join(out,g.replay),'utf8')).actions);
  return {seed, games: pair.length, identicalReplayActions: pair.length === 2 ? JSON.stringify(actions[0]) === JSON.stringify(actions[1]) : null,
    scoreDifference: mean(a.map(p => p.total))-mean(b.map(p => p.total)),
    resourceDifferencePp: 100*(sum(a.map(p=>p.openingResource))-sum(b.map(p=>p.openingResource)))/Math.max(1,pair.length*3),
    noMainDifferencePp: 100*(sum(a.map(p=>p.openingNoMain))-sum(b.map(p=>p.openingNoMain)))/Math.max(1,pair.length*3)};
});
function interval(key: string) {
  const clusters = seedPairs.filter((p:any) => p.games === 2);
  if (clusters.length !== 5) return null;
  const samples: number[] = [];
  function recur(depth:number, total:number) {
    if (depth === clusters.length) { samples.push(total/clusters.length); return; }
    for (const cluster of clusters) recur(depth+1, total+cluster[key]);
  }
  recur(0,0); samples.sort((a,b)=>a-b);
  return {method:'exact empirical bootstrap of 5 seed-pairs (3125 resamples), percentile 95%; exploratory',
    low:samples[Math.floor(.025*(samples.length-1))], high:samples[Math.ceil(.975*(samples.length-1))]};
}
const analysis = {complete: games.length === 10, completed: games.length, protocol, transitions,
  definitions:{resource: protocol.resourceDefinition, noMain: protocol.noMainActionDefinition,
    unit:'complete dice chain including trades and rewards; setup and round-end excluded',
    firstRound:'3 complete dice actions per version in each game; 30 per version over all 10 games'},
  versions, seedPairs, intervals:{scoreDifference:interval('scoreDifference'),resourceDifferencePp:interval('resourceDifferencePp'),noMainDifferencePp:interval('noMainDifferencePp')}, games};
if (analysis.complete) {
  assert.equal(new Set(games.map(g=>g.number)).size,10);
  assert.ok(seedPairs.every((p:any)=>p.games===2));
  assert.ok(versions.every(v=>v.openingActions===30));
}
write(join(out,'opening-analysis.json'),JSON.stringify(analysis,null,2));
const csv = (rows:unknown[][]) => '\ufeff'+rows.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\n')+'\n';
write(join(out,'game-scores.csv'),csv([['局','种子','版本','座位',...labels,'总分','首轮只拿资源/3','首轮无主行动/3','回放'],
  ...games.flatMap(g=>g.players.map((p:any)=>[g.number,g.seed,names[p.version as Version],p.actor,...p.score,p.total,p.openingResource,p.openingNoMain,g.replay]))]));
write(join(out,'dice-actions.csv'),csv([['局','种子','版本','轮','全局行动序号','分类','开始步','结束步','动作链'],
  ...games.flatMap(g=>g.macros.map((m:Macro)=>[g.number,g.seed,names[m.version],m.round,m.turn+1,m.category,m.startStep,m.endStep,m.descriptions.join(' → ')]))]));
const e = (s:unknown) => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const f = (n:number) => n.toFixed(2), pct=(n:number,d:number)=>d?`${n}/${d} (${(100*n/d).toFixed(1)}%)`:'—';
const rows = (xs:unknown[][]) => xs.map(row=>'<tr>'+row.map(v=>'<td>'+e(v)+'</td>').join('')+'</tr>').join('');
let page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>主行动近分偏好：十局对照</title><style>body{font:15px/1.7 system-ui;max-width:1450px;margin:30px auto;padding:0 20px;color:#243342;background:#f6f8fa}h1{font-size:27px}h2{font-size:21px;margin-top:30px}table{border-collapse:collapse;width:100%;background:white;font-size:13px;margin:14px 0}th,td{padding:7px;border:1px solid #d0d8df;text-align:right}th{background:#e4edf3}td:first-child{text-align:left}section{overflow:auto}a{color:#14599c}.note{background:#fff0cf;padding:14px}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>主行动近分偏好：十局换座对照</h1><p>${analysis.complete?'已完成':'进行中'}：${games.length}/10 局。5 个固定种子 ${protocol.seeds.join('、')}，每个种子交换座位各打一局。双方使用归档正式 Wasm、普通难度、真实时钟，每次完整骰子行动共享 5 秒上限；顺序运行。唯一行为改动为新版最终选择在半分区间内偏好实际完成主行动的候选。没有训练。</p><p>第一轮“只拿资源”按整个骰子行动链统计，包含兑换、支付、资源及奖励选择；该链有资源/钱币/印章收益，但没有人物派遣/晋升、直接分/影响力净增加、卡片/灯笼/大名奖励。另列“无主行动”，包含上述其他进展；开局选择和轮末自动结算不计入。</p><p><a href="protocol.json">预定协议</a> · <a href="opening-analysis.json">完整统计</a> · <a href="game-scores.csv">逐项得分 CSV</a> · <a href="dice-actions.csv">全部整动分类 CSV</a></p><h2>总体对照</h2><table><tr><th>指标</th><th>基线</th><th>新版</th></tr>`;
const [b,a] = versions;
page += rows([
  ['首轮只拿资源/完整行动',pct(b.openingResource,b.openingActions),pct(a.openingResource,a.openingActions)],
  ['首轮没有主行动/完整行动',pct(b.openingNoMain,b.openingActions),pct(a.openingNoMain,a.openingActions)],
  ['首轮三动全部只拿资源/局',pct(b.allThreeResource,b.games),pct(a.allThreeResource,a.games)],
  ['首轮三动都无主行动/局',pct(b.allThreeNoMain,b.games),pct(a.allThreeNoMain,a.games)],
  ['平均终局分',f(b.meanScore),f(a.meanScore)],['胜局（同分按先手）',b.wins,a.wins],
  ['平均整动实际耗时/秒',f(b.meanDiceMs/1000),f(a.meanDiceMs/1000)],
  ['整动耗时 P95 / 最大值（秒）',`${f(b.p95DiceMs/1000)} / ${f(b.maxDiceMs/1000)}`,`${f(a.p95DiceMs/1000)} / ${f(a.maxDiceMs/1000)}`],
  ['超过 5 秒 + 50ms 的整动',b.overBudget50ms,a.overBudget50ms],
]);
page += `</table><p class="note">5 个种子对只有很小的样本量；换座两局也共享种子。首轮行动比例和本批均分用于观察变化，不能据此证明普遍棋力提升。两版可能因为真实时钟而完成不同数量的搜索，后续局面也会彼此影响。均分差：新版−基线 ${f(a.meanScore-b.meanScore)} 分。</p><h2>按种子换座汇总</h2><table><tr><th>种子</th><th>已完成局数</th><th>均分差（新−旧）</th><th>首轮资源比例差/百分点</th><th>首轮无主行动比例差/百分点</th></tr>`;
page += rows(seedPairs.map((p:any)=>[p.seed,p.games,f(p.scoreDifference),f(p.resourceDifferencePp),f(p.noMainDifferencePp)]));
page += `</table><p>已完成的换座种子对中，${seedPairs.filter((p:any)=>p.identicalReplayActions === true).length} 对的完整动作记录相同。</p>`;
if (analysis.complete) {
  page += '<h2>种子对重采样区间</h2><p>按 5 个种子对整组重采样，枚举 3,125 种组合，给出探索性的 95% 百分位区间；不把 60 次首轮行动当作独立样本。5 组数据的区间本身也很不稳定；若五组差值相同，区间会退化，不能表示总体没有不确定性。</p><table><tr><th>指标（新版−基线）</th><th>观察差值</th><th>区间下限</th><th>区间上限</th></tr>';
  const ci = analysis.intervals;
  page += rows([
    ['平均终局分差',f(a.meanScore-b.meanScore),f(ci.scoreDifference!.low),f(ci.scoreDifference!.high)],
    ['首轮只拿资源差/百分点',f(100*(a.openingResource/a.openingActions-b.openingResource/b.openingActions)),f(ci.resourceDifferencePp!.low),f(ci.resourceDifferencePp!.high)],
    ['首轮无主行动差/百分点',f(100*(a.openingNoMain/a.openingActions-b.openingNoMain/b.openingActions)),f(ci.noMainDifferencePp!.low),f(ci.noMainDifferencePp!.high)],
  ])+'</table>';
}
page += '<h2>平均计分构成</h2><table><tr><th>项目</th><th>基线均分</th><th>新版均分</th><th>差</th></tr>';
page += rows(labels.map((label,i)=>[label,f(b.meanScores[i]),f(a.meanScores[i]),f(a.meanScores[i]-b.meanScores[i])]));
page += '</table><h2>全部对局逐项计分</h2><p>每局双方七项计分均由两版 C++ 重放核验；所有完整存档可导入游戏重放。</p>';
for (const g of games) {
  const base=g.players.find((p:any)=>p.version==='before'), curr=g.players.find((p:any)=>p.version==='after');
  page += `<h3>第 ${g.number} 局 · 种子 ${g.seed} · 新版座位 ${g.currentSeat}</h3><p>基线 ${base.total} 分，新版 ${curr.total} 分；胜者：${names[g.winnerVersion as Version]}。<a href="${e(g.replay)}">完整回放</a> · <a href="games/game-${g.number}.json">原始逐步计时与计分</a></p><section><table><tr><th>版本</th>${labels.map(l=>'<th>'+l+'</th>').join('')}<th>总分</th><th>首轮只拿资源/3</th><th>首轮无主行动/3</th></tr>`;
  page += rows([base,curr].map(p=>[names[p.version as Version],...p.score,p.total,p.openingResource,p.openingNoMain]));
  page += '</table></section><details><summary>全部 18 次完整骰子行动与首轮分类</summary><section><table><tr><th>轮</th><th>行动序号</th><th>版本</th><th>分类</th><th>动作链</th></tr>';
  page += rows(g.macros.map((m:Macro)=>[m.round,m.turn+1,names[m.version],m.category,m.descriptions.join(' → ')]));
  page += '</table></section></details>';
}
page += `<h2>核验</h2><p>已核验 ${transitions} 次 C++ 状态转移，全部合法动作和转移在两版间一致，逐局七项计分与原始对战记录一致。归档 baseline ${protocol.baselineSha256}；新版 ${protocol.currentSha256}。不生成截图。</p></html>`;
write(join(out,'index.html'),page);
console.log(JSON.stringify({complete:analysis.complete,completed:games.length,versions,seedPairs,intervals:analysis.intervals}));
