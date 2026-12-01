import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,renameSync,existsSync} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {withSearchBudgetExport} from './search-budget-control.mjs';

const official=process.argv.includes('--official');
const dir=official?'outputs/default-15v10-20261119':'outputs/plain-15v10-20261119';
const script=fileURLToPath(import.meta.url);
const read=p=>JSON.parse(readFileSync(p));
const sha=x=>createHash('sha256').update(x).digest('hex');
const sum=x=>x.reduce((s,n)=>s+n,0);
const json=(p,data)=>{const file=join(dir,p+'.json');writeFileSync(file+'.'+process.pid,JSON.stringify(data));renameSync(file+'.'+process.pid,file);};
const protocolPath=join(dir,'protocol.json');
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const rulePath='src/game/wasm/white-castle.wasm';
for(const d of ['games','replays','live','build'])mkdirSync(join(dir,d),{recursive:true});
function prepare(){
 if(existsSync(protocolPath))return;
 const manifest=read('native/wasm-build.json'),source=readFileSync('native/white_castle.cpp','utf8');
 assert.equal(sha(source),manifest.sourceSha256);assert.equal(sha(readFileSync(rulePath)),manifest.wasmSha256);
 const patch=(s,from,to)=>{assert.equal(s.split(from).length,2);return s.replace(from,to);};
 if(official){
  const prior=read('outputs/plain-15v10-20261119/protocol.json');
  const before='const double totalBudget = difficulty == 2 ? 8000 : 5000;';
  const builds={};
  for(const seconds of [10,15]){
   const after=`const double totalBudget = cached.diceStarted ? ${seconds*1000} : (difficulty == 2 ? 8000 : 5000);`;
   const cpp=patch(source,before,after);assert.equal(cpp.replace(after,before),source);
   const path=join(dir,'build','dice-'+seconds);writeFileSync(path+'.cpp',cpp);
   execFileSync('em++',[path+'.cpp',...manifest.flags,'-o',path+'.wasm'],{env:{...process.env,EM_CACHE:join(tmpdir(),'whitecastle-emscripten-cache')}});
   builds[seconds]={source:sha(cpp),wasm:sha(readFileSync(path+'.wasm')),before,after};
  }
  json('protocol',{tasks:prior.tasks,labels,workers:prior.workers,base:manifest.sourceSha256,rules:manifest.wasmSha256,builds,draftMs:5000,diceMs:[15000,10000],method:'正式默认普通难度。每个实验核心相对正式源码只有整动预算一行变化，选牌沿用正式默认预算。'});
  return;
 }
 const start=source.indexOf('  // Keep numerical bests for exploration and elimination.'),end=source.indexOf('  diagnostics.active =',start);
 assert(start>=0&&end>start);assert(source.slice(start,end).includes('best = preferMainActionTrial'));
 let cpp=source.slice(0,start)+source.slice(end);
 cpp=patch(cpp,'Action search(const State &s, int difficulty, int &nodes) {',`static int diceBudgetMs=10000;
extern "C" int set_search_budget_ms(int n){if(n!=15000&&n!=10000)return -1;diceBudgetMs=n;return 0;}
Action search(const State &s, int difficulty, int &nodes) {`);
 cpp=patch(cpp,'const double totalBudget = difficulty == 2 ? 8000 : 5000;','const double totalBudget = cached.diceStarted ? diceBudgetMs : 10000;');
 assert.equal(cpp.match(/preferMainActionTrial\(/g).length,1);
 const out=join(dir,'build');writeFileSync(join(out,'experiment.cpp'),cpp);
 execFileSync('em++',[join(out,'experiment.cpp'),...withSearchBudgetExport(manifest.flags),'-o',join(out,'experiment.wasm')],{env:{...process.env,EM_CACHE:join(tmpdir(),'whitecastle-emscripten-cache')}});
 const tasks=Array.from({length:20},(_,i)=>({id:i+1,seed:57201+Math.floor(i/2),longSeat:(i%2)^((i>>1)%2),batch:Math.floor(i/10)+1}));
 json('protocol',{tasks,labels,workers:4,base:manifest.sourceSha256,rules:manifest.wasmSha256,search:sha(readFileSync(join(out,'experiment.wasm'))),draftMs:10000,diceMs:[15000,10000],method:'同一实验核心；普通收益搜索 op3；去掉半分主行动优先；每方整动共用预算。'});
}
function snapshot(s,i){const p=s.players[i];return {resources:[p.food,p.iron,p.pearl,p.coin,p.seal],main:[p.courtiers.length,p.gardeners.length,p.warriors.length,sum(p.courtiers.map(c=>c.floor))],other:[p.point,p.influence,p.card.id,p.lanterns.length,s.daimyo.taken.filter(x=>x===i).length]};}
async function play(id){
 const p=read(protocolPath),task=p.tasks[id-1],{seed,longSeat}=task;
 const rule=readFileSync(rulePath);assert.equal(sha(rule),p.rules);
 const cores=await Promise.all([0,1].map(async seat=>{
  const seconds=seat===longSeat?15:10;
  const bytes=readFileSync(join(dir,'build',official?'dice-'+seconds+'.wasm':'experiment.wasm'));
  assert.equal(sha(bytes),official?p.builds[seconds].wasm:p.search);
  const core=await instantiateCore(bytes);
  if(!official)assert.equal(core.exports.set_search_budget_ms(seconds*1000),0);
  return core;
 })),ref=await instantiateCore(rule);
 const config={seed,difficulty:'normal',humanFirst:true,yardSetup:'random'};
 let s=newGame(config),macro=null;const actions=[],moves=[],decisions=[],started=Date.now(),dice={1:s.bridges};
 const status=(phase)=>json('live/'+id,{...task,phase,started,at:Date.now(),round:s.round,turn:s.turn,actor:s.actor,moves});
 status('选牌');
 while(s.phase!=='over'){
  if(!macro&&s.phase==='turn')macro={round:s.round,turn:s.turn,actor:s.actor,first:actions.length,start:snapshot(s,s.actor),gain:false,labels:[],coreMs:0,cpuMs:0,nodes:0};
  let a;if(s.phase==='round')a={type:'next'};else{
   const cpu=process.cpuUsage(),d=cores[s.actor].choose(s),used=process.cpuUsage(cpu);
   a=d.action;const cpuMs=(used.user+used.system)/1000;
   decisions.push({step:actions.length,actor:s.actor,round:s.round,turn:s.turn,elapsedMs:d.elapsedMs,cpuMs,nodes:d.nodes,...d.diagnostics});
   if(macro){macro.coreMs+=d.elapsedMs;macro.cpuMs+=cpuMs;macro.nodes+=d.nodes;}
  }
  const next=ref.advance(s,a);actions.push(a);
  if(macro){
   macro.labels.push(formatAction(s,a).label);const i=macro.actor,before=snapshot(s,i),after=snapshot(next,i);
   macro.gain||=after.resources.some((x,j)=>x>before.resources[j]);
   if(next.turn!==s.turn||next.round!==s.round||next.phase==='round'||next.phase==='over'){
    macro.main=after.main.some((x,j)=>x>macro.start.main[j]);
    macro.resource=macro.gain&&!macro.main&&after.other.every((x,j)=>x===macro.start.other[j]);
    macro.scores=ref.scores(next);macro.last=actions.length;const limit=i===longSeat?15000:10000;
    assert(macro.coreMs<=limit+100,'macro budget exceeded '+macro.coreMs);
    moves.push(macro);macro=null;
   }
  }
  if(s.round!==next.round)dice[next.round]=next.bridges;s=next;
  status(s.phase==='over'?'校验':s.phase==='draft'?'选牌':'对战');assert(actions.length<1600);
 }
 const scores=ref.scores(s),totals=scores.map(sum),winner=totals[0]===totals[1]?s.order[0]:(totals[0]>totals[1]?0:1);
 assert.equal(moves.length,18);assert.equal(actions.filter(a=>a.type==='place').length,18);
 for(let i=0;i<2;i++){assert.equal(moves.filter(m=>m.actor===i).length,9);assert.deepEqual(cores[i].scores(s),scores);}
 const replay={version:1,rulesVersion:2,config,actions};const replayed=actions.reduce((prev,a)=>ref.advance(prev,a),newGame(config));assert.deepEqual(replayed,s);
 json('replays/'+id,replay);json('games/'+id,{...task,totals,scores,winner,moves,dice,decisions,started,ended:Date.now(),verified:true});
 status('完赛');console.log('game',id,totals,'15s seat',longSeat);
}
if(process.argv[2]==='worker')await play(Number(process.argv[3]));
else{
 prepare();const protocol=read(protocolPath);
 for(const batch of [1,2]){
  const pending=protocol.tasks.filter(t=>t.batch===batch&&!existsSync(join(dir,'games',t.id+'.json')));
  const lane=async()=>{while(pending.length){const t=pending.shift();await new Promise((ok,fail)=>{const child=spawn(process.execPath,[script,'worker',String(t.id),...(official?['--official']:[])],{stdio:'inherit'});child.once('error',fail);child.once('exit',c=>c===0?ok():fail(Error('game '+t.id+' exited '+c)));});}};
  await Promise.all(Array.from({length:protocol.workers},lane));
 }
}
