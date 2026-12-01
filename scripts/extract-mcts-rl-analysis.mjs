// Held-out public-state extraction. All legality, transitions and scores C++.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {inflateSync,deflateSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {offlineFeatures} from './uct-value-offline.ts';
const root=resolve(process.argv[2]??'outputs/mcts-rl-20261107'),db=new DatabaseSync(join(root,'run.sqlite3'));
const sha=x=>createHash('sha256').update(x).digest('hex');
const protocol=JSON.parse(db.prepare("SELECT value FROM analysis_data WHERE name='protocol'").get().value);
const referee=await instantiateCore(readFileSync(join(root,'runtime/strongest-5s.wasm')));
const candidate=await instantiateCore(readFileSync(join(root,'runtime/mcts.wasm')));
const samples=[];let transitions=0;
for(const row of db.prepare("SELECT * FROM games WHERE kind='eval' ORDER BY id").all()){
 const replay=JSON.parse(inflateSync(row.replay)),groups=new Map();let state=newGame(replay.config);
 for(const action of replay.actions){
  const legal=referee.actions(state);
  if(state.phase!=='over'&&legal.length>1){
   const stage=state.phase==='turn'?'turn':state.phase==='resolve'?'resolve':null;
   if(stage){
    const group=`${state.round}:${state.turn}:${stage}`,rank=stage==='turn'?String(state.steps).padStart(6,'0'):sha(`${row.seed}:${group}:${state.steps}`);
    if(!groups.has(group)||rank<groups.get(group).rank)groups.set(group,{state,rank});
   }
  }
  const next=referee.advance(state,action);assert.deepEqual(candidate.advance(state,action),next);state=next;transitions++;
 }
 assert.equal(state.phase,'over');const scores=referee.scores(state);assert.deepEqual(scores,JSON.parse(row.scores));
 for(const {state:s}of groups.values()){
  if(s.turn>=6)continue;
  const f=offlineFeatures(candidate,s);
  samples.push({id:row.id,seed:row.seed,slot:row.batch,currentSeat:row.current_seat,round:s.round,turn:s.turn,phase:s.phase,step:s.steps,
   x:f.features,current:f.scores[0].reduce((a,b)=>a+b,0)-f.scores[1].reduce((a,b)=>a+b,0),target:scores[0].reduce((a,b)=>a+b,0)-scores[1].reduce((a,b)=>a+b,0)});
 }
}
assert.equal(protocol.frozenSourceSha256,sha(readFileSync(join(root,'runtime/mcts.cpp'))));
const data={games:30,seeds:15,positions:samples.length,cppTransitions:transitions,samples,scope:'Realized continuation margins of external evaluation policies, not optimal value and not counterfactual labels'};
db.prepare('INSERT OR REPLACE INTO analysis_data(name,value) VALUES(?,?)').run('heldout-states',deflateSync(Buffer.from(JSON.stringify(data))));
db.close();console.log(JSON.stringify({games:data.games,seeds:data.seeds,positions:data.positions,cppTransitions:transitions}));
