// Analyze fixed existing records before controlled continuation probes. No live search.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {instantiateCore,Codec} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {offlineValue} from './uct-value-offline.ts';
import {layerParts,layerBoundary} from './opening-layer-abi.ts';
import type {Game,Action} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/opening-layer-diagnostic-20261115'),sourceRoot=resolve('outputs/mcts-optimized-vs-yesterday-20261113-10s/match');
assert.ok(!existsSync(join(root,'bank.json')),'Preserve completed bank');for(const d of ['replays','roots','records'])mkdirSync(join(root,d),{recursive:true});
const sha=(x:any)=>createHash('sha256').update(x).digest('hex');
const source=JSON.parse(read('outputs/opening-resources-20261114/analysis.json','utf8')),build=JSON.parse(read(join(root,'build.json'),'utf8'));
const db=new DatabaseSync(join(sourceRoot,'run.sqlite3'),{readOnly:true});
const games=source.games.map((g:any)=>{const row=db.prepare('SELECT payload FROM games WHERE game=?').get(g.game);assert.ok(row);const raw=row.payload as Uint8Array;
 return {expected:g,full:JSON.parse(inflateSync(raw).toString()),sha256:sha(raw)};});db.close();
const protocol={id:'opening-layer-offline-v1',newCompleteGames:0,newTrainingRuns:0,scope:'All60 first-round macro roots from the fixed existing ten-game bank; detailed resource analysis includes all19 such decisions.',
 sourceRoot,gameHashes:games.map((g:any)=>({game:g.full.game,seed:g.full.seed,sha256:g.sha256})),build,
 recordedAnalysis:'Replay every boundary1 complete candidate using its archived controller C++ core. Reject invalid/chance/mismatched paths explicitly; do not complete reveal/frontier candidates.',
 probes:{cases:'all19 actual first-round resource decisions',anchors:['actual chosen complete resource chain','complete personnel chain with highest recorded mean Q','complete personnel chain with highest static H'],
  worlds:16,pairedWorldSampler:'sampleHidden(root,world*0x85ebca6b) before playing any candidate',policies:['original manual complete-chain rollout','same rollout with only finished-chain ranking replaced by frozen new V'],
  unchanged:['rules','candidate prefixes','intermediate beam ranking','rollout beam16','local2200 allowance','true-terminal scoring'],
  endpoint:'round3 Turn0 pendingempty, after round2 settlement; terminal is forbidden',
  evaluations:['same archived hand positionValue','frozen old value','frozen retrained value'],
  work:'Fixed rollout widths/local node allowances and common worlds, no wall-time playing-strength claim. No new live MCTS or terminal game generated.',
  labels:'Counterfactual diagnostic estimates only; actual game terminal returns never label unchosen branches.'},
 limits:['The saved logs do not contain per-simulation leaf states, per-edge Q variance, initial edge biases or rejected beam states.',
 'New continuation probes are controlled local simulations, not exact reconstructions of the original MCTS trajectory or optimal counterfactual outcomes.',
 'A complete visited personnel chain does not prove exhaustive coverage of the best personnel chain.',
 'Within-case paired worlds are not independent games; ten recorded games are five swapped environment seeds.'],createdAt:new Date().toISOString()};
