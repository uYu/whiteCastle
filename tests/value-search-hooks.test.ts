import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {Codec, Reader, instantiateCore, decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import {newGame, DEFAULT_CONFIG} from '../scripts/native-runtime.ts';
import type {Game} from '../src/game/types.ts';

// Opt in with fresh builds made by build-neural-value.mjs and a zero v3 model:
// WC_VALUE_HOOK_FIXTURES=/tmp/wc-value-hooks node --experimental-strip-types --test tests/value-search-hooks.test.ts
const fixtures = process.env.WC_VALUE_HOOK_FIXTURES;
const modes = ['default','candidate','rollout-boundary','completed','root-completed','future-completed'];
const cores = new Map<string,NativeCore>();
async function core(mode:string) {
  if (!cores.has(mode)) cores.set(mode, await instantiateCore(readFileSync(join(fixtures!,mode,'after.wasm'))));
  return cores.get(mode)!;
}
function invoke(core:NativeCore,s:Game,op:number,extra:number[]) {
  const input = new Codec(s).encode().concat(extra), e=core.exports;
  new Float64Array(e.memory.buffer,e.input_ptr(),input.length).set(input);
  const length=e.run(op,input.length,1);
  assert.ok(length>0,`diagnostic op ${op} rejected: ${length}`);
  return new Reader(new Float64Array(e.memory.buffer,e.output_ptr(),length).slice());
}
function prefix(r:Reader) { assert.deepEqual([r.n(),r.n(),r.n()],[1,4096,3]);return [r.n(),r.n()]; }
function candidate(r:Reader) {
  const status=r.n(), complete=r.n(), hash=[r.n(),r.n()];
  const defaultPosition=r.n(),defaultPriority=r.n(),neural=r.n(),configured=r.n(),length=r.n();
  const path=Array.from({length:length*5},()=>r.n());
  return {status,complete,hash,defaultPosition,defaultPriority,neural,configured,path};
}
function generate(core:NativeCore,s:Game) {
  const r=invoke(core,s,6,[128,128,200000,1000,0]);prefix(r);
  const nodes=r.n(),elapsed=r.n(),roots=r.n(),count=r.n();
  const candidates=Array.from({length:count},()=>candidate(r));
  assert.equal(r.index,r.values.length);
  return {nodes,elapsed,roots,candidates};
}
function state(terminal=false) {
  const s=newGame({...DEFAULT_CONFIG,seed:17001});
  s.phase='resolve';s.round=terminal?3:2;s.turn=terminal?5:2;s.actor=0;s.draftOrder=[];
  s.pending=[{kind:'resource',n:1},{kind:'endTurn'}];
  s.players.forEach((p,i)=>{p.turns=terminal?(i===0?2:3):1;p.seal=0;p.food=3+i;p.iron=1;p.pearl=1;});
  return s;
}

test('value-hook default preserves production choices under the same bounded clock',{skip:!fixtures},async()=>{
  for(const seed of [7,11,23]) {
    let t=0;
    const baseline=await instantiateCore(readFileSync(new URL('../src/game/wasm/white-castle.wasm',import.meta.url)),()=>t++);
    let u=0;
    const experimental=await instantiateCore(readFileSync(join(fixtures!,'default','after.wasm')),()=>u++);
    for(const s of [newGame({...DEFAULT_CONFIG,seed}),state()]) {
      t=u=0;
      const a=baseline.choose(s), b=experimental.choose(s);
      assert.deepEqual(b.action,a.action);
      assert.equal(b.nodes,a.nodes);
    }
  }
});

test('root completed hooks differ while draft continuations keep default priority',{skip:!fixtures},async()=>{
  const s=state();
  for(const mode of modes) {
    const result=generate(await core(mode),s);
    assert.ok(result.nodes>0 && result.roots>0);
    const complete=result.candidates.filter(c=>c.status===0);
    assert.ok(complete.length>=3,mode);
    for(const c of complete) {
      assert.equal(c.complete,1);assert.equal(c.neural,0);
      assert.equal(c.configured,['default','future-completed'].includes(mode)?c.defaultPosition:0,mode);
    }
    const draft=structuredClone(s);draft.round=1;draft.turn=0;draft.pending=[{kind:'resource',n:1}];
    // A final draft reward may already have an empty draft queue. A terminal
    // path is supplied explicitly, avoiding the legacy draft turnDone limit.
    const path=[8,0,0,0,0];
    const r=invoke(await core(mode),draft,7,[0,1,...path]);prefix(r);const c=candidate(r);
    assert.equal(c.configured,['candidate','rollout-boundary'].includes(mode)?0:c.defaultPosition,mode);
  }
});

test('single-path features are sparse and agree with the core encoder',{skip:!fixtures},async()=>{
  const c=await core('completed'),s=state(),plan=generate(c,s).candidates.find(p=>p.status===0)!;
  const r=invoke(c,s,7,[0,plan.path.length/5,...plan.path]);prefix(r);
  assert.deepEqual(candidate(r),plan);
  let end=s;
  const pathReader=new Reader(Float64Array.from(plan.path));
  while(pathReader.index<pathReader.values.length)end=c.advance(end,decodeAction(pathReader));
  const actual=c.run(end,4).reader;
  assert.deepEqual([actual.n(),actual.n()],[4096,3]);
  for(let p=0;p<2;p++) {
    const scores=Array.from({length:7},()=>r.n());
    assert.deepEqual(scores,Array.from({length:7},()=>actual.n()));
    assert.deepEqual(Array.from({length:7},()=>r.n()),[0,0,0,0,0,0,0]);
    const n=r.n();assert.ok(n>0&&n<=4096);
    const indices=new Set<number>(),dense=new Array(4096).fill(0);
    for(let i=0;i<n;i++) { const index=r.n(),value=r.n();assert.ok(index>=0&&index<4096);assert.ok(value!==0&&Number.isFinite(value));indices.add(index);dense[index]=value; }
    assert.equal(indices.size,n);
    assert.deepEqual(dense,Array.from({length:4096},()=>actual.n()));
  }
  assert.equal(r.index,r.values.length);
});

test('paired terminal reference uses C++ exact seven-category scores in every hook mode',{skip:!fixtures},async()=>{
  const s=state(true),c=await core('default'),plans=generate(c,s).candidates.filter(p=>p.status===0).slice(0,3);
  assert.equal(plans.length,3);
  const extra=[100000,1000,2,4,plans.length,...plans.flatMap(p=>[p.path.length/5,...p.path])];
  let expected:unknown;
  for(const mode of modes) {
    const r=invoke(await core(mode),s,8,extra);prefix(r);
    assert.equal(r.n(),2);assert.ok(r.n()>0);r.n();assert.equal(r.n(),plans.length);
    const result=plans.map(()=>{
      assert.equal(r.n(),0);assert.equal(r.n(),2);
      const outcomes=[r.n(),r.n()],scores=Array.from({length:14},()=>r.n());
      const diff=scores.slice(0,7).reduce((a,b)=>a+b,0)-scores.slice(7).reduce((a,b)=>a+b,0);
      assert.ok(outcomes.every(v=>v===(diff||.25)||v===(diff||-.25)));
      return {outcomes,scores};
    });
    assert.equal(r.index,r.values.length);
    if(expected)assert.deepEqual(result,expected);else expected=result;
  }
});

test('diagnostics ignore real hidden order and reject incomplete or illegal paths',{skip:!fixtures},async()=>{
  const c=await core('default'),s=state();
  const reordered=structuredClone(s);reordered.decks.forEach(deck=>deck.reverse());reordered.rng^=12345;
  const a=generate(c,s),b=generate(c,reordered);
  assert.deepEqual(a.candidates,b.candidates);
  const r=invoke(c,s,7,[0,1,99,0,0,0,0]);prefix(r);assert.equal(candidate(r).status,1);
  const start=newGame({...DEFAULT_CONFIG,seed:900});
  const legal=c.actions(start)[0];
  // A legal first draft path can require further resource choices. Inspect it
  // without treating a partial chain as a terminal-labelled candidate.
  const {encodeAction}=await import('../src/game/wasm/bridge.ts');
  const q=invoke(c,start,7,[0,1,...encodeAction(legal)]);prefix(q);
  const info=candidate(q);assert.ok([0,2,3].includes(info.status));
});
