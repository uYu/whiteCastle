import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { newGame } from '../src/game/engine.ts';
import { formatAction } from '../src/game/action-labels.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { uniformDecision } from './uct-uniform.ts';

export const source=resolve('outputs/mcts-reply-ab-v1');
export const out=resolve('outputs/mcts-reply-loss-review-v1');
export const read=file=>JSON.parse(readFileSync(file,'utf8'));
export const hash=data=>createHash('sha256').update(data).digest('hex');
export const exact=state=>{const {log,...ruleState}=state;return hash(JSON.stringify(ruleState));};
export function save(file,value) {
  const tmp=file+'.'+process.pid+'.tmp';
  writeFileSync(tmp,JSON.stringify(value)+'\n');renameSync(tmp,file);
}
const summary=read(join(source,'summary.json')),build=read(join(source,'mcts-build.json'));
export const losses=summary.games.filter(g=>!g.after.win).map(g=>g.id);
assert.deepEqual(losses,[1,5,6,7,8,9,10]);
const self=fileURLToPath(import.meta.url);
async function core(name,sha) {
  const bytes=readFileSync(join(source,name+'.wasm'));assert.equal(hash(bytes),sha);
  return instantiateCore(bytes);
}
export const referee=()=>core('rules',build.rulesHash);
export async function history(id,rules) {
  assert.ok(losses.includes(id));
  const game=read(join(source,'games','game-'+id+'.json'));
  const replay=read(join(source,game.replayPath));
  assert.deepEqual(game.hashes,read(join(source,'protocol.json')).hashes);
  const states=[newGame(replay.config)],rolls={};
  for(const action of replay.actions) {
    const s=states.at(-1),n=rules.advance(s,action);
    if(n.round!==s.round)rolls[n.round]={bridges:n.bridges,rng:n.rng};
    states.push(n);
  }
  assert.equal(states.at(-1).phase,'over');
  assert.deepEqual(rules.scores(states.at(-1)),game.scores);
  return {game,replay,states,rolls};
}

export function checkedAdvance(rules,rolls,s,a) {
  assert.ok(rules.actions(s).some(x=>same(x,a)),'Illegal action '+JSON.stringify(a));
  const n=rules.advance(s,a);
  if(s.round!==n.round)assert.deepEqual({bridges:n.bridges,rng:n.rng},rolls[n.round]);
  for(let t=0;t<s.decks.length;t++){
    const before=s.decks[t],after=n.decks[t],taken=before.length-after.length;
    assert.ok(taken>=0);assert.deepEqual(after,before.slice(taken));
  }
  return n;
}
export const ended=(s,root)=>s.phase==='over'||s.phase==='round'||s.turn!==root.turn||s.round!==root.round||s.actor!==root.actor;
export function decisionWindow(h,step){
  const m=h.game.moves.find(m=>m.firstStep===step);
  if(m)return m;
  const s=h.states[step];
  assert.equal(s.phase,'resolve');assert.equal(s.turn,6);
  let endStep=step+1;
  while(!ended(h.states[endStep],s))endStep++;
  return {firstStep:step,endStep,seat:s.actor,round:s.round,turn:s.turn,settlement:true};
}
export function walk(h,rules,step,path) {
  const root=h.states[step],labels=[],events=[],revealIndices=[];
  let s=root;
  for(const [i,a] of path.entries()){
    assert.ok(!ended(s,root));
    const n=checkedAdvance(rules,h.rolls,s,a);
    labels.push(formatAction(s,a).label);
    const before=rules.scores(s)[root.actor],after=rules.scores(n)[root.actor];
    if(after.some((x,j)=>x!==before[j]) || ['garden','gate','warrior','climb'].includes(a.type))
      events.push({i,action:a,label:labels.at(-1),delta:after.map((v,j)=>v-before[j])});
    if(s.rng!==n.rng||s.decks.some((d,k)=>d.length!==n.decks[k].length))revealIndices.push(i);
    s=n;
  }
  assert.ok(ended(s,root),'Forced prefix is not a whole turn');
  return {end:s,endpoint:exact(s),events,labels,revealIndices};
}

