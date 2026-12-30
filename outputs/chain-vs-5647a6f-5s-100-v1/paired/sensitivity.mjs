import {readFileSync} from 'node:fs';
import {Codec,instantiateCore} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';
const read=f=>JSON.parse(readFileSync('../'+f));
const core=await instantiateCore(readFileSync('../after.wasm'));
for(let i=1;i<=100;i++){
 const g=read('games/game-'+i+'.json'), r=read(g.replayPath);
 let s=newGame(r.config),step=0;
 for(const [k,m] of g.moves.filter(m=>m.version==='after'&&m.round===1).entries()){
  while(step<m.firstStep) s=core.advance(s,r.actions[step++]);
  const a=new Codec(s).encode();
  console.log([i,k+1,+m.resource,a.length,...a].join(' '));
 }
}
