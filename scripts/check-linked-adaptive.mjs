import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { formatAction } from '../src/game/action-labels.ts';

const original = resolve('outputs/advance-chain-vs-5647a6f-5s-100-v1');
const pooled = resolve('outputs/pooled-stock-chain-vs-5647a6f-5s-100-v1');
const current=resolve(process.argv[2]);
const out=join(current,'validation');
const advance=['stockProbe','goals','matched','added','protected','replyPairs','differentLanding','protectedWin'];

const load = (...p) => JSON.parse(readFileSync(join(...p)));
const sha = data => createHash('sha256').update(data).digest('hex');
function save(file, data) {
  writeFileSync(file + '.tmp', typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
  renameSync(file + '.tmp', file);
}
const baselineHash = '898039d0d486091735895c72e5e45a0ce0d13353f9bbb690aeecc850608137f4';
const originalHash = 'be502bffa6bd6ad5efa947cd2f309da338897b7823d15e74d1a099411e8798c2';
const fields = ['trainingBatches','deepBatches','thirdBranches','validationBatches',
  'alternateBatches','changedByValidation','knownContinuations','validatedRoots'];
const extra = ['extraChains','reconsidered','rescueBatches','rescued','validationCuts','finalActive','rescuedWin','chainWin'];
const resources = ['food','iron','pearl','coin','seal'];
const sum = xs => xs.reduce((n,x) => n+x,0);
function verifiedBytes(dir, role) {
  const build = load(dir, 'long-build.json');
  assert.equal(build.triple,true);
  assert.equal(build.builds.before.wasmSha256,baselineHash);
  assert.deepEqual(build.budgets,{before:5000,after:5000});
  assert.deepEqual(build.difficulties,{before:'normal',after:'normal'});
  const bytes=readFileSync(join(dir,role+'.wasm'));
  assert.equal(sha(bytes),build.builds[role].wasmSha256);
  assert.equal(sha(readFileSync(join(dir,role+'.cpp'))),build.builds[role].sourceSha256);
  if(dir===original)assert.equal(build.builds.after.wasmSha256,originalHash);
  else assert(build.chain && build.advanceCheck && build.pooledStock && build.adaptiveReview);
  return bytes;
}
const referee = await instantiateCore(verifiedBytes(original,'before'));
function checked(s,action) {
  assert(referee.actions(s).some(a=>equal(a,action)));
  return referee.advance(s,action);
}
function fixture(archive,id,ply) {
  const game = load(archive,'games','game-'+id+'.json');
  const replay = load(archive,game.replayPath);
  const m = game.moves.filter(x=>x.seat===game.candidateSeat)[ply-1];
  assert(m);
  let s = newGame(replay.config);
  assert.equal(s.config.difficulty,'normal');
  for(const a of replay.actions.slice(0,m.firstStep))s=checked(s,a);
  assert.equal(s.phase,'turn');
  assert.equal(s.steps,m.firstStep);
  assert.equal(s.actor,game.candidateSeat);
  return {s,m,game,replay};
}
function sameTurn(start,s) {
  return s.round===start.round && s.turn===start.turn && !['over','round'].includes(s.phase);
}
// Descriptive labels follow the match ledger. Only C++ generates the states.
function personnel(p) {
  return [p.courtiers.length,sum(p.courtiers.map(c=>c.floor)),p.warriors.length,p.gardeners.length];
}
function classify(start,end,gain) {
  const seat=start.actor, p=start.players[seat], q=end.players[seat];
  const main=personnel(q).some((v,i)=>v>personnel(p)[i]);
  const other=q.point>p.point || q.influence>p.influence || q.lanterns.length>p.lanterns.length ||
    q.card.id!==p.card.id || !equal(start.daimyo.taken,end.daimyo.taken);
  return {main,other,pure:gain&&!main&&!other};
}
function readPool(fn) {
  const pool=[];
  for(let i=0;i<4096;++i) {
    const stage=fn(i,-1);
    if(stage===-1)return pool;
    assert(stage>=0 && stage<=4);
    const path=[];
    for(let j=0;j<2000;++j) {
      const n=fn(i,j);
      if(j%5===0 && n===-1)break;
      path.push(n);
    }
    assert(path.length>0 && path.length<2000 && path.length%5===0);
    pool.push({stage,path});
  }
  assert.fail('Unterminated candidate pool');
}
async function probe(dir,archive,id,ply) {
  const chain=true;
  const bytes=verifiedBytes(dir,'after');
  const ai=await instantiateCore(bytes);
  const {s:start,m,game,replay}=fixture(archive,id,ply);
  const calls=[];
  let gain=false;const labels=[];let s=structuredClone(start),ms=0,wall=0,hits=0,replans=0,pool;
  while(sameTurn(start,s)) {
    assert.equal(s.actor,start.actor);
    assert(calls.length<150);
    const now=performance.now();
    const call=ai.choose(s);
    wall+=performance.now()-now;
    const {action,diagnostics:d}=call;
    assert(d.remainingMs<=5000 && d.allowanceMs<=d.remainingMs && d.allowanceMs>=0);
    if(!calls.length) {
      d.triple=Object.fromEntries([...fields,...extra,...advance].map((k,i)=>[k,ai.exports.triple_stat(i)]));
      for(const v of Object.values(d.triple))assert(Number.isSafeInteger(v)&&v>=0);
      if(chain) {
        pool=readPool(ai.exports.chain_path);
        assert.equal(pool.length,d.candidates);
        assert.equal(pool.filter(p=>p.stage===4).length,1);
        if(d.triple.validationBatches) {
          assert.equal(pool.filter(p=>p.stage>=3).length,d.triple.validatedRoots);
          assert.equal(d.triple.finalActive+d.triple.validationCuts,d.triple.validatedRoots);
        }
        assert(d.triple.rescued<=d.triple.reconsidered);
      }
      const t=d.triple;
      assert(t.protectedWin<=t.protected && t.protected<=t.stockProbe);
      assert(t.replyPairs<=Math.max(0,t.validationBatches-(dir===current?3:0)));
      assert.equal(d.remainingMs,5000);
      assert.equal(d.allowanceMs,4400);
      assert.equal(d.comparedRoots,d.legalActions);
      assert.equal(d.linkedWorlds,d.triple.trainingBatches+d.triple.validationBatches);
      assert((chain?[0,2,3,4]:[0,2]).includes(d.triple.validatedRoots));
    } else if(d.cacheHit) {
      ++hits;
      assert.equal(d.allowanceMs,0);
      assert.equal(call.nodes,0);
    } else if(d.allowanceMs>0) {
      ++replans;
      assert(d.remainingMs<5000 && d.remainingMs+ms<=5002,'A continuation restarted the budget');
    }
    calls.push(call);
    ms+=call.elapsedMs;
    const next=checked(s,action);
    assert.deepEqual(ai.advance(s,action),next);
    labels.push(formatAction(s,action).label);
    gain ||= resources.some(r=>next.players[start.actor][r]>s.players[start.actor][r]);
    s=next;
  }
  assert.equal(calls.filter(x=>x.action.type==='place').length,1);
  assert(ms<5100,'Check wall-clock overshoot');
  assert.deepEqual(ai.scores(s),referee.scores(s));
  return {id,ply,seat:start.actor,seed:game.seed,source:5,version:dir===current?'new':'old',
    original:m.labels,labels,kind:classify(start,s,gain),firstStep:m.firstStep,before:referee.scores(start),config:replay.config,startSha256:sha(JSON.stringify(start)),wasmSha256:sha(bytes),calls,ms,wall,hits,replans,pool,scores:referee.scores(s)};
}
if(!isMainThread){
  for(const t of workerData){
    const row=await probe(t.dir,t.archive,t.id,t.ply);
    save(join(out,t.file),JSON.stringify(row));
    parentPort.postMessage(t.file);
  }
}else{
  mkdirSync(out,{recursive:true});
  const positions=[];
  for(let id=1;id<=100;id++) {
    const [a,b]=[original,pooled].map(dir=>{
      const g=load(dir,'games','game-'+id+'.json'), r=load(dir,g.replayPath);
      return {...g,...r,m:g.moves.filter(x=>x.seat===g.candidateSeat)};
    });
    assert.deepEqual(a.config,b.config);
    assert.equal(a.candidateSeat,b.candidateSeat);
    for(let i=0;i<9;i++){
      const prefix=g=>g.actions.slice(0,g.m[i].firstStep);
      if(!equal(prefix(a),prefix(b)))break;
      const diag=g=>g.decisions.find(x=>x.step===g.m[i].firstStep).diagnostics;
      if([a,b].every(g=>diag(g).linkedCandidates>0)) {
        const weak=diag(a).triple.validationBatches<3, stock=a.m[i].resource;
        positions.push({archive:original,id,ply:i+1,weak,stock,round:a.m[i].round});
      }
    }
  }
  assert.equal(positions.length,207);
  assert.equal(positions.filter(x=>x.weak).length,45);
  save(join(out,'positions.json'),positions);
  // Counterbalance execution order. Repeat both engines on the union
  // of previously under-validated moves and all archived stock moves.
  const jobs=[positions,positions.filter(x=>x.weak||x.stock)].flatMap((list,pass)=>
    list.flatMap((p,i)=>((i+pass)%2?[current,original]:[original,current])
      .map(dir=>({...p,dir,file:[p.id,p.ply,dir===current?'new':'old',pass].join('-')+'.json'}))));
  const pending=jobs.filter(t=>{
    if(!existsSync(join(out,t.file))) return true;
    assert.equal(load(out,t.file).wasmSha256,load(t.dir,'long-build.json').builds.after.wasmSha256);
    return false;
  });
  const n=10;
  let count=jobs.length-pending.length;
  console.log(new Date().toISOString(),positions.length,'positions',pending.length,'remaining');
  await Promise.all(Array.from({length:n},(_,i)=>new Promise((ok,no)=>{
    const w=new Worker(new URL(import.meta.url),{argv:[current],workerData:pending.filter((_,j)=>j%n===i)});
    w.on('message',()=>{if(++count%10===0)console.log(new Date().toISOString(),count,'/',jobs.length);});
    w.on('error',no);
    w.on('exit',code=>code===0?ok():no(Error('worker '+code)));
  })));
  for(const t of jobs){
    const a=load(out,t.file),b=load(out,[t.id,t.ply,'old',0].join('-')+'.json');
    assert.equal(a.startSha256,b.startSha256);
    assert.equal(a.wasmSha256,load(t.dir,'long-build.json').builds.after.wasmSha256);
  }
  console.log('207 paired starts verified',jobs.length/2-207,'repeat pairs');
}
