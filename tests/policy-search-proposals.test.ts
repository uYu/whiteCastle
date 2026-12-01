import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {proposalDecision} from '../scripts/policy-search-proposals.ts';

const root='outputs/policy-proposals-20261107';
const bytes=readFileSync(root+'/core/after.wasm');
const manifest=JSON.parse(readFileSync('outputs/policy-search-gap-20261106/position-manifest.json','utf8'));
const positions=manifest.probes.filter((p:any)=>p.arm==='heuristic-extra');
const key=(x:any)=>JSON.stringify(x);
const fixed=async()=>{let ticks=0;return instantiateCore(bytes,()=>++ticks*.001);};
const reveal=(a:any,b:any)=>a.rng!==b.rng||a.decks.some((d:any,i:number)=>d.length!==b.decks[i].length);

test('both modes share the union pool and select one C++ legal chain per root',async()=>{
  for(const p of [positions[0],positions[1],positions[3]]){
    const a=proposalDecision(await fixed(),p.state,{mode:0,total:1000});
    const b=proposalDecision(await fixed(),p.state,{mode:1,total:1000});
    const pool=(d:any)=>d.pool.map((c:any)=>({rootIndex:c.rootIndex,boundary:c.boundary,priority:c.priority,logit:c.logit,path:c.path}));
    assert.deepEqual(pool(a),pool(b));assert.deepEqual(a.originalIds,b.originalIds);assert.deepEqual(a.proposalIds,b.proposalIds);
    assert.equal(a.proposalWorlds,3);assert.ok(a.proposalPlans>0);assert.ok(a.proposalRoots>0);
    assert.equal(a.selectedCount,a.legalRoots);assert.equal(b.selectedCount,b.legalRoots);
    for(let i=0;i<a.legalRoots;i++){
      assert.equal(a.roots[i].baselinePoolId,a.originalIds[i]);
      assert.equal(b.roots[i].baselinePoolId,b.proposalIds[i]>=0?b.proposalIds[i]:b.originalIds[i]);
      assert.deepEqual(a.roots[i].extraPoolIds,[]);assert.deepEqual(b.roots[i].extraPoolIds,[]);
    }
    assert.equal(a.inferenceCalls,a.poolCount);assert.equal(b.inferenceCalls,b.poolCount);
    for(const d of [a,b])for(const c of d.pool.filter((x:any)=>x.active))assert.equal(c.visits,d.completeWorlds);
    a.pool.forEach((c:any,i:number)=>{if(c.visits&&b.pool[i].visits)assert.equal(c.firstOutcome,b.pool[i].firstOutcome);});
  }
});

test('real hidden order and RNG do not change proposals, logits or fixed-work search',async()=>{
  const state=positions[1].state,changed=structuredClone(state);
  changed.rng+=98173;changed.decks=changed.decks.map((d:any)=>d.toReversed());
  const a=proposalDecision(await fixed(),state,{mode:1,total:700});
  const b=proposalDecision(await fixed(),changed,{mode:1,total:700});
  assert.deepEqual(a,b);
});

test('every union prefix is legal and ends at its first reveal or public boundary',async()=>{
  const core=await fixed(),state=positions[0].state,d=proposalDecision(core,state,{mode:1,total:1000});
  for(const c of d.pool){
    let s=state;
    for(const [i,a] of c.path.entries()){
      assert.ok(core.actions(s).some(x=>key(x)===key(a)));
      const n=core.advance(s,a);
      if(reveal(s,n))assert.equal(i,c.path.length-1,'A hypothetical post-reveal action escaped');
      s=n;
    }
  }
  assert.ok(d.proposalPoolIds.every(id=>id>=0&&id<d.poolCount));
});

test('linked choices share balance and a repeated decision uses the public cache',async()=>{
  const core=await fixed(),state=positions[0].state;
  const first=proposalDecision(core,state,{mode:1,total:1000});
  const repeat=proposalDecision(core,state,{mode:1,total:1000});
  assert.equal(repeat.cacheHit,1);assert.deepEqual(repeat.action,first.action);
  assert.ok(repeat.allowanceMs<=first.remainingMs);
  const next=core.advance(state,first.action);
  if(next.round===state.round&&next.turn===state.turn){
    const linked=proposalDecision(core,next,{mode:1,total:1000});
    assert.ok(linked.allowanceMs<=repeat.remainingMs);
  }
  assert.equal(first.reservedMs,120);
});

test('exact deterministic final choices agree with independent C++ seven-category scores',async()=>{
  const replay=JSON.parse(readFileSync('outputs/policy-paired-search-20261106/heuristic-extra/game-6500000-candidate-seat-1.replay.json','utf8'));
  const ref=await instantiateCore(bytes);let s=newGame(replay.config);const states=[];
  for(const a of replay.actions){states.push(s);s=ref.advance(s,a);}
  const final=states.toReversed().find(x=>ref.actions(x).length>1&&ref.actions(x).some(a=>ref.advance(x,a).phase==='over'));
  assert.ok(final);
  const d=proposalDecision(await fixed(),final,{mode:1,total:1000});
  const exact=d.pool.filter(c=>c.exact);assert.ok(exact.length>0);
  for(const c of exact){let n=final;for(const a of c.path)n=ref.advance(n,a);
    assert.equal(n.phase,'over');const scores=ref.scores(n).map(row=>row.reduce((a,b)=>a+b,0));
    assert.equal(c.mean,scores[final.actor]-scores[1-final.actor]);}
});
