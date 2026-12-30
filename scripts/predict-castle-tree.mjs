// Load only the public boundary requested. C++ advances all preceding actions.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { core, newGame } from './native-runtime.ts';
import { Codec } from '../src/game/wasm/bridge.ts';

const [model, file, which] = process.argv.slice(2);
const ply = Number(which);
assert(model && file && Number.isInteger(ply) && ply >= 1 && ply <= 18,
  'Usage: predict-castle-tree.mjs MODEL_DIRECTORY REPLAY DIE_NUMBER_1_TO_18');
const save = JSON.parse(readFileSync(file, 'utf8'));
assert.equal(save.rulesVersion, 2);
let s = newGame(save.config);
for (const a of save.actions) {
  if (s.phase === 'turn' && (s.round-1)*6 + s.turn + 1 === ply) break;
  s = core.advance(s, a);
}
assert(s.phase === 'turn' && (s.round-1)*6 + s.turn + 1 === ply, 'Replay ends before this turn');
const numbers = new Codec(s).encode();
const response = execFileSync(resolve(model, 'predict'), ['--predict'], {
  encoding:'utf8', input:numbers.length + ' ' + numbers.join(' ') + '\n',
});
const [heuristic, predicted] = response.trim().split(/\s+/).map(Number);
assert(Number.isFinite(heuristic) && Number.isFinite(predicted));
console.log(JSON.stringify({ply, round:s.round, actor:s.actor, step:s.steps, margin:'seat 0 minus seat 1',
  heuristic, correction:predicted - heuristic, predicted}, null, 2));
