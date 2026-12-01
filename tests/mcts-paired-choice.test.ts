import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import test from 'node:test';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {decodePairedChoice} from '../scripts/mcts-paired-choice.mjs';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import {macroTrace} from '../scripts/macro-mcts.ts';

const root=process.env.WC_CONTINUATION_DIR??'outputs/mcts-continuation-ab-20261121';
const source='outputs/mcts-reuse-ab-20261121/replays/game-1.json';
const available=existsSync(join(root,'macro-after.wasm'))&&existsSync(source);

test('paired evidence preserves a strong tree prior on thin data and compares remaining exact alternatives',()=>{
  const dir=mkdtempSync(join(tmpdir(),'whitecastle-paired-'));
  try {
    const binary=join(dir,'check');
    execFileSync(process.env.CXX??'clang++',['-std=c++20','-O1','-Wall','-Wextra','-Werror',
      'tests/mcts-paired-choice.cpp','-o',binary]);
    execFileSync(binary);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('matched terminal worlds, shortlist and cache obey one complete action budget', {skip:!available}, async()=>{
  const bytes=readFileSync(join(root,'macro-after.wasm'));
  const referee=await instantiateCore(readFileSync(join(root,'rules.wasm')));
  const replay=JSON.parse(readFileSync(source,'utf8'));
  let state=newGame(replay.config);
  for(const a of replay.actions){
    if(state.phase==='turn'&&state.round===3)break;
    state=referee.advance(state,a);
  }
  const run=async(changed:typeof state)=>{
    let ticks=0;
    const core=await instantiateCore(bytes,()=>ticks+=.004);
    const decision=uniformDecision(core,changed,1800);
    const trace=decodePairedChoice(core.run(changed,21).reader.values);
    const branches=macroTrace(core,changed).branches;
    assert.deepEqual(branches[trace.selected].path[0],decision.action);
    assert.ok(trace.worlds>3&&trace.rows.length>=2);
    assert.ok(new Set(trace.rows.map(r=>r.group)).size>=2);
    let best=trace.original,bestGain=0;
    for(const row of trace.rows.slice(1)){
      assert.ok(row.samples<=trace.worlds&&row.pairedSE>=0);
      const exact=row.exact&&trace.rows[0].exact;
      if((exact||row.samples>=3)&&row.decisionDelta>bestGain){best=row.edge;bestGain=row.decisionDelta;}
    }
    assert.equal(trace.selected,best);
    const repeated=uniformDecision(core,changed,1800);
    assert.equal(repeated.cacheHit,1);
    assert.deepEqual(repeated.action,decision.action);
    assert.equal(repeated.spentBeforeMs,decision.spentAfterMs);
    assert.equal(decodePairedChoice(core.run(changed,21).reader.values).original,-1);
    return [decision,trace];
  };
  const changed=structuredClone(state);
  changed.decks.forEach(deck=>deck.reverse());changed.rng^=0x41a295;
  assert.deepEqual(await run(state),await run(changed));
});
