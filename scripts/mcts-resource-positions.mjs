import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { newGame } from '../src/game/engine.ts';
import { instantiateCore } from '../src/game/wasm/bridge.ts';

export const matchDir = resolve('outputs/mcts-reuse-ab-20261121');
export const reviewDir = resolve('outputs/mcts-resource-review-20261121');
export const read = path => JSON.parse(readFileSync(path, 'utf8'));
export const sha = data => createHash('sha256').update(data).digest('hex');

export async function loadPositions() {
  const manifest = read(join(matchDir, 'mcts-build.json'));
  const bytes = readFileSync(join(matchDir, 'rules.wasm'));
  assert.equal(sha(bytes), manifest.rulesHash);
  const ref = await instantiateCore(bytes);
  const audit = read(join(matchDir, 'resource-audit.json')).filter(m => m.role === 1);
  assert.equal(audit.length, 6);
  return audit.map(m => {
    const game = read(join(matchDir, 'games/game-' + m.game + '.json'));
    const replay = read(join(matchDir, game.replayPath));
    const futureDice = {};
    let s = newGame(replay.config), root;
    for (const [step, a] of replay.actions.entries()) {
      if (step === m.firstStep) root = s;
      const next = ref.advance(s, a);
      if (next.round > s.round) futureDice[next.round] = next.bridges;
      s = next;
    }
    assert.deepEqual(ref.scores(s), game.scores);
    assert.equal(root.actor, m.seat);
    assert.equal(root.phase, 'turn');
    return {id:'case-' + m.game + '-' + m.firstStep, m, root, game, replay, futureDice,
      actual:replay.actions.slice(m.firstStep, m.endStep)};
  });
}
