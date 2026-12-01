// Read-only analysis after the user stopped E1; not a completed preregistered gate.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {resolve,join} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {offlineValue} from './uct-value-offline.ts';
import {e1Probe} from './e1-value-cutoff.ts';
const root=resolve('outputs/value-cutoff-archive-screen-20261115'),newRoot=resolve('outputs/value-cutoff-e1-20261115');
const archived=JSON.parse(read(join(root,'results.json'),'utf8')),status=JSON.parse(read(join(newRoot,'status.json'),'utf8'));
assert.equal(status.status,'stopped_by_user');assert.equal(status.completed,10);
const core=await instantiateCore(read('src/game/wasm/white-castle.wasm')),inference=await instantiateCore(read(join(newRoot,'cores/common.wasm')));
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0),mean=(xs:number[])=>sum(xs)/xs.length,sd=(xs:number[])=>Math.sqrt(mean(xs.map(x=>(x-mean(xs))**2)));
const cohorts=[...archived.cohorts.map((c:any)=>({...c,rows:c.rows.map((r:any)=>({...r,replayPath:join(root,r.replay)}))})),{id:'new-5s-stopped-10',budgetMs:5000,independentSeeds:10,rows:status.games.map((g:any)=>{
 const s=JSON.parse(read(join(newRoot,'observations',g.key+'.json'),'utf8')),pred=offlineValue(inference,s),legacy=e1Probe(inference,s,30)[0];
 return {...g,game:g.id,target:g.totals[0]-g.totals[1],learned:pred.prediction0,legacy,current:pred.current,replayPath:join(newRoot,g.replayPath)};
})}];
const result:any={scope:'Exploratory diagnostics; original 30-game E1 gate remains incomplete; no training or tuning',cohorts:[]};
for(const c of cohorts){
 const rows:any[]=[];
 for(const r of c.rows){
  const save=JSON.parse(read(r.replayPath,'utf8'));let s=newGame(save.config),cutoff:any=null;
  for(const a of save.actions){if(cutoff===null&&s.round===3&&s.turn===0&&s.phase==='turn'&&s.pending.length===0)cutoff=structuredClone(s);s=core.advance(s,a);}
  assert.ok(cutoff);assert.equal(s.phase,'over');const final=core.scores(s),current=core.scores(cutoff);assert.deepEqual(final,r.scores);
  const remainingComponents=Array.from({length:7},(_,i)=>(final[0][i]-current[0][i])-(final[1][i]-current[1][i]));
  assert.equal(sum(remainingComponents),r.target-r.current);
  const future=r.target-r.current,learnedFuture=r.learned-r.current,legacyFuture=r.legacy-r.current;
  rows.push({...r,currentScores:current,remainingComponents,actualFuture:future,learnedFuture,legacyFuture,learnedError:r.learned-r.target,legacyError:r.legacy-r.target});
 }
 const bySeed=new Map();for(const r of rows)bySeed.set(r.seed,[...(bySeed.get(r.seed)??[]),r]);
 function metric(key:string){return Math.sqrt(mean([...bySeed.values()].map((rs:any)=>mean(rs.map((r:any)=>(r[key]-r.target)**2)))));}
 const errorStats=(key:string)=>({bias:mean(rows.map((r:any)=>r[key]-r.target)),mae:mean(rows.map((r:any)=>Math.abs(r[key]-r.target))),rmse:metric(key)});
 const correct=(p:number,t:number)=>Math.sign(p)===Math.sign(t);
 const worst=rows.slice().sort((a,b)=>b.learnedError**2-a.learnedError**2).slice(0,5).map(r=>({game:r.game,seed:r.seed,target:r.target,current:r.current,learned:r.learned,legacy:r.legacy,remainingComponents:r.remainingComponents,learnedError:r.learnedError,legacyError:r.legacyError,replayPath:r.replayPath}));
 const summary={id:c.id,games:rows.length,seeds:bySeed.size,budgetMs:c.budgetMs,rmse:{learned:metric('learned'),legacy:metric('legacy'),current:metric('current')},
  errors:{learned:errorStats('learned'),legacy:errorStats('legacy')},futureSpread:{actual:sd(rows.map(r=>r.actualFuture)),learned:sd(rows.map(r=>r.learnedFuture)),legacy:sd(rows.map(r=>r.legacyFuture))},
  futureMAE:{learned:mean(rows.map(r=>Math.abs(r.learnedFuture-r.actualFuture))),legacy:mean(rows.map(r=>Math.abs(r.legacyFuture-r.actualFuture)))},
  learnedBetterGames:rows.filter(r=>Math.abs(r.learnedError)<Math.abs(r.legacyError)).length,drawnErrorGames:rows.filter(r=>Math.abs(r.learnedError)===Math.abs(r.legacyError)).length,
  remainingComponentStd:Array.from({length:7},(_,i)=>sd(rows.map(r=>r.remainingComponents[i]))),worstCases:worst,rows};
 result.cohorts.push(summary);
}
write(join(root,'diagnosis.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify({cohorts:result.cohorts.map((c:any)=>({...c,rows:undefined,worstCases:c.worstCases.slice(0,2)}))}));
