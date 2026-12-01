import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {candidates,operation,game} from '../scripts/douzero-worker.ts';
const bytes=readFileSync('outputs/douzero-board-20261108/core/after.wasm');
test('public candidates ignore true hidden order/RNG, cover roots and replay through C++',async()=>{
 const core=await instantiateCore(bytes,()=>0);let state=newGame({seed:672121,difficulty:'normal',humanFirst:true,yardSetup:'random'});
 let checked=0,reveals=0;const bounds=[16,3,128,512,32,256,0,65];
 for(let step=0;state.phase!=='over';step++){
  const a=candidates(core,state,8,40,step+100),hidden=structuredClone(state);
  hidden.rng=(hidden.rng+123456)>>>0;hidden.config.seed+=999;
  hidden.decks.forEach(deck=>deck.reverse());
  const b=candidates(core,hidden,8,40,step+100);
  assert.deepEqual(a,b,'Actual hidden world must not influence observed features or candidates');
  for(const row of a.entities){row.forEach(x=>assert.ok(Number.isFinite(x)));for(const col of [0,1,2,3,4,5,7])assert.ok(row[col]>=0&&row[col]<bounds[col],`column${col}=${row[col]}`);assert.ok(row[6]<a.entities.length);}
  const legal=core.actions(state);assert.equal(new Set(a.plans.map(p=>JSON.stringify(p.path[0]))).size,legal.length);
  for(const plan of a.plans){let next=state;
   for(let j=0;j<plan.path.length;j++){
    const action=plan.path[j];assert.ok(core.actions(next).some(x=>JSON.stringify(x)===JSON.stringify(action)));
    const old=next;next=core.advance(next,action);
    if(old.rng!==next.rng||old.decks.some((d,i)=>d.length!==next.decks[i].length)){reveals++;assert.equal(j,plan.path.length-1);assert.equal(plan.boundary,2);}
   }
  }
  checked++;state=core.advance(state,legal[(step*7+3)%legal.length]);
  assert.ok(step<1500);
 }
 assert.ok(checked>30);assert.ok(reveals>0);
 const scores=core.scores(state),totals=scores.map(x=>x.reduce((a,b)=>a+b,0));
 assert.equal(operation(core,state,19).n(),totals[0]===totals[1]?state.order[0]:totals[0]>totals[1]?0:1);
 console.log(JSON.stringify({checkedStates:checked,revealBoundaries:reveals,totals}));
});
test('full async game: setup, 18 shared-budget dice macros, verified archives',async()=>{
 const core=await instantiateCore(bytes);
 const result=await game(core,core,{id:'validation',kind:'train',seed:672122,opponent:'self',seat:0,version:0,extra:8,epsilon:0},
  async()=>({index:0,q:0,version:0}),()=>{});
 assert.equal(result.macros.filter(m=>m.kind==='dice').length,18);
 assert.ok(result.frames.length>0);assert.ok(result.macros.some(m=>m.kind==='setup'));
 assert.ok(result.macros.every(m=>m.wallMs<2000));
});
