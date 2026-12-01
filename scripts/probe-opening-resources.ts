import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {CAP,Codec,Reader,decodeAction,encodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from './uct-uniform.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game,Action} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/opening-resources-20261114');
const extend=process.argv.includes('--extend'),worldCount=extend?128:16;
const fixtures=JSON.parse(readFileSync(join(root,'fixtures.json'),'utf8')).filter((f:any)=>f.category==='仅拿资源');
const bytes=readFileSync(join(root,'probe/probe.wasm'));
const parent=readFileSync('outputs/mcts-optimized-vs-yesterday-20261113-10s/match/cores/new.wasm');
const referee=await instantiateCore(parent);
function request(core:NativeCore,state:Game,op:number,extra:number[]=[]){
 const codec=new Codec(state),input=[...codec.encode(),...extra];assert.ok(input.length<=CAP);
 new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
 const length=core.exports.run(op,input.length,1);assert.ok(length>0&&length<=CAP,`Probe op${op}: ${length}`);
 return {codec,r:new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),length).slice())};
}
const total=(s:number[])=>s.reduce((a,b)=>a+b,0);
const snap=(s:Game,p:number)=>{const x=s.players[p];return {res:[x.food,x.iron,x.pearl,x.coin,x.seal],people:[x.courtiers.length,x.warriors.length,x.gardeners.length],floors:x.courtiers.reduce((s,c)=>s+c.floor,0),point:x.point,influence:x.influence,lanterns:x.lanterns.length,card:x.card.id,favors:s.daimyo.taken.filter(v=>v===p).length};};
function classify(state:Game,path:Action[]){let n=state;for(const a of path)n=referee.advance(n,a);const a=snap(state,state.actor),b=snap(n,state.actor);
 const personnel=b.people.some((x,i)=>x>a.people[i])||b.floors>a.floors;
 const engine=b.point>a.point||b.influence>a.influence||b.lanterns>a.lanterns||b.card!==a.card||b.favors>a.favors;
 return {category:personnel?'人物推进':engine?'其他进展':b.res.some((x,i)=>x>a.res[i])?'仅拿资源':'无进展',start:a,end:b};
}
// Verify the observer adds neither clock calls nor transitions to the search.
if(!extend){let tickA=0,tickB=0;
const original=await instantiateCore(parent,()=>tickA+=.05),observer=await instantiateCore(bytes,()=>tickB+=.05);
const a=uniformDecision(original,fixtures[0].state,5000),b=uniformDecision(observer,fixtures[0].state,5000);
assert.deepEqual(b,a);assert.equal(tickA,tickB);
writeFileSync(join(root,'probe/oracle.json'),JSON.stringify({sameDecisionDiagnostics:true,sameClockCalls:true,nodes:a.nodes,iterations:a.iterations},null,2));
console.log(JSON.stringify({oracle:true,nodes:a.nodes,iterations:a.iterations}));
}
const cases:any[]=[];mkdirSync(join(root,'counterfactuals'),{recursive:true});
for(const fixture of fixtures){
 const core=await instantiateCore(bytes);
 const old=extend?JSON.parse(readFileSync(join(root,'counterfactuals',`game-${fixture.game}-step-${fixture.step}.json`),'utf8')):null;
 const decision=old?.decision??uniformDecision(core,fixture.state,5000);
 let edges:any[];
 if(old)edges=old.edges;
 else {const {r}=request(core,fixture.state,23);assert.equal(r.n(),1);r.n();
 edges=Array.from({length:r.n()},()=>{const group=r.n(),visits=r.n(),sum=r.n(),bias=r.n(),prepared=!!r.n(),boundary=r.n(),path=Array.from({length:r.n()},()=>decodeAction(r));
  return {group,visits,sum,bias,prepared,boundary,path,mean:visits?sum/visits:null,...classify(fixture.state,path)};});assert.equal(r.index,r.values.length);
 }
 const selected=[...edges].sort((a,b)=>b.visits-a.visits||(b.mean??-Infinity)-(a.mean??-Infinity))[0];
 const personnel=edges.filter(e=>e.category==='人物推进'&&e.visits>0).sort((a,b)=>b.visits-a.visits).slice(0,2);
 const candidates=old?old.trials.map(({name,path}:any)=>({name,path})):[{name:'原存档资源链',path:fixture.actions},...personnel.map((e,i)=>({name:`派人备选${i+1}`,path:e.path})),{name:'五秒搜索选中',path:selected.path}];
 const unique=candidates.filter((c,i)=>candidates.findIndex(x=>JSON.stringify(x.path)===JSON.stringify(c.path))===i);
 const trials:any[]=[];
 for(const candidate of unique){
  const worlds:any[]=[];
  for(let world=0;world<worldCount;world++){
   const salt=Math.imul(world+1,0x85ebca6b)>>>0;
   const {r,codec}=request(core,fixture.state,24,[salt,candidate.path.length,...candidate.path.flatMap(encodeAction)]);
   assert.equal(r.n(),1);assert.equal(r.n(),1);
   const horizon=Array.from({length:2},()=>({scores:Array.from({length:7},()=>r.n()),value:r.n()}));
   assert.equal(r.n(),1);const scores=Array.from({length:2},()=>Array.from({length:7},()=>r.n())),nodes=r.n(),initial=codec.decode(r);
   const actions=Array.from({length:r.n()},()=>decodeAction(r));assert.equal(r.index,r.values.length);
   let final=initial;for(const action of actions){assert.ok(referee.actions(final).some(a=>JSON.stringify(a)===JSON.stringify(action)));final=referee.advance(final,action);}
   assert.equal(final.phase,'over');assert.deepEqual(referee.scores(final),scores);
   const p=fixture.state.actor;worlds.push({world,salt,horizon,scores,nodes,horizonMargin:horizon[p].value-horizon[1-p].value,terminalMargin:total(scores[p])-total(scores[1-p]),replay:{sampledInitial:initial,actions}});
  }
  const avg=(key:string)=>worlds.reduce((s,w)=>s+w[key],0)/worlds.length;
  let immediate=fixture.state;for(const a of candidate.path)immediate=referee.advance(immediate,a);
  const {r:stat}=request(core,immediate,26);assert.equal(stat.n(),1);
  const staticValues=Array.from({length:2},()=>({scores:Array.from({length:7},()=>stat.n()),value:stat.n()}));assert.equal(stat.index,stat.values.length);
  trials.push({...candidate,...classify(fixture.state,candidate.path),staticValues,horizonMean:avg('horizonMargin'),terminalMean:avg('terminalMargin'),worlds});
 }
 const result={game:fixture.game,seed:fixture.seed,step:fixture.step,actor:fixture.state.actor,budgetMs:5000,decision:{...decision,roots:undefined},selected,edges,trials};
 writeFileSync(join(root,'counterfactuals',`game-${fixture.game}-step-${fixture.step}.json`),JSON.stringify(result,null,2)+'\n');
 const resource=trials[0];const comparisons=trials.slice(1).map(t=>{const diffs=t.worlds.map((w:any,i:number)=>w.terminalMargin-resource.worlds[i].terminalMargin),mean=t.terminalMean-resource.terminalMean;
 const sem=Math.sqrt(diffs.reduce((s:number,x:number)=>s+(x-mean)**2,0)/(diffs.length-1)/diffs.length);
 return {name:t.name,category:t.category,horizonAdvantage:t.horizonMean-resource.horizonMean,terminalAdvantage:mean,pairedCI95:[mean-1.98*sem,mean+1.98*sem],worldsBetter:diffs.filter((d:number)=>d>0).length};});
 cases.push({game:fixture.game,step:fixture.step,selectedCategory:selected.category,iterations:decision.iterations,edges:edges.length,personnelEdges:edges.filter(e=>e.category==='人物推进').length,comparisons,trials:trials.map(({worlds,...t})=>t)});
 console.log(JSON.stringify({game:fixture.game,step:fixture.step,selectedCategory:selected.category,comparisons}));writeFileSync(join(root,'probe-summary.json'),JSON.stringify({scope:`Eight preselected archived pure-resource opening states, isolated five-second search; fixed ${worldCount} common future salts per candidate and unchanged legacy continuation policy. Not optimal play or a strength comparison. Intervals conditional on the selected candidates and this continuation policy, unadjusted for multiple comparisons.`,worldCount,cases},null,2)+'\n');
}
