import assert from 'node:assert/strict';
import {isDeepStrictEqual as same} from 'node:util';
import {exactPositionKey,positionKey} from './audit-mcts-resource-traces.mjs';

function prefix(a,b) {
  let k=0;
  while(k<a.length&&k<b.length&&same(a[k],b[k]))k++;
  return k;
}
function example(rows) {
  if(!rows.length)return null;
  const row=rows.reduce((a,b)=>b.trajectoryVisits>a.trajectoryVisits||
    (b.trajectoryVisits===a.trajectoryVisits&&b.edgeVisits>a.edgeVisits)?b:a);
  return {rootEdge:row.rootEdge,edge:row.edge,rootEstimate:row.rootEstimate,estimate:row.estimate,rootSelection:row.parent===-1,
    edgeVisits:row.edgeVisits,actualOutcomeVisits:row.actualOutcomeVisits,trajectoryVisits:row.trajectoryVisits,path:row.path};
}
/**
 * Classify a target complete action on the actual archived deck and dice.
 * An unexpanded shared continuation or an opaque terminal rollout is not
 * evidence that this entire action was compared as a root decision.
 */
export function classifyReplyPath(tree,rules,state,path) {
  const group=tree.archivedGroups.find(r=>same(r.action,path[0]));
  assert(group,'Missing archived legal first action');
  const result={verified:tree.verified,firstActionVisits:group.visits,firstActionRawMean:group.visits?group.sum/group.visits:null,
    selectedFirst:same(tree.archivedAction,path[0]),length:path.length};
  if(!tree.verified)return {...result,status:'original-root-only',diagnosticMismatches:tree.unmatched};
  let target=state;
  for(const action of path){
    assert(rules.actions(target).some(a=>same(a,action)),'Illegal target action');
    target=rules.advance(target,action);
  }
  assert(target.round!==state.round||target.turn!==state.turn||target.actor!==state.actor||['over','round'].includes(target.phase),'The target must finish the die');
  const exactKey=exactPositionKey(target),withoutSteps=positionKey(target);
  const all=tree.rows.filter(row=>row.complete);
  // More than one edge can enter the same transposition. Only the trail count
  // testifies to a continuous backed-up observation sequence from this root.
  const ordered=all.filter(r=>r.trajectoryVisits>0&&same(r.path,path));
  const equivalent=all.filter(r=>r.trajectoryVisits>0&&r.exactEndpoint===exactKey);
  const reordered=all.filter(r=>r.trajectoryVisits>0&&r.endpoint===withoutSteps);
  // Some branches can be composed from a shared public node even though the
  // complete trajectory was never visited end-to-end in one simulation.
  const graphOnly=all.filter(r=>r.actualOutcomeVisits>0&&r.exactEndpoint===exactKey);
  const sameBeforeObservation=all.filter(r=>r.parent===-1&&r.edgeVisits>0&&same(r.path,path));
  // A public edge stops at the first reveal. If that reveal itself finishes
  // the move, an evaluated equivalent edge did compare the complete player
  // plan even when it sampled different next-round dice or a different card.
  const otherObservedEquivalent=all.filter(r=>r.parent===-1&&r.edgeVisits>0&&r.boundary===2&&r.exactEndpoint===exactKey);
  const otherObservedBoard=all.filter(r=>r.parent===-1&&r.edgeVisits>0&&r.boundary===2&&r.endpoint===withoutSteps);
  const firsts=tree.rows.filter(row=>row.parent===-1&&same(row.path[0],path[0])&&row.edgeVisits>0);
  const byPrefix=(a,b)=>prefix(b.path,path)-prefix(a.path,path)||b.edgeVisits-a.edgeVisits;
  firsts.sort(byPrefix);
  const visitedPrefix=tree.rows.reduce((max,row)=>{
    if(row.trajectoryVisits>0 || (row.parent===-1 && row.edgeVisits>0))
      return Math.max(max,prefix(row.path,path));
    return max;
  },0);
  const status=ordered.length?'exact-actions-visited':equivalent.length?'exact-state-via-other-order':
    reordered.length?'same-board-different-step-count':graphOnly.length?'shared-graph-only':
    sameBeforeObservation.length?'plan-visited-other-observation':
    otherObservedEquivalent.length?'equivalent-plan-other-observation':
    otherObservedBoard.length?'same-board-plan-other-observation':'complete-line-unseen';
  const totalVisits=rows=>rows.reduce((n,r)=>n+r.trajectoryVisits,0);
  const chosen=tree.rows.find(r=>r.parent===-1&&r.edge===tree.selectedRootEdge);
  assert(chosen);
  return {...result,status,exactEndpoint:exactKey,endpoint:withoutSteps,visitedPrefix,
    exactPathVisits:totalVisits(ordered),equivalentEndVisits:totalVisits(equivalent),
    sameBoardVisits:totalVisits(reordered),chosenRoot:example([chosen]),
    chosenRootValue:chosen.estimate,sameFirstBestPrefix:example(firsts.slice(0,1)),exactPath:example(ordered),
    equivalentEnd:example(equivalent),sameBoard:example(reordered),sharedGraph:example(graphOnly),
    otherObservation:example(sameBeforeObservation),equivalentPlanOtherObservation:example(otherObservedEquivalent),
    sameBoardPlanOtherObservation:example(otherObservedBoard)};
}

