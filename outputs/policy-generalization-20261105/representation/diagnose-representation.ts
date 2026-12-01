// Read-only representation audit. No model fitting, label-based input selection,
// or changes to the frozen training runtime. All state transitions use C++.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {instantiateCore,encodeAction} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';

const destination=dirname(fileURLToPath(import.meta.url));
const repository=resolve(destination,'../../..');
const source=resolve(repository,'outputs/policy-learning-probe-20261105/probe-fixtures.json');
const sourceDirectory=dirname(source),bytes=readFileSync(source),fixture=JSON.parse(bytes.toString());
const sha=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex');
const key=(x:unknown)=>JSON.stringify(x);
const average=(xs:number[])=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:0;
const fraction=(a:number,b:number)=>b?a/b:0;
const histogram=(xs:(string|number)[])=>Object.fromEntries([...new Set(xs)].sort((a,b)=>String(a).localeCompare(String(b),undefined,{numeric:true})).map(x=>[x,xs.filter(y=>x===y).length]));
const frozenFiles=['scripts/policy-core.hpp','scripts/value-neural-encoder.hpp'];
const frozenHashes=Object.fromEntries(frozenFiles.map(file=>[file,sha(readFileSync(resolve(repository,file)))]));
const referee=await instantiateCore(readFileSync(resolve(sourceDirectory,fixture.refereeCore.path)),()=>0);
const encoder=await instantiateCore(readFileSync(resolve(sourceDirectory,fixture.generatorCore.path)),()=>0);
assert.equal(sha(readFileSync(resolve(sourceDirectory,fixture.refereeCore.path))),fixture.refereeCore.sha256);
assert.equal(sha(readFileSync(resolve(sourceDirectory,fixture.generatorCore.path))),fixture.generatorCore.sha256);

type Sparse=[number,number][];
const mask=(1n<<64n)-1n;
function rolling(parent:bigint,field:number) {return (parent*0x9e3779b185ebca87n+BigInt(field>>>0)+0x85ebca77n)&mask;}
function slot(parent:bigint,dimension:number) {
  let mixed=rolling(parent,797);
  mixed=((mixed^(mixed>>33n))*0xff51afd7ed558ccdn)&mask;
  mixed=((mixed^(mixed>>33n))*0xc4ceb9fe1a85ec53n)&mask;
  mixed^=mixed>>33n;
  return {index:Number(mixed&BigInt(dimension-1)),sign:(mixed>>63n)?-1:1};
}
const projectionCache=new Map<string,{features:Sparse,bucketCount:number,tokenCount:number}>();
function independentActionFeatures(prefix:any[]) {
  const signature=key(prefix);
  if(projectionCache.has(signature))return projectionCache.get(signature)!;
  const x=Array(512).fill(0),buckets=new Set<number>();
  const add=(parent:bigint,value:number)=>{const {index,sign}=slot(parent,512);buckets.add(index);x[index]=Math.fround(x[index]+sign*value);};
  add(0x504c454en,Math.fround(prefix.length/80));
  prefix.forEach((action,step)=>encodeAction(action).forEach((value,field)=>add(rolling(rolling(rolling(0x504f4c49n,step),field),value),1)));
  const result={features:x.flatMap((v,i)=>v===0?[]:[[i,v] as [number,number]]),bucketCount:buckets.size,tokenCount:prefix.length*5+1};
  projectionCache.set(signature,result);return result;
}
function groups<T>(xs:T[],group:(x:T)=>string):T[][] {
  const map=new Map<string,T[]>();for(const x of xs){const k=group(x);if(!map.has(k))map.set(k,[]);map.get(k)!.push(x);}return [...map.values()];
}
function squaredDistance(a:Sparse,b:Sparse) {
  const difference=new Map(a);for(const [i,v] of b)difference.set(i,(difference.get(i)??0)-v);
  return [...difference.values()].reduce((sum,x)=>sum+x*x,0);
}
function stateFeatures(state:any) {
  const reader=encoder.run(state,4).reader;assert.deepEqual([reader.n(),reader.n()],[4096,3]);
  const result:Sparse[]=[];
  for(let p=0;p<2;p++){for(let j=0;j<7;j++)reader.n();const sparse:Sparse=[];for(let i=0;i<4096;i++){const v=reader.n();if(v!==0)sparse.push([i,v]);}result.push(sparse);}
  return result[state.actor];
}
const originCache=new Map<string,any>();let sourceTransitions=0,candidateTransitions=0;
function scenarioState(scenario:any) {
  const sourceKey=`${scenario.seed}:${scenario.step}`;
  if(!originCache.has(sourceKey)) {
    const replay=JSON.parse(readFileSync(resolve(sourceDirectory,scenario.replay),'utf8'));
    assert.equal(sha(readFileSync(resolve(sourceDirectory,scenario.replay))),scenario.replaySha256);
    let state=newGame(replay.config);
    for(const action of replay.actions.slice(0,scenario.step)){state=referee.advance(state,action);sourceTransitions++;}
    originCache.set(sourceKey,state);
  }
  const state=structuredClone(originCache.get(sourceKey));
  if(scenario.statePatch){const p=scenario.statePatch;assert.equal(state.players[p.player][p.resource],p.before);state.players[p.player][p.resource]=p.after;}
  assert.deepEqual(stateFeatures(state),scenario.stateFeatures);
  return state;
}
// log and steps are bookkeeping explicitly excluded by the state encoder.
// Keep every other Game field, including order, RNG, clock and array ordering.
const finalStateKey=(state:any)=>key({...state,log:[],steps:0});
const collisions:any[]=[];
const redundancies:any[]=[];
let candidates=0,duplicateGroups=0,duplicateCandidates=0,conflictingGroups=0,conflictingCandidates=0;
let unrankablePairs=0,regressionSquaredErrorLowerBound=0,uniformTieRegretLowerBound=0;
let endpointGroups=0,repeatedEndpointGroups=0,repeatedEndpointCandidates=0,redundantEndpointCandidates=0;
let endpointGroupsAcrossDifferentRoots=0,withinRootEndpointGroups=0,withinRootRedundantCandidates=0;
let commutingGroups=0,commutingCandidates=0,commutingPairs=0,commutingDistanceSum=0;
let endpointLengthVariantGroups=0,endpointLengthVariantCandidates=0;
let orderSensitiveBagGroups=0,orderSensitiveBagCandidates=0,orderSensitiveBagStrictPairs=0;
const orderSensitiveBagExamples:any[]=[];
let withinCandidateBucketCollisions=0,cancelledBuckets=0,actionTokens=0;

