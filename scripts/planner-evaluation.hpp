// evaluate() reads the player, round, visible room cards, and favor occupancy.
// All card/effect/garden/yard definitions are immutable during planTurn.
// Check these dependencies by value, never by a collision-prone cache hash.
bool samePlayerEvaluation(const Player &a,const Player &b) {
  if(a.res!=b.res||a.influence!=b.influence||a.arrival!=b.arrival||
     a.card!=b.card||a.start!=b.start||a.turns!=b.turns||a.lantern!=b.lantern||
     a.court.size()!=b.court.size()||a.garden.size()!=b.garden.size()||
     a.warrior.size()!=b.warrior.size())return false;
  for(size_t i=0;i<a.court.size();i++)
    if(a.court[i].floor!=b.court[i].floor||a.court[i].room!=b.court[i].room)return false;
  return std::equal(a.garden.begin(),a.garden.end(),b.garden.begin())&&
         std::equal(a.warrior.begin(),a.warrior.end(),b.warrior.begin());
}
double plannerValue(Node &n,int index,const Node *parent=nullptr) {
  const bool shared=parent&&n.s.round==parent->s.round&&
    n.s.rooms==parent->s.rooms&&n.s.favors==parent->s.favors;
  for(int player:{index,1-index}) {
    n.evaluations[player]=shared&&samePlayerEvaluation(n.s.players[player],parent->s.players[player])
      ?parent->evaluations[player]:evaluate(n.s,player);
#ifdef WC_CHECK_EVALUATION_REUSE
    if(n.evaluations[player]!=EvaluationReference::evaluate(n.s,player))invalid=true;
#endif
  }
  n.position=n.evaluations[index]-n.evaluations[1-index];
  double v=n.position;
  if(n.s.actor==index&&n.s.phase==Resolve)
    for(int i=0;i<std::min(5,int(n.s.pending.size()));i++)
      v+=effectValue(n.s,n.s.pending[i],n.s.players[index])*.65;
#ifdef WC_CHECK_EVALUATION_REUSE
  if(v!=EvaluationReference::value(n.s,index)||n.position!=EvaluationReference::positionValue(n.s,index))invalid=true;
#endif
  return v;
}
