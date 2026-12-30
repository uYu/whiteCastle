// Offline diagnostic for archived matches. Every legal-action query, transition
// and score uses the match's original C++ Wasm. No policy is rerun here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';
import { formatAction } from '../src/game/action-labels.ts';

const [src = 'outputs/triple-vs-5647a6f-5s-100-v1', out = join(src, 'plan-audit')] = process.argv.slice(2);
const read = name => JSON.parse(readFileSync(join(src, name)));
const protocol = read('protocol.json');
const summary = read('summary.json');
const bytes = readFileSync(join(src, 'after.wasm'));
const sha = createHash('sha256').update(bytes).digest('hex');
assert.equal(sha, protocol.hashes.after);
assert.equal(summary.gamesVerified, protocol.games.length);
const core = await instantiateCore(bytes);
const keys = protocol.resources;
assert.deepEqual(keys, ['food', 'iron', 'pearl', 'coin', 'seal']);
const sum = values => values.reduce((a,b) => a+b, 0);
const fields = (state, seat) => keys.map(k => state.players[seat][k]);
const category = { gate: '派人', garden: '派人', warrior: '派人', climb: '晋升', trade: '兑换', pay: '支付', place: '放骰' };

function outsideInventory(state, seat) {
  const {log, players, ...view} = state;
  const self = {...players[seat]};
  for (const key of keys) delete self[key];
  return {...view, players:players.map((p,i) => i === seat ? self : p)};
}

// Remove only the positive net increments from this one move. Negative net
// changes, the spent die and its location all remain as in the archive. A
// legal path is comparable only while everything besides own stock is equal.
function check(game, moves, i, replay, states, views) {
  const m = moves[i], seat = m.seat;
  const delta = fields(states[m.endStep], seat).map((v,k) => Math.max(0, v-m.start.resources[k]));
  const next = moves[i+1], second = moves[i+2] ?? next;
  const row = {
    id: game.id, ply:i+1, seat, round:m.round, nextCrossRound:next ? next.round !== m.round : null,
    prevPure:moves[i-1]?.resource ?? false, nextPure:next?.resource ?? false,
    nextMain:next?.main ?? null, gain:delta, units:sum(delta), variants:0,
    minNext:null, minTwo:null, minEnd:null, minScores:null, removeOneType:{},
  };
  assert(row.units > 0);
  function probe(keep) {
    let state = structuredClone(states[m.endStep]);
    keys.forEach((key,k) => {state.players[seat][key] -= delta[k]-keep[k];});
    for (let step=m.endStep; step<replay.actions.length; ++step) {
      // If all holdings have converged, further observations are identical.
      if (keys.every(key => state.players[seat][key] === states[step].players[seat][key]))
        return {step:null, equal:true};
      const action = replay.actions[step];
      if (!core.actions(state).some(a => same(a,action))) {
        assert.equal(state.actor,seat);
        const onMove = moves.findIndex(x => x.firstStep <= step && step < x.endStep);
        return {step, kind:category[action.type] ?? '其他', action:action.type,
          label:formatAction(states[step],action).label,
          blockedPly:onMove < 0 ? null : onMove+1, blockedRound:state.round,
          atRoundEnd:onMove < 0};
      }
      state = core.advance(state,action);
      if (!same(outsideInventory(state,seat),views[step+1])) {
        return {step, kind:'其他状态变化', action:action.type,
          label:formatAction(states[step],action).label, diverged:true};
      }
    }
    assert.equal(state.phase,'over');
    const scores = core.scores(state);
    assert.deepEqual(scores[1-seat], game.scores[1-seat]);
    return {step:null, equal:same(scores,game.scores), pointsLost:game.totals[seat]-sum(scores[seat])};
  }

  function visit(keep) {
    if (keep.length < keys.length) {
      for (let n=0; n<=delta[keep.length]; ++n) visit([...keep,n]);
      return;
    }
    ++row.variants;
    const result = probe(keep);
    const units = sum(keep);
    const byNext = !!next && result.step !== null && result.step < next.endStep;
    const byTwo = !!second && result.step !== null && result.step < second.endStep;
    const blocked = result.step !== null && !result.diverged;
    if (units === 0) {
      assert(!result.diverged);
      Object.assign(row, {label:result.equal ? '七项同分' : '终分改变', kind:'终分', ...result, blocked, byNext, byTwo});
    }
    const dropped = keys.filter((k,j) => keep[j] !== delta[j]);
    if (dropped.length===1 && keep[keys.indexOf(dropped[0])]===0) {
      row.removeOneType[dropped[0]] = {...result,blocked,byNext,byTwo};
    }
    if (result.diverged) row.nonStockDivergences = (row.nonStockDivergences ?? 0) + 1;
    function save(key) {
      const best = row[key];
      if (!best || best.units>units) row[key] = {units,keep,ties:1};
      else if (best.units===units) ++best.ties;
    }
    if (next && !byNext) save('minNext');
    if (second && !byTwo) save('minTwo');
    if (result.step===null) save('minEnd');
    if (result.equal) save('minScores');
  }
  visit([]);
  assert(row.minEnd.units<=row.minScores.units && row.minScores.units<=row.units);
  if (next) {
    assert(row.minNext.units<=row.minTwo.units && row.minTwo.units<=row.minEnd.units);
    assert.equal(row.minNext.units>0,row.byNext);
    assert.equal(row.minTwo.units>0,row.byTwo);
  }
  assert.equal(row.minEnd.units>0,row.blocked);
  return row;
}

const rows = [];
for (const {id, seed, candidateSeat} of protocol.games) {
  const game = read('games/game-'+id+'.json');
  const replay = read(game.replayPath);
  assert.deepEqual(game.hashes,protocol.hashes);
  assert.deepEqual(replay.config,{ ...protocol.config,seed });
  assert.equal(candidateSeat,game.candidateSeat);
  const states = [newGame(replay.config)];
  for (const a of replay.actions) {
    const state = states.at(-1);
    assert(core.actions(state).some(b => same(a,b)));
    states.push(core.advance(state,a));
  }
  assert.equal(states.at(-1).phase,'over');
  assert.deepEqual(core.scores(states.at(-1)),game.scores);
  const moves = game.moves.filter(m => m.seat===candidateSeat);
  assert.equal(moves.length,9);
  const views = states.map(s => outsideInventory(s,candidateSeat));
  for (const [i,m] of moves.entries()) if (m.resource) {
    assert.equal(m.version,'after');
    assert.deepEqual(fields(states[m.firstStep],candidateSeat),m.start.resources);
    assert.deepEqual(fields(states[m.endStep],candidateSeat),m.end.resources);
    rows.push(check(game,moves,i,replay,states,views));
  }
  if (id%10===0) console.log('Verified',id,'games,',rows.length,'resource actions');
}
const expected = summary.summaries.find(s=>s.role==='after');
assert.equal(rows.length,expected.pure);
assert.equal(rows.filter(x=>x.byNext).length,expected.nextBlocked);
assert.equal(rows.filter(x=>x.blocked).length,expected.laterBlocked);
mkdirSync(out,{recursive:true});
const destination = join(out,'stock.json');
writeFileSync(destination+'.tmp',JSON.stringify(rows,null,2)+'\n');
renameSync(destination+'.tmp',destination);
console.log('Validated',sum(rows.map(x=>x.variants)),'inventory subsets');
