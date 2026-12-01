import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
const out='outputs/first-die-match-20261119/gate';
const read=path=>JSON.parse(readFileSync(path));
const protocol=read(out+'/protocol.json'), self=protocol.self;
const referee=await instantiateCore(readFileSync('outputs/opening-select-value-20261118/cores/audit.wasm'));
const reference=read('outputs/opening-ranking-20261119/factor/branches.json').find(b=>b.salt==='archive'&&b.condition==='both');
const trace=reference.trace.map(t=>t.action);
const rows=[];
for(const opp of ['fixed','default']){
 const run=read(out+'/'+opp+'-white.json');
 const observed=[...run.history,...run.actions];
 const at=observed.findIndex((a,i)=>JSON.stringify(a)!==JSON.stringify(trace[i]));
 let s=protocol.root;
 for(const a of observed.slice(0,at))s=referee.advance(s,a);
 const alternatives=referee.actions(s);
 assert([observed[at],trace[at]].every(a=>alternatives.some(v=>JSON.stringify(v)===JSON.stringify(a))));
 const before=seq=>{
   let s=protocol.root;
   for(const a of seq){if(s.actor===self&&s.turn===3&&s.phase==='turn')return s;s=referee.advance(s,a);}
 };
 function second(seq){
   const s=before(seq);const p=s.players[self];
   return {food:p.food,iron:p.iron,pearl:p.pearl,coins:p.coin,seals:p.seal,second:formatAction(s,seq[s.steps-protocol.root.steps]).label};
 }
 rows.push({opp,firstDivergence:at,actual:formatAction(s,observed[at]).label,reference:formatAction(s,trace[at]).label,
   actualSecond:second(observed),referenceSecond:second(trace),selfMoves:run.moves.filter(m=>m.actor===self).map(m=>m.labels)});
}
writeFileSync(out+'/divergence.json',JSON.stringify(rows,null,2));
