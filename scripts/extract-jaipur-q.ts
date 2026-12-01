import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {basename, join, relative, resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {parseArgs} from 'node:util';
import {createGzip, gunzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import type {Action, Config, Game} from '../src/game/types.ts';
import {encodeAction, instantiateCore} from '../src/game/wasm/bridge.ts';
import {offlineFeatures} from './uct-value-offline.ts';
import {jaipurQWasm, terminalWinner} from './jaipur-q-candidates.ts';

type ArchiveGame = {
  id: string; seed: number; split: string; replay: string; replaySha256: string;
  data: string; dataSha256: string; scores: number[]; target: number[][]; macroStarts: number;
};
type Root = {
  step: number; actor: number; round: number; turn: number; phase: Game['phase']; macroStart: boolean;
  current: number[][]; features: [number, number][][];
};
type Source = {games: ArchiveGame[]; protocolSha256: string};
type Sample = {
  id: string; seed: number; split: string; step: number; actor: number;
  board: [number, number][]; actions: number[][]; margin: number; current: number; outcome?: 1 | -1;
};

const args = parseArgs({allowPositionals: true, options: {
  'legacy-margin': {type: 'boolean'}, core: {type: 'string'},
}});
assert.ok(args.positionals.length <= 2, 'Expected [source directory] [output directory]');
const version = args.values['legacy-margin'] ? 1 : 2;
const sourceDir = resolve(args.positionals[0] ?? 'outputs/value-opening-retrain-20261115-v2');
const outputDir = resolve(args.positionals[1] ?? (version === 1 ? 'outputs/jaipur-q-v1' : 'outputs/jaipur-outcome-v2'));
const existing = join(outputDir, 'manifest.json');
if (existsSync(existing))
  assert.equal(JSON.parse(readFileSync(existing, 'utf8')).version, version, 'The output belongs to another dataset version');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function checkedFile(path: string, expected: string) {
  const bytes = readFileSync(path);
  assert.equal(digest(bytes), expected, `Checksum mismatch: ${path}`);
  return bytes;
}
const totals = (scores: number[][]) => scores.map(row => row.reduce((sum, n) => sum + n, 0));
const scoreMargin = (scores: number[], actor: number) => scores[actor] - scores[1 - actor];

const sourceManifestPath = join(sourceDir, 'dataset-manifest.json');
const files: {path: string; sha256: string}[] =
  JSON.parse(readFileSync(join(sourceDir, 'artifact-manifest.json'), 'utf8')).files;
const sourceHash = files.find(file => basename(file.path) === 'dataset-manifest.json')?.sha256;
assert.ok(sourceHash, 'Missing archived dataset identity');
const source: Source = JSON.parse(checkedFile(sourceManifestPath, sourceHash).toString());
const protocol = JSON.parse(checkedFile(join(sourceDir, 'protocol.json'), source.protocolSha256).toString());
const rulesPath = resolve('src/game/wasm/white-castle.wasm');
const rulesBytes = readFileSync(rulesPath);
const rules = await instantiateCore(rulesBytes);
const encoder = await instantiateCore(checkedFile(resolve(protocol.corePath), protocol.coreSha256));
const judgePath = resolve(args.values.core ?? jaipurQWasm);
const judgeBytes = version === 2 ? readFileSync(judgePath) : undefined;
const judge = judgeBytes && await instantiateCore(judgeBytes);
const splitBySeed = new Map<number, string>();
const ids = new Set<string>();
const counts: Record<string, {games: number; samples: number; seeds: number}> = {};
const tiedGamesBySplit: Record<string, number> = {};
let transitions = 0, sampleCount = 0;

function publicBoundary(before: Game, after: Game) {
  return after.phase === 'round' || after.phase === 'over' || before.actor !== after.actor ||
    before.round !== after.round || before.turn !== after.turn || before.rng !== after.rng ||
    before.decks.some((deck, i) => deck.length !== after.decks[i].length);
}

function replayGame(game: ArchiveGame) {
  const save: {config: Config; actions: Action[]} =
    JSON.parse(checkedFile(join(sourceDir, game.replay), game.replaySha256).toString());
  const archive = JSON.parse(gunzipSync(checkedFile(join(sourceDir, game.data), game.dataSha256)).toString());
  assert.equal(archive.id, game.id);
  assert.equal(archive.seed, game.seed);
  assert.equal(save.config.seed, game.seed);
  assert.equal(archive.split, game.split);
  assert.equal(archive.featureVersion, 3);
  assert.deepEqual(archive.target, game.target);
  assert.deepEqual(archive.config, save.config);

  const roots: Root[] = archive.states.filter((root: Root) => root.macroStart && root.phase === 'turn');
  const byStep = new Map(roots.map(root => [root.step, root]));
  assert.equal(byStep.size, game.macroStarts);
  const samples: Sample[] = [];
  let pending: Sample | undefined;
  let state = newGame(save.config);
  for (const action of save.actions) {
    const root = byStep.get(state.steps);
    if (root) {
      assert.ok(!pending, 'Overlapping dice decisions');
      assert.deepEqual([state.phase, state.round, state.turn, state.actor], [root.phase, root.round, root.turn, root.actor]);
      const actor = root.actor;
      const publicView = offlineFeatures(encoder, state);
      assert.deepEqual(publicView.features[actor], root.features[actor], 'Live and archived features differ');
      assert.deepEqual(rules.scores(state), root.current);
      pending = {
        id: game.id, seed: game.seed, split: game.split, step: root.step, actor,
        board: root.features[actor], actions: [],
        margin: scoreMargin(game.scores, actor), current: scoreMargin(totals(root.current), actor),
      };
    }
    // The C++ advance operation checks membership in its own legal move list.
    const next = rules.advance(state, action);
    if (pending) {
      pending.actions.push(encodeAction(action));
      // Include the action causing a reveal, never a choice made after seeing it.
      if (publicBoundary(state, next)) {
        samples.push(pending);
        pending = undefined;
      }
    }
    state = next;
  }
  assert.equal(state.phase, 'over');
  assert.ok(!pending);
  assert.equal(samples.length, game.macroStarts);
  const finalScores = rules.scores(state);
  assert.deepEqual(finalScores.map(row => row.length), [7, 7]);
  assert.deepEqual(finalScores, game.target);
  assert.deepEqual(totals(finalScores), game.scores);
  if (judge) {
    const winner = terminalWinner(judge, state);
    for (const sample of samples) sample.outcome = sample.actor === winner ? 1 : -1;
    tiedGamesBySplit[game.split] = (tiedGamesBySplit[game.split] ?? 0) + Number(game.scores[0] === game.scores[1]);
  }
  transitions += save.actions.length;
  return samples;
}

function* samplesJsonl() {
  for (const game of source.games) {
    assert.ok(!ids.has(game.id), 'Repeated game id');
    ids.add(game.id);
    const firstSeen = !splitBySeed.has(game.seed);
    assert.ok(firstSeen || splitBySeed.get(game.seed) === game.split, 'Seed occurs in multiple splits');
    splitBySeed.set(game.seed, game.split);
    const samples = replayGame(game);
    const count = (counts[game.split] ??= {games: 0, seeds: 0, samples: 0});
    count.games++;
    count.seeds += Number(firstSeen);
    count.samples += samples.length;
    sampleCount += samples.length;
    yield samples.map(sample => JSON.stringify(sample) + '\n').join('');
  }
}

mkdirSync(outputDir, {recursive: true});
const runId = randomUUID();
const dataTemp = join(outputDir, `samples-${runId}.tmp`);
const manifestTemp = join(outputDir, `manifest-${runId}.tmp`);
try {
  await pipeline(samplesJsonl(), createGzip(), createWriteStream(dataTemp, {flags: 'wx'}));
  const checksum = createHash('sha256');
  for await (const chunk of createReadStream(dataTemp)) checksum.update(chunk);
  const manifest = {
    version, sourceManifest: relative(process.cwd(), sourceManifestPath), sourceManifestSha256: sourceHash,
    rulesPath: relative(process.cwd(), rulesPath), rulesSha256: digest(rulesBytes),
    featureCore: protocol.corePath, featureCoreSha256: protocol.coreSha256, featureVersion: 3,
    samplesFile: 'samples.jsonl.gz', samplesSha256: checksum.digest('hex'),
    games: ids.size, seeds: splitBySeed.size, samples: sampleCount, cppTransitions: transitions, splits: counts,
    target: version === 1 ? 'Actor-perspective final C++ score difference. current is the actor-perspective score difference at the decision.'
      : 'outcome is +1 if the acting seat won the full game, otherwise -1. Tied totals use final C++ initiative order. margin/current are actor-perspective final/current score differences.',
    ...(judgeBytes && {winnerCore: relative(process.cwd(), judgePath), winnerCoreSha256: digest(judgeBytes), winnerOperation: 19, tiedGamesBySplit}),
    actions: 'Executed bridge.encodeAction tokens from dice decision up to and including its first reveal or control boundary.',
  };
  writeFileSync(manifestTemp, JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
  renameSync(dataTemp, join(outputDir, manifest.samplesFile));
  renameSync(manifestTemp, join(outputDir, 'manifest.json'));
  console.log(JSON.stringify(manifest));
} finally {
  rmSync(dataTemp, {force: true});
  rmSync(manifestTemp, {force: true});
}
