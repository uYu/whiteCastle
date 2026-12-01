// Experimental first-round information-set tree. C++ remains the sole referee.
#include <unordered_map>
void writeAction(const Action &a);
struct OpeningEdge {
  vector<Action> path;
  int visits=0;
  double sum=0;
  vector<Action> example;
  uint32_t exampleSalt=0;
  double exampleValue=0;
  std::array<int,14> openingScores{};
  OpeningEdge()=default;
  explicit OpeningEdge(vector<Action> actions):path(std::move(actions)) {}
};
struct OpeningNode {
  uint64_t key=0;
  int actor=0,phase=0,turn=0,visits=0;
  bool proposalsReady=false;
  vector<OpeningEdge> edges;
};
struct OpeningTree {
  uint32_t seed=0,iteration=0;
  int perspective=-1;
  vector<OpeningNode> nodes;
  std::unordered_map<uint64_t,int> observed;
};
struct OpeningCache {
  int round=-1,turn=-1,actor=-1,difficulty=-1,lastStep=-1;
  bool diceStarted=false;
  double spent=0;
  uint64_t lastKey=0;
  Action last;
  vector<Action> actions;
  vector<uint64_t> keys;
  size_t cursor=0;
};
struct OpeningTrace {
  int root=-1,simulations=0,incomplete=0,horizonHits=0,maxDepth=0,reused=0;
  int generated=0,cacheHit=0,expired=0,rootUseful=0,rootCovered=0;
  int draftNodes=0,diceNodes=0,maximumTurn=0,pendingCutoffs=0;
  int chosen=-1;
  double spentBefore=0,allowance=0,spentAfter=0;
};
static OpeningTree openingTree;
static OpeningCache openingCache;
static OpeningTrace openingTrace;
bool openingEnd(const State &s) { return s.phase==Over||s.round>1; }
bool openingChance(const State &before,const State &after) {
  return before.rng!=after.rng||before.decks[0].size()!=after.decks[0].size()||
      before.decks[1].size()!=after.decks[1].size();
}
void openingExpand(OpeningNode &node,const State &state,SearchBudget &budget) {
  if(node.proposalsReady)return;
  const size_t previous=node.edges.size();
  const State canonical=sampleHidden(state,0);
  const auto first=useful(canonical);
  if(first.size()==1) {
    node.edges.emplace_back(vector<Action>{first[0]});
    node.proposalsReady=true;
  }
  else {
    const int planLimit=budget.nodes+12000;
    SearchBudget generation{budget.nodes,std::min(budget.limit,planLimit),budget.deadline};
    auto plans=planTurn(canonical,96,std::max(24,int(first.size())+8),generation);
    node.proposalsReady=budget.nodes>=planLimit||!generation.exhausted();
    for(const auto &plan:plans) {
      State current=canonical;vector<Action> prefix;
      for(const auto &a:plan.path) {
        const uint32_t rng=current.rng;
        const std::array<size_t,2> sizes{current.decks[0].size(),current.decks[1].size()};
        prefix.push_back(a);current=advance(std::move(current),a);budget.nodes++;
        if(current.rng!=rng||current.decks[0].size()!=sizes[0]||current.decks[1].size()!=sizes[1]||turnDone(current,canonical))break;
      }
      if(prefix.empty())continue;
      if(std::none_of(node.edges.begin(),node.edges.end(),[&](const auto &e){return e.path==prefix;}))node.edges.emplace_back(std::move(prefix));
    }
    // A legal first action never disappears merely because its long chain
    // did not finish in proposal generation. Its remaining choices get a node.
    for(const auto &a:first)
      if(std::none_of(node.edges.begin(),node.edges.end(),[&](const auto &e){return e.path[0]==a;}))node.edges.emplace_back(vector<Action>{a});
  }
  openingTrace.generated+=int(node.edges.size()-previous);
}
int openingAdd(const State &state,SearchBudget &budget) {
  OpeningNode node;node.key=publicHash(state);node.actor=state.actor;
  node.phase=state.phase;node.turn=state.turn;
  openingExpand(node,state,budget);
  openingTrace.draftNodes+=state.phase==Draft;
  openingTrace.diceNodes+=state.phase==Turn;
  openingTrace.maximumTurn=std::max(openingTrace.maximumTurn,state.turn);
  const int id=int(openingTree.nodes.size());
  openingTree.nodes.push_back(std::move(node));openingTree.observed.emplace(openingTree.nodes[id].key,id);
  return id;
}
int openingRoot(const State &state,SearchBudget &budget,uint64_t key) {
  const auto found=openingTree.observed.find(key);
  if(found==openingTree.observed.end())return openingAdd(state,budget);
  openingExpand(openingTree.nodes[found->second],state,budget);
  return found->second;
}
int openingSelect(int id) {
  const auto &node=openingTree.nodes[id];
  // Cover different first actions before extra resource/payment variants.
  for(size_t i=0;i<node.edges.size();i++) {
    const auto &e=node.edges[i];if(e.visits)continue;
    if(std::none_of(node.edges.begin(),node.edges.end(),[&](const auto &x){return x.visits&&x.path[0]==e.path[0];}))return int(i);
  }
  for(size_t i=0;i<node.edges.size();i++)if(!node.edges[i].visits)return int(i);
  int best=0;double maximum=-1e99;
  const double sign=node.actor==openingTree.perspective?1:-1;
  for(size_t i=0;i<node.edges.size();i++) {
    const auto &e=node.edges[i];
    const double ucb=sign*e.sum/e.visits+20*std::sqrt(2*std::log(node.visits+1.)/e.visits);
    if(ucb>maximum){maximum=ucb;best=int(i);}
  }
  return best;
}
int openingBest(int id) {
  const auto &node=openingTree.nodes[id];int best=0;
  const double sign=node.actor==openingTree.perspective?1:-1;
  for(size_t i=1;i<node.edges.size();i++) {
    const auto &a=node.edges[i],&b=node.edges[best];
    if(a.visits>b.visits||(a.visits==b.visits&&a.visits&&sign*a.sum/a.visits>sign*b.sum/b.visits))best=int(i);
  }
  return best;
}
int openingDecision(int root,const State &source,const vector<Action> &actions,int &nodes) {
  const auto &node=openingTree.nodes[root];
  int best=openingBest(root);
  if(node.edges[best].visits)return best;
  const State sample=sampleHidden(source,0);
  double maximum=-1e99;
  for(const auto &a:actions) {
    const auto edge=std::find_if(node.edges.begin(),node.edges.end(),[&](const auto &e){return e.path.front()==a;});
    if(edge==node.edges.end())continue;
    const double score=value(advance(sample,a),source.actor);
    nodes++;
    if(score>maximum){maximum=score;best=int(edge-node.edges.begin());}
  }
  return best;
}
Action openingSearch(const State &source,int difficulty,int &nodes) {
  if(source.round!=1||difficulty==0)return search(source,difficulty,nodes);
  const double begin=wc_now();openingTrace={};
  const auto actions=useful(source);if(actions.empty()){invalid=true;return {};}
  if(openingTree.seed!=source.seed||openingTree.perspective!=source.actor) {
    openingTree={};openingCache={};openingTree.seed=source.seed;openingTree.perspective=source.actor;
  }
  bool same=openingCache.round==source.round&&openingCache.turn==source.turn&&openingCache.actor==source.actor&&
      openingCache.difficulty==difficulty&&source.steps>=openingCache.lastStep;
  if(source.phase==Turn&&!openingCache.diceStarted)same=false;
  if(!same) {
    openingCache={};openingCache.round=source.round;openingCache.turn=source.turn;
    openingCache.actor=source.actor;openingCache.difficulty=difficulty;
  }
  if(source.phase==Turn)openingCache.diceStarted=true;
  openingTrace.spentBefore=openingCache.spent;
  const uint64_t key=publicHash(source);
  auto deliver=[&](const Action &a) {
    openingCache.spent+=wc_now()-begin;openingTrace.spentAfter=openingCache.spent;
    openingCache.lastKey=key;openingCache.lastStep=source.steps;openingCache.last=a;return a;
  };
  if(same&&openingCache.lastKey==key&&openingCache.lastStep==source.steps) {
    openingTrace.cacheHit=1;return deliver(openingCache.last);
  }
  if(openingCache.cursor<openingCache.keys.size()&&openingCache.keys[openingCache.cursor]==key&&
      std::find(actions.begin(),actions.end(),openingCache.actions[openingCache.cursor])!=actions.end()) {
    openingTrace.cacheHit=2;return deliver(openingCache.actions[openingCache.cursor++]);
  }
  if(actions.size()==1){openingTrace.cacheHit=3;return deliver(actions[0]);}
  const double budgetTotal=difficulty==2?8000:5000,remaining=std::max(0.,budgetTotal-openingCache.spent);
  if(remaining<=0) {
    openingTrace.expired=1;Action a=actions[0];double maximum=-1e99;
    const State sample=sampleHidden(source,0);
    for(const auto &candidate:actions){auto n=advance(sample,candidate);nodes++;const double v=value(n,source.actor);if(v>maximum){maximum=v;a=candidate;}}
    return deliver(a);
  }
  const double reserve=same?std::min(100.,remaining*.1):std::min(600.,remaining*.12);
  openingTrace.allowance=remaining-reserve;
  SearchBudget budget{nodes,1000000000,begin+openingTrace.allowance};
  const int root=openingRoot(source,budget,key);
  openingTrace.root=root;openingTrace.reused=openingTree.nodes[root].visits;
  openingTrace.rootUseful=int(actions.size());
  for(const auto &a:actions)openingTrace.rootCovered+=std::any_of(openingTree.nodes[root].edges.begin(),openingTree.nodes[root].edges.end(),[&](const auto &e){return e.path[0]==a;});
  while(!budget.exhausted()) {
    const uint32_t salt=++openingTree.iteration*0x85ebca6bu;
    State s=sampleHidden(source,salt);int current=root;
    vector<std::pair<int,int>> route;vector<Action> plan;
    bool complete=true;
    while(!openingEnd(s)) {
      if(budget.exhausted()||route.size()>512){complete=false;break;}
      const int edge=openingSelect(current);
      const auto prefix=openingTree.nodes[current].edges[edge].path;
      route.push_back({current,edge});
      for(const auto &a:prefix){s=advance(std::move(s),a);nodes++;plan.push_back(a);}
      openingTrace.maxDepth=std::max(openingTrace.maxDepth,int(route.size()));
      if(openingEnd(s))break;
      auto it=openingTree.observed.find(publicHash(s));
      current=it==openingTree.observed.end()?openingAdd(s,budget):it->second;
    }
    if(!complete){openingTrace.incomplete++;break;}
    openingTrace.horizonHits++;openingTrace.pendingCutoffs+=!s.pending.empty();
    std::array<int,14> openingScores{};
    const auto own=score(s,source.actor),opp=score(s,1-source.actor);
    std::copy(own.begin(),own.end(),openingScores.begin());std::copy(opp.begin(),opp.end(),openingScores.begin()+7);
    if(!rollout(s,budget,difficulty==2?24:16)){openingTrace.incomplete++;break;}
    double v=total(s,source.actor)-total(s,1-source.actor);if(v==0)v=s.order[0]==source.actor?.25:-.25;
    for(const auto &[id,edge]:route){auto &n=openingTree.nodes[id];n.visits++;n.edges[edge].visits++;n.edges[edge].sum+=v;}
    if(!route.empty()) {
      auto &e=openingTree.nodes[root].edges[route[0].second];
      e.example=std::move(plan);e.exampleSalt=salt;e.exampleValue=v;e.openingScores=openingScores;
    }
    openingTrace.simulations++;
  }
  const int best=openingDecision(root,source,actions,nodes);openingTrace.chosen=best;
  const auto &selected=openingTree.nodes[root].edges[best];
  openingCache.actions=selected.visits?selected.path:vector<Action>{selected.path.front()};
  openingCache.keys.clear();openingCache.cursor=0;
  State expected=sampleHidden(source,0);
  for(const auto &a:openingCache.actions){openingCache.keys.push_back(publicHash(expected));expected=advance(std::move(expected),a);}
  const auto a=openingCache.actions[0];openingCache.cursor=1;return deliver(a);
}
void writeOpeningTrace() {
  put(1);put(openingTrace.root);put(openingTrace.simulations);put(openingTrace.incomplete);
  put(openingTrace.horizonHits);put(openingTrace.maxDepth);put(openingTrace.reused);put(openingTrace.generated);
  put(openingTrace.cacheHit);put(openingTrace.expired);put(openingTrace.rootUseful);put(openingTrace.rootCovered);
  put(openingTrace.draftNodes);put(openingTrace.diceNodes);put(openingTrace.maximumTurn);put(openingTrace.pendingCutoffs);
  put(openingTrace.chosen);put(openingTrace.spentBefore);put(openingTrace.allowance);put(openingTrace.spentAfter);
  if(openingTrace.root<0){put(0);return;}
  const auto &node=openingTree.nodes[openingTrace.root];put(node.edges.size());
  for(const auto &e:node.edges) {
    put(e.visits);put(e.sum);put(e.visits?e.sum/e.visits:0);
    put(e.path.size());for(const auto &a:e.path)writeAction(a);
    put(e.exampleSalt);put(e.exampleValue);for(int n:e.openingScores)put(n);
    put(e.example.size());for(const auto &a:e.example)writeAction(a);
  }
}
