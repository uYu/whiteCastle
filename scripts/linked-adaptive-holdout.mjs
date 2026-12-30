import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual as equal} from 'node:util';
import {Codec,encodeAction} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';

const root=resolve(process.argv[2],'validation');
const core=resolve('outputs/pooled-stock-chain-vs-5647a6f-5s-100-v1/plan-audit/alternative-core.cpp');
assert.equal(createHash('sha256').update(readFileSync(core)).digest('hex'),'d23126d2571d5e024a07619c9e6309d6903ce1bb9db7ceaf190142ad2e8f26a2');
const flags=['-std=c++20','-O3','-Wall','-Wextra','-Wpedantic','-Werror'];
if(process.platform==='darwin'){
  const headers=join(execFileSync('xcrun',['--show-sdk-path'],{encoding:'utf8'}).trim(),'usr/include/c++/v1');
  if(existsSync(headers))flags.push('-isystem',headers);
}
const run=join(root,'holdout');
execFileSync(process.env.CXX||'c++',[...flags,'-DCORE_FILE="'+core+'"','scripts/linked-adaptive-holdout.cpp','-o',run],{stdio:'inherit'});
const read=(...p)=>JSON.parse(readFileSync(join(...p)));
const path=a=>[a.length,...a.flatMap(encodeAction)];
const lines=[];
for(const {archive,id,ply} of read(root,'positions.json')){
  const [a,b]=['old','new'].map(v=>read(root,[id,ply,v,0].join('-')+'.json'));
  assert.equal(a.startSha256,b.startSha256);
  const [old,next]=[a,b].map(x=>x.calls.map(c=>c.action));
  if(equal(old,next))continue;
  const g=read(archive,'games','game-'+id+'.json'),r=read(archive,g.replayPath);
  assert.deepEqual(a.config,r.config);
  const fields=[...new Codec(newGame(r.config)).encode(),...path(r.actions.slice(0,a.firstStep)),...path(old),...path(next)];
  lines.push([id,ply,fields.length,...fields].join(' '));
}
const input=lines.join('\n')+'\n';
writeFileSync(join(root,'holdout.input'),input);
console.log('changed',lines.length);
const ledgers=execFileSync(run,{input,maxBuffer:128*1024*1024,encoding:'utf8'});
assert.equal(ledgers.split('\n').length,lines.length*48+1);
writeFileSync(join(root,'holdout.jsonl'),ledgers);
console.log('verified paired outcomes',lines.length*48);
