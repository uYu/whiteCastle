import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {loadReviewContinuation} from './mcts-resource-future.mjs';

const out=resolve(process.argv[2]??'outputs/mcts-resource-review-20261121');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const save=(p,data)=>{writeFileSync(p+'.part',JSON.stringify(data)+'\n');renameSync(p+'.part',p);};
const dst=join(out,'visited');mkdirSync(dst,{recursive:true});
const run=await loadReviewContinuation(out);
for(const id of ['4-78','6-109','7-39','7-45','8-73','10-204']) {
  const file='case-'+id+'.json',treeFile='g'+id.replace('-','-s')+'.json';
  const root=read(join(out,'alternatives','root-'+id+'.json'));
  const candidates=read(join(out,'alternatives',file));
  const tree=read(join(out,'fixed-tree',treeFile));
  const archived=read(join(out,'reconstructed',treeFile));
  assert.equal(archived.bad,0);
  const isObserved=b=>b.prepared&&b.complete&&b.visits>0&&b.afterVisits>0;
  const eligible=read(join(out,'tree-coverage',file)).filter(isObserved);
  assert.equal(eligible.length,tree.branches.filter(isObserved).length);
  const bestWitness=new Map(), rootEnds=new Set();
  for(const b of eligible){
    const index=b.index;assert.ok(index>=0);
    assert.deepEqual(b.path,tree.branches[b.edgeIndex].path);
    if(b.parent===-1)rootEnds.add(index);
    const old=bestWitness.get(index);
    if(!old||b.afterVisits>old.afterVisits)bestWitness.set(index,b);
  }
  assert.equal(bestWitness.size,new Set(eligible.map(b=>b.exactEndpoint)).size);
  assert.ok(bestWitness.has(candidates.actualEndpoint));
  const screen=read(join(out,'screen',file)),expanded=join(out,'screen','expanded',file);
  const fullWide=existsSync(expanded)?read(expanded):null;
  const knownWide=new Map((fullWide?.rows??screen.robust).map(r=>[r.index,r]));
  const visited=[];
  for(const [index,witness] of bestWitness) {
    let r=knownWide.get(index);
    if(!r){
      r={index,...run(root,witness.path,screen.robustPolicy)};
      assert.equal(r.endRng,screen.actual.endRng);
      assert.deepEqual(r.rolls.map(t=>[t.round,t.faces,t.rng]),screen.faces);
      knownWide.set(index,r);
    }
    visited.push({index,margin:screen.rows[index].margin,wideMargin:r.margin,scores:screen.rows[index].scores,
      wideScores:r.scores,visits:witness.visits,afterVisits:witness.afterVisits,sum:witness.sum,
      rootEdge:witness.parent===-1,path:witness.path});
  }
  const rank=(rows,field)=>[...rows].sort((a,b)=>b[field]-a[field]||a.index-b.index);
  const compact=r=>({index:r.index,margin:r.margin,scores:r.scores});
  const observedLow=rank(visited,'margin')[0],observedWide=rank(visited,'wideMargin')[0];
  assert.deepEqual(run(root,observedLow.path,screen.policy).scores,observedLow.scores);
  assert.deepEqual(run(root,observedWide.path,screen.robustPolicy).scores,observedWide.wideScores);
  const wideRows=[...knownWide.values()];
  const data={case:'case-'+id,seat:root.actor,totalEndpoints:candidates.candidates.length,
    visitedBranches:eligible.length,visitedEndpoints:visited.length,visitedRootOnlyEndpoints:rootEnds.size,
    actualIndex:candidates.actualEndpoint,actualLow:screen.actual.margin,actualWide:screen.robustActual.margin,
    lowVisitedBetter:visited.filter(x=>x.margin>screen.actual.margin).length,
    lowPoolBetter:screen.rows.filter(x=>x.margin>screen.actual.margin).length,
    wideVisitedBetter:visited.filter(x=>x.wideMargin>screen.robustActual.margin).length,
    widePoolBetter:wideRows.filter(x=>x.margin>screen.robustActual.margin).length,
    lowVisitedBest:observedLow,wideVisitedBest:observedWide,
    lowPoolBest:compact(rank(screen.rows,'margin')[0]),widePoolBest:compact(rank(wideRows,'margin')[0]),
    widePoolSize:wideRows.length,widePoolExhaustive:Boolean(fullWide),visited};
  save(join(dst,file),data);
  console.log(id,data.visitedEndpoints,'baseline',data.actualLow,data.actualWide,'visited',
    observedLow.index,observedLow.margin,observedWide.index,observedWide.wideMargin,'all',
    data.lowPoolBest.margin,data.widePoolBest.margin);
}
