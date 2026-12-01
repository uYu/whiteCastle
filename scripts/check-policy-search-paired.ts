// Reconstruct fixed, archived positions with the C++ referee. No TS rule engine.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,relative,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import type {Game,Save} from '../src/game/types.ts';

const hash=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const json=(path:string)=>JSON.parse(readFileSync(path,'utf8'));
const counter=(state:Game)=>(state.round-1)*6+state.turn;
const revealed=(before:Game,after:Game)=>before.rng!==after.rng||before.decks.some((deck,i)=>deck.length!==after.decks[i].length);
const key=(value:unknown)=>JSON.stringify(value);
const baselineSha='1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6';
const modelSha='6f427cb02e4a1ad53549fe322f2d6b4aeabc6002a59e32fd4074b21e6888cb30';

export async function preparePairedProbe(output=resolve('outputs/policy-paired-search-20261106')) {
  mkdirSync(output,{recursive:true});
  const refereePath=resolve('audits/strategy-normal-37000-1041dad8f879/after.wasm');
  const refereeBytes=readFileSync(refereePath);assert.equal(hash(refereeBytes),baselineSha);
  const referee=await instantiateCore(refereeBytes,()=>0),sources:any[]=[],probes:any[]=[];
  for(const arm of ['learned-prior','uniform-prior'])for(const candidateSeat of [0,1]){
    const stem=resolve('outputs/policy-guided-search-20261106',arm,`game-6400000-candidate-seat-${candidateSeat}`);
    const replayBytes=readFileSync(stem+'.replay.json'),scoreBytes=readFileSync(stem+'.json'),dataBytes=readFileSync(stem+'.data.json.gz');
    const save:Save=JSON.parse(replayBytes.toString()),score=JSON.parse(scoreBytes.toString()),data=JSON.parse(gunzipSync(dataBytes).toString());
    assert.equal(hash(replayBytes),score.replaySha256);assert.equal(score.seed,6400000);assert.equal(data.candidateSeat,candidateSeat);
    const states:Game[]=[newGame(save.config)];
    for(const action of save.actions){const before=states.at(-1)!;assert.ok(referee.actions(before).some(a=>key(a)===key(action)));states.push(referee.advance(before,action));}
    assert.equal(states.at(-1)!.phase,'over');
    const score7=referee.scores(states.at(-1)!);assert.deepEqual(score7.map(row=>row.reduce((a,b)=>a+b,0)),score.scores);
    const starts=states.flatMap((state,step)=>state.actor===candidateSeat&&state.phase==='turn'?[step]:[]);assert.equal(starts.length,9);
    let firstReveal=-1,revealMacroStart=-1;
    for(let step=1;step<states.length;++step){
      const after=states[step],before=states[step-1];
      if(after.actor!==candidateSeat||!revealed(before,after)||after.phase==='over'||after.phase==='round'||referee.actions(after).length<2)continue;
      const ancestor=[...starts].reverse().find(start=>start<step&&counter(states[start])===counter(after));
      if(ancestor===undefined||counter(before)!==counter(after))continue;
      firstReveal=step;revealMacroStart=ancestor;break;
    }
    assert.ok(firstReveal>=0,'Frozen rule expected an actual branching reveal in this source game');
    const id=`${arm}-seed-6400000-seat-${candidateSeat}`;
    const source={id,arm,seed:6400000,candidateSeat,replay:{path:relative(output,stem+'.replay.json'),sha256:hash(replayBytes)},
      score:{path:relative(output,stem+'.json'),sha256:hash(scoreBytes)},data:{path:relative(output,stem+'.data.json.gz'),sha256:hash(dataBytes)},
      cppReplayTransitions:save.actions.length,score7,totals:score.scores};sources.push(source);
    for(const [kind,step,macroStart] of [['first-public',starts[0],starts[0]],['first-branching-reveal',firstReveal,revealMacroStart],['last-public',starts.at(-1)!,starts.at(-1)!]] as const){
      if(probes.some(p=>p.sourceId===id&&p.step===step))continue;
      const state=states[step],recordIndex=data.execution.findIndex((entry:any)=>entry.step===step),oldDecision=recordIndex<0?null:data.decisions[recordIndex];
      probes.push({id:`${id}-${kind}`,sourceId:id,kind,step,macroStart,round:state.round,turn:state.turn,actor:state.actor,phase:state.phase,
        legalActions:referee.actions(state).length,stateSha256:hash(key(state)),macroStartStateSha256:hash(key(states[macroStart])),
        prefixFromMacroStart:save.actions.slice(macroStart,step),
        oldPuct:oldDecision?.controller===arm?{elapsedMs:oldDecision.elapsedMs,remainingBeforeMs:oldDecision.remainingBeforeMs,
          remainingAfterMs:oldDecision.remainingAfterMs,rollouts:oldDecision.rollouts,cacheHit:oldDecision.cacheHit,candidates:oldDecision.candidates,
          selectedVisits:oldDecision.selectedVisits,selectedMean:oldDecision.selectedMean}:null});
    }
  }
  const manifest={schemaVersion:1,purpose:'Pre-registered fixed-position mechanism checks; this is not a playing-strength test.',
    selection:'For each previous arm (learned-prior, uniform-prior), take the first two games ordered by (seed, candidateSeat): 6400000 seats 0 and 1. Within each choose the candidate first public dice-action start, the first post-reveal state still in that same dice action with more than one C++ legal action, and the last public dice-action start. Deduplicate identical steps. No score, value, winner, model output or search result enters selection.',
    referee:{path:relative(output,refereePath),sha256:baselineSha},
    frozenModel:{path:relative(output,resolve('outputs/policy-overnight-20261105/checkpoints/generation-12694/policy-model.json')),sha256:modelSha,generation:12694},
    mechanismProtocol:{width:128,poolLimit:256,extrasPerRoot:1,budgetMs:250,modes:[0,1],
      revealBudget:'Search the archived parent dice-action start, then replay its archived real actions with C++ and search the actual post-reveal state on the same instance. The second call shares the first call remaining budget.',
      commonWorldAudit:'Check committed active non-exact candidates have synchronized visit counts. For candidates selected by both modes, compare the explicit first common-world terminal-margin witness (salt 0x85ebca6b). Elapsed-time probes may finish different numbers of later worlds.'},
    evaluationProtocol:{seedStart:6500000,seeds:[6500000,6500001,6500002,6500003,6500004],uniqueOpenings:5,swappedSeats:true,gamesPerArm:10,
      modes:{0:'Original priority selects the extra per-root chain',1:'Frozen learned logit selects the extra per-root chain'},
      width:128,poolLimit:256,extrasPerRoot:1,completeDiceActionBudgetMs:5000,baselineSha256:baselineSha,modelSha256:modelSha,
      requireEveryGame:['C++ legal replay','All seven score components for both seats','Saved replay with SHA256','Shared complete-action timing','Search diagnostics'],
      status:'registered-only-no-games-started'},sources,probes};
  const target=resolve(output,'probe-manifest.json'),text=JSON.stringify(manifest,null,2)+'\n';
  if(existsSync(target))assert.equal(readFileSync(target,'utf8'),text,'Refuse to change frozen pre-registered positions');else writeFileSync(target,text);
  return manifest;
}