/** Locate the live search that supplied the first differing cached choice.
 * An exact root action can include several already committed reward choices.
 * A reveal can instead give control to another search using the same die budget.
 * getTree(step) returns the validated evidence for this game's search at step.
 */
export function attributeReplyPath(game,ref,rootState,move,actualPath,alternativePath,getTree) {
  const rootStep=move.firstStep,dieRoot=classifyReplyPath(getTree(rootStep),ref,rootState,alternativePath);
  const common=prefix(actualPath,alternativePath);
  if(common===actualPath.length&&common===alternativePath.length)return {dieRoot,actual:true};
  assert.ok(common<actualPath.length&&common<alternativePath.length);
  const differ=rootStep+common,decisions=game.decisions.filter(d=>d.step>=rootStep&&d.step<=differ);
  const at=decisions.at(-1);assert.equal(at.step,differ);
  const output={dieRoot,firstDifferingStep:differ,commonActions:common,actualChoice:actualPath[common],
    alternativeChoice:alternativePath[common],liveCacheHit:at.cacheHit,liveIterations:at.iterations,liveFallback:at.fallback};
  if(at.cacheHit===2)return {...output,decisionStatus:'only-one-action-in-search-menu'};
  if(at.fallback)return {...output,decisionStatus:'one-step-fallback'};
  const owner=decisions.slice().reverse().find(d=>d.iterations>0);
  if(!owner)return {...output,decisionStatus:'insufficient-search-evidence'};
  const dt=getTree(owner.step);
  if(!dt)return {...output,decisionStatus:'missing-owner',ownerStep:owner.step};
  if(at.cacheHit===1&&dt.verified){
    const chosen=dt.rows.find(r=>r.parent===-1&&r.edge===dt.selectedRootEdge);
    assert.ok(chosen);
    assert.ok(chosen.path.length>differ-owner.step);
    assert.deepEqual(chosen.path.slice(0,differ-owner.step+1),actualPath.slice(owner.step-rootStep,common+1));
  }
  const offset=owner.step-rootStep;
  let s=rootState;
  for(const a of actualPath.slice(0,offset))s=ref.advance(s,a);
  return {...output,ownerStep:owner.step,decisionStatus:at.cacheHit===1?'cached-public-plan':'new-search',
    owner:owner.step===rootStep?dieRoot:classifyReplyPath(dt,ref,s,alternativePath.slice(offset))};
}