for(const scenario of fixture.scenarios) {
  const state=scenarioState(scenario),cache=new Map<string,any>([['',state]]),endpoints:any[]=[];
  const equivalent=groups<any>(scenario.candidates,c=>key(c.actionFeatures));
  let bestClassMean=-Infinity;
  for(const group of equivalent) {
    const margins=group.map(c=>c.margin),mean=average(margins);bestClassMean=Math.max(bestClassMean,mean);
    regressionSquaredErrorLowerBound+=margins.reduce((sum,y)=>sum+(y-mean)**2,0);
    if(group.length>1) {
      duplicateGroups++;duplicateCandidates+=group.length;
      const conflicting=new Set(margins).size>1;
      if(conflicting){conflictingGroups++;conflictingCandidates+=group.length;}
      for(let i=0;i<group.length;i++)for(let j=0;j<i;j++)unrankablePairs+=Number(group[i].margin!==group[j].margin);
      collisions.push({id:scenario.id,split:scenario.split,count:group.length,margins,conflicting,
        candidateIndices:group.map(c=>scenario.candidates.indexOf(c))});
    }
  }
  uniformTieRegretLowerBound+=Math.max(...scenario.candidates.map((c:any)=>c.margin))-bestClassMean;
  for(const [index,candidate] of scenario.candidates.entries()) {
    candidates++;
    const projection=independentActionFeatures(candidate.prefix);
    assert.deepEqual(projection.features,candidate.actionFeatures,'Action feature reconstruction disagrees with archived C++ output');
    actionTokens+=projection.tokenCount;
    withinCandidateBucketCollisions+=projection.tokenCount-projection.bucketCount;
    cancelledBuckets+=projection.bucketCount-projection.features.length;
    let end=state,prefixKey='';
    for(const action of candidate.prefix) {
      prefixKey+=key(action)+'\n';
      if(!cache.has(prefixKey)){cache.set(prefixKey,referee.advance(end,action));candidateTransitions++;}
      end=cache.get(prefixKey);
    }
    assert.equal(end.phase,'over');
    const score7=referee.scores(end);assert.deepEqual(score7,candidate.score7);
    endpoints.push({index,candidate,endpoint:finalStateKey(end),bag:key(candidate.prefix.map((a:any)=>key(a)).sort())});
  }
  const byEndpoint=groups<any>(endpoints,x=>x.endpoint);endpointGroups+=byEndpoint.length;
  for(const bag of groups<any>(endpoints,x=>x.bag)) if(new Set(bag.map(x=>x.candidate.margin)).size>1) {
    orderSensitiveBagGroups++;orderSensitiveBagCandidates+=bag.length;
    for(let i=0;i<bag.length;i++)for(let j=0;j<i;j++)orderSensitiveBagStrictPairs+=Number(bag[i].candidate.margin!==bag[j].candidate.margin);
    if(orderSensitiveBagExamples.length<5)orderSensitiveBagExamples.push({id:scenario.id,split:scenario.split,
      candidateIndices:bag.map(x=>x.index),margins:bag.map(x=>x.candidate.margin),prefixes:bag.map(x=>x.candidate.prefix)});
  }
  const byRootEndpoint=groups<any>(endpoints,x=>key([x.endpoint,x.candidate.prefix[0]]));
  withinRootEndpointGroups+=byRootEndpoint.length;
  withinRootRedundantCandidates+=endpoints.length-byRootEndpoint.length;
  for(const group of byEndpoint) if(group.length>1) {
    repeatedEndpointGroups++;repeatedEndpointCandidates+=group.length;redundantEndpointCandidates+=group.length-1;
    endpointGroupsAcrossDifferentRoots+=Number(new Set(group.map(x=>key(x.candidate.prefix[0]))).size>1);
    assert.equal(new Set(group.map(x=>x.candidate.margin)).size,1);
    const lengths=[...new Set(group.map(x=>x.candidate.prefix.length))];
    if(lengths.length>1){endpointLengthVariantGroups++;endpointLengthVariantCandidates+=group.length;}
    const sameBag=groups<any>(group,x=>x.bag).filter(g=>g.length>1);
    for(const permutations of sameBag) {
      commutingGroups++;commutingCandidates+=permutations.length;
      for(let i=0;i<permutations.length;i++)for(let j=0;j<i;j++){
        commutingPairs++;commutingDistanceSum+=Math.sqrt(squaredDistance(permutations[i].candidate.actionFeatures,permutations[j].candidate.actionFeatures));
      }
    }
    if(redundancies.length<20)redundancies.push({id:scenario.id,split:scenario.split,
      candidates:group.map(x=>x.index),lengths,margin:group[0].candidate.margin,commutingSubgroups:sameBag.map(g=>g.map(x=>x.index)),
      prefixes:group.slice(0,3).map(x=>x.candidate.prefix)});
  }
}
assert.equal(candidates,7906);

