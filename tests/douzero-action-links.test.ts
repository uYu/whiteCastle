import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {instantiateCore,Codec} from '../src/game/wasm/bridge.ts';
import type {Task} from '../src/game/types.ts';
import {newGame} from '../src/game/engine.ts';
import {candidates} from '../scripts/douzero-worker.ts';
const root='outputs/douzero-action-links-20261109/core/after.wasm';
test('only public encoding changes; frozen candidates, C++ rules and hidden invariance match',async()=>{
 const old=await instantiateCore(readFileSync('outputs/douzero-board-20261108/core/after.wasm'),()=>0);
 const linked=await instantiateCore(readFileSync(root),()=>0);
 let checked=0,choices=0,linkedChoices=0,resources=0,trades=0,semanticChecks=0;
 const seeds=[904001,904002,904003];
 for(const seed of seeds){
  let state=newGame({seed,difficulty:'normal',humanFirst:true,yardSetup:'random'});
  for(let step=0;state.phase!=='over';step++){
   const a=candidates(old,state,32,40,step+1),b=candidates(linked,state,32,40,step+1);
   assert.deepEqual(b.entities.slice(0,-12),a.entities);
   assert.deepEqual(b.plans.map(p=>p.path),a.plans.map(p=>p.path));
   assert.deepEqual(b.plans.map(p=>p.boundary),a.plans.map(p=>p.boundary));
   assert.equal(a.nodes,b.nodes);assert.equal(a.roots,b.roots);
   for(let i=0;i<b.plans.length;i++){let current=state;for(let j=0;j<b.plans[i].features.length;j++){
    const before=a.plans[i].features[j],after=b.plans[i].features[j],masked=after.slice();
    if([2,8,11].includes(after[0]))masked.splice(5,2,-1,-1);
    assert.deepEqual(masked,before);
    if([8,11].includes(after[0])){
     const target=b.entities[after[5]];assert.equal(target[0],1);assert.equal(target[4],1);
     assert.equal(target[5],Math.round(after[1]*16)+1);assert.equal(target[1],1);
     if(after[0]===8)resources++;else{trades++;assert.equal(b.entities[after[6]][5],5);}
    }
    if(after[0]===2){choices++;if(after[5]>=0){linkedChoices++;assert.equal(b.entities[after[5]][0],6);}}
    if(after[0]===2&&semanticChecks<200){
     const pending=current.pending[0];assert.ok(pending.kind==='group'||pending.kind==='choice');
     const selected=pending.effects[Math.round(after[1]*16)],codec=new Codec(current);
     const effectKey=(effect:Task):number[]=>{const t=codec.task(effect);return [t[0],t[0]===16?(t[1]===state.actor?1:2):t[1]+1,t[2],t[4],...t.slice(5).flatMap(id=>effectKey(codec.effects[id]))];};
     const rowKey=(id:number):number[]=>{const row=b.entities[id],kids=b.entities.map((e,k)=>({e,k})).filter(({e})=>e[0]===6&&e[6]===id);return [row[4],row[5],Math.round(row[8]*100),kids.length,...kids.flatMap(({k})=>rowKey(k))];};
     assert.deepEqual(rowKey(after[5]),effectKey(selected),'Link must identify the exact chosen effect, including shifted group indices');semanticChecks++;
    }
    if(semanticChecks<200)current=old.advance(current,b.plans[i].path[j]);
   }}
   const hidden=structuredClone(state);hidden.rng=(hidden.rng+123456)>>>0;hidden.config.seed+=999;hidden.decks.forEach(d=>d.reverse());
   assert.deepEqual(candidates(linked,hidden,32,40,step+1),b);
   const legal=old.actions(state);assert.deepEqual(linked.actions(state),legal);
   const action=legal[(step*11+seed)%legal.length],next=old.advance(state,action);
   assert.deepEqual(linked.advance(state,action),next);state=next;checked++;
   assert.ok(step<1500);
  }
  assert.deepEqual(linked.scores(state),old.scores(state));
 }
 assert.ok(resources>0&&trades>0&&choices>0);assert.equal(linkedChoices,choices);
 assert.equal(semanticChecks,200);
 console.log(JSON.stringify({checkedStates:checked,choices,linkedChoices,resources,trades,semanticChecks}));
});
