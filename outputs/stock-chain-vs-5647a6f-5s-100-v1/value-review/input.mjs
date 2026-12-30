import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Codec, encodeAction} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';
import assert from 'node:assert/strict';
assert.equal(createHash('sha256').update(readFileSync('../after.cpp')).digest('hex'),'76856a871ee141836c8d2309231d8beec446c164888f00ec90da417d57734587');
for(const v of [0,1]){
 const base=v?'../../zero-stock-chain-vs-5647a6f-5s-100-v1/':'../';
 const read=f=>JSON.parse(readFileSync(base+f));
 for(let id=1;id<=(v?40:100);++id){
  const g=read('games/game-'+id+'.json'),r=read(g.replayPath);
  const fields=[...new Codec(newGame(r.config)).encode(),r.actions.length,...r.actions.flatMap(encodeAction),...g.scores.flat()];
  console.log([v,id,g.candidateSeat,fields.length,...fields].join(' '));
 }
}
