import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const local = (path) => pathToFileURL(resolve(path)).href;
const { newGame } = await import(local('src/game/engine.ts'));
const { instantiateCore } = await import(local('src/game/wasm/bridge.ts'));
const directory = join(import.meta.dirname, '..');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const inputs = ['baseline', 'candidate'].map((name) => read(join(directory,'probes',name+'.json')));
const bytes = readFileSync(join(directory,'before.wasm'));
const ref = await instantiateCore(bytes);
const same = (left,right) => JSON.stringify(left) === JSON.stringify(right);
const apply = (s,a) => {
  assert(ref.actions(s).some((legal) => same(legal,a)));
  return ref.advance(s,a);
};
const results = [];
for (const game of [4,10]) {
  for (const [i,input] of inputs.entries()) {
    const macro = input.data.find((entry) => entry.game===game);
    const replay = read('outputs/main-action-match-20261116/replays/game-'+game+'.json');
    const agents = await Promise.all([instantiateCore(bytes),instantiateCore(bytes)]);
    let s = newGame(replay.config);
    for (const a of [...replay.actions.slice(0, macro.step),...macro.actions]) s=apply(s,a);
    assert.equal(s.phase,'turn');
    const follow=[];
    do {
      const {turn,round,actor}=s;
      const actions=[];
      let ms=0;
      while(s.turn===turn && s.round===round && s.phase!=='round' && s.phase!=='over') {
        assert.equal(s.actor,actor);
        const d=agents[actor].choose(s);
        ms+=d.elapsedMs;
        actions.push(d.action);
        s=apply(s,d.action);
        assert(actions.length<100);
      }
      follow.push({actor,round,turn,actions,ms,scores:ref.scores(s)});
      assert(follow.length<=2);
    } while(follow.at(-1).actor!==macro.actor);
    assert.equal(follow.length,2);
    results.push({game,arm:i===0?'baseline':'candidate',rootSeat:macro.actor,rootActions:macro.actions,follow});
    writeFileSync(join(directory,'probes','follow-through.json'),JSON.stringify(results,null,2)+'\n');
    console.log(game,results.at(-1).arm,JSON.stringify(follow.at(-1).scores));
  }
}