export async function confirm(job) {
  const {game:id,step,arm,rep}=job,tag='g'+id+'-s'+step+'-'+arm+'-r'+rep;
  const record=join(out,'confirmations',tag+'.json');
  if(existsSync(record)){
    const previous=read(record);
    assert.deepEqual(previous.hashes,read(join(source,'protocol.json')).hashes);
    assert.equal(hash(readFileSync(join(out,previous.replay))),previous.sha256);
    if(arm!=='actual')assert.deepEqual(previous.path,job.path);
    return;
  }
  const rules=await referee(),h=await history(id,rules);
  const m=decisionWindow(h,step);
  assert.ok(m && m.seat===h.game.candidateSeat && m.round>=2);
  const root=h.states[step],actual=h.replay.actions.slice(step,m.endStep);
  const forced=arm==='actual'?actual:job.path;
  const replay={...h.replay,actions:h.replay.actions.slice(0,step).concat(forced)};
  const full=walk(h,rules,step,forced);
  const cores=await Promise.all([0,1].map(seat=>{
    const name='macro-'+(seat===m.seat?'after':'before');
    return core(name,build.builds[name].wasmSha256);
  }));
  let s=full.end;
  const elapsed=[];
  while(s.phase!=='over'){
    assert.ok(replay.actions.length<1800);
    const d=s.phase==='round'?null:uniformDecision(cores[s.actor],s,5000);
    if(d){
      const prev=elapsed.at(-1);
      if(prev && prev.round===s.round && prev.turn===s.turn && prev.seat===s.actor)assert.equal(d.spentBeforeMs,prev.spentAfter);
      assert.ok(d.allocatedMs<=d.remainingBeforeMs);
      elapsed.push({round:s.round,turn:s.turn,seat:s.actor,spentBefore:d.spentBeforeMs,spentAfter:d.spentAfterMs,
        elapsed:d.elapsedMs,iterations:d.iterations});
    }
    const a=d?d.action:{type:'next'};
    replay.actions.push(a);
    s=checkedAdvance(rules,h.rolls,s,a);
  }
  const target='replays/'+tag+'.json';
  save(join(out,target),replay);
  const stored=read(join(out,target));
  let check=newGame(stored.config);
  for(const [i,a] of stored.actions.entries()){
    if(i===step)assert.deepEqual(check,root);
    check=checkedAdvance(rules,h.rolls,check,a);
  }
  assert.deepEqual(check,s);
  const scores=rules.scores(check),totals=scores.map(row=>row.reduce((x,y)=>x+y,0));
  const seat=m.seat,margin=totals[seat]-totals[1-seat];
  const winner=totals[0]===totals[1]?s.order[0]:Number(totals[1]>totals[0]);
  save(record,{id,step,arm,rep,seat,path:forced,labels:full.labels,events:full.events,
    revealIndices:full.revealIndices,endpoint:full.endpoint,scores,totals,margin,winner,elapsed,
    replay:target,sha256:hash(readFileSync(join(out,target))),actions:stored.actions.length,hashes:h.game.hashes});
  console.log(tag,totals[seat]+'–'+totals[1-seat],margin);
}

if(process.argv[1] && resolve(process.argv[1])===self) {
  for(const dir of ['confirmations','replays','selections']) mkdirSync(join(out,dir),{recursive:true});
  if(process.argv[2]==='worker') await confirm(JSON.parse(process.argv[3]));
  else {
    const selected=read(process.argv[2]);
    const jobs=selected.flatMap(c=>[1,2].flatMap(rep=>[...(rep===1?c.arms:c.arms.slice().reverse())].map(a=>({game:c.game,step:c.step,arm:a.arm,path:a.path,rep}))));
    const pending=jobs.filter(j=>!existsSync(join(out,'confirmations','g'+j.game+'-s'+j.step+'-'+j.arm+'-r'+j.rep+'.json')));
    const width=Math.max(1,Math.min(5,Number(process.argv[3]??4)));
    async function lane(){
      while(pending.length) {
        const job=pending.shift();
        await new Promise((done,fail)=>{
          const p=spawn(process.execPath,[self,'worker',JSON.stringify(job)],{stdio:'inherit'});
          p.once('error',fail);p.once('exit',(c,s)=>c===0?done():fail(Error(JSON.stringify(job)+' '+(s??c))));
        });
      }
    }
    await Promise.all(Array.from({length:width},lane));
  }
}
