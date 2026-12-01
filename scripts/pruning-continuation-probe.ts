import assert from 'node:assert/strict';
import {Codec,Reader,decodeAction,encodeAction,CAP,type NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game,Action} from '../src/game/types.ts';
export type ProbePlan={index:number;salt:number;path:Action[];publicMain:boolean;mean:number;samples:number;sum:number;eliminatedWorld:number};
export function probeBatch(core:NativeCore,state:Game,plans:ProbePlan[],policy:number,firstWorld:number,worlds:number,capture=false){
  const input=new Codec(state).encode();input.push(policy,firstWorld,worlds,Number(capture),plans.length);
  for(const p of plans)input.push(p.salt,p.path.length,...p.path.flatMap(encodeAction));assert.ok(input.length<=CAP);
  new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
  const length=core.exports.run(6,input.length,1);assert.ok(length>0&&length<=CAP,`Probe rejected: ${length}`);
  const r=new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),length).slice());
  assert.equal(r.n(),1);assert.equal(r.n(),policy);assert.equal(r.n(),firstWorld);assert.equal(r.n(),worlds);assert.equal(r.n(),plans.length);
  const scores=()=>Array.from({length:7},()=>r.n());
  const summary=()=>({pieces:Array.from({length:4},()=>r.n()),resources:Array.from({length:5},()=>r.n()),influence:r.n()});
  const rows=Array.from({length:worlds},(_,offset)=>({world:firstWorld+offset,candidates:plans.map(p=>{
    const value=r.n(),nodes=r.n(),prefixActionsExecuted=r.n(),prefixOwn=scores(),prefixOpponent=scores(),own=scores(),opponent=scores(),ownSummary=summary(),opponentSummary=summary();
    const count=r.n();assert.ok(Number.isInteger(count)&&count>=0&&count<=60);
    const steps=Array.from({length:count},()=>{
      const round=r.n(),turn=r.n(),actor=r.n(),phase=r.n(),fallback=!!r.n(),beforeOwn=scores(),beforeOpponent=scores(),afterOwn=scores(),afterOpponent=scores();
      const n=r.n();assert.ok(Number.isInteger(n)&&n>=0&&n<=100);const path=Array.from({length:n},()=>decodeAction(r));
      return {round,turn,actor,phase,fallback,beforeOwn,beforeOpponent,afterOwn,afterOpponent,path};
    });
    const diff=own.reduce((a,b)=>a+b,0)-opponent.reduce((a,b)=>a+b,0);assert.ok(diff===0?Math.abs(value)===.25:value===diff);
    if(steps.length){assert.deepEqual(steps[0].beforeOwn,prefixOwn);assert.deepEqual(steps[0].beforeOpponent,prefixOpponent);assert.deepEqual(steps.at(-1)!.afterOwn,own);assert.deepEqual(steps.at(-1)!.afterOpponent,opponent);}
    return {candidate:p.index,value,nodes,prefixActionsExecuted,prefixOwn,prefixOpponent,own,opponent,ownSummary,opponentSummary,steps};
  })}));
  assert.equal(r.index,r.values.length);return rows;
}
