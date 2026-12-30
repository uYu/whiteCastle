// Offline replay of completed batches only. No AI in a live match uses these
// work counters. Every request starts on a recorded complete die boundary.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {gzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore,Codec,encodeAction} from '../src/game/wasm/bridge.ts';
const root=resolve(process.argv[2]??'outputs/triple-vs-5647a6f-5s-100-v1');
const out=join(root,'plan-audit'), traces=join(out,'traces');
mkdirSync(traces,{recursive:true});
const load=file=>JSON.parse(readFileSync(join(root,file)));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const manifest=load('long-build.json'), protocol=load('protocol.json');
assert.equal(manifest.builds.after.wasmSha256,'e61ff265881f6cd02dfce5a8f931c56dd800a12ea01e21e54ed37c89b823ceda');
const bytes=readFileSync(join(root,'after.wasm'));
assert.equal(sha(bytes),manifest.builds.after.wasmSha256);
const referee=await instantiateCore(bytes);
let src=readFileSync(join(root,'after.cpp'),'utf8');
assert.equal(sha(src),manifest.builds.after.sourceSha256);
assert.equal(sha(src),'b04004fcbec41fcdb0a5c5c7c1d8c0f23f9f1b2c64ba620a266063c10543a142');
function rep(from,to){
 assert.equal(src.split(from).length,2,from);
 src=src.replace(from,()=>to);
}
// Preserve all proposal, search and ranking logic. Replace only wall clock
// boundaries with the complete counts from the original search diagnostics.
rep('constexpr int CAP = 131072;',`static int screenCount, trainingCount, validationCount;
constexpr int CAP = 131072;`);
src=src.replace(/#include <chrono>[\s\S]*?\n#endif/,'extern "C" double wc_now() { return 0.; }\n#endif');
rep('      if (diceSearch && diagnostics.worlds >= 2) {',`      if (diagnostics.worlds >= screenCount) break;
      if (diceSearch && diagnostics.worlds >= 2) {`);
rep('    const double begin = wc_now();\n    const bool deep',`    if (counters[Train] >= trainingCount) break;
    const double begin = wc_now();
    const bool deep`);
rep('    const bool challenge = counters[Validate] % 3 == 2;',`    if (counters[Validate] >= validationCount) break;
    const bool challenge = counters[Validate] % 3 == 2;`);
rep('struct Observation : Sample {',readFileSync('scripts/linked-plan-probe.hpp','utf8')+'\nstruct Observation : Sample {\n  Projection forecast;');
rep('    for (const auto &a : arm->path) {',`    if (frozen) sample.forecast.before(n,actor,start,arm->path,arm->visits);
    for (const auto &a : arm->path) {`);
rep('    if (diceUsed(n, seat) > before) {',`    if (frozen) sample.forecast.after(n,actor,start);
    if (diceUsed(n, seat) > before) {`);
rep('  sample.margin = terminalMargin(n, actor);',`  if (frozen) sample.forecast.finish(n,actor);
  sample.margin = terminalMargin(n, actor);`);
rep('    ++counters[Validate];',`    for (int i=0;i<2;++i) {
      pair[i].forecast.alternate = challenge;
      forecasts[i].push_back(std::move(pair[i].forecast));
    }
    ++counters[Validate];`);
const exe=join(out,'trace-search');
writeFileSync(join(out,'traced.cpp'),src);
const flags=['-std=c++20','-O3','-ffp-contract=off','-Wall','-Wextra','-Werror','-I',out];
if(process.platform==='darwin'){
 const headers=join(execFileSync('xcrun',['--show-sdk-path'],{encoding:'utf8'}).trim(),'usr/include/c++/v1');
 if(existsSync(headers))flags.push('-isystem',headers);
}
execFileSync(process.env.CXX||'c++',[...flags,'scripts/linked-plan-trace.cpp','-o',exe],{stdio:'inherit'});
const queue=[], pool=[];
for(const task of protocol.games){
 const g=load('games/game-'+task.id+'.json'),r=load(g.replayPath);
 const moves=g.moves.filter(m=>m.version==='after');
 assert.equal(moves.length,9);
 const states=[newGame(r.config)];
 for(const a of r.actions)states.push(referee.advance(states.at(-1),a));
 assert.deepEqual(referee.scores(states.at(-1)),g.scores);
 for(let i=0;i<8;i++){
  const m=moves[i],next=moves[i+1],d=g.decisions.find(x=>x.step===m.firstStep),diag=d.diagnostics,t=diag.triple;
  if(!m.resource&&!m.main)continue;
  if(!m.resource&&(!t.validationBatches||diag.planLength!==m.endStep-m.firstStep||
      g.decisions.some(x=>x.step>m.firstStep&&x.step<m.endStep&&x.diagnostics.replanning)))continue;
  const raw=[...new Codec(states[m.firstStep]).encode(),m.endStep-m.firstStep,next.firstStep-m.firstStep,
     next.endStep-m.firstStep,...r.actions.slice(m.firstStep,next.endStep).flatMap(encodeAction)];
  const input=[diag.worlds,t.trainingBatches,t.validationBatches,raw.length,...raw].join(' ')+'\n';
  const meta={id:g.id,ply:i+1,seat:m.seat,seed:g.seed,pure:m.resource,step:m.firstStep,nextStep:next.firstStep,
    cross:next.round!==m.round,score:g.totals[m.seat],opp:g.totals[1-m.seat],now:m.projection,actual:next.projection,
    nextMain:next.main,nextPure:next.resource,nodes:d.nodes,diag};
  (m.resource?queue:pool).push({meta,input});
 }
}
// Match one deployment/promotion to each stock action by own die number and
// seat, without replacement. The draw does not use game or forecast results.
assert.equal(queue.length,109);
const used=new Set();
for(const task of queue.slice()){
 const a=task.meta;
 const candidates=pool.filter(x=>!used.has(x)&&x.meta.ply===a.ply&&x.meta.seat===a.seat);
 const index=Number.parseInt(sha('control-'+a.id+'-'+a.ply).slice(0,8),16)%candidates.length;
 const chosen=candidates[index];assert(chosen);
 chosen.meta.match=a.id;used.add(chosen);queue.push(chosen);
}
const run=promisify(execFile);
const target=process.argv[3]==='--sample'?queue.slice(0,5):queue;
let cursor=0,done=0;
async function worker(){
 while(cursor<target.length){
  const {input,meta}=target[cursor++];
  const name=join(traces,[meta.id,meta.ply].join('-')+'.json.gz');
  if(existsSync(name)&&process.env.REUSE_TRACES==='yes')continue;
  const sub=run(exe,[],{maxBuffer:256*1024*1024});
  sub.child.stdin.end(input);
  const {stdout}=await sub;
  const [head,...lines]=stdout.trim().split('\n');
  const res=JSON.parse(head);
  const d=meta.diag;
  const expected=[d.candidates,d.worlds,d.active,d.eliminated,d.generatedRoots,d.retainedRoots,d.comparedRoots,d.planLength,d.linkedCandidates,d.linkedWorlds,d.linkedChanged,d.replyBranches,d.followBranches,...Object.values(d.triple)];
  const ok=res.equal&&JSON.stringify(res.diag)===JSON.stringify(expected)&&res.nodes<=meta.nodes;
  if(!ok)console.log('DIFF',meta.id,meta.ply,res.equal,res.nodes,meta.nodes,res.diag,expected);
  assert.equal(lines.length,d.triple.validationBatches);
  const samples=lines.map(line=>JSON.parse(line));
  writeFileSync(name,gzipSync(JSON.stringify({...meta,...res,archivedNodes:meta.nodes,ok,samples})));
  if(++done%10===0||target.length<=5)console.log(done,'/',target.length,meta.id,meta.ply,ok);
 }
}
if(target===queue)writeFileSync(join(out,'requests.json'),JSON.stringify(queue.map(t=>t.meta)));
await Promise.all(Array.from({length:Math.min(Number(process.env.WORKERS??6),target.length)},worker));
