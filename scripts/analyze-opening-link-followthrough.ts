// Saved matches only. C++ is the only transition/scoring implementation.
// No choose(), op3/op6, rollout, training or new game sampling is invoked.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import type {Game,Action} from '../src/game/types.ts';
const source=resolve(process.argv[2]??'outputs/opening-link-match-20261117-10s');
const out=resolve(process.argv[3]??'outputs/opening-link-followthrough-20261118');mkdirSync(out,{recursive:true});
assert.ok(!existsSync(join(out,'manifest.json')),'Preserve a sealed diagnostic');
const sha=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex');
const protocol=JSON.parse(read(join(source,'protocol.json'),'utf8'));
const inputManifest=JSON.parse(read(join(source,'manifest.json'),'utf8'));
for(const f of inputManifest.files)assert.equal(sha(read(join(source,f.path))),f.sha256,'Input archive changed: '+f.path);
const core=await instantiateCore(read(join(source,'cores/old.wasm')));
const sum=(x:number[])=>x.reduce((a,b)=>a+b,0),mean=(x:number[])=>x.length?sum(x)/x.length:null;
const resourceKeys=['food','iron','pearl','coin','seal'] as const;
const stageKeys=['setup','round1DiceEnd','round2Start','round2DiceEnd','round3Start','final'];
const role=(actor:number,seat:number)=>actor===seat?'new':'old';
const files:any[]=[];const archive=(path:string)=>files.push({path,sha256:sha(read(path))});
const games:any[]=[],pieces:any[]=[],macros:any[]=[],searches:any[]=[],scoreRows:any[]=[];
let replayedActions=0,scoreQueries=0;
const scores=(s:Game)=>{scoreQueries++;return core.scores(s);};
const publicPlayer=(s:Game,actor:number)=>{const p=s.players[actor];return {resources:resourceKeys.map(k=>p[k]),point:p.point,influence:p.influence,card:p.card.id,lanterns:p.lanterns.length,people:[p.courtiers.length,p.warriors.length,p.gardeners.length],floors:p.courtiers.reduce((s,c)=>s+c.floor,0),inside:p.courtiers.filter(c=>c.floor>0).length,courtFloors:p.courtiers.map(c=>c.floor),gardenIndices:p.gardeners,warriorIndices:p.warriors};};
function ownPieceScore(s:Game,actor:number,kind:string,index:number,full?:number[][]){
 const other=structuredClone(s),p=other.players[actor];
 if(kind==='courtier')p.courtiers.splice(index,1);else if(kind==='warrior')p.warriors.splice(index,1);else p.gardeners.splice(index,1);
 const component=kind==='courtier'?4:kind==='warrior'?5:6;
 // Score-only removal: no alternative continuation or causal value is claimed.
 return (full??scores(s))[actor][component]-scores(other)[actor][component];
}
for(const task of protocol.matchups){
 const path=join(source,'games',`game-${task.game}.json`),replayPath=join(source,'replays',`game-${task.game}.json`);archive(path);archive(replayPath);
 const saved=JSON.parse(read(path,'utf8')),replay=JSON.parse(read(replayPath,'utf8'));assert.deepEqual(saved.replay,replay);
 let state=newGame(replay.config);const stages:any={},born:any[][]=[[],[]];let setupCaptured=false,macro:any=null;
 const gameMacros:any[]=[],gamePieces:any[]=[],drafts:any[]=[];
 const capture=(key:string,s:Game)=>{assert.ok(!stages[key]);const sc=scores(s);stages[key]={step:s.steps,round:s.round,phase:s.phase,scores:sc,totals:sc.map(sum),players:[0,1].map(actor=>publicPlayer(s,actor))};
  for(const p of born.flat()){const player=s.players[p.actor],available=p.kind==='courtier'?player.courtiers.length:p.kind==='warrior'?player.warriors.length:player.gardeners.length;if(p.index<available){p.stages[key]={ownComponentScore:ownPieceScore(s,p.actor,p.kind,p.index,sc),floor:p.kind==='courtier'?player.courtiers[p.index].floor:null};}}
 };
 for(let step=0;step<replay.actions.length;step++){
  const action:Action=replay.actions[step];
  if(!setupCaptured&&state.phase==='turn'){capture('setup',state);setupCaptured=true;}
  if(action.type==='draft')drafts.push({actor:state.actor,controller:role(state.actor,task.newSeat),step,card:state.starts[action.index]});
  if(!macro&&state.phase==='turn')macro={game:task.game,seed:task.seed,actor:state.actor,controller:role(state.actor,task.newSeat),round:state.round,turn:state.turn,startStep:step,before:publicPlayer(state,state.actor),scoresBefore:scores(state)[state.actor],actions:[],labels:[],gain:[0,0,0,0,0],spend:[0,0,0,0,0],events:[]};
  const before=macro?publicPlayer(state,macro.actor):null;
  const actor=state.actor,next=core.advance(state,action);replayedActions++;
  const label=formatAction(state,action).label;
  for(const [kind,key]of [['courtier','courtiers'],['warrior','warriors'],['gardener','gardeners']] as const){
   const beforePieces=state.players[actor][key],afterPieces=next.players[actor][key];
   assert.ok(afterPieces.length>=beforePieces.length);
   for(let i=beforePieces.length;i<afterPieces.length;i++){
    const p:any={game:task.game,seed:task.seed,actor,controller:role(actor,task.newSeat),kind,index:i,bornStep:step,bornRound:state.round,bornInDice:!!macro,bornTurn:state.turn,bornLabel:label,location:kind==='courtier'?'gate':kind==='warrior'?state.yards[(afterPieces as number[])[i]]:state.gardens[(afterPieces as number[])[i]],promotions:[],stages:{}};
    born[actor].push(p);gamePieces.push(p);if(macro)macro.events.push({kind:'deploy',pieceKind:kind,index:i,step});
   }
  }
  if(action.type==='climb'){
   const p=born[actor].find(p=>p.kind==='courtier'&&p.index===action.courtier);assert.ok(p);
   const event={step,round:state.round,turn:state.turn,inDice:!!macro,fromFloor:state.players[actor].courtiers[action.courtier].floor,toFloor:next.players[actor].courtiers[action.courtier].floor,label};p.promotions.push(event);
   if(macro)macro.events.push({kind:'promote',pieceKind:'courtier',index:p.index,...event});
  }
  if(macro){
   macro.actions.push(action);macro.labels.push(label);const after=publicPlayer(next,macro.actor);
   resourceKeys.forEach((_,i)=>{const delta=after.resources[i]-before!.resources[i];macro.gain[i]+=Math.max(0,delta);macro.spend[i]+=Math.max(0,-delta);});
   if(next.turn!==macro.turn||next.round!==macro.round||next.phase==='round'||next.phase==='over'){
    macro.after=after;macro.endStep=step+1;macro.scoresAfter=scores(next)[macro.actor];macro.projectedScoreDelta=sum(macro.scoresAfter)-sum(macro.scoresBefore);
    macro.main=macro.events.length>0;macro.gateOnly=macro.events.length>0&&macro.events.every((e:any)=>e.kind==='deploy'&&e.pieceKind==='courtier');
    macro.newPeople=after.people.map((x,i)=>x-macro.before.people[i]);macro.promotedLevels=after.floors-macro.before.floors;
    const original=saved.macros[gameMacros.length];assert.equal(macro.main,original.main);macro.resource=original.resource;macro.category=original.category;
    gameMacros.push(macro);macros.push(macro);macro=null;
   }
  }
  if(state.round===1&&next.round===1&&next.phase==='round'&&!stages.round1DiceEnd)capture('round1DiceEnd',next);
  if(state.round===1&&next.round===2)capture('round2Start',next);
  if(state.round===2&&next.round===2&&next.phase==='round'&&!stages.round2DiceEnd)capture('round2DiceEnd',next);
  if(state.round===2&&next.round===3)capture('round3Start',next);
  state=next;
 }
 capture('final',state);assert.equal(state.phase,'over');assert.deepEqual(stages.final.scores,saved.scores);assert.equal(gameMacros.length,18);
 for(const key of stageKeys)assert.ok(stages[key],key);
 for(const p of gamePieces){
  const final=p.stages.final;p.finalOwnComponentScore=final.ownComponentScore;p.finalFloor=final.floor;
  p.promotedLater=p.promotions.some((e:any)=>e.round>p.bornRound);p.neverPromoted=p.kind==='courtier'&&p.promotions.length===0;
  p.zeroFinalOwnComponentScore=p.finalOwnComponentScore===0;
  if(p.kind==='courtier'){const base=structuredClone(state);base.players[p.actor].courtiers[p.index].floor=0;p.finalScoreAboveGate=saved.scores[p.actor][4]-scores(base)[p.actor][4];}
  pieces.push(p);
 }
 for(const actor of [0,1])for(const [kind,component]of [['courtier',4],['warrior',5],['gardener',6]] as const)assert.equal(gamePieces.filter(p=>p.actor===actor&&p.kind===kind).reduce((s,p)=>s+p.finalOwnComponentScore,0),saved.scores[actor][component]);
 for(const d of saved.decisions.filter((d:any)=>d.search==='v2'&&d.diagnostics.root>=0&&d.candidates.length)){
  const t=d.diagnostics,chosen=d.candidates[t.chosen],protectedNow=!!(t.activeDice&&!t.mainDone&&t.certificates);
  const visited=d.candidates.filter((c:any)=>c.visits>0),allowed=visited.filter((c:any)=>!protectedNow||c.certified);
  const conditional=(c:any)=>c.linkedVisits[d.actor]?c.linkedProfit[d.actor]/c.linkedVisits[d.actor]:c.mean;
  const best=(cs:any[],f:(c:any)=>number)=>cs.length?cs.reduce((a,b)=>f(a)>f(b)?a:b):null;
  const bestAll=best(visited,(c:any)=>c.mean),bestAllowed=best(allowed,(c:any)=>c.mean),full=allowed.filter((c:any)=>c.linkedVisits[d.actor]===c.visits),bestFull=best(full,conditional),bestAllowedConditional=best(allowed,conditional);
  const rootMacro=gameMacros.find(m=>m.startStep===d.step),kind=d.phase==='draft'?'draft':rootMacro?'diceStart':t.activeDice&&!t.mainDone?'beforeMain':'afterMainOrSettlement';
  const higherAllowed=allowed.filter((c:any)=>c.mean>chosen.mean+1e-9);
  const row={game:task.game,seed:task.seed,actor:d.actor,step:d.step,kind,round:d.round,turn:d.turn,chosenIndex:t.chosen,chosenAction:d.action,chosenMean:chosen.mean,chosenConditional:conditional(chosen),chosenVisits:chosen.visits,chosenLink:t.chosenLinkRate,chosenFullRate:t.chosenFullLinkRate,
   rootSimulations:t.simulations,reused:t.reused,visitedEdges:visited.length,minVisits:visited.length?Math.min(...visited.map((c:any)=>c.visits)):null,maxVisits:visited.length?Math.max(...visited.map((c:any)=>c.visits)):null,fullyLinkedEdges:full.length,protectedNow,
   bestAllMean:bestAll?.mean??null,bestAllowedMean:bestAllowed?.mean??null,bestAllowedAction:bestAllowed?.path[0]??null,
   gainIfUnconstrained:bestAll?bestAll.mean-chosen.mean:0,gainWithinCertificatePool:bestAllowed?bestAllowed.mean-chosen.mean:0,
   higherMeanAllowedCount:higherAllowed.length,higherMeanAllowedRejectedByFull:higherAllowed.filter((c:any)=>full.length&&c.linkedVisits[d.actor]!==c.visits).length,
   bestFullConditional:bestFull?conditional(bestFull):null,chosenIsBestConditionalAmongFull:!bestFull||conditional(chosen)>=conditional(bestFull)-1e-9,
   bestAllowedConditional:bestAllowedConditional?conditional(bestAllowedConditional):null,gainConditionalWithinCertificatePool:bestAllowedConditional?conditional(bestAllowedConditional)-conditional(chosen):0,
   actualFinalDiff:saved.totals[d.actor]-saved.totals[1-d.actor],fallbackReason:t.fallbackReason,candidates:visited.map((c:any)=>({index:c.index,visits:c.visits,mean:c.mean,conditional:conditional(c),link:c.linkSum[d.actor]/c.visits,fullRate:c.linkedVisits[d.actor]/c.visits,certified:c.certified,path:c.path}))};
  searches.push(row);
 }
 const players=[0,1].map(actor=>({actor,controller:role(actor,task.newSeat),stages:Object.fromEntries(stageKeys.map(k=>[k,{scores:stages[k].scores[actor],total:stages[k].totals[actor],...stages[k].players[actor]}])),rounds:[1,2,3].map(round=>{const ms=gameMacros.filter(m=>m.actor===actor&&m.round===round);return {round,main:ms.filter(m=>m.main).length,resource:ms.filter(m=>m.resource).length,newPeople:[0,1,2].map(i=>ms.reduce((s,m)=>s+m.newPeople[i],0)),promotedLevels:ms.reduce((s,m)=>s+m.promotedLevels,0),gateOnly:ms.filter(m=>m.gateOnly).length,gain:resourceKeys.map((_,i)=>ms.reduce((s,m)=>s+m.gain[i],0)),spend:resourceKeys.map((_,i)=>ms.reduce((s,m)=>s+m.spend[i],0))};})}));
 for(const p of players)for(const key of stageKeys)scoreRows.push({game:task.game,seed:task.seed,controller:p.controller,actor:p.actor,stage:key,...p.stages[key]});
 games.push({...task,totals:saved.totals,winnerController:saved.winnerController,drafts,stages,players,macros:gameMacros,pieces:gamePieces,sourceRecord:path,sourceReplay:replayPath});
}
const summaries=['new','old'].map(controller=>{
 const mine=games.flatMap(g=>g.players.filter((p:any)=>p.controller===controller));const ps=pieces.filter(p=>p.controller===controller);
 return {controller,games:mine.length,stages:stageKeys.map(stage=>({stage,meanScores:protocol.scoreLabels.map((_:any,i:number)=>mean(mine.map(p=>p.stages[stage].scores[i]))),meanTotal:mean(mine.map(p=>p.stages[stage].total)),meanResources:resourceKeys.map((_,i)=>mean(mine.map(p=>p.stages[stage].resources[i]))),meanPeople:[0,1,2].map(i=>mean(mine.map(p=>p.stages[stage].people[i]))),meanInside:mean(mine.map(p=>p.stages[stage].inside)),meanFloors:mean(mine.map(p=>p.stages[stage].floors)),meanLanterns:mean(mine.map(p=>p.stages[stage].lanterns))})),
  rounds:[1,2,3].map(round=>({round,main:mine.reduce((s,p)=>s+p.rounds[round-1].main,0),resource:mine.reduce((s,p)=>s+p.rounds[round-1].resource,0),gateOnly:mine.reduce((s,p)=>s+p.rounds[round-1].gateOnly,0),newPeople:[0,1,2].map(i=>mine.reduce((s,p)=>s+p.rounds[round-1].newPeople[i],0)),promotedLevels:mine.reduce((s,p)=>s+p.rounds[round-1].promotedLevels,0)})),
  cohorts:[1,2,3].flatMap(bornRound=>['courtier','warrior','gardener'].map(kind=>{const cohort=ps.filter(p=>p.bornRound===bornRound&&p.kind===kind);return {bornRound,kind,pieces:cohort.length,meanFinalOwnComponentScore:mean(cohort.map(p=>p.finalOwnComponentScore)),finalOwnComponentScore:sum(cohort.map(p=>p.finalOwnComponentScore)),neverPromoted:cohort.filter(p=>p.neverPromoted).length,promotedLater:cohort.filter(p=>p.promotedLater).length,zeroFinalOwnComponentScore:cohort.filter(p=>p.zeroFinalOwnComponentScore).length,finalFloors:kind==='courtier'?[0,1,2,3].map(f=>cohort.filter(p=>p.finalFloor===f).length):null};}))};
});
const pairedGames=games.map(g=>{const a=g.players.find((p:any)=>p.controller==='new'),b=g.players.find((p:any)=>p.controller==='old');return {game:g.game,seed:g.seed,firstRoundMainDifference:a.rounds[0].main-b.rounds[0].main,stageDiffs:stageKeys.map(k=>a.stages[k].total-b.stages[k].total),finalDifference:a.stages.final.total-b.stages.final.total};});
const groups=[-3,-2,-1,0,1,2,3].map(delta=>{const gs=pairedGames.filter(g=>g.firstRoundMainDifference===delta);return {mainDifference:delta,games:gs.length,meanFinalDifference:mean(gs.map(g=>g.finalDifference))};}).filter(g=>g.games);
const searchSummary=['draft','diceStart','beforeMain','afterMainOrSettlement'].map(kind=>{const rs=searches.filter(r=>r.kind===kind),sampled=rs.filter(r=>r.chosenVisits>0);return {kind,queries:rs.length,unsampledChosen:rs.length-sampled.length,meanSimulations:mean(rs.map(r=>r.rootSimulations)),meanVisitedEdges:mean(rs.map(r=>r.visitedEdges)),meanChosenVisits:mean(rs.map(r=>r.chosenVisits)),meanVisitRange:mean(rs.filter(r=>r.visitedEdges>0).map(r=>r.maxVisits-r.minVisits)),visitRangeAtMostOne:rs.filter(r=>r.visitedEdges>1&&r.maxVisits-r.minVisits<=1).length,higherMeanWithinAllowed:sampled.filter(r=>r.gainWithinCertificatePool>1e-9).length,meanForgoneMeanWithinAllowed:mean(sampled.map(r=>r.gainWithinCertificatePool)),higherConditionalWithinAllowed:sampled.filter(r=>r.gainConditionalWithinCertificatePool>1e-9).length,meanForgoneConditionalWithinAllowed:mean(sampled.map(r=>r.gainConditionalWithinCertificatePool)),allHigherAllowedRejectedByFull:rs.filter(r=>r.higherMeanAllowedCount>0&&r.higherMeanAllowedCount===r.higherMeanAllowedRejectedByFull).length,chosenNotBestConditionalFull:rs.filter(r=>!r.chosenIsBestConditionalAmongFull).length,meanPredictionError:mean(sampled.map(r=>r.chosenConditional-r.actualFinalDiff))};});
const analysis={scope:'Offline replay and saved candidate-log inspection only; 50 old complete games, zero AI searches, zero new sampled games, zero training.',source,out,scoreLabels:protocol.scoreLabels,stageKeys,resourceKeys,summaries,groups,searchSummary,
 leadChanges:{positiveRound2StartThenLose:pairedGames.filter(g=>g.stageDiffs[2]>0&&g.finalDifference<0).length,positiveRound2Start:pairedGames.filter(g=>g.stageDiffs[2]>0).length,negativeRound2StartThenWin:pairedGames.filter(g=>g.stageDiffs[2]<0&&g.finalDifference>0).length},
 limitations:['Current-position scores at nonterminal checkpoints are projections, not locked-in future value.','Head-to-head archives identify associations and score-component accounting, not causal effects of an alternative action.','Piece removal queries use C++ score-only evaluation; courtier own-component attribution excludes warrior synergy to keep components additive.','Cohort scores at terminal measure final own-component contribution, not immediate card/resource rewards or lifetime return.','Candidate means use unequal, policy-dependent samples; a higher saved mean is not evidence that the alternative would actually improve play.'],
 audit:{inputManifestFilesChecked:inputManifest.files.length,games:games.length,replayedActions,scoreQueries,scoreRows:scoreRows.length,terminalScoreRows:100,zeroNewAiSearches:true,defaultUnchanged:sha(read('native/white_castle.cpp'))===protocol.productionSourceSha256&&sha(read('src/game/wasm/white-castle.wasm'))===protocol.productionWasmSha256},games,pairedGames,pieces,macros,searches};
