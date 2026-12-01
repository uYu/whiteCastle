import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {replayResourceFuture} from './resource-search-probe.ts';
import type {Action} from '../src/game/types.ts';

const root='outputs/resource-planning-20261111';
const trace=JSON.parse(readFileSync(`${root}/before-traces.json`,'utf8'));
const normal=trace.traces.find((t:any)=>t.difficulty==='normal');
const hard=trace.traces.find((t:any)=>t.difficulty==='hard');
const target=(t:any)=>t.path[0]?.type==='place'&&t.path[0].color==='black'&&t.path[0].side==='right'&&t.path[0].space==='domain-black';
const normalPlan=normal.trials.find((t:any)=>target(t)&&t.path.some((a:any)=>a.type==='climb'&&a.room==='daimyo'));
const hardPlan=hard.trials.find(target);
const combo=normal.trials.find((t:any)=>t.path[0]?.type==='place'&&t.path[0].color==='coral'&&t.path[0].side==='left'&&t.path[0].space==='outside1'&&t.path.some((a:any)=>a.type==='gate')&&t.path.some((a:any)=>a.type==='warrior'));
assert.ok(normalPlan&&hardPlan&&combo);
const well:Action={type:'place',color:'white',side:'right',space:'well'};
const domain:Action={type:'place',color:'black',side:'right',space:'domain-black'};
const plans:{id:string;name:string;path:Action[];salt:number}[]=[
 {id:'well-skip',name:'原选择：井拿钱并跳过奖励',path:[well,{type:'stop'}],salt:0},
 {id:'well-claim',name:'井拿钱并领取免费奖励',path:[well,{type:'choose',index:0},{type:'choose',index:0}],salt:0},
 {id:'gate-only',name:'黑领地行：仅家臣入城',path:[domain,{type:'gate'},{type:'stop'}],salt:0},
 {id:'gate-daimyo',name:'黑领地行：家臣入城并晋升原家臣到大名',path:normalPlan.path,salt:normalPlan.salt},
 {id:'gate-room',name:'黑领地行：家臣入城并晋升另一家臣到一层',path:hardPlan.path,salt:hardPlan.salt},
 {id:'warrior-gate',name:'城外：武士＋家臣＋晋升',path:combo.path,salt:combo.salt},
];
const bytes=readFileSync(`${root}/before/probe.wasm`),core=await instantiateCore(bytes);
const referee=await instantiateCore(readFileSync('src/game/wasm/white-castle.wasm'));
const scenarios:any[]=[],results:any[]=[];
const costs=[{id:'production',width:16,work:2200,worlds:64},{id:'more-work',width:16,work:18000,worlds:10}];
let checkedTransitions=0;
for(const cost of costs){
 for(let world=0;world<cost.worlds;world++){
  const salt=Math.imul(world+1,0x85ebca6b)>>>0;
  for(const plan of plans){
   const begin=performance.now();
   const future=replayResourceFuture(core,trace.state,plan.path,plan.salt,salt,cost.width,cost.work);
   const wallMs=performance.now()-begin;
   assert.ok(future.complete,`${cost.id}/${world}/${plan.id}`);
   future.sampledStart.log=[];
   if(!scenarios[world])scenarios[world]={world,salt,start:future.sampledStart};
   else assert.deepEqual(future.sampledStart,scenarios[world].start);
   let end=future.sampledStart;
   for(const action of future.actions){end=referee.advance(end,action);checkedTransitions++;}
   assert.equal(end.phase,'over');assert.deepEqual(referee.scores(end),future.scores);
   const totals=future.scores.map(row=>row.reduce((a,b)=>a+b,0));
   const margin=totals[1]-totals[0]||(end.order[0]===1?.25:-.25);
   results.push({mode:cost.id,world,plan:plan.id,nodes:future.nodes,wallMs,scores:future.scores,totals,margin,actions:future.actions,
    pieces:end.players.map(p=>[p.courtiers.length,p.warriors.length,p.gardeners.length]),
    remaining:end.players.map(p=>[p.food,p.iron,p.pearl,p.coin,p.seal]),initiative:end.order});
  }
  if((world+1)%8===0||world+1===cost.worlds)console.log(JSON.stringify({mode:cost.id,worlds:world+1,checkedTransitions}));
 }
}
const mean=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;
const summaries=costs.flatMap(mode=>plans.map(plan=>{
 const rows=results.filter(r=>r.mode===mode.id&&r.plan===plan.id);
 const reference=results.filter(r=>r.mode===mode.id&&r.plan==='well-skip');
 const differences=rows.map((r,i)=>r.margin-reference[i].margin),m=mean(differences);
 const standardError=Math.sqrt(differences.reduce((s,x)=>s+(x-m)**2,0)/(differences.length-1)/differences.length);
 return {mode:mode.id,plan:plan.id,name:plan.name,worlds:rows.length,meanMargin:mean(rows.map(r=>r.margin)),
  meanTotals:[0,1].map(p=>mean(rows.map(r=>r.totals[p]))),
  meanScores:[0,1].map(p=>Array.from({length:7},(_,i)=>mean(rows.map(r=>r.scores[p][i])))),
  pairedDifference:m,standardError,meanNodes:mean(rows.map(r=>r.nodes)),meanWallMs:mean(rows.map(r=>r.wallMs)),
  meanPieces:[0,1].map(p=>Array.from({length:3},(_,i)=>mean(rows.map(r=>r.pieces[p][i])))),
  meanRemaining:[0,1].map(p=>Array.from({length:5},(_,i)=>mean(rows.map(r=>r.remaining[p][i]))))};
}));
writeFileSync(`${root}/counterfactuals.json.gz`,gzipSync(JSON.stringify({scope:'One fixed public position. Paired hidden future scenarios, not independent complete-game strength matches.',plans,costs,scenarios,results,checkedTransitions})));
writeFileSync(`${root}/counterfactual-summary.json`,JSON.stringify({plans,costs,checkedTransitions,summaries},null,2));
console.log(JSON.stringify(summaries.map(({mode,plan,meanMargin,pairedDifference,standardError,meanNodes})=>({mode,plan,meanMargin,pairedDifference,standardError,meanNodes})),null,2));
