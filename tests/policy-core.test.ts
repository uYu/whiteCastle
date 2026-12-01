import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {policyCandidates} from '../scripts/policy-selfplay.ts';
import {policyFixtureState} from './build-policy-fixtures.ts';
// These integration fixtures are isolated C++ builds, never production Wasm.
// Build with tests/build-policy-fixtures.ts before selecting WC_POLICY_CORE_FIXTURES.
const fixtures=process.env.WC_POLICY_CORE_FIXTURES;
const options={width:32,count:32,maxNodes:50000,totalMacroBudgetMs:500,salt:0,temperature:1,unitRandom:.36};
async function core(mode='zero',clock=()=>performance.now()) {
  return instantiateCore(readFileSync(join(fixtures!,mode,'after.wasm')),clock);
}
function state() {
  return policyFixtureState();
}
const key=(value:unknown)=>JSON.stringify(value);
function reset(c:Awaited<ReturnType<typeof core>>) {
  const exports=c.exports as typeof c.exports & {reset_policy_core():number};
  assert.equal(exports.reset_policy_core(),0);
}

for(const mode of ['zero','v2zero']) {
test(`${mode}: C++ zero policy samples stable uniform softmax and greedy temperature zero`,{skip:!fixtures},async()=>{
  const c=await core(mode),s=state();
  const reply=policyCandidates(c,s,{...options,totalMacroBudgetMs:0});
  assert.equal(reply.candidates.length,c.actions(s).length);
  assert.ok(reply.candidates.every(p=>p.logit===0 && p.probability===1/reply.candidates.length));
  assert.equal(reply.chosenIndex,Math.floor(options.unitRandom*reply.candidates.length));
  const greedy=policyCandidates(c,s,{...options,totalMacroBudgetMs:0,temperature:0});
  assert.equal(greedy.chosenIndex,0);
  assert.deepEqual(greedy.candidates.map(p=>p.probability),greedy.candidates.map((_,i)=>i===0?1:0));
});

test(`${mode}: all legal roots survive exhausted budgets and narrow requested width/count`,{skip:!fixtures},async()=>{
  const c=await core(mode),s=state(),legal=c.actions(s).map(key).sort();
  const reply=policyCandidates(c,s,{...options,width:1,count:1,totalMacroBudgetMs:0});
  assert.equal(reply.remainingBeforeMs,0);assert.equal(reply.remainingAfterMs,0);
  assert.equal(reply.nodes,0);
  assert.deepEqual(reply.candidates.map(p=>key(p.prefix[0])).sort(),legal);
  assert.equal(reply.representedRootCount,reply.legalRootCount);
  assert.ok(reply.candidates.every(p=>p.prefix.length===1 && p.boundary===0));
});

test(`${mode}: candidate complete chains replay through the C++ rules and preserve legal-root coverage`,{skip:!fixtures},async()=>{
  const c=await core(mode),s=state(),reply=policyCandidates(c,s,options);
  const legal=c.actions(s).map(key).sort();
  assert.deepEqual([...new Set(reply.candidates.map(p=>key(p.prefix[0])))].sort(),legal);
  assert.ok(reply.candidates.some(p=>p.boundary===1 && p.prefix.length>1));
  for(const candidate of reply.candidates) {
    let end=s;
    for(const action of candidate.prefix) {
      assert.ok(c.actions(end).some(a=>key(a)===key(action)));
      end=c.advance(end,action);
    }
    if(candidate.boundary===1)assert.ok(end.turn!==s.turn || end.actor!==s.actor || end.phase==='round' || end.phase==='over');
  }
});
}

