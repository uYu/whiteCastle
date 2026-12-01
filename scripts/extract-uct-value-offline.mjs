// TS/JS orchestrates saves only. C++ defines legality, all transitions, scores,
// and all input features. Sampling never reads final outcomes.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {offlineFeatures} from './uct-value-offline.ts';
const root=resolve(process.argv[2]),worker=Number(process.argv[3]??0),workers=Number(process.argv[4]??1);
const sha=x=>createHash('sha256').update(x).digest('hex'),key=x=>JSON.stringify(x);
const plan=JSON.parse(readFileSync(resolve(root,'data-plan.json'))),protocol=JSON.parse(readFileSync(resolve(root,'experiment-protocol.json')));
assert.equal(sha(key(protocol)),plan.protocolSha256);
const coreBytes=readFileSync(resolve(root,'extract-core/after.wasm'));assert.equal(sha(coreBytes),protocol.extractCoreSha256);
const core=await instantiateCore(coreBytes),referee=await instantiateCore(readFileSync(resolve(root,'frozen/strongest-legacy.wasm')));
mkdirSync(resolve(root,'data'),{recursive:true});mkdirSync(resolve(root,'replays'),{recursive:true});
const summaries=[];
for(const record of plan.records){
 if(record.index%workers!==worker)continue;
 const target=resolve(root,'data',`${record.id}.json.gz`);assert.ok(!existsSync(target),'Preserve extracted game');
 const bytes=readFileSync(record.replay);assert.equal(sha(bytes),record.replaySha256);
 assert.equal(sha(readFileSync(record.summary)),record.summarySha256);
 const save=JSON.parse(bytes);assert.equal(save.rulesVersion,2);assert.equal(save.config.seed,record.seed);
 let state=newGame(save.config),started=false,transitions=0;
 const groups=new Map();
 for(const action of save.actions){
  if(state.phase==='turn')started=true;
  assert.notEqual(state.phase,'over');
  const kind=!started?'setup':state.turn===6||state.phase==='round'?'round-end':'dice';
  const groupId=kind==='dice'?`dice:${state.round}:${state.turn}`:`${kind}:${state.round}`;
  const legal=referee.actions(state),group=groups.get(groupId)??{id:groupId,kind};
  if(kind==='dice'&&state.phase==='turn'&&!group.turn)group.turn=state;
  if(legal.length>1){
   const rank=sha(`uct-value-state-v1:${record.seed}:${groupId}:${state.steps}`);
   if(!group.rank||rank<group.rank){group.rank=rank;group.any=state;}
   if(state.phase==='resolve'&&(!group.resolveRank||rank<group.resolveRank)){group.resolveRank=rank;group.resolve=state;}
  }
  groups.set(groupId,group);
  const next=referee.advance(state,action);assert.deepEqual(core.advance(state,action),next,'C++ replay transition differs');
  state=next;transitions++;
 }
 assert.equal(state.phase,'over');assert.equal(save.actions.filter(a=>a.type==='place').length,18);
 const scores=referee.scores(state);assert.deepEqual(core.scores(state),scores);assert.deepEqual(scores,record.score7);
 const totals=scores.map(row=>row.reduce((a,b)=>a+b,0));assert.deepEqual(totals,record.scores);
 const selected=[];
 for(const group of groups.values()){
  const preferResolve=parseInt(sha(`uct-value-phase-v1:${record.seed}:${group.id}`).slice(0,8),16)%2===1;
  const s=group.kind==='dice'?(preferResolve?group.resolve??group.turn:group.turn??group.resolve):group.any;
  if(!s)continue;
  assert.notEqual(s.phase,'over');const {scores:current,features}=offlineFeatures(core,s);
  assert.deepEqual(current,referee.scores(s));
  const row={step:s.steps,round:s.round,turn:s.turn,phase:s.phase,stage:group.kind,actor:s.actor,current,features};
  selected.push(row);
 }
 assert.equal(selected.filter(s=>s.stage==='dice').length,18);
 const copiedReplay=Buffer.from(key({version:1,...save})),replay=`replays/${record.id}.json`;
 writeFileSync(resolve(root,replay),copiedReplay);
 const payload={id:record.id,seed:record.seed,generation:record.generation??null,split:record.split,family:record.family,
  featureVersion:3,target:scores,finalMargin:totals[0]-totals[1],sourceReplaySha256:record.replaySha256,
  replay,replaySha256:sha(copiedReplay),transitions,states:selected};
 const dataBytes=gzipSync(key(payload),{level:6});writeFileSync(target,dataBytes);
 const summary={index:record.index,id:record.id,seed:record.seed,generation:record.generation??null,split:record.split,family:record.family,
  target:scores,scores:totals,replay,replaySha256:sha(copiedReplay),data:`data/${record.id}.json.gz`,dataSha256:sha(dataBytes),
  states:selected.length,phases:Object.fromEntries(['draft','turn','resolve','round'].map(p=>[p,selected.filter(s=>s.phase===p).length])),transitions};
 summaries.push(summary);
 if(summaries.length%25===0)console.log(key({worker,completed:summaries.length,last:record.id}));
}
writeFileSync(resolve(root,`extracted-worker-${worker}.json`),JSON.stringify({worker,workers,protocolSha256:plan.protocolSha256,status:'complete',games:summaries},null,2)+'\n');
console.log(key({worker,complete:true,games:summaries.length,states:summaries.reduce((n,g)=>n+g.states,0)}));
