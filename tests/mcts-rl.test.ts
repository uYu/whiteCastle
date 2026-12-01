import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
import {newGame,DEFAULT_CONFIG} from '../src/game/engine.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import {offlineFeatures,offlineValue} from '../scripts/uct-value-offline.ts';
const root='outputs/mcts-rl-20261107/runtime',bytes=readFileSync(root+'/mcts.wasm');
test('2.151-second outside-search wall outlier is recorded, core overrun is rejected without losing the result',()=>{
 for(const [coreMs,accepted]of [[1990,true],[2081,false]] as const){
  const run=spawnSync(process.execPath,['--experimental-strip-types','scripts/mcts-rl-worker.ts','--check-timing',JSON.stringify([{id:'dice:1',actor:0,round:1,turn:0,coreMs,wallMs:2151.471583}])],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);const q=JSON.parse(run.stdout);
  assert.equal(q.samplingAccepted,accepted);assert.equal(q.timingWarnings.length,1);assert.equal(q.maxWallMs,2151.471583);
 }
});
async function core(weights=new Float32Array(73760),training=0){
 let ticks=0;const c=await instantiateCore(bytes,()=>++ticks*.02),ex=c.exports as any;
 new Float32Array(ex.memory.buffer,ex.rl_weights_ptr(),73760).set(weights);assert.equal(ex.rl_reset(training,123),73760);return c;
}
test('trainable C++ prior and value agree with independent public-feature arithmetic',async()=>{
 const w=Float32Array.from({length:73760},(_,i)=>Math.sin(i*.17)*.04),c=await core(w);
 const manifest=JSON.parse(readFileSync('outputs/policy-search-gap-20261106/position-manifest.json','utf8'));
 const s=manifest.probes.find((p:any)=>p.round===2).state,f=offlineFeatures(c,s);
 const hidden=f.features.map(xs=>Array.from({length:16},(_,j)=>Math.tanh(xs.reduce((sum,[i,v])=>sum+w[i*16+j]*v,w[65536+j]))));
 const expected=50*hidden[0].reduce((sum,v,j)=>sum+(v-hidden[1][j])*w[65552+j],0);
 assert.ok(Math.abs(offlineValue(c,s).residual-expected)<.001);
 const r=c.run(s,20).reader;
 for(let i=0,n=r.n();i<n;i++){
  decodeAction(r);const actual=r.n(),af=Array.from({length:r.n()},()=>[r.n(),r.n()]);
  const projection=Array.from({length:16},(_,j)=>Math.tanh(af.reduce((sum,[index,value])=>sum+value*w[65568+index*16+j],0)));
  const logit=projection.reduce((sum,v,j)=>sum+v*hidden[s.actor][j],0)/4;
  assert.ok(Math.abs(actual-logit)<1e-5);
 }
 const changed=structuredClone(s);changed.rng^=0x5739;changed.decks.forEach((d:any[])=>d.reverse());
 assert.deepEqual(offlineFeatures(c,changed),f);
});
test('exchange unlocks a terminal reward, cached statistics and budget remain available',async()=>{
 const s=newGame({...DEFAULT_CONFIG,seed:9321});s.phase='resolve';s.round=3;s.turn=5;s.actor=0;s.draftOrder=[];s.order=[0,1];
 s.pending=[{kind:'pay',resource:'coin',n:2,effect:{kind:'gain',resource:'point',n:20}},{kind:'endTurn'}];
 s.players.forEach((p,i)=>{p.food=p.iron=p.pearl=p.coin=p.seal=p.point=p.influence=0;p.turns=i===0?2:3;p.courtiers=[];p.warriors=[];p.gardeners=[];p.lanterns=[];});
 s.players[0].seal=1;s.players[0].coin=1;
 const c=await core(),a=uniformDecision(c,s,1000);assert.deepEqual(a.action,{type:'trade',resource:'coin'});assert.equal(a.exactStop,1);
 const next=c.advance(s,a.action),b=uniformDecision(c,next,1000);
 assert.equal(b.action.type,'pay');assert.equal(b.cacheHit,1);assert.ok(b.roots.length>0&&b.roots.every(e=>e.visits>0));
 assert.equal(b.spentBeforeMs,a.spentAfterMs);assert.ok(b.remainingBeforeMs<=a.remainingAfterMs+1e-6);
 const terminal=c.advance(next,b.action),v=offlineValue(c,terminal);assert.equal(v.networkCalls,0);assert.equal(v.prediction0,20);
});
test('PUCT expands all legal roots and leaf estimates replace complete random rollouts',async()=>{
 const manifest=JSON.parse(readFileSync('outputs/policy-search-gap-20261106/position-manifest.json','utf8'));
 const s=manifest.probes.find((p:any)=>p.round===1).state,c=await core(),a=uniformDecision(c,s,1000);
 assert.ok(a.rollouts>0&&a.maxDepth>1);assert.equal(a.rolloutSteps,0);assert.equal(a.maxRolloutSteps,0);
 assert.ok(a.roots.every(e=>e.visits>0));assert.equal(a.roots.length,c.actions(s).length);
 assert.equal(a.rootVisits,a.rootLeafVisits+a.roots.reduce((n,e)=>n+e.visits,0));
 const changed=structuredClone(s);changed.decks.forEach((d:any[])=>d.reverse());changed.rng^=123;
 assert.deepEqual(uniformDecision(await core(),changed,1000),a);
});
