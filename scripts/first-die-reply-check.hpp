// Experiment only: revisit first placements under paired hidden worlds.
// Each shortened internal turn uses the frozen controller and its shared cache.
int firstDieReview(const State &source,int root,int initial,double until) {
  const int actor=source.actor;
  auto tree=std::move(openingTree);auto cache=std::move(openingCache);
  auto trace=openingTrace;auto oldDefault=std::move(cached);auto oldDiagnostics=diagnostics;
  const auto &node=tree.nodes[root];
  vector<vector<Action>> keys;
  vector<int> reps;
  auto tie=[&](int i,int j){
    const auto &x=node.edges[i],&y=node.edges[j];
    auto value=[&](const OpeningEdge &e){return e.visits?(e.linkedVisits[actor]?e.linkedProfit[actor]/e.linkedVisits[actor]:e.sum/e.visits):-1e80;};
    return value(x)>value(y);
  };
  for(int i=0;i<int(node.edges.size());++i){
    const auto &e=node.edges[i];if(!openingAllowed(node,e))continue;
    vector<Action> key;
    for(const auto &a:e.path){key.push_back(a);if(a.t==PlaceA)break;}
    auto it=std::find(keys.begin(),keys.end(),key);
    if(it==keys.end()){keys.push_back(key);reps.push_back(i);}
    else{auto &j=reps[it-keys.begin()];if(i==initial||(j!=initial&&tie(i,j)))j=i;}
  }
  reviewCounts.assign(node.edges.size(),0);reviewWorlds=0;
  reviewReps=reps;
  const uint32_t base=0x149b9bb1u;
  while(realClock()<until){
    vector<int> hits;bool finished=true;
    for(int id:reps){
      if(realClock()>=until){finished=false;break;}
      State s=sampleHidden(source,base+uint32_t(reviewWorlds)*0x85ebca6bu);
      openingTree={};openingCache={};cached={};
      openingTree.seed=s.seed;openingTree.perspective=actor;
      openingCache.round=s.round;openingCache.turn=s.turn;openingCache.actor=actor;openingCache.difficulty=1;
      openingCache.mainStart=mainActionSignature(s,actor);openingCache.mainStartKnown=true;openingCache.diceStarted=true;
      // Candidate generation cuts the path at the next hidden reveal.
      const auto &path=node.edges[id].path;
      const auto firstSignature=mainActionSignature(s,actor);
      for(const auto &a:path)s=advance(std::move(s),a);
      int counted=0,linked=0,turn=source.turn;auto signature=firstSignature;
      auto close=[&](){counted++;linked+=completedMainAction(signature,s,actor);turn=-1;};
      if(s.turn!=turn||s.phase==Round||s.round!=1)close();
      clockScale=800.;
      while(s.round==1&&s.phase!=Round&&counted<3){
        if(realClock()>=until){finished=false;break;}
        if(s.actor==actor&&turn<0){turn=s.turn;signature=mainActionSignature(s,actor);}
        int nodes=0;const int previous=s.turn;
        auto a=s.actor==actor?openingSearch(s,1,nodes):search(s,1,nodes);
        s=advance(std::move(s),a);
        if(turn==previous&&(s.turn!=previous||s.phase==Round||s.round!=1))close();
      }
      clockScale=1.;
      if(!finished)break;
      hits.push_back(counted==3&&linked==3);
    }
    if(!finished||hits.size()!=reps.size())break;
    for(size_t i=0;i<reps.size();++i)reviewCounts[reps[i]]+=hits[i];
    reviewWorlds++;
    if(reps.size()==1)break;
  }
  int best=initial;
  if(reviewWorlds)for(int id:reps)
    if(reviewCounts[id]>reviewCounts[best]||(reviewCounts[id]==reviewCounts[best]&&tie(id,best)))best=id;
  openingTree=std::move(tree);openingCache=std::move(cache);openingTrace=trace;
  cached=std::move(oldDefault);diagnostics=oldDiagnostics;
  return best;
}
