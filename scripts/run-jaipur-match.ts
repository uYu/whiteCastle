// Paired, real-time games. C++ owns every legal action, transition and score.
import assert from 'node:assert/strict';
import {copyFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {newGame} from '../src/game/engine.ts';
import type {Action, Save} from '../src/game/types.ts';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {modelDecision, publicSearchSalt, revealed} from './jaipur-match-policy.ts';
import {terminalWinner} from './jaipur-q-candidates.ts';
import {openingStateHash} from './fixed-opening.ts';
import {child, defaultOut, defaultWasm, hash, matchConfig, openingFile, prepareOpenings,
  readJson, sameAction, saveJson, seeds, verifyOpening} from './jaipur-match-openings.ts';

const budgetMs = 5000;
const defaultWeights = resolve('outputs/jaipur-outcome-v2/model.json');
const expectedModel = 'f0ba21af813b2a8b61bace135da280b7f41bf81937f29795fc22ed4613ff3ccf';
const controller = (seat: number, modelSeat: number) => seat === modelSeat ? 'model' : 'default';
const label = (seed: number, seat: number) => seed + '-q' + seat;
const sum = (row: number[]) => row.reduce((a,b) => a + b, 0);
type DiceClock = {
  round:number; turn:number; actor:number; controller:'default'|'model'; budgetMs:number;
  stepStart:number; stepEnd:number; thinkMs:number; coreMs:number; calls:number; newSearches:number;
  cacheHits:number; reveals:number; elapsedMs:number; overBudgetMs:number;
};

async function game(out: string, seed: number, modelSeat: number) {
  const id = label(seed,modelSeat), protocol = readJson(join(out,'protocol.json'));
  assert.ok(protocol.seeds.includes(seed) && (modelSeat === 0 || modelSeat === 1));
  const rulesBytes = readFileSync(join(out,'default.wasm')), modelBytes = readFileSync(join(out,'core.wasm'));
  assert.equal(hash(rulesBytes), protocol.defaultCoreSha256);
  assert.equal(hash(modelBytes), protocol.modelCoreSha256);
  const [rules, model, defaultDice, round0, round1] = await Promise.all(
    [rulesBytes, modelBytes, rulesBytes, rulesBytes, rulesBytes].map(bytes => instantiateCore(bytes)));
  const opening = readJson(openingFile(out,seed)), config = matchConfig(seed);
  assert.deepEqual(config, opening.config);
  assert.equal(opening.defaultCoreSha256, protocol.defaultCoreSha256);
  assert.equal(opening.stateHash, protocol.openings[seed]);
  let state = newGame(config);
  const actions: Action[] = [...opening.actions], decisions = [...opening.decisions];
  for (const action of actions) state = rules.advance(state, action);
  verifyOpening(state, opening);
  const gamePath = join(out,'games',id+'.json'), replayPath = 'replays/'+id+'.json';
  if (existsSync(gamePath)) {
    const finished = readJson(gamePath), replay:Save = readJson(join(out,replayPath));
    assert.deepEqual(replay.config, config);
    assert.deepEqual(replay.actions.slice(0,actions.length), actions);
    assert.equal(finished.defaultCoreSha256, protocol.defaultCoreSha256);
    assert.equal(finished.modelCoreSha256, protocol.modelCoreSha256);
    assert.equal(finished.openingHash, opening.stateHash);
    assert.equal(finished.modelSeat, modelSeat);
    for (const a of replay.actions.slice(actions.length)) state = rules.advance(state,a);
    assert.equal(state.phase, 'over');
    assert.deepEqual(rules.scores(state), finished.scores);
    assert.equal(terminalWinner(model,state), finished.winner);
    assert.equal(finished.macros.length,18);
    return;
  }
  const macros: DiceClock[] = [], roundPolicies = [round0, round1], started = performance.now();
  let macro: DiceClock | undefined, macroStart = 0, plan: Action[] = [];
  while (state.phase !== 'over') {
    assert.ok(actions.length < 3000, 'C++ game did not terminate');
    if (!macro && state.phase === 'turn') {
      macroStart = performance.now();
      macro = {round:state.round, turn:state.turn, actor:state.actor, controller:controller(state.actor,modelSeat),
        budgetMs, stepStart:actions.length, stepEnd:-1, thinkMs:0, coreMs:0, calls:0, newSearches:0,
        cacheHits:0, reveals:0, elapsedMs:0, overBudgetMs:0};
      plan = [];
    }
    const legal = rules.actions(state);
    assert.ok(legal.length > 0);
    const step = actions.length, actor = state.actor;
    const remaining = macro ? Math.max(0,budgetMs - macro.thinkMs) : null;
    let source:string, action: Action, coreMs = 0, search = false, cached = false;
    let diagnostics: unknown = null;
    const begin = performance.now();
    if (macro) assert.equal(actor,macro.actor, 'Unexpected change of actor inside a die');
    if (macro?.controller === 'model') {
      if (plan.length) {
        action = plan.shift()!;
        assert.ok(legal.some(a => sameAction(action,a)), 'Cached public Q path is not legal');
        source = 'model-cache';
        cached = true;
      } else if (legal.length === 1) {
        action = legal[0]; source = 'forced';
      } else {
        const salt = publicSearchSalt(state,step);
        // Budget includes encoding, stdout-independent native inference and cache operations.
        // Allow a small bridge/clock-poll margin. The search handles its own reveal reserve.
        const d = modelDecision(model,state,Math.max(0, remaining! - 4), salt);
        plan = d.path.slice(1); action = d.path[0]; coreMs = d.coreMs;
        const {path, ...stats} = d;
        diagnostics = {...stats, pathLength:path.length, plannedPath:path};
        source = 'model-search'; search = d.allowed > 0;
      }
    } else {
      const engine = macro ? defaultDice : roundPolicies[actor];
      const d = engine.choose(state);
      action = d.action; coreMs = d.elapsedMs; diagnostics = d.diagnostics;
      cached = !!d.diagnostics?.cacheHit;
      search = !cached && d.nodes > 0;
      source = macro ? (cached ? 'default-cache' : 'default-dice') : 'shared-round-end';
    }
    const thinkMs = performance.now()-begin;
    const info = {step, actor, round:state.round, turn:state.turn, phase:state.phase, controller:macro?.controller ?? 'default',
      source, action, thinkMs, coreMs, remainingBeforeMs:remaining, diagnostics};
    decisions.push(info);
    if (macro) {
      macro.thinkMs += thinkMs; macro.coreMs += coreMs; macro.calls++;
      macro.newSearches += Number(search); macro.cacheHits += Number(cached);
    }
    assert.ok(legal.some(a => sameAction(a,action)), 'Controller chose an illegal action');
    const next = rules.advance(state,action);
    actions.push(action);
    if (macro) {
      if (revealed(state,next)) {
        macro.reveals++;
        assert.equal(plan.length,0,'A Q plan crossed a random reveal');
      }
      if (state.round !== next.round || macro.turn !== next.turn || next.phase === 'round' || next.phase === 'over') {
        assert.equal(plan.length,0,'A Q plan crossed a dice boundary');
        macro.stepEnd = actions.length; macro.elapsedMs = performance.now()-macroStart;
        macro.overBudgetMs = Math.max(0, macro.thinkMs - budgetMs);
        assert.equal(actions.slice(macro.stepStart,macro.stepEnd).filter(a => a.type === 'place').length, 1);
        macros.push(macro);
        saveJson(join(out,'progress',id+'.json'), {seed,modelSeat,macros:macros.length,round:state.round,step:actions.length});
        macro = undefined;
      }
    }
    state = next;
  }
  assert.equal(macros.length,18);
  assert.equal(macros.filter(m=>m.controller === 'model').length,9);
  assert.equal(actions.length,decisions.length);
  const scores = rules.scores(state), winner = terminalWinner(model,state);
  assert.ok(scores.length===2 && scores.every(row=>row.length===7));
  const replay: Save = {version:1, rulesVersion:2, config, actions};
  let verified = newGame(config);
  for (const a of actions) verified = rules.advance(verified,a);
  assert.deepEqual(verified,state);
  assert.deepEqual(model.scores(verified),scores);
  assert.equal(terminalWinner(model,verified),winner);
  saveJson(join(out,replayPath),replay);
  const result = {id,seed,modelSeat,modelFirst:opening.firstActor===modelSeat,openingHash:opening.stateHash,
    defaultCoreSha256:protocol.defaultCoreSha256,modelCoreSha256:protocol.modelCoreSha256,modelSha256:protocol.modelSha256,
    openingSteps:opening.actions.length,firstActor:opening.firstActor,winner,winnerController:controller(winner,modelSeat),
    terminalOrder:state.order,scores,totals:scores.map(sum),macros,decisions,replayPath,cppReplayVerified:true,
    durationMs:performance.now()-started};
  saveJson(gamePath,result);
  console.log(id,result.winnerController,result.totals.join('/'), 'max dice think ms',Math.max(...macros.map(m=>m.thinkMs)).toFixed(1));
}

async function run(out: string, workers: number, weights: string, selected: number[], prepareOnly: boolean) {
  assert.ok(Number.isInteger(workers) && workers>=1 && workers<=10);
  const defaultBytes = readFileSync(defaultWasm), binary = readFileSync(join(out,'core.wasm'));
  const modelSha256 = hash(readFileSync(weights));
  if (weights === defaultWeights) assert.equal(modelSha256,expectedModel);
  if (out === defaultOut) {
    assert.equal(weights, defaultWeights);
    assert.deepEqual(selected,seeds);
  }
  const built = readJson(join(out,'core-build.json'));
  assert.equal(built.modelSha256,modelSha256);
  assert.equal(built.wasmSha256,hash(binary));
  assert.equal(built.productionWasmSha256,hash(defaultBytes));
  const protocolPath = join(out,'protocol.json');
  if (existsSync(protocolPath)) {
    const existing = readJson(protocolPath);
    assert.equal(modelSha256, existing.modelSha256);
    assert.deepEqual(selected, existing.seeds);
  }
  await prepareOpenings(out,selected);
  // Freeze the exact normal-difficulty production bytes for every process and replay.
  const frozen = join(out,'default.wasm');
  if (!existsSync(frozen)) copyFileSync(defaultWasm,frozen);
  assert.equal(hash(readFileSync(frozen)),hash(defaultBytes));
  const protocol = {version:1, seeds:selected, budgetMs, modelSha256, defaultCoreSha256:hash(defaultBytes), modelCoreSha256:hash(binary),
    modelPath:weights, defaultSource:defaultWasm, firstSeat:0,
    setupPolicy:'Both seats use the production normal AI for setup. The resulting prefix to the first die is generated once per seed and reused in both seats. Garden/round settlement choices use separate production normal AI instances for each seat.',
    timing:'Every die has one 5000ms think allowance. Q paths stop at reveal; replanning uses the remaining cumulative measured think time. The unchanged default normal AI owns its internal cumulative 5000ms die budget and plan cache. Actual wall time spent deciding and C++ call time are recorded separately for every die.',
    openings:Object.fromEntries(selected.map(seed=>[seed,readJson(openingFile(out,seed)).stateHash]))};
  if (existsSync(protocolPath)) assert.deepEqual(protocol,readJson(protocolPath));
  else saveJson(protocolPath,protocol);
  if (prepareOnly) return;
  const tasks = selected.flatMap(seed=>[0,1].map(seat=>({seed,seat})));
  let next = 0;
  async function lane() {
    while (next<tasks.length) {
      const {seed,seat} = tasks[next++];
      await child(fileURLToPath(import.meta.url),['--out',out,'--game',String(seed),'--seat',String(seat)]);
    }
  }
  mkdirSync(join(out,'games'),{recursive:true});
  await Promise.all(Array.from({length:workers},lane));
}

const args = parseArgs({options:{out:{type:'string'},workers:{type:'string',default:'4'},
  model:{type:'string'},seeds:{type:'string'},game:{type:'string'},seat:{type:'string'},'prepare-only':{type:'boolean',default:false}}});
const out = resolve(args.values.out ?? defaultOut);
if (args.values.game) await game(out,Number(args.values.game),Number(args.values.seat));
else await run(out,Number(args.values.workers),resolve(args.values.model ?? defaultWeights),
  args.values.seeds ? args.values.seeds.split(',').map(Number) : seeds, args.values['prepare-only']);
