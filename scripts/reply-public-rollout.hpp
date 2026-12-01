#pragma once

// The referee advances one sampled physical world. A decision is planned on
// a separate world determined only by the current public observation. When a
// card or new dice appear, the remainder of that hypothetical plan expires.
inline bool replyPublicRollout(State &world, SearchBudget &budget, int &publicReplans) {
  int previousRound=-1, previousTurn=-1, previousActor=-1, planLimit=0;
  while(world.phase!=Over) {
    if(budget.exhausted())return false;
    if(world.round!=previousRound || world.turn!=previousTurn || world.actor!=previousActor) {
      previousRound=world.round; previousTurn=world.turn; previousActor=world.actor;
      planLimit=budget.nodes+std::min(2200,budget.limit-budget.nodes);
    }
    const auto actions=useful(world);
    if(actions.empty())return false;
    if(actions.size()==1) {
      world=advance(std::move(world),actions.front()); ++budget.nodes;
      if(invalid)return false;
      continue;
    }
    ++publicReplans;
    // sampleHidden already mixes the public round and turn. Use the public
    // step count here, never the referee's seed, RNG or deck order.
    const State planning=sampleHidden(world,uint32_t(world.steps)*0x9e3779b9u^0x3762dd45u);
    vector<Action> path;
    if(budget.nodes<planLimit) {
      SearchBudget local{budget.nodes,planLimit,budget.deadline};
      auto plans=planTurn(planning,16,1,local);
      if(!plans.empty())path=std::move(plans.front().path);
    } else {
      // A reveal does not grant another beam-search allowance for this die.
      double best=-1e99;
      for(const auto &a:actions) {
        if(budget.exhausted())return false;
        const double score=value(advance(planning,a),planning.actor); ++budget.nodes;
        if(score>best){best=score;path.assign(1,a);}
      }
    }
    if(path.empty()||invalid)return false;
    for(const auto &a:path) {
      if(budget.exhausted())return false;
      const auto lower=world.decks[0].size(), upper=world.decks[1].size();
      world=advance(std::move(world),a); ++budget.nodes;
      if(invalid)return false;
      if(world.decks[0].size()!=lower || world.decks[1].size()!=upper || turnDone(world,planning))break;
    }
  }
  return true;
}
