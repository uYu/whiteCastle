import assert from 'node:assert/strict';
export function searchRewardFilterSource(production) {
  const start=production.indexOf('bool rewardHasRoom(');
  const end=production.indexOf('vector<Action> useful(',start);
  assert.ok(start>=0&&end>start);
  return production.slice(start,end);
}
// Rules, state transitions, scoring and public op0 actions remain byte-identical.
// Only search-side calls are filtered; source comes from a verified frozen core.
export function applySearchRewardFilter(original,production) {
  assert.ok(!original.includes('vector<Action> searchActions('),'Already filtered');
  const endRules=original.includes('double resourceValueAt(')
    ?original.indexOf('double resourceValueAt('):original.indexOf('uint64_t mix(');
  const startTail=original.indexOf('int count(int limit = 2048)');
  assert.ok(endRules>0&&startTail>endRules);
  const body=original.slice(endRules,startTail);
  const filtered=body.replace(/\blegal\(/g,'searchActions(');
  assert.notEqual(body,filtered,'No search-side legal calls found');
  return original.slice(0,endRules)+searchRewardFilterSource(production)+'\n'+filtered+original.slice(startTail);
}
