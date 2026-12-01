// Independent archive verification only. This script never calls choose/op11.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {relative,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const key=value=>JSON.stringify(value);
const finite=(value,label)=>assert.ok(Number.isFinite(value),`${label} is not finite`);
const nonnegative=(value,label)=>{finite(value,label);assert.ok(value>=0,`${label} is negative`);};
const integer=(value,label)=>assert.ok(Number.isSafeInteger(value),`${label} is not an integer`);
const near=(a,b,label,tolerance=1e-6)=>assert.ok(Math.abs(a-b)<=tolerance,`${label}: ${a} != ${b}`);
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const expectedBaseline='1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6';
const expectedModel='6f427cb02e4a1ad53549fe322f2d6b4aeabc6002a59e32fd4074b21e6888cb30';
const expectedCandidate='2556259f1a8c3d802db6cf227d90a4786c7a7a822978f9daea3251fbab0ba9a3';
const seeds=[6700000,6700001,6700002,6700003,6700004];
const expectedArms={0:'original-safety',1:'proposal-safety'};
const reveal=(before,after)=>before.rng!==after.rng||before.decks.some((deck,index)=>deck.length!==after.decks[index].length);
const identityFor=armIndex=>({experiment:'policy-proposals-20261107-v1',arm:expectedArms[armIndex],armIndex,mode:armIndex,extrasPerRoot:0,
  candidateHash:expectedCandidate,baselineHash:expectedBaseline,modelSha256:expectedModel,seedStart:6700000,
  seeds,uniqueOpenings:5,games:10,swappedSeats:true,completeDiceActionBudgetMs:5000,candidateWidth:128,poolCount:256});
function runtimeFiles(root){
  const result=[];
  function walk(dir){
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      const path=resolve(dir,entry.name);
      assert.ok(!entry.isSymbolicLink(),'Frozen execution trees must not contain symlinks');
      if(entry.isDirectory())walk(path);
      else{assert.ok(entry.isFile(),'Frozen execution tree contains a non-file entry');result.push(relative(root,path).split('\\').join('/'));}
    }
  }
  for(const dir of ['executor','core','frozen'])walk(resolve(root,dir));
  assert.ok(existsSync(resolve(root,'experiment-protocol.json')),'Registered experiment protocol is missing');
  result.push('experiment-protocol.json');
  return result.sort();
}

