import fs from 'node:fs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {instantiateCore,Codec,encodeAction,decodeAction,Reader} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
const out='outputs/search-57204-20261119',base='outputs/plain-15v10-20261119';
const read=p=>JSON.parse(fs.readFileSync(p));
let src=fs.readFileSync(out+'/trace.cpp','utf8');
function patch(from,to){assert.equal(src.split(from).length,2);src=src.replace(from,to);}
patch('bool rollout(State &s, SearchBudget &budget, int width) {','static bool logDie=false;static Action replyDie;\nstatic void logPlaced(Action a){if(logDie&&a.t==PlaceA){replyDie=a;logDie=false;}}\nbool rollout(State &s, SearchBudget &budget, int width) {');
patch('    if (turnDone(plan[pick].s, s))\n      s = std::move(plan[pick].s);','    if (turnDone(plan[pick].s, s)){\n      if(logDie)for(auto a:plan[pick].path)logPlaced(a);\n      s = std::move(plan[pick].s);\n    }');
patch('      State chosen;\n      int actor = s.actor;', '      State chosen;Action chosenAction;\n      int actor = s.actor;');
patch('          chosen = std::move(n);','          chosenAction=a;chosen = std::move(n);');
patch('      s = std::move(chosen);','      logPlaced(chosenAction);s = std::move(chosen);');
patch('op > 6 || difficulty','op > 7 || difficulty');
patch('  if(op==5){',`  if(op==7){
    uint32_t salt=uint32_t(get());int len=get();State frozen=s,world=sampleHidden(s,salt);
    for(int i=0;i<len;i++){Action a{get(),get(),get(),get(),get()};
      auto legalActions=legal(world);
      if(publicHash(world)!=publicHash(frozen)||std::find(legalActions.begin(),legalActions.end(),a)==legalActions.end()){put(0);return wi;}
      world=advance(std::move(world),a);frozen=advance(std::move(frozen),a);
    }
    if(world.phase!=Turn)return -7;
    int nodes=0;SearchBudget budget{nodes,1000000000,1e100};logDie=true;
    if(!rollout(world,budget,16)||logDie)return -7;
    put(1);writeAction(replyDie);
    for(int side:{s.actor,1-s.actor})for(auto item:score(world,side))put(item);
    put(world.order[0]==s.actor);
  }else if(op==5){`);
fs.writeFileSync(out+'/reply.cpp',src);
const flags=read('native/wasm-build.json').flags;
execFileSync('em++',[out+'/reply.cpp',...flags,'-o',out+'/reply.wasm'],{env:{...process.env,EM_CACHE:join(tmpdir(),'whitecastle-emscripten-cache')}});
const core=await instantiateCore(fs.readFileSync(out+'/reply.wasm')),ref=await instantiateCore(fs.readFileSync('src/game/wasm/white-castle.wasm'));
const tr=read(out+'/search.json'),samples=[];
for(const a of tr.original){
 const archive=read(base+'/replays/'+a.game+'.json'),g=read(base+'/games/'+a.game+'.json');
 const s=archive.actions.slice(0,23).reduce((s,a)=>ref.advance(s,a),newGame(archive.config));
 const worlds=[];
 for(let i=0;i<512;i++){
  const salt=Math.imul(1000001+i,0x85ebca6b)>>>0;
  const stages=[];
  for(let k=0;k<=2;k++){
   const stop=g.moves[2+k].last;const path=archive.actions.slice(23,stop);
   const input=[...new Codec(s).encode(),salt,path.length,...path.flatMap(encodeAction)];
   const e=core.exports;new Float64Array(e.memory.buffer,e.input_ptr(),input.length).set(input);
   const n=e.run(7,input.length,1);assert(n>0);const r=new Reader(new Float64Array(e.memory.buffer,e.output_ptr(),n).slice());
   if(!r.n()){stages.push(null);continue;}
   const move=decodeAction(r),scores=Array.from({length:15},()=>r.n());
   assert.equal(r.index,n);stages.push({move,scores});
  }
  worlds.push(stages);
 }
 samples.push({id:a.id,game:a.game,worlds,archivedNext:g.moves.slice(3,5).map(m=>m.labels),archivedScores:g.scores});
}
fs.writeFileSync(out+'/replies.json',JSON.stringify(samples));console.log('Archived prefix check complete.');
