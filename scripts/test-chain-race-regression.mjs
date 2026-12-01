import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {decodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {uniformDecision} from './uct-uniform.ts';
import {positionKey} from './audit-mcts-resource-traces.mjs';
import {classifyReplyPath} from './classify-reply-loss-path.mjs';
import {out as review,source as original,read,save,history,walk,hash,exact,ended,referee,checkedAdvance,decisionWindow} from './reply-loss-confirm.mjs';

const self=fileURLToPath(import.meta.url);
const buildDir=resolve(process.env.CHAIN_RACE_BUILD??'outputs/mcts-chain-race-v2');
const out=join(buildDir,'regression14');
for(const d of ['cases','trees','replays','replays/reference','continuations'])mkdirSync(join(out,d),{recursive:true});
const reviewData=read(join(review,'review.json')),references=read(join(review,'validation.json'));
assert(references.complete && !references.partial);
const cases=new Map(), tag=(id,step)=>'g'+id+'-s'+step;
const sum=a=>a.reduce((n,x)=>n+x,0);
const metadata=()=>read(join(buildDir,'mcts-build.json'));
const version=()=>metadata().builds['macro-after'].wasmSha256;
const freezeCore=async(folder,file,expected)=>{
  const b=readFileSync(join(folder,file));assert.equal(hash(b),expected);
  return instantiateCore(b);
};
function copyReference(rec){
  const name='replays/reference/'+rec.replay.split('/').at(-1);
  const raw=readFileSync(join(review,rec.replay));assert.equal(hash(raw),rec.sha256);
  copyFileSync(join(review,rec.replay),join(out,name));
  return {rep:rec.rep,totals:rec.totals,scores:rec.scores,winner:rec.winner,margin:rec.margin,replay:name,sha256:rec.sha256};
}
for(const c of reviewData.cases)for(const t of c.trials.filter(t=>t.result==='higher')){
  const f=name=>read(join(review,'confirmations',tag(c.id,t.step)+'-'+name+'-r1.json'));
  const old=f('actual'),alt=f(t.arm);
  assert.equal(alt.endpoint,t.endpoint);assert.equal(old.endpoint,t.actualEndpoint);
  const id=tag(c.id,t.step);
  if(!cases.has(id))cases.set(id,{key:id,game:c.id,step:t.step,seat:c.seat,old:old.path,targets:[]});
  const group=cases.get(id);assert.deepEqual(group.old,old.path);
  group.targets.push({arm:t.arm,path:alt.path,endpoint:t.endpoint,previousCause:t.attribution,labels:t.labels});
}
assert.equal(cases.size,9);assert.equal(sum([...cases.values()].map(c=>c.targets.length)),14);
const mode=process.argv[2]??'report';
const rules=await referee();
const numbers=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];

