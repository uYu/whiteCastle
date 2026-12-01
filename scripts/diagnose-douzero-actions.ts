// Diagnostic transport only: legal moves, transitions, feature extraction,
// hidden-world sampling, rollout and score calculation all stay in C++.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';
import {instantiateCore,encodeAction} from '../src/game/wasm/bridge.ts';
import type {Game,Action} from '../src/game/types.ts';
import {newGame} from '../src/game/engine.ts';
import {candidates,operation} from './douzero-worker.ts';

const dir=resolve(process.argv[2]),check=process.argv.includes('--check');
const linked=readFileSync(resolve(dir,'linked.wasm'));
const strong=readFileSync('outputs/uct-uniform-20261107/frozen/strongest-legacy.wasm');
const roll=readFileSync(resolve(dir,'rollout.wasm'));
const key=(a:unknown)=>JSON.stringify(a);
const revealed=(a:Game,b:Game)=>a.rng!==b.rng||a.decks.some((d,i)=>d.length!==b.decks[i].length);
const boundary=(a:Game,b:Game)=>b.phase==='over'||b.phase==='round'||b.actor!==a.actor||b.turn!==a.turn||b.round!==a.round||(a.phase==='draft'&&b.phase==='turn');
const encodePaths=(paths:Action[][])=>[paths.length,...paths.flatMap(path=>[path.length,...path.flatMap(encodeAction)])];
const core=await instantiateCore(linked),roller=await instantiateCore(roll);

function pathFeatures(state:Game,paths:Action[][]){
 const r=operation(core,state,20,encodePaths(paths));assert.equal(r.n(),paths.length);
 const result=paths.map(path=>{assert.equal(r.n(),path.length);return path.map(()=>Array.from({length:7},()=>r.n()));});
 assert.equal(r.index,r.values.length);return result;
}
function outcomes(state:Game,paths:Action[][],worlds:number){
 const r=operation(roller,state,20,[worlds,...encodePaths(paths)]);
 assert.equal(r.n(),worlds);assert.equal(r.n(),paths.length);
 const result=Array.from({length:worlds},()=>paths.map(()=>{
  const valid=!!r.n(),margin=r.n(),winner=r.n(),nodes=r.n();
  const scores=Array.from({length:2},()=>Array.from({length:7},()=>r.n()));
  return {valid,margin,winner,nodes,scores};
 }));assert.equal(r.index,r.values.length);return result;
}

