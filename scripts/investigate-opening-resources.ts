// Replay a fixed ten-game sample. C++ owns legality, transitions and scores.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import type {Game,Action} from '../src/game/types.ts';

const source=resolve(process.argv[2]??'outputs/mcts-optimized-vs-yesterday-20261113-10s/match');
const root=resolve(process.argv[3]??'outputs/opening-resources-20261114');
const protocol=JSON.parse(readFileSync(join(source,'protocol.json'),'utf8'));
const ids=protocol.sampleGameIds??[1,2,13,14,25,26,37,38,49,50];assert.equal(ids.length,10);
mkdirSync(join(root,'replays'),{recursive:true});
const bytes=readFileSync(join(source,'cores/new.wasm'));
assert.equal(createHash('sha256').update(bytes).digest('hex'),protocol.builds.find((b:any)=>b.name==='new').wasmSha256);
const core=await instantiateCore(bytes),other=await instantiateCore(readFileSync(join(source,'cores/old.wasm')));
const db=new DatabaseSync(join(source,'run.sqlite3'),{readOnly:true});
const rows=db.prepare('SELECT game,payload FROM games ORDER BY game').all().filter(row=>ids.includes(row.game));db.close();assert.equal(rows.length,10);
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const snapshot=(s:Game,p:number)=>{const x=s.players[p];return {res:[x.food,x.iron,x.pearl,x.coin,x.seal],pieces:[x.courtiers.length,x.warriors.length,x.gardeners.length],floors:x.courtiers.reduce((a,c)=>a+c.floor,0),point:x.point,influence:x.influence,lanterns:x.lanterns.length,card:x.card.id,favors:s.daimyo.taken.filter(v=>v===p).length};};
const key=(a:Action)=>JSON.stringify(a),personActions=new Set(['garden','warrior','gate','climb']);
const games:any[]=[],fixtures:any[]=[];
let transitionChecks=0;
for(const row of rows){
 const saved=JSON.parse(inflateSync(row.payload as Uint8Array).toString());let state=newGame(saved.replay.config),macro:any=null;
 const macros:any[]=[];const decisions=new Map(saved.decisions.map((d:any)=>[d.step,d]));
 for(let step=0;step<saved.replay.actions.length;step++){
  const action=saved.replay.actions[step];
  if(!macro&&state.phase==='turn')macro={actor:state.actor,round:state.round,turn:state.turn,startStep:step,start:snapshot(state,state.actor),startState:state,gain:[0,0,0,0,0],spend:[0,0,0,0,0],opportunities:[],actions:[],decisions:[]};
  if(macro){
   if(!personActions.has(action.type)){
    const alternatives=core.actions(state).filter(a=>personActions.has(a.type));
    if(alternatives.length)macro.opportunities.push({step,chosen:action,alternatives});
   }
   const d:any=decisions.get(step);
   if(d){const roots=d.roots??[];macro.decisions.push({step,phase:d.phase,action:d.action,iterations:d.iterations,elapsedMs:d.elapsedMs,cacheHit:d.cacheHit,planLength:d.planLength,roots,horizon:d.trace?.horizon,stochastic:d.trace?.stochastic?{accepted:d.trace.stochastic.accepted,duplicates:d.trace.stochastic.duplicates,emitted:d.trace.stochastic.emitted}:undefined});}
  }
  const before=macro?snapshot(state,macro.actor):null,next=core.advance(state,action);
  assert.deepEqual(other.advance(state,action),next);transitionChecks++;
  if(macro){const end=snapshot(next,macro.actor);macro.actions.push({action,label:formatAction(state,action).label});
   end.res.forEach((n,i)=>{const delta=n-before!.res[i];macro.gain[i]+=Math.max(0,delta);macro.spend[i]+=Math.max(0,-delta);});
   if(next.turn!==macro.turn||next.round!==macro.round||next.phase==='round'||next.phase==='over'){
    const start=macro.start;macro.end=end;macro.endStep=step+1;
    macro.personnel=end.pieces.some((x,i)=>x>start.pieces[i])||end.floors>start.floors;
    macro.engine=end.point>start.point||end.influence>start.influence||end.lanterns>start.lanterns||end.card!==start.card||end.favors>start.favors;
    macro.resource=!macro.personnel&&!macro.engine&&macro.gain.some((n:number)=>n>0);
    macro.category=macro.personnel?'人物推进':macro.resource?'仅拿资源':macro.engine?'其他进展':'无进展';
    macro.controller=macro.actor===saved.newSeat?'new':'old';
    if(macro.round===1&&macro.controller==='new')fixtures.push({game:saved.game,seed:saved.seed,step:macro.startStep,category:macro.category,state:macro.startState,actions:macro.actions.map((x:any)=>x.action)});
    delete macro.startState;macros.push(macro);macro=null;
   }
  }
  state=next;
 }
 assert.equal(state.phase,'over');assert.equal(macros.length,18);const scores=core.scores(state);assert.deepEqual(scores,saved.scores);assert.deepEqual(other.scores(state),scores);
 const totals=scores.map(s=>s.reduce((a,b)=>a+b,0));assert.deepEqual(totals,saved.totals);
 for(const p of [0,1]){const mine=macros.filter(m=>m.actor===p);mine.forEach((m,i)=>{m.ownTurn=i+1;m.laterSpend=mine.slice(i+1).reduce((acc,n)=>acc.map((x:number,j:number)=>x+n.spend[j]),[0,0,0,0,0]);});}
 const file=`replays/game-${saved.game}.json`;writeFileSync(join(root,file),JSON.stringify(saved.replay,null,2)+'\n');
 games.push({game:saved.game,seed:saved.seed,newSeat:saved.newSeat,scores,totals,macros,replay:file});
}
const summary=Object.fromEntries(['new','old'].map(controller=>{const ms=games.flatMap(g=>g.macros.filter((m:any)=>m.controller===controller));return [controller,{label:protocol.labels[controller],byRound:[1,2,3].map(round=>{const m=ms.filter(m=>m.round===round);return {round,actions:m.length,resource:m.filter(m=>m.resource).length,personnel:m.filter(m=>m.personnel).length,other:m.filter(m=>m.engine&&!m.personnel).length};}),openingByOwnTurn:[1,2,3].map(ownTurn=>{const m=ms.filter(m=>m.ownTurn===ownTurn);return {ownTurn,resource:m.filter(m=>m.resource).length,noPersonnel:m.filter(m=>!m.personnel).length};}),openingResourceWithAvailablePerson:ms.filter(m=>m.round===1&&m.resource&&m.opportunities.length).length,openingDecisions:ms.filter(m=>m.round===1).map(m=>{const d=m.decisions.find((d:any)=>d.phase==='turn');const chosen=d?.roots.find((r:any)=>key(r.action)===key(d.action));return {game:games.find(g=>g.macros.includes(m)).game,step:m.startStep,category:m.category,iterations:d?.iterations,roots:d?.roots.length,visited:d?.roots.filter((r:any)=>r.visits>0).length,chosenRootVisits:chosen?.visits,maxRootVisits:d?.roots.length?Math.max(...d.roots.map((r:any)=>r.visits)):0,cutoffs:d?.horizon?.cutoffReturns,terminals:d?.horizon?.terminalReturns};})}];}));
const report={scope:'Fixed preselected ten archived matches; no new matches or strength claim.',source,sampleGameIds:ids,budgetMs:protocol.budgetMs,coreSha256:createHash('sha256').update(bytes).digest('hex'),transitionChecks,definitions:{resource:'Full dice action: positive resource/coin/seal gain with no personnel, promotion, point, influence, card, lantern or favor progress.',availability:'Explicit legal deployment/promotion alternatives on the actual archived chain only; not all alternative dice placements.'},summary,games};
writeFileSync(join(root,'analysis.json'),JSON.stringify(report,null,2)+'\n');
writeFileSync(join(root,'fixtures.json'),JSON.stringify(fixtures,null,2)+'\n');
console.log(JSON.stringify({summary,transitionChecks,fixtures:fixtures.filter(f=>f.category==='仅拿资源').map(({state,actions,...f})=>f)},null,2));
