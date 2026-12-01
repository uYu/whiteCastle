import assert from 'node:assert/strict';
import { existsSync,mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { newGame } from '../src/game/engine.ts';
import { history,referee,source,out,read,save,hash,checkedAdvance,walk } from './reply-loss-confirm.mjs';
import { loadReviewContinuation } from './mcts-resource-future.mjs';

const totalMs=350;
const dir=join(out,'screen','short-search'),dest=join(dir,'replays');
mkdirSync(dest,{recursive:true});
const manifest=read(join(source,'mcts-build.json'));
const bytes=['before','after'].map(side=>{const id='macro-'+side, buf=readFileSync(join(source,id+'.wasm'));assert.equal(hash(buf),manifest.builds[id].wasmSha256);return buf;});
const rules=await referee(),evaluate=await loadReviewContinuation('outputs/mcts-resource-review-20261121');
const stats=r=>({scores:r.scores,totals:r.totals,winner:r.winner,margin:r.margin});
const f16={width:16,work:2200,detailed:false},f48={width:48,work:12000,detailed:false};
const plan=[[1,133],[5,136],[7,120],[8,158],[9,155],[10,141],[6,126],
 [1,108],[5,88],[7,141],[8,95],[9,118],[10,105],[6,82]];
const archives=new Map();
function groupOf(path) {
  const roles=path.filter(a=>['warrior','garden','gate','climb'].includes(a.type));
  return roles.map(a=>a.type==='garden'?'garden'+a.index:a.type==='warrior'?'warrior'+a.yard:a.type==='climb'?'climb'+a.room:a.type).join('|')||'none';
}
async function run(h,step,forced,arm) {
  const seat=h.game.candidateSeat,end=walk(h,rules,step,forced).end;
  const engines=await Promise.all([0,1].map(i=>instantiateCore(bytes[Number(i===seat)])));
  let s=end;
  const acts=h.replay.actions.slice(0,step).concat(forced);
  const {uniformDecision}=await import('./uct-uniform.ts');
  const moves=[];
  while(s.phase!=='over') {
    assert.ok(acts.length<1600);
    let a={type:'next'};
    if(s.phase!=='round'){
      const d=uniformDecision(engines[s.actor],s,totalMs);a=d.action;
      const p=moves.at(-1);
      if(p&&p.round===s.round&&p.turn===s.turn&&p.seat===s.actor)assert.equal(d.spentBeforeMs,p.spent);
      assert.ok(d.allocatedMs<=d.remainingBeforeMs);
      moves.push({step:acts.length,round:s.round,turn:s.turn,seat:s.actor,spent:d.spentAfterMs});
    }
    s=checkedAdvance(rules,h.rolls,s,a);acts.push(a);
  }
  const file='replays/game-'+h.game.id+'-step-'+step+'-'+arm+'.json';
  save(join(dir,file),{...h.replay,actions:acts});
  const replay=read(join(dir,file));
  let check=newGame(replay.config);
  for(const a of replay.actions)check=checkedAdvance(rules,h.rolls,check,a);
  assert.deepEqual(check,s);
  const scores=rules.scores(s),totals=scores.map(r=>r.reduce((a,b)=>a+b,0));
  return {scores,totals,winner:totals[0]===totals[1]?s.order[0]:Number(totals[1]>totals[0]),margin:totals[seat]-totals[1-seat],
    replay:file,sha256:hash(readFileSync(join(dir,file))),maxAccountedMs:Math.max(0,...moves.map(x=>x.spent)),moves:moves.length};
}
for(const [game,step] of plan){
  const file=join(dir,'case-'+game+'-'+step+'.json');
  const previous=existsSync(file)?read(file):null;
  if(previous?.alternatives.length>=2)continue;
  if(!archives.has(game))archives.set(game,await history(game,rules));
  const h=archives.get(game),root=h.states[step],own=h.game.candidateSeat,t=read(join(out,'tree','g'+game+'-s'+step+'.json'));
  if(!t.verified)continue;
  const direct=read(join(out,'visited','case-'+game+'-'+step+'.json'));
  const base=walk(h,rules,step,direct.actual.path);
  const {steps:_,log:__,...at}=base.end;
  const eqNoSteps=hash(JSON.stringify(at));
  const chosen=t.rows.find(r=>r.parent===-1&&r.edge===t.selectedRootEdge);
  const pool=t.rows.map((row,index)=>({...row,index})).filter(r=>r.complete&&r.trajectoryVisits>0&&r.rootEdge!==t.selectedRootEdge&&r.exactEndpoint!==base.endpoint&&r.endpoint!==eqNoSteps);
  pool.sort((a,b)=>b.rootEstimate-a.rootEstimate||b.trajectoryVisits-a.trajectoryVisits||a.index-b.index);
  const boards=new Set(), ranked=[];
  for(const row of pool){
    if(boards.has(row.endpoint))continue;
    boards.add(row.endpoint);
    const visited=direct.scores.find(x=>x.endpoint===row.exactEndpoint);
    const fast=visited?.fast??stats(evaluate(root,row.path,f16));
    ranked.push({index:row.index,path:row.path,rootEdge:row.rootEdge,rootEstimate:row.rootEstimate,
      graphGap:chosen.estimate-row.rootEstimate,trajectoryVisits:row.trajectoryVisits,
      endpoint:row.exactEndpoint,footprint:groupOf(row.path),fast});
  }
  assert(ranked.length);
  const near=ranked.filter(r=>r.graphGap<=Math.max(3,ranked[0].graphGap+.5)).slice(0,28);
  if(near.length<2)for(const r of ranked.slice(0,2))if(!near.includes(r))near.push(r);
  for(const r of near)r.wide=stats(evaluate(root,r.path,f48));
  const best=[...near].sort((a,b)=>b.wide.margin-a.wide.margin||a.graphGap-b.graphGap||b.trajectoryVisits-a.trajectoryVisits);
  const chosenAlts=[],footprints=new Set();
  const add=(r,why)=>{if(!r||chosenAlts.includes(r)||chosenAlts.length>=4)return;chosenAlts.push(r);footprints.add(r.footprint);r.selectedBecause=why;};
  add(near[0],'nearest graph competitor');
  for(const kind of ['garden','warrior']){
    const candidates=best.filter(r=>r.footprint.includes(kind)&&!footprints.has(r.footprint));
    if(candidates.length)add(candidates[0],'competitive '+kind+' line');
  }
  for(const r of best)if(!footprints.has(r.footprint))add(r,'distinct personnel and fixed-work score');
  for(const r of best)add(r,'another competitive endpoint');
  const actual={...direct.actual,rootEstimate:chosen.estimate,short:previous?.actual.short??await run(h,step,direct.actual.path,'actual')};
  for(const alt of chosenAlts) {
    alt.short=previous?.alternatives.find(r=>r.index===alt.index)?.short??await run(h,step,alt.path,'tree'+alt.index);
    alt.labels=walk(h,rules,step,alt.path).labels;
  }
  save(file,{game,step,seat:own,round:root.round,turn:root.turn,actual,alternatives:chosenAlts,
    scope:'Only continuously visited exact endpoint rows in the verified historical tree, through a different ROOT edge from the actual choice. Distinct resulting boards and personnel branches sampled close to the chosen graph value. Nomination only.',
    budgetMs:totalMs,versions:manifest.versions,pool:ranked.length,near:near.length,hashes:h.game.hashes});
  console.log(game,step,'actual',actual.short.margin,'alts',chosenAlts.map(a=>[a.index,a.short.margin,a.graphGap.toFixed(2),a.trajectoryVisits]));
}
const table=[['局','首步0起','路线','版本','家族分','钱币与印章','剩余资源','影响力','家臣','武士','园丁','合计','重放']];
const index=[];
for(const [game,step] of plan) {
  const file='case-'+game+'-'+step+'.json';
  if(!existsSync(join(dir,file)))continue;
  const c=read(join(dir,file));
  for(const [id,a] of [['actual',c.actual],...c.alternatives.map(a=>['tree'+a.index,a])]) {
    assert.equal(hash(readFileSync(join(dir,a.short.replay))),a.short.sha256);
    for(let seat=0;seat<2;seat++)table.push([game,step,id,seat===c.seat?'新版':'旧版',...a.short.scores[seat],a.short.totals[seat],a.short.replay]);
  }
  index.push({game,step,summary:file,baseline:c.actual.short.margin,
    alternatives:c.alternatives.map(a=>({index:a.index,short:a.short.margin,visits:a.trajectoryVisits,estimateGap:a.graphGap}))});
}
const quote=v=>'"'+String(v).replaceAll('"','""')+'"';
writeFileSync(join(dir,'scores.csv'),'\uFEFF'+table.map(row=>row.map(quote).join(',')).join('\n')+'\n');
save(join(dir,'index.json'),{budgetMs:totalMs,positions:index.length,scoreRows:table.length-1,runs:(table.length-1)/2,index});
