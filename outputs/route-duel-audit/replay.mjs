import assert from 'node:assert/strict'
import {newGame} from '../../src/game/engine.ts'
import {instantiateCore} from '../../src/game/wasm/bridge.ts'
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
const rows=[],dir='../route-search-vs-opening-5s-100-v1/';
const read=f=>JSON.parse(readFileSync(dir+f)),summary=read('summary.json');
const wasm=readFileSync(dir+'before.wasm'),core=await instantiateCore(wasm);
assert.equal(createHash('sha256').update(wasm).digest('hex'),summary.hashes.before);
assert.equal(summary.gamesVerified,100);
assert.equal(summary.verifiedScoreComponents,1400);
for(let i=1;i<=100;i++){
 const g=read('games/game-'+i+'.json'), r=read(g.replayPath)
 assert.deepEqual(g.hashes,summary.hashes)
 let s=newGame(r.config);
 const led=[];
 function snap(){
   const a=core.scores(s);
   return s.players.map((p,k)=>({score:a[k],opp:a[1-k],inside:p.courtiers.filter(c=>c.floor>0).length,
     court:p.courtiers.map(c=>c.floor),warrior:p.warriors.map(j=>s.yards[j].value),garden:p.gardeners,
     active:p.gardeners.filter(j=>s.bridges[s.gardens[j].bridge].length>0).length,phase:s.phase}));
 }
 for (const a of r.actions) {
   led.push(snap());
   assert(core.actions(s).some(x=>isDeepStrictEqual(a,x)));
   s=core.advance(s,a);
 }
 led.push(snap());
 assert.equal(s.phase,'over');assert.deepEqual(core.scores(s),g.scores);
 for(const t of ['after','before']){
   const seat=t==='after'?g.candidateSeat:1-g.candidateSeat;
   const seq=led.map(q=>q[seat]),slice=(l,h)=>({act:r.actions.slice(l,h),ledger:seq.slice(l,h+1)});
   const moves=g.moves.filter(m=>m.seat===seat).map(m=>({...m,...slice(m.firstStep,m.endStep)}));
   assert(moves.every(m=>m.version===t)&&moves.length===9);
   const rewards=[6,12].map(h=>slice(g.moves[h-1].endStep,g.moves[h].firstStep));
   rows.push({id:g.id,seed:g.seed,t,seat,scores:g.scores[seat],opp:g.scores[1-seat],won:g.winner===seat,replay:dir+g.replayPath,
     opening:seq[g.moves[0].firstStep],moves,rewards});
 }
}
writeFileSync('ledger.json',JSON.stringify(rows));
console.log('replayed',rows.length/2);
