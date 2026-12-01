// Offline audit only: never requests an AI decision or creates another game.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,readdirSync,statSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
const root=resolve(process.argv[2]??'outputs/opening-link-match-20261117-10s');
const sha=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex');
const protocol=JSON.parse(read(join(root,'protocol.json'),'utf8'));
const status=JSON.parse(read(join(root,'status.json'),'utf8'));
assert.equal(status.status,'complete');assert.equal(status.completed,50);
assert.equal(sha(read('native/white_castle.cpp')),protocol.productionSourceSha256,'Production source changed');
assert.equal(sha(read('src/game/wasm/white-castle.wasm')),protocol.productionWasmSha256,'Production Wasm changed');
for(const f of JSON.parse(read(join(root,'runtime-manifest.json'),'utf8'))){assert.equal(sha(read(f.saved)),f.sha256);assert.equal(sha(read(f.path)),f.sha256,'Match runtime changed: '+f.path);}
const bytes:any={};for(const b of protocol.builds){bytes[b.name]=read(join(root,'cores',b.name+'.wasm'));assert.equal(sha(bytes[b.name]),b.wasmSha256);assert.equal(sha(read(join(root,'cores',b.name+'.cpp'))),b.sourceSha256);}
const core=await instantiateCore(bytes.old),v2=await instantiateCore(bytes.new);
const games:any[]=[];let actions=0,protectedChoices=0,sharedCalls=0;
const res=['food','iron','pearl','coin','seal'] as const;
function snap(s:any,p:number){const x=s.players[p];return {res:res.map(r=>x[r]),people:[x.courtiers.length,x.warriors.length,x.gardeners.length],floors:x.courtiers.reduce((s:number,c:any)=>s+c.floor,0),point:x.point,influence:x.influence,card:x.card.id,lanterns:x.lanterns.length,favors:s.daimyo.taken.filter((x:number)=>x===p).length};}
for(const task of protocol.matchups){
 const g=JSON.parse(read(join(root,'games',`game-${task.game}.json`),'utf8')),replay=JSON.parse(read(join(root,'replays',`game-${task.game}.json`),'utf8'));
 assert.equal(g.seed,task.seed);assert.equal(g.newSeat,task.newSeat);assert.deepEqual(g.replay,replay);
 let state=newGame(replay.config),macro:any=null;const macros:any[]=[];
 for(const a of replay.actions){
  if(!macro&&state.phase==='turn')macro={actor:state.actor,round:state.round,turn:state.turn,start:snap(state,state.actor),gain:[0,0,0,0,0]};
  const before=macro?snap(state,macro.actor):null,next=core.advance(state,a);assert.deepEqual(v2.advance(state,a),next);actions++;
  if(macro){const after=snap(next,macro.actor);res.forEach((_,i)=>macro.gain[i]+=Math.max(0,after.res[i]-before!.res[i]));
   if(next.turn!==macro.turn||next.round!==macro.round||next.phase==='round'||next.phase==='over'){
    macro.main=after.people.some((x:number,i:number)=>x>macro.start.people[i])||after.floors>macro.start.floors;
    const other=after.point>macro.start.point||after.influence>macro.start.influence||after.card!==macro.start.card||after.lanterns>macro.start.lanterns||after.favors>macro.start.favors;
    macro.resource=!macro.main&&!other&&macro.gain.some((x:number)=>x>0);macros.push(macro);macro=null;
   }
  }state=next;
 }
 assert.equal(state.phase,'over');assert.equal(macros.length,18);assert.equal(g.macros.length,18);
 assert.deepEqual(core.scores(state),g.scores);assert.deepEqual(v2.scores(state),g.scores);
 assert.ok(g.scores.every((s:number[])=>s.length===7));assert.deepEqual(g.scores.map((s:number[])=>s.reduce((a,b)=>a+b,0)),g.totals);
 macros.forEach((m,i)=>{for(const k of ['actor','round','turn','main','resource'])assert.equal(m[k],g.macros[i][k],`Macro classification ${task.game}/${i}/${k}`);});
 for(const m of g.macros){const ds=g.decisions.filter((d:any)=>d.step>=m.startStep&&d.step<m.endStep);assert.ok(Math.abs(ds.reduce((s:number,d:any)=>s+d.elapsedMs,0)-m.coreMs)<.001);assert.ok(m.coreMs<=10050);sharedCalls+=Math.max(0,ds.length-1);}
 for(const d of g.decisions){
  assert.equal(d.search,d.controller==='new'&&d.round===1?'v2':'default');
  if(d.search==='v2'){
   const t=d.diagnostics;assert.ok(t.spentAfter<=10050);
   if(t.activeDice&&!t.mainDone&&t.certificates){protectedChoices++;assert.ok(d.candidates[t.chosen].certified);}
  }
 }
 games.push(g);
}
const mean=(x:number[])=>x.reduce((a,b)=>a+b,0)/x.length;
const pairDiffs=Array.from({length:25},(_,i)=>mean(games.filter(g=>g.seed===protocol.seedStart+i).map(g=>g.totals[g.newSeat]-g.totals[1-g.newSeat])));
const pairedMean=mean(pairDiffs),se=Math.sqrt(pairDiffs.reduce((s,x)=>s+(x-pairedMean)**2,0)/24/25);
const summaries=['new','old'].map(who=>{
 const seat=(g:any)=>who==='new'?g.newSeat:1-g.newSeat;
 const ms=games.flatMap(g=>g.macros.filter((m:any)=>m.round===1&&m.actor===seat(g)));
 const totals=games.map(g=>g.totals[seat(g)]);
 return {controller:who,label:protocol.labels[who],games:50,wins:games.filter(g=>g.winnerController===who).length,winRate:games.filter(g=>g.winnerController===who).length/50,meanTerminalScore:mean(totals),minTerminalScore:Math.min(...totals),maxTerminalScore:Math.max(...totals),meanScoreComponents:protocol.scoreLabels.map((_:string,i:number)=>mean(games.map(g=>g.scores[seat(g)][i]))),firstRoundMacros:ms.length,firstRoundResourceOnly:ms.filter((m:any)=>m.resource).length,firstRoundResourceOnlyRate:ms.filter((m:any)=>m.resource).length/ms.length,firstRoundMain:ms.filter((m:any)=>m.main).length};
});
const audit={status:'passed',completeGames:50,scoreRows:100,scoreComponentsPerRow:7,cppReplayedActions:actions,protectedV2Choices:protectedChoices,eligibilityOverrides:0,linkedCallsSharingBudget:sharedCalls,productionUnchanged:true,round2And3DefaultDispatch:true,maximumWholeActionCoreMs:Math.max(...games.flatMap(g=>g.macros.map((m:any)=>m.coreMs))),cpuRatio:status.cpuRatio,lowCpuDecisions:status.lowCpuDecisions,summaries,pairedSeedTerminalDifference:{pairs:25,mean:pairedMean,approximate95PercentTInterval:[pairedMean-2.0639*se,pairedMean+2.0639*se],method:'Average swapped-seat score differences within each seed; t interval across 25 independent seeds. Descriptive estimate, not a promotion criterion.'},equalScoreGames:games.filter(g=>g.equalScore).length,finishedAt:new Date().toISOString()};
write(join(root,'verification.json'),JSON.stringify(audit,null,2));
// Standalone report: embeds the final snapshot so local-file viewing needs no server.
let html=read(join(root,'index.html'),'utf8');html=html.replace("const d=await(await fetch('status.json?t='+Date.now())).json()",'const d='+JSON.stringify(status).replaceAll('<','\\u003c')).replace('refresh();setInterval(refresh,1000);','refresh();');
write(join(root,'report.html'),html);
function files(dir:string):string[]{return readdirSync(dir).flatMap(f=>{const p=join(dir,f);return statSync(p).isDirectory()?files(p):[p];});}
const entries=files(root).filter(p=>!['manifest.json','run.log','verification.log','server.log','status.tmp'].includes(relative(root,p))&&!p.endsWith('.tmp')).map(p=>({path:relative(root,p),bytes:statSync(p).size,sha256:sha(read(p))}));
write(join(root,'manifest.json'),JSON.stringify({files:entries},null,2));console.log(JSON.stringify(audit));
