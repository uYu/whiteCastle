import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { newGame } from '../../../src/game/engine.ts';
import { Reader, decodeAction, instantiateCore } from '../../../src/game/wasm/bridge.ts';
import { formatAction } from '../../../src/game/action-labels.ts';

const root=resolve(process.argv[2]||'outputs/robust-vs-5647a6f-5s-100-v1');
const file=name=>join(root,'plan-audit','alternative'+name);
const read=name=>JSON.parse(readFileSync(join(root,name)));
const core=await instantiateCore(readFileSync(join(root,'after.wasm')));
const summary=[0,1,2,3,4,5].flatMap(i=>readFileSync(file('-'+i+'.txt'),'utf8').trim().split('\n').map(JSON.parse))
  .sort((a,b)=>a.id-b.id||a.ply-b.ply);
assert.equal(summary.length,122);
const index=new Map();
for(const row of summary) {
 const g=read('games/game-'+row.id+'.json'),r=read(g.replayPath);
 const m=g.moves.filter(x=>x.seat===g.candidateSeat)[row.ply-1];
 assert(m.resource&&m.seat===row.seat);
 let s=newGame(r.config);
 for(const a of r.actions.slice(0,m.firstStep))s=core.advance(s,a);
 assert.equal(s.actor,row.seat);
 const reader=new Reader(Float64Array.from(row.path));
 const labels=[];
 for(let j=0;j<row.path.length;j+=5) {
  const a=decodeAction(reader);
  assert(core.actions(s).some(b=>isDeepStrictEqual(a,b)));
  labels.push(formatAction(s,a).label);
  s=core.advance(s,a);
 }
 row.label=labels.join(' → ');
 row.truncated=row.n>0&&s.round===m.round&&s.turn===m.turn&&s.phase!=='over'&&s.phase!=='round';
 row.actualLabel=m.labels.join(' → ');
 assert.equal(row.candidates>0,row.n===32);
 row.scores=[[],[]];
 const key=row.id+'-'+row.ply;
 assert(!index.has(key));index.set(key,row);
}
let count=0;
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const avg=xs=>sum(xs)/xs.length;
for(const i of [0,1,2,3,4,5]){
 const decoded=gunzipSync(readFileSync(file('-'+i+'.jsonl.gz'))).toString().trim().split('\n');
 for(const l of decoded) {
  const t=JSON.parse(l);
  assert(t.scores.every(v=>v.length===7));
  const row=index.get(t.id+'-'+t.ply);
  assert.equal(row.seat,t.seat);count++;
  if(t.policy===2)continue;
  assert(t.proposal===-1||t.proposal===row.winnerIndex);
  const rows=row.scores[t.policy];
  const p=rows[t.world]??= {salt:t.salt};
  assert.equal(p.salt,t.salt);
  p[t.proposal===-1?'resource':'direct']=[t.scores[row.seat],t.scores[1-row.seat]];
 }
}
for(const row of summary) {
 if(row.n)for(let i=0;i<2;i++){
  const xs=row.scores[i];
  assert.equal(xs.length,32);
  const margins=p=>sum(p[0])-sum(p[1]);
  const ds=xs.map(s=>margins(s.direct)-margins(s.resource));
  const suffix=i?'Alt':'';
  assert.equal(avg(ds),row['delta'+suffix]);
  assert.equal(ds.filter(x=>x>0).length,row['higher'+suffix]);
  const se=Math.sqrt(sum(ds.map(d=>(d-avg(ds))**2))/31/32);
  assert(Math.abs(se-row['se'+suffix])<1e-8);
  row['distinct'+suffix]=new Set(ds).size;
  for(const k of ['direct','resource'])
   row[k+'Score'+suffix]=[0,1].map(seat=>Array.from({length:7},(_,j)=>avg(xs.map(x=>x[k][seat][j]))));
 }
 delete row.scores;
}
writeFileSync(file('.tmp'),JSON.stringify(summary,null,2)+'\n');
renameSync(file('.tmp'),file('.json'));
const available=summary.filter(x=>x.n);
console.log({count,positions:summary.length,available:available.length,higher:available.filter(x=>x.delta>0).length,
  mean:avg(available.map(x=>x.delta)),meanAlt:avg(available.map(x=>x.deltaAlt)),
  both:available.filter(x=>x.delta>0&&x.deltaAlt>0).length,
  lowerBoth:available.filter(x=>x.delta<0&&x.deltaAlt<0).length});
writeFileSync(file('-protocol.json'),JSON.stringify({
  source:'../after.cpp', sourceSha256:read('long-build.json').builds.after.sourceSha256,
  run:'node --experimental-strip-types outputs/robust-vs-5647a6f-5s-100-v1/diagnostic/linked-plan-alternative.mjs outputs/robust-vs-5647a6f-5s-100-v1',
  experimentalUnit:'同一局、同一席位、同一整动开始前的公开局面。每个位置的两种后续策略共用 32 个留出情景。没有额外的 5 秒实战对局。',
  proposals:'从两份独立的公开重采样局面用 planTurn(128,72) 生成合法行动链，保留派人或晋升且能在首次揭示前或该步确定的前缀。优先覆盖同骰换点及不同点位，缺失时以合法动作深搜补候选。每处至多 8 条，不保证最优。',
  screening:'先在 4 个独立情景以 rolloutPolicy(12,2) 排序，前三再补 8 个。按平均终局净胜分确定直接推进方案。筛选与验证样本不重叠。',
  validation:'从原始动作链起点按记录的 salt 对原局面 sampleHidden 采样，分别执行实际原走法和筛选出的推进方案。首次翻牌时固定前缀截至翻牌动作，所有后续选择交给对应策略。双方和两条分支使用相同的冻结版 C++ rolloutPolicy。每条分支到终局后再逐步核验合法性及双方七项分。',
  streams:Array.from({length:6},(_,i)=>'alternative-'+i+'.jsonl.gz'),
  fields:{id:'原局编号',ply:'当前席位第几动，从 1 开始',seat:'原三动版席位，从 0 开始',policy:'0 为主验证宽 16、候选 2，1 为敏感性验证宽 8、候选 1，2 为筛选宽 12、候选 2',world:'情景序号，从 0 开始',salt:'传给冻结版 C++ sampleHidden 的 32 位无符号数',proposal:'-1 为实战纯拿，其余为对应直接推进候选编号',prefix:'本次固定前缀动作数，含可能揭示未知信息的最后一步',actions:'从情景开始直至终局的全部动作，每 5 个整数依次是 C++ Action 的 t a b c d',scores:'席位 0 和 1 的逐项得分',firstSeat:'终局顺位第一席位',delta:'平均分差变化，直接推进净胜分减纯拿净胜分，平分按 0',se:'情景内配对净胜分变化的均值标准误，不含搜索策略偏差',directScore:'直接推进的平均逐项分，顺序为本人、对手',resourceScore:'纯拿的平均逐项分，顺序为本人、对手',truncated:'固定前缀到公开揭示为止，剩余选择需要重新规划',Alt:'字段后缀表示敏感性策略'},
  components:read('protocol.json').components,rawRecords:count,
  limits:'数值仅表明某种后续模拟策略的偏好，不代表在线双方各用 5 秒的真实胜率。未找到直接推进方案时留空。重复情景可能产生相同结果，尤其在后期。',
},null,2)+'\n');
