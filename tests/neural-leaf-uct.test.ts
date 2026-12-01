import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import {neuralLeafTrace} from '../scripts/neural-leaf-uct.ts';
import {offlineValue,offlineFeatures} from '../scripts/uct-value-offline.ts';
import {G} from '../src/game/data.ts';
const root=resolve(process.env.WC_NEURAL_LEAF??'outputs/neural-leaf-uct-20261115');
const fixturePath='outputs/opening-resources-20261114/fixtures.json';
const available=existsSync(join(root,'cores/new.wasm'))&&existsSync(fixturePath);
const bytes=(name='new')=>readFileSync(join(root,'cores',name+'.wasm'));
const fixtures=available?JSON.parse(readFileSync(fixturePath,'utf8')):[];
const timed=async()=>{let ticks=0;return instantiateCore(bytes(),()=>ticks+=.02);};

test('clean source contains current rules and learned weights but no hand evaluator, beam or heuristic rollout',{skip:!available},()=>{
 const source=readFileSync(join(root,'cores/new.cpp'),'utf8'),control=readFileSync(join(root,'cores/old.cpp'),'utf8');
 const rules=control.slice(0,control.indexOf('double resourceValueAt('));assert.ok(source.startsWith(rules));
 for(const marker of ['resourceValueAt(', 'effectValue(', 'planTurn(', 'positionValue(', 'rankNodes(', 'legacyBias', 'roundHorizonValue('])assert.ok(!source.includes(marker));
 assert.ok(source.includes('neuralLeafValue(state,uniformTree.perspective)'));
});

test('frozen predictions and public features match the independently verified offline core',{skip:!available},async()=>{
 const core=await instantiateCore(bytes()),reference=await instantiateCore(readFileSync('outputs/uct-value-offline-20261107/value-core/after.wasm'));
 for(const fixture of fixtures){const s=fixture.state;
  assert.deepEqual(offlineFeatures(core,s),offlineFeatures(reference,s));
  const actual=offlineValue(core,s),expected=offlineValue(reference,s);
  assert.ok(Math.abs(actual.prediction0-expected.prediction0)<1e-8);assert.equal(actual.prediction1,-actual.prediction0);
 }
});

test('tree uses learned nonterminal leaves, covers all legal roots and shares linked-choice budget',{skip:!available},async()=>{
 const s=fixtures[0].state,core=await timed(),result=uniformDecision(core,s,1000),trace=neuralLeafTrace(core,s);
 assert.ok(trace.committed>0);assert.equal(result.iterations,trace.committed+result.terminalHits);
 assert.equal(result.rollouts,0);assert.equal(result.rolloutSteps,0);
 assert.ok(result.roots.every(r=>r.visits>0));assert.equal(result.exactStop,0);assert.ok(result.spentAfterMs<1001);
 const next=core.advance(s,result.action);
 if(next.actor===s.actor&&next.turn===s.turn){const linked=uniformDecision(core,next,1000);assert.equal(linked.spentBeforeMs,result.spentAfterMs);}
});

test('neural tree decisions ignore actual hidden order and future RNG',{skip:!available},async()=>{
 const s=fixtures[0].state,changed=structuredClone(s);changed.rng^=0x1234567;changed.decks.forEach((d:any[])=>d.reverse());
 const a=await timed(),b=await timed();assert.deepEqual(uniformDecision(a,s,500),uniformDecision(b,changed,500));
 assert.deepEqual(neuralLeafTrace(a,s),neuralLeafTrace(b,changed));
});

test('actual terminal scores bypass the model and alone support exact minimax completion',{skip:!available},async()=>{
 const core=await instantiateCore(bytes());let s=newGame({seed:570001,difficulty:'normal',humanFirst:true,yardSetup:'random'});
 s.phase='resolve';s.round=3;s.turn=5;s.actor=0;s.order=[1,0];
 s.pending=[{kind:'choice',effects:[G('point',1),G('point',2)]},{kind:'endTurn'}];
 s.players.forEach((p,i)=>Object.assign(p,{food:0,iron:0,pearl:0,coin:0,seal:0,point:0,turns:i===0?2:3,courtiers:[],warriors:[],gardeners:[],lanterns:[]}));
 const d=uniformDecision(core,s,500),trace=neuralLeafTrace(core,s);assert.deepEqual(d.action,{type:'choose',index:1});
 assert.equal(d.exactStop,1);assert.equal(trace.committed,0);s=core.advance(s,d.action);assert.equal(s.phase,'over');
 const value=offlineValue(core,s);assert.equal(value.networkCalls,0);assert.equal(value.prediction0,core.scores(s)[0].reduce((a,b)=>a+b,0)-core.scores(s)[1].reduce((a,b)=>a+b,0));
});

test('complete saved game keeps current C++ actions, transitions and all score components',{skip:!available},async()=>{
 const old=await instantiateCore(bytes('old')),core=await instantiateCore(bytes());
 const save=JSON.parse(readFileSync('outputs/opening-resources-20261114/replays/game-1.json','utf8'));let s=newGame(save.config);
 for(const action of save.actions){assert.deepEqual(core.actions(s),old.actions(s));assert.deepEqual(core.scores(s),old.scores(s));
  const next=old.advance(s,action);assert.deepEqual(core.advance(s,action),next);s=next;}
 assert.equal(s.phase,'over');assert.equal(offlineValue(core,s).networkCalls,0);
});
