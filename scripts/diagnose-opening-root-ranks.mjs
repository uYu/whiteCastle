import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {Codec,Reader,decodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';

const source='outputs/opening-select-value-20261118';
const fixed='outputs/opening-prefix-paired-20261118';
const output='outputs/opening-ranking-20261119/roots';
const read=path=>JSON.parse(readFileSync(path));
const save=(name,data)=>writeFileSync(output+'/'+name,JSON.stringify(data));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const core=await instantiateCore(readFileSync(fixed+'/probe.wasm'));
const referee=await instantiateCore(readFileSync(source+'/cores/audit.wasm'));
const protocol={cases:[21,22],previous:['archive',101,202,303],validation:[1001,1002,1003,1004,1005,1006,1007,1008],policyHash:sha(readFileSync(fixed+'/probe.wasm')),rulesHash:sha(readFileSync(source+'/cores/audit.wasm')),priorities:['all three executed','round2-start component comparison on jointly successful worlds'],expectedCandidates:[8,24]};
mkdirSync(output+'/replays',{recursive:true});
save('protocol.json',protocol);
const sum=xs=>xs.reduce((n,x)=>n+x,0);
function restore(root,salt){
  if(salt==='archive')return root;
  const codec=new Codec(root);
  const input=[...codec.encode(),salt,0];
  new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
  const size=core.exports.run(7,input.length,1);
  assert(size>0);
  const reader=new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),size).slice());
  const initial=codec.decode(reader);assert.equal(reader.index,reader.values.length);
  return initial;
}
function signature(state,actor){
  const p=state.players[actor];
  return p.gardeners.length+p.warriors.length+p.courtiers.length+sum(p.courtiers.map(c=>c.floor));
}
function run(start,actor,prefix){
  let state=start;
  let pending=prefix.slice();
  const actions=[],moves=[];
  let move=null;
  while(state.round===1){
    assert(actions.length<400);
    if(!move&&state.phase==='turn'){
      move={actor:state.actor,turn:state.turn,start:actions.length,initial:signature(state,state.actor)};
    }
    let action;
    if(state.phase==='round'){action={type:'next'}; pending=[];}
    else{
      if(!pending.length){
        const need=move?.actor===actor && signature(state,actor)===move.initial;
        const reader=core.run(state,8,undefined,need?2:1).reader;
        pending=Array.from({length:reader.n()},()=>decodeAction(reader));
        assert(pending.length>0);
      }
      action=pending.shift();
    }
    const next=core.advance(state,action);
    assert.deepEqual(next,referee.advance(state,action));
    actions.push(action);
    if(move&&(next.turn!==move.turn||next.round!==1||next.phase==='round')){
      move.main=signature(next,move.actor)>move.initial;
      move.end=actions.length;moves.push(move);move=null;
    }
    state=next;
  }
  assert.equal(state.round,2);assert.equal(state.turn,0);assert.equal(state.pending.length,0);assert.equal(moves.length,6);
  const own=moves.filter(m=>m.actor===actor);assert.equal(own.length,3);
  const scores=referee.scores(state);assert.deepEqual(core.scores(state),scores);
  return {actions,moves,own:own.map(m=>m.main),scores,finalHash:sha(JSON.stringify(state))};
}
const records=[];
let controlsChecked=0;
for(const game of protocol.cases){
  const root=read(source+'/roots/case-'+game+'.json').state;
  const {actor,variants}=read(source+'/cases/case-'+game+'.json');
  const oldResults=read(fixed+'/case-'+game+'.json').pairs;
  const previous=variants.old.candidates;
  assert.equal(previous.length,protocol.expectedCandidates[game-21]);
  for(const candidate of previous){
    const next=variants.new.candidates.find(e=>JSON.stringify(e.path)===JSON.stringify(candidate.path));
    assert(next);
    const id=candidate.index;
    const saved = {};
    for(const [v,e] of [['old',candidate],['new',next]]){
      const n=e.linkedVisits[actor];
      saved[v]={index:e.index,chosen:e.index===variants[v].diagnostics.chosen,visits:e.visits,linked:n,coverage:e.linkSum[actor]/e.visits,conditional:n?e.linkedProfit[actor]/n:e.mean,mean:e.mean};
    }
    const worlds=[];
    let preview=root;
    const labels=candidate.path.map(a=>{const label=formatAction(preview,a).label;preview=referee.advance(preview,a);return label;});
    for(const salt of [...protocol.previous,...protocol.validation]){
      const initial=restore(root,salt);
      const r=run(initial,actor,candidate.path);
      const name='replays/'+game+'-'+id+'-'+salt+'.json';
      save(name,{game,id,actor,salt,root:source+'/roots/case-'+game+'.json',initialHash:sha(JSON.stringify(initial)),...r});
      for(const [v,s] of Object.entries(saved))if(s.chosen&&protocol.previous.includes(salt)){
        const prior=oldResults.find(p=>p.salt===salt).branches[v==='old'?0:1];
        assert.deepEqual(prior.steps.map(x=>x.a),r.actions);assert.deepEqual(prior.scores,r.scores); controlsChecked++;
      }
      worlds.push({salt,own:r.own,scores:r.scores,replay:name});
    }
    records.push({game,id,actor,labels,path:candidate.path,saved,worlds});
  }
  console.log('completed',game);
}
assert.equal(records.length,32);assert.equal(controlsChecked,16);
save('results.json',{protocol,controlsChecked,records});
