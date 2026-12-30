import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { join, resolve } from 'node:path';
import { newGame } from '../src/game/engine.ts';
import { Codec, encodeAction, decodeAction, Reader, instantiateCore } from '../src/game/wasm/bridge.ts';
import { formatAction } from '../src/game/action-labels.ts';

const root=resolve(process.argv[2] || 'outputs/triple-vs-5647a6f-5s-100-v1');
const dir=join(root,'plan-audit');
mkdirSync(dir,{recursive:true});
const f=name=>join(dir,'alternative-'+name);
const read=name=>JSON.parse(readFileSync(join(root,name)));
const src=readFileSync(join(root,'after.cpp'),'utf8');
const sha=b=>createHash('sha256').update(b).digest('hex');
const old=read('long-build.json');
assert.equal(sha(src),old.builds.after.sourceSha256);
const match=read('summary.json');
assert.equal(match.gamesVerified,100);
assert.equal(match.hashes.after,old.builds.after.wasmSha256);
assert.equal(sha(src),old.pooledStock
  ? (old.budgets.after===10000 ? 'b7530cd5f66ae53de5bb58f55e5f5020255913886a01ffaf45f0896194573c79' : '15df9ee6b0a1c3b4572da1d6747852caae983eb03b665f63b41b883f88b2b79d')
  : 'b04004fcbec41fcdb0a5c5c7c1d8c0f23f9f1b2c64ba620a266063c10543a142');
const bytes=readFileSync(join(root,'after.wasm'));
assert.equal(sha(bytes),old.builds.after.wasmSha256);
const core=await instantiateCore(bytes);
const begin=src.indexOf('bool rolloutPolicy('),end=src.indexOf('bool rollout(',begin);
assert(begin>=0&&end>begin);
let part=src.slice(begin,end);
function add(before,after){assert.equal(part.split(before).length,2);part=part.replace(before,after);}
add('s = advance(std::move(s), {NextA});','traceActions.push_back({NextA}); s = advance(std::move(s), {NextA});');
add('if (turnDone(plan[pick].s, s))','if (turnDone(plan[pick].s, s)) { traceActions.insert(traceActions.end(),plan[pick].path.begin(),plan[pick].path.end());');
add('s = std::move(plan[pick].s);','s = std::move(plan[pick].s); }');
add('State chosen;', 'State chosen; Action fallback;');
add('chosen = std::move(n);','chosen = std::move(n); fallback = a;');
add('s = std::move(chosen);','traceActions.push_back(fallback); s = std::move(chosen);');
writeFileSync(f('core.cpp'),src.slice(0,begin)+'static vector<Action> traceActions;\n'+part+src.slice(end));
const flags=['-std=c++20','-O3','-Wall','-Wextra','-Wpedantic','-Werror'];
if(process.platform==='darwin'){
 const headers=join(execFileSync('xcrun',['--show-sdk-path'],{encoding:'utf8'}).trim(),'usr/include/c++/v1');
 if(existsSync(headers))flags.push('-isystem',headers);
}
const abi=['-DCORE_FILE="'+f('core.cpp')+'"','scripts/linked-plan-alternative.cpp','-o',f('run')];
execFileSync(process.env.CXX||'c++',[...flags,...abi],{stdio:'inherit'});
const streams=[[],[]];
const positions=new Map();
for(let id=1;id<=100;id++) {
 const g=read('games/game-'+id+'.json'),r=read(g.replayPath);
 assert.equal(g.hashes.after,sha(bytes));
 const fields=[...new Codec(newGame(r.config)).encode(),r.actions.length,...r.actions.flatMap(encodeAction),...g.scores.flat(),g.candidateSeat,...g.moves.flatMap(m=>[m.firstStep,m.endStep,Number(m.resource)])];
 streams[id%2].push([id,fields.length,...fields].join(' '));
 g.moves.filter(x=>x.seat===g.candidateSeat).forEach((m,j)=>{if(m.resource)positions.set(id+'-'+(j+1),[m.firstStep,r]);});
}
assert.equal(positions.size,match.summaries.find(x=>x.role==='after').pure);
await Promise.all(streams.map(async (lines,i)=>{
 const child=spawn(f('run'),[f(i+'.jsonl')],{stdio:['pipe','pipe','inherit']});
 child.stdin.end(lines.join('\n')+'\n');
 const summary=child.stdout.pipe(createWriteStream(f(i+'.txt')));
 await new Promise((ok,reject)=>{
   child.on('error',reject);
   child.on('close',(code,signal)=>code===0?ok():reject(Error('worker '+i+' '+code+' '+signal)));
 });
 if(!summary.writableFinished)await new Promise(ok=>summary.on('finish',ok));
 await pipeline(createReadStream(f(i+'.jsonl')),createGzip(),createWriteStream(f(i+'.jsonl.gz')));
}));
await import('./linked-plan-alternative-report.mjs');
