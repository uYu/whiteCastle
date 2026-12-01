import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync,gzipSync} from 'node:zlib';
import {Session} from 'node:inspector';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from './uct-uniform.ts';
import type {Game} from '../src/game/types.ts';

const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s'),root=resolve(process.env.WC_CPU_PROFILE_ROOT??join(parent,'performance'));
const budget=Number(process.argv[2]??10000),limit=Number(process.argv[3]??16);
assert.ok(budget>0&&budget<=10000);assert.ok(limit>0);
const db=new DatabaseSync(join(parent,'match/run.sqlite3'),{readOnly:true});
const probes:any[]=[],games:any[]=[];
for(const game of [25,26]){
 const saved=JSON.parse(inflateSync(db.prepare('SELECT payload FROM games WHERE game=?').get(game)!.payload as Uint8Array).toString());games.push(saved);
 const referee=await instantiateCore(readFileSync(join(parent,'match/cores/new.wasm')));let state=newGame(saved.replay.config);
 const seen=new Set<string>();
 for(let step=0;step<saved.replay.actions.length;step++){
  const d=saved.decisions.find((d:any)=>d.step===step);
  if(d&&(d.phase==='draft'||d.phase==='turn')){
   const key=d.phase+':'+d.round+':'+d.controller;
   if(!seen.has(key)){seen.add(key);probes.push({game,seed:saved.seed,phase:d.phase,round:d.round,controller:d.controller,step,state:structuredClone(state),archived:d});}
  }
  state=referee.advance(state,saved.replay.actions[step]);
 }
 assert.deepEqual(referee.scores(state),saved.scores);
}
db.close();
const session=new Session();session.connect();
const post=(method:string,params:any={})=>new Promise<any>((done,reject)=>session.post(method as any,params,(e,r)=>e?reject(e):done(r)));
await post('Profiler.enable');await post('Profiler.setSamplingInterval',{interval:1000});
const selected=process.env.WC_CPU_PROFILE_INDICES?process.env.WC_CPU_PROFILE_INDICES.split(',').map(i=>probes[Number(i)]):probes.slice(0,limit),results:any[]=[];
assert.ok(selected.length&&selected.every(Boolean));
const profileStartMs=performance.now();
await post('Profiler.start');
for(const p of selected){
 const core=await instantiateCore(readFileSync(join(root,p.controller+'.wasm')));
 const cpu=process.cpuUsage(),start=performance.now();
 const decision=uniformDecision(core,p.state,budget),wallMs=performance.now()-start,cpuUsage=process.cpuUsage(cpu);
 results.push({game:p.game,seed:p.seed,phase:p.phase,round:p.round,controller:p.controller,step:p.step,budgetMs:budget,startMs:start,wallMs,cpuMs:(cpuUsage.user+cpuUsage.system)/1000,
  elapsedMs:decision.elapsedMs,iterations:decision.iterations,nodes:decision.nodes,rolloutSteps:decision.rolloutSteps,action:decision.action});
 console.log(JSON.stringify(results.at(-1)));
}
const {profile}=await post('Profiler.stop');session.disconnect();
const nodes=new Map<number,any>(profile.nodes.map((n:any)=>[n.id,n])),parents=new Map<number,number>();
for(const node of profile.nodes)for(const child of node.children??[])parents.set(child,node.id);
const self=new Map<string,number>(),inclusive=new Map<string,number>();
for(let i=0;i<profile.samples.length;i++){
 const weight=profile.timeDeltas[i]??1000;let id=profile.samples[i];const leaf=nodes.get(id)?.callFrame.functionName||'(anonymous)';self.set(leaf,(self.get(leaf)||0)+weight);
 const seen=new Set<string>();while(id){const name=nodes.get(id)?.callFrame.functionName||'(anonymous)';if(!seen.has(name)){inclusive.set(name,(inclusive.get(name)||0)+weight);seen.add(name);}id=parents.get(id)!;}
}
const sum=[...self.values()].reduce((s,x)=>s+x,0),sort=(m:Map<string,number>)=>[...m].map(([name,microseconds])=>({name,ms:microseconds/1000,percent:microseconds/sum*100})).sort((a,b)=>b.ms-a.ms);
const output={scope:'CPU sampling of existing saved positions, not newly played games. Cold search caches; real time allowance per probe. No source or Wasm instruction changes.',budgetMs:budget,profileStartMs,
 games:games.map(g=>({game:g.game,seed:g.seed,newSeat:g.newSeat,scores:g.scores,totals:g.totals,durationMs:g.durationMs})),probes:results,self:sort(self),inclusive:sort(inclusive),sampledMs:sum/1000};
writeFileSync(join(root,'cpu-'+budget+'ms.json'),JSON.stringify(output,null,2));
writeFileSync(join(root,'cpu-'+budget+'ms.cpuprofile.gz'),gzipSync(JSON.stringify(profile)));
console.log(JSON.stringify({probes:results.length,self:output.self.slice(0,18),inclusive:output.inclusive.slice(0,20)},null,2));
