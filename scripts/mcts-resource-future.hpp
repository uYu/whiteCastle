// Offline paired-future review. The live referee retains its original RNG
// and decks. Only the planner's scratch state is determinized.
struct ReviewRun {
  struct Draw { int step, tier, card; };
  struct Roll { int step, round; uint32_t rng; std::array<int,9> faces; };
  State state;
  vector<Action> actions;
  vector<Draw> draws;
  vector<Roll> rolls;
  int nodes=0;

  bool apply(Action action) {
    const auto options=legal(state);
    if(std::find(options.begin(),options.end(),action)==options.end())return false;
    const int step=int(actions.size());
    State next=advance(state,action);
    if(invalid)return false;
    for(int t=0;t<2;t++) {
      const auto &before=state.decks[t], &after=next.decks[t];
      if(after.size()>before.size())return false;
      const int taken=int(before.size()-after.size());
      if(!std::equal(after.begin(),after.end(),before.begin()+taken))return false;
      for(int i=0;i<taken;i++)draws.push_back({step,t,before[i]});
    }
    if(next.round!=state.round) {
      Roll roll{step,next.round,next.rng,{}};
      for(int c=0;c<3;c++) {
        if(next.bridges[c].size()!=3)return false;
        for(int i=0;i<3;i++)roll.faces[c*3+i]=next.bridges[c][i].value;
      }
      rolls.push_back(roll);
    }
    actions.push_back(action);
    state=std::move(next);
    return true;
  }

  bool finish(int width,int work) {
    int previousRound=-1, previousTurn=-1, previousActor=-1, limit=0;
    while(state.phase!=Over && actions.size()<2000) {
      if(state.phase==Round) {
        if(!apply({NextA}))return false;
        continue;
      }
      // Across subchoices, spend only the same full action's work allowance.
      if(previousRound!=state.round||previousTurn!=state.turn||previousActor!=state.actor) {
        previousRound=state.round; previousTurn=state.turn; previousActor=state.actor;
        limit=nodes+work;
      }
      const auto options=useful(state);
      if(options.empty())return false;
      if(options.size()==1) {
        if(!apply(options.front()))return false;
        continue;
      }
      const State planning=sampleHidden(state,0);
      vector<Action> path;
      if(nodes<limit) {
        SearchBudget budget{nodes,limit,1e30};
        path=planTurn(planning,width,1,budget).front().path;
      } else {
        // Work is exhausted. A legal one-step choice can finish the chain.
        Action action=options.front();
        double best=-1e99;
        for(const auto &a:options) {
          const double v=value(advance(planning,a),state.actor);
          nodes++;
          if(v>best) {best=v;action=a;}
        }
        path.push_back(action);
      }
      if(path.empty())return false;
      for(const auto &action:path) {
        const auto drawCount=draws.size(), rollCount=rolls.size();
        if(!apply(action))return false;
        if(draws.size()!=drawCount||rolls.size()!=rollCount||turnDone(state,planning))break;
      }
    }
    return state.phase==Over;
  }

  void write(bool detailed) const {
    put(1);put(nodes);put(state.order[0]);
    for(int p=0;p<2;p++)for(int n:score(state,p))put(n);
    put(state.rng);put(state.decks[0].size());put(state.decks[1].size());
    put(detailed?actions.size():0);
    if(detailed)for(const auto &a:actions)writeAction(a);
    put(detailed?draws.size():0);
    if(detailed)for(const auto &d:draws){put(d.step);put(d.tier);put(d.card);}
    put(rolls.size());
    for(const auto &r:rolls){put(r.step);put(r.round);put(r.rng);for(int v:r.faces)put(v);}
  }
};

int evaluateReviewFuture(const State &start) {
  const int width=get(),work=get(),detailed=get(),count=get();
  if(invalid||width<1||width>256||work<1||work>250000||detailed<0||detailed>1||count<0||count>2000)return -6;
  ReviewRun result{start,{},{},{},0};
  for(int i=0;i<count;i++) {
    Action a{get(),get(),get(),get(),get()};
    if(invalid||!result.apply(a))return -7;
  }
  if(ri!=ilen||!result.finish(width,work))return -8;
  result.write(detailed);
  return invalid?-5:wi;
}
