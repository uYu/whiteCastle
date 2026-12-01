import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {Codec,Reader,decodeAction,encodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {newGame} from '../src/game/engine.ts';

const out='outputs/reply-beam-57204-20261119',base='outputs/plain-15v10-20261119',prior='outputs/search-57204-20261119';
fs.mkdirSync(out,{recursive:true});
const sha=x=>createHash('sha256').update(x).digest('hex');
const json=path=>JSON.parse(fs.readFileSync(path));
const save=(name,v)=>fs.writeFileSync(out+'/'+name+'.json',JSON.stringify(v));
const source=fs.readFileSync(base+'/build/experiment.cpp','utf8');
assert.equal(sha(fs.readFileSync(base+'/build/experiment.wasm')),json(base+'/protocol.json').search);
const start=source.indexOf('vector<Node> planTurn('),end=source.indexOf('// Semantic public-state',start);
assert(start>0&&end>start);
const original=source.slice(start,end);
let fn=original;
function patch(from,to){assert.equal(fn.split(from).length,2,from);fn=fn.replace(from,to);}
patch('  rankNodes(beam);','  rankNodes(beam); recordFront(1,0,beam,index);');
patch('      if (budget.exhausted())\n        continue;', '      if (budget.exhausted()){recordOne(6,depth+1,node.path);continue;}');
patch('        if (!seen.insert(positionHash(next)))\n          continue;',`        if (!seen.insert(positionHash(next))){
          auto p=node.path;p.push_back(a);recordOne(5,depth+2,p);continue;
        }`);
patch('    rankNodes(children);','    rankNodes(children); recordFront(2,depth+2,children,index);');
patch('      if (it->second++ >= std::max(3, width / 4))\n        continue;', '      if (it->second++ >= std::max(3, width / 4)){recordOne(7,depth+2,n.path);continue;}');
patch('    beam = std::move(kept);','    recordFront(3,depth+2,kept,index);beam = std::move(kept);');
patch('  rankNodes(finished);','  rankNodes(finished);recordFront(4,0,finished,index);');
const logger=`
void writeAction(const Action &a);
static vector<Action> observed,winning;
void putPath(const vector<Action>&p){put(p.size());for(const auto&a:p)writeAction(a);}
bool prefix(const vector<Action>&p,const vector<Action>&seq){
 return p.size()<=seq.size()&&std::equal(p.begin(),p.end(),seq.begin());
}
void recordOne(int tag,int depth,const vector<Action>&path){
 if(prefix(path,observed)||prefix(path,winning)){put(tag);put(depth);putPath(path);}
}
void recordFront(int tag,int depth,const vector<Node>&list,int actor){
 put(tag);put(depth);put(list.size());
 for(const auto &n:list){putPath(n.path);put(n.v);put(positionValue(n.s,actor));}
}
`;
let cpp=source.slice(0,start)+original.replace('planTurn(','unchangedPlanTurn(')+logger+fn+source.slice(end);
cpp=cpp.replace('op > 4 || difficulty','op > 5 || difficulty').replace('  if (op == 0) {',`  if(op==5){
  uint32_t salt=uint32_t(get());State world=sampleHidden(s,salt);
  auto readPath=[](){vector<Action> p;int n=count(128);for(int i=0;i<n;i++)p.push_back({get(),get(),get(),get(),get()});return p;};
  auto lead=readPath();observed=readPath();
  auto allowed=[](const State &b,const Action&a){auto acts=legal(b);return std::find(acts.begin(),acts.end(),a)!=acts.end();};
  for(auto a:lead){if(!allowed(world,a)||publicHash(world)!=publicHash(s))return -6;
    world=advance(std::move(world),a);s=advance(std::move(s),a);}
  if(world.phase!=Turn||world.actor!=1||world.turn!=3||ri!=ilen)return -7;
  int nodes=0;SearchBudget budget{nodes,2200,1e100};
  auto reference=unchangedPlanTurn(world,16,1,budget);winning=reference[0].path;
  if(!turnDone(reference[0].s,world))return -8;
  putPath(winning);put(nodes);put(reference[0].v);
  for(int side:{world.actor,1-world.actor})for(int item:score(reference[0].s,side))put(item);
  State forced=world;put(observed.size());
  for(const auto&a:observed){if(!allowed(forced,a))return -9;
    forced=advance(std::move(forced),a);put(value(forced,world.actor));put(positionValue(forced,world.actor));
  }
  if(!turnDone(forced,world))return -10;
  for(int side:{world.actor,1-world.actor})for(int item:score(forced,side))put(item);
  nodes=0;auto tested=planTurn(world,16,1,budget);
  if(tested[0].path!=winning||tested[0].v!=reference[0].v||publicHash(tested[0].s)!=publicHash(reference[0].s))return -11;
  put(0);put(nodes);
  }else if (op == 0) {`);
fs.writeFileSync(out+'/beam.cpp',cpp);
execFileSync('em++',[out+'/beam.cpp',...json('native/wasm-build.json').flags,'-o',out+'/beam.wasm'],{env:{...process.env,EM_CACHE:join(tmpdir(),'whitecastle-emscripten-cache')}});
const ref=await instantiateCore(fs.readFileSync('src/game/wasm/white-castle.wasm'));
const core=await instantiateCore(fs.readFileSync(out+'/beam.wasm')),exp=core.exports;
const replay=json(base+'/replays/8.json'),game=json(base+'/games/8.json');
const m=game.moves[2],opp=game.moves[3],steps=replay.actions;
const state=steps.slice(0,m.first).reduce((s,a)=>ref.advance(s,a),newGame(replay.config));
assert.equal(sha(JSON.stringify(state)),json(prior+'/protocol.json').fenHash);
const lead=steps.slice(m.first,m.last),target=steps.slice(opp.first,opp.last);
const root=lead.reduce((s,a)=>ref.advance(s,a),state);
const labels=path=>{let s=root;return path.map(a=>{const l=formatAction(s,a).label;s=ref.advance(s,a);return l;});};
const putPath=path=>[path.length,...path.flatMap(encodeAction)];
const prefix=new Codec(state).encode(),suffix=[...putPath(lead),...putPath(target)];
const archived=json(prior+'/replies.json').find(r=>r.game===8);
const variants=new Map(),worlds=[];
for(let j=0;j<512;j++){
 const salt=Math.imul(1000001+j,0x85ebca6b)>>>0;
 const input=[...prefix,salt,...suffix];new Float64Array(exp.memory.buffer,exp.input_ptr(),input.length).set(input);
 const n=exp.run(5,input.length,1);assert(n>0,'trace operation '+n);
 const values=new Float64Array(exp.memory.buffer,exp.output_ptr(),n).slice(),key=sha(Buffer.from(values.buffer));
 if(!variants.has(key)){
  const r=new Reader(values),list=(n,fn)=>Array.from({length:n},fn),readPath=()=>list(r.n(),()=>decodeAction(r));
  const selected=readPath(),nodes=r.n(),endValue=r.n(),selectedScores=list(14,()=>r.n());
  const targetValues=list(r.n(),()=>({value:r.n(),position:r.n()})),targetScores=list(14,()=>r.n());
  const fronts=[],events=[];let tag;
  while((tag=r.n())){
   const depth=r.n();
   if(tag<=4)fronts.push({tag,depth,entries:list(r.n(),()=>({path:readPath(),v:r.n(),position:r.n()}))});
   else events.push({tag,depth,path:readPath()});
  }
  assert.equal(r.n(),nodes);assert.equal(r.index,n);
  variants.set(key,{key,selected,selectedLabels:labels(selected),nodes,endValue,selectedScores,targetScores,targetValues,fronts,events});
 }
 const v=variants.get(key);assert.deepEqual(v.selected.find(a=>a.type==='place'),archived.worlds[j][0].move);
 worlds.push({j,salt,key});
}
save('protocol',{game:8,seed:replay.config.seed,lookup:[m.first,opp.first,opp.last],rootHash:sha(JSON.stringify(root)),source:sha(source),build:sha(cpp),refWasm:sha(fs.readFileSync(base+'/build/experiment.wasm')),width:16,returnCount:1,localNodes:2200,lead,target,targetLabels:labels(target),nodeTrace:'1 ranked opening; 2 ranked unique children; 3 retained children; 4 sorted completed chains; 5 duplicate; 6 exhausted; 7 root quota'});
save('worlds',worlds);save('variants',[...variants.values()]);
const board={};
for(const [name,path] of [['real',target],['fast',[...variants.values()][0].selected]]){
 let state=root;
 board[name]=path.map(a=>{
  const label=formatAction(state,a).label;state=ref.advance(state,a);const p=state.players[1];
  return {label,court:p.courtiers,coin:p.coin,seal:p.seal,food:p.food,pearl:p.pearl,iron:p.iron,card:p.card.id,
    scores:ref.scores(state),pending:state.pending.slice(0,5).map(x=>x.kind)};
 });
}
save('archived-board',board);
console.log('worlds',worlds.length,'variants',variants.size);
