bool freeInfluenceStep(const State &s) {
  if(s.phase!=Resolve||s.pending.empty()||s.pending.front().k!=Influence||
     s.pending.front().a<=0)return false;
  const int next=s.players[s.actor].influence+1;
  // The rule core charges seals only at these three season boundaries.
  return next<=20&&next!=6&&next!=11&&next!=15;
}

// A group of fixed, nonnegative gains is a forced collection sequence when
// it fits in storage and does not replenish the currency used by exchanges.
// Any exchanges can be moved before this sequence: their only payment is
// seals, and all remaining effects are positive additions. Seal gains,
// capacity pressure, choices, costs, movement and deployments stay explicit.
bool collapsibleRewardGroup(const State &s) {
  if(s.phase!=Resolve||s.pending.empty())return false;
  const auto &g=s.pending.front();
  if(g.k!=Group||g.kids.empty())return false;
  std::array<int64_t,6> gains{};
  for(int id:g.kids) {
    const auto &e=effects[id];
    if(e.k!=Gain||e.a<0||e.a>=6||e.b<0)return false;
    if(e.a==4&&e.b>0)return false; // Can unlock a new exchange timing choice.
    gains[e.a]+=e.b;
  }
  for(int r=0;r<6;r++) {
    const int cap=r==4?5:r<3?7:2147483647;
    if(int64_t(s.players[s.actor].res[r])+gains[r]>cap)return false;
  }
  return true;
}

// Retain genuine exchange decisions before committing to collection; choose
// one representative of the equivalent resource-collection orders.
void canonicalizeRewardActions(const State &s,vector<Action> &actions) {
  if(freeInfluenceStep(s)) {
    actions.erase(std::remove_if(actions.begin(),actions.end(),[](const Action &a){
      return a.t==StopA;
    }),actions.end());
  }
  if(!collapsibleRewardGroup(s))return;
  actions.erase(std::remove_if(actions.begin(),actions.end(),[](const Action &a){
    return a.t==StopA||(a.t==ChooseA&&a.a!=0);
  }),actions.end());
}
