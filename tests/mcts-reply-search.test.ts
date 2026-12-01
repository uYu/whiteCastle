import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {DEFAULT_CONFIG,newGame} from '../src/game/engine.ts';
import type {Action,Game,Task} from '../src/game/types.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';

const development='outputs/mcts-reply-current';
const directory=process.env.WC_REPLY_CORE_DIR??(existsSync(join(development,'macro-after.wasm'))?development:'outputs/mcts-reply-ab-v1');
const candidate=join(directory,'macro-after.wasm');
const built=existsSync(candidate);
if(process.env.WC_REPLY_CORE_DIR)assert.ok(built,'Missing candidate '+candidate);
const options={skip:!built};
const referee=()=>instantiateCore(readFileSync('src/game/wasm/white-castle.wasm'));
function searcher() {
  let calls=0;
  return instantiateCore(readFileSync(candidate),()=>++calls*.01);
}
function trace(core:NativeCore,s:Game) {
  const {reader:r}=core.run(s,22);
  assert.equal(r.n(),1);
  const d={transpositionHits:r.n(),opponentDecisions:r.n(),publicReplans:r.n(),completedWorlds:r.n(),
    rootValue:r.n(),rootEdgesWithReply:r.n(),comparisons:r.n()};
  assert.equal(r.index,r.values.length);
  return d;
}
function beforeFinalScore(perspective:number,pending:Task[]):Game {
  const s=newGame({...DEFAULT_CONFIG,seed:91081});
  s.phase='resolve';s.round=3;s.turn=5;s.actor=perspective;s.order=[1-perspective,perspective];s.draftOrder=[];
  s.pending=[...pending,{kind:'endTurn'}];
  s.players.forEach((p,i)=>{
    p.food=p.iron=p.pearl=p.seal=p.point=p.coin=p.influence=0;
    p.turns=i===perspective?2:3;p.courtiers=[];p.warriors=[];p.gardeners=[];p.lanterns=[];
  });
  return s;
}
function contestedFavors(perspective:number) {
  const opponent=1-perspective;
  const s=beforeFinalScore(perspective,[{kind:'favor'},{kind:'actor',player:opponent},
    {kind:'favor'},{kind:'actor',player:perspective}]);
  s.daimyo.effects=[{kind:'gain',resource:'point',n:5},
    {kind:'pay',resource:'coin',n:1,effect:{kind:'gain',resource:'point',n:30}},
    {kind:'gain',resource:'point',n:0}];
  s.daimyo.taken=[null,null,perspective];s.players[opponent].coin=1;
  return s;
}
// All branches, including declining an optional benefit, come from the C++ referee.
function rootPayoffs(rules:NativeCore,root:Game,cooperative:boolean) {
  const seat=root.actor;
  function outcome(s:Game):number {
    if(s.phase==='over') {
      const totals=rules.scores(s).map(row=>row.reduce((a,b)=>a+b,0));
      return totals[seat]-totals[1-seat];
    }
    const children=rules.actions(s).map(a=>outcome(rules.advance(s,a)));
    assert.ok(children.length);
    return (cooperative||s.actor===seat?Math.max:Math.min)(...children);
  }
  return rules.actions(root).map(action=>({action,margin:outcome(rules.advance(root,action))}));
}
async function ordinaryRoot() {
  const rules=await referee();
  let s=newGame({...DEFAULT_CONFIG,seed:91081,dieSetup:'random-v1',yardSetup:'random'});
  for(let steps=0;steps<300;steps++) {
    if(s.round===2&&s.turn===4&&s.phase==='turn')return s;
    const legal=rules.actions(s);
    const a=legal.find(a=>a.type!=='trade'&&a.type!=='stop')??legal.find(a=>a.type==='stop')??legal[0];
    assert.ok(a);s=rules.advance(s,a);
  }
  throw Error('Round two fixture did not finish setup');
}
const key=(a:Action)=>JSON.stringify(a);

