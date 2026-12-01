// Reproducible isolated C++ integration fixtures. Never overwrites an archive.
// node --experimental-strip-types tests/build-policy-fixtures.ts FROZEN_DIR OUT_DIR
import assert from 'node:assert/strict';
import {copyFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame,DEFAULT_CONFIG} from '../src/game/engine.ts';
import {policyCandidates} from '../scripts/policy-selfplay.ts';

export function policyFixtureState(food=1) {
  const state=newGame({...DEFAULT_CONFIG,seed:29101});
  state.phase='resolve';state.round=2;state.turn=2;state.actor=0;state.draftOrder=[];
  state.pending=[{kind:'resource',n:2},{kind:'endTurn'}];
  state.players.forEach(p=>{p.seal=0;p.food=1;p.iron=1;p.pearl=3;p.turns=1;});
  state.players[0].food=food;
  return state;
}

if(process.argv[1]&&resolve(process.argv[1])===resolve(import.meta.filename)) {
  const frozen=resolve(process.argv[2]??''),out=resolve(process.argv[3]??'');
  assert.ok(process.argv[2]&&process.argv[3],'Expected FROZEN_DIR OUT_DIR');
  assert.ok(!existsSync(out),'Fixtures require a fresh output directory');
  mkdirSync(out,{recursive:true});
  const matrix=(rows:number)=>Array.from({length:rows},()=>Array(16).fill(0));
  const blank=(version:number)=>({architecture:[4096,512,16,1],featureVersion:3,policyVersion:version,
    ...(version===2?{head:'bilinear-tanh',scoreScale:2}:{}),ws:matrix(4096),wa:matrix(512),b1:Array(16).fill(0),w2:Array(16).fill(0),b2:0});
  function build(name:string,model:unknown) {
    const dir=join(out,name);mkdirSync(dir);
    for(const filename of ['baseline-source.cpp','baseline-build.json'])copyFileSync(join(frozen,filename),join(dir,filename));
    writeFileSync(join(dir,'policy-model.json'),JSON.stringify(model)+'\n');
    const result=spawnSync(process.execPath,['scripts/build-policy-core.mjs',dir],{stdio:'inherit'});
    if(result.error)throw result.error;
    assert.equal(result.status,0,`Could not build ${name}`);
  }
  build('zero',blank(1));
  const zero=await instantiateCore(readFileSync(join(out,'zero','after.wasm')));
  const options={width:32,count:32,maxNodes:50000,totalMacroBudgetMs:0,salt:0,temperature:1,unitRandom:.36};
  const low=policyCandidates(zero,policyFixtureState(),options);
  const high=policyCandidates(zero,policyFixtureState(6),options);
  assert.deepEqual(low.candidates.map(c=>c.actionFeatures),high.candidates.map(c=>c.actionFeatures),'Context states need identical candidate inputs');
  const ranges=Array.from({length:512},(_,index)=>{
    const xs=low.candidates.map(c=>c.actionFeatures.find(([i])=>i===index)?.[1]??0);
    return {index,range:Math.max(...xs)-Math.min(...xs)};
  }).sort((a,b)=>b.range-a.range);
  const actionIndex=ranges[0].index;assert.ok(ranges[0].range>0);
  const linear={...blank(1),testActionFeatureIndex:actionIndex};
  linear.b1[0]=100;linear.wa[actionIndex][0]=2;linear.w2[0]=3;linear.b2=-300;
  build('linear',linear);
  build('v2zero',blank(2));
  const stateDifferences=Array.from({length:4096},(_,index)=>{
    const a=low.stateFeatures.find(([i])=>i===index)?.[1]??0;
    const b=high.stateFeatures.find(([i])=>i===index)?.[1]??0;
    return {index,a,b,difference:Math.abs(b-a)};
  }).sort((a,b)=>b.difference-a.difference);
  const {index:stateIndex,a,b}=stateDifferences[0];assert.ok(a!==b);
  const context={...blank(2),testActionFeatureIndex:actionIndex,testStateFeatureIndex:stateIndex,
    testContextFood:[1,6],testStateFeatureValues:[a,b]};
  for(let j=0;j<16;j++) {
    const slope=(j+1)/8;
    context.ws[stateIndex][j]=slope*2/(b-a);
    context.b1[j]=-slope*(a+b)/(b-a);
    context.wa[actionIndex][j]=slope;
    context.w2[j]=1/(j+1);
  }
  build('v2context',context);
  console.log(`WC_POLICY_CORE_FIXTURES=${out} node --experimental-strip-types --test tests/policy-core.test.ts`);
}