if(existsSync(join(root,'protocol.json'))){const frozen=JSON.parse(read(join(root,'protocol.json'),'utf8'));protocol.createdAt=frozen.createdAt;assert.deepEqual(protocol,frozen);}else write(join(root,'protocol.json'),JSON.stringify(protocol,null,2));
const diag:any={},original:any={};for(const arm of ['new','old']){diag[arm]=await instantiateCore(read(join(root,'cores',arm+'-diagnostic.wasm')));original[arm]=await instantiateCore(read(join(sourceRoot,'cores',arm+'.wasm')));assert.ok(build.builds.find((b:any)=>b.arm===arm).rulePrefixByteIdentical);}
const oldV=await instantiateCore(read('outputs/value-cutoff-e1-20261115/cores/common.wasm')),newV=await instantiateCore(read('outputs/value-opening-retrain-20261115-v2/model-core/opening-value.wasm'));
const bank:any={status:'analyzing',games:[],roots:[],invalidCandidates:[],newCompleteGames:0};let replayChecks=0,candidateActions=0;
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0),types=['food','iron','pearl','coin','seal'] as const;
const snap=(s:Game,actor:number)=>{const p=s.players[actor];return {resources:types.map(t=>p[t]),courtiers:p.courtiers.length,warriors:p.warriors.length,gardeners:p.gardeners.length,floors:sum(p.courtiers.map(c=>c.floor)),point:p.point,influence:p.influence,lanterns:p.lanterns.length,card:p.card.id,favors:s.daimyo.taken.filter(x=>x===actor).length};};
const rank=(items:any[],index:number,key:string)=>1+items.filter(x=>x[key]>items[index][key]+1e-9).length;
for(const record of games){
 const g=record.full,e=record.expected;const macros=new Map<number,any>(e.macros.filter((m:any)=>m.round===1).map((m:any)=>[m.startStep,m]));
 const decisions=new Map<number,any>(g.decisions.map((d:any)=>[d.step,d]));let state=newGame(g.replay.config);
 write(join(root,'records',`game-${g.game}.json`),JSON.stringify(g));write(join(root,'replays',`game-${g.game}.json`),JSON.stringify(g.replay));
 for(const [step,action] of (g.replay.actions as Action[]).entries()){
  if(macros.has(step)){
   const macro=macros.get(step),d=decisions.get(step),arm=d.controller,core=diag[arm],ref=original[arm],actor=state.actor;
   assert.equal(d.cacheHit,0);assert.equal(state.phase,'turn');const key=`g${g.game}-t${state.turn}`;write(join(root,'roots',key+'.json'),JSON.stringify(state));
   const input=new Codec(state).encode();new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);assert.equal(core.exports.run(13,input.length,1),-1,'Live MCTS disabled in diagnostic');
   const branches=d.trace.macro.branches;let chosen=0;
   for(let i=1;i<branches.length;i++){const a=branches[i],b=branches[chosen];if(a.visits>b.visits||(a.visits===b.visits&&a.visits&&a.sum/a.visits>b.sum/b.visits))chosen=i;}
   assert.deepEqual(branches[chosen].path[0],d.action,'Exact archived edge selection reconstruction');
   const start=snap(state,actor),candidates:any[]=[];
   for(const [bi,b] of branches.entries()){
    const row:any={index:bi,...b,meanQ:b.visits?b.sum/b.visits:null,completeEligible:false};
    if(b.boundary===1){
     try{
      let end=state;const gains=types.map(()=>0);
      for(const a of b.path){const before=snap(end,actor),n=core.advance(end,a);assert.deepEqual(n,ref.advance(end,a),'Diagnostic rule wrapper parity');const after=snap(n,actor);gains.forEach((_:number,i:number)=>gains[i]+=Math.max(0,after.resources[i]-before.resources[i]));end=n;candidateActions++;}
      const boundary=layerBoundary(core,state,end);assert.ok(boundary.complete&&!boundary.chance&&boundary.pending===0,'Boundary1 must be a public complete chain');
      const final=snap(end,actor),parts=layerParts(core,end,actor),ov=offlineValue(oldV,end),nv=offlineValue(newV,end),sign=actor===0?1:-1;
      assert.ok(ov.current*sign===parts.terms[0],'C++ score parity');assert.equal(nv.current,ov.current);
      const personnel=final.courtiers>start.courtiers||final.warriors>start.warriors||final.gardeners>start.gardeners||final.floors>start.floors;
      const engine=final.point>start.point||final.influence>start.influence||final.lanterns>start.lanterns||final.card!==start.card||final.favors>start.favors;
      Object.assign(row,{completeEligible:true,category:personnel?'personnel':!engine&&gains.some(v=>v>0)?'resource':engine?'other':'none',endSnapshot:final,
       personnelDelta:[final.courtiers-start.courtiers,final.warriors-start.warriors,final.gardeners-start.gardeners,final.floors-start.floors],
       endPhase:end.phase,hand:parts.hand,handTerms:parts.terms,raw:parts.terms[0],oldValue:ov.prediction0*sign,newValue:nv.prediction0*sign,
       valuePhaseSupported:end.phase==='turn',actualOutcomeLabel:null});
     }catch(error){row.error=String(error).slice(0,450);bank.invalidCandidates.push({root:key,index:bi,error:row.error});write(join(root,'qualification-errors.json'),JSON.stringify(bank.invalidCandidates,null,2));}
    }
    candidates.push(row);
   }
   const complete=candidates.filter(c=>c.completeEligible),person=complete.filter(c=>c.category==='personnel'&&c.visits>0),selected=candidates[chosen];
   for(const c of complete){const i=complete.indexOf(c);c.ranks=Object.fromEntries(['hand','raw','oldValue','newValue'].map(k=>[k,rank(complete,i,k)]));}
   const max=(xs:any[],key:string)=>xs.length?xs.reduce((a,b)=>b[key]>a[key]?b:a):null;
   const bestPersonQ=max(person,'meanQ'),bestPersonH=max(person,'hand'),bestPersonN=max(person,'visits');
   const anchors=[['chosen',selected],['personQ',bestPersonQ],['personH',bestPersonH]].filter((x:any)=>x[1]);
   const compare=(p:any)=>selected.completeEligible&&p?{hand:selected.hand-p.hand,raw:selected.raw-p.raw,oldValue:selected.oldValue-p.oldValue,newValue:selected.newValue-p.newValue,
    recordedQ:selected.meanQ-p.meanQ,visits:selected.visits-p.visits,handTerms:selected.handTerms.map((v:number,i:number)=>v-p.handTerms[i])}:null;
   const r={key,game:g.game,seed:g.seed,controller:arm,actor,turn:state.turn,step,actualCategory:macro.category,actualResource:macro.resource,
    actualActions:macro.actions.map((x:any)=>x.action),rootFile:'roots/'+key+'.json',selectedIndex:chosen,candidates,
    firstActions:d.roots.length,visitedFirstActions:d.roots.filter((r:any)=>r.visits>0).length,
    iterations:d.iterations,horizon:d.trace.horizon,stochastic:d.trace.stochastic,
    bestCompletePersonQ:bestPersonQ?.index??null,bestCompletePersonH:bestPersonH?.index??null,bestCompletePersonN:bestPersonN?.index??null,
    vsBestPersonQ:compare(bestPersonQ),vsBestPersonH:compare(bestPersonH),probeAnchors:anchors.map(([role,c]:any)=>({role,index:c.index}))};
   if(macro.resource){assert.ok(selected.completeEligible&&selected.category==='resource');assert.ok(bestPersonQ);assert.deepEqual(selected.path,r.actualActions,'Resource chosen edge must match the full archived chain');}
   bank.roots.push(r);
  }
  const arm=decisions.get(step)?.controller??(state.actor===g.newSeat?'new':'old');const next=original[arm].advance(state,action);assert.deepEqual(diag[arm].advance(state,action),next);replayChecks++;state=next;
 }
 assert.equal(state.phase,'over');const scores=original.new.scores(state);assert.deepEqual(scores,g.scores);assert.deepEqual(scores,e.scores);assert.deepEqual(scores.map(sum),g.totals);
 bank.games.push({game:g.game,seed:g.seed,newSeat:g.newSeat,scores,totals:g.totals,replay:'replays/game-'+g.game+'.json'});
 console.log(JSON.stringify({completedGame:g.game,roots:bank.roots.length,invalidCandidates:bank.invalidCandidates.length}));
}
assert.equal(bank.games.length,10);assert.equal(bank.roots.length,60);assert.equal(bank.roots.filter((r:any)=>r.actualResource).length,19);
bank.status=bank.invalidCandidates.length?'candidate_replay_errors':'prepared';bank.replayChecks=replayChecks;bank.candidateActions=candidateActions;
write(join(root,'bank.json'),JSON.stringify(bank));write(join(root,'status.json'),JSON.stringify({status:bank.status,roots:60,resourceCases:19,invalidCandidates:bank.invalidCandidates.length,newCompleteGames:0,newTrainingRuns:0},null,2));
console.log(JSON.stringify({status:bank.status,roots:bank.roots.length,replayChecks,candidateActions,invalid:bank.invalidCandidates.length}));
assert.equal(bank.invalidCandidates.length,0,'Preserve errors; do not silently drop candidate paths');
