import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from './uct-uniform.ts';
import type {Task,Game} from '../src/game/types.ts';
const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s'),root=resolve(process.env.WC_PLANNER_ROOT??join(parent,'performance/pooled'));
const baseline=resolve(process.env.WC_PLANNER_BASELINE??join(parent,'match/cores'));
function fixture(task:Task){
 const s=newGame({seed:9185,difficulty:'normal',humanFirst:true,yardSetup:'random'});
 s.phase='resolve';s.round=3;s.turn=5;s.actor=0;s.order=[1,0];s.draftOrder=[];
 s.players.forEach((p,i)=>{
  p.food=p.iron=p.pearl=p.coin=p.seal=p.point=p.influence=0;
  p.courtiers=[];p.gardeners=[];p.warriors=[];p.lanterns=[];p.turns=i===0?2:3;
 });s.pending=[task,{kind:'endTurn'}];return s;
}
const cases:{name:string;state:Game;optional?:boolean;first?:any;points?:number}[]=[];
const resources=fixture({kind:'resource',n:3});resources.players[0].food=7;resources.players[0].iron=6;resources.players[0].pearl=7;
cases.push({name:'only-one-resource-fits',state:resources,first:{type:'resource',resource:'iron'}});
cases.push({name:'free-group',state:fixture({kind:'group',effects:[{kind:'gain',resource:'point',n:1},{kind:'gain',resource:'coin',n:1}]}),first:{type:'choose',index:0},points:1});
cases.push({name:'mixed-free-and-unaffordable-payment',state:fixture({kind:'group',effects:[{kind:'gain',resource:'point',n:2},{kind:'pay',resource:'seal',n:1,effect:{kind:'gain',resource:'point',n:3}}]}),points:2});
const capped=fixture({kind:'choice',effects:[{kind:'gain',resource:'food',n:1},{kind:'gain',resource:'iron',n:1}]});capped.players[0].food=7;capped.players[0].iron=6;
cases.push({name:'choice-with-full-resource',state:capped,first:{type:'choose',index:1}});
for(const task of [{kind:'influence',n:1},{kind:'overflow',n:2},{kind:'pay',resource:'seal',n:1,effect:{kind:'gain',resource:'point',n:3}}] as Task[]){
 const s=fixture(task);s.players[0].seal=1;s.players[0].influence=5;cases.push({name:'optional-'+task.kind,state:s,optional:true});
}
const records:any[]=[];
for(const who of ['new','old']){
 // Reuse both instances across heterogeneous boundary fixtures.
 let aTicks=0,bTicks=0;
 const before=await instantiateCore(readFileSync(join(baseline,who+'.wasm')),()=>++aTicks*.02);
 const after=await instantiateCore(readFileSync(join(root,who+'.wasm')),()=>++bTicks*.02);
 for(const c of cases){
  let state=structuredClone(c.state);const chain:any[]=[];
  while(state.phase!=='over'){
   assert.ok(chain.length<50,c.name);
   assert.deepEqual(after.actions(state),before.actions(state));
   const d=uniformDecision(after,state,250),ref=uniformDecision(before,state,250);
   assert.deepEqual(d,ref,c.name+' full decision');
   assert.deepEqual(after.run(state,15).reader.values,before.run(state,15).reader.values);
   if(chain.length===0){if(c.first)assert.deepEqual(d.action,c.first,c.name);if(c.optional)assert.ok(d.roots.some(r=>r.action.type==='stop'),c.name);}
   const next=after.advance(state,d.action);assert.deepEqual(next,before.advance(state,d.action));
   chain.push(d.action);state=next;
  }
  if(c.points!==undefined)assert.equal(state.players[0].point,c.points);
  const r=after.run(state,19).reader;assert.equal(r.n(),1);const slots=r.n(),free=r.n(),live=r.n();assert.equal(slots,free);assert.equal(live,0);
  records.push({controller:who,case:c.name,completeDecisionAndPlanEquality:true,chain,finalScores:after.scores(state),slots,live});
 }
}
writeFileSync(join(root,'boundaries.json'),JSON.stringify({passed:true,records},null,2));console.log(JSON.stringify({passed:true,cases:records.length}));
