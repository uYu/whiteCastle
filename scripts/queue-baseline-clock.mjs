// Prepare the clock-only variant now. Release it only after the original
// run has replayed all games and verified both seats' seven score items.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,openSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as pause} from 'node:timers/promises';

assert.equal(process.argv.length,4,'node scripts/queue-baseline-clock.mjs FIVE_SECONDS OUTPUT');
const source=resolve(process.argv[2]),dest=resolve(process.argv[3]);
const file=f=>join(dest,f);
const bytes=f=>readFileSync(join(source,f));
const read=f=>JSON.parse(bytes(f));
const save=(f,x)=>writeFileSync(file(f),x,{flag:'wx'});
const json=(f,x)=>save(f,JSON.stringify(x,null,2)+'\n');
const sha=data=>createHash('sha256').update(data).digest('hex');
const build=read('long-build.json'),protocol=read('protocol.json');
const current=JSON.parse(readFileSync('native/baselines/current.json'));
assert(build.baselineDuel && protocol.baselineDuel && build.baselineId===current.id);
assert.deepEqual(build.budgets,{before:5000,after:5000});
assert.equal(protocol.games.length,100);
assert.equal(protocol.workers,10);
assert.deepEqual(build.seeds,protocol.seeds);
assert.equal(protocol.hashes.before,current.reference.wasmSha256);
assert.equal(protocol.hashes.after,current.draftAndStartingRewards.wasmSha256);
assert.equal(protocol.hashes.die,current.fromFirstDie.wasmSha256);
assert.equal(protocol.longBuildHash,sha(bytes('long-build.json')));
for(const k of ['before','after','die']){
  assert.equal(sha(bytes(k+'.wasm')),build.builds[k].wasmSha256);
  assert.equal(sha(bytes(k+'.cpp')),build.builds[k].sourceSha256);
  assert.equal(protocol.hashes[k],build.builds[k].wasmSha256);
}
const anchor='const double totalBudget = difficulty == 2 ? 8000 : 5000;';
const change='const double totalBudget = cached.diceStarted ? 10000 : (difficulty == 2 ? 8000 : 5000);';
const old=bytes('die.cpp').toString();
assert.equal(old.split(anchor).length,2);
const code=old.replace(anchor,change);
assert.equal(code.replace(change,anchor),old);
mkdirSync(dest,{recursive:false});
json('queue.json',{waitFor:source,hashes:protocol.hashes,games:100,created:new Date().toISOString(),pid:process.pid});
for(const part of ['before','after'])for(const ext of ['.cpp','.wasm'])save(part+ext,bytes(part+ext));
save('die.cpp',code);
const flags=JSON.parse(readFileSync(current.build)).die;
const env={...process.env,EM_CACHE:process.env.EM_CACHE||join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
execFileSync(process.env.EMXX||'em++',['die.cpp',...flags,'-o','die.wasm'],{env,cwd:dest,stdio:'inherit'});
const die={sourceSha256:sha(code),wasmSha256:sha(readFileSync(file('die.wasm')))};
assert.notEqual(die.wasmSha256,build.builds.die.wasmSha256);
const builds={...build.builds,die};
json('coverage-build.json',{flags,builds,anchor,change,parent:build});
json('baseline.json',{...read('baseline.json'),fromFirstDie:{...die,cpp:'die.cpp',wasm:'die.wasm'},
  completeDieBudgetMs:10000,draftBudgetMs:5000,experiment:true});
console.log('10 秒引擎已编译，等待 5 秒场完成核验',new Date().toISOString(),die);
while(!existsSync(join(source,'index.html')) || !existsSync(join(source,'summary.json'))){
  await pause(2000);
}
const summary=read('summary.json');
assert.equal(summary.gamesVerified,100);
assert.equal(summary.verifiedScoreComponents,1400);
assert.equal(summary.pairCount,50);
assert.deepEqual(summary.hashes,protocol.hashes);
const reference=protocol.games.map(({id,seed,candidateSeat:seat})=>{
  const g=read('games/game-'+id+'.json');
  assert.deepEqual([g.id,g.seed,g.candidateSeat,g.hashes],[id,seed,seat,protocol.hashes]);
  assert.equal(g.moves.length,18);
  assert.equal(read(g.replayPath).actions.length,g.actionsVerified);
  return {id,seed,seat,won:g.winner===seat,margin:g.totals[seat]-g.totals[1-seat],
    pure:g.moves.filter(m=>m.seat===seat && m.resource).length};
});
assert.equal(reference.filter(r=>r.won).length,summary.summaries.find(s=>s.role==='after').wins);
json('paired-5s.json',reference);
json('long-build.json',{...build,builds,originalBuilds:build.builds,pairedSha256:sha(readFileSync(file('paired-5s.json'))),
  budgets:{before:5000,after:10000},draftBudgetMs:5000,versions:['老基线 5647a6f · 5 秒','新基线 · 10 秒'],
  method:'与上一场逐个开局和座位配对。仅延长新基线完整骰子行动的时间，兑换、支付、奖励与重规划共享 10 秒。老基线始终 5 秒，两版开局选牌及起始资源各共享 5 秒。'});
const log=openSync(file('runner.log'),'wx');
const child=spawn(process.execPath,['--experimental-strip-types','scripts/run-resource-search-ab.mjs',dest,'--long-match','10','100'],
 {stdio:['ignore',log,log],detached:true});
save('runner.pid',child.pid+'\n');
child.unref();
console.log('已启动',child.pid,new Date().toISOString());
