// One training game is the transaction: the replay, C++ scores and labeled examples appear together.
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {gzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {RULES_VERSION} from '../src/game/storage.ts';
import type {Action, Game, Save} from '../src/game/types.ts';
import {encodeAction, instantiateCore} from '../src/game/wasm/bridge.ts';
import {defaultWasm, hash, matchConfig, readJson, sameAction, saveJson} from './jaipur-match-openings.ts';
import {modelDecision, publicSearchSalt, revealed} from './jaipur-match-policy.ts';
import {jaipurQWasm, terminalWinner} from './jaipur-q-candidates.ts';
import {offlineFeatures} from './uct-value-offline.ts';

const {values: args} = parseArgs({options: {
  out: {type:'string'}, core: {type:'string'}, model: {type:'string'}, generation: {type:'string'},
  index: {type:'string'}, seed: {type:'string'}, opponent: {type:'string'}, 'model-seat': {type:'string'},
  epsilon: {type:'string', default:'0.10'}, baseline: {type:'string'}, 'feature-core': {type:'string'},
}});
const integer = (s: string | undefined, name: string) => {
  const n = Number(s);
  assert.ok(Number.isSafeInteger(n) && n >= 0, 'Expected nonnegative integer --' + name);
  return n;
};
const game = integer(args.index, 'index'), generation = integer(args.generation, 'generation');
const seed = integer(args.seed, 'seed'), modelSeat = integer(args['model-seat'], 'model-seat');
assert.ok(game <= 99999999 && seed <= 0xffffffff && modelSeat <= 1);
const epsilon = Number(args.epsilon), opponent = args.opponent;
assert.ok(epsilon >= 0 && epsilon <= 1 && (opponent === 'self' || opponent === 'default'));
assert.ok(args.out && args.core && args.model);
const run = resolve(args.out), dest = join(run,'games',String(game).padStart(8,'0'));
const baseFile = resolve(args.baseline ?? join(run,'baseline-2s.wasm'));
const coreFile = resolve(args.core), featureFile = resolve(args['feature-core'] ?? jaipurQWasm);
const rulesBytes = readFileSync(defaultWasm), modelBytes = readFileSync(coreFile);
const featureBytes = readFileSync(featureFile), baseBytes = readFileSync(baseFile);
const budgetMs = 2000;
const signature = {format:1, game, generation, seed, modelSeat, opponent, epsilon, budgetMs,
  modelSha256:hash(readFileSync(args.model)), modelCoreSha256:hash(modelBytes),
  rulesSha256:hash(rulesBytes), baselineSha256:hash(baseBytes), featureCoreSha256:hash(featureBytes)};
const build = readJson(join(dirname(coreFile),'core-build.json')), baseBuild = readJson(baseFile + '.json');
assert.equal(build.modelSha256,signature.modelSha256);
assert.equal(build.wasmSha256,signature.modelCoreSha256);
assert.equal(build.productionWasmSha256,signature.rulesSha256);
assert.equal(baseBuild.productionWasmSha256,signature.rulesSha256);
assert.equal(baseBuild.budgetMs,budgetMs);
assert.equal(baseBuild.wasmSha256,signature.baselineSha256);

const sum = (row:number[]) => row.reduce((a,b) => a+b, 0);
const config = matchConfig(seed);
const [rules, model, baseline, encoder, shared] = await Promise.all(
  [rulesBytes, modelBytes, baseBytes, featureBytes, rulesBytes].map(bytes=>instantiateCore(bytes)));
function publicState(s:Game): Game {
  return {...s, rng:1, config:{...s.config, seed:1},
    decks:s.decks.map((deck,tier)=>Array(deck.length).fill(s.rooms[tier === 0 ? 0 : 3].card))};
}
// The sampling stream is determined independently of the game RNG and shuffled decks.
let randomState = parseInt(hash(Buffer.from('whitecastle-day-explore/'+generation+'/'+game)).slice(0,8),16) || 1;
function random() {
  randomState ^= randomState << 13;
  randomState ^= randomState >>> 17;
  randomState ^= randomState << 5;
  return (randomState >>> 0) / 4294967296;
}
type Sample = {id:string; split:'train'; seed:number; step:number; phase:Game['phase']; actor:number;
  explored:boolean; current:number; board:[number,number][]; actions:number[][]};
type Clock = {actor:number; controller:'model'|'default'; round:number; turn:number; stepStart:number; stepEnd:number;
  thinkMs:number; coreMs:number; calls:number; newSearches:number; exploredSegments:number; reveals:number; cacheHits:number};

function checkReplay(save:Save, scores:number[][], winner:number) {
  assert.deepEqual(save.config,config);
  assert.equal(save.version,1);
  assert.equal(save.rulesVersion,RULES_VERSION);
  let state = newGame(save.config);
  for (const action of save.actions) state = rules.advance(state,action);
  assert.equal(state.phase,'over');
  assert.deepEqual(rules.scores(state),scores);
  assert.deepEqual(model.scores(state),scores);
  assert.equal(terminalWinner(model,state),winner);
}
function checkExisting() {
  const old = readJson(join(dest,'scores.json'));
  for (const [key,value] of Object.entries(signature)) assert.deepEqual(old[key],value,'Game identity: '+key);
  assert.equal(hash(readFileSync(join(dest,'replay.json'))),old.replaySha256);
  assert.equal(hash(readFileSync(join(dest,'samples.jsonl.gz'))),old.samplesSha256);
  checkReplay(readJson(join(dest,'replay.json')),old.scores,old.winner);
  return old;
}

function play() {
  let state = newGame(config), plan:Action[] = [], macro:Clock | undefined, sample:Sample | undefined;
  const rows:Sample[] = [], actions:Action[] = [], timing:Clock[] = [];
  let firstActor = -1, openingSteps = 0, exploratorySegments = 0;
  const started = performance.now();
  while (state.phase !== 'over') {
    const step = actions.length;
    assert.ok(step < 3000);
    if (!macro && state.phase === 'turn') {
      if (firstActor < 0) { firstActor = state.actor; openingSteps = step; }
      const controller = (opponent === 'self' || modelSeat === state.actor) ? 'model' : 'default';
      macro = {actor:state.actor, controller, round:state.round, turn:state.turn, stepStart:step,
        stepEnd:-1, thinkMs:0, coreMs:0, calls:0, newSearches:0, exploredSegments:0, reveals:0, cacheHits:0};
      assert.ok(!sample && plan.length === 0);
    }
    const visible = publicState(state), legal = rules.actions(visible);
    assert.ok(legal.length);
    let action:Action;
    if (macro) assert.equal(state.actor,macro.actor);
    if (macro?.controller === 'model') {
      if (!sample && legal.length > 1) {
        const features = offlineFeatures(encoder,visible), totals = features.scores.map(sum), actor = state.actor;
        const explored = random() < epsilon;
        sample = {id:String(game), seed, split:'train', step, phase:state.phase, actor, explored,
          current:totals[actor] - totals[1-actor], board:features.features[actor], actions:[]};
        if (explored) { ++exploratorySegments; ++macro.exploredSegments; }
      }
      const before = performance.now();
      if (plan.length) {
        action = plan.shift()!;
        ++macro.cacheHits;
      } else if (legal.length === 1) {
        action = legal[0];
      } else if (sample?.explored) {
        // Draw a legal first action, then each public continuation until the first reveal.
        // Decisions never have access to the successor or its hidden draw.
        action = legal[Math.floor(random()*legal.length)];
      } else {
        const allowance = Math.max(0,budgetMs - macro.thinkMs - 4);
        const decision = modelDecision(model,visible,allowance,publicSearchSalt(state,step));
        action = decision.path[0];
        plan = decision.path.slice(1);
        macro.coreMs += decision.coreMs;
        ++macro.newSearches;
      }
      macro.thinkMs += performance.now() - before;
      ++macro.calls;
    } else if (macro) {
      const before = performance.now(), decision = baseline.choose(state);
      macro.thinkMs += performance.now() - before;
      macro.coreMs += decision.elapsedMs;
      ++macro.calls;
      if (decision.diagnostics?.cacheHit) ++macro.cacheHits;
      else if (decision.nodes > 0) ++macro.newSearches;
      action = decision.action;
    } else {
      // Both seats use the same production easy policy during draft and garden settlement.
      action = shared.choose({...state,config:{...state.config,difficulty:'easy'}}).action;
    }
    assert.ok(legal.some(a=>sameAction(a,action)), 'Controller chose an illegal action');
    const next = rules.advance(state,action);
    actions.push(action);
    if (sample) sample.actions.push(encodeAction(action));
    if (macro) {
      const reveal = revealed(state,next);
      const end = state.round !== next.round || macro.turn !== next.turn || next.phase === 'round' || next.phase === 'over';
      if (reveal) ++macro.reveals;
      if (reveal || end) {
        assert.equal(plan.length,0,'Public path crossed a reveal or die boundary');
        if (sample) { rows.push(sample); sample = undefined; }
      }
      if (end) {
        macro.stepEnd = actions.length;
        assert.equal(actions.slice(macro.stepStart,macro.stepEnd).filter(a=>a.type === 'place').length,1);
        timing.push(macro);
        macro = undefined;
      }
    }
    state = next;
  }
  assert.ok(!macro && !sample && plan.length === 0);
  assert.equal(timing.length,18);
  assert.equal(timing.filter(m=>m.controller === 'model').length,opponent === 'self' ? 18 : 9);
  assert.ok(rows.length && rows.every(row=>row.actions.length && (opponent === 'self' || row.actor === modelSeat)));
  const scores = rules.scores(state), totals = scores.map(sum), winner = terminalWinner(model,state);
  assert.deepEqual(scores.map(row=>row.length),[7,7]);
  const replay:Save = {version:1, rulesVersion:RULES_VERSION, config, actions};
  checkReplay(replay,scores,winner);
  const lines = rows.map(r=>JSON.stringify({...r, margin:totals[r.actor] - totals[1-r.actor], outcome:r.actor === winner ? 1 : -1}));
  const samples = gzipSync(lines.join('\n') + '\n',{level:1});
  const replayBytes = Buffer.from(JSON.stringify(replay)+'\n');
  const summary = {...signature, winner, scores, totals, terminalOrder:state.order, firstActor, openingSteps,
    samples:rows.length, exploredSegments:exploratorySegments, timing, durationMs:performance.now()-started,
    sharedPolicy:'production easy for draft and round settlement on both seats', cppReplayVerified:true,
    replayPath:'replay.json', replaySha256:hash(replayBytes), samplesSha256:hash(samples)};
  const stage = mkdtempSync(join(dirname(dest),'.writing-'+game+'-'));
  try {
    writeFileSync(join(stage,'samples.jsonl.gz'),samples);
    writeFileSync(join(stage,'replay.json'),replayBytes);
    saveJson(join(stage,'scores.json'),summary);
    try { renameSync(stage,dest); } catch (error) {
      if (!existsSync(dest)) throw error;
      return checkExisting();
    }
  } finally {
    if (existsSync(stage)) rmSync(stage,{recursive:true,force:true});
  }
  return summary;
}
mkdirSync(dirname(dest),{recursive:true});
const result = existsSync(dest) ? checkExisting() : play();
console.log(JSON.stringify({game,generation,seed,opponent,modelSeat,winner:result.winner,scores:result.scores,
  samples:result.samples,exploredSegments:result.exploredSegments,durationMs:Math.round(result.durationMs)}));
