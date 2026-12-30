// Instrumentation for the archived policy, inside namespace linked.
// Never reads the actual future or feeds information back into selection.
struct Spot {
  int color=-1, side=-1, space=-1, value=-1, id=-1;
  void set(const State &s,const Action &a) {
    auto d=getDie(s,a.a,a.b);
    color=a.a; side=a.b; space=a.c; value=d.value; id=d.id;
  }
};
struct Projection {
  Spot next, reply;
  bool alternate=false, started=false, complete=false, learned=false;
  int pre=0, post=0, own=0, opponent=0;
  MainActionSignature initial{}, change{};
  vector<Action> actions;
  void before(const State &s,int actor,int start,const vector<Action> &path,int visits) {
    if (complete) return;
    if (s.phase==Turn && s.actor!=actor && reply.id<0 && !started)
      for (auto a:path) if(a.t==PlaceA) reply.set(s,a);
    if (!started && s.actor==actor && s.phase==Turn &&
        (s.round-1)*3+s.players[actor].turns==start+1) {
      started=true;
      learned=visits>0;
      pre=total(s,actor);
      initial=mainActionSignature(s,actor);
    }
    if (!started) return;
    for (auto a:path) {
      if (a.t==PlaceA) next.set(s,a);
      actions.push_back(a);
    }
  }
  void after(const State &s,int actor,int start) {
    if (!started || complete || (s.round-1)*3+s.players[actor].turns<start+2) return;
    post=total(s,actor);
    change=mainActionSignature(s,actor);
    for (int j=0;j<4;j++) change[j]-=initial[j];
    complete=true;
  }
  void finish(const State &s,int actor) {
    own=total(s,actor); opponent=total(s,1-actor);
  }
};
static vector<Projection> forecasts[2];
