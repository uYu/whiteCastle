import assert from 'node:assert/strict'
import {newGame} from '../../../src/game/engine.ts'
import {instantiateCore} from '../../../src/game/wasm/bridge.ts'
import {readFileSync,writeFileSync} from 'node:fs'
const rows=[];
for(const [t,tag] of [[5,'5s'],[10,'10s-vs-5s']]){
 const dir='../../baseline-opening-vs-5647a6f-'+tag+'-100-v1/';
 const read=f=>JSON.parse(readFileSync(dir+f));
 const core=await instantiateCore(readFileSync(dir+'before.wasm'));
 const summary=read('summary.json');
 assert.equal(summary.gamesVerified,100);
 assert.equal(summary.verifiedScoreComponents,1400);
 for(let i=1;i<=100;i++){
  const g=read('games/game-'+i+'.json'), r=read(g.replayPath), seat=g.candidateSeat;
  assert.deepEqual(g.hashes,summary.hashes)
  let s=newGame(r.config);
  const led=[];
  function snap(){
    const p=s.players[seat],a=core.scores(s);
    return {score:a[seat],opp:a[1-seat],inside:p.courtiers.filter(c=>c.floor>0).length,
       court:p.courtiers.map(c=>c.floor),warrior:p.warriors.map(j=>s.yards[j].value),garden:p.gardeners,phase:s.phase};
  }
  for (const a of r.actions) {
     led.push(snap());
     s=core.advance(s,a);
  }
  led.push(snap());
  assert.equal(s.phase,'over');assert.deepEqual(core.scores(s),g.scores);
  rows.push({id:g.id,seed:g.seed,t,seat,scores:g.scores[seat],opp:g.scores[1-seat],won:g.winner===seat,replay:dir+g.replayPath,extra:r.actions.flatMap((a,i)=>!g.moves.some(m=>m.seat===seat&&m.firstStep<=i&&m.endStep>i)&&led[i].score.some((q,j)=>led[i+1].score[j]!==q)?[{a,i,prior:led[i],after:led[i+1],round:Math.floor(g.moves.filter(m=>m.endStep<=i).length/6)}]:[]),moves:g.moves.filter(m=>m.seat===seat).map(m=>({
   ...m,act:r.actions.slice(m.firstStep,m.endStep),ledger:led.slice(m.firstStep,m.endStep+1)
  }))})
 }
 console.log('done',t);
}
writeFileSync('ledger.json',JSON.stringify(rows));