// Coverage below deliberately reads only stateFeatures, actionFeatures and
// prefixes from each predefined split. It never reads margins or bestMargin.
const meaningfulFields:Record<number,number[]>={0:[0,1],1:[0,1,2,3],2:[0,1],3:[0,1],4:[0,1],5:[0],6:[0,1,2,3],7:[0,1],8:[0,1],9:[0,1],10:[0,1,2],11:[0,1],12:[0],13:[0],14:[0]};
function inputInventory(split:string) {
  const scenarios=fixture.scenarios.filter((s:any)=>s.split===split);
  const stateDims=new Set<number>(),actionDims=new Set<number>(),stateValues=new Set<string>(),actionValues=new Set<string>();
  const prefixes=new Set<string>(),bags=new Set<string>(),vectors=new Set<string>(),stateVectors=new Set<string>();
  const positional=new Set<string>(),positionFree=new Set<string>(),typedPositional=new Set<string>(),typedFree=new Set<string>();
  const stateEntries:number[]=[],actionEntries:number[]=[],lengths:number[]=[],positionTokenList:string[]=[],freeTokenList:string[]=[],typedPositionList:string[]=[],typedFreeList:string[]=[],prefixList:string[]=[],bagList:string[]=[],vectorList:string[]=[];
  let unusedFieldOccurrences=0,fieldOccurrences=0;
  const actionPositions=new Map<string,Set<number>>();
  for(const s of scenarios) {
    stateVectors.add(key(s.stateFeatures));
    for(const [i,v] of s.stateFeatures){stateDims.add(i);stateValues.add(`${i}:${v}`);stateEntries.push(i);}
    for(const c of s.candidates) {
      const p=key(c.prefix),bag=key(c.prefix.map((a:any)=>key(a)).sort()),vector=key(c.actionFeatures);
      prefixes.add(p);bags.add(bag);vectors.add(vector);prefixList.push(p);bagList.push(bag);vectorList.push(vector);lengths.push(c.prefix.length);
      for(const [i,v] of c.actionFeatures){actionDims.add(i);actionValues.add(`${i}:${v}`);actionEntries.push(i);}
      for(const [step,action] of c.prefix.entries()) {
        const encoded=encodeAction(action),type=encoded[0],signature=key(action);
        if(!actionPositions.has(signature))actionPositions.set(signature,new Set());actionPositions.get(signature)!.add(step);
        for(const [field,value] of encoded.entries()) {
          fieldOccurrences++;if(!meaningfulFields[type].includes(field))unusedFieldOccurrences++;
          const pos=`${step}:${field}:${value}`,free=`${field}:${value}`;
          positional.add(pos);positionFree.add(free);positionTokenList.push(pos);freeTokenList.push(free);
          if(meaningfulFields[type].includes(field)) {
            const typedPos=`${step}:${type}:${field}:${value}`,typed=`${type}:${field}:${value}`;
            typedPositional.add(typedPos);typedFree.add(typed);typedPositionList.push(typedPos);typedFreeList.push(typed);
          }
        }
      }
    }
  }
  return {scenarios:scenarios.length,stateDims,actionDims,stateValues,actionValues,prefixes,bags,vectors,stateVectors,
    positional,positionFree,typedPositional,typedFree,stateEntries,actionEntries,lengths,positionTokenList,freeTokenList,
    typedPositionList,typedFreeList,prefixList,bagList,vectorList,unusedFieldOccurrences,fieldOccurrences,actionPositions};
}
const train=inputInventory('train'),validation=inputInventory('validation');
const novelty=(xs:Iterable<any>,seen:Set<any>)=>{const values=[...xs],unseen=values.filter(x=>!seen.has(x));return {total:values.length,unseen:unseen.length,unseenFraction:fraction(unseen.length,values.length)};};
const describe=(i:ReturnType<typeof inputInventory>)=>({scenarios:i.scenarios,candidates:i.lengths.length,
  activeStateDimensions:i.stateDims.size,activeActionDimensions:i.actionDims.size,stateIndexValuePairs:i.stateValues.size,actionIndexValuePairs:i.actionValues.size,
  uniquePrefixes:i.prefixes.size,uniqueActionBags:i.bags.size,uniqueActionVectors:i.vectors.size,uniqueStateVectors:i.stateVectors.size,
  positionalRawTokens:i.positional.size,positionFreeRawTokens:i.positionFree.size,typedPositionalMeaningfulTokens:i.typedPositional.size,typedPositionFreeMeaningfulTokens:i.typedFree.size,
  prefixLength:{minimum:Math.min(...i.lengths),maximum:Math.max(...i.lengths),mean:average(i.lengths),histogram:histogram(i.lengths)},
  unusedActionFieldOccurrences:i.unusedFieldOccurrences,actionFieldOccurrences:i.fieldOccurrences,unusedActionFieldFraction:fraction(i.unusedFieldOccurrences,i.fieldOccurrences),
  distinctActionsAppearingAtMultiplePositions:[...i.actionPositions.values()].filter(s=>s.size>1).length,
  distinctActions:i.actionPositions.size});
