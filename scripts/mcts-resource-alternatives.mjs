import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Codec, Reader, encodeAction, decodeAction, instantiateCore } from '../src/game/wasm/bridge.ts';
import { newGame } from '../src/game/engine.ts';

const source = resolve(process.argv[2] ?? 'outputs/mcts-reuse-ab-20261121');
const out = resolve(process.argv[3] ?? 'outputs/mcts-resource-review-20261121','alternatives');
const read = f => JSON.parse(readFileSync(join(source,f)));
const sha = b => createHash('sha256').update(b).digest('hex');
const spec = read('mcts-build.json');
const bytes = readFileSync(join(source,'rules.wasm'));
assert.equal(sha(bytes),spec.rulesHash);
assert.equal(sha(readFileSync('native/white_castle.cpp')),spec.rulesSourceSha256);
const binary = join(mkdtempSync(join(tmpdir(),'wc-enumerate-alternatives-')),'enumerate');
execFileSync(process.env.CXX ?? 'c++',['-std=c++20','-O3','scripts/mcts-resource-alternatives.cpp','-o',binary],{stdio:'inherit'});
const referee = await instantiateCore(bytes);
mkdirSync(out,{recursive:true});
function parsePath(r) {
  const length=r.n();return Array.from({length},()=>decodeAction(r));
}
for (const m of read('resource-audit.json').filter(m=>m.role===1)) {
  const replay=read('replays/game-'+m.game+'.json');
  const state=replay.actions.slice(0,m.firstStep).reduce((s,a)=>referee.advance(s,a),newGame(replay.config));
  const actual=replay.actions.slice(m.firstStep,m.endStep);
  const encoded=new Codec(state).encode();
  const input=encoded.length+'\n'+encoded.join(' ')+'\n'+actual.length+'\n'+actual.flatMap(encodeAction).join(' ')+'\n';
  const raw=execFileSync(binary,[],{input,encoding:'utf8',maxBuffer:256*1024*1024}).trimEnd();
  const groups=[], candidates=[];
  let actualEndpoint, total;
  for (const row of raw.split('\n')) {
    const r=new Reader(Float64Array.from(row.slice(2).split(' '), Number));
    if(row[0]==='G') {
      const index=r.n(), first=decodeAction(r),expandedStates=r.n(),intermediateRevisits=r.n(),terminalArrivals=r.n(),
        endpointIds=Array.from({length:r.n()},()=>r.n()),example=parsePath(r);
      assert.equal(index,groups.length);
      assert.deepEqual(first,example[0]);
      groups.push({first,expandedStates,intermediateRevisits,terminalArrivals,endpointIds,example});
    } else if(row[0]==='E') {
      const id=r.n(),firstIndex=r.n(),staticValue=r.n(),immediateMargin=r.n(),publicPrefixLength=r.n(),path=parsePath(r);
      assert.equal(id,candidates.length);assert.deepEqual(path[0],groups[firstIndex].first);
      candidates.push({id,firstIndex,staticValue,immediateMargin,publicPrefixLength,path});
    } else {
      assert.equal(row[0],'N');total=r.n();actualEndpoint=r.n();
    }
    assert.equal(r.index,r.values.length);
  }
  assert.equal(total,candidates.length);
  const keys=actions=>actions.map(a=>JSON.stringify(a)).sort();
  assert.deepEqual(keys(groups.map(g=>g.first)),keys(referee.actions(state)));
  assert(total>0 && actualEndpoint>=0 && actualEndpoint<total);
  const byRoot=new Set(groups.flatMap(g=>g.endpointIds));
  assert.equal(byRoot.size,total);
  // Independently confirm the historical endpoint equivalence with the frozen Wasm.
  const end=path=>path.reduce((s,a)=>referee.advance(s,a),state);
  const normalized=s=>{const {log,...rest}=s;return rest;};
  assert.deepEqual(normalized(end(candidates[actualEndpoint].path)),normalized(end(actual)));
  const coverage={legalFirstActions:groups.length,exactEndpoints:total,exhaustive:true,
    expandedStates:groups.reduce((n,g)=>n+g.expandedStates,0),uniquePerRootSum:groups.reduce((n,g)=>n+g.endpointIds.length,0),
    intermediateRevisits:groups.reduce((n,g)=>n+g.intermediateRevisits,0),
    equality:'Full C++ state ABI including steps, RNG and ordered decks; per-root intermediate states and global action endpoints deduplicated by exact contents. One representative per endpoint. First actions can share an endpoint.'};
  const dest=join(out,'case-'+m.game+'-'+m.firstStep+'.json');
  writeFileSync(join(out,'root-'+m.game+'-'+m.firstStep+'.json'),JSON.stringify(state));
  writeFileSync(dest+'.part',JSON.stringify({game:m.game,seat:m.seat,seed:m.seed,round:m.round,turn:m.turn,firstStep:m.firstStep,endStep:m.endStep,
    rulesWasmSha256:spec.rulesHash,rootStateSha256:sha(JSON.stringify(normalized(state))),actual,actualEndpoint,groups,coverage,candidates})+'\n');
  renameSync(dest+'.part',dest);console.log(dest,groups.length,total,actualEndpoint);
}
