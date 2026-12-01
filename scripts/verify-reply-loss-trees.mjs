import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';

const src=resolve('outputs/mcts-reply-ab-v1'),out=resolve('outputs/mcts-reply-loss-review-v1/tree');
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const builds=['','-chain'].map(tag=>{
  const b=read(join(out,tag?'chain-build.json':'build.json'));
  for(const ext of ['cpp','wasm'])assert.equal(createHash('sha256').update(readFileSync(join(out,'audit'+tag+'.'+ext))).digest('hex'),ext==='cpp'?b.auditCpp:b.auditWasm);
  return b;
});
const results=[],common=(a,b)=>a.filter(k=>b.includes(k));
for(let i=1;i<=10;i++){
  const g=read(join(src,'games','game-'+i+'.json'));
  if(g.winner===g.candidateSeat)continue;
  const checks=g.decisions.filter(d=>d.seat===g.candidateSeat&&d.round>=2&&d.iterations);
  for(const d of checks){
    const name='g'+i+'-s'+d.step,t=read(join(out,name+'.json'));
    assert(t.verified&&t.verifiedFields.includes('roots')&&!t.unmatched.length);
    assert.deepEqual(t.archivedGroups,d.roots);
    assert.equal(t.rootValue,d.replySearch.rootValue);
    const roots=t.rows.filter(v=>v.parent<0), groups=Array.from({length:d.roots.length},()=>({visits:0,sum:0}));
    roots.forEach((e,index)=>{assert.equal(e.rootEdge,index);groups[e.group].visits+=e.edgeVisits;groups[e.group].sum+=e.sum;
      assert(e.trajectoryVisits<=e.actualOutcomeVisits&&e.actualOutcomeVisits<=e.edgeVisits);
    });
    groups.forEach((g,i)=>{assert.equal(g.visits,d.roots[i].visits);assert.equal(g.sum,d.roots[i].sum);});
    assert.deepEqual(roots[t.selectedRootEdge].path,t.actualPath.slice(0,roots[t.selectedRootEdge].path.length));
    const move=g.moves.find(m=>m.firstStep<=d.step&&m.endStep>d.step);
    for(const e of t.rows){
      assert(e.trajectoryVisits<=e.actualOutcomeVisits&&e.actualOutcomeVisits<=e.edgeVisits);
      if(e.parent>=0){const parent=t.rows[e.parent];assert.equal(e.rootEdge,parent.rootEdge);assert.deepEqual(e.path,[...parent.path,...e.leg]);assert(e.trajectoryVisits<=parent.trajectoryVisits);}
    }
    const scope=!move?'garden':move.firstStep===d.step?'die':'follow-up';
    results.push({name,game:i,step:d.step,scope,turnStart:scope==='die',rootActions:d.roots.length,edges:t.rows.length,
      iterations:d.iterations,rootValue:t.rootValue,visits:d.rootVisits,
      auditWasm:builds[Number(scope!=='die')].auditWasm,verifiedFields:t.verifiedFields,verifiedReplyFields:t.verifiedReplyFields});
  }
}
const root=results.filter(x=>x.turnStart),replans=results.filter(x=>x.scope==='follow-up'),garden=results.filter(x=>x.scope==='garden'),total=(a,k)=>a.reduce((n,v)=>n+v[k],0);
assert.equal(root.length,42);assert.equal(replans.length,14);assert.equal(garden.length,4);
const commonFields=results.map(x=>x.verifiedFields).reduce(common),commonReply=results.map(x=>x.verifiedReplyFields).reduce(common);
const manifest={verified:true,rule:'Match every per-first-action archived tuple, root evaluation, chosen action/plan length, rollout, traversal, visit and paired-world statistics before interpreting the instrumented graph. Every extracted root edge is re-aggregated to its recorded group totals. The reference follows the real archived observation only. trajectoryVisits requires a contiguous committed simulated prefix; actualOutcomeVisits can include shared-node evidence.',
  evidenceScope:'The trees capture evaluated decision edges and transpositions. Unlogged choices taken only by the default terminal rollout are not independently compared candidate paths.',
  frozenSource:builds[0].frozenCpp,frozenWasm:builds[0].frozenWasm,
  dieRoots:root.length,extraSearches:replans.length,roundEndSearches:garden.length,dieFirstActions:total(root,'rootActions'),extraFirstActions:total(replans,'rootActions'),
  rows:total(results,'edges'),commonFields,commonReply,results};
writeFileSync(join(out,'evidence-summary.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({dieRoots:root.length,extra:replans.length,roundEnd:garden.length,rows:manifest.rows,commonFields,commonReply}));
