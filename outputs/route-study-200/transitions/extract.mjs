import {newGame} from '../../../src/game/engine.ts';
import {instantiateCore} from '../../../src/game/wasm/bridge.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const core=await instantiateCore(readFileSync('../../../native/baselines/opening-pick-adaptive-v1/die.wasm'));
function get(s,seat){
 const p=s.players[seat],scores=core.scores(s);
 return {stage:s.phase,turn:s.turn,round:s.round,n:p.courtiers.length,inside:p.courtiers.filter(c=>c.floor>0).length,gate:p.courtiers.filter(c=>c.floor===0).length,c:p.courtiers.map(c=>c.floor),w:p.warriors.length,yard:p.warriors.reduce((z,i)=>z+s.yards[i].value,0),g:p.gardeners.length,points:scores[seat],other:scores[1-seat],stock:[p.food,p.iron,p.pearl,p.coin,p.seal],lantern:p.lanterns.length,card:p.card.id};
}
const result=[];
for(const [t,v]of [[5,'5s'],[10,'10s-vs-5s']]){
 const dir='../../baseline-opening-vs-5647a6f-'+v+'-100-v1/';
 for(let id=1;id<=100;id++){
 const game=JSON.parse(readFileSync(dir+'games/game-'+id+'.json')),r=JSON.parse(readFileSync(dir+game.replayPath)),seat=game.candidateSeat;
 const own=game.moves.filter(m=>m.seat===seat);
 const seq=[];
 let s=newGame(r.config),obj={};
 for(const [i,a] of r.actions.entries()){
  if(own[seq.length]?.firstStep===i) obj={s:get(s,seat),step:i};
  s=core.advance(s,a);
  if(own[seq.length]?.endStep===i+1){
   const m=own[seq.length],e=get(s,seat),b=obj.s;
   assert.equal(e.points.reduce((a,b)=>a+b),m.projection);
   const routes=(e.n>b.n||e.c.some((x,i)=>x>b.c[i])?'C':'')+(e.w>b.w?'W':'')+(e.g>b.g?'G':'');
   assert.equal(m.main,routes!=='');
   seq.push({...obj,e,reward:m.gain,spending:m.spent,route:routes,pure:m.resource});
  }
 }
 assert.deepEqual(core.scores(s),game.scores);
 assert.equal(seq.length,9);
 result.push({t,id,seed:game.seed,seat,win:+(game.winner===seat),score:game.totals[seat],opp:game.totals[1-seat],scores:game.scores[seat],seq});
 }
 writeFileSync('observed.json',JSON.stringify(result));
 console.log('verified',t,result.length);
}
