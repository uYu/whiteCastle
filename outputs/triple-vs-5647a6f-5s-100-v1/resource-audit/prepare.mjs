import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {newGame} from '../../../src/game/engine.ts';
import {Codec,encodeAction} from '../../../src/game/wasm/bridge.ts';
const [src,count,out] = process.argv.slice(2);
const read = f=>JSON.parse(readFileSync(join(src,f),'utf8'));
const stream=[];
for(let i=1;i<=Number(count);i++){
 const game=read('games/game-'+i+'.json'),r=read(game.replayPath);
 const values=[...new Codec(newGame(r.config)).encode(),r.actions.length,...r.actions.flatMap(encodeAction),
 ...game.scores.flat(),...game.moves.flatMap(m=>[m.firstStep,m.endStep,Number(m.resource)])];
 stream.push([i,values.length,...values].join(' '));
}
writeFileSync(out,stream.join('\n')+'\n');
