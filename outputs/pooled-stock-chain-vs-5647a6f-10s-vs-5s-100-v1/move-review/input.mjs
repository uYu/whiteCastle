import {readFileSync} from 'node:fs';
import {Codec,encodeAction} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';
const archives=['../../pooled-stock-chain-vs-5647a6f-5s-100-v1/','../'];
for(let id=1;id<=100;++id){
 const games=archives.map(d=>{let read=f=>JSON.parse(readFileSync(d+f));let g=read('games/game-'+id+'.json');return {...g,...read(g.replayPath),mine:g.moves.filter(x=>x.seat===g.candidateSeat)}})
 for(let v=0;v<2;++v){
 const g=games[v],other=games[1-v]
 const fields=[...new Codec(newGame(g.config)).encode(),g.actions.length,...g.actions.flatMap(encodeAction),...g.scores.flat(),g.candidateSeat];
 g.mine.forEach((m,i)=>{
  let alt=other.mine[i], vs=m.resource&&alt.main&&JSON.stringify(g.actions.slice(0,m.firstStep))===JSON.stringify(other.actions.slice(0,alt.firstStep));
  fields.push(m.firstStep,m.endStep,Number(m.resource),vs?alt.endStep-alt.firstStep:0);
  if(vs)fields.push(...other.actions.slice(alt.firstStep,alt.endStep).flatMap(encodeAction))
 })
 console.log([v,id,fields.length,...fields].join(' '));
 }
}
