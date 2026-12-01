import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {newGame} from '../src/game/engine.ts';
import type {Action, Config, Game} from '../src/game/types.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {openingStateHash} from './fixed-opening.ts';

export const seeds = [2026112201, 2026112202, 2026112203, 2026112204, 2026112205];
export const defaultOut = resolve('outputs/jaipur-outcome-match-5s');
export const defaultWasm = resolve('src/game/wasm/white-castle.wasm');
export const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export function saveJson(path: string, value: unknown) {
  mkdirSync(dirname(path), {recursive: true});
  const tmp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, path);
}
export const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
export const openingFile = (dir: string, seed: number) => join(dir, 'openings', seed + '.json');
export const matchConfig = (seed: number): Config => ({
  seed, difficulty: 'normal', humanFirst: true, yardSetup: 'random', dieSetup: 'random-v1',
});
export const sameAction = (a: Action, b: Action) => JSON.stringify(a) === JSON.stringify(b);
export function verifyOpening(state: Game, opening: {stateHash: string; firstActor: number}) {
  assert.equal(state.phase, 'turn');
  assert.equal(state.round, 1);
  assert.equal(state.turn, 0);
  assert.equal(state.actor, opening.firstActor);
  assert.equal(openingStateHash(state), opening.stateHash);
}
export function child(script: string, args: string[]) {
  return new Promise<void>((done, reject) => {
    const p = spawn(process.execPath, ['--experimental-strip-types', script, ...args], {stdio: 'inherit'});
    p.once('error', reject);
    p.once('exit', (code, signal) => code === 0 ? done() : reject(Error(`Worker ${args.join(' ')} exited ${code ?? signal}`)));
  });
}
async function prepare(dir: string, seed: number) {
  assert.ok(Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff);
  const file = openingFile(dir, seed), bytes = readFileSync(defaultWasm), digest = hash(bytes);
  const config = matchConfig(seed), rules = await instantiateCore(bytes);
  let s = newGame(config);
  if (existsSync(file)) {
    const opening = readJson(file);
    assert.equal(digest, opening.defaultCoreSha256);
    assert.deepEqual(opening.config, config);
    for (const a of opening.actions) s = rules.advance(s, a);
    verifyOpening(s, opening);
    return;
  }
  const seat = await Promise.all([instantiateCore(bytes), instantiateCore(bytes)]);
  const actions: Action[] = [], decisions = [];
  while (s.phase !== 'turn') {
    assert.ok(actions.length < 200 && (s.phase === 'draft' || s.phase === 'resolve'));
    const start = performance.now(), d = seat[s.actor].choose(s), thinkMs = performance.now() - start;
    decisions.push({step: actions.length, round:s.round, turn:s.turn, actor:s.actor, controller:'default', source:'shared-opening',
      action:d.action, thinkMs, coreMs:d.elapsedMs, diagnostics:d.diagnostics});
    actions.push(d.action);
    s = rules.advance(s, d.action);
  }
  const opening = {seed, config, actions, decisions, firstActor:s.actor, stateHash:openingStateHash(s), defaultCoreSha256:digest};
  verifyOpening(s, opening);
  saveJson(file, opening);
  console.log('opening', seed, opening.firstActor, opening.stateHash);
}
export async function prepareOpenings(dir: string, selected = seeds) {
  assert.equal(selected.length, 5);
  assert.equal(new Set(selected).size, 5);
  assert.ok(selected.every(seed => Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff));
  const archived = readJson('outputs/value-opening-retrain-20261115-v2/dataset-manifest.json');
  assert.ok(archived.games.every((g: {seed:number}) => !selected.includes(g.seed)), 'Openings must use held-out seeds');
  const thisFile = fileURLToPath(import.meta.url);
  await Promise.all(selected.map(seed => child(thisFile, [dir, String(seed)])));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = resolve(process.argv[2] ?? defaultOut);
  if (process.argv[3]) await prepare(dir, Number(process.argv[3]));
  else await prepareOpenings(dir);
}
