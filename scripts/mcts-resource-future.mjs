import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {CAP, Codec, Reader, decodeAction, encodeAction, instantiateCore} from '../src/game/wasm/bridge.ts';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const defaultDirectory='outputs/mcts-resource-review-20261121';

export function buildReviewContinuation(directory=defaultDirectory) {
  const dir=resolve(directory);
  mkdirSync(dir,{recursive:true});
  const manifest=JSON.parse(readFileSync('native/wasm-build.json','utf8'));
  const frozen=JSON.parse(readFileSync('outputs/mcts-reuse-ab-20261121/mcts-build.json','utf8'));
  const rules=readFileSync('native/white_castle.cpp','utf8');
  const header=readFileSync(new URL('./mcts-resource-future.hpp',import.meta.url),'utf8');
  assert.equal(sha(rules),manifest.sourceSha256);
  assert.equal(sha(rules),frozen.rulesSourceSha256);
  const patches=[
    ['extern "C" {\nint abi_version()',header+'\nextern "C" {\nint abi_version()'],
    ['op > 4 || difficulty','(op > 4 && op != 23) || difficulty'],
    ['  if (op == 0) {','  if (op == 23) return evaluateReviewFuture(s);\n  if (op == 0) {']
  ];
  let source=rules;
  for(const [needle,replacement] of patches){
    assert.equal(source.split(needle).length,2,needle);
    source=source.replace(needle,()=>replacement);
  }
  const cpp=join(dir,'continuation.cpp'), wasm=join(dir,'continuation.wasm');
  writeFileSync(cpp,source);
  const env={...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
  const cmd=spawnSync(process.env.EMXX??'em++',[cpp,...manifest.flags,'-o',wasm],{env,stdio:'inherit'});
  if(cmd.error)throw cmd.error;
  assert.equal(cmd.status,0);
  const info={ruleSourceSha256:sha(rules),sourceSha256:sha(source),wasmSha256:sha(readFileSync(wasm)),
    policy:'Both seats plan complete chains with planTurn on a canonical sampleHidden(state,0) scratch state. Stop cached chains at a draw or new round. The live referee starts with the stored decks and RNG. Share a fixed node allowance across the full action; at expiry, one-ply legal fallback.',
    flags:manifest.flags};
  writeFileSync(join(dir,'continuation-build.json'),JSON.stringify(info,null,2)+'\n');
  return info;
}

export async function loadReviewContinuation(directory=defaultDirectory) {
  const dir=resolve(directory),info=JSON.parse(readFileSync(join(dir,'continuation-build.json'),'utf8'));
  const bytes=readFileSync(join(dir,'continuation.wasm'));
  assert.equal(sha(bytes),info.wasmSha256);
  // The deterministic evaluator uses only node counts.
  const core=await instantiateCore(bytes,()=>0);
  const cache=new WeakMap();
  return (rootState,forcedPath,{width=16,work=2200,detailed=true}={})=>{
    let base=cache.get(rootState);
    if(!base){const codec=new Codec(rootState);base={codec,input:codec.encode()};cache.set(rootState,base);}
    const extra=[width,work,Number(detailed),forcedPath.length,...forcedPath.flatMap(encodeAction)];
    const length=base.input.length+extra.length;
    assert(length<=CAP);
    const input=new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),length);
    input.set(base.input); input.set(extra,base.input.length);
    const size=core.exports.run(23,length,1);
    assert(size>0&&size<=CAP,'Fixed-future C++ rejected input or incomplete continuation: '+size);
    const r=new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),size));
    assert.equal(r.n(),1);
    const nodes=r.n(), initiative=r.n();
    const scores=Array.from({length:2},()=>Array.from({length:7},()=>r.n()));
    const totals=scores.map(row=>row.reduce((s,v)=>s+v,0));
    const winner=totals[0]===totals[1]?initiative:Number(totals[1]>totals[0]);
    const endRng=r.n(), remainingDecks=[r.n(),r.n()];
    const actions=Array.from({length:r.n()},()=>decodeAction(r));
    const draws=Array.from({length:r.n()},()=>({step:r.n(),tier:r.n(),card:base.codec.cards[r.n()].id}));
    const rolls=Array.from({length:r.n()},()=>({step:r.n(),round:r.n(),rng:r.n(),faces:Array.from({length:9},()=>r.n())}));
    assert.equal(r.index,size);
    return {scores,totals,winner,margin:totals[rootState.actor]-totals[1-rootState.actor],
      initiative,endRng,remainingDecks,actions,draws,rolls,nodes};
  };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  console.log(JSON.stringify(buildReviewContinuation(process.argv[2])));
}
