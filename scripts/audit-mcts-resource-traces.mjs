import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from './uct-uniform.ts';
import {macroTrace} from './macro-mcts.ts';

const match=resolve('outputs/mcts-reuse-ab-20261121');
const output=resolve('outputs/mcts-resource-review-20261121');
const filename=fileURLToPath(import.meta.url);
const read=p=>JSON.parse(readFileSync(p));
const sha=data=>createHash('sha256').update(data).digest('hex');
const outputName=m=>'g'+m.game+'-s'+m.firstStep;
const sum=(xs,f)=>xs.reduce((n,x)=>n+f(x),0);
const positions=()=>read(join(match,'resource-audit.json')).filter(m=>m.role===1);
const finished=(s,start)=>s.round!==start.round||s.turn!==start.turn||s.actor!==start.actor||s.phase==='round'||s.phase==='over';
const revealed=(a,b)=>a.rng!==b.rng||a.decks.some((deck,i)=>deck.length!==b.decks[i].length);

// Equivalent rule positions may have different log lengths and numbers of atomic
// choices. Normal play in these archives has no step-dependent confirmation mode.
export function positionKey(state) {
  assert.equal(state.config.confirmRewardsAfterStep,undefined);
  const {log,steps,...position}=state;
  return sha(JSON.stringify(position));
}
export function exactPositionKey(state) {
  const {log,...position}=state;
  return sha(JSON.stringify(position));
}
export function pathEndpoint(rules,state,path) {
  let s=state;
  for (const a of path) {
    if(!rules.actions(s).some(b=>same(a,b)))return null;
    s=rules.advance(s,a);
  }
  return finished(s,state)?positionKey(s):null;
}
async function loadCase(m) {
  const rulesBytes=readFileSync(join(match,'rules.wasm')), macroBytes=readFileSync(join(match,'macro-after.wasm'));
  const protocol=read(join(match,'protocol.json'));
  assert.equal(sha(rulesBytes),protocol.rulesHash);
  assert.equal(sha(macroBytes),protocol.hashes['macro-after']);
  const rules=await instantiateCore(rulesBytes);
  const game=read(join(match,'games','game-'+m.game+'.json'));
  const save=read(join(match,game.replayPath));
  let state=newGame(save.config);
  for(const action of save.actions.slice(0,m.firstStep))state=rules.advance(state,action);
  const original=save.actions.slice(m.firstStep,m.endStep);
  const ds=game.decisions.filter(x=>x.step>=m.firstStep&&x.step<m.endStep);
  assert.deepEqual(ds.map(x=>x.action),original);
  return {state,rules,macroBytes,original,ds};
}
function forcedPrefix(rules,state,first) {
  let s=state, action=first;
  const path=[];
  for (;;) {
    path.push(action);
    const next=rules.advance(s,action);
    if (revealed(s,next))return {path,stop:'reveal'};
    if (finished(next,state))return {path,stop:'complete'};
    const choices=rules.actions(next);
    if(choices.length!==1)return {path,stop:'choice',choices:choices.length};
    s=next;action=choices[0];
  }
}
async function originalEvidence(m) {
  const {state,rules,original,ds}=await loadCase(m);
  assert.equal(ds[0].iterations,ds[0].rootVisits);
  assert.equal(ds[0].planLength,original.length);
  assert.equal(ds[0].cacheHit,0);
  assert.equal(ds[0].fallback,0);
  assert.equal(ds[0].reusedVisits,0);
  assert(ds.slice(1).every((d,i)=>d.cacheHit===1&&d.planLength===original.length-i-1&&d.iterations===0&&!d.roots.length));
  const legal=rules.actions(state), groups=ds[0].roots;
  assert.deepEqual(legal,groups.map(g=>g.action));
  assert(groups.every(g=>g.visits>0));
  const steps=[];
  let s=state;
  for(const d of ds) {
    steps.push({step:d.step,chosen:d.action,label:formatAction(s,d.action).label,legal:rules.actions(s),
      cacheHit:d.cacheHit,planLength:d.planLength,iterations:d.iterations,remainingMs:d.remainingBeforeMs});
    s=rules.advance(s,d.action);
  }
  assert(finished(s,state));
  return {id:outputName(m),game:m.game,firstStep:m.firstStep,endStep:m.endStep,seat:m.seat,round:m.round,turn:m.turn,
    original,originalEndpoint:positionKey(s),steps,root:{iterations:ds[0].iterations,treeNodes:ds[0].treeNodes,
    elapsedMs:ds[0].elapsedMs,groups:groups.map(g=>({...g,label:formatAction(state,g.action).label,
      mean:g.sum/g.visits,forced:forcedPrefix(rules,state,g.action)}))}};
}
async function rerun(m,run) {
  const {state,rules,macroBytes}=await loadCase(m);
  const core=await instantiateCore(macroBytes), d=uniformDecision(core,state,5000);
  const tr=macroTrace(core,state); // read immediately before another decision replaces this tree
  assert.equal(d.cacheHit,0);
  for(let i=0;i<d.roots.length;i++) {
    const es=tr.branches.filter(e=>e.group===i);
    assert.equal(sum(es,e=>e.visits),d.roots[i].visits);
    assert.equal(sum(es,e=>e.sum),d.roots[i].sum);
  }
  const es=tr.branches.map(e=>({...e,endpoint:e.prepared?pathEndpoint(rules,state,e.path):null}));
  // The frozen implementation resolves equal visit counts by oriented mean;
  // equal visits and equal mean preserve the earlier edge.
  const best=es.reduce((b,e)=>e.visits>b.visits||(e.visits===b.visits&&e.visits&&e.sum/e.visits>b.sum/b.visits)?e:b);
  assert.deepEqual(best.path[0],d.action);
  assert.equal(best.path.length,d.planLength);
  const data={id:outputName(m),run,iterations:d.iterations,elapsedMs:d.elapsedMs,selected:best.path,
    groups:d.roots,branches:es};
  writeFileSync(join(output,'trace-reruns',data.id+'-'+run+'.json'),JSON.stringify(data)+'\n');
}
function differsAt(original,path) {
  const length=Math.min(original.length,path.length);
  for(let i=0;i<length;i++)if(!same(original[i],path[i]))return i;
  return original.length===path.length?-1:length;
}
// Historical fields derive solely from the original competition record and C++
// forced moves. Repeated 5s searches are reported separately for each candidate.
export function classifyHistoricalPath(evidence,path,endpoint=null) {
  assert(path.length);
  const index=differsAt(evidence.original,path);
  const g=evidence.root.groups.find(g=>same(g.action,path[0]));
  let historical;
  if(index===-1)historical='recorded-selected-chain';
  else if(!g)historical='first-action-absent';
  else if(!g.visits)historical='first-action-zero-visits';
  else if(g.forced.stop==='complete'&&same(g.forced.path,path))historical='visited-forced-full-chain';
  else if(index===0)historical='visited-first-action-chain-unknown';
  else historical='visited-shared-prefix-chain-unknown';
  const reruns=(evidence.reruns??[]).map(r=>{
    const candidate=r.branches.find(e=>e.prepared&&same(e.path,path));
    const equivalent=endpoint?r.branches.filter(e=>e.prepared&&e.endpoint===endpoint):[];
    const rootGroup=r.groups.find(g=>same(g.action,path[0]));
    return {run:r.run,fullMacroPresent:!!candidate,fullMacroVisits:candidate?.visits??0,
      fullMacroMean:candidate?.visits?candidate.sum/candidate.visits:null,selected:same(r.selected,path),
      equivalentMacros:equivalent.length,equivalentMacroVisits:sum(equivalent,e=>e.visits),
      firstVisits:rootGroup?.visits??0,firstMean:rootGroup?.visits?rootGroup.sum/rootGroup.visits:null,
      visitedPublicPrefixLength:Math.max(0,...r.branches.filter(e=>e.prepared&&e.visits>0&&
        e.path.length<=path.length&&e.path.every((a,i)=>same(a,path[i]))).map(e=>e.path.length))};
  });
  return {historical,firstDivergence:index,archiveStep:index>=0?evidence.firstStep+index:null,
    archivedGroup:g?{action:g.action,visits:g.visits,sum:g.sum,mean:g.mean,observations:g.observations}:null,
    originalFirst:evidence.root.groups.find(g=>same(g.action,evidence.original[0])),
    sameRecordedEndpoint:endpoint!==null&&endpoint===evidence.originalEndpoint,reruns};
}
async function main() {
  const cases=positions();assert.equal(cases.length,6);
  const dir=join(output,'trace-reruns');mkdirSync(dir,{recursive:true});
  if(process.argv[2]==='worker'){
    await rerun(cases[Number(process.argv[3])],Number(process.argv[4]));return;
  }
  const evidence=await Promise.all(cases.map(originalEvidence));
  writeFileSync(join(output,'historical-traces.json'),JSON.stringify(evidence,null,2)+'\n');
  const jobs=cases.flatMap((m,index)=>[1,2].map(run=>({m,index,run})));
  async function lane() {
    while(jobs.length) {
      const {m,index,run}=jobs.shift();
      const path=join(dir,outputName(m)+'-'+run+'.json');
      if (process.argv.includes('--use-saved-reruns')) {assert.equal(read(path).id,outputName(m));continue;}
      await new Promise((done,fail)=>{
        const child=spawn(process.execPath,[filename,'worker',String(index),String(run)],{stdio:'inherit'});
        child.once('error',fail);
        child.once('close',code=>code===0?done():fail(Error('Rerun failed '+code)));
      });
    }
  }
  await Promise.all([lane(),lane()]);
  for(const c of evidence)c.reruns=[1,2].map(run=>read(join(dir,c.id+'-'+run+'.json')));
  writeFileSync(join(output,'trace-evidence.json'),JSON.stringify(evidence)+'\n');
}
if(process.argv[1]&&resolve(process.argv[1])===filename) await main();