for(const mode of ['zero','v2context']) {
test(`${mode}: hidden future order and RNG cannot change public-prefix state/action features or logits`,{skip:!fixtures},async()=>{
  const s=state();s.pending=[{kind:'court',gate:false,climb:true},{kind:'endTurn'}];
  s.players[0].courtiers=[{floor:0,room:'gate'}];s.players[0].pearl=7;
  const changed=structuredClone(s);changed.rng^=0xdead;changed.decks.forEach(deck=>deck.reverse());
  let t=0;const a=await core(mode,()=>t+=.001);
  let u=0;const b=await core(mode,()=>u+=.001);
  const first=policyCandidates(a,s,options),second=policyCandidates(b,changed,options);
  assert.deepEqual(first.stateHash,second.stateHash);
  assert.deepEqual(first.stateFeatures,second.stateFeatures);
  assert.deepEqual(first.candidates,second.candidates);
  const revealed=first.candidates.filter(p=>p.boundary===2);assert.ok(revealed.length>0);
  for(const candidate of revealed) {
    let end=s;
    for(let i=0;i<candidate.prefix.length;i++) {
      const before=end;end=a.advance(end,candidate.prefix[i]);
      const reveal=before.rng!==end.rng || before.decks.some((deck,j)=>deck.length!==end.decks[j].length);
      assert.equal(reveal,i===candidate.prefix.length-1,'the first reveal must end the public prefix');
    }
  }
  // Starting features are independent of both the resulting revealed card and
  // the selected action; no sampled endpoint features are returned to a policy.
  const extracted=a.run(s,4).reader;assert.deepEqual([extracted.n(),extracted.n()],[4096,3]);
  const expected:number[][]=[];
  for(let p=0;p<2;p++) {for(let j=0;j<7;j++)extracted.n();const dense=Array.from({length:4096},()=>extracted.n());if(p===s.actor)dense.forEach((v,i)=>{if(v!==0)expected.push([i,v]);});}
  assert.deepEqual(first.stateFeatures,expected);
});

test(`${mode}: temporary Actor choices and changed budget parameters cannot refresh the macro budget`,{skip:!fixtures},async()=>{
  let time=0;const c=await core(mode,()=>time+=5),s=state();
  const first=policyCandidates(c,s,{...options,totalMacroBudgetMs:40});
  const switched=structuredClone(s);switched.actor=1;switched.steps++;
  const second=policyCandidates(c,switched,{...options,totalMacroBudgetMs:2000});
  assert.equal(second.remainingBeforeMs,first.remainingAfterMs);
  assert.ok(second.remainingAfterMs<=second.remainingBeforeMs);
  const next=structuredClone(switched);next.turn++;
  const third=policyCandidates(c,next,{...options,totalMacroBudgetMs:40});
  assert.equal(third.remainingBeforeMs,40);
  reset(c);
  const fourth=policyCandidates(c,s,{...options,totalMacroBudgetMs:40});
  assert.equal(fourth.remainingBeforeMs,40);
});

test(`${mode}: draft continuation and the first dice action get distinct macro allowances`,{skip:!fixtures},async()=>{
  let time=0;const c=await core(mode,()=>time+=5),s=state();
  s.round=1;s.turn=0;s.pending=[{kind:'resource',n:2}];
  const opening=policyCandidates(c,s,{...options,totalMacroBudgetMs:40});
  const continuation=structuredClone(s);continuation.steps++;continuation.actor=1;
  const linked=policyCandidates(c,continuation,{...options,totalMacroBudgetMs:40});
  assert.equal(linked.remainingBeforeMs,opening.remainingAfterMs);
  const dice=structuredClone(s);dice.phase='turn';dice.pending=[];
  const first=policyCandidates(c,dice,{...options,totalMacroBudgetMs:40});
  assert.equal(first.remainingBeforeMs,40);
});
}

