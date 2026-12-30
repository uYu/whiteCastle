// Build the input stream only. All replay, legality, features and labels are native.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync, writeSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { newGame } from '../src/game/engine.ts';
import { Codec, encodeAction } from '../src/game/wasm/bridge.ts';

const [outPath, historyPath, matchPath] = process.argv.slice(2);
assert(outPath && historyPath && matchPath, 'Usage: prepare-castle-tree.mjs OUTPUT HISTORY MATCH');
const out = resolve(outPath), history = resolve(historyPath), match = resolve(matchPath);
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const protocol = json(join(match, 'protocol.json'));
const historical = json(join(history, 'protocol.json'));
const externalSeeds = new Set(protocol.seeds);
const records = [], seen = new Set();
mkdirSync(out, {recursive:true});
const stream = openSync(join(out, 'replays.bin'), 'wx');
function add(source, path, scores, seed, expectedHash, starts) {
  const bytes = readFileSync(path), hash = sha(bytes);
  if (expectedHash) assert.equal(hash, expectedHash);
  assert(!seen.has(hash), 'Duplicate replay');
  seen.add(hash);
  const save = JSON.parse(bytes);
  assert.equal(save.version, 1);
  assert.equal(save.rulesVersion, 2);
  assert.equal(save.config.seed, seed);
  assert.equal(source === 'external', externalSeeds.has(seed), 'Training seed overlaps external match');
  assert.equal(scores.length, 2);
  assert(scores.every(row => row.length === 7 && row.every(Number.isInteger)));
  assert.equal(starts.length, 18);
  const initial = new Codec(newGame(save.config)).encode();
  const actions = save.actions.flatMap(encodeAction);
  assert.equal(actions.length, save.actions.length * 5);
  const payload = [...initial, save.actions.length, ...actions, ...starts, ...scores.flat()];
  const buffer = Buffer.from(new Float64Array([payload.length, ...payload]).buffer);
  assert.equal(writeSync(stream, buffer), buffer.length);
  records.push({source, seed, replay:relative(process.cwd(), path), sha256:hash, steps:save.actions.length, scores});
}
try {
  const names = readdirSync(join(history, 'games')).filter(n => /^\d{8}$/.test(n)).sort();
  const size = historical.gamesPerGeneration;
  assert(Number.isInteger(size) && size > 0);
  const complete = names.length - names.length % size;
  for (const [i, name] of names.slice(0, complete).entries()) {
    assert.equal(Number(name), i + 1);
    const dir = join(history, 'games', name);
    const g = json(join(dir, 'scores.json'));
    if (g.opponent !== 'self') continue;
    assert(g.cppReplayVerified && g.timing.every(t => t.controller === 'model'));
    add('self', join(dir, 'replay.json'), g.scores, g.seed, g.replaySha256, g.timing.map(t => t.stepStart));
  }
  assert.equal(records.length, complete / size * historical.selfPlay);
  for (const {seed, id} of protocol.games) {
    const g = json(join(match, 'games', 'game-' + id + '.json'));
    assert.equal(g.seed, seed);
    assert.deepEqual(g.hashes, protocol.hashes);
    add('external', join(match, g.replayPath), g.scores, seed, null, g.moves.map(m => m.firstStep));
  }
} finally { closeSync(stream); }
const manifest = {version:1, rules:sha(readFileSync('native/white_castle.cpp')), match:relative(process.cwd(), match),
  historical:relative(process.cwd(), history), records};
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest) + '\n');
console.log(records.length + ' complete games, including ' + protocol.games.length + ' external replays');
