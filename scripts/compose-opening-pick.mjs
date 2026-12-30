import assert from 'node:assert/strict';

// Build the draft engine from the exact same rule source as the dice engine.
export function withDraft(old,header) {
  let code=old;
  function edit(a,b){assert.equal(code.split(a).length,2,a);code=code.replace(a,()=>b);}
  const search='Action search(const State &s, int difficulty, int &nodes) {';
  edit(search,header+'\n'+search);
  const setup='  SearchBudget budget{nodes, limit, begin + allowance};';
  edit(setup,setup+`
  if(s.phase==Draft && primary) {
    SearchBudget draftBudget{nodes,1000000000,budget.deadline};
    auto path=openingPick::choose(s,draftBudget);
    if(!path.empty()) {
      remember(s,path,0);
      diagnostics.planLength=int(path.size());
      cached.spent+=wc_now()-begin;
      ++cached.cursor;
      return deliver(path.front());
    }
  }`);
  return code;
}
