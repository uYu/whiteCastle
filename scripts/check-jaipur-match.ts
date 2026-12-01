// Compare the exact weights used in the match with the frozen training predictions.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {encodeAction, instantiateCore} from '../src/game/wasm/bridge.ts';
import type {Action, Game, Save} from '../src/game/types.ts';
import {operation} from './douzero-worker.ts';

const dir = resolve(process.argv[2] ?? 'outputs/jaipur-outcome-match-5s');
const archive = resolve('outputs/jaipur-outcome-v2');
const bytes = readFileSync(join(dir, 'core.wasm'));
const candidate = await instantiateCore(bytes);
const rules = await instantiateCore(readFileSync('src/game/wasm/white-castle.wasm'));
type Prediction = {seed:number; split:string; step:number; actor:number; q:number};
const all: Prediction[] = gunzipSync(readFileSync(join(archive, 'predictions.jsonl.gz')))
  .toString().trim().split('\n').map(line => JSON.parse(line));
const external = all.filter(row => row.split === 'new-5s-stopped-10');
const seeds = [...new Set(external.map(row => row.seed))];
assert.equal(seeds.length, 10);
let maxError = 0, checked = 0;

function value(state: Game, path: Action[]) {
  const result = operation(candidate, state, 52, [path.length, ...path.flatMap(encodeAction)]);
  assert.equal(result.n(), 1);
  const q = result.n();
  assert.ok(q >= -1 && q <= 1);
  assert.equal(result.index, result.values.length);
  return q;
}

for (const seed of seeds) {
  const reference = new Map(external.filter(row => row.seed === seed).map(row => [row.step, row]));
  const save: Save = JSON.parse(readFileSync(join(archive, 'replays', seed + '.json'), 'utf8'));
  let s = newGame(save.config);
  let segment: {root: Game; path: Action[]; expected: number} | undefined;
  for (const action of save.actions) {
    const row = reference.get(s.steps);
    if (row) {
      assert.ok(!segment && s.phase === 'turn' && s.actor === row.actor);
      segment = {root: s, path: [], expected: row.q};
    }
    const next = rules.advance(s, action);
    if (segment) {
      segment.path.push(action);
      if (next.rng !== s.rng || next.decks.some((d,i) => d.length !== s.decks[i].length) ||
          next.phase === 'over' || next.phase === 'round' || next.actor !== s.actor ||
          next.round !== s.round || next.turn !== s.turn) {
        const q = value(segment.root, segment.path);
        const altered = structuredClone(segment.root);
        altered.rng ^= 77331;
        altered.config.seed += 98765;
        altered.decks.forEach(deck => deck.reverse());
        assert.equal(value(altered, segment.path), q, 'Hidden-state permutation changed public Q');
        maxError = Math.max(maxError, Math.abs(q - segment.expected));
        assert.ok(maxError < 1e-5, 'Match inference differs from the frozen outcome model');
        checked++;
        segment = undefined;
      }
    }
    s = next;
  }
  assert.ok(!segment && s.phase === 'over');
}
assert.equal(checked, 180);
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const result = {checked, hiddenPermutations: checked, maxError,
  wasmSha256: sha(bytes), modelSha256: sha(readFileSync(join(archive,'model.json')))};
writeFileSync(join(dir, 'inference-check.json'), JSON.stringify(result, null, 2) + '\n');
console.log(result);