const coverage={usesLabels:false,uniqueBaseSeeds:{train:new Set(fixture.scenarios.filter((s:any)=>s.split==='train').map((s:any)=>s.seed)).size,
  validation:new Set(fixture.scenarios.filter((s:any)=>s.split==='validation').map((s:any)=>s.seed)).size},
  train:describe(train),validation:describe(validation),validationRelativeToTrain:{
  stateDimensionNovelty:novelty(validation.stateDims,train.stateDims),actionDimensionNovelty:novelty(validation.actionDims,train.actionDims),
  stateEntryWeightedDimensionNovelty:novelty(validation.stateEntries,train.stateDims),actionEntryWeightedDimensionNovelty:novelty(validation.actionEntries,train.actionDims),
  stateIndexValueNovelty:novelty(validation.stateValues,train.stateValues),actionIndexValueNovelty:novelty(validation.actionValues,train.actionValues),
  prefixNovelty:novelty(validation.prefixList,train.prefixes),actionBagNovelty:novelty(validation.bagList,train.bags),actionVectorNovelty:novelty(validation.vectorList,train.vectors),
  positionalRawTokenNovelty:novelty(validation.positionTokenList,train.positional),positionFreeRawTokenNovelty:novelty(validation.freeTokenList,train.positionFree),
  typedPositionalTokenNovelty:novelty(validation.typedPositionList,train.typedPositional),typedPositionFreeTokenNovelty:novelty(validation.typedFreeList,train.typedFree)}};