export async function checkPolicySearchPaired(args=process.argv.slice(2)){
  const output=resolve(args.find(arg=>!arg.startsWith('--'))??'outputs/policy-paired-search-20261106'),manifest=await preparePairedProbe(output);
  if(args.includes('--prepare-only')){console.log(JSON.stringify({manifest:resolve(output,'probe-manifest.json'),sources:manifest.sources.length,probes:manifest.probes.length}));return manifest;}
  const option=(name:string)=>args.find(arg=>arg.startsWith(`--${name}=`))?.slice(name.length+3),corePath=resolve(option('core')??resolve(output,'core/after.wasm'));
  const {pairedDecision}=await import('./policy-search-paired.ts');
  const coreBytes=readFileSync(corePath),refereeBytes=readFileSync(resolve(output,manifest.referee.path));assert.equal(hash(refereeBytes),manifest.referee.sha256);
  const referee=await instantiateCore(refereeBytes,()=>0),rows:any[]=[],budgetMs=Number(option('budget')??manifest.mechanismProtocol.budgetMs);
  assert.ok(Number.isInteger(budgetMs)&&budgetMs>=150&&budgetMs<=250,'Mechanism probes must use 150–250ms');
  for(const probe of manifest.probes){
    const source=manifest.sources.find(s=>s.id===probe.sourceId)!,replayBytes=readFileSync(resolve(output,source.replay.path));assert.equal(hash(replayBytes),source.replay.sha256);
    const save:Save=JSON.parse(replayBytes.toString());let state=newGame(save.config),parent=state;
    for(let step=0;step<probe.step;++step){if(step===probe.macroStart)parent=state;state=referee.advance(state,save.actions[step]);}
    if(probe.macroStart===probe.step)parent=state;
    assert.equal(hash(key(state)),probe.stateSha256);assert.equal(hash(key(parent)),probe.macroStartStateSha256);
    const results:any[]=[];
    for(const mode of [0,1]){
      const core=await instantiateCore(coreBytes),options={total:budgetMs,mode,width:128,count:256,extrasPerRoot:1};
      const parentDecision=probe.kind==='first-branching-reveal'?pairedDecision(core,parent,options):null;
      if(parentDecision)for(const action of probe.prefixFromMacroStart)parent=referee.advance(parent,action);
      if(parentDecision)assert.deepEqual(parent,state);
      const reply=pairedDecision(core,state,options);
      assert.ok(referee.actions(state).some(action=>key(action)===key(reply.action)),'Proposed action is not C++ legal');
      assert.equal(reply.legalRoots,referee.actions(state).length);assert.equal(reply.inferenceCalls,reply.poolCount);
      assert.ok(reply.elapsedMs<=reply.allowanceMs+15,'Call exceeded remaining complete-action budget');
      assert.ok(reply.remainingMs<=Math.max(0,budgetMs-reply.elapsedMs)+1e-6);
      if(parentDecision){assert.ok(reply.allowanceMs<=parentDecision.remainingMs+1e-6,'Reveal received a fresh time budget');
        assert.ok(parentDecision.elapsedMs+reply.elapsedMs<=budgetMs+20,'Parent and reveal exceed shared complete-action budget');}
      for(const root of reply.roots){if(!reply.poolCount){assert.equal(root.baselinePoolId,-1);assert.equal(root.extraPoolIds.length,0);continue;}
        assert.ok(root.baselinePoolId>=0);assert.equal(reply.pool[root.baselinePoolId].selectionRole,1);
        assert.ok(root.extraPoolIds.length<=1);for(const index of root.extraPoolIds)assert.equal(reply.pool[index].selectionRole,2);}
      const active=reply.pool.filter((candidate:any)=>candidate.active&&!candidate.exact&&candidate.visits>0);
      assert.ok(active.every((candidate:any)=>candidate.visits===active[0].visits),'Active common-world candidates do not have synchronized visits');
      results.push({mode,parentDecision,reply});
      // Reset the parent object after C++ replay for the next independent arm.
      parent=newGame(save.config);for(const action of save.actions.slice(0,probe.macroStart))parent=referee.advance(parent,action);
    }
    const stable=(reply:any)=>({legalRoots:reply.legalRoots,poolCount:reply.poolCount,poolHash:[reply.poolHashLo,reply.poolHashHi],
      pool:reply.pool.map(({rootIndex,boundary,priority,logit,path}:any)=>({rootIndex,boundary,priority,logit,path}))});
    assert.deepEqual(stable(results[0].reply),stable(results[1].reply),'Ablation changed candidate pool or raw network logits');
    assert.deepEqual(results[0].reply.roots.map((root:any)=>({action:root.action,baselinePoolId:root.baselinePoolId,slots:root.extraPoolIds.length})),
      results[1].reply.roots.map((root:any)=>({action:root.action,baselinePoolId:root.baselinePoolId,slots:root.extraPoolIds.length})),
      'Ablation changed per-root baseline or slot budget');
    let commonFirstWorldWitnesses=0;
    results[0].reply.pool.forEach((candidate:any,index:number)=>{const other=results[1].reply.pool[index];
      if(candidate.selectionRole&&other.selectionRole&&candidate.visits&&other.visits){
        assert.equal(candidate.firstOutcome,other.firstOutcome,'Common candidate first-world terminal outcome differs between modes');++commonFirstWorldWitnesses;}});
    const changedExtraRootCount=results[0].reply.roots.filter((root:any,index:number)=>key(root.extraPoolIds)!==key(results[1].reply.roots[index].extraPoolIds)).length;
    rows.push({probeId:probe.id,kind:probe.kind,sourceId:probe.sourceId,step:probe.step,oldPuct:probe.oldPuct,commonFirstWorldWitnesses,changedExtraRootCount,results});
    console.log(JSON.stringify({probeId:probe.id,pool:results[0].reply.poolCount,roots:results[0].reply.legalRoots,
      worlds:results.map(row=>row.reply.completeWorlds),commonFirstWorldWitnesses,changedExtraRootCount,remaining:results.map(row=>row.reply.remainingMs),passed:true}));
  }
  const destination=resolve(output,'probe-results');mkdirSync(destination,{recursive:true});
  assert.ok(rows.some(row=>row.commonFirstWorldWitnesses>0),'No shared first-world witness completed; the probe cannot establish common terminal samples');
  const report={passed:true,scope:'Fixed natural-position mechanism audit, not playing-strength evidence',budgetMs,
    core:{path:corePath,sha256:hash(coreBytes)},manifest:{path:resolve(output,'probe-manifest.json'),sha256:hash(readFileSync(resolve(output,'probe-manifest.json')))},
    positions:rows.length,summary:{commonFirstWorldWitnesses:rows.reduce((sum,row)=>sum+row.commonFirstWorldWitnesses,0),
      changedExtraRootSelections:rows.reduce((sum,row)=>sum+row.changedExtraRootCount,0),
      oldZeroBudgetRevealPositions:rows.filter(row=>row.kind==='first-branching-reveal'&&row.oldPuct?.remainingBeforeMs===0&&row.oldPuct?.rollouts===0).length,
      newRevealCompleteWorlds:rows.filter(row=>row.kind==='first-branching-reveal').map(row=>({probeId:row.probeId,worlds:row.results.map((entry:any)=>entry.reply.completeWorlds)})),
      poolAuditPositions:rows.filter(row=>row.results.every((entry:any)=>entry.reply.poolCount>0)).length},
    checks:['Same C++ candidate pool and raw policy logits','Same per-root baseline and available extra slots','C++ legal selected actions',
      'Synchronized visits among active common-world candidates','Shared selected candidates have equal first common-world C++ terminal-margin witness',
      'Parent and real reveal share remaining complete-action budget'],
    limitations:['Elapsed-time probes can finish different numbers of worlds in the two arms. The explicit witness checks the first world; it does not compare every later individual rollout outcome.',
      'The fixed 250ms budget is a mechanism check; complete games use 5000ms and supply the playing-strength evidence.'],rows};
  writeFileSync(resolve(destination,'report.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({passed:true,positions:report.positions,coreSha256:report.core.sha256,output:resolve(destination,'report.json')}));return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await checkPolicySearchPaired();
