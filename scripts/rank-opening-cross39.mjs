import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {instantiateCore,Codec,Reader,decodeAction} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {chooseOpeningLink} from './opening-link.ts';

const input='outputs/opening-select-value-20261118', out='outputs/opening-ranking-20261119/cross39';
const json=path=>JSON.parse(read(path));
const save=(name,data)=>write(out+'/'+name,JSON.stringify(data,null,2));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const build=json(input+'/build.json');
const frozen=read(input+'/cores/new.wasm');
assert.equal(createHash('sha256').update(frozen).digest('hex'),build.builds.find(x=>x.name==='new').wasmSha256);
const referee=await instantiateCore(read(input+'/cores/audit.wasm'));
const probe=await instantiateCore(read('outputs/opening-prefix-paired-20261118/probe.wasm'));
const archive=json(input+'/cases/case-39.json'), root=json(input+'/roots/case-39.json').state;
const seat=archive.actor, search=archive.variants.new;
const edge=search.candidates[search.diagnostics.chosen];
assert.equal(edge.visits,13);assert.equal(edge.linkedVisits[seat],13);
const salts=['archive',101,202,303,1001,1002,1003,1004,1005,1006,1007,1008,edge.exampleSalt];
const previous=json('outputs/opening-prefix-paired-20261118/case-39.json');
const signature=(s,p)=>{const x=s.players[p];return x.gardeners.length+x.warriors.length+x.courtiers.length+x.courtiers.reduce((n,c)=>n+c.floor,0);};
function hidden(salt){
 if(salt==='archive')return root;
 const codec=new Codec(root),arr=codec.encode();arr.push(salt,0);
 new Float64Array(referee.exports.memory.buffer,referee.exports.input_ptr(),arr.length).set(arr);
 const n=referee.exports.run(7,arr.length,1);assert(n>0);
 return codec.decode(new Reader(new Float64Array(referee.exports.memory.buffer,referee.exports.output_ptr(),n).slice()));
}
function fixed(state,want){
 const r=probe.run(state,8,undefined,want?2:1).reader;
 return Array.from({length:r.n()},()=>decodeAction(r));
}
const tickIncrement=.0125;
function difference(left,right){
 const i=left.steps.findIndex((s,j)=>JSON.stringify(s.action)!==JSON.stringify(right.steps[j]?.action));
 if(i<0){assert.equal(left.steps.length,right.steps.length);return null;}
 assert.equal(left.steps[i].stateHash,right.steps[i].stateHash);
 const pick=({controller,action,label,decisionStep,cache})=>({controller,action,label,decisionStep,cache});
 return {step:i,actor:left.steps[i].actor,turn:left.steps[i].turn,stateHash:left.steps[i].stateHash,left:pick(left.steps[i]),right:pick(right.steps[i])};
}
async function run(initial,mode){
 let tick=0,state=initial,queue=mode==='saved'?[...edge.example]:[...edge.path],macro=null,plannedAt=0;
 const engine=mode==='op6'?await instantiateCore(frozen,()=>tick+=tickIncrement):null;
 const steps=[],moves=[],queries=[];
 while(state.round===1){
  const i=steps.length;assert(i<400);
  if(!macro&&state.phase==='turn'){
   macro={actor:state.actor,turn:state.turn,start:i,before:signature(state,state.actor)};
   moves.push(macro);
   if(state.actor===seat){
    const r=probe.run(state,9).reader,truncated=r.n(),nodes=r.n(),length=r.n();
    macro.possible=length?'yes':truncated?'unknown':'no';macro.witnessNodes=nodes;
   }
  }
  let action,controller,cache=null;
  if(queue.length){action=queue.shift();controller=mode==='saved'?'savedTree':i<edge.path.length?'prefix':'fixed';}
  else if(state.phase==='round'){action={type:'next'};controller='rules';plannedAt=i;}
  else if(mode==='op6'&&state.actor===seat){
   const d=chooseOpeningLink(engine,state),t=d.diagnostics;
   assert(t.spentAfter<=10001);action=d.action;cache=t.cacheHit;controller='op6';
   if(!cache||cache===3)plannedAt=i;
   queries.push({step:i,phase:state.phase,turn:state.turn,action,diagnostics:t,nodes:d.nodes,clockMs:d.elapsedMs,candidates:d.candidates.map(c=>({path:c.path,visits:c.visits,mean:c.mean,certified:c.certified,ownLinked:c.linkedVisits[seat],ownCoverage:c.visits?c.linkSum[seat]/c.visits:null}))});
  }else{
   assert.notEqual(mode,'saved');controller='fixed';plannedAt=i;
   queue=fixed(state,Boolean(macro&&macro.actor===seat&&signature(state,seat)===macro.before));action=queue.shift();
  }
  assert(action);
  steps.push({actor:state.actor,turn:state.turn,phase:state.phase,action,label:formatAction(state,action).label,stateHash:hash(state),controller,decisionStep:plannedAt,cache});
  const n=referee.advance(state,action);
  assert.deepEqual(probe.advance(state,action),n);
  if(macro&&(n.turn!==macro.turn||n.phase==='round'||n.round>1)){
   macro.end=i+1;macro.main=signature(n,macro.actor)>macro.before;macro=null;
  }
  state=n;
 }
 assert.equal(state.round,2);assert.equal(state.phase,'turn');assert.equal(state.turn,0);assert.equal(state.pending.length,0);assert.equal(moves.length,6);assert.equal(queue.length,0);
 return {mode,steps,moves,main:moves.filter(m=>m.actor===seat).map(m=>m.main),endHash:hash(state),scores:referee.scores(state),endBridges:state.bridges,queries};
}

