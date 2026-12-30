// Re-evaluate the 45 archived positions where two resampling widths favored a switch.
// Usage: node --experimental-strip-types scripts/check-route45.mjs base|candidate|compare
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,renameSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join,relative,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {instantiateCore,Codec,encodeAction} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {newGame} from '../src/game/engine.ts';
const load=f=>JSON.parse(readFileSync(f));
const sha=b=>createHash('sha256').update(b).digest('hex');
const raw=resolve('outputs/route-study-200'),out=resolve('outputs/route-check-45-v1');
const base=load('native/baselines/current.json').fromFirstDie;
const files={base:join('native/baselines',base.wasm),candidate:'outputs/route-engine-v1/die.wasm'};
const bytes=readFileSync(files.base);
assert.equal(sha(bytes),base.wasmSha256);
const sum=a=>a.reduce((s,x)=>s+x,0);
const save=(name,a)=>{const f=join(out,name);writeFileSync(f+'.tmp',typeof a==='string'?a:JSON.stringify(a,null,2)+'\n');renameSync(f+'.tmp',f);};
const title=(role,x)=>role+'/'+x.index+'.json';
function positions(){
 const rows=JSON.parse(execFileSync('python3',['-c','import json,csv,sys; print(json.dumps(list(csv.reader(open(sys.argv[1],encoding="utf-8-sig")))[1:]))',join(raw,'recheck.csv')]));
 const selected=rows.filter(row=>Number(row[11])>0&&Number(row[12])>0);
 assert.equal(selected.length,48);
 const result=new Map();
 for(const row of selected){
   const [t,id,seed,seat,ply]=row.slice(0,5).map(Number);
   const key=[t,id,ply].join('-');
   if(!result.has(key))result.set(key,{t,id,seed,seat,ply,key,index:result.size+1,source:relative(out,resolve(raw,row.at(-1))),original:row[8],alternatives:[]});
   result.get(key).alternatives.push({route:row[9],labels:row[18],width32:Number(row[11]),width64:Number(row[12])});
 }
 assert.equal(result.size,45);
 return [...result.values()];
}
function route(start,end) {
 const p=start.players[start.actor],q=end.players[start.actor];
 const ans=[];
 if(p.courtiers.length!==q.courtiers.length||sum(p.courtiers.map(c=>c.floor))!==sum(q.courtiers.map(c=>c.floor)))ans.push('家臣');
 if(p.warriors.length!==q.warriors.length)ans.push('武士');
 if(p.gardeners.length!==q.gardeners.length)ans.push('园丁');
 return ans.join('＋')||'无';
}
async function run(role,jobs) {
 const referee=await instantiateCore(bytes), policy=readFileSync(files[role]),hash=sha(policy);
 const checked=(s,a)=>{assert(referee.actions(s).some(b=>equal(a,b)));return referee.advance(s,a);};
 for(const x of jobs) {
   const source=resolve(out,x.source),replay=load(source);
   const game=load(join(dirname(source),'..','games','game-'+x.id+'.json'));
   const m=game.moves.filter(y=>y.seat===x.seat)[x.ply-1];
   assert.equal(game.seed,x.seed);assert.equal(game.candidateSeat,x.seat);
   let s=newGame(replay.config);
   const history=replay.actions.slice(0,m.firstStep);
   for(const a of history)s=checked(s,a);
   assert.equal(s.actor,x.seat);assert.equal(s.phase,'turn');
   assert.equal(s.steps,m.firstStep);assert.equal(s.config.difficulty,'normal');
   const start=s,firstStep=s.steps;
   let full=start;
   for(const a of replay.actions.slice(firstStep,m.endStep))full=checked(full,a);
   assert.equal(route(start,full),x.original);
   for(const a of replay.actions.slice(m.endStep))full=checked(full,a);
   assert.deepEqual(referee.scores(full),game.scores);
   const ai=await instantiateCore(policy);
   const calls=[],labels=[];
   let ms=0;
   do {
     assert.equal(s.actor,x.seat);assert(calls.length<200);
     const next=ai.choose(s),{action,diagnostics:d}=next;
     assert(d.allowanceMs<=d.remainingMs&&d.remainingMs<=5000&&d.allowanceMs>=0);
     if(!calls.length){
       assert.equal(d.remainingMs,5000);
       assert.equal(d.comparedRoots,d.legalActions);
     }else if(d.cacheHit){
       assert.equal(next.nodes,0);assert.equal(d.allowanceMs,0);
     }else if(d.allowanceMs>0){
       assert(d.remainingMs<5000&&d.remainingMs+ms<=5003,'Repeated die budget');
     }
     calls.push(next);labels.push(formatAction(s,action).label);ms+=next.elapsedMs;
     const n=checked(s,action);
     assert.deepEqual(ai.advance(s,action),n);
     s=n;
   }while(s.round===start.round&&s.turn===start.turn&&!['over','round'].includes(s.phase));
   assert.equal(calls.filter(c=>c.action.type==='place').length,1);
   assert.deepEqual(ai.scores(s),referee.scores(s));
   const after=referee.scores(s),before=referee.scores(start),actions=calls.map(a=>a.action);
   const name=title(role,x),path=role+'/'+x.index+'.replay.json';
   save(path,{version:replay.version,rulesVersion:replay.rulesVersion,config:replay.config,actions:history.concat(actions)});
   save(name,{...x,role,hash,firstStep,startHash:sha(JSON.stringify(start)),ms,labels,calls,before,after,
      route:route(start,s),delta:sum(after[x.seat])-sum(before[x.seat]),path,
      config:replay.config,finalOriginalScores:game.scores});
   parentPort.postMessage([x.index,ms]);
 }
}
if(!isMainThread)await run(workerData.role,workerData.jobs);
else{
 const role=process.argv[2];
 assert(['base','candidate','compare','compile'].includes(role));
 mkdirSync(out,{recursive:true});
 const all=positions();save('positions.json',all);
 if(role==='compile')compile();
 else if(role==='compare')await compare(all);
 else{
  mkdirSync(join(out,role),{recursive:true});
  const hash=sha(readFileSync(files[role]));
  const todo=all.filter(x=>{const f=join(out,title(role,x));if(!existsSync(f))return true;
   const saved=load(f);assert.equal(saved.hash,hash);assert.equal(saved.key,x.key);return false;});
  const n=Number(process.env.CHECK_THREADS??8);assert(Number.isInteger(n)&&n>0&&n<=16);
  let count=all.length-todo.length;
  console.log(new Date().toISOString(),role,hash,todo.length,'pending');
  await Promise.all(Array.from({length:Math.min(n,todo.length)},(_,i)=>new Promise((ok,no)=>{
    const w=new Worker(new URL(import.meta.url),{workerData:{role,jobs:todo.filter((_,j)=>j%n===i)}});
    w.on('message',([index,ms])=>console.log(++count,role,index,Math.round(ms)));
    w.on('error',no);w.on('exit',code=>code?no(Error('worker '+code)):ok());
  })));
  assert.equal(count,45);
  console.log(new Date().toISOString(),role,'verified 45');
 }
}
// Use the study's frozen baseline rollout core for both arms, including the
// C++ trace replay verifier. Only the rollout widths and draw stream differ
// from the previous adaptive experiment. No trial seeds enter either search.
function compile() {
 const core=join(raw,'core.cpp');
 assert.equal(sha(readFileSync(core)),'3f11a3114b4d37cd5aeb66df0d655b8646db26e232850bbd081b5f16d7e2c6a7');
 let cpp=readFileSync('scripts/linked-adaptive-holdout.cpp','utf8');
 for(const [a,b] of [['width==16?2:1','width/8'],['0x71000000u','0x62000000u'],['for(int width:{16,8})','for(int width:{32,64})']]){
   assert.equal(cpp.split(a).length,2);cpp=cpp.replace(a,b);
 }
 const flags=['-std=c++20','-O3','-Wall','-Wextra','-Werror'];
 if(process.platform==='darwin')flags.push('-isystem',join(execFileSync('xcrun',['--show-sdk-path'],{encoding:'utf8'}).trim(),'usr/include/c++/v1'));
 const bin=join(out,'holdout');
 const key=sha(cpp+sha(readFileSync(core))+JSON.stringify(flags));
 if(!existsSync(bin)||!existsSync(bin+'.key')||readFileSync(bin+'.key','utf8')!==key){
   save('holdout.cpp',cpp);
   execFileSync(process.env.CXX||'c++',[...flags,'-DCORE_FILE="'+core+'"',bin+'.cpp','-o',bin],{stdio:'inherit'});
   save('holdout.key',key);
 }
 return bin;
}
function writeCSV(file,rows) {
 const n=rows[0].length;assert(rows.every(r=>r.length===n));
 save(file,'\uFEFF'+rows.map(row=>row.map(a=>'"'+String(a).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n');
}
async function compare(all){
 const {spawn}=await import('node:child_process');
 const bin=compile();
 const path=a=>[a.length,...a.flatMap(encodeAction)];
 const groups=[],lines=[],post=new Map();
 const fields=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
 const header=['编号','原批秒数','原局','种子','第几动','新基线座位'];
 const detail=[[...header,'策略','视角','时点',...fields,'合计','原路线','目标路线','实际路线','思考毫秒','所选行动链','原局存档','阶段存档']];
 const names=['新基线','路线候选'];
 for(const x of all){
   const [a,b]=['base','candidate'].map(v=>load(join(out,title(v,x))));
   const vs=[a,b],k=x.seat;
   assert.equal(a.hash,base.wasmSha256);assert.equal(b.hash,sha(readFileSync(files.candidate)));
   assert.equal(a.startHash,b.startHash);assert.deepEqual(a.before,b.before);
   assert.equal(a.calls[0].diagnostics.legalActions,b.calls[0].diagnostics.legalActions);
   const r=load(resolve(out,x.source)),history=r.actions.slice(0,a.firstStep);
   const [old,next]=vs.map(v=>v.calls.map(c=>c.action));
   const changed=!equal(old,next);
   if(changed){
     const data=[...new Codec(newGame(r.config)).encode(),...path(history),...path(old),...path(next)];
     lines.push([x.index,x.ply,data.length,...data].join(' '));
   }
   const targets=x.alternatives.map(z=>z.route),ids=[x.index,x.t,x.id,x.seed,x.ply,x.seat];
   for(const [i,v] of vs.entries()){
     assert.equal(v.firstStep,a.firstStep);assert.equal(v.key,x.key);
     const saved=load(join(out,v.path));assert.deepEqual(saved.config,r.config);
     assert.deepEqual(saved.actions,history.concat(i?next:old));
     assert(v.ms<5100);
     for(const [t,scores] of [['动前',v.before],['动后',v.after]])for(const seat of [k,1-k])
       detail.push([...ids,names[i],seat===k?'己方':'对手',t,...scores[seat],sum(scores[seat]),x.original,targets.join(' / '),v.route,Math.round(v.ms),v.labels.join(' → '),x.source,v.path]);
   }
   groups.push({x,ids,targets,a,b,changed});post.set(x.index,[]);
 }
 writeCSV('details.csv',detail);
 console.log('Complete starts',groups.length,'changed',lines.length);
 save('holdout.input',lines.join('\n')+'\n');
 const threads=Math.min(Number(process.env.CHECK_THREADS??8),lines.length);
 const result=await Promise.all(Array.from({length:threads},(_,i)=>new Promise((ok,no)=>{
   const child=spawn(bin,[],{stdio:['pipe','pipe','inherit']});
   let s='';child.stdout.setEncoding('utf8');child.stdout.on('data',str=>{s+=str;});
   child.on('error',no);child.on('close',code=>code===0?ok(s):no(Error('holdout exit '+code)));
   child.stdin.end(lines.filter((_,j)=>j%threads===i).join('\n')+'\n');
 })));
 const ledger=result.join('');
 save('holdout.jsonl',ledger);
 const trials=ledger.trim()?ledger.trim().split('\n').map(s=>JSON.parse(s)):[];
 assert.equal(trials.length,48*lines.length);
 for(const y of trials){
   assert.equal(all[y.id-1].seat,y.seat);assert.equal(all[y.id-1].ply,y.ply);post.get(y.id).push(y);
 }
 const num=(n)=>Math.round(n*1000)/1000;
 const mean=(a,f)=>sum(a.map(f))/a.length;
 const tab=[[...header,'原路线','目标路线','基线路线','候选路线','基线毫秒','候选毫秒','行动链改变','基线即时增分','候选即时增分','即时增分之差','配对净胜分差','宽32净胜分差','宽64净胜分差','胜率差（百分点）','基线实际行动','候选实际行动','原始存档','基线阶段存档','候选阶段存档']];
 const rows=[];
 for(const {x,ids,targets,a,b,changed} of groups){
   const ys=post.get(x.index);
   assert.equal(ys.length,changed?48:0);
   assert.equal(new Set(ys.map(y=>y.salt+'-'+y.width)).size,ys.length);
   const margin=(y,k)=>sum(y[k].scores[x.seat])-sum(y[k].scores[1-x.seat]);
   const win=(y,k)=>Number(margin(y,k)>0||(!margin(y,k)&&y[k].firstSeat===x.seat));
   const diff=y=>margin(y,'new')-margin(y,'old');
   const net=changed?mean(ys,diff):0;
   const [n32,n64]=[32,64].map(w=>changed?mean(ys.filter(y=>y.width===w),diff):0);
   const winDiff=changed?100*mean(ys,y=>win(y,'new')-win(y,'old')):0;
   const gain=b.delta-a.delta;
   tab.push([...ids,x.original,targets.join(' / '),a.route,b.route,Math.round(a.ms),Math.round(b.ms),changed?'是':'否',a.delta,b.delta,gain,...[net,n32,n64,winDiff].map(num),a.labels.join(' → '),b.labels.join(' → '),x.source,a.path,b.path]);
   rows.push({index:x.index,changed,gain,net,n32,n64,winDiff,routeChanged:a.route!==b.route,baseline:a.route,candidate:b.route,baseTarget:targets.includes(a.route),candidateTarget:targets.includes(b.route)});
 }
 writeCSV('comparison.csv',tab);
 const allMeans=keys=>Object.fromEntries(keys.map(k=>[k,num(mean(rows,r=>r[k]))]));
 const summary={positions:all.length,seeds:new Set(all.map(x=>x.seed)).size,alternatives:sum(all.map(x=>x.alternatives.length)),
   hashes:{base:groups[0].a.hash,candidate:groups[0].b.hash},changed:lines.length,trials:trials.length,
   routeChanged:rows.filter(r=>r.routeChanged).length,baseTarget:rows.filter(r=>r.baseTarget).length,candidateTarget:rows.filter(r=>r.candidateTarget).length,
   baseGain:num(mean(groups,g=>g.a.delta)),candidateGain:num(mean(groups,g=>g.b.delta)),
   ...allMeans(['gain','net','n32','n64','winDiff']),
   improving:rows.filter(r=>r.net>0).length,worse:rows.filter(r=>r.net<0).length,
   bothPositive:rows.filter(r=>r.n32>0&&r.n64>0).length,bothNegative:rows.filter(r=>r.n32<0&&r.n64<0).length,
   avgMs:['a','b'].map(k=>num(mean(groups,g=>g[k].ms))),maxMs:['a','b'].map(k=>num(Math.max(...groups.map(g=>g[k].ms))))};
 save('summary.json',{...summary,rows});console.log(summary);
}