if(check){
 const frozen=await instantiateCore(readFileSync('outputs/douzero-action-links-20261109/core/after.wasm'),()=>0);
 const deterministic=await instantiateCore(linked,()=>0);
 let state=newGame({seed:924011,difficulty:'normal',humanFirst:true,yardSetup:'random'}),checked=0;
 // Exact candidate and arbitrary-path feature agreement, including hypothetical
 // changing pending indices. Every generated proposal is validated by C++.
 while(state.phase!=='over'){
  const p=candidates(deterministic,state,32,40,checked+1),old=candidates(frozen,state,32,40,checked+1);
  assert.deepEqual(p,old);
  assert.deepEqual(pathFeatures(state,p.plans.map(x=>x.path)),p.plans.map(x=>x.features));
  const legal=core.actions(state);state=core.advance(state,legal[(checked*7+3)%legal.length]);checked++;
 }
 const r=outcomes(state,[[],[]],2),scores=core.scores(state),margin=scores[state.actor].reduce((a,b)=>a+b,0)-scores[1-state.actor].reduce((a,b)=>a+b,0);
 assert.ok(r.flat().every(x=>x.valid&&x.margin===margin&&key(x.scores)===key(scores)));
 const start=newGame({seed:924012,difficulty:'normal',humanFirst:true,yardSetup:'random'});
 const paths=candidates(core,start,0,40,99).plans.slice(0,2).map(x=>x.path),a=outcomes(start,paths,1);
 const hidden=structuredClone(start);hidden.rng^=123456;hidden.config.seed+=333;hidden.decks.forEach(d=>d.reverse());
 const b=outcomes(hidden,paths,1);assert.deepEqual(a,b);assert.ok(a.flat().every(x=>x.valid));
 console.log(JSON.stringify({checkedStates:checked,arbitraryPathFeaturesEqual:true,frozenCandidatesEqual:true,terminalScoresEqual:true,hiddenPermutationInvariant:true}));
}else if(process.argv.includes('--replay-win-audit')){
 const lines=createInterface({input:process.stdin,crlfDelay:Infinity});const input=lines[Symbol.asyncIterator]();
 const emit=(m:unknown)=>process.stdout.write(JSON.stringify(m)+'\n');
 const saved=JSON.parse((await input.next()).value!);let state=newGame(saved.config),cursor=0,salt=saved.seed|0;
 const turnCounts=[0,0,0],audits:any[]=[];
 while(state.phase!=='over'){
  const legal=core.actions(state);let path:Action[];
  if(state.actor===saved.seat&&legal.length>1){
   salt=(Math.imul(salt,1664525)+1013904223)|0;
   const p=candidates(core,state,32,40,salt),matches=p.plans.map((plan,index)=>({plan,index})).filter(({plan})=>key(plan.path)===key(saved.replay.slice(cursor,cursor+plan.path.length)));
   assert.equal(matches.length,1,'The actual stored action prefix must identify exactly one original candidate');
   const selected=matches[0].index;path=matches[0].plan.path;
   if(state.phase==='turn'&&++turnCounts[state.round-1]===2){
    const original=saved.probes.find((x:any)=>x.round===state.round);assert.equal(original.selected,selected);assert.equal(original.candidates,p.plans.length);
    emit({type:'act',entities:p.entities,actions:p.plans.map(x=>x.features)});
    const score=JSON.parse((await input.next()).value!);assert.equal(score.index,selected);
    const rows=outcomes(state,p.plans.map(x=>x.path),4);assert.ok(rows.flat().every(x=>x.valid));
    const wins=rows.map(w=>w.map(x=>Number(x.winner===state.actor)));
    const means=p.plans.map((_,i)=>rows.reduce((s,w)=>s+w[i].margin,0)/4);
    assert.equal(means[selected],original.selectedReferenceMargin);assert.equal(Math.max(...means),original.bestReferenceMargin);
    const trainMargin=p.plans.map((_,i)=>(rows[0][i].margin+rows[1][i].margin)/2);
    const trainWin=p.plans.map((_,i)=>(wins[0][i]+wins[1][i])/2);
    const heldoutWin=p.plans.map((_,i)=>(wins[2][i]+wins[3][i])/2);
    const allWin=p.plans.map((_,i)=>wins.reduce((s,w)=>s+w[i],0)/4);
    const bestMargin=trainMargin.indexOf(Math.max(...trainMargin));
    const bestWin=trainWin.reduce((best,x,i)=>x>trainWin[best]||(x===trainWin[best]&&trainMargin[i]>trainMargin[best])?i:best,0);
    const q=score.q,rank=(v:number[])=>v.map(x=>v.filter(y=>y<x).length+(v.filter(y=>y===x).length-1)/2);
    const a=rank(q),b=rank(allWin),am=a.reduce((s,x)=>s+x,0)/a.length,bm=b.reduce((s,x)=>s+x,0)/b.length;
    const den=Math.sqrt(a.reduce((s,x)=>s+(x-am)**2,0)*b.reduce((s,x)=>s+(x-bm)**2,0));
    audits.push({round:state.round,candidates:p.plans.length,selectedWinRate:allWin[selected],bestWinRate:Math.max(...allWin),
     allCandidatesLose:Math.max(...allWin)===0,flatWinRate:Math.max(...allWin)===Math.min(...allWin),
     selectedWinRateRank:1+allWin.filter(x=>x>allWin[selected]).length,
     qWinRankCorrelation:den?a.reduce((s,x,i)=>s+(x-am)*(b[i]-bm),0)/den:null,
     marginRerankHeldoutWinGain:heldoutWin[bestMargin]-heldoutWin[selected],
     winRerankHeldoutWinGain:heldoutWin[bestWin]-heldoutWin[selected]});
   }
  }else path=[saved.replay[cursor]];
  for(const action of path){assert.equal(key(action),key(saved.replay[cursor++]));state=core.advance(state,action);}
 }
 assert.equal(cursor,saved.replay.length);assert.deepEqual(core.scores(state),saved.scores);assert.equal(audits.length,3);
 emit({type:'win-audit',audits});lines.close();
}else{
 const input=createInterface({input:process.stdin,crlfDelay:Infinity})[Symbol.asyncIterator]();
 const emit=(m:unknown)=>process.stdout.write(JSON.stringify(m)+'\n');
 const request=async(m:unknown)=>{emit(m);const row=await input.next();if(row.done)throw Error('Controller disconnected');return JSON.parse(row.value);};
 const task=JSON.parse((await input.next()).value!);
 const baseline=await instantiateCore(strong);
 const config={seed:task.seed,difficulty:'normal' as const,humanFirst:true,yardSetup:'random' as const};
 let state=newGame(config),salt=task.seed|0,macroStart=performance.now(),macroActive=false;
 const replay:Action[]=[],probes:any[]=[],turnCounts=[0,0,0];
 for(let step=0;state.phase!=='over';step++){
  assert.ok(step<3000);const before=state,legal=core.actions(state);assert.ok(legal.length);
  if(!macroActive){macroStart=performance.now();macroActive=true;}
  let path:Action[];
  if(state.actor===task.seat&&legal.length>1){
   salt=(Math.imul(salt,1664525)+1013904223)|0;
   const remaining=Math.max(0,5000-(performance.now()-macroStart));
   const p=candidates(core,state,remaining>100?32:0,Math.min(40,Math.floor(remaining/10)),salt);
   const select=await request({type:'act',entities:p.entities,actions:p.plans.map(x=>x.features)});
   path=p.plans[select.index].path;
   if(state.phase==='turn'&&++turnCounts[state.round-1]===2){
    const probeStarted=performance.now();
    // The reference teacher has its own normal 5s macro budget. Its pre-reveal
    // prefix is scored on the same original observation as the sampled pool.
    const teacher=await instantiateCore(strong);let current=state;const expert:Action[]=[];
    for(let j=0;j<80;j++){
     const available=core.actions(current);const action=available.length===1?available[0]:teacher.choose(current).action;
     expert.push(action);const next=core.advance(current,action);
     if(revealed(current,next)||boundary(state,next)){current=next;break;}current=next;
    }
    assert.ok(expert.length&&expert.length<=80);
    const features=pathFeatures(state,[expert])[0];
    const score=await request({type:'probe-score',entities:p.entities,actions:[...p.plans.map(x=>x.features),features]});
    assert.equal(select.index,score.q.slice(0,-1).indexOf(Math.max(...score.q.slice(0,-1))));
    const started=performance.now(),rows=outcomes(state,[...p.plans.map(x=>x.path),expert],task.worlds);
    const complete=rows.filter(w=>w.every(x=>x.valid));assert.equal(complete.length,task.worlds,'Only full common-world batches are accepted');
    const means=score.q.map((_:number,i:number)=>complete.reduce((s,w)=>s+w[i].margin,0)/complete.length);
    const selected=select.index,best=means.slice(0,-1).indexOf(Math.max(...means.slice(0,-1))),expertIndex=p.plans.findIndex(x=>key(x.path)===key(expert));
    const qExpert=score.q.at(-1),q=score.q.slice(0,-1);
    const discovery=score.q.map((_:number,i:number)=>(complete[0][i].margin+complete[1][i].margin)/2);
    const heldout=score.q.map((_:number,i:number)=>(complete[2][i].margin+complete[3][i].margin)/2);
    const discoveredBest=discovery.slice(0,-1).indexOf(Math.max(...discovery.slice(0,-1)));
    const rank=(values:number[])=>values.map(x=>values.filter(y=>y<x).length+(values.filter(y=>y===x).length-1)/2);
    const correlation=(a:number[],b:number[])=>{const am=a.reduce((s,x)=>s+x,0)/a.length,bm=b.reduce((s,x)=>s+x,0)/b.length;
     const numerator=a.reduce((s,x,i)=>s+(x-am)*(b[i]-bm),0),denominator=Math.sqrt(a.reduce((s,x)=>s+(x-am)**2,0)*b.reduce((s,x)=>s+(x-bm)**2,0));return denominator?numerator/denominator:0;};
    const summary={round:state.round,turn:state.turn,roots:p.roots,candidates:p.plans.length,
     selected,best,expertIndex,expertPresent:expertIndex>=0,expertRootPresent:p.plans.some(x=>key(x.path[0])===key(expert[0])),
     selectedRootMatchesExpert:key(path[0])===key(expert[0]),
     selectedQ:q[selected],expertQ:qExpert,expertQRank:1+q.filter((x:number)=>x>qExpert).length,
     selectedReferenceMargin:means[selected],bestReferenceMargin:means[best],expertReferenceMargin:means.at(-1),
     rankingGap:means[best]-means[selected],coverageGap:Math.max(0,means.at(-1)!-means[best]),
     selectedReferenceRank:1+means.slice(0,-1).filter((x:number)=>x>means[selected]).length,
     heldoutSelectedMargin:heldout[selected],heldoutDiscoveredBestMargin:heldout[discoveredBest],heldoutExpertMargin:heldout.at(-1),
     heldoutRankingGain:heldout[discoveredBest]-heldout[selected],heldoutExpertGain:heldout.at(-1)!-heldout[selected],
     candidateRankCorrelation:correlation(rank(q),rank(means.slice(0,-1))),qRange:Math.max(...q)-Math.min(...q),
     discoveredBestRootMatchesSelected:key(p.plans[discoveredBest].path[0])===key(path[0]),
     referenceWorlds:task.worlds,referenceNodes:rows.flat().reduce((s,x)=>s+x.nodes,0),referenceSeconds:(performance.now()-started)/1000,
     selectedPath:path,expertPath:expert,bestPath:p.plans[best].path,
     selectedLength:path.length,expertLength:expert.length,
     completeCandidates:p.plans.filter(x=>x.boundary!==0).length,
     meanChainLength:p.plans.reduce((s,x)=>s+x.path.length,0)/p.plans.length,
     worldRows:complete.map(w=>({selected:w[selected],best:w[best],expert:w.at(-1)}))};
    probes.push(summary);emit({type:'probe',summary});
    // Probe computation is external to the played policy. It must not consume
    // the policy's shared whole-dice decision allowance or change its choice.
    macroStart+=performance.now()-probeStarted;
   }
  }else if(legal.length===1)path=[legal[0]];
  else path=[baseline.choose(state).action];
  for(const action of path){
   assert.ok(core.actions(state).some(x=>key(x)===key(action)));const old=state;
   state=core.advance(state,action);replay.push(action);
   if(revealed(old,state)||boundary(before,state))break;
  }
  if(boundary(before,state))macroActive=false;
 }
 assert.equal(replay.filter(a=>a.type==='place').length,18);
 assert.equal(probes.length,3);
 let rechecked=newGame(config);for(const a of replay)rechecked=core.advance(rechecked,a);
 assert.deepEqual(core.scores(rechecked),core.scores(state));assert.equal(rechecked.phase,'over');
 const scores=core.scores(state),winner=operation(core,state,19).n();
 emit({type:'result',game:{...task,config,replay,scores,totals:scores.map(x=>x.reduce((a,b)=>a+b,0)),winner,probes}});
}
