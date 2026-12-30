import {readFileSync} from 'node:fs';
import {Codec,encodeAction} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';
for(let id=1;id<=100;id++){
 const read=f=>JSON.parse(readFileSync('../'+f));
 const g=read('games/game-'+id+'.json'),r=read(g.replayPath);
 g.moves.filter(m=>m.version==='after').forEach((m,i)=>{
 if(!m.resource)return;
 const fields=[...new Codec(newGame(r.config)).encode(),m.firstStep,m.endStep,...r.actions.slice(0,m.endStep).flatMap(encodeAction)];
 console.log([id,i+1,g.candidateSeat,fields.length,...fields].join(' '));
 })
}
