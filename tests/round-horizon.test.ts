import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {Codec,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import {roundHorizonTrace} from '../scripts/round-horizon.ts';
import type {Game} from '../src/game/types.ts';

const root=resolve(process.env.WC_HORIZON_MATCH??'outputs/mcts-round2-horizon-20261112-5s');
const protocol=JSON.parse(readFileSync(join(root,'protocol.json'),'utf8'));
const oldBytes=readFileSync(join(root,'cores/old.wasm')),newBytes=readFileSync(join(root,'cores/new.wasm'));
const sha=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex');
const config={seed:38300,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};

test('frozen control and experimental cores match recorded hashes',()=>{
 for(const b of protocol.builds){assert.equal(sha(readFileSync(join(root,'cores',b.name+'.wasm'))),b.wasmSha256);
  assert.equal(sha(readFileSync(join(root,'cores',b.name+'.cpp'))),b.sourceSha256);}
 assert.equal(protocol.builds[0].wasmSha256,'be3d3c82f91d32ea75cfe3d348faae9830e7f74658ea668dfc02aae34a17bd18');
});

test('C++ horizon finishes complete round-2 garden rewards and is not an exact terminal',()=>{
 const dir=mkdtempSync(join(tmpdir(),'whitecastle-horizon-'));
 try{
  const binary=join(dir,'test'),flags=['-std=c++20','-O1','-Wall','-Wextra','-Wpedantic','-Werror'];
  if(process.platform==='darwin'){
   const sdk=spawnSync('xcrun',['--show-sdk-path'],{encoding:'utf8'});assert.equal(sdk.status,0,sdk.stderr);
   flags.push('-isystem',join(sdk.stdout.trim(),'usr/include/c++/v1'));
  }
  const built=spawnSync(process.env.CXX??'c++',[...flags,`-DHORIZON_SOURCE="${join(root,'cores/new.cpp')}"`,'tests/round-horizon.cpp','-o',binary],{encoding:'utf8'});
  assert.equal(built.status,0,built.stderr);
  const encoded=new Codec(newGame(config)).encode();
  const run=spawnSync(binary,[],{input:encoded.length+'\n'+encoded.join(' '),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);console.log(run.stdout.trim());
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('opening and draft return round-2 estimates; legal rules and true scores are unchanged',async()=>{
 const control=await instantiateCore(oldBytes);
 let state=newGame(config);
 for(const phase of ['draft','turn']){
  if(phase==='turn')while(state.phase!=='turn')state=control.advance(state,control.actions(state)[0]);
  const core=await instantiateCore(newBytes),d=uniformDecision(core,state,600),trace=roundHorizonTrace(core,state);
  assert.equal(trace.endRound,2);assert.ok(trace.cutoffReturns>0);assert.equal(trace.terminalReturns,0);
  assert.equal(trace.pendingCutoffs,0);assert.equal(d.iterations,d.rollouts+d.terminalHits);
  assert.equal(d.terminalHits,0);assert.ok(d.roots.every(r=>!r.solved));
  assert.deepEqual(core.actions(state),control.actions(state));assert.deepEqual(core.scores(state),control.scores(state));
  assert.deepEqual(core.advance(state,d.action),control.advance(state,d.action));
 }
});

test('real rounds 2 and 3 produce identical searches to current MCTS under a deterministic clock',async()=>{
 const saved=JSON.parse(readFileSync('outputs/ai-reward-match-20261111-5s/status.json','utf8')).games[0].replay;
 const referee=await instantiateCore(oldBytes);let state=newGame(saved.config);
 const states=new Map<number,Game>();
 for(const action of saved.actions){if(state.phase==='turn'&&state.round>=2&&!states.has(state.round))states.set(state.round,state);state=referee.advance(state,action);}
 assert.equal(states.size,2);
 for(const state of states.values()){
  const timed=async(bytes:Uint8Array)=>{let ticks=0;return instantiateCore(bytes,()=>++ticks*.01);};
  const old=await timed(oldBytes),current=await timed(newBytes);
  assert.deepEqual(uniformDecision(current,state,150),uniformDecision(old,state,150));
  assert.equal(roundHorizonTrace(current,state).endRound,0);
 }
});

test('opening estimates ignore actual hidden deck order and future RNG and linked choices share budget',async()=>{
 const state=newGame(config),changed=structuredClone(state);changed.rng^=0x1234567;changed.decks.forEach(d=>d.reverse());
 const timed=async()=>{let ticks=0;return instantiateCore(newBytes,()=>++ticks*.01);};
 const a=await timed(),b=await timed();
 const first=uniformDecision(a,state,250);assert.deepEqual(first,uniformDecision(b,changed,250));
 const after=a.advance(state,first.action);
 if(after.actor===state.actor){const next=uniformDecision(a,after,250);
  assert.equal(next.spentBeforeMs,first.spentAfterMs);assert.ok(next.remainingBeforeMs<=first.remainingAfterMs+1e-6);}
});