write(join(out,'analysis.json'),JSON.stringify(analysis));
const csv=(name:string,header:string[],rows:any[][])=>write(join(out,name),'\ufeff'+[header,...rows].map(row=>row.map(x=>'"'+String(x??'').replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
csv('stage-score-components.csv',['game','seed','version','seat','stage',...protocol.scoreLabels,'total'],scoreRows.map(r=>[r.game,r.seed,r.controller,r.actor,r.stage,...r.scores,r.total]));
csv('terminal-score-components.csv',['game','seed','version','seat',...protocol.scoreLabels,'total'],scoreRows.filter(r=>r.stage==='final').map(r=>[r.game,r.seed,r.controller,r.actor,...r.scores,r.total]));
csv('piece-followthrough.csv',['game','seed','version','seat','kind','index','bornRound','bornInDice','finalOwnComponentScore','finalFloor','promotedLater','neverPromoted','promotionRounds'],pieces.map(p=>[p.game,p.seed,p.controller,p.actor,p.kind,p.index,p.bornRound,p.bornInDice,p.finalOwnComponentScore,p.finalFloor,p.promotedLater,p.neverPromoted,p.promotions.map((x:any)=>x.round).join('/')]));
csv('macro-followthrough.csv',['game','seed','version','seat','round','turn','category','gateOnly','newCourtiers','newWarriors','newGardeners','promotedLevels','projectedScoreDelta','labels'],macros.map(m=>[m.game,m.seed,m.controller,m.actor,m.round,m.turn,m.category,m.gateOnly,...m.newPeople,m.promotedLevels,m.projectedScoreDelta,m.labels.join(' → ')]));
write(join(out,'input-manifest.json'),JSON.stringify({sourceManifestSha256:sha(read(join(source,'manifest.json'))),files},null,2));
console.log(JSON.stringify({audit:analysis.audit,summaries,groups,searchSummary,leadChanges:analysis.leadChanges},null,2));
