import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createGzip, gunzipSync } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { join, resolve } from 'node:path';
import { newGame } from '../src/game/engine.ts';
import { Codec, encodeAction, decodeAction, Reader, instantiateCore } from '../src/game/wasm/bridge.ts';
import { formatAction } from '../src/game/action-labels.ts';

const root=resolve(process.argv[2] || 'outputs/triple-vs-5647a6f-5s-100-v1');
const dir=join(root,'plan-audit');
mkdirSync(dir,{recursive:true});
const f=name=>join(dir,'follow-'+name);
const read=name=>JSON.parse(readFileSync(join(root,name)));
const src=readFileSync(join(root,'after.cpp'),'utf8');
const sha=b=>createHash('sha256').update(b).digest('hex');
const old=read('long-build.json');
assert.equal(sha(src),old.builds.after.sourceSha256);
assert.equal(sha(src),'b04004fcbec41fcdb0a5c5c7c1d8c0f23f9f1b2c64ba620a266063c10543a142');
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
const abi=['-DCORE_FILE="'+f('core.cpp')+'"','scripts/linked-plan-follow.cpp','-o',f('run')];
execFileSync(process.env.CXX||'c++',[...flags,...abi],{stdio:'inherit'});
const wanted=read('plan-audit/requests.json').filter(x=>x.pure&&!x.cross);
assert.equal(wanted.length,76);
const streams=[[],[]],available=new Map(),observations={};
for(const {id,ply} of wanted) {
 const key=id+'-'+ply;
 const x=JSON.parse(gunzipSync(readFileSync(join(dir,'traces',key+'.json.gz'))));
 assert(x.id===id&&x.ply===ply&&!x.cross&&x.pure);
 if(!x.ok)continue;
 const ordinary=x.samples.filter(s=>!s.stress),counts=new Map();
 for(const sample of ordinary){
   const k=JSON.stringify([sample.spot,sample.path,sample.change]);
   if(!counts.has(k))counts.set(k,{sample,count:0});
   ++counts.get(k).count;
 }
 const [winner]=[...counts.values()].sort((a,b)=>b.count-a.count);
 if(!winner)continue;
 const {sample,count}=winner;
 const kind=sample.transfer==='ok'&&sample.exact?'exact':sample.transfer;
 observations[kind]=(observations[kind]||0)+1;
 if(sample.transfer!=='ok'||sample.exact)continue;
 const game=read('games/game-'+id+'.json');
 const move=game.moves.filter(m=>m.seat===x.seat)[ply];
 assert.equal(move.firstStep,x.nextStep);
 const r=read(game.replayPath);
 let s=newGame(r.config);
 for(const a of r.actions.slice(0,move.firstStep))s=core.advance(s,a);
 assert(s.phase==='turn'&&s.actor===x.seat);
 const actual=r.actions.slice(move.firstStep,move.endStep);
 const fields=[...new Codec(s).encode(),sample.path.length,...sample.path.flat(),actual.length,...actual.flatMap(encodeAction)];
 streams[available.size%2].push([id,ply,fields.length,...fields].join(' '));
 available.set(key,{s,actual,sample,count,size:ordinary.length});
}
console.log({count:available.size,observations});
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
const rows=[0,1].flatMap(i=>readFileSync(f(i+'.txt'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse))
  .sort((a,b)=>a.id-b.id||a.ply-b.ply);
assert.equal(rows.length,available.size);
for(const t of rows){
 const {s,actual,sample,count,size}=available.get(t.id+'-'+t.ply);
 function describe(actions,limit) {
   let u=s;const labels=[];
   for(const a of actions.slice(0,limit)){
     labels.push(formatAction(u,a).label);
     u=core.advance(u,a);
   }
   return labels.join(' → ');
 }
 const reader=new Reader(Float64Array.from(sample.path.flat()));
 const expected=sample.path.map(()=>decodeAction(reader));
 t.label=describe(expected,t.predictPrefix);
 t.actualLabel=describe(actual,t.actualPrefix);
 t.truncated=t.predictPrefix<expected.length||t.actualPrefix<actual.length;
 t.modalCount=count;t.totalSamples=size;
 if(t.samePrefix)assert(!t.delta&&!t.deltaAlt&&t.label===t.actualLabel);
}
writeFileSync(join(dir,'follow.json'),JSON.stringify(rows,null,2)+'\n');
await import('./linked-plan-follow-check.mjs');