async function prepare(){
  const groups=[];
  for(const c of cases.values()) {
    const h=await history(c.game,rules),m=decisionWindow(h,c.step),root=h.states[c.step];
    assert.equal(m.seat,c.seat);assert.deepEqual(c.old,h.replay.actions.slice(c.step,m.endStep));
    const list=[{arm:'actual',path:c.old},...c.targets].map(row=>{
      const done=walk(h,rules,c.step,row.path);
      if(row.endpoint)assert.equal(row.endpoint,done.endpoint);
      const historical=[1,2].map(rep=>{
        const rec=read(join(review,'confirmations',c.key+'-'+row.arm+'-r'+rep+'.json'));
        assert.deepEqual(rec.path,row.path);
        const stored=references.records.find(x=>x.replay===rec.replay);
        assert.equal(stored.sha256,rec.sha256);assert.deepEqual(stored.scores,rec.scores);
        return copyReference(rec);
      });
      return {...row,labels:done.labels,endpoint:done.endpoint,board:positionKey(done.end),historical};
    });
    const tree=read(join(review,'tree',c.key+'.json'));assert(tree.verified);
    groups.push({key:c.key,game:c.game,step:c.step,seat:c.seat,seed:h.game.seed,
      round:root.round,turn:root.turn,phase:root.phase,root:exact(root),replaySha256:hash(readFileSync(join(original,h.game.replayPath))),
      cases:list});
  }
  const protocol={reference:review,previousBuild:read(join(original,'mcts-build.json')).builds['macro-after'].wasmSha256,
    rules:references.rulesSha256,budgetMs:5000,scoreFields:numbers,groups};
  save(join(out,'protocol.json'),protocol);
  return protocol;
}
function observedTree(core,state,d) {
  const tree={verified:true,archivedGroups:d.roots,archivedAction:d.action,rows:[]};
  function visit(s,id,trail,path,parent,first,firstEstimate) {
    core.exports.audit_snapshot(id,trail);
    const rd=core.run(s,23).reader;
    const node=rd.n(),nodeVisits=rd.n(),nodeEstimate=rd.n(),selected=rd.n(),count=rd.n();
    if(parent<0){tree.selectedRootEdge=selected;tree.rootEstimate=nodeEstimate;}
    const pending=[];
    for(let edge=0;edge<count;edge++) {
      const group=rd.n(),edgeVisits=rd.n(),sum=rd.n(),prepared=!!rd.n(),boundary=rd.n(),estimate=rd.n();
      const leg=Array.from({length:rd.n()},()=>decodeAction(rd));
      const child=rd.n(),actualOutcomeVisits=rd.n(),nextTrail=rd.n(),trajectoryVisits=rd.n();
      assert(trajectoryVisits<=actualOutcomeVisits && actualOutcomeVisits<=edgeVisits);
      const full=[...path,...leg];
      let end=s;
      for(const action of leg)end=rules.advance(end,action);
      const complete=ended(end,state),rootEdge=first??edge,rootEstimate=firstEstimate??estimate;
      const n=tree.rows.push({parent,node,nodeVisits,nodeEstimate,edge,group,edgeVisits,sum,prepared,boundary,estimate,rootEdge,rootEstimate,
        leg,path:full,actualOutcomeVisits,trajectoryVisits,complete,endpoint:complete?positionKey(end):null,exactEndpoint:complete?exact(end):null})-1;
      if(parent<0&&edge===selected)assert.deepEqual(d.action,leg[0]);
      if(!complete&&actualOutcomeVisits>0&&child>=0)pending.push([end,child,nextTrail,full,n,rootEdge,rootEstimate]);
    }
    assert.equal(rd.index,rd.values.length);
    for(const p of pending)visit(...p);
  }
  visit(state,-1,0,[],-1,null,null);
  const counts=d.roots.map(()=>({visits:0,sum:0}));
  for(const e of tree.rows.filter(x=>x.parent<0)){
    counts[e.group].visits+=e.edgeVisits;counts[e.group].sum+=e.sum;
  }
  for(const [i,c] of counts.entries()){
    assert.equal(c.visits,d.roots[i].visits);assert.equal(c.sum,d.roots[i].sum);
  }
  return tree;
}
function prefix(a,b){
  let n=0;
  while(n<a.length&&n<b.length&&equal(a[n],b[n]))n++;
  return n;
}
function bestRepresentative(tree,path,full,board) {
  const rows=tree.rows.filter(r=>r.complete&&r.trajectoryVisits>0);
  for(const rule of [r=>equal(r.path,path),r=>r.exactEndpoint===full,r=>r.endpoint===board]) {
    const accepted=rows.filter(rule);
    if(accepted.length)return accepted.sort((a,b)=>b.rootEstimate-a.rootEstimate||b.trajectoryVisits-a.trajectoryVisits)[0];
  }
  return null;
}
function publicRepresentative(tree,path,full,board,seen) {
  if(seen)return seen;
  const edges=tree.rows.filter(r=>r.complete&&r.parent===-1&&r.edgeVisits>0);
  for(const rule of [r=>equal(r.path,path),r=>r.boundary===2&&r.exactEndpoint===full,r=>r.boundary===2&&r.endpoint===board]){
    const eligible=edges.filter(rule);if(eligible.length)return eligible.sort((a,b)=>b.rootEstimate-a.rootEstimate||b.edgeVisits-a.edgeVisits)[0];
  }
  return null;
}
function rankPair(tree,target,old) {
  if(!target||!old)return {status:!target&&!old?'both-unseen':!target?'target-unseen':'old-unseen'};
  function chain(r) {
    const rows=[r];while(r.parent>=0){r=tree.rows[r.parent];rows.push(r);}return rows.reverse();
  }
  const a=chain(target),b=chain(old);
  const i=a.findIndex((r,i)=>!b[i]||r.node!==b[i].node||r.edge!==b[i].edge);
  if(i<0||i>=b.length||a[i].node!==b[i].node)return {status:'not-comparable'};
  const v=a[i].estimate,w=b[i].estimate;
  return {status:v>w?'target-higher':v<w?'target-lower':'tied',atNode:a[i].node,level:i,
    targetEdge:a[i].edge,oldEdge:b[i].edge,targetEstimate:v,oldEstimate:w};
}
function scoreReg(row) {
  return ['exact-actions-visited','exact-state-via-other-order'].includes(row.status);
}
async function search(key){
  const c=cases.get(key),h=await history(c.game,rules),root=h.states[c.step],meta=metadata();
  const f=join(out,'cases',key+'.json');
  if(existsSync(f)){assert.equal(read(f).build,version());return;}
  const core=await freezeCore(buildDir,'macro-after.wasm',version());
  const chosen=[],decisions=[],treeByOffset=new Map(),states=[root];
  let s=root;
  while(!ended(s,root)){
    const d=uniformDecision(core,s,5000),offset=chosen.length;
    assert.equal(d.spentBeforeMs,decisions.at(-1)?.spentAfterMs??0);
    assert(d.allocatedMs<=d.remainingBeforeMs+0.001);
    if(d.iterations>0||(!d.fallback&&d.rootVisits>d.rootLeafVisits&&d.roots.length)){
      const tree=observedTree(core,s,d);
      if(meta.audit?.pairedDifferences) {
        const paired=core.run(s,meta.audit.pairedDifferences).reader;
        assert.equal(paired.n(),1);
        tree.paired={root:paired.n(),referenceEdge:paired.n(),successful:paired.n(),
          edges:Array.from({length:paired.n()},()=>({pairs:paired.n(),difference:paired.n(),standardError:paired.n()}))};
        assert.equal(paired.index,paired.values.length);
        assert.equal(sum(tree.paired.edges.map(e=>e.pairs)),tree.paired.successful);
      }
      const name='trees/'+key+'-offset'+offset+'.json';
      save(join(out,name),tree);treeByOffset.set(offset,tree);d.tree=name;
    }
    if(d.iterations>0&&meta.replyTrace){
      const data=core.run(s,22).reader;assert.equal(data.n(),1);
      d.replyTrace=Object.fromEntries(meta.replyTrace.fields.map(k=>[k,data.n()]));
      assert.equal(data.index,data.values.length);
    }
    decisions.push(d);chosen.push(d.action);s=checkedAdvance(rules,h.rolls,s,d.action);states.push(s);
  }
  const played=walk(h,rules,c.step,chosen),old=walk(h,rules,c.step,c.old);
  const groupRoot=treeByOffset.get(0);
  assert(groupRoot,'Case root must have an actual search trace');
  const oldRoot=classifyReplyPath(groupRoot,rules,root,c.old);
  const oldEdge=bestRepresentative(groupRoot,c.old,old.endpoint,positionKey(old.end));
  const oldPublic=publicRepresentative(groupRoot,c.old,old.endpoint,positionKey(old.end),oldEdge);
  const targets=c.targets.map(t=>{
    const done=walk(h,rules,c.step,t.path),board=positionKey(done.end);
    const coverage=classifyReplyPath(groupRoot,rules,root,t.path);
    const actualPick=equal(chosen,t.path)?'exact-actions':done.endpoint===played.endpoint?'exact-endpoint':
      board===positionKey(played.end)?'same-board':'other';
    const other=bestRepresentative(groupRoot,t.path,done.endpoint,board);
    const rank=rankPair(groupRoot,other,oldEdge);
    const publicRank=rankPair(groupRoot,publicRepresentative(groupRoot,t.path,done.endpoint,board,other),oldPublic);
    // A post-reveal live search is evidence only if its entire prefix occurred on the new actual play.
    const liveOwners=[...treeByOffset].filter(([i])=>i<=prefix(chosen,t.path)&&i<t.path.length);
    const follow=liveOwners.filter(([i])=>i>0).map(([i,tr])=>({offset:i,
      coverage:classifyReplyPath(tr,rules,states[i],t.path.slice(i))}));
    return {arm:t.arm,previousCause:t.previousCause,coverage,rank,publicRank,follow,actualPick,chosenPrefix:prefix(chosen,t.path),
      rootComplete:scoreReg(coverage),gameplayEquivalent:scoreReg(coverage)||coverage.status==='same-board-different-step-count'};
  });
  save(f,{key,game:c.game,step:c.step,seat:c.seat,build:version(),round:root.round,turn:root.turn,decisions,
    chosen,chosenLabels:played.labels,chosenEndpoint:played.endpoint,chosenBoard:positionKey(played.end),oldCoverage:oldRoot,
    selectedHistorical:equal(chosen,c.old),sameHistoricalEnd:played.endpoint===old.endpoint,sameHistoricalBoard:positionKey(played.end)===positionKey(old.end),targets});
  console.log(key,targets.map(x=>[x.arm,x.coverage.status,x.rank.status,x.actualPick]),'spent',decisions.at(-1).spentAfterMs.toFixed(1));
}

