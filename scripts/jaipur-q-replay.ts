// Node transports the public candidates and UI labels to the Python value model.
import {readFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {RULES_VERSION} from '../src/game/storage.ts';
import type {Game, Save} from '../src/game/types.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import {loadJaipurQCore, jaipurQCandidates} from './jaipur-q-candidates.ts';

function decision(core: NativeCore, save: Save, at: string): Game {
  if (save.version !== 1 || save.rulesVersion !== RULES_VERSION || !Array.isArray(save.actions))
    throw Error('需要可以用当前 C++ 规则重放的姬路城存档');
  let state = newGame(save.config);
  let last: Game | undefined;
  for (let i = 0; i <= save.actions.length; ++i) {
    if (state.phase === 'turn' && (!last || state.round !== last.round || state.turn !== last.turn)) {
      last = state;
      if (at === 'first' || String(i) === at) return state;
    }
    if (i < save.actions.length) state = core.advance(state, save.actions[i]);
  }
  if (at === 'last' && last) return last;
  throw Error('该位置没有完整骰子行动的起点。可用 --step first 或 --step last');
}

const args = parseArgs({allowPositionals: true, options: {
  step: {type: 'string', default: 'first'},
  core: {type: 'string'},
}});
const core = await loadJaipurQCore(args.values.core);
for (const filename of args.positionals) {
  const save: Save = JSON.parse(readFileSync(filename, 'utf8'));
  const s = decision(core, save, args.values.step!);
  const {board, current, plans} = jaipurQCandidates(core, s);
  const candidates = plans.map(({path, actions, boundary, terminalMargin, terminalOutcome}) => {
    let before = s;
    const labels = path.map((action, index) => {
      const label = formatAction(before, action).label;
      if (index + 1 < path.length) before = core.advance(before, action);
      return label;
    });
    return {actions, path, labels, boundary, terminalMargin, terminalOutcome};
  });
  console.log(JSON.stringify({seed: s.config.seed, step: s.steps, round: s.round, turn: s.turn,
    actor: s.actor, board, current, candidates}));
}
