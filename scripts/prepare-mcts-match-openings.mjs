import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {newGame} from '../src/game/engine.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {chooseOpeningLink} from './opening-link.ts';

const out=resolve(process.argv[2]??'outputs/mcts-reply-ab-v1');
const baseline=resolve(process.argv[3]??'outputs/mcts-continuation-ab-20261121');
const directory=join(out,'opening-prefixes');
const seeds=[6112401,6112402,6112403,6112404,6112405];
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const frozen=read(join(baseline,'mcts-build.json'));
const binary=readFileSync(join(baseline,'opening-before.wasm')), rules=readFileSync(join(baseline,'rules.wasm'));
assert.equal(sha(binary),frozen.builds['opening-before'].wasmSha256);
assert.equal(sha(rules),frozen.rulesHash);
const baseConfig={difficulty:'normal',humanFirst:true,dieSetup:'random-v1',yardSetup:'random'};
const outputFile=seed=>join(directory,seed+'.json');
function atomic(path,value){
  const temp=path+'.'+process.pid+'.tmp';
  writeFileSync(temp,JSON.stringify(value)+'\n');
  renameSync(temp,path);
}
function stateHash(state) {
  const {log,...ruleState}=state;
  return sha(JSON.stringify(ruleState));
}
async function generate(seed) {
  assert(seeds.includes(seed));
  const config={...baseConfig,seed};
  const referee=await instantiateCore(rules);
  const cores=await Promise.all([instantiateCore(binary),instantiateCore(binary)]);
  const actions=[],decisions=[];
  let state=newGame(config);
  while(state.round===1) {
    let action;
    if(state.phase==='round'){
      action={type:'next'};
      decisions.push(null);
    } else {
      const started=performance.now(), cpu=process.cpuUsage();
      const decision=chooseOpeningLink(cores[state.actor],state,true);
      const wallMs=performance.now()-started, used=process.cpuUsage(cpu);
      decisions.push({step:actions.length,seat:state.actor,round:state.round,turn:state.turn,phase:state.phase,
        search:'opening-link',cpuMs:(used.user+used.system)/1000,wallMs,...decision});
      action=decision.action;
    }
    assert(referee.actions(state).some(a=>JSON.stringify(a)===JSON.stringify(action)));
    state=referee.advance(state,action);
    actions.push(action);
    assert(actions.length<900);
  }
  assert.equal(actions.filter(a=>a.type==='place').length,6);
  assert.equal(state.round,2);
  assert.equal(state.turn,0);
  const record={config,seed,openingSha256:sha(binary),rulesSha256:sha(rules),completeDieBudgetMs:5000,
    actions,decisions,actionHash:sha(JSON.stringify(actions)),round2StateHash:stateHash(state)};
  atomic(outputFile(seed),record);
}
mkdirSync(directory,{recursive:true});
if(process.argv[4]==='worker') {
  await generate(Number(process.argv[5]));
} else {
  const pending=seeds.filter(seed=>!existsSync(outputFile(seed)));
  async function lane(){
    while(pending.length){
      const seed=pending.shift();
      await new Promise((ok,fail)=>{
        const child=spawn(process.execPath,[fileURLToPath(import.meta.url),out,baseline,'worker',String(seed)],{stdio:'inherit'});
        child.on('error',fail);child.on('exit',code=>code===0?ok():fail(Error('Failed to prepare seed '+seed)));
      });
    }
  }
  await Promise.all(Array.from({length:4},lane));
  const referee=await instantiateCore(rules);
  const files={};
  for(const seed of seeds){
    const file=outputFile(seed),record=read(file);
    assert.deepEqual(record.config,{...baseConfig,seed});
    assert.equal(record.openingSha256,sha(binary));assert.equal(record.rulesSha256,sha(rules));
    assert.equal(record.actionHash,sha(JSON.stringify(record.actions)));
    assert.equal(record.decisions.length,record.actions.length);
    let state=newGame(record.config);
    for(const [i,a] of record.actions.entries()){
      assert.equal(state.round,1);
      const decision=record.decisions[i];
      if(decision===null)assert.deepEqual(a,{type:'next'});else{
        assert.equal(decision.seat,state.actor);assert.equal(decision.step,i);assert.deepEqual(decision.action,a);
      }
      assert(referee.actions(state).some(x=>JSON.stringify(x)===JSON.stringify(a)));
      state=referee.advance(state,a);
    }
    assert.equal(state.round,2);assert.equal(state.turn,0);assert.equal(stateHash(state),record.round2StateHash);
    files[seed]={file:seed+'.json',sha256:sha(readFileSync(file)),actionHash:record.actionHash,
      round2StateHash:record.round2StateHash,steps:record.actions.length};
  }
  atomic(join(directory,'manifest.json'),{schema:1,seeds,openingSha256:sha(binary),rulesSha256:sha(rules),completeDieBudgetMs:5000,files});
  console.log('Verified five opening prefixes and second-round states.');
}