async function continuation(key,rep){
  const c=cases.get(key),g=read(join(out,'cases',key+'.json'));assert.equal(g.build,version());
  const f=join(out,'continuations',key+'-r'+rep+'.json');
  if(existsSync(f)){assert.equal(read(f).build,version());return;}
  const h=await history(c.game,rules),root=h.states[c.step],group=read(join(out,'protocol.json')).groups.find(x=>x.key===key);
  const reused=group.cases.find(row=>row.endpoint===g.chosenEndpoint);
  const src=reused?.historical.find(r=>r.rep===rep);
  // Identical exact endpoint admits exactly the same reference continuation.
  // Splice its post-action suffix behind the new actions so this replay also
  // verifies when the live core reached that endpoint via a different ordering.
  const frozen=read(join(original,'mcts-build.json'));
  const cores=src?null:await Promise.all([0,1].map(i=>{
    const n=i===c.seat?'macro-after':'macro-before';return freezeCore(original,n+'.wasm',frozen.builds[n].wasmSha256);
  }));
  const whole=[...h.replay.actions.slice(0,c.step),...g.chosen],nforced=whole.length;
  let s=walk(h,rules,c.step,g.chosen).end;
  const elapsed=[];
  if(src){
    const oldReplay=read(join(out,src.replay));
    for(const a of oldReplay.actions.slice(c.step+reused.path.length)){
      whole.push(a);s=checkedAdvance(rules,h.rolls,s,a);
    }
  }else while(s.phase!=='over'){
    let a={type:'next'};
    if(s.phase!=='round'){
      const d=uniformDecision(cores[s.actor],s,5000),prev=elapsed.at(-1);
      const share=prev&&prev.round===s.round&&prev.turn===s.turn&&prev.seat===s.actor;
      assert.equal(d.spentBeforeMs,share?prev.spentAfterMs:0);
      assert(d.allocatedMs<=d.remainingBeforeMs+.001);
      elapsed.push({seat:s.actor,round:s.round,turn:s.turn,elapsedMs:d.elapsedMs,spentBeforeMs:d.spentBeforeMs,spentAfterMs:d.spentAfterMs});
      a=d.action;
    }
    whole.push(a);s=checkedAdvance(rules,h.rolls,s,a);
  }
  assert.equal(s.phase,'over');
  const replay='replays/'+key+'-chosen-r'+rep+'.json';
  save(join(out,replay),{...h.replay,actions:whole});
  const archived=read(join(out,replay));
  let verify=newGame(archived.config);
  for(const [i,a] of archived.actions.entries()){
    if(i===c.step)assert.deepEqual(verify,root);
    if(i===nforced)assert.equal(exact(verify),g.chosenEndpoint);
    verify=checkedAdvance(rules,h.rolls,verify,a);
  }
  assert.deepEqual(verify,s);
  const scores=rules.scores(s),totals=scores.map(sum),margin=totals[c.seat]-totals[1-c.seat];
  const winner=totals[0]===totals[1]?s.order[0]:Number(totals[1]>totals[0]);
  if(src){assert.deepEqual(src.scores,scores);assert.equal(src.winner,winner);}
  save(f,{key,rep,build:version(),chosenEndpoint:g.chosenEndpoint,scores,totals,winner,margin,elapsed,
    archivedSuffix:src?.replay??null,replay,actions:whole.length,sha256:hash(readFileSync(join(out,replay)))});
  console.log(key,'chosen',rep,totals[c.seat]+'-'+totals[1-c.seat]);
}
async function queue(args,width) {
  const work=args.slice();
  async function lane(){while(work.length){
    const a=work.shift();
    await new Promise((done,fail)=>{
      const cp=spawn(process.execPath,[self,...a],{stdio:'inherit'});
      cp.once('error',fail);cp.once('exit',(code,sig)=>code===0?done():fail(Error(a.join('/')+' '+(sig??code))));
    });
  }}
  await Promise.all(Array.from({length:Math.max(1,Math.min(6,width))},lane));
}
const csv=(file,header,rows)=>writeFileSync(file,'\uFEFF'+[header,...rows].map(r=>r.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
function report(){
  const protocol=read(join(out,'protocol.json'));
  const groups=[],routes=[],scores=[],labels={target:'样本替代',old:'历史实走',chosen:'新版自由选'};
  const range=values=>[Math.min(...values),Math.max(...values)];
  function visitedEnds(tree){
    return new Set(tree.rows.filter(r=>r.complete&&r.trajectoryVisits>0).map(r=>r.exactEndpoint));
  }
  function addScores(g,label,arm,recs){
    for(const rec of recs) {
      assert.equal(hash(readFileSync(join(out,rec.replay))),rec.sha256);assert.deepEqual(rec.scores.map(sum),rec.totals);
      for(const [i,row] of rec.scores.entries())scores.push([g.game,g.step,label,arm,rec.rep,i===g.seat?'受检席':'对手',...row,rec.totals[i],rec.margin,rec.winner===i?'胜':'负',rec.replay]);
    }
  }
  for(const group of protocol.groups){
    const g=read(join(out,'cases',group.key+'.json'));assert.equal(g.build,version());
    const oldTree=read(join(review,'tree',g.key+'.json')),newTree=read(join(out,g.decisions[0].tree));
    const oldEnds=visitedEnds(oldTree),newEnds=visitedEnds(newTree);
    const results=[1,2].map(i=>read(join(out,'continuations',group.key+'-r'+i+'.json')));
    for(const res of results){assert.equal(res.build,version());assert.equal(res.chosenEndpoint,g.chosenEndpoint);}
    const historical=group.cases.find(c=>c.arm==='actual').historical;
    const tier=r=>r.margin===0?(r.winner===g.seat?.25:-.25):r.margin;
    const grades=results.map(tier),old=historical.map(tier);
    const targetGrades=group.cases.filter(c=>c.arm!=='actual').flatMap(c=>c.historical.map(tier));
    const targetMargins=group.cases.filter(c=>c.arm!=='actual').flatMap(c=>c.historical.map(r=>r.margin));
    const makeSummary=r=>({rep:r.rep,margin:r.margin,totals:r.totals,scores:r.scores,winner:r.winner,replay:r.replay,archivedSuffix:r.archivedSuffix??null});
    const strict=Math.min(...grades)>Math.max(...old),strictWorse=Math.max(...grades)<Math.min(...old);
    const s={game:g.game,step:g.step,seat:g.seat,key:g.key,chosenEndpoint:g.chosenEndpoint,chosen:g.chosen,labels:g.chosenLabels,
      choseOld:g.sameHistoricalEnd,sameOldBoard:g.sameHistoricalBoard,chosenAcrossTargets:g.targets.some(t=>t.actualPick!=='other'),
      strictlyHigherThanOld:strict,strictlyLowerThanOld:strictWorse,elapsed:g.decisions.at(-1).spentAfterMs,
      visitedCompleteEnds:{previous:oldEnds.size,current:newEnds.size,shared:[...oldEnds].filter(e=>newEnds.has(e)).length},
      chosenMarginRange:range(results.map(r=>r.margin)),oldMarginRange:range(historical.map(r=>r.margin)),targetMarginRange:range(targetMargins),
      chosenWins:results.filter(r=>r.winner===g.seat).length,chosenTies:results.filter(r=>r.margin===0).length,
      chosenLosses:results.filter(r=>r.winner!==g.seat).length,reachesBestTargetBoth:Math.min(...grades)>=Math.max(...targetGrades),
      reachesBestTargetOnce:Math.max(...grades)>=Math.max(...targetGrades),
      chosenResults:results.map(makeSummary),originalResults:historical.map(makeSummary)};
    addScores(g,labels.chosen,'chosen',results);addScores(g,labels.old,'actual',historical);
    for(const t of g.targets){
      const line=group.cases.find(x=>x.arm===t.arm);
      addScores(g,labels.target,t.arm,line.historical);
      const goal=line.historical.map(tier);
      const target=bestRepresentative(newTree,line.path,line.endpoint,line.board),oldLine=group.cases.find(a=>a.arm==='actual');
      const oldEdge=bestRepresentative(newTree,oldLine.path,oldLine.endpoint,oldLine.board);
      const publicTarget=publicRepresentative(newTree,line.path,line.endpoint,line.board,target);
      const publicOld=publicRepresentative(newTree,oldLine.path,oldLine.endpoint,oldLine.board,oldEdge);
      const paired=newTree.paired;
      const detailFor=row=>{
        if(!row)return null;
        const edge=row.rootEdge;
        return {edge,reference:edge===paired.referenceEdge,...paired.edges[edge]??{pairs:0,difference:0,standardError:null}};
      };
      const r={game:g.game,step:g.step,arm:t.arm,previousCause:t.previousCause,status:t.coverage.status,
        targetVisits:t.coverage.exactPathVisits||t.coverage.equivalentEndVisits||t.coverage.sameBoardVisits,
        maxPrefix:t.coverage.visitedPrefix,pathLength:t.coverage.length,rootComplete:t.rootComplete,gameplayEquivalent:t.gameplayEquivalent,
        rank:t.rank,publicRank:t.publicRank,rootPairs:{successful:paired.successful,referenceEdge:paired.referenceEdge,target:detailFor(publicTarget),historical:detailFor(publicOld)},
        actualPick:t.actualPick,postReveal:t.follow.map(v=>({offset:v.offset,status:v.coverage.status})),
        selectedAtLeastBothTargets:Math.min(...grades)>=Math.max(...goal),targetResults:line.historical.map(makeSummary)};
      routes.push(r);
    }
    groups.push(s);
  }
  const counts=fn=>routes.filter(fn).length;
  const stats={targets:routes.length,roots:groups.length,strictSeen:counts(x=>x.rootComplete),boardSeen:counts(x=>x.gameplayEquivalent),
    publicPlanOtherReveal:counts(x=>x.status.includes('other-observation')),rankBetter:counts(x=>x.rank.status==='target-higher'),
    rankComparable:counts(x=>['target-higher','target-lower','tied'].includes(x.rank.status)),
    publicRankComparable:counts(x=>['target-higher','target-lower','tied'].includes(x.publicRank.status)),
    publicRankBetter:counts(x=>x.publicRank.status==='target-higher'),
    pickedExact:counts(x=>x.actualPick==='exact-actions'),pickedState:counts(x=>['exact-actions','exact-endpoint'].includes(x.actualPick)),
    pickedBoard:counts(x=>x.actualPick!=='other'),rootsPickingKnown:groups.filter(x=>x.chosenAcrossTargets).length,
    rootsImproving:groups.filter(x=>x.strictlyHigherThanOld).length,rootsWorse:groups.filter(x=>x.strictlyLowerThanOld).length,
    selectedAtLeastBothTargets:counts(x=>x.selectedAtLeastBothTargets)};
  stats.byPreviousCause=Object.fromEntries([...new Set(routes.map(r=>r.previousCause))].map(cause=>{
    const group=routes.filter(r=>r.previousCause===cause);
    return [cause,{total:group.length,exactSeen:group.filter(r=>r.rootComplete).length,boardSeen:group.filter(r=>r.gameplayEquivalent).length,
      higher:group.filter(r=>r.rank.status==='target-higher').length,picked:group.filter(r=>r.actualPick!=='other').length}];
  }));
  stats.visitedCompleteEnds={previous:sum(groups.map(g=>g.visitedCompleteEnds.previous)),current:sum(groups.map(g=>g.visitedCompleteEnds.current)),
    shared:sum(groups.map(g=>g.visitedCompleteEnds.shared))};
  const third=groups.filter(g=>!g.chosenAcrossTargets&&!g.sameOldBoard);
  stats.third={roots:third.length,improving:third.filter(g=>g.strictlyHigherThanOld).length,worse:third.filter(g=>g.strictlyLowerThanOld).length,
    overlapping:third.filter(g=>!g.strictlyHigherThanOld&&!g.strictlyLowerThanOld).length,
    wins:sum(third.map(g=>g.chosenWins)),tiesBeforeInitiative:sum(third.map(g=>g.chosenTies)),losses:sum(third.map(g=>g.chosenLosses)),
    bestTargetBoth:third.filter(g=>g.reachesBestTargetBoth).length,bestTargetOnce:third.filter(g=>g.reachesBestTargetOnce).length};
  save(join(out,'summary.json'),{stats,groups,routes,build:version(),rules:protocol.rules,
    interpretation:'At the original full-action root strictSeen requires one continuous backed-up trajectory to the exact result on the archived observations. boardSeen also accepts the same gameplay state at a different step count. Pair ranks compare the first distinct edge inside the same searched node for two visited end states. The third-route outcome uses the same frozen downstream controllers as the historical sample, playing both continuations with a 5-second shared move budget. All relative returns are specific to these two repetitions.'});
  csv(join(out,'scores.csv'),['局','存档步','角色','路线','重复','席',...numbers,'总分','受检席净分','结果','重放'],scores);
  csv(join(out,'routes.csv'),['局','存档步','路线','原归因','覆盖','连续访问','已访问前缀','长度','较原路排序','目标估值','原路估值','根配对总数','目标对参考次数','原路对参考次数','参考边','实际选择','目标净分1/2','自由选择净分1/2','历史实走净分1/2'],routes.map(r=>{
    const g=groups.find(g=>g.game===r.game&&g.step===r.step);
    return [r.game,r.step,r.arm,r.previousCause,r.status,r.targetVisits,r.maxPrefix,r.pathLength,r.rank.status,r.rank.targetEstimate,r.rank.oldEstimate,
      r.rootPairs.successful,r.rootPairs.target?.reference?'参考':r.rootPairs.target?.pairs,r.rootPairs.historical?.reference?'参考':r.rootPairs.historical?.pairs,r.rootPairs.referenceEdge,r.actualPick,
      r.targetResults.map(s=>s.margin).join('/'),g.chosenResults.map(s=>s.margin).join('/'),g.originalResults.map(s=>s.margin).join('/')];
  }));
  const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const link=(f,title)=>'<a href="'+esc(f)+'">'+esc(title)+'</a>';
  const grid=(headers,rows)=>'<div class="wide"><table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  const names={'exact-actions-visited':'完整同序','exact-state-via-other-order':'同一完整末态','same-board-different-step-count':'同一棋盘、步数不同',
    'shared-graph-only':'仅共享后继','plan-visited-other-observation':'公开计划已走、观测不同','equivalent-plan-other-observation':'等效公开计划、观测不同',
    'same-board-plan-other-observation':'等效公开棋盘、观测不同','complete-line-unseen':'仅前缀','target-higher':'高于原路','target-lower':'低于原路',
    tied:'同值','target-unseen':'目标缺失','old-unseen':'原路缺失','both-unseen':'两条均缺失','not-comparable':'缺共同对比节点',
    'exact-actions':'同一动作串','exact-endpoint':'等效末态','same-board':'等效棋盘',other:'另一条走法'};
  let html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>14 条完整行动复测</title><style>body{max-width:80rem;margin:2rem auto;padding:0 1rem;color:#1b342e;font:16px/1.65 system-ui}table{border-collapse:collapse;margin:.6em 0}th,td{border:1px solid #c4d2cc;padding:.3em .6em;text-align:left}th{background:#edf4ef}.wide{overflow:auto}a{color:#196345}section{border-top:1px solid #bccac2;margin:1.4rem 0}summary{cursor:pointer}</style><h1>14 条完整行动的同牌骰复测</h1>';
  html+='<p>9 个分叉局面各交给新版搜索一次，连锁选择共享同一份 5 秒。覆盖按原牌骰上连续回传到整动终点计，同一棋盘而操作步数不同另记。比较取两条被搜到的路线首次分开的共同节点及当时真正用于选边的估值。多个样本可能来自同一局面，一次自由选择最多选中其中一个。</p>';
  html+=grid(['目标路线','连续搜到完整末态','含步数不同等效棋盘','能直接比较','估值高于原路','选中目标或等效棋盘','自由选改善局面'],[[stats.targets,stats.strictSeen,stats.boardSeen,stats.rankComparable,stats.rankBetter,stats.pickedBoard,stats.rootsImproving+'/'+stats.roots]]);
  html+='<p>自由选择如走第三条路，用原复盘的两席冻结引擎从该整动末态各按每动 5 秒续弈两次。相同完整末态可重放已验证的原续弈。两次结果都超过原路的最好结果，才记为改善。同分按官方顺位比较。这些终局值仅针对这副牌骰和这里的续弈样本。</p><p>'+link('scores.csv','全部双方七项分')+' · '+link('routes.csv','14 条比较 CSV')+' · '+link('summary.json','统计与得分')+' · '+link('protocol.json','样本与原续弈')+'</p>';
  html+='<h2>完整末态与自由选择的终局</h2><p>统计一次搜索中沿连续回传轨迹达到的整动末态，每个局面内按全部规则状态去重，含操作步数与观测结果。两版九根合计从 '+stats.visitedCompleteEnds.previous+' 个变为 '+stats.visitedCompleteEnds.current+' 个。轮末的零表示没有匹配原九颗骰子等观测的连续终点。该处已评估的公开行动计划另计。已知替代区间汇总该局面此前所有样本的两次净分，属于这些样本的范围。</p>';
  html+=grid(['局 / 步','末态 旧 → 新','两版都到过','自由选','原路净分范围','新版选择净分范围','已知替代净分范围','新版选择两次胜/负（平分次数）'],groups.map(g=>[
    g.game+' / '+g.step,g.visitedCompleteEnds.previous+' → '+g.visitedCompleteEnds.current,g.visitedCompleteEnds.shared,
    g.chosenAcrossTargets?'已知替代':g.sameOldBoard?'历史原路':'第三条走法',g.oldMarginRange.join(' 至 '),g.chosenMarginRange.join(' 至 '),g.targetMarginRange.join(' 至 '),
    g.chosenWins+' / '+g.chosenLosses+'（'+g.chosenTies+'）']));
  for(const g of groups){
    const rec=read(join(out,'cases',g.key+'.json')),sample=protocol.groups.find(s=>s.key===g.key);
    html+='<section><h2>第 '+g.game+' 局 · 存档第 '+g.step+' 步</h2><p>自由选择　'+g.labels.map(esc).join(' → ')+'。</p>';
    html+=grid(['样本','原归因','覆盖','访问次数','前缀/总长','相对原路估值','目标 / 原路','目标对参考配对 / 根总数','实际选择'],routes.filter(r=>r.game===g.game&&r.step===g.step)
      .map(r=>[r.arm,r.previousCause,names[r.status],r.targetVisits,r.maxPrefix+'/'+r.pathLength,names[r.rank.status],
        r.rank.targetEstimate===undefined?'':r.rank.targetEstimate.toFixed(2)+' / '+r.rank.oldEstimate.toFixed(2),
        (r.rootPairs.target?.reference?'参考':r.rootPairs.target?.pairs??'—')+' / '+r.rootPairs.successful,names[r.actualPick]]));
    for(const arm of [...sample.cases.map(a=>({...a,rows:a.historical})),{arm:'chosen',labels:g.labels,rows:g.chosenResults}]){
      html+='<details><summary>'+esc(arm.arm==='actual'?'历史实走':arm.arm==='chosen'?'新版自由选':arm.arm)+' · '+esc(arm.rows.map(r=>r.totals[g.seat]+'–'+r.totals[1-g.seat]).join(' / '))+'</summary><p>'+arm.labels.map(esc).join(' → ')+'</p>';
      html+=grid(['重复','席',...numbers,'总分','结果'],arm.rows.flatMap(r=>[g.seat,1-g.seat].map(i=>[r.rep,i===g.seat?'受检席':'对手',...r.scores[i],r.totals[i],r.winner===i?'胜':'负'])));
      html+='<p>'+arm.rows.map(r=>link(r.replay,'重放 '+r.rep)).join(' · ')+'</p></details>';
    }
    html+='<p>'+link('cases/'+g.key+'.json','原始搜索记录')+' · '+rec.decisions.filter(d=>d.tree).map((d,i)=>link(d.tree,'搜索树 '+(i+1))).join(' · ')+'</p></section>';
  }
  writeFileSync(join(out,'index.html'),html+'</html>\n');
  console.log(JSON.stringify(stats));
}
async function verify(){
  const protocol=read(join(out,'protocol.json')),summary=read(join(out,'summary.json'));
  assert.equal(protocol.groups.length,9);assert.equal(summary.routes.length,14);
  assert.equal(summary.build,version());assert.equal(metadata().rulesHash,protocol.rules);
  const allReplays=new Set(),audit={rootCount:0,trees:0,edges:0,actionsReplayed:0,continuationDecisions:0,maximumMoveMs:0,versions:{search:version(),rules:protocol.rules}};
  for(const g of protocol.groups){
    const h=await history(g.game,rules),root=h.states[g.step],c=read(join(out,'cases',g.key+'.json'));
    assert.equal(exact(root),g.root);assert.equal(c.build,version());assert.deepEqual(c.chosen,c.decisions.map(d=>d.action));
    const goal=walk(h,rules,g.step,c.chosen),chosenOnly=[1,2].map(i=>read(join(out,'continuations',g.key+'-r'+i+'.json')));
    assert.equal(goal.endpoint,c.chosenEndpoint);assert.equal(positionKey(goal.end),c.chosenBoard);
    let state=root;
    for(const [i,d] of c.decisions.entries()){
      assert(!ended(state,root));assert.equal(d.spentBeforeMs,c.decisions[i-1]?.spentAfterMs??0);
      assert(d.allocatedMs<=d.remainingBeforeMs+.001);assert(d.spentAfterMs<=protocol.budgetMs);
      audit.maximumMoveMs=Math.max(audit.maximumMoveMs,d.spentAfterMs);
      if(d.tree){
        const tree=read(join(out,d.tree)),totals=d.roots.map(()=>[0,0]),ends=[];
        const selected=tree.rows.find(r=>r.parent<0&&r.edge===tree.selectedRootEdge);
        assert.deepEqual(selected.path[0],d.action);assert.equal(selected.estimate,tree.rootEstimate);
        for(const [n,r] of tree.rows.entries()){
          assert(r.parent<n&&r.trajectoryVisits<=r.actualOutcomeVisits&&r.actualOutcomeVisits<=r.edgeVisits);
          const st=r.parent<0?state:ends[r.parent];
          if(r.parent<0){totals[r.group][0]+=r.edgeVisits;totals[r.group][1]+=r.sum;}
          else {assert.deepEqual(r.path,[...tree.rows[r.parent].path,...r.leg]);assert.equal(r.rootEdge,tree.rows[r.parent].rootEdge);}
          let e=st;for(const a of r.leg)e=checkedAdvance(rules,h.rolls,e,a);
          ends.push(e);
          assert.equal(ended(e,state),r.complete);if(r.complete){assert.equal(exact(e),r.exactEndpoint);assert.equal(positionKey(e),r.endpoint);}
          audit.edges++;
        }
        assert.deepEqual(totals,d.roots.map(r=>[r.visits,r.sum]));audit.trees++;
      }
      state=checkedAdvance(rules,h.rolls,state,d.action);
    }
    assert.equal(exact(state),c.chosenEndpoint);audit.rootCount++;
    for(const line of [...g.cases.map(v=>({path:v.path,rows:v.historical})),{path:c.chosen,rows:chosenOnly}]){
      for(const rec of line.rows) {
        assert(!allReplays.has(rec.replay));allReplays.add(rec.replay);
        const data=readFileSync(join(out,rec.replay));assert.equal(hash(data),rec.sha256);
        const replay=JSON.parse(data),expectedPrefix=[...h.replay.actions.slice(0,g.step),...line.path];
        assert.deepEqual(replay.config,h.replay.config);assert.deepEqual(replay.actions.slice(0,expectedPrefix.length),expectedPrefix);
        let s=newGame(replay.config),di=0,prev;
        for(const [i,a] of replay.actions.entries()){
          if(i===g.step)assert.equal(exact(s),g.root);
          if(i>=expectedPrefix.length&&rec.elapsed&&!rec.archivedSuffix&&s.phase!=='round'){
            const d=rec.elapsed[di++];assert.deepEqual([d.seat,d.round,d.turn],[s.actor,s.round,s.turn]);
            const same=prev&&d.round===prev.round&&d.turn===prev.turn&&d.seat===prev.seat;
            assert.equal(d.spentBeforeMs,same?prev.spentAfterMs:0);
            assert(d.spentAfterMs<=protocol.budgetMs+1);audit.maximumMoveMs=Math.max(audit.maximumMoveMs,d.spentAfterMs);
            prev=d;audit.continuationDecisions++;
          }
          s=checkedAdvance(rules,h.rolls,s,a);audit.actionsReplayed++;
        }
        if(rec.elapsed&&!rec.archivedSuffix)assert.equal(di,rec.elapsed.length);
        assert.equal(s.phase,'over');const scores=rules.scores(s),totals=scores.map(sum);
        assert.deepEqual(scores,rec.scores);assert.deepEqual(totals,rec.totals);
        assert.equal(rec.margin,totals[g.seat]-totals[1-g.seat]);
        assert.equal(rec.winner,totals[0]===totals[1]?s.order[0]:Number(totals[1]>totals[0]));
      }
    }
  }
  assert.equal(allReplays.size,64);
  save(join(out,'validation.json'),{verified:true,...audit,targets:summary.stats.targets,replays:allReplays.size,
    checked:['Source prefix, archived decks and every round-boundary dice/RNG','All complete chosen and candidate actions and both terminal score vectors',
      'Every traced action edge, exact endpoint, visit and root reward total','Shared budgets, terminal winner and SHA256 for all 64 replays']});
  console.log('validated',audit);
}
if(mode==='prepare')await prepare();
else if(mode==='search')await search(process.argv[3]);
else if(mode==='search-all') {
  await prepare();await queue([...cases.keys()].map(k=>['search',k]),Number(process.argv[3]??3));
} else if(mode==='continue')await continuation(process.argv[3],Number(process.argv[4]));
else if(mode==='continue-all'){
  await queue([1,2].flatMap(rep=>[...cases.keys()].map(k=>['continue',k,String(rep)])),Number(process.argv[3]??4));
  report();await verify();
} else if(mode==='report')report();
else if(mode==='verify')await verify();
else throw Error(mode);
