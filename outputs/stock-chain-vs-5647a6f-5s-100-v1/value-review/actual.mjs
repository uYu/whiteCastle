import {readFileSync,writeFileSync} from 'node:fs';
import {encodeAction} from '../../../src/game/wasm/bridge.ts';
const actual={}
for(let id=1;id<=100;id++){
 const read=f=>JSON.parse(readFileSync('../'+f));
 const g=read('games/game-'+id+'.json'),r=read(g.replayPath);
 g.moves.filter(m=>m.version==='after').forEach((m,i)=>{
 actual[id+'-'+(i+1)]=[r.actions.slice(m.firstStep,m.endStep).flatMap(encodeAction).join(' '),m.labels.join(' → ')]
 })
}
writeFileSync('actual.json',JSON.stringify(actual))
