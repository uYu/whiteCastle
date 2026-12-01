import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {loadReviewContinuation} from './mcts-resource-future.mjs';

const out=resolve(process.argv[2]??'outputs/mcts-resource-review-20261121');
const read=path=>JSON.parse(readFileSync(path,'utf8'));
const rules=await instantiateCore(readFileSync('outputs/mcts-reuse-ab-20261121/rules.wasm'));
const run=await loadReviewContinuation(out);
const checked=[];
for(const id of ['4-78','6-109','7-39','7-45','8-73','10-204']) {
  const c=read(join(out,'alternatives','case-'+id+'.json'));
  const s=read(join(out,'alternatives','root-'+id+'.json'));
  const original=read('outputs/mcts-reuse-ab-20261121/games/game-'+c.game+'.json');
  const save=read('outputs/mcts-reuse-ab-20261121/replays/game-'+c.game+'.json');
  const paths=[save.actions.slice(c.firstStep),c.actual,
    c.candidates[0].path,c.candidates[Math.floor(c.candidates.length/2)].path,c.candidates.at(-1).path];
  let transitions=0;
  for(const path of paths) {
    const result=run(s,path);
    assert.deepEqual(run(s,path),result);
    let actual=s;
    const rolls=[],draws=[];
    for(const [step,a] of result.actions.entries()) {
      const next=rules.advance(actual,a);
      transitions++;
      if(next.round!==actual.round)rolls.push({step,round:next.round,rng:next.rng,faces:
        ['coral','black','white'].flatMap(color=>next.bridges[color].map(d=>d.value))});
      for(let tier=0;tier<2;tier++){
        const deck=actual.decks[tier],remaining=next.decks[tier];
        const count=deck.length-remaining.length;
        assert.deepEqual(remaining.map(v=>v.id),deck.slice(count).map(v=>v.id));
        for(const card of deck.slice(0,count))draws.push({step,tier,card:card.id});
      }
      actual=next;
    }
    assert.equal(actual.phase,'over');
    assert.deepEqual(rules.scores(actual),result.scores);
    assert.deepEqual(draws,result.draws);
    assert.deepEqual(rolls,result.rolls);
    assert.equal(actual.rng,result.endRng);
    if(path===paths[0])assert.deepEqual(result.scores,original.scores);
  }
  // The policy's public choices preceding the first new observation must
  // ignore changes to the referee's true remaining deck order and dice RNG.
  const changed=structuredClone(s);
  changed.rng=(changed.rng+1337)>>>0;
  for(const deck of changed.decks)deck.reverse();
  const originalLine=run(s,[]), changedLine=run(changed,[]);
  const firstEvent=r=>Math.min(r.actions.length-1,...[...r.draws,...r.rolls].map(v=>v.step));
  const boundary=Math.min(firstEvent(originalLine),firstEvent(changedLine));
  assert.deepEqual(originalLine.actions.slice(0,boundary+1),changedLine.actions.slice(0,boundary+1));
  checked.push({id,lines:paths.length,transitions,identicalPublicSteps:boundary+1});
}
writeFileSync(join(out,'continuation-verification.json'),JSON.stringify(checked,null,2)+'\n');
console.log(JSON.stringify(checked));