save('protocol.json',{game:39,seed:archive.seed,seat,selectedPrefix:edge.path,edgeSamples:edge.visits,fullyLinked:edge.linkedVisits[seat],salts,savedSalt:edge.exampleSalt,
 controls:'Same complete selected prefix, shared initial deck and RNG per pair, same fixed deterministic opponent op8. Reference mode uses op8 for both players; intervention changes own decisions after the prefix to stateful candidate op6 with fresh tree. Settlement uses respective policies.',
 deterministicClock:{incrementMsEachRead:tickIncrement,allowanceVirtualMs:10000,previousGuard:'All chained choices within the same macro share remaining budget.'},
 earlyBoundary:'Stop at round 2 start after round 1 settlement. No match continued to terminal.',originalTerminalScoreURL:'../../opening-select-value-20261118/archived-terminal-scores.csv'});
const rows=[];
for(const salt of salts){
 const initial=hidden(salt),baseline=await run(initial,'fixed'),changed=await run(initial,'op6');
 const past=previous.pairs.find(p=>p.salt===salt);
 if(past){
  assert.deepEqual(baseline.steps.map(x=>x.action),past.branches[1].steps.map(x=>x.a));
  assert.deepEqual(baseline.scores,past.branches[1].scores);
 }
 assert.deepEqual(baseline.endBridges,changed.endBridges);
 const row={salt,initialHash:hash(initial),baseline,changed,firstDifference:difference(baseline,changed)};
 if(salt===edge.exampleSalt){
  row.saved=await run(initial,'saved');assert.deepEqual(row.saved.steps.map(x=>x.action),edge.example);
  assert.deepEqual(row.saved.main,[true,true,true]);assert.deepEqual(row.saved.scores,search.parsed.scores);
  row.savedVsFixed=difference(row.saved,baseline);row.savedVsOp6=difference(row.saved,changed);
 }
 save('world-'+salt+'.json',row);
 rows.push({salt,baseline:baseline.main,changed:changed.main,firstDifference:row.firstDifference,baselineScores:baseline.scores,changedScores:changed.scores,savedVsFixed:row.savedVsFixed,savedVsOp6:row.savedVsOp6});
 console.log(salt,JSON.stringify([baseline.main,changed.main,row.firstDifference?.step]));
}
save('summary.json',rows);
const gameScores=[['salt','variant','seat','family','coinsAndSeals','resources','influence','courtiers','warriors','gardeners','round2StartTotal']];
for(const r of rows){for(const [variant,scores] of [['fixed',r.baselineScores],['op6',r.changedScores],...(r.salt===edge.exampleSalt?[['savedTree',search.parsed.scores]]:[])]){
 for(const [p,sc] of scores.entries())gameScores.push([r.salt,variant,p,...sc,sc.reduce((a,b)=>a+b,0)]);
}}
write(out+'/scores.csv',gameScores.map(r=>r.join(',')).join('\n')+'\n');
