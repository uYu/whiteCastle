import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {createHash} from 'node:crypto';
import {Codec,Reader,instantiateCore} from '../src/game/wasm/bridge.ts';
import {chooseOpeningLink} from './opening-link.ts';
import {formatAction} from '../src/game/action-labels.ts';
const src='outputs/opening-select-value-20261118',paired='outputs/opening-prefix-paired-20261118',out='outputs/opening-ranking-20261119/nodes';
const json=p=>JSON.parse(read(p)),sha=b=>createHash('sha256').update(b).digest('hex'),eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const bytes=read(src+'/cores/new.wasm'),manifest=json(src+'/build.json');assert.equal(sha(bytes),manifest.builds.find(b=>b.name==='new').wasmSha256);
const audit=await instantiateCore(read(src+'/cores/audit.wasm'));
function sample(root,salt){
 if(salt==='archive')return root;
 const codec=new Codec(root),v=codec.encode();v.push(salt,0);
 new Float64Array(audit.exports.memory.buffer,audit.exports.input_ptr(),v.length).set(v);
 const n=audit.exports.run(7,v.length,1);assert(n>0);return codec.decode(new Reader(new Float64Array(audit.exports.memory.buffer,audit.exports.output_ptr(),n).slice()));
}
function runTarget(target,step,action,desired,actor,trace,reference){
 const summarize=c=>({i:c.index,n:c.visits,F:c.linkedVisits[actor],coverage:c.visits?c.linkSum[actor]/c.visits:null,conditional:c.linkedVisits[actor]?c.linkedProfit[actor]/c.linkedVisits[actor]:c.visits?c.mean:null,mean:c.visits?c.mean:null,cert:c.certified,path:c.path});
 const parents=[];
 for(const entry of trace.filter(t=>t.step<=step&&t.macroStart===target.macroStart&&t.diag.root>=0)){
  const offset=step-entry.step,required=reference.slice(entry.step,step);
  const compatible=entry.candidates.filter(c=>c.path.slice(0,offset).length===offset && eq(c.path.slice(0,offset),required));
  const matches=compatible.filter(c=>eq(c.path[offset],action));
  const factual=compatible.filter(c=>eq(c.path[offset],reference[step]));
  const short=entry.candidates.filter(c=>c.path.length<=offset&&eq(c.path,required.slice(0,c.path.length)));
  const eligible=matches.filter(c=>!entry.diag.activeDice||entry.diag.mainDone||!entry.diag.certificates||c.certified);
  const chosen=entry.candidates[entry.diag.chosen];
  parents.push({step:entry.step,macroStart:target.macroStart,nEdges:entry.candidates.length,compatible:compatible.length,shorter:short.length,chosen:summarize(chosen),chosenActuallyMatchesPrefix:eq(chosen.path.slice(0,offset),required)&&chosen.path.length>offset,match:matches.map(summarize),eligible:eligible.map(c=>c.index),factual:factual.map(c=>c.index),unvisited:eligible.filter(c=>!c.visits).length,coverage:entry.diag.chosenLinkRate,pendingTime:entry.diag.allowance});
 }
 return {id:target.id,step,action,desired,rootTurn:target.turn,calls:trace.filter(t=>t.macroStart===target.macroStart).map(t=>({step:t.step,root:t.diag.root,cache:t.diag.cacheHit,spent:t.diag.spentAfter,action:t.returned,sameAsReference:eq(t.returned,reference[t.step])})),parents};
}
const clockTick=.004, rows=[];
for(const game of [21,22]){
 const c=json(paired+'/case-'+game+'.json'),root=json(src+'/roots/case-'+game+'.json').state,actor=c.actor;
 for(const pair of c.pairs){
  const b=pair.branches[1],self=b.moves.filter(m=>m.actor===actor),first=self[0];
  const doubles=game===22?json(paired+'/case22-double.json').find(d=>d.salt===pair.salt).result:null;
  const corrected=doubles?.steps??b.forks.find(f=>f.own===1).found.forkSteps;
  const fact=b.steps.map(x=>x.a),step=corrected.findIndex((a,i)=>!eq(a,fact[i]));assert(step>=first.first&&step<first.end);
  const goals=[{id:'first',step,action:corrected[step],macroStart:first.first,turn:first.turn}];
  if(game===22){
   let s=sample(root,pair.salt),seen=new Set();
   for(let i=0;i<corrected.length;i++){
    if(s.actor===actor&&s.phase==='turn'&&!seen.has(s.turn)){seen.add(s.turn);if(seen.size===2){goals.push({id:'second-after-first-repair',step:i,action:corrected[i],macroStart:i,turn:s.turn});break;}}
    s=audit.advance(s,corrected[i]);
   }
  }
  let s=sample(root,pair.salt),tick=0;const core=await instantiateCore(bytes,()=>tick+=clockTick),trace=[];
  const reference=game===22?corrected:fact;
  let macroStart=-1,lastTurn=-1,draw='';
  for(let i=0;i<=goals.at(-1).step;i++){
   if(s.actor===actor&&s.phase==='turn'&&s.turn!==lastTurn){macroStart=i;lastTurn=s.turn;}
   if(s.actor===actor&&macroStart>=0){
    const d=chooseOpeningLink(core,s);assert(d.diagnostics.spentAfter<=10002);
    const possible=audit.actions(s);
    assert(possible.some(a=>eq(a,d.action)));
    trace.push({step:i,macroStart,diag:d.diagnostics,candidates:d.candidates.map(({example,openingScores,...e})=>e),returned:d.action});
    for(const t of goals.filter(t=>t.step===i)){
     assert(possible.some(a=>eq(a,t.action)));const x=runTarget(t,i,t.action,formatAction(s,t.action).label,actor,trace,t.id==='first'?fact:reference);
     const r={game,salt:pair.salt,actor,...x,decided:d.action,mode:d.diagnostics.root>=0?'search':d.diagnostics.cacheHit===2?'cached-path':'forced-or-expired',targetMatches:eq(d.action,t.action),legal:possible};rows.push(r);
     write(out+'/summary.json',JSON.stringify(rows,null,2));console.log(game,pair.salt,t.id,i,r.mode,r.parents.map(p=>[p.step,p.match.length,p.eligible.length,p.shorter]));
    }
   }
   s=audit.advance(s,reference[i]);
  }
  write(out+'/trace-'+game+'-'+pair.salt+'.json',JSON.stringify({game,salt:pair.salt,actor,reference,goals,clockTick,searchBuild:sha(bytes),method:'op6 stateful across forced reference history from first own die, cold at first die, deterministic virtual clock .004 per wc_now call. These are diagnostic reruns, not the original draft tree. Reference choices are forced even when search disagrees; cache may miss and replan using shared residual budget.',trace}));
 }
}