export async function verifyPolicyProposals(rootText='outputs/policy-proposals-20261107'){
  const root=resolve(rootText),target=resolve(root,'verification.json');
  assert.ok(!existsSync(target),'Refuse to overwrite completed independent verification');
  const frozenPath=resolve(root,'executor-manifest.json'),frozenBytes=readFileSync(frozenPath),frozen=JSON.parse(frozenBytes.toString());
  assert.ok(frozen.files&&typeof frozen.files==='object'&&!Array.isArray(frozen.files),'Frozen manifest has no file map');
  assert.deepEqual(Object.keys(frozen.files).sort(),runtimeFiles(root),'Frozen manifest must cover exactly the registered protocol and every actual executor/core/frozen file');
  for(const required of ['executor/scripts/evaluate-policy-proposals.mjs','executor/scripts/policy-search-proposals.ts',
    'executor/scripts/policy-selfplay.ts','executor/src/game/wasm/bridge.ts','executor/src/game/engine.ts',
    'core/after.wasm','core/manifest.json','core/policy-search-proposals.cpp','frozen/strongest-legacy.wasm','experiment-protocol.json']){
    assert.ok(required in frozen.files,`Required immutable runtime file absent: ${required}`);
  }
  const frozenChecks=[];
  for(const [path,expected] of Object.entries(frozen.files)){
    assert.ok(!path.startsWith('/')&&!path.split('/').includes('..'),'Frozen path escapes experiment root');
    assert.match(expected,/^[a-f0-9]{64}$/,'Frozen file checksum is not SHA256');
    const actual=sha(readFileSync(resolve(root,path)));assert.equal(actual,expected,`Frozen file changed: ${path}`);frozenChecks.push({path,sha256:actual});
  }
  assert.deepEqual(frozen.seeds,seeds);assert.equal(frozen.gamesPerArm,10);assert.deepEqual(frozen.arms,expectedArms);
  assert.equal(frozen.swappedSeats,true);assert.equal(frozen.completeDiceActionBudgetMs,5000);
  assert.deepEqual(frozen.modes,{'original-safety':0,'proposal-safety':1});assert.deepEqual(frozen.extrasPerRoot,{'original-safety':0,'proposal-safety':0});
  const registered=read(resolve(root,'experiment-protocol.json'));
  assert.deepEqual(registered.seeds,seeds);assert.equal(registered.seedStart,6700000);
  assert.equal(registered.gamesPerArm,10);assert.equal(registered.uniqueOpenings,5);assert.equal(registered.swappedSeats,true);
  assert.equal(registered.completeDiceActionBudgetMs,5000);assert.equal(registered.width,128);assert.equal(registered.poolCount,256);
  assert.equal(registered.sameFrozenModelFullPoolInference,true);
  assert.deepEqual(registered.arms,{'0':{name:'original-safety',mode:0,extrasPerRoot:0},'1':{name:'proposal-safety',mode:1,extrasPerRoot:0}});
  const build=read(resolve(root,'core/manifest.json'));
  const candidateBytes=readFileSync(resolve(root,'core/after.wasm')),baselineBytes=readFileSync(resolve(root,'frozen/strongest-legacy.wasm'));
  assert.equal(sha(candidateBytes),expectedCandidate);assert.equal(build.wasmSha256,expectedCandidate);
  assert.equal(sha(baselineBytes),expectedBaseline);assert.equal(build.policyModelSha256,expectedModel);
  // Use the experiment's frozen codec/opening-data preparation and the actual
  // frozen C++ binaries. No TS implementation decides legal moves or scores.
  const {instantiateCore}=await import(pathToFileURL(resolve(root,'executor/src/game/wasm/bridge.ts')).href);
  const {newGame}=await import(pathToFileURL(resolve(root,'executor/src/game/engine.ts')).href);
  const referee=await instantiateCore(baselineBytes),candidate=await instantiateCore(candidateBytes);
  const gameRows=[],sharedStates=new Map();
  const aggregate={games:0,cppReplayTransitions:0,diceMacros:0,candidateCalls:0,poolCalls:0,
    inferenceCalls:0,selectedChains:0,commonWorlds:0,incompleteWorlds:0,fallbackCalls:0,
    generationIncompleteCalls:0,activeSurvivorChecks:0,exactCandidatesReplayed:0,
    revealCalls:0,branchingRevealCalls:0,branchingRevealCompleteWorldCalls:0,
    branchingRevealZeroComparisonCalls:0,branchingRevealZeroAllowanceCalls:0,
    diceBranchingRevealCalls:0,diceBranchingRevealCompleteWorldCalls:0,diceBranchingRevealZeroComparisonCalls:0,diceBranchingRevealZeroAllowanceCalls:0,
    diceBranchingRevealReplanCalls:0,diceBranchingRevealReplanCompleteWorldCalls:0,diceBranchingRevealReplanZeroComparisonCalls:0,
    diceBranchingRevealReplanZeroAllowanceCalls:0,
    nonDiceMacrosAbove5Seconds:0,
    maximumDiceCoreMs:0,maximumDiceWallMs:0,sharedStatePairs:0,commonFirstWorldWitnesses:0,sharedPoolTemporalTruncationPairs:0};
  for(const [armIndexText,arm] of Object.entries(frozen.arms)){
    const armIndex=Number(armIndexText),mode=armIndex,extrasPerRoot=0;assert.ok(armIndex===0||armIndex===1);
    const identity=identityFor(armIndex),identitySha256=sha(key(identity));
    for(const seed of frozen.seeds)for(const candidateSeat of [0,1]){
      const tag=`game-${seed}-candidate-seat-${candidateSeat}`,base=resolve(root,arm,tag);
      const resultBytes=readFileSync(base+'.json'),dataBytes=readFileSync(base+'.data.json.gz'),replayBytes=readFileSync(base+'.replay.json');
      const result=JSON.parse(resultBytes.toString()),data=JSON.parse(gunzipSync(dataBytes).toString()),save=JSON.parse(replayBytes.toString());
      assert.equal(result.arm,arm);assert.equal(result.armIndex,armIndex);assert.equal(result.extrasPerRoot,extrasPerRoot);
      assert.equal(result.mode,mode);assert.equal(result.modelSha256,expectedModel);assert.equal(result.evaluationIdentitySha256,identitySha256);
      assert.equal(result.seed,seed);assert.equal(result.candidateSeat,candidateSeat);assert.equal(data.candidateSeat,candidateSeat);
      assert.equal(result.candidateHash,build.wasmSha256);assert.equal(result.baselineHash,expectedBaseline);
      assert.equal(result.replaySha256,sha(replayBytes));assert.equal(result.replay,tag+'.replay.json');assert.equal(save.rulesVersion,2);
      assert.equal(result.data,tag+'.data.json.gz');assert.equal(result.dataSha256,sha(dataBytes),'Archived compressed diagnostics hash differs from metadata');
      assert.deepEqual(save.config,data.config);assert.equal(save.config.seed,seed);
      const protocol=data.protocol;
      for(const [field,value] of Object.entries(identity))assert.deepEqual(protocol[field],value,`Density protocol identity mismatch: ${field}`);
      assert.equal(protocol.evaluationIdentitySha256,identitySha256,'Density archive identity hash mismatch');
      integer(protocol.worker,'Protocol worker');integer(protocol.workers,'Protocol worker count');
      assert.ok(protocol.workers>0&&protocol.worker>=0&&protocol.worker<protocol.workers);
      const protocolFile=`${arm}/protocol-worker-${protocol.worker}.json`,protocolBytes=readFileSync(resolve(root,protocolFile));
      assert.deepEqual(JSON.parse(protocolBytes.toString()),protocol,'Per-game data protocol differs from saved worker protocol');
      assert.equal(((seed-6700000)*2+candidateSeat)%protocol.workers,protocol.worker,'Worker archive contains another worker game');
      assert.equal(protocol.mode,mode);assert.equal(protocol.arm,arm);assert.equal(protocol.candidateHash,build.wasmSha256);
      assert.equal(protocol.baselineHash,expectedBaseline);assert.equal(protocol.modelSha256,expectedModel);
      assert.equal(protocol.candidateWidth,128);assert.equal(protocol.poolCount,256);assert.equal(protocol.extrasPerRoot,extrasPerRoot);
      assert.equal(protocol.completeDiceActionBudgetMs,5000);assert.equal(protocol.seedStart,6700000);
      const states=[newGame(save.config)];
      for(const [step,action] of save.actions.entries()){
        const before=states.at(-1),legal=referee.actions(before);
        assert.ok(legal.some(item=>key(item)===key(action)),`${arm}/${tag}: illegal C++ action at ${step}`);
        const after=referee.advance(before,action);assert.deepEqual(candidate.advance(before,action),after,`${arm}/${tag}: transition differs at ${step}`);
        states.push(after);
      }
      const final=states.at(-1);assert.equal(final.phase,'over');
      const score7=referee.scores(final);assert.deepEqual(candidate.scores(final),score7);
      assert.equal(score7.length,2);for(const row of score7){assert.equal(row.length,7);for(const value of row)integer(value,'C++ score component');}
      const totals=score7.map(row=>row.reduce((a,b)=>a+b,0));assert.deepEqual(totals,result.scores);
      assert.deepEqual(score7.map(row=>Object.fromEntries(labels.map((label,index)=>[label,row[index]]))),result.breakdown);
      assert.equal(result.candidateScore,totals[candidateSeat]);assert.equal(result.baselineScore,totals[1-candidateSeat]);
      assert.equal(result.margin,totals[candidateSeat]-totals[1-candidateSeat]);assert.equal(result.cppReplayTransitions,save.actions.length);
      assert.equal(save.actions.filter(action=>action.type==='place').length,18);
      assert.equal(data.execution.length,data.decisions.length);
      const macroMap=new Map(data.macros.map(macro=>[macro.id,macro]));assert.equal(macroMap.size,data.macros.length);
      const dice=data.macros.filter(macro=>macro.kind==='dice');assert.equal(dice.length,18);
      for(const actor of [0,1])assert.equal(dice.filter(macro=>macro.actor===actor).length,9);
      const macroChecks=new Map(),executedSteps=new Set(),revealSeen=new Set(),candidateRows=[];
      for(const [index,entry] of data.execution.entries()){
        const decision=data.decisions[index],state=states[entry.step],macro=macroMap.get(entry.macroId);
        assert.ok(state&&macro,`${arm}/${tag}: record missing source state or macro`);assert.equal(decision.step,state.steps);
        assert.equal(decision.actor,state.actor);assert.equal(decision.phase,state.phase);assert.equal(decision.round,state.round);assert.equal(decision.turn,state.turn);
        assert.equal(entry.actor,state.actor);assert.equal(entry.executedPrefix.length,1,'Evaluator must execute one selected action per call');
        const executed=entry.executedPrefix[0];assert.equal(executed.step,entry.step);assert.equal(executed.actor,state.actor);assert.equal(executed.phase,state.phase);
        assert.deepEqual(executed.action,save.actions[entry.step]);assert.deepEqual(decision.action,executed.action);
        assert.ok(!executedSteps.has(entry.step),'Duplicate execution step');executedSteps.add(entry.step);
        near(entry.coreElapsedMs,decision.elapsedMs,'Archived C++ elapsed');nonnegative(decision.elapsedMs,'Decision elapsed');nonnegative(decision.wallMs,'Decision wall time');
        const checked=macroChecks.get(entry.macroId)??{coreMs:0,calls:0,nodes:0,placements:0,reveals:0};
        const oldSpent=checked.coreMs;checked.coreMs+=decision.elapsedMs;checked.calls++;checked.nodes+=decision.nodes;
        checked.placements+=executed.action.type==='place'?1:0;
        const actualReveal=reveal(state,states[entry.step+1]);assert.equal(Boolean(entry.revealed),actualReveal,'Reveal flag disagrees with C++ transition');
        if(actualReveal)checked.reveals++;
        macroChecks.set(entry.macroId,checked);
        if(state.actor===candidateSeat){
          assert.equal(decision.controller,arm);aggregate.candidateCalls++;
          for(const name of ['allowanceMs','remainingMs','allocatedMs','reservedMs','generationMs','inferenceMs','rolloutMs'])nonnegative(decision[name],name);
          for(const name of ['legalRoots','poolCount','selectedCount','comparedRoots','completeWorlds','rollouts','incompleteWorlds','cacheHit','inferenceCalls',
            'activeCount','eliminatedCount','fallback','exactStop','generationNodes','generationComplete','poolHashLo','poolHashHi'])integer(decision[name],name);
          // A dice action belongs to one player. Round-end automatic effects
          // may switch controller and therefore use separate engine budgets.
          assert.ok(decision.allowanceMs<=5000,'Reported allowance exceeds full action budget');
          if(macro.kind==='dice')assert.ok(decision.allowanceMs<=Math.max(0,5000-oldSpent)+1e-6,'A linked dice choice received a fresh budget');
          assert.ok(decision.elapsedMs<=decision.allowanceMs+15,'A search call exceeded the remaining allowance');
          assert.ok(decision.remainingMs<=Math.max(0,decision.allowanceMs-decision.elapsedMs)+1e-6,'Reported remaining budget increased');
          near(decision.allocatedMs+decision.reservedMs,decision.allowanceMs,'Allocated and reserved allowance');
          near(decision.remainingBeforeMs,decision.allowanceMs,'Before alias');near(decision.remainingAfterMs,decision.remainingMs,'After alias');
          assert.ok(decision.generationMs+decision.inferenceMs+decision.rolloutMs<=decision.elapsedMs+1e-6,'Phase timings exceed total elapsed');
          const legal=referee.actions(state);assert.equal(decision.legalRoots,legal.length);assert.equal(decision.roots.length,legal.length);
          assert.deepEqual(decision.roots.map(root=>root.action),legal,'Root list differs from complete C++ legal roots');
          assert.equal(decision.pool.length,decision.poolCount);assert.equal(decision.inferenceCalls,decision.poolCount);
          assert.equal(decision.selectedCount,decision.pool.filter(item=>item.selectionRole!==0).length);
          assert.equal(decision.activeCount,decision.pool.filter(item=>item.active).length);
          assert.equal(decision.eliminatedCount,decision.selectedCount-decision.activeCount);
          if(decision.poolCount){
            assert.ok(decision.originalPoolCount>=decision.legalRoots);
            assert.equal(decision.poolCount,decision.originalPoolCount+decision.appendedProposals);
            assert.equal(decision.originalIds.length,decision.legalRoots);assert.equal(decision.proposalIds.length,decision.legalRoots);
            assert.equal(new Set(decision.proposalPoolIds).size,decision.proposalPoolIds.length);
            assert.equal(decision.proposalRoots,decision.proposalIds.filter(id=>id>=0).length);
            assert.equal(decision.usedProposalRoots,mode===1?decision.proposalRoots:0);
            assert.ok(decision.proposalMs<=decision.generationMs+1e-6);
            for(let rootIndex=0;rootIndex<decision.legalRoots;rootIndex++){
              const id=decision.originalIds[rootIndex];assert.ok(id>=0&&id<decision.originalPoolCount);
              assert.equal(decision.pool[id].rootIndex,rootIndex);
              const proposal=decision.proposalIds[rootIndex];
              if(proposal>=0){assert.ok(decision.proposalPoolIds.includes(proposal));assert.equal(decision.pool[proposal].rootIndex,rootIndex);}
            }
          }
          const roles=new Map();
          for(const [rootIndex,root] of decision.roots.entries()){
            if(!decision.poolCount){assert.equal(root.baselinePoolId,-1);assert.deepEqual(root.extraPoolIds,[]);continue;}
            const ids=decision.pool.flatMap((item,id)=>item.rootIndex===rootIndex?[id]:[]);assert.ok(ids.length>0,'Legal root lost its safety chain');
            assert.equal(root.baselinePoolId,mode===1&&decision.proposalIds[rootIndex]>=0?decision.proposalIds[rootIndex]:decision.originalIds[rootIndex]);assert.equal(decision.pool[root.baselinePoolId].selectionRole,1);roles.set(root.baselinePoolId,1);
            const extras=ids.slice(1);
            assert.deepEqual(root.extraPoolIds,extras.slice(0,extrasPerRoot),'Extra slots do not implement the frozen original-order density quota');
            for(const id of root.extraPoolIds){assert.ok(!roles.has(id),'Selected chain counted twice');roles.set(id,2);}
          }
          for(const [id,item] of decision.pool.entries()){
            assert.ok(Number.isSafeInteger(item.rootIndex)&&item.rootIndex>=0&&item.rootIndex<legal.length);
            assert.ok([0,1,2].includes(item.boundary));assert.ok([0,1,2].includes(item.selectionRole));assert.equal(item.selectionRole,roles.get(id)??0);
            finite(item.priority,'Candidate priority');finite(item.logit,'Candidate logit');finite(item.mean,'Candidate mean');finite(item.firstOutcome,'First common-world outcome');
            integer(item.visits,'Candidate visits');assert.ok(item.visits>=0&&item.visits<=decision.completeWorlds);
            assert.ok([0,1].includes(item.active)&&[0,1].includes(item.exact));assert.ok(Array.isArray(item.path)&&item.path.length>0);
            assert.deepEqual(item.path[0],legal[item.rootIndex]);
            if(!item.selectionRole){assert.equal(item.visits,0);assert.equal(item.active,0);assert.equal(item.exact,0);}
            if(!item.visits){assert.equal(item.mean,0);assert.equal(item.firstOutcome,0);}
            else{
              integer(item.firstOutcome,'First terminal margin');near(item.mean*item.visits,Math.round(item.mean*item.visits),'Mean of integer terminal margins',1e-5);
              if(item.exact){
                let endpoint=state,chance=false;
                for(const action of item.path){assert.ok(referee.actions(endpoint).some(legalAction=>key(legalAction)===key(action)),'Exact chain contains illegal action');
                  const after=referee.advance(endpoint,action);chance||=reveal(endpoint,after);endpoint=after;}
                assert.equal(chance,false,'Exact chain revealed hidden information');assert.equal(endpoint.phase,'over','Exact chain does not reach terminal state');
                const terminal=referee.scores(endpoint).map(row=>row.reduce((a,b)=>a+b,0)),margin=terminal[state.actor]-terminal[1-state.actor];
                assert.equal(item.firstOutcome,margin);near(item.mean,margin,'Exact terminal mean');aggregate.exactCandidatesReplayed++;
              }
            }
            if(item.active){assert.equal(item.visits,decision.completeWorlds,'Active candidates do not share the same committed worlds');aggregate.activeSurvivorChecks++;}
          }
          if(decision.completeWorlds){
            assert.equal(decision.comparedRoots,decision.legalRoots);assert.equal(decision.fallback,0);
            const chosen=decision.pool[decision.chosenPoolId];assert.ok(chosen&&chosen.active&&chosen.visits>0,'Final choice has no active shared-world estimate');
            assert.deepEqual(chosen.path[0],decision.action);assert.ok(decision.pool.every(item=>!item.active||chosen.mean>=item.mean-1e-9),'Final choice is worse than another surviving mean');
          }else{assert.equal(decision.comparedRoots,0);assert.equal(decision.chosenPoolId,-1);}
          if(decision.exactStop)assert.ok(decision.pool.filter(item=>item.active).every(item=>item.exact),'Exact stop retained an uncertain candidate');
          if(decision.fallback)assert.equal(decision.completeWorlds,0);
          if(decision.poolCount){aggregate.poolCalls++;aggregate.inferenceCalls+=decision.inferenceCalls;aggregate.selectedChains+=decision.selectedCount;}
          aggregate.commonWorlds+=decision.completeWorlds;aggregate.incompleteWorlds+=decision.incompleteWorlds;
          aggregate.fallbackCalls+=decision.fallback?1:0;
          if(decision.poolCount&&!decision.generationComplete)aggregate.generationIncompleteCalls++;
          const postReveal=revealSeen.has(entry.macroId);
          const diceBranchingRevealReplan=postReveal&&macro.kind==='dice'&&legal.length>1&&!decision.cacheHit;
          if(diceBranchingRevealReplan){aggregate.diceBranchingRevealReplanCalls++;
            if(decision.completeWorlds)aggregate.diceBranchingRevealReplanCompleteWorldCalls++;else aggregate.diceBranchingRevealReplanZeroComparisonCalls++;
            if(!decision.allowanceMs)aggregate.diceBranchingRevealReplanZeroAllowanceCalls++;}
          if(postReveal){aggregate.revealCalls++;if(legal.length>1){aggregate.branchingRevealCalls++;
            if(decision.completeWorlds)aggregate.branchingRevealCompleteWorldCalls++;else aggregate.branchingRevealZeroComparisonCalls++;
            if(!decision.allowanceMs)aggregate.branchingRevealZeroAllowanceCalls++;
            if(macro.kind==='dice'){aggregate.diceBranchingRevealCalls++;if(decision.completeWorlds)aggregate.diceBranchingRevealCompleteWorldCalls++;
              else aggregate.diceBranchingRevealZeroComparisonCalls++;if(!decision.allowanceMs)aggregate.diceBranchingRevealZeroAllowanceCalls++;}}}
          const row={step:entry.step,macroId:entry.macroId,macroKind:macro.kind,postReveal,diceBranchingRevealReplan,phase:state.phase,legalRoots:legal.length,poolCount:decision.poolCount,
            generationComplete:decision.generationComplete,generationNodes:decision.generationNodes,completeWorlds:decision.completeWorlds,
            allowanceMs:decision.allowanceMs,remainingMs:decision.remainingMs,fallback:decision.fallback,cacheHit:decision.cacheHit};candidateRows.push(row);
          if(decision.poolCount){
            const stateKey=sha(key(state)),previous=sharedStates.get(stateKey),stable=item=>({rootIndex:item.rootIndex,boundary:item.boundary,priority:item.priority,logit:item.logit,path:item.path});
            if(previous&&previous.armIndex!==armIndex&&previous.generationComplete&&decision.generationComplete){
              assert.deepEqual(previous.pool.map(stable),decision.pool.map(stable),'Same real state produced a different generated pool/logits between density arms');
              assert.deepEqual(previous.originalIds,decision.originalIds);assert.deepEqual(previous.proposalIds,decision.proposalIds);
              aggregate.sharedStatePairs++;
              previous.pool.forEach((item,id)=>{const other=decision.pool[id];if(item.visits&&other.visits){assert.equal(item.firstOutcome,other.firstOutcome,'Same real state/candidate changed common first-world outcome');aggregate.commonFirstWorldWitnesses++;}});
            }else if(previous&&previous.armIndex!==armIndex){aggregate.sharedPoolTemporalTruncationPairs++;}
            else if(!previous)sharedStates.set(stateKey,{armIndex,pool:decision.pool,roots:decision.roots,originalIds:decision.originalIds,proposalIds:decision.proposalIds,generationComplete:decision.generationComplete});
          }
        }else assert.equal(decision.controller,'legacy-1041');
        if(actualReveal)revealSeen.add(entry.macroId);
      }
      for(const [step,action] of save.actions.entries()){
        if(action.type!=='next')assert.ok(executedSteps.has(step),'Non-round action missing from execution archive');
        else{
          // playPolicyGame executes a round's automatic next action without a
          // policy record; it still belongs to that macro and may reveal dice.
          assert.equal(states[step].phase,'round');
          const macro=data.macros.find(item=>item.kind==='round-end'&&item.round===states[step].round&&item.turn===states[step].turn);
          assert.ok(macro,'Automatic next action has no round-end macro');
          const observed=macroChecks.get(macro.id)??{coreMs:0,calls:0,nodes:0,placements:0,reveals:0};
          if(reveal(states[step],states[step+1]))observed.reveals++;
          macroChecks.set(macro.id,observed);
        }
      }
      for(const macro of data.macros){
        const observed=macroChecks.get(macro.id)??{coreMs:0,calls:0,nodes:0,placements:0,reveals:0};
        near(macro.coreMs,observed.coreMs,'Macro accumulated C++ work');assert.equal(macro.calls,observed.calls);assert.equal(macro.nodes,observed.nodes);
        assert.equal(macro.revealedPrefixes,observed.reveals);assert.equal(macro.budgetMs,5000);nonnegative(macro.wallMs,'Macro wall elapsed');
        if(macro.kind==='dice'){
          assert.equal(observed.placements,1,'A dice macro does not contain exactly one placement');assert.ok(macro.coreMs<=5050,'Complete dice action exceeds C++ budget');
          assert.ok(macro.wallMs<=5100,'Complete dice action exceeds wall budget');
          aggregate.maximumDiceCoreMs=Math.max(aggregate.maximumDiceCoreMs,macro.coreMs);aggregate.maximumDiceWallMs=Math.max(aggregate.maximumDiceWallMs,macro.wallMs);
        }else if(macro.coreMs>5050||macro.wallMs>5100)aggregate.nonDiceMacrosAbove5Seconds++;
      }
      near(result.maximumDiceCoreMs,Math.max(...dice.map(macro=>macro.coreMs)),'Result maximum core elapsed');
      near(result.maximumDiceWallMs,Math.max(...dice.map(macro=>macro.wallMs)),'Result maximum wall elapsed');assert.deepEqual(result.budgetViolations,[]);
      const ownDice=dice.filter(macro=>macro.actor===candidateSeat),baselineDice=dice.filter(macro=>macro.actor!==candidateSeat);
      near(result.candidateDiceCoreMeanMs,ownDice.reduce((sum,macro)=>sum+macro.coreMs,0)/ownDice.length,'Candidate mean complete-dice C++ elapsed');
      near(result.baselineDiceCoreMeanMs,baselineDice.reduce((sum,macro)=>sum+macro.coreMs,0)/baselineDice.length,'Legacy mean complete-dice C++ elapsed');
      const calls=data.decisions.filter(decision=>decision.controller===arm),sum=field=>calls.reduce((total,decision)=>total+decision[field],0);
      assert.equal(result.completeWorlds,sum('completeWorlds'));assert.equal(result.completedTerminalRollouts,sum('rollouts'));assert.equal(result.inferenceCalls,sum('inferenceCalls'));
      assert.equal(result.incompleteWorlds,sum('incompleteWorlds'));assert.equal(result.fallbackCalls,calls.filter(decision=>decision.fallback).length);
      assert.equal(result.searchedCalls,calls.filter(decision=>decision.selectedCount>0).length);
      assert.equal(result.fullyComparedRootCalls,calls.filter(decision=>decision.selectedCount>0&&decision.comparedRoots===decision.legalRoots).length);
      for(const field of ['generationMs','inferenceMs','rolloutMs'])near(result[field],sum(field),`Result ${field}`);
      aggregate.games++;aggregate.cppReplayTransitions+=save.actions.length;aggregate.diceMacros+=dice.length;
      gameRows.push({arm,armIndex,mode,extrasPerRoot,evaluationIdentitySha256:identitySha256,seed,candidateSeat,score7,totals,margin:result.margin,cppReplayTransitions:save.actions.length,
        files:{result:{path:`${arm}/${tag}.json`,sha256:sha(resultBytes)},data:{path:`${arm}/${tag}.data.json.gz`,sha256:sha(dataBytes)},
          replay:{path:`${arm}/${tag}.replay.json`,sha256:sha(replayBytes)},protocol:{path:protocolFile,sha256:sha(protocolBytes)}},diceMacros:dice,candidateDiagnostics:candidateRows});
      console.log(JSON.stringify({verified:true,arm,seed,candidateSeat,transitions:save.actions.length,score7,totals}));
    }
  }
  assert.equal(aggregate.games,20);assert.equal(aggregate.diceMacros,360);
  // Verify the frozen runtime again after all replay checks.
  assert.deepEqual(Object.keys(frozen.files).sort(),runtimeFiles(root),'Frozen execution file inventory changed during verification');
  for(const [path,expected] of Object.entries(frozen.files))assert.equal(sha(readFileSync(resolve(root,path))),expected,`Frozen file changed during verification: ${path}`);
  const verification={passed:true,createdAt:new Date().toISOString(),purpose:'Independent archive replay and search/budget invariant checks; no search or training was run',
    executorManifest:{path:'executor-manifest.json',sha256:sha(frozenBytes)},frozenFilesChecked:frozenChecks.length,frozenFiles:frozenChecks,
    candidateSha256:build.wasmSha256,refereeSha256:expectedBaseline,modelSha256:expectedModel,aggregate,
    scope:['Every saved action is legal under the frozen 1041 C++ referee and has identical candidate-core transition',
      'Both seats seven score components and totals independently recomputed at C++ terminal state',
      'Every game has 18 complete dice macros and both C++/wall budget limits hold',
      'Full archive protocol and result identity hashes match the registered density experiment and saved worker protocol',
      'Search pool contains every legal root safety chain and the correct original-order zero/one extra quota; both arms infer the full pool',
      'Surviving candidates have equal committed world counts; final selection belongs to active visited candidates and maximizes their mean',
      'Exact candidate chains independently reach the same C++ terminal margin; first-world witnesses agree across matching archived states'],
    limitations:['Archived non-exact rollout trajectories are not stored. Their individual worlds cannot all be independently replayed by this archive-only checker. First outcomes are checked for integer terminal-margin form and consistency across identical archived states; exact terminal chains are replayed.',
      'Actual rollout calls can exceed committed outcome counts because exact values are reused and incomplete final common worlds are discarded. They are deliberately not equated.',
      'Generation-incomplete calls, fallback calls and post-reveal zero-comparison calls are retained in aggregate and per-call diagnostics. Passing invariants does not imply good playing strength.'],games:gameRows};
  writeFileSync(target,JSON.stringify(verification,null,2)+'\n');console.log(JSON.stringify({passed:true,output:target,...aggregate}));return verification;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await verifyPolicyProposals(process.argv[2]);