const resources=['food','iron','pearl','coin','seal','point'];
const contextChanges=fixture.scenarios.filter((s:any)=>s.statePatch).map((s:any)=>{
  const base=fixture.scenarios.find((b:any)=>b.seed===s.seed&&!b.statePatch),patch=s.statePatch;
  assert.ok(base);
  const before=new Map<number,number>(base.stateFeatures),after=new Map<number,number>(s.stateFeatures);
  const changed=[...new Set([...before.keys(),...after.keys()])].filter(i=>(before.get(i)??0)!==(after.get(i)??0));
  const relative=patch.player===s.actor?0:1,resourceIndex=resources.indexOf(patch.resource);
  const direct=slot(rolling(rolling(rolling(30n,relative),0),resourceIndex),4096);
  const scale=resourceIndex<3?7:resourceIndex===3?20:resourceIndex===4?5:50;
  const expectedDelta=direct.sign*(patch.after-patch.before)/scale;
  const actualDelta=(after.get(direct.index)??0)-(before.get(direct.index)??0);
  const shared=s.candidates.filter((c:any)=>base.candidates.some((a:any)=>key(a.prefix)===key(c.prefix)));
  for(const c of shared){const original=base.candidates.find((a:any)=>key(a.prefix)===key(c.prefix));assert.deepEqual(c.actionFeatures,original.actionFeatures);}
  return {id:s.id,split:s.split,patch,changedStateDimensions:changed.length,
    stateFeaturesDistinct:key(s.stateFeatures)!==key(base.stateFeatures),directResourceIndex:direct.index,expectedDirectDelta:expectedDelta,actualDirectDelta:actualDelta,
    directResourcePreserved:Math.abs(expectedDelta-actualDelta)<1e-5,sharedActionPrefixes:shared.length,allSharedActionFeaturesUnchanged:true,
    stateInputL2:Math.sqrt(s.stateFeatures.reduce((sum:number,[,v]:[number,number])=>sum+v*v,0)),
    changeL2:Math.sqrt(squaredDistance(s.stateFeatures,base.stateFeatures))};
});
const contextPairs=fixture.contextPairs.map((pair:any)=>{
  const [a,b]=pair.scenarioIds.map((id:string)=>fixture.scenarios.find((s:any)=>s.id===id));
  const difference=Math.sqrt(squaredDistance(a.stateFeatures,b.stateFeatures));
  for(let i=0;i<2;i++)assert.deepEqual(a.candidates[pair.candidateIndices[0][i]].actionFeatures,b.candidates[pair.candidateIndices[1][i]].actionFeatures);
  return {id:pair.id,split:pair.split,stateFeatureL2:difference,stateInputsDistinguishable:difference>0,
    sharedComparedActionFeaturesUnchanged:true,patches:[a.statePatch,b.statePatch],
    note:'These original pairs may change two resource fields; they are not the separate one-field causal probe.'};
});
for(const [file,hash] of Object.entries(frozenHashes))assert.equal(sha(readFileSync(resolve(repository,file))),hash,'Frozen runtime file was modified');
const result={passed:true,scope:'Read-only representation audit; not a training run or playing-strength evaluation',
  sourceFixture:source,sourceFixtureSha256:sha(bytes),frozenSourceHashes:frozenHashes,scenarios:fixture.scenarios.length,candidates,
  actionEncodingReconstructedForEveryCandidate:true,
  sameStateCollision:{duplicateActionFeatureGroups:duplicateGroups,duplicateCandidates,conflictingMarginGroups:conflictingGroups,conflictingCandidates,
    strictMarginPairsThatCannotBeRanked:unrankablePairs,marginRegressionMSELowerBound:regressionSquaredErrorLowerBound/candidates,
    meanExpectedRegretLowerBoundForSoftmaxTies:uniformTieRegretLowerBound/fixture.scenarios.length,
    note:'Identical full state/action vectors force equal logits. The regret bound treats equal logits as uniform within the class, not an external deterministic candidate-index tie break.',details:collisions},
  tokenHashing:{totalTokenOccurrences:actionTokens,withinCandidateSharedBucketOccurrences:withinCandidateBucketCollisions,
    sharedBucketFraction:fraction(withinCandidateBucketCollisions,actionTokens),cancelledBuckets,
    note:'Individual hash-bucket sharing is not a full-vector collision and did not make candidates indistinguishable in this fixture.'},
  labelIrrelevantSequenceVariation:{exactEndpointGroups:endpointGroups,repeatedEndpointGroups,repeatedEndpointCandidates,
    redundantCandidatesBeyondOnePerEndpoint:redundantEndpointCandidates,redundantCandidateFraction:fraction(redundantEndpointCandidates,candidates),
    endpointGroupsAcrossDifferentRoots,withinRootEndpointGroups,withinRootRedundantCandidates,
    withinRootRedundantCandidateFraction:fraction(withinRootRedundantCandidates,candidates),
    groupsWithMultiplePrefixLengths:endpointLengthVariantGroups,candidatesInLengthVariantGroups:endpointLengthVariantCandidates,
    sameEndpointAndSameActionMultisetGroups:commutingGroups,candidatesInCommutingGroups:commutingCandidates,commutingPairs,
    meanActionFeatureL2ForCommutingPairs:commutingDistanceSum/Math.max(1,commutingPairs),
    exactEndpointDefinition:'Entire C++-returned Game JSON except log and steps; retains all other fields, RNG, clock, occupied positions and array order',examples:redundancies},
  orderCannotBeDiscarded:{sameBagGroupsWithDifferentMargins:orderSensitiveBagGroups,candidates:orderSensitiveBagCandidates,strictMarginPairs:orderSensitiveBagStrictPairs,
    note:'An order-independent bag alone loses information: choose/stop refer to the currently pending effect. Append a semantic sharing channel, rather than replacing the ordered stream.',examples:orderSensitiveBagExamples},
  inputCoverage:coverage,publicContext:{patchedScenarios:contextChanges.length,testedResourceFields:[...new Set(contextChanges.map((c:any)=>c.patch.resource))],changes:contextChanges,pairs:contextPairs,
    allDirectResourceChangesPreserved:contextChanges.every((x:any)=>x.directResourcePreserved),allPatchedStateInputsDistinct:contextChanges.every((x:any)=>x.stateFeaturesDistinct),
    note:'The action stream intentionally stays identical for the same commands. Public resources enter the state input, which is sufficient to distinguish these tested contexts; this does not prove the network learns the interaction.'},
  cppRechecks:{sourceTransitions,candidateTransitions,terminalCandidatesRechecked:candidates,terminalScoreComponentsRechecked:true},
  recommendations:[
    'Do not enlarge the action hash merely to fix full-vector collisions: none occurred in these 7,906 candidates.',
    'For a separately versioned experiment, append a small order-independent bag of typed meaningful action fields alongside the existing sequence; preserve sequence features for genuinely ordered choices.',
    'Exclude structurally unused zero padding from that new semantic channel; field values that are meaningful zeros must remain.',
    'Do not replace the sequence by an unordered bag: identical command multisets sometimes have different terminal margins because local choice indices refer to different pending effects.',
    'First test deduplicating exact public endpoints within each legal root at deterministic completed boundaries. Preserve every legal root; reveal boundaries must never use the sampled card or hidden-future endpoint. Do not use terminal margin labels to choose representatives.',
    'If the semantic channel still generalizes poorly, add C++-computed public resource/payment/piece-position deltas for deterministic prefixes, stopping at the first reveal. Choose this schema before looking at validation labels.'
  ],limitations:['This audit identifies representation redundancy, not the causal reason for held-out learning failure.',
    'The complete probe contains 36 base seeds and 12 closely related resource perturbations; 7,906 candidates are not 7,906 independent public states.',
    'Resource preservation was checked empirically for the available food/iron perturbations, not every possible public-state variable.'],completedAt:new Date().toISOString()};
writeFileSync(resolve(destination,'representation-audit.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,sameStateCollision:{...result.sameStateCollision,details:undefined},
  labelIrrelevantSequenceVariation:{...result.labelIrrelevantSequenceVariation,examples:undefined},publicContext:{...result.publicContext,changes:undefined,pairs:undefined}},null,2));