test('nonzero action weights produce the expected C++ logit and stable softmax',{skip:!fixtures},async()=>{
  const model=JSON.parse(readFileSync(join(fixtures!,'linear','policy-model.json'),'utf8'));
  const index=model.testActionFeatureIndex;
  assert.ok(Number.isInteger(index));
  const c=await core('linear'),reply=policyCandidates(c,state(),{...options,totalMacroBudgetMs:0,temperature:.7});
  for(const candidate of reply.candidates) {
    const feature=candidate.actionFeatures.find(([i])=>i===index)?.[1]??0;
    // Fixture's sole active neuron is h=max(0,100+2*x), score=3*h-300.
    assert.ok(Math.abs(candidate.logit-(Math.max(0,100+2*feature)*3-300))<1e-4);
  }
  const maximum=Math.max(...reply.candidates.map(p=>p.logit));
  const exponentials=reply.candidates.map(p=>Math.exp((p.logit-maximum)/.7));
  const sum=exponentials.reduce((a,b)=>a+b,0);
  reply.candidates.forEach((p,i)=>assert.ok(Math.abs(p.probability-exponentials[i]/sum)<1e-12));
  let cumulative=0;const expected=reply.candidates.findIndex(p=>(cumulative+=p.probability)>options.unitRandom);
  assert.equal(reply.chosenIndex,expected);
});

test('C++ bilinear tanh logits match mathematical inference and reverse the same candidates with public state',{skip:!fixtures},async()=>{
  const model=JSON.parse(readFileSync(join(fixtures!,'v2context','policy-model.json'),'utf8'));
  const manifest=JSON.parse(readFileSync(join(fixtures!,'v2context','wasm-build.json'),'utf8'));
  assert.equal(manifest.policyVersion,2);assert.equal(manifest.policyDiagnosticVersion,1);
  assert.equal(manifest.head,'bilinear-tanh');assert.equal(manifest.scoreScale,model.scoreScale);
  const c=await core('v2context');
  const replies=model.testContextFood.map((food:number)=>policyCandidates(c,policyFixtureState(food),{...options,totalMacroBudgetMs:0}));
  const [low,high]=replies;
  assert.deepEqual(low.candidates.map((p:any)=>p.actionFeatures),high.candidates.map((p:any)=>p.actionFeatures));
  assert.deepEqual(low.candidates.map((p:any)=>p.prefix),high.candidates.map((p:any)=>p.prefix));
  for(const reply of replies) {
    const hidden=model.b1.map((bias:number,j:number)=>Math.tanh(bias+reply.stateFeatures.reduce((sum:number,[i,x]:[number,number])=>sum+x*model.ws[i][j],0)));
    for(const candidate of reply.candidates) {
      const action=Array.from({length:16},(_,j)=>Math.tanh(candidate.actionFeatures.reduce((sum:number,[i,x]:[number,number])=>sum+x*model.wa[i][j],0)));
      const expected=model.b2+model.scoreScale*hidden.reduce((sum:number,x:number,j:number)=>sum+x*action[j]*model.w2[j],0)/4;
      assert.ok(Number.isFinite(candidate.logit));
      assert.ok(Math.abs(candidate.logit-expected)<3e-6,`${candidate.logit} versus ${expected}`);
      const bound=Math.abs(model.b2)+model.scoreScale*model.w2.reduce((sum:number,x:number)=>sum+Math.abs(x),0)/4;
      assert.ok(Math.abs(candidate.logit)<=bound);
    }
    const maximum=Math.max(...reply.candidates.map((p:any)=>p.logit));
    const exps=reply.candidates.map((p:any)=>Math.exp(p.logit-maximum));
    const sum=exps.reduce((a:number,b:number)=>a+b,0);
    reply.candidates.forEach((p:any,i:number)=>assert.ok(Math.abs(p.probability-exps[i]/sum)<1e-12));
  }
  const lowest=low.candidates.reduce((best:any,p:any)=>p.logit<best.logit?p:best);
  const highest=low.candidates.reduce((best:any,p:any)=>p.logit>best.logit?p:best);
  assert.ok(highest.logit-lowest.logit>.1,'Fixture needs a meaningful preference');
  const highLowest=high.candidates.find((p:any)=>key(p.prefix)===key(lowest.prefix));
  const highHighest=high.candidates.find((p:any)=>key(p.prefix)===key(highest.prefix));
  assert.ok(highLowest.logit>highHighest.logit,'Public resource context must reverse the same two candidate logits');
});
