import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {uniformDecision} from './uct-uniform.ts';
import {positionKey,exactPositionKey} from './audit-mcts-resource-traces.mjs';

const src=resolve('outputs/mcts-reply-ab-v1'),dir=resolve('outputs/mcts-reply-loss-review-v1/tree');
const chainMode=process.argv.includes('--chains');
const wasm=join(dir,chainMode?'audit-chain.wasm':'audit.wasm'), buildInfo=join(dir,chainMode?'chain-build.json':'build.json');
const read=f=>JSON.parse(readFileSync(f,'utf8')),hash=b=>createHash('sha256').update(b).digest('hex');
const save=(file,value)=>{writeFileSync(file+'.tmp',JSON.stringify(value)+'\n');renameSync(file+'.tmp',file);};
const here=fileURLToPath(import.meta.url);
const uid=(game,step)=>'g'+game+'-s'+step;
const manifest=read(join(src,'mcts-build.json')),meta=manifest.builds['macro-after'];
const sameDie=(a,b)=>a.round===b.round&&a.turn===b.turn&&a.actor===b.actor&&b.phase!=='round'&&b.phase!=='over';
function build(){
  mkdirSync(dir,{recursive:true});
  let source=readFileSync(join(src,'macro-after.cpp'),'utf8');assert.equal(hash(source),meta.sourceSha256);
  const replace=(a,b)=>{assert.equal(source.split(a).length,2,a);source=source.replace(a,()=>b);};
  replace('using std::vector;',`static int *auditWork=nullptr, targetWork=0;
static double auditClock(){return auditWork && *auditWork >= targetWork ? 5001. : 0.;}
#define wc_now() auditClock()
using std::vector;`);
  replace('const double begin=wc_now();replySearch.startCall();','auditWork=&transitions; const double begin=wc_now();replySearch.startCall();');
  replace('op != 22) || difficulty','op != 22 && op != 23) || difficulty');
  replace('struct Leg {int parent,edge,child;bool chance;};',`struct Trail {int count=0;std::unordered_map<uint64_t,int> next;};
  vector<Trail> trail{1};
  static uint64_t trailKey(int edge,int child){return (uint64_t(uint32_t(edge))<<32)|uint32_t(child);}
  struct Leg {int parent,edge,child;bool chance,endDie;};`);
  replace('auto &path=sample.path;int current=root;','auto &path=sample.path;int current=root; const int rootRound=world.round,rootTurn=world.turn,rootActor=world.actor;');
  replace('path.push_back({current,edge,child,chance});current=child;',`bool endDie=world.phase==Round||world.phase==Over||world.actor!=rootActor||world.round!=rootRound||world.turn!=rootTurn;
      path.push_back({current,edge,child,chance,endDie});current=child;`);
  replace('auto &leaf=graph[current];++leaf.leafSamples;',`int branch=0;
    for(const auto &leg:path){
      const auto key=trailKey(leg.edge,leg.child);
      auto it=trail[branch].next.find(key);
      int node;
      if(it==trail[branch].next.end()){node=int(trail.size());trail[branch].next.emplace(key,node);trail.emplace_back();}
      else node=it->second;
      ++trail[node].count;branch=node;
      if(leg.endDie)break;
    }
    auto &leaf=graph[current];++leaf.leafSamples;`);
  replace('int count(int limit = 2048)',`static int auditId=-1,auditTrail=0;
extern "C" void audit_snapshot(int id,int trail){auditId=id;auditTrail=trail;}
extern "C" void audit_setup(int work,double spent){auditWork=nullptr;targetWork=work;uniformCache.spent=spent;replySearch.trail.assign(1,ReplySearch::Trail{});}
void auditReplyNode(const State &s){
  const int id=auditId<0?uniformTrace.root:auditId;
  if(id<0||id>=int(replySearch.graph.size())){invalid=true;return;}
  const auto &node=uniformTree.nodes[id];const auto &graph=replySearch.graph[id];
  replySearch.cardKeys.clear();
  const auto it=replySearch.publicStates.find(replySearch.observation(s));
  if(it==replySearch.publicStates.end()||it->second!=id){invalid=true;return;}
  put(id);put(node.visits);put(graph.estimate);put(replySearch.choose(id,false));put(node.edges.size());
  for(int i=0;i<int(node.edges.size());++i) {
    const auto &e=node.edges[i];
    put(e.group);put(e.visits);put(e.sum);put(e.prepared);put(e.boundary);
    put(e.visits?graph.branches[i].estimate:0);
    put(e.path.size());for(const auto &a:e.path)writeAction(a);
    int child=-1,count=0,nextTrail=-1,chainCount=0;
    if(e.prepared&&e.visits){
      State next=s;
      for(const auto &a:e.path){auto actions=legal(next);if(std::find(actions.begin(),actions.end(),a)==actions.end()){invalid=true;return;}next=advance(std::move(next),a);}
      const auto key=replySearch.observation(next);
      for(const auto &o:e.children)if(o.first==key){child=o.second;break;}
      if(child>=0){
        for(const auto &o:graph.branches[i].outcomes)if(o.child==child){count=o.count;break;}
        if(auditTrail>=0){const auto &trail=replySearch.trail[auditTrail].next;
          auto it=trail.find(replySearch.trailKey(i,child));if(it!=trail.end()){nextTrail=it->second;chainCount=replySearch.trail[nextTrail].count;}}
      }
    }
    put(child);put(count);put(nextTrail);put(chainCount);
  }
}
int count(int limit = 2048)`);
  replace('} else if(op==22){writeReplyTrace();','} else if(op==23){auditReplyNode(s);\n  } else if(op==22){writeReplyTrace();');
  const cpp=join(dir,chainMode?'audit-chain.cpp':'audit.cpp');writeFileSync(cpp,source);
  const flags=meta.flags.map(f=>f.startsWith('-sEXPORTED_FUNCTIONS=')?f.replace('"_run"]','"_run","_audit_snapshot","_audit_setup"]'):f);
  const res=spawnSync(process.env.EMXX??'em++',[cpp,...flags,'-o',wasm],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
  assert.equal(res.status,0,res.error);
  save(buildInfo,{frozenWasm:meta.wasmSha256,frozenCpp:meta.sourceSha256,auditCpp:hash(source),auditWasm:hash(readFileSync(wasm)),flags});
}

async function worker(game,step){
  const ruleBytes=readFileSync(join(src,'rules.wasm'));assert.equal(hash(ruleBytes),manifest.rulesHash);
  const ref=await instantiateCore(ruleBytes),g=read(join(src,'games','game-'+game+'.json')),replay=read(join(src,g.replayPath));
  const d=g.decisions.find(d=>d.step===step);
  let m=g.moves.find(m=>m.firstStep<=step&&m.endStep>step);
  if(!m){
    assert.equal(d.turn,6);assert.equal(d.spentBeforeMs,0);
    const st=replay.actions.slice(0,step).reduce((s,a)=>ref.advance(s,a),newGame(replay.config));
    let next=st,endStep=step;
    do{next=ref.advance(next,replay.actions[endStep++]);}while(sameDie(st,next));
    m={firstStep:step,endStep,version:d.version};
  }
  assert.equal(m.version,'after');assert.notEqual(g.winner,g.candidateSeat);
  const binary=readFileSync(wasm);assert.equal(hash(binary),read(buildInfo).auditWasm);
  const core=await instantiateCore(binary);
  const fields=['action','iterations','maxDepth','rollouts','terminalHits','sameActorEdges','opponentEdges','chanceEdges','rolloutSteps','maxRolloutSteps','reusedVisits','fallback','rootVisits','rootLeafVisits','planLength','roots'];
  const guideFields=['completedWorlds','comparisons','rootValue','rootEdgesWithReply'];
  let s=replay.actions.slice(0,m.firstStep).reduce((st,a)=>ref.advance(st,a),newGame(replay.config));
  let r,helper,unmatched;
  const priorMismatches=[];
  for(let j=m.firstStep;j<=step;j++){
    const ds=g.decisions.find(entry=>entry.step===j);
    // Even a unique or cached reward advances the execution cursor. Preserve
    // the actual budget consumed by prior calls separately from the probe clock.
    core.exports.audit_setup(ds.nodes,ds.spentBeforeMs);
    r=uniformDecision(core,s,5000);
    const data=core.run(s,22).reader;assert.equal(data.n(),1);
    helper=Object.fromEntries(manifest.replyTrace.fields.map(k=>[k,data.n()]));
    unmatched=fields.filter(k=>!same(r[k],ds[k]));
    if(ds.replySearch)for(const k of guideFields)if(!same(helper[k],ds.replySearch[k]))unmatched.push('replySearch.'+k);
    if(j<step){
      if(unmatched.length)priorMismatches.push({step:j,fields:unmatched});
      s=ref.advance(s,replay.actions[j]);
    }
  }
  assert(d.replySearch);
  const exactFields=Object.keys(r).filter(k=>same(r[k],d[k]));
  const out={game,step,id:uid(game,step),archivedGroups:d.roots,archivedAction:d.action,
    dieRoot:m.firstStep,priorMismatches,verified:unmatched.length===0&&!priorMismatches.length,unmatched,verifiedFields:exactFields,verifiedReplyFields:manifest.replyTrace.fields.filter(k=>same(helper[k],d.replySearch[k])),
    frozenWasm:meta.wasmSha256,archivedIterations:d.iterations,rebuildIterations:r.iterations,archivedNodes:d.nodes,rebuiltNodes:r.nodes,
    groupDifferences:d.roots.filter((x,i)=>!same(x,r.roots[i])).length,rootValue:d.replySearch.rootValue,rebuiltRootValue:helper.rootValue,
    actualPath:replay.actions.slice(step,m.endStep),rows:[]};
  if(out.verified){
    const selectedPath=out.actualPath;
    function visit(st,id,trail,prefix,parent,rootEdge,rootEstimate){
      core.exports.audit_snapshot(id,trail);
      let rd;
      try{rd=core.run(st,23).reader;}catch(e){throw Error(out.id+' edge audit node '+id+' trail '+trail+' path '+JSON.stringify(prefix)+' rows '+out.rows.length,{cause:e});}
      const node=rd.n(),nodeVisits=rd.n(),nodeEstimate=rd.n(),selected=rd.n(),edges=rd.n();
      if(id===-1){out.selectedRootEdge=selected;out.rootValue=nodeEstimate;out.rootBranches=edges;}
      const nexts=[];
      for(let i=0;i<edges;i++){
        const group=rd.n(),edgeVisits=rd.n(),sum=rd.n(),prepared=!!rd.n(),boundary=rd.n(),estimate=rd.n();
        const leg=Array.from({length:rd.n()},()=>decodeAction(rd));
        const child=rd.n(),actualOutcomeVisits=rd.n(),nextTrail=rd.n(),trajectoryVisits=rd.n();
        const path=[...prefix,...leg],first=rootEdge??i;
        let end=st;
        for(const a of leg)end=ref.advance(end,a);
        const complete=!sameDie(s,end);
        const row={parent,node,nodeVisits,nodeEstimate,edge:i,group,edgeVisits,sum,prepared,boundary,estimate,rootEdge:first,rootEstimate:rootEstimate??estimate,
          leg,path,actualOutcomeVisits,trajectoryVisits,complete,endpoint:complete?positionKey(end):null,exactEndpoint:complete?exactPositionKey(end):null};
        const ix=out.rows.push(row)-1;
        if(id===-1&&i===selected)assert.deepEqual(leg,selectedPath.slice(0,leg.length));
        if(!complete&&child>=0&&actualOutcomeVisits>0)nexts.push([end,child,nextTrail,path,ix,first,row.rootEstimate]);
      }
      assert.equal(rd.index,rd.values.length);
      for(const args of nexts)visit(...args);
    }
    visit(s,-1,0,[],-1,null,null);
  }
  save(join(dir,out.id+'.json'),out);
  console.log(out.id,out.verified?'verified':'partial',out.rows.length,'mismatched groups',out.groupDifferences,'unmatched',unmatched.join(','));
}
function tasks(){
  const jobs=[];
  for(let id=1;id<=10;id++){const g=read(join(src,'games','game-'+id+'.json'));if(g.winner===g.candidateSeat)continue;
    for(const m of g.moves)if(m.round>=2&&m.version==='after'){
      if(!chainMode)jobs.push([id,m.firstStep,m.round*10+m.turn]);
      else for(const d of g.decisions)if(d.step>m.firstStep&&d.step<m.endStep&&d.iterations&&d.replySearch)jobs.push([id,d.step,m.round*10+m.turn]);
    }
    if(chainMode)for(const d of g.decisions)if(d.replySearch&&d.iterations&&d.turn===6&&
      !g.moves.some(m=>m.firstStep<=d.step&&d.step<m.endStep))jobs.push([id,d.step,d.round*10+6]);
  }
  return jobs.sort((a,b)=>b[2]-a[2]);
}
if(process.argv[2]==='build')build();
else if(process.argv[2]==='worker')await worker(+process.argv[3],+process.argv[4]);
else if(process.argv[2]==='all'){
  const jobs=tasks().filter(([g,s])=>!existsSync(join(dir,uid(g,s)+'.json')));
  async function lane(){while(jobs.length){const [g,s]=jobs.shift();await new Promise((res,rej)=>{
    const cp=spawn(process.execPath,[here,'worker',String(g),String(s),...(chainMode?['--chains']:[])],{stdio:'inherit'});
    cp.once('error',rej);cp.once('close',code=>code===0?res():rej(Error('failed '+g+'/'+s+' '+code)));});}}
  const lanes=Number(process.argv.slice(3).find(x=>/^\d+$/.test(x))??3);
  assert.ok(Number.isInteger(lanes)&&lanes>0);
  await Promise.all(Array.from({length:lanes},lane));
}
