// Link-first v2: feasibility is separate from terminal score, never a point bonus.
#include <unordered_map>
void writeAction(const Action &a);
struct OpeningEdge {
  vector<Action> path;
  int visits=0;
  double sum=0;
  bool certified=false;
  std::array<double,2> linkSum{},linkedProfit{};
  std::array<int,2> linkedVisits{};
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
  bool diceActive=false,mainDone=false;
  bool proposalsReady=false,certificatesReady=false;
  int certificates=0;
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
  bool mainStartKnown=false,certified=false;
  MainActionSignature mainStart{};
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
  int activeDice=0,mainDone=0,certificates=0,eligibleEdges=0,eligibleFirst=0,excluded=0;
  int fallbackReason=0,feasibilityNodes=0,feasibilityRemaining=0,chanceBlocked=0,linkedWitnessEdges=0,fullyLinkedEdges=0;
  double chosenLinkRate=0,chosenFullLinkRate=0,chosenProfit=0;
  int chosenCertified=0;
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
struct OpeningLinkContext { bool active=false,done=false;int actor=-1,round=-1,turn=-1; };
void openingContext(const State &s,OpeningLinkContext &ctx) {
  if(s.phase==Turn&&s.turn<6&&(!ctx.active||ctx.actor!=s.actor||ctx.round!=s.round||ctx.turn!=s.turn))
    ctx={true,false,s.actor,s.round,s.turn};
}
uint64_t openingKey(const State &s,const OpeningLinkContext &ctx) {
  return mix(mix(publicHash(s),ctx.active),ctx.active&&ctx.done);
}
bool openingAllowed(const OpeningNode &node,const OpeningEdge &edge) {
  return !node.diceActive||node.mainDone||!node.certificates||edge.certified;
}
bool openingPathMain(const vector<Action> &path) {
  return std::any_of(path.begin(),path.end(),[](const Action &a){return a.t==GardenA||a.t==WarriorA||a.t==GateA||a.t==ClimbA;});
}
bool openingCertificates(OpeningNode &node,const State &canonical,SearchBudget &budget,bool realRoot) {
  if(!node.diceActive||node.mainDone)return true;
  const auto signature=mainActionSignature(canonical,canonical.actor);
  const auto first=useful(canonical);
  struct Pending {State state;vector<Action> path;int first;};
  vector<Pending> queue;vector<bool> found(first.size(),false);
  for(size_t i=0;i<first.size();i++)found[i]=std::any_of(node.edges.begin(),node.edges.end(),[&](const auto &e){return e.certified&&e.path[0]==first[i];});
  const int before=budget.nodes;
  SearchBudget feasibility{budget.nodes,std::min(budget.limit,budget.nodes+(realRoot?16000:2000)),budget.deadline};
  auto admit=[&](State next,vector<Action> path,int root,const State &previous) {
    if(completedMainAction(signature,next,canonical.actor)) {
      if(!found[root]) {
        auto it=std::find_if(node.edges.begin(),node.edges.end(),[&](const auto &e){return e.path==path;});
        if(it==node.edges.end()){OpeningEdge edge(std::move(path));edge.certified=true;node.edges.push_back(std::move(edge));}
        else it->certified=true;
        found[root]=true;
      }
    } else if(openingChance(previous,next)) { if(realRoot)openingTrace.chanceBlocked++; }
    else if(!turnDone(next,canonical))queue.push_back({std::move(next),std::move(path),root});
  };
  for(size_t i=0;i<first.size()&&!feasibility.exhausted();i++)if(!found[i]) {
    auto next=advance(canonical,first[i]);budget.nodes++;admit(std::move(next),{first[i]},int(i),canonical);
  }
  SearchKeySet seen;size_t cursor=0;
  while(cursor<queue.size()&&!feasibility.exhausted()) {
    auto item=std::move(queue[cursor++]);if(found[item.first])continue;
    if(!seen.insert(mix(publicHash(item.state),item.first)))continue;
    for(const auto &a:useful(item.state)) {
      if(feasibility.exhausted())break;
      auto next=advance(item.state,a);budget.nodes++;auto path=item.path;path.push_back(a);
      admit(std::move(next),std::move(path),item.first,item.state);
      if(found[item.first])break;
    }
  }
  if(realRoot){openingTrace.feasibilityNodes+=budget.nodes-before;openingTrace.feasibilityRemaining=int(queue.size()-cursor);}
  return budget.nodes-before>=16000||!feasibility.exhausted();
}
void openingProposals(OpeningNode &node,const State &canonical,SearchBudget &budget) {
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
      if(std::none_of(node.edges.begin(),node.edges.end(),[&](const auto &e){return e.path==prefix;})) {
        OpeningEdge edge(std::move(prefix));edge.certified=node.diceActive&&!node.mainDone&&openingPathMain(edge.path);node.edges.push_back(std::move(edge));
      }
    }
    // A legal first action never disappears merely because its long chain
    // did not finish in proposal generation. Its remaining choices get a node.
    for(const auto &a:first)
      if(std::none_of(node.edges.begin(),node.edges.end(),[&](const auto &e){return e.path[0]==a;}))node.edges.emplace_back(vector<Action>{a});
  }
  if(node.diceActive&&!node.mainDone)
    for(auto &edge:node.edges)edge.certified|=openingPathMain(edge.path);
}
void openingExpand(OpeningNode &node,const State &state,SearchBudget &budget,bool realRoot) {
  if(node.proposalsReady&&node.certificatesReady)return;
  const size_t previous=node.edges.size();
  const State canonical=sampleHidden(state,0);
  if(!node.proposalsReady)openingProposals(node,canonical,budget);
  if(!node.certificatesReady)node.certificatesReady=openingCertificates(node,canonical,budget,realRoot);
  node.certificates=int(std::count_if(node.edges.begin(),node.edges.end(),[](const auto &e){return e.certified;}));
  openingTrace.generated+=int(node.edges.size()-previous);
}
int openingAdd(const State &state,SearchBudget &budget,const OpeningLinkContext &ctx,bool realRoot=false) {
  OpeningNode node;node.key=openingKey(state,ctx);node.actor=state.actor;
  node.phase=state.phase;node.turn=state.turn;node.diceActive=ctx.active;node.mainDone=ctx.done;
  openingExpand(node,state,budget,realRoot);
  openingTrace.draftNodes+=state.phase==Draft;
  openingTrace.diceNodes+=state.phase==Turn;
  openingTrace.maximumTurn=std::max(openingTrace.maximumTurn,state.turn);
  const int id=int(openingTree.nodes.size());
  openingTree.nodes.push_back(std::move(node));openingTree.observed.emplace(openingTree.nodes[id].key,id);
  return id;
}
int openingRoot(const State &state,SearchBudget &budget,const OpeningLinkContext &ctx,uint64_t key) {
  const auto found=openingTree.observed.find(key);
  if(found==openingTree.observed.end())return openingAdd(state,budget,ctx,true);
  // Keep old edge indices, visits and examples; only append missing public paths.
  openingExpand(openingTree.nodes[found->second],state,budget,true);
  return found->second;
}
int openingSelect(int id) {
  const auto &node=openingTree.nodes[id];
  // Cover different first actions before extra resource/payment variants.
  for(size_t i=0;i<node.edges.size();i++) {
    const auto &e=node.edges[i];if(e.visits||!openingAllowed(node,e))continue;
    if(std::none_of(node.edges.begin(),node.edges.end(),[&](const auto &x){return openingAllowed(node,x)&&x.visits&&x.path[0]==e.path[0];}))return int(i);
  }
  for(size_t i=0;i<node.edges.size();i++)if(openingAllowed(node,node.edges[i])&&!node.edges[i].visits)return int(i);
  // Hierarchical UCT: linkage schedules tiers; terminal profit schedules
  // edges only inside the same empirical linkage tier. Using tier visits
  // here prevents a low-profit edge from forcing its whole tier to remain
  // artificially underexplored when profitable siblings receive more work.
  const int actor=node.actor;
  const double sign=node.actor==openingTree.perspective?1:-1;
  auto coverage=[&](const OpeningEdge &e){return e.linkSum[actor]/e.visits;};
  auto full=[&](const OpeningEdge &e){return e.linkedVisits[actor]==e.visits;};
  auto sameTier=[&](const OpeningEdge &a,const OpeningEdge &b){return full(a)==full(b)&&coverage(a)==coverage(b);};
  auto expected=[&](const OpeningEdge &e){return sign*(e.linkedVisits[actor]?e.linkedProfit[actor]/e.linkedVisits[actor]:e.sum/e.visits);};
  int tier=-1;double maximum=-1e99;
  for(size_t i=0;i<node.edges.size();i++) {
    const auto &e=node.edges[i];if(!openingAllowed(node,e))continue;
    bool duplicate=false;
    for(size_t j=0;j<i;j++)if(openingAllowed(node,node.edges[j])&&sameTier(e,node.edges[j])){duplicate=true;break;}
    if(duplicate)continue;
    int visits=0;
    for(const auto &x:node.edges)if(openingAllowed(node,x)&&sameTier(e,x))visits+=x.visits;
    const double ucb=coverage(e)+std::sqrt(2*std::log(node.visits+1.)/visits);
    if(ucb>maximum||(ucb==maximum&&tier>=0&&coverage(e)>coverage(node.edges[tier]))){maximum=ucb;tier=int(i);}
  }
  if(tier<0)return -1;
  double minimumProfit=1e99,maximumProfit=-1e99;int visits=0;
  for(const auto &e:node.edges)if(openingAllowed(node,e)&&sameTier(e,node.edges[tier])){
    const double profit=expected(e);minimumProfit=std::min(minimumProfit,profit);maximumProfit=std::max(maximumProfit,profit);visits+=e.visits;
  }
  // Data-derived scaling keeps the exploration term dimensionless without
  // a hand-tuned points-to-linkage weight. No reward or final score changes.
  const double range=maximumProfit-minimumProfit;
  int best=-1;maximum=-1e99;
  for(size_t i=0;i<node.edges.size();i++){
    const auto &e=node.edges[i];if(!openingAllowed(node,e)||!sameTier(e,node.edges[tier]))continue;
    const double profit=range>0?(expected(e)-minimumProfit)/range:0;
    const double ucb=profit+std::sqrt(2*std::log(visits+1.)/e.visits);
    if(ucb>maximum){maximum=ucb;best=int(i);}
  }
  return best;
}
int openingBest(int id) {
  const auto &node=openingTree.nodes[id];int best=-1;
  const double sign=node.actor==openingTree.perspective?1:-1;
  const bool witnessed=std::any_of(node.edges.begin(),node.edges.end(),[&](const auto &e){return openingAllowed(node,e)&&e.visits>0&&e.linkedVisits[node.actor]==e.visits;});
  for(size_t i=0;i<node.edges.size();i++) {
    const auto &a=node.edges[i];if(!openingAllowed(node,a)||(witnessed&&(!a.visits||a.linkedVisits[node.actor]!=a.visits)))continue;
    if(best<0){best=int(i);continue;}
    const auto &b=node.edges[best];
    const double ar=a.visits?a.linkSum[node.actor]/a.visits:-1,br=b.visits?b.linkSum[node.actor]/b.visits:-1;
    const double av=a.visits?sign*(a.linkedVisits[node.actor]?a.linkedProfit[node.actor]/a.linkedVisits[node.actor]:a.sum/a.visits):-1e99;
    const double bv=b.visits?sign*(b.linkedVisits[node.actor]?b.linkedProfit[node.actor]/b.linkedVisits[node.actor]:b.sum/b.visits):-1e99;
    if(ar>br||(ar==br&&(av>bv||(av==bv&&a.visits>b.visits))))best=int(i);
  }
  return best;
}
int openingDecision(int root,const State &source,const vector<Action> &actions,int &nodes) {
  const auto &node=openingTree.nodes[root];
  int best=openingBest(root);
  if(node.edges[best].visits)return best;
  // A promoted root can have visits only on edges that are now ineligible.
  const State sample=sampleHidden(source,0);
  double maximum=-1e99;
  for(const auto &a:actions) {
    const auto edge=std::find_if(node.edges.begin(),node.edges.end(),[&](const auto &e){
      return openingAllowed(node,e)&&e.path.front()==a;
    });
    if(edge==node.edges.end())continue;
    const double score=value(advance(sample,a),source.actor);
    nodes++;
    if(score>maximum){maximum=score;best=int(edge-node.edges.begin());}
  }
  return best;
}
Action openingSearch(const State &source,int difficulty,int &nodes) {
  openingTrace={};
  if(source.round!=1||difficulty==0)return search(source,difficulty,nodes);
  const double begin=wc_now();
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
  if(source.phase==Turn) {
    if(!openingCache.diceStarted){openingCache.mainStart=mainActionSignature(source,source.actor);openingCache.mainStartKnown=true;}
    openingCache.diceStarted=true;
  }
  OpeningLinkContext rootContext;
  if(openingCache.diceStarted&&source.turn<6)rootContext={true,openingCache.mainStartKnown&&completedMainAction(openingCache.mainStart,source,source.actor),source.actor,source.round,source.turn};
  openingContext(source,rootContext);
  openingTrace.activeDice=rootContext.active;openingTrace.mainDone=rootContext.done;
  openingTrace.spentBefore=openingCache.spent;
  const uint64_t publicKey=publicHash(source),key=openingKey(source,rootContext);
  auto deliver=[&](const Action &a) {
    openingCache.spent+=wc_now()-begin;openingTrace.spentAfter=openingCache.spent;
    openingCache.lastKey=key;openingCache.lastStep=source.steps;openingCache.last=a;return a;
  };
  if(same&&openingCache.lastKey==key&&openingCache.lastStep==source.steps) {
    openingTrace.cacheHit=1;return deliver(openingCache.last);
  }
  if((!rootContext.active||rootContext.done||openingCache.certified)&&openingCache.cursor<openingCache.keys.size()&&openingCache.keys[openingCache.cursor]==publicKey&&
      std::find(actions.begin(),actions.end(),openingCache.actions[openingCache.cursor])!=actions.end()) {
    openingTrace.cacheHit=2;return deliver(openingCache.actions[openingCache.cursor++]);
  }
  if(actions.size()==1){openingTrace.cacheHit=3;return deliver(actions[0]);}
  const double budgetTotal=difficulty==2?8000:5000,remaining=std::max(0.,budgetTotal-openingCache.spent);
  if(remaining<=0) {
    openingTrace.expired=1;openingTrace.fallbackReason=3;Action a=actions[0];double maximum=-1e99;bool mainFound=false;
    const State sample=sampleHidden(source,0);
    const auto sig=mainActionSignature(sample,sample.actor);
    for(const auto &candidate:actions){auto n=advance(sample,candidate);nodes++;const double v=value(n,source.actor);const bool main=rootContext.active&&!rootContext.done&&completedMainAction(sig,n,sample.actor);if((main&&!mainFound)||(main==mainFound&&v>maximum)){maximum=v;a=candidate;mainFound=main;}}
    if(mainFound)openingTrace.fallbackReason=4;
    return deliver(a);
  }
  const double reserve=same?std::min(100.,remaining*.1):std::min(600.,remaining*.12);
  openingTrace.allowance=remaining-reserve;
  SearchBudget budget{nodes,1000000000,begin+openingTrace.allowance};
  const int root=openingRoot(source,budget,rootContext,key);
  openingTrace.root=root;openingTrace.reused=openingTree.nodes[root].visits;
  openingTrace.rootUseful=int(actions.size());
  for(const auto &a:actions)openingTrace.rootCovered+=std::any_of(openingTree.nodes[root].edges.begin(),openingTree.nodes[root].edges.end(),[&](const auto &e){return e.path[0]==a;});
  openingTrace.certificates=openingTree.nodes[root].certificates;
  for(const auto &e:openingTree.nodes[root].edges)if(openingAllowed(openingTree.nodes[root],e))openingTrace.eligibleEdges++;
  openingTrace.excluded=int(openingTree.nodes[root].edges.size())-openingTrace.eligibleEdges;
  for(const auto &a:actions)openingTrace.eligibleFirst+=std::any_of(openingTree.nodes[root].edges.begin(),openingTree.nodes[root].edges.end(),[&](const auto &e){return openingAllowed(openingTree.nodes[root],e)&&e.path[0]==a;});
  if(rootContext.active&&!rootContext.done&&!openingTrace.certificates)openingTrace.fallbackReason=1;
  while(!budget.exhausted()) {
    const uint32_t salt=++openingTree.iteration*0x85ebca6bu;
    State s=sampleHidden(source,salt);int current=root;OpeningLinkContext ctx=rootContext;
    std::array<int,2> completed{},linked{};
    struct LinkStep{int node,edge;std::array<int,2> completed,linked;};
    vector<LinkStep> route;vector<Action> plan;
    bool complete=true;
    while(!openingEnd(s)) {
      if(budget.exhausted()||route.size()>512){complete=false;break;}
      const int edge=openingSelect(current);
      const auto prefix=openingTree.nodes[current].edges[edge].path;
      route.push_back({current,edge,completed,linked});
      for(const auto &a:prefix){
        openingContext(s,ctx);const auto sig=mainActionSignature(s,s.actor);const int actor=s.actor;
        const int oldRound=s.round,oldTurn=s.turn;
        s=advance(std::move(s),a);nodes++;plan.push_back(a);
        if(ctx.active){ctx.done|=completedMainAction(sig,s,actor);if(s.round!=oldRound||s.turn!=oldTurn||s.phase==Round||s.phase==Over){completed[ctx.actor]++;linked[ctx.actor]+=ctx.done;ctx={};}}
        openingContext(s,ctx);
      }
      openingTrace.maxDepth=std::max(openingTrace.maxDepth,int(route.size()));
      if(openingEnd(s))break;
      auto it=openingTree.observed.find(openingKey(s,ctx));
      current=it==openingTree.observed.end()?openingAdd(s,budget,ctx):it->second;
    }
    if(!complete){openingTrace.incomplete++;break;}
    openingTrace.horizonHits++;openingTrace.pendingCutoffs+=!s.pending.empty();
    std::array<int,14> openingScores{};
    const auto own=score(s,source.actor),opp=score(s,1-source.actor);
    std::copy(own.begin(),own.end(),openingScores.begin());std::copy(opp.begin(),opp.end(),openingScores.begin()+7);
    if(!rollout(s,budget,difficulty==2?24:16)){openingTrace.incomplete++;break;}
    double v=total(s,source.actor)-total(s,1-source.actor);if(v==0)v=s.order[0]==source.actor?.25:-.25;
    for(const auto &step:route){auto &n=openingTree.nodes[step.node];auto &e=n.edges[step.edge];n.visits++;e.visits++;e.sum+=v;for(int actor=0;actor<2;actor++){const int total=completed[actor]-step.completed[actor],success=linked[actor]-step.linked[actor];e.linkSum[actor]+=total?double(success)/total:1.;if(total==success){e.linkedVisits[actor]++;e.linkedProfit[actor]+=v;}}}
    if(!route.empty()) {
      auto &e=openingTree.nodes[root].edges[route[0].edge];
      e.example=std::move(plan);e.exampleSalt=salt;e.exampleValue=v;e.openingScores=openingScores;
    }
    openingTrace.simulations++;
  }
  const int best=openingDecision(root,source,actions,nodes);openingTrace.chosen=best;
  const auto &selected=openingTree.nodes[root].edges[best];
  openingTrace.chosenCertified=selected.certified;
  openingTrace.chosenLinkRate=selected.visits?selected.linkSum[source.actor]/selected.visits:0;
  openingTrace.chosenFullLinkRate=selected.visits?double(selected.linkedVisits[source.actor])/selected.visits:0;
  openingTrace.chosenProfit=selected.visits?(selected.linkedVisits[source.actor]?selected.linkedProfit[source.actor]/selected.linkedVisits[source.actor]:selected.sum/selected.visits):0;
  for(const auto &e:openingTree.nodes[root].edges)if(openingAllowed(openingTree.nodes[root],e)){openingTrace.linkedWitnessEdges+=e.linkedVisits[source.actor]>0;openingTrace.fullyLinkedEdges+=e.visits>0&&e.linkedVisits[source.actor]==e.visits;}
  if(!openingTrace.fullyLinkedEdges&&!openingTrace.fallbackReason)openingTrace.fallbackReason=2;
  openingCache.certified=selected.certified&&selected.visits>0;
  openingCache.actions=selected.visits?selected.path:vector<Action>{selected.path.front()};
  openingCache.keys.clear();openingCache.cursor=0;
  State expected=sampleHidden(source,0);
  for(const auto &a:openingCache.actions){openingCache.keys.push_back(publicHash(expected));expected=advance(std::move(expected),a);}
  const auto a=openingCache.actions[0];openingCache.cursor=1;return deliver(a);
}
void writeOpeningTrace() {
  put(2);put(openingTrace.root);put(openingTrace.simulations);put(openingTrace.incomplete);
  put(openingTrace.horizonHits);put(openingTrace.maxDepth);put(openingTrace.reused);put(openingTrace.generated);
  put(openingTrace.cacheHit);put(openingTrace.expired);put(openingTrace.rootUseful);put(openingTrace.rootCovered);
  put(openingTrace.draftNodes);put(openingTrace.diceNodes);put(openingTrace.maximumTurn);put(openingTrace.pendingCutoffs);
  put(openingTrace.chosen);put(openingTrace.spentBefore);put(openingTrace.allowance);put(openingTrace.spentAfter);
  put(openingTrace.activeDice);put(openingTrace.mainDone);put(openingTrace.certificates);put(openingTrace.eligibleEdges);put(openingTrace.eligibleFirst);put(openingTrace.excluded);
  put(openingTrace.fallbackReason);put(openingTrace.feasibilityNodes);put(openingTrace.feasibilityRemaining);put(openingTrace.chanceBlocked);put(openingTrace.linkedWitnessEdges);
  put(openingTrace.chosenLinkRate);put(openingTrace.chosenFullLinkRate);put(openingTrace.chosenProfit);put(openingTrace.chosenCertified);
  put(openingTrace.fullyLinkedEdges);
  if(openingTrace.root<0){put(0);return;}
  const auto &node=openingTree.nodes[openingTrace.root];put(node.edges.size());
  for(const auto &e:node.edges) {
    put(e.visits);put(e.sum);put(e.visits?e.sum/e.visits:0);
    put(e.path.size());for(const auto &a:e.path)writeAction(a);
    put(e.exampleSalt);put(e.exampleValue);for(int n:e.openingScores)put(n);
    put(e.example.size());for(const auto &a:e.example)writeAction(a);
    put(e.certified);for(double n:e.linkSum)put(n);for(int n:e.linkedVisits)put(n);for(double n:e.linkedProfit)put(n);
  }
}
