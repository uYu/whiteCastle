// Offline diagnostics on a fixed world. Never used by the shipped search.
struct PrefixReach {
  int expanded = 0;
  bool truncated = false;
  vector<Action> witness;
};
bool findPersonnel(const State &root, const State &s, bool publicOnly,
                   PrefixReach &result, vector<Action> &path) {
  for (const Action &a : legal(s)) {
    if (result.expanded >= 60000) { result.truncated = true; return false; }
    result.expanded++;
    State next = advance(s, a);
    path.push_back(a);
    if (completedMainAction(mainActionSignature(root,root.actor),next,root.actor)) {
      result.witness = path;
      return true;
    }
    if (!turnDone(next,root) && !(publicOnly && openingChance(s,next))
        && findPersonnel(root,next,publicOnly,result,path)) return true;
    path.pop_back();
    if (result.truncated) break;
  }
  return false;
}
PrefixReach inspectReach(const State &s,bool publicOnly) {
  PrefixReach result;
  vector<Action> path;
  findPersonnel(s,s,publicOnly,result,path);
  return result;
}
vector<Action> fixedContinuation(const State &s,bool seekMain) {
  const State canonical=sampleHidden(s,0);
  int nodes=0;
  SearchBudget budget{nodes,12000,1e100};
  auto plans=planTurn(canonical,48,24,budget);
  std::stable_sort(plans.begin(),plans.end(),[](const Node &a,const Node &b){return a.v>b.v;});
  vector<Action> best;
  for(const Node &p:plans) {
    State current=canonical;
    vector<Action> prefix;
    for(const Action &a:p.path) {
      State next=advance(current,a);
      prefix.push_back(a);
      bool stop=openingChance(current,next)||turnDone(next,canonical);
      current=std::move(next);
      if(stop)break;
    }
    if(best.empty())best=prefix;
    if(!seekMain || completedMainAction(mainActionSignature(canonical,s.actor),current,s.actor))return prefix;
  }
  auto reach=inspectReach(canonical,true);
  return reach.witness.empty()?best:reach.witness;
}
