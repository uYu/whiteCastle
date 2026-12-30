// Reconsider one full die from an archived position. Future replay actions
// are never given to either search. The partial alternatives are not games.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { newGame,core } from './native-runtime.ts';
import { formatAction } from '../src/game/action-labels.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';

const [folder,archive,mode] = process.argv.slice(2);
assert(folder && archive && ['verify','compare'].includes(mode),
  'Usage: node --experimental-strip-types scripts/check-linked-coverage.mjs BUILD MATCH verify|compare');
const dir=resolve(folder);
const json=f=>JSON.parse(readFileSync(f,'utf8'));
const hash=data=>createHash('sha256').update(data).digest('hex');
const info=json(join(dir,'coverage-build.json'));
const bytes=Object.fromEntries(['before','after'].map(k=>[k,readFileSync(join(dir,k+'.wasm'))]));
assert.equal(hash(bytes.before),info.parent.wasmSha256);
assert.equal(hash(bytes.after),info.wasm);
const protocol=json(join(archive,'protocol.json'));
assert.equal(protocol.hashes.after,hash(bytes.before));
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const prefix=game=>{
  const own=game.moves.filter(m=>m.version==='after');
  const i=own.findIndex((m,j)=>m.resource && own[j+1]?.resource);
  if(i<0)return;
  return {id:game.id,step:own[i].firstStep,number:i+1,seed:game.seed,seat:game.candidateSeat,
    recorded:own[i].labels,source:game.replayPath,scores:game.scores};
};
function replay(x) {
  const save=json(join(archive,x.source));
  let s=newGame({...save.config,difficulty:'normal'});
  for(const a of save.actions.slice(0,x.step))s=core.advance(s,a);
  assert.equal(s.steps,x.step);
  assert.equal(s.phase,'turn');
  assert.equal(s.actor,x.seat);
  return s;
}
async function run(s,role,clockStep=0) {
  let time=0;
  const ai=await instantiateCore(bytes[role],clockStep?()=>time+=clockStep:undefined);
  const {actor,round,turn}=s;
  const scores=state=>core.scores(state)[actor];
  const start=scores(s);
  const resources=state=>['food','iron','pearl','coin','seal'].map(k=>state.players[actor][k]);
  const assets=state=>{
    const p=state.players[actor];
    return [p.courtiers.length,sum(p.courtiers.map(c=>c.floor)),p.gardeners.length,p.warriors.length,
      p.point,p.influence,p.lanterns.length,p.card.id,state.daimyo.taken.filter(i=>i===actor).length];
  };
  const owned=assets(s), labels=[], actions=[];
  let elapsed=0,first,metrics,resourceGain=false,remaining=Infinity;
  while(s.round===round && s.turn===turn && !['round','over'].includes(s.phase)) {
    assert.equal(s.actor,actor);
    assert(actions.length<200);
    const {action,diagnostics:d,elapsedMs}=ai.choose(s);
    if (!actions.length) {
      assert.equal(d.remainingMs,5000);
      assert.equal(d.allowanceMs,4400);
      assert.equal(d.comparedRoots,d.retainedRoots);
      if (role==='after')assert.equal(d.comparedRoots,d.legalActions);
      first=d;
      if(role==='after') {
        const [menus,extraMenus,extraSlot,selected,early,revisited]=Array.from({length:6},(_,i)=>ai.exports.coverage_stat(i));
        metrics={menus,extraMenus,extraSlot,selected,early,revisited};
      }
    }
    if (d.replanning && !d.cacheHit) assert(d.remainingMs<remaining);
    if(d.remainingMs>0)remaining=d.remainingMs;
    elapsed+=elapsedMs;
    actions.push(action);
    labels.push(formatAction(s,action).label);
    const n=core.advance(s,action);
    assert.deepEqual(ai.advance(s,action),n);
    const old=resources(s);
    resourceGain ||= resources(n).some((v,i)=>v>old[i]);
    s=n;
  }
  const end=scores(s);
  const pure=resourceGain && assets(s).every((v,i)=>v===owned[i]);
  return {start,end,delta:sum(end)-sum(start),pure,actions,labels,elapsed,first,metrics};
}

const cases=protocol.games.map(t=>join(archive,'games','game-'+t.id+'.json'));
if(mode==='verify'){
  const probe=prefix(json(cases[43]));
  const s=replay(probe);
  const h=structuredClone(s);
  h.decks.forEach(deck=>deck.reverse());h.rng=456787;
  const a=await run(s,'after',.009), b=await run(h,'after',.009);
  assert.deepEqual(a,b);
  assert(a.first.linkedWorlds>=3);
  assert(a.metrics.menus>0 && a.metrics.extraMenus>0);
  const t=await run(s,'before',.009);
  assert.equal(a.first.legalActions,t.first.legalActions);
  console.log('Public-state invariance, full root coverage, legal chain and shared budget verified.',a.metrics);
} else {
  const results=[];
  for (const path of cases) {
    const x=prefix(json(path));
    if(!x)continue;
    const s=replay(x);
    // Alternate the evaluation order across positions.
    for(const role of results.length%2?['after','before']:['before','after'])x[role]=await run(s,role);
    assert.deepEqual(x.after.start,x.before.start);
    assert.equal(x.after.first.legalActions,x.before.first.legalActions);
    results.push(x);
    writeFileSync(join(dir,'paired-positions.json'),JSON.stringify(results,null,2)+'\n');
    console.log(x.id,x.step,x.before.pure,x.after.pure,x.before.delta,x.after.delta);
  }
}
