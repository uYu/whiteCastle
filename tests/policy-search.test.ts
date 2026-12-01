import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {policyCandidates} from '../scripts/policy-selfplay.ts';
import {guidedDecision} from '../scripts/policy-search.ts';

const path=process.env.WC_POLICY_SEARCH_CORE;
const bytes=path?readFileSync(resolve(path)):undefined;
const replayPath=process.env.WC_POLICY_SEARCH_REPLAY;
async function realStates(){
  const core=await instantiateCore(bytes!);
  const save=JSON.parse(readFileSync(resolve(replayPath!),'utf8'));
  let state=newGame(save.config);const states=[state];
  for(const a of save.actions){state=core.advance(state,a);states.push(state);}
  return {core,states};
}
test('guided search uses exact frozen policy logits; uniform arm only changes priors',{skip:!bytes},async()=>{
  const state=newGame({seed:6300000,difficulty:'normal',humanFirst:true,yardSetup:'random'});
  const [core,policy,uniform]=await Promise.all([instantiateCore(bytes!),instantiateCore(bytes!),instantiateCore(bytes!)]);
  const original=policyCandidates(policy,state,{width:64,count:128,maxNodes:1000000000,totalMacroBudgetMs:0,salt:state.round*113+state.turn*17,temperature:1,unitRandom:.5});
  const learned=guidedDecision(core,state,{total:0}),control=guidedDecision(uniform,state,{total:0,mode:0});
  assert.equal(learned.candidates,original.candidates.length);assert.equal(learned.legalRoots,core.actions(state).length);
  assert.deepEqual(learned.trials.map(t=>t.root),original.candidates.map(c=>c.prefix[0]));
  for(let i=0;i<learned.candidates;i++){
    assert.ok(Math.abs(learned.trials[i].logit-original.candidates[i].logit)<1e-10);
    assert.ok(Math.abs(learned.trials[i].prior-original.candidates[i].probability)<1e-10);
    assert.ok(Math.abs(control.trials[i].prior-1/control.candidates)<1e-12);
  }
  assert.deepEqual(control.trials.map(t=>t.logit),learned.trials.map(t=>t.logit));
});
test('hidden deck order and real future RNG do not affect policy prior',{skip:!bytes},async()=>{
  const state=newGame({seed:6300001,difficulty:'normal',humanFirst:true,yardSetup:'random'});
  const hidden=structuredClone(state);hidden.rng^=1234567;hidden.decks.forEach(d=>d.reverse());
  const [a,b]=await Promise.all([instantiateCore(bytes!),instantiateCore(bytes!)]);
  const x=guidedDecision(a,state,{total:0}),y=guidedDecision(b,hidden,{total:0});
  assert.deepEqual(x.trials,y.trials);assert.deepEqual(x.action,y.action);
});
test('actual search visits and terminal values ignore hidden future under equal work',{skip:!bytes},async()=>{
  const state=newGame({seed:6300003,difficulty:'normal',humanFirst:true,yardSetup:'random'});
  const hidden=structuredClone(state);hidden.rng^=7654321;hidden.decks.forEach(d=>d.reverse());
  const fixed=async()=>{let ticks=0;return instantiateCore(bytes!,()=>++ticks*.001);};
  const a=await fixed(),b=await fixed();
  const x=guidedDecision(a,state,{total:200}),y=guidedDecision(b,hidden,{total:200});
  assert.ok(x.rollouts>0);assert.equal(x.rollouts,y.rollouts);assert.equal(x.nodes,y.nodes);
  assert.deepEqual(x.trials,y.trials);assert.deepEqual(x.action,y.action);
});
test('search reaches real terminal rollouts and linked calls share remaining time',{skip:!bytes},async()=>{
  const state=newGame({seed:6300002,difficulty:'normal',humanFirst:true,yardSetup:'random'});
  const core=await instantiateCore(bytes!);
  const first=guidedDecision(core,state,{total:150});
  assert.ok(first.rollouts>0);assert.ok(first.inferenceCalls>0);assert.ok(first.selectedVisits>0);
  assert.ok(core.actions(state).some(a=>JSON.stringify(a)===JSON.stringify(first.action)));
  const next=core.advance(state,first.action),second=guidedDecision(core,next,{total:150});
  // A draft choice itself starts a different setup macro; test only a linked choice.
  if(next.phase==='resolve')assert.ok(second.remainingBeforeMs<=first.remainingAfterMs+1e-6);
  assert.ok(first.elapsedMs<=175);assert.ok(second.elapsedMs<=175);
});
test('real dice chain budget is not renewed after an unexpected linked branch',{skip:!bytes||!replayPath},async()=>{
  const {core,states}=await realStates();
  const state=states.find(s=>s.phase==='turn'&&core.actions(s).some(a=>{
    const n=core.advance(s,a);return n.phase==='resolve'&&n.round===s.round&&n.turn===s.turn;
  }));assert.ok(state);
  const first=guidedDecision(core,state,{total:150});assert.ok(first.rollouts>0);assert.ok(first.elapsedMs>=110);
  const action=core.actions(state).find(a=>{
    const n=core.advance(state,a);return n.phase==='resolve'&&n.round===state.round&&n.turn===state.turn;
  });assert.ok(action);
  const next=core.advance(state,action),linked=guidedDecision(core,next,{total:150});
  assert.ok(linked.remainingBeforeMs<=first.remainingAfterMs+1e-6);
});
test('deterministic terminal continuations agree with actual C++ totals',{skip:!bytes||!replayPath},async()=>{
  const {core,states}=await realStates();
  const probe=await instantiateCore(bytes!,()=>0); // Fixed work only for the independent oracle.
  let fixture:any;
  for(const state of states.slice().reverse()){
    if(state.phase==='over'||core.actions(state).length<2)continue;
    if(!core.actions(state).some(a=>core.advance(state,a).phase==='over'))continue;
    const reply=policyCandidates(probe,state,{width:64,count:128,maxNodes:1000000000,totalMacroBudgetMs:5000,salt:state.round*113+state.turn*17,temperature:1,unitRandom:.5});
    const margins=[];
    for(const candidate of reply.candidates){
      let n=state,chance=false;
      for(const a of candidate.prefix){const next=core.advance(n,a);chance ||= next.rng!==n.rng||next.decks.some((d,i)=>d.length!==n.decks[i].length);n=next;}
      if(n.phase!=='over'||chance)break;
      const scores=core.scores(n).map(r=>r.reduce((x,y)=>x+y,0));margins.push(scores[state.actor]-scores[1-state.actor]);
    }
    if(margins.length===reply.candidates.length){fixture={state,margins};break;}
  }
  assert.ok(fixture,'Replay must contain an all-terminal candidate set');
  const decision=guidedDecision(core,fixture.state,{total:100});
  assert.equal(decision.selectedMean,Math.max(...fixture.margins));
  assert.equal(decision.comparedRoots,core.actions(fixture.state).length);
  assert.ok(decision.trials.every(t=>t.exact));
});
