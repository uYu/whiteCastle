import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {instantiateCore,Codec,Reader,decodeAction} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
const input='outputs/opening-select-value-20261118',out='outputs/opening-prefix-paired-20261118';
const read=p=>JSON.parse(readFileSync(input+'/'+p));
const save=(name,obj)=>writeFileSync(out+'/'+name,JSON.stringify(obj));
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const core=await instantiateCore(readFileSync(out+'/probe.wasm'));
const referee=await instantiateCore(readFileSync(input+'/cores/audit.wasm'));
const worlds=['archive',101,202,303];
const cases=read('protocol.json').cases.map(t=>{
 const c=read('cases/case-'+t.game+'.json');
 const paths=['old','new'].map(v=>{const d=c.variants[v];return d.candidates[d.diagnostics.chosen].path;});
 return {game:t.game,seed:t.seed,actor:c.actor,paths,same:eq(...paths),root:read('roots/case-'+t.game+'.json').state};
});
function world(root,salt){
 if(salt==='archive')return root;
 const codec=new Codec(root),input=codec.encode();input.push(salt,0);
 new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
 const n=core.exports.run(7,input.length,1);assert(n>0);
 return codec.decode(new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),n).slice()));
}
const decodeList=r=>Array.from({length:r.n()},()=>decodeAction(r));
function reach(s){
 const r=core.run(s,9).reader,truncated=r.n(),expanded=r.n(),path=decodeList(r);
 return {status:path.length?'yes':truncated?'unknown':'no',expanded,path};
}
function follow(s,want){return decodeList(core.run(s,8,undefined,want?2:1).reader);}
const sig=(s,p)=>{const x=s.players[p];return x.courtiers.length+x.warriors.length+x.gardeners.length+x.courtiers.reduce((n,c)=>n+c.floor,0);};
const inventory=(s,p)=>['food','iron','pearl','coin','seal'].map(k=>s.players[p][k]);
const light=(s,p)=>({resources:inventory(s,p),bridges:Object.fromEntries(Object.entries(s.bridges).map(([k,v])=>[k,v.map(d=>d.value)])),occupied:Object.keys(s.occupied)});
function play(initial,prefix,actor,{verify=false,collect=false,override,stopThird=false}={}){
 let s=initial,queue=[...prefix],m=null;
 const steps=[],moves=[],states=[];
 while(s.round===1){
  assert(steps.length<400);
  if(s.phase==='turn'&&!m){
   const feasibility=s.actor===actor?reach(s):null;
   m={actor:s.actor,turn:s.turn,first:steps.length,signature:sig(s,s.actor),feasibility,board:light(s,s.actor)};
   moves.push(m);
   if(stopThird&&m.actor===actor&&moves.filter(x=>x.actor===actor).length===3)break;
  }
  let a;
  if(override&&steps.length<=override.step){
   a=steps.length===override.step?override.action:override.steps[steps.length].a;
   queue=[];
  }else if(s.phase==='round'){a={type:'next'};queue=[];}
  else{
   if(!queue.length)queue=follow(s,!!m&&m.actor===actor&&sig(s,actor)===m.signature);
   a=queue.shift();assert(a);
  }
  const after=core.advance(s,a);
  if(verify)assert.deepEqual(after,referee.advance(s,a));
  if(collect)states.push(s);
  steps.push({a,label:formatAction(s,a).label,actor:s.actor});
  if(m&&(after.turn!==m.turn||s.round!==after.round||after.phase==='round')){
   m.main=sig(after,m.actor)>m.signature;m.end=steps.length;
   if(m.main&&m.feasibility)assert.notEqual(m.feasibility.status,'no');
   m=null;
  }
  s=after;
 }
 return {moves,steps,states,scores:core.scores(s),end:hash(s),dice:s.bridges};
}
function rescue(initial,prefix,actor,actual){
 const self=actual.moves.filter(m=>m.actor===actor);
 const result=[];
 // Latest successful change in each own turn, in the context of the factual history.
 for(let own=1;own>=0;own--){
  const m=self[own];let tested=0,found=null,unknown=0;
  for(let i=m.end-1;i>=m.first&&!found;i--){
   const s=actual.states[i],original=actual.steps[i];
   for(const a of core.actions(s)){
    if(eq(a,original.a))continue;
    tested++;
    const fork=play(initial,prefix,actor,{override:{step:i,action:a,steps:actual.steps},stopThird:true});
    const mine=fork.moves.filter(m=>m.actor===actor);
    assert.equal(mine.length,3);
    if(mine[2].feasibility.status==='unknown')unknown++;
    if(!mine[0].main||!mine[1].main||mine[2].feasibility.status!=='yes')continue;
    const witness=mine[2].feasibility.path;
    found={step:i,within:i-m.first+1,original,alternative:{a,label:formatAction(s,a).label},thirdBoard:mine[2].board,witness,forkSteps:fork.steps.map(x=>x.a),priorOpponent:fork.moves.filter(x=>x.actor!==actor).at(-1)?.first};
    break;
   }
  }
  result.push({own:own+1,tested,unknown,found});
 }
 return result;
}
const controls=cases.filter(c=>c.same),different=cases.filter(c=>!c.same);
assert.equal(controls.length,21);assert.equal(different.length,29);
if(process.argv.includes('--double')){
 const c=different.find(c=>c.game===22), reports=[];
 for(const salt of worlds){
  const initial=world(c.root,salt),prefix=c.paths[1];
  const base=play(initial,prefix,c.actor,{collect:true});
  const first=base.moves.find(m=>m.actor===c.actor);
  let tried=0,firstTried=0,result=null;
  outer: for(let i=first.end-1;i>=first.first;i--){
   for(const alt of core.actions(base.states[i])){
    if(eq(alt,base.steps[i].a))continue;
    firstTried++;
    const changed=play(initial,prefix,c.actor,{collect:true,override:{step:i,action:alt,steps:base.steps},stopThird:true});
    const own=changed.moves.filter(m=>m.actor===c.actor);
    if(!own[0].main)continue;
    for(let j=own[1].end-1;j>=own[1].first;j--){
     for(const a of core.actions(changed.states[j])){
      if(eq(a,changed.steps[j].a))continue;
      tried++;
      const test=play(initial,prefix,c.actor,{override:{step:j,action:a,steps:changed.steps},stopThird:true});
      const turns=test.moves.filter(m=>m.actor===c.actor);
      if(turns[0].main&&turns[1].main&&turns[2].feasibility.status==='yes'){
       result={first:[base.steps[i].label,formatAction(base.states[i],alt).label],second:[changed.steps[j].label,formatAction(changed.states[j],a).label],steps:test.steps.map(x=>x.a),third:turns[2]};break outer;
      }
     }
    }
   }
  }
  reports.push({salt,tried,firstTried,result});save('case22-double.json',reports);
 }
}else if(process.argv.includes('--verify-forks')){
 const proofs=[];
 for(const c of different){
  const info=JSON.parse(readFileSync(out+'/case-'+c.game+'.json'));
  for(const pair of info.pairs){
   const initial=world(c.root,pair.salt);
   for(const [variant,b] of pair.branches.entries()){
    const paths=(b.forks??[]).filter(f=>f.found).map(f=>({kind:'own'+f.own,path:f.found.forkSteps,witness:f.found.witness}));
    if(c.game===22&&variant===1){
     const d=JSON.parse(readFileSync(out+'/case22-double.json')).find(x=>x.salt===pair.salt).result;
     paths.push({kind:'both',path:d.steps,witness:d.third.feasibility.path});
    }
    for(const item of paths){
     let s=initial;for(const a of item.path)s=referee.advance(s,a);
     const signature=sig(s,c.actor);assert(s.phase==='turn'&&s.actor===c.actor);
     let proof=s;for(const a of item.witness)proof=referee.advance(proof,a);assert(sig(proof,c.actor)>signature);
     let queue=[];const actual=[];
     while(s.phase!=='round'&&s.turn===b.moves.filter(m=>m.actor===c.actor)[2].turn){
      if(!queue.length)queue=follow(s,sig(s,c.actor)===signature);
      const a=queue.shift();actual.push(a);s=referee.advance(s,a);
     }
     proofs.push({game:c.game,salt:pair.salt,variant,kind:item.kind,thirdMain:sig(s,c.actor)>signature,actual});
    }
   }
  }
 }
 save('fork-verification.json',proofs);
}else{
save('protocol.json',{worlds,controls:controls.map(c=>c.game),different:different.map(c=>c.game),policy:'fixed public C++ planTurn width 48, up to 24 paths and 12000 nodes per planning call. Root actor prefers a public personnel witness until fulfilled; opponent uses top plan. Replan after prefix or reveal. Diagnostic fixed work.',oracle:'C++ legal tree on the common actual deck, 60000 transitions max per own macro; exhausted=impossible, capped=unknown.',fork:'For each impossible third move in the 29 discordant prefixes, vary one legal choice on own turns 1 and 2, latest choice first within each. Other subsequent choices use the same feedback policies. Require first two main actions and a verified third witness.'});
for(const [group,batch] of [['controls',controls],['different',different]]){
 for(const c of batch){
  const pairs=[];
  for(const salt of worlds){
   const initial=world(c.root,salt);
   const branches=c.paths.map(prefix=>play(initial,prefix,c.actor,{verify:true,collect:!c.same}));
   if(c.same)assert.deepEqual(branches[0],branches[1]);
   assert.deepEqual(branches[0].dice,branches[1].dice);
   for(let i=0;i<2;i++){const b=branches[i],mine=b.moves.filter(x=>x.actor===c.actor);assert.equal(mine.length,3);assert.equal(b.moves.length,6);
    if(!c.same&&mine[2].feasibility.status==='no')b.forks=rescue(initial,c.paths[i],c.actor,b);
    delete b.states;
   }
   pairs.push({salt,initialHash:hash(initial),branches});
  }
  save('case-'+c.game+'.json',{game:c.game,seed:c.seed,actor:c.actor,same:c.same,prefixes:c.paths,pairs});
 }
 console.log(group,batch.length,'passed');
}
}