test('a contested reward distinguishes a minimizing opponent from a cooperative rollout in both seats',async()=>{
  const rules=await referee();
  for(const seat of [0,1]) {
    const s=contestedFavors(seat);
    assert.deepEqual(rootPayoffs(rules,s,false).map(row=>row.margin),[-25,-5,-30]);
    assert.deepEqual(rootPayoffs(rules,s,true).map(row=>row.margin),[5,0,0]);
  }
});

test('the selected complete move maximizes the exhaustive adverse reply in both seats',options,async()=>{
  const rules=await referee();
  for(const seat of [0,1]) {
    const s=contestedFavors(seat),core=await searcher();
    const d=uniformDecision(core,s,1500),t=trace(core,s);
    const adverse=rootPayoffs(rules,s,false),cooperative=rootPayoffs(rules,s,true);
    const chosen=adverse.find(row=>key(row.action)===key(d.action));
    assert.ok(chosen);
    assert.equal(chosen.margin,Math.max(...adverse.map(row=>row.margin)));
    assert.notDeepEqual(d.action,cooperative.reduce((best,row)=>row.margin>best.margin?row:best).action);
    assert.ok(t.opponentDecisions>0&&t.rootEdgesWithReply>0);
  }
});

test('equivalent legal first moves share the public successor while both first moves remain searchable',options,async()=>{
  const s=beforeFinalScore(0,[
    {kind:'group',effects:[{kind:'gain',resource:'point',n:1},{kind:'gain',resource:'point',n:1}]},
    {kind:'actor',player:1},{kind:'choice',effects:[{kind:'gain',resource:'point',n:1},{kind:'gain',resource:'point',n:2}]},
    {kind:'actor',player:0}]);
  const rules=await referee(),core=await searcher();
  const choices=rules.actions(s).filter(a=>a.type==='choose');
  assert.equal(choices.length,2);
  const [a,b]=choices.map(choice=>rules.advance(s,choice));
  assert.deepEqual({...a,log:[]},{...b,log:[]});
  const d=uniformDecision(core,s,1500);
  for(const action of choices)assert.ok(d.roots.some(e=>key(e.action)===key(action)&&e.visits>0));
  assert.ok(trace(core,s).transpositionHits>0);
});

test('ordinary dice roots cover legal first moves and search only public information',options,async()=>{
  const rules=await referee(),s=await ordinaryRoot(),different=structuredClone(s);
  different.decks.forEach(deck=>deck.reverse());different.rng=(different.rng^0x12758a3)>>>0;
  assert.notDeepEqual(s.decks,different.decks);
  const run=async(root:Game)=>{
    const core=await searcher(), d=uniformDecision(core,root,2000), t=trace(core,root);
    const legal=rules.actions(root);
    assert.deepEqual(d.roots.map(e=>key(e.action)).sort(),legal.map(key).sort());
    assert.ok(d.roots.every(e=>e.visits>0));
    assert.ok(t.completedWorlds>0&&t.publicReplans>0&&t.rootEdgesWithReply>0);
    assert.ok(t.comparisons>0);
    return [d,t];
  };
  assert.deepEqual(await run(s),await run(different));
});

test('cached chain choices spend only the rest of the complete die budget',options,async()=>{
  const core=await searcher(),rules=await referee();
  const original=beforeFinalScore(0,[{kind:'resource',n:3}]);
  original.players[0].food=4;
  const first=uniformDecision(core,original,1200);
  assert.ok(first.planLength>=2);
  const repeated=uniformDecision(core,original,1200);
  assert.equal(repeated.cacheHit,1);assert.deepEqual(repeated.action,first.action);
  assert.equal(repeated.spentBeforeMs,first.spentAfterMs);
  const next=rules.advance(original,first.action);
  assert.equal(next.phase,'resolve');
  const linked=uniformDecision(core,next,1200);
  assert.equal(linked.cacheHit,1);
  assert.equal(linked.iterations,0);
  assert.equal(linked.spentBeforeMs,repeated.spentAfterMs);
  assert.equal(linked.remainingBeforeMs,Math.max(0,1200-repeated.spentAfterMs));
  assert.ok(rules.actions(next).some(a=>key(a)===key(linked.action)));
});
