import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {decodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {classifyHistoricalPath,exactPositionKey,positionKey} from './audit-mcts-resource-traces.mjs';

const source=resolve('outputs/mcts-reuse-ab-20261121'),out=resolve('outputs/mcts-resource-review-20261121');
const read=p=>JSON.parse(readFileSync(p));
const rules=await instantiateCore(readFileSync(join(source,'rules.wasm')));
const probe=await instantiateCore(readFileSync(join(out,'reconstructed','audit.wasm')));
const dir=join(out,'diagnosis');mkdirSync(dir,{recursive:true});
const startsWith=(path,prefix)=>prefix.length<=path.length&&prefix.every((a,i)=>same(a,path[i]));
const lengthInCommon=(path,other)=>{let i=0;while(i<path.length&&i<other.length&&same(path[i],other[i]))i++;return i;};
function stats(edges) {
  const visits=edges.reduce((n,e)=>n+e.visits,0),sum=edges.reduce((n,e)=>n+e.sum,0);
  return {generated:edges.length,visitedEdges:edges.filter(e=>e.visits>0).length,visits,sum,
    mean:visits?sum/visits:null,afterVisits:edges.reduce((n,e)=>n+e.afterVisits,0)};
}
const isReveal=(a,b)=>a.rng!==b.rng||a.decks.some((v,j)=>v.length!==b.decks[j].length);
for(const c of read(join(out,'trace-evidence.json'))) {
  const tree=read(join(out,'fixed-tree',c.id+'.json'));
  assert(tree.verified.includes('roots'));
  const replay=read(join(source,'replays','game-'+c.game+'.json'));
  let start=newGame(replay.config);
  for(const a of replay.actions.slice(0,c.firstStep))start=rules.advance(start,a);
  const options=read(join(out,'shortlist','case-'+c.game+'-'+c.firstStep+'.json'));
  const rootSelected=read(join(out,'reconstructed',c.id+'.json')).rootSelection;
  const results=[];
  for(const o of [{arm:'actual',path:c.original},...options]) {
    const path=o.path;
    let state=start,firstReveal=null,filter=null;
    for(const [i,a] of path.entries()) {
      const r=probe.run(state,22).reader;
      const actions=Array.from({length:r.n()},()=>decodeAction(r));assert.equal(r.index,r.values.length);
      assert(rules.actions(state).some(x=>same(x,a)));
      if(!filter&&!actions.some(x=>same(x,a)))
        filter={index:i,action:a,label:formatAction(state,a).label,afterReveal:firstReveal!==null};
      const next=rules.advance(state,a);
      if(firstReveal===null&&isReveal(state,next))firstReveal=i;
      state=next;
    }
    assert(state.phase==='over'||state.round!==start.round||state.turn!==start.turn||state.phase==='round');
    const endpoint=positionKey(state),exactEndpoint=exactPositionKey(state);
    const historic=classifyHistoricalPath(c,path,endpoint);
    const b=tree.branches.filter(e=>e.prepared);
    const full=stats(b.filter(e=>e.complete&&same(e.path,path)));
    const equivalent=stats(b.filter(e=>e.complete&&e.endpoint===endpoint));
    const strictEquivalent=stats(b.filter(e=>e.complete&&e.exactEndpoint===exactEndpoint));
    const longest=Math.max(0,...b.filter(e=>e.visits>0).map(e=>lengthInCommon(e.path,path)));
    const prefix=path.slice(0,longest);
    // Count the first edge crossing the requested atomic prefix in each
    // traversal; a parent and its child never both contribute these visits.
    const crossing=longest?b.filter(e=>e.path.length-e.leg.length<longest&&startsWith(e.path,prefix)):[];
    const equivalentRoute=b.find(e=>e.complete&&e.exactEndpoint===exactEndpoint&&e.afterVisits>0);
    if(filter)assert.equal(full.visits,0);
    results.push({arm:o.arm,index:o.index??null,path,firstReveal,filter,
      historical:historic.historical,firstDivergence:historic.firstDivergence,archiveStep:historic.archiveStep,
      selectedGroup:{action:historic.originalFirst.action,visits:historic.originalFirst.visits,sum:historic.originalFirst.sum,mean:historic.originalFirst.mean},
      selectedEdge:{visits:rootSelected.visits,sum:rootSelected.sum,mean:rootSelected.sum/rootSelected.visits},
      group:historic.archivedGroup,fullChain:full,strictEquivalent,equivalent,
      equivalentRoute:equivalentRoute?.path??null,prefix:{length:longest,path:prefix,...stats(crossing)},
      exactEndpoint,endpoint,reruns:historic.reruns});
  }
  writeFileSync(join(dir,'case-'+c.game+'-'+c.firstStep+'.json'),JSON.stringify({id:c.id,game:c.game,
    firstStep:c.firstStep,verifiedIterations:tree.iterations,verified:tree.verified,arms:results},null,2)+'\n');
}
