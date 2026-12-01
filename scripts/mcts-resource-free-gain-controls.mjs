import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {Codec,decodeAction,encodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {reviewDir,read} from './mcts-resource-positions.mjs';

const probe=await instantiateCore(readFileSync(join(reviewDir,'reconstructed','audit.wasm')));
const binary=join(mkdtempSync(join(tmpdir(),'wc-reward-control-')),'lookup');
execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/mcts-resource-alternatives.cpp','-o',binary]);
const dir=join(reviewDir,'reward-controls');mkdirSync(dir,{recursive:true});
function choices(s) {
  const r=probe.run(s,22).reader;
  const a=Array.from({length:r.n()},()=>decodeAction(r));
  assert.equal(r.index,r.values.length);return a;
}
function gainOnly(a,b,seat) {
  const keys=['food','iron','pearl','coin','seal','point'];
  const diff=Object.fromEntries(keys.map(k=>[k,b.players[seat][k]-a.players[seat][k]]));
  const x=structuredClone(a),y=structuredClone(b);delete x.log;delete y.log;
  for(const k of keys){delete x.players[seat][k];delete y.players[seat][k];}
  assert.deepEqual(x,y);  // even the step count and both ordered decks must agree
  assert(Object.values(diff).every(n=>n>=0)&&Object.values(diff).some(n=>n>0));
  return diff;
}
for(const [game,step,reference] of [[6,109,3559],[7,39,1982],[8,73,11251]]) {
  const id='case-'+game+'-'+step,shortlistFile=join(reviewDir,'shortlist',id+'.json'),list=read(shortlistFile);
  const skipped=list.find(x=>x.index===reference);assert(skipped);
  const state=read(join(reviewDir,'alternatives','root-'+game+'-'+step+'.json'));
  const original=skipped.path.reduce((s,a)=>probe.advance(s,a),state);
  let s=state,changed=null;const path=[];
  for(const [i,action] of skipped.path.entries()) {
    const options=choices(s);
    let chosen=action;
    if(!options.some(a=>same(a,action))) {
      assert.equal(changed,null);assert.equal(action.type,'stop');
      assert(s.pending[0].kind==='group'&&s.pending[0].effects.every(e=>e.kind==='gain'));
      chosen=options.find(a=>a.type==='choose'&&a.index===0);assert(chosen);
      changed={offset:i,from:action,to:chosen,printedRewards:s.pending[0].effects};
    }
    path.push(chosen); s=probe.advance(s,chosen);
  }
  assert(changed);
  const gained=gainOnly(original,s,state.actor);
  const encoded=new Codec(state).encode();
  const input=[encoded.length,encoded.join(' '),0,1,path.length,path.flatMap(encodeAction).join(' ')].join('\n')+'\n';
  const index=Number(execFileSync(binary,['--lookup'],{input,encoding:'utf8'}).trim());assert(index>=0);
  const quick=read(join(reviewDir,'screen',id+'.json')).rows[index];
  const entry={arm:'alternative-4',index,path,placement:skipped.placement,people:skipped.people,
    publicPrefixLength:skipped.publicPrefixLength,quickMargin:quick.margin,
    reason:'将同落骰、同人物路线唯一一次被过滤的跳过替换为领取，其余原子动作逐项相同。',controlOf:reference,gained};
  const record={id,reference,index,changed,gained,path,stepsIdentical:true};
  writeFileSync(join(dir,id+'.json'),JSON.stringify(record,null,2)+'\n');
  const existing=list.find(r=>r.arm===entry.arm);
  if(existing)assert.deepEqual(existing,entry);
  else {list.push(entry);writeFileSync(shortlistFile+'.tmp',JSON.stringify(list,null,2)+'\n');renameSync(shortlistFile+'.tmp',shortlistFile);}
  console.log(id,index,gained);
}
