import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {instantiateCore,Codec,Reader,encodeAction} from '../../src/game/wasm/bridge.ts';
const source=new URL('../opening-select-value-20261118/',import.meta.url);
const read=name=>JSON.parse(readFileSync(new URL(name,source)));
const core=await instantiateCore(readFileSync(new URL('cores/audit.wasm',source)));
function restore(state,salt,path){
  const codec=new Codec(state);
  const input=[...codec.encode(),salt,path.length,...path.flatMap(encodeAction)];
  new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
  const size=core.exports.run(7,input.length,1);assert(size>0);
  return codec.decode(new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),size).slice()));
}
function probe(state){
  const actor=state.actor, turn=state.turn;
  const queue=[{state,path:[]}];
  let tests=0,reveals=0,ended=0;
  for(let i=0;i<queue.length;i++){
    const node=queue[i];queue[i]=null;
    for(const action of core.actions(node.state)){
      if(tests>=16000)return {result:'budget',tests,reveals,ended};
      tests++;
      const next=core.advance(node.state,action);
      if(['gate','climb','garden','warrior'].includes(action.type))
        return {result:'witness',path:[...node.path,action],tests,reveals,ended};
      if(next.phase==='round'||next.phase==='over'||next.turn!==turn||next.round!==state.round){ended++;continue;}
      if(next.rng!==node.state.rng||next.decks.some((d,k)=>d.length!==node.state.decks[k].length)){reveals++;continue;}
      assert.equal(actor,next.actor);
      queue.push({state:next,path:[...node.path,action]});
    }
  }
  return {result:reveals?'requires-reveal-or-impossible':'exhausted',tests,reveals,ended};
}
const misses=[];
for(let game=1;game<=50;game++){
  const record=read('cases/case-'+game+'.json');
  for(const [version,d] of Object.entries(record.variants)){
    for(const m of d.parsed.macros.filter(m=>m.actor===record.actor&&!m.main)){
      const plan=d.candidates[d.diagnostics.chosen];
      const state=read('roots/case-'+game+'.json').state;
      let s=restore(state,plan.exampleSalt,[]), j=0;
      while(s.phase!=='turn'||s.turn!==m.turn) s=core.advance(s,plan.example[j++]);
      assert.equal(s.actor,record.actor); assert.deepEqual(plan.example.slice(j,j+m.actions.length),m.actions);
      const row={game,version,turn:m.turn,step:j,resource:m.resource,actual:m.labels,...probe(s)};
      misses.push(row);console.log(game,version,row.result,row.tests,row.reveals);
    }
  }
}
assert.equal(misses.length,13);
writeFileSync(new URL('misses.json',import.meta.url),JSON.stringify(misses,null,2));
