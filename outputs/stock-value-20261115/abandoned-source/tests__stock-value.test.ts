import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {stockValue} from '../scripts/stock-value.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve(process.env.WC_STOCK_VALUE??'outputs/stock-value-20261115');
const replayRoot=resolve('outputs/opening-resources-20261114/replays');
const available=existsSync(join(root,'native/cores/new.wasm'))&&existsSync(join(replayRoot,'game-1.json'));
const bytes=(kind:string,who='new')=>readFileSync(join(root,kind,'cores',who+'.wasm'));
function clean(){const s=newGame({seed:38900,difficulty:'normal',humanFirst:true,yardSetup:'random'});
 s.phase='turn';s.pending=[];s.players.forEach(p=>Object.assign(p,{food:0,iron:0,pearl:0,coin:0,seal:0,point:0,influence:0,turns:0,courtiers:[],warriors:[],gardeners:[],lanterns:[]}));return s;}

test('stock alternative removes the resource-3 premium without changing courtier values or terminal scoring',{skip:!available},async()=>{
 for(const kind of ['native','mcts']){
  const core=await instantiateCore(bytes(kind)),s=clean(),p=s.actor;
  s.players[p].food=2;const two=stockValue(core,s)[p];s.players[p].food=3;const three=stockValue(core,s)[p];
  assert.ok(Math.abs(three.value-two.value-.7956)<1e-8);assert.ok(Math.abs(three.previousValue-two.previousValue-1.7956)<1e-8);
  s.players[p].food=0;s.players[p].courtiers=[{floor:0,room:'gate'}];const gate=stockValue(core,s)[p];
  s.players[p].courtiers=[{floor:1,room:'room0'}];const first=stockValue(core,s)[p];assert.ok(Math.abs(first.value-gate.value-1.6)<1e-8);
  s.round=3;s.players.forEach(p=>p.turns=3);s.players[p].food=7;s.players[p].coin=13;s.players[p].seal=4;
  for(const row of stockValue(core,s))assert.equal(row.value,row.scores.reduce((a,b)=>a+b,0));
 }
});

test('extra stock is monotonic, and discounted stock value never falls below keeping its score',{skip:!available},async()=>{
 const core=await instantiateCore(bytes('native'));
 for(const remaining of [0,1,2,3,6,9])for(const resource of ['food','iron','pearl','coin','seal'] as const){
  const s=clean();s.round=remaining>6?1:remaining>3?2:3;s.players[s.actor].turns=remaining>3?0:3-remaining;
  let previous=-Infinity;
  for(let amount=0;amount<=(resource==='coin'?20:resource==='seal'?5:7);amount++){
   s.players[s.actor][resource]=amount;const row=stockValue(core,s)[s.actor];
   assert.ok(row.value+1e-9>=previous);assert.ok(row.value+1e-9>=row.scores.reduce((a,b)=>a+b,0));assert.ok(row.value<=row.previousValue+1e-9);previous=row.value;
  }
 }
});

test('all ten archived games retain identical C++ legal actions, transitions and seven-part final scores',{skip:!available},async()=>{
 const old=await instantiateCore(bytes('native','old')),next=await instantiateCore(bytes('native'));
 let steps=0;
 for(const id of [1,2,13,14,25,26,37,38,49,50]){
  const save=JSON.parse(readFileSync(join(replayRoot,`game-${id}.json`),'utf8'));let s=newGame(save.config);
  for(const action of save.actions){assert.deepEqual(next.actions(s),old.actions(s));assert.deepEqual(next.scores(s),old.scores(s));
   const n=old.advance(s,action);assert.deepEqual(next.advance(s,action),n);s=n;steps++;
  }
  assert.equal(s.phase,'over');for(const row of stockValue(next,s))assert.equal(row.value,row.scores.reduce((a,b)=>a+b,0));
 }
 console.log(JSON.stringify({ruleTransitions:steps,completeReplays:10,sevenPartScoreRows:20}));
});

test('hidden order is excluded and linked choices retain the original remaining budget',{skip:!available},async()=>{
 const fixtures=JSON.parse(readFileSync('outputs/opening-resources-20261114/fixtures.json','utf8'));
 const s:Game=fixtures[0].state,changed=structuredClone(s);changed.rng^=0x1234567;changed.decks.forEach(d=>d.reverse());
 const timed=async(kind:string)=>{let ticks=0;return instantiateCore(bytes(kind),()=>ticks+=.05);};
 for(const kind of ['native','mcts']){
  const a=await timed(kind),b=await timed(kind);
  const choose=(core:any,state:Game)=>kind==='native'?core.choose(state):uniformDecision(core,state,1000);
  const first=choose(a,s);assert.deepEqual(first,choose(b,changed));
  const next=a.advance(s,first.action),linked=choose(a,next);
  if(kind==='native')assert.ok(linked.diagnostics.remainingMs<=5000-first.elapsedMs+1);
  else assert.equal(linked.spentBeforeMs,first.spentAfterMs);
 }
});
