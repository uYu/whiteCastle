import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import {Codec,encodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
const archive=resolve('outputs/mcts-reply-ab-v1'),out=resolve('outputs/mcts-reply-loss-review-v1/screen');
const read=f=>JSON.parse(readFileSync(f)),exe=join(mkdtempSync(join(tmpdir(),'wc-last-verify-')),'verify');
execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/verify-reply-loss-endgame.cpp','-o',exe]);
const rules=await instantiateCore(readFileSync(join(archive,'rules.wasm'))),done=[];
const enc=path=>[path.length,...path.flatMap(encodeAction)].join(' ');
for(const [id,step] of [[7,179],[1,157],[10,166]]){
  const name='case-'+id+'-'+step+'.json',p=read(join(out,'two-die',name)),census=read(join(out,'census',name));
  const original=read(join(archive,'replays','game-'+id+'.json'));
  let state=newGame(original.config);for(const a of original.actions.slice(0,step))state=rules.advance(state,a);
  const code=new Codec(state).encode();
  assert(census.exhaustive);
  const rows=gunzipSync(readFileSync(join(out,'two-die',p.otherBounds))).toString().trimEnd().split('\n');
  const data=[code.length,code.join(' '),[rows.length,census.distinctEndpoints,p.summary.bestGrade].join(' ')];
  for(const row of rows){const r=JSON.parse(row);data.push([Number(r.status==='exact'),r.grade,...r.scores.flat(),enc(r.path),enc(r.reply)].join(' '));}
  const result=execFileSync(exe,[],{input:data.join('\n')+'\n',encoding:'utf8'}).trim().split(' ').map(Number);
  assert.deepEqual(result,[census.distinctEndpoints,p.summary.exactResponses,p.summary.existingWitnessCuts+p.summary.newWitnessCuts]);
  done.push({id,step,verifiedRootEndpoints:result[0],exactOpponents:result[1],upperBoundResponses:result[2],scoreComponentsPerLine:14});
}
writeFileSync(join(out,'two-die','verification.json'),JSON.stringify(done,null,2)+'\n');
console.log(done);
