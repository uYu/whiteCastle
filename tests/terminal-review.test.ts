import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import {terminalReviewTrace} from '../scripts/terminal-review.ts';
import {newGame} from '../src/game/engine.ts';
const root=resolve(process.env.WC_TERMINAL_REVIEW_MATCH??'outputs/mcts-terminal-review-20261114-5s');
const fixturePath='outputs/opening-resources-20261114/fixtures.json';
const available=[join(root,'cores/old.wasm'),join(root,'cores/new.wasm'),fixturePath].every(existsSync);
const oldBytes=available?readFileSync(join(root,'cores/old.wasm')):new Uint8Array(),newBytes=available?readFileSync(join(root,'cores/new.wasm')):new Uint8Array();
const fixtures=available?JSON.parse(readFileSync(fixturePath,'utf8')):[];
const source=fixtures.find((f:any)=>f.category==='仅拿资源')?.state;
const timed=async(bytes:Uint8Array)=>{let ticks=0;return instantiateCore(bytes,()=>ticks+=.002);};

test('review chooses true terminal mean from complete common-world batches within the shared budget',{skip:!available},async()=>{
 const core=await timed(newBytes),result=uniformDecision(core,source,1000),trace=terminalReviewTrace(core,source);
 assert.ok(trace.worlds>0);assert.ok(trace.candidates.length>=2&&trace.candidates.length<=12);
 assert.ok(trace.candidates.some(c=>c.edge===trace.original));
 assert.ok(trace.rollouts>=trace.worlds*trace.candidates.length);
 assert.ok(trace.rollouts<(trace.worlds+1)*trace.candidates.length);
 for(const c of trace.candidates){const totals=c.scoreSums.map(s=>s.reduce((a,b)=>a+b,0));
  assert.ok(Math.abs(c.sum-(totals[source.actor]-totals[1-source.actor]))<=trace.worlds*.25+1e-6);
 }
 assert.ok(result.spentAfterMs<=1001);assert.ok(core.actions(source).some(a=>JSON.stringify(a)===JSON.stringify(result.action)));
 const next=core.advance(source,result.action),linked=uniformDecision(core,next,1000);
 assert.equal(linked.spentBeforeMs,result.spentAfterMs);assert.ok(linked.remainingBeforeMs<=result.remainingAfterMs+1e-6);
});

test('review cannot inspect actual hidden order or future RNG',{skip:!available},async()=>{
 const changed=structuredClone(source);changed.rng^=0x1234567;changed.decks.forEach((d:any[])=>d.reverse());
 const a=await timed(newBytes),b=await timed(newBytes);
 assert.deepEqual(uniformDecision(a,source,1000),uniformDecision(b,changed,1000));
 assert.deepEqual(terminalReviewTrace(a,source),terminalReviewTrace(b,changed));
});

test('draft and later-round searches preserve the parent search under the same work clock',{skip:!available},async()=>{
 const save=JSON.parse(readFileSync('outputs/opening-resources-20261114/replays/game-1.json','utf8'));
 const referee=await instantiateCore(oldBytes);let state=newGame(save.config);
 const states=[state];
 for(const action of save.actions){if(state.phase==='turn'&&state.round>=2&&!states.some(s=>s.round===state.round))states.push(state);state=referee.advance(state,action);}
 assert.equal(states.length,3);
 for(const s of states){const a=await timed(oldBytes),b=await timed(newBytes);
  assert.deepEqual(uniformDecision(a,s,1000),uniformDecision(b,s,1000));
  assert.equal(terminalReviewTrace(b,s).candidates.length,0);
 }
});
