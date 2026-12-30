import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
const {newGame}=await import(pathToFileURL(resolve('src/game/engine.ts')));
const {Codec,encodeAction}=await import(pathToFileURL(resolve('src/game/wasm/bridge.ts')));
const out=fileURLToPath(new URL('.',import.meta.url)),root=resolve(out,'..');
const read=f=>JSON.parse(readFileSync(join(root,f),'utf8'));
const protocol=read('protocol.json'),n=Number(process.argv[2]);
assert(n>=10 && n%10===0 && n<=protocol.games.length);
const buffers=[];
for(const {id,seed,candidateSeat} of protocol.games.slice(0,n)){
 const g=read('games/game-'+id+'.json'),save=read(g.replayPath);
 assert.deepEqual(g.hashes,protocol.hashes);
 assert.equal(g.candidateSeat,candidateSeat);assert.equal(save.config.seed,seed);
 const actions=save.actions.flatMap(encodeAction);
 assert.equal(actions.length,save.actions.length*5);
 assert.equal(g.moves.length,18);
 const x=[...new Codec(newGame(save.config)).encode(),save.actions.length,...actions,...g.moves.map(m=>m.firstStep),...g.scores.flat()];
 buffers.push(Buffer.from(new Float64Array([x.length,...x]).buffer));
}
writeFileSync(join(out,n+'.bin'),Buffer.concat(buffers));
