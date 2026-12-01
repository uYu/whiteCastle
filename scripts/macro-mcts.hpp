// Experimental macro-action UCT. Rules and legacy policy come from C++ core.
#include <unordered_map>

struct LegacyMctsTrace {
  int rootPlans=0,candidateChains=0,heuristicActions=0,rollouts=0;
  int policyTransitions=0,heuristicFallbacks=0;
};
static LegacyMctsTrace legacyMctsTrace;
struct MacroTrace {
  int prepared=0,complete=0,reveal=0,frontier=0,pathActions=0,maxPath=0;
  int traversals=0,traversedActions=0,revealStops=0,invalidPaths=0;
};
static MacroTrace macroTrace;
struct UniformTrace {
  int root=-1,iterations=0,rollouts=0,terminalHits=0,incomplete=0,maxDepth=0;
  int newNodes=0,reused=0,cacheHit=0,fallback=0,exactStop=0,planLength=0;
  int sameActorEdges=0,opponentEdges=0,chanceEdges=0;
  int rolloutSteps=0,maxRolloutSteps=0;
  double before=0,allocated=0,after=0,spentBefore=0;
};
static UniformTrace uniformTrace;
struct UniformEdge {
  Action action;
  vector<Action> path;
  vector<uint64_t> keys;
  int group=0,visits=0;
  double sum=0,legacyBias=0;
  bool prepared=false,chance=false;
  // complete/reveal/frontier are properties of the cached public prefix.
  int boundary=0;
  vector<std::pair<uint64_t,int>> children;
};
struct UniformNode {
  uint64_t key=0;
  int actor=0,phase=0,visits=0,leafVisits=0;
  bool solved=false;
  double exact=0;
  vector<Action> firstActions;
  vector<UniformEdge> edges;
};
bool macroChance(const State &a,const State &b) {
  return a.rng!=b.rng||a.decks[0].size()!=b.decks[0].size()||a.decks[1].size()!=b.decks[1].size();
}
UniformEdge macroPrefix(const State &source,const vector<Action> &path,int group,
                        double bias,int &transitions) {
  UniformEdge edge;edge.action=path[0];edge.group=group;edge.prepared=true;
  edge.legacyBias=bias;State s=source;
  for(const auto &a:path) {
    auto actions=legal(s);
    if(std::find(actions.begin(),actions.end(),a)==actions.end()) {macroTrace.invalidPaths++;break;}
    edge.keys.push_back(publicHash(s));edge.path.push_back(a);
    auto next=advance(s,a);transitions++;
    const bool chance=macroChance(s,next);s=std::move(next);
    if(chance){edge.boundary=2;break;}
    if(turnDone(s,source)){edge.boundary=1;break;}
  }
  macroTrace.prepared++;macroTrace.pathActions+=int(edge.path.size());
  macroTrace.maxPath=std::max(macroTrace.maxPath,int(edge.path.size()));
  if(edge.boundary==1)macroTrace.complete++;
  else if(edge.boundary==2)macroTrace.reveal++;
  else macroTrace.frontier++;
  return edge;
}
struct UniformTree {
  vector<UniformNode> nodes;
  std::unordered_map<uint64_t,int> observed;
  int perspective=0;
  uint32_t iteration=0;
  double terminal(const State &s) const {
    double v=total(s,perspective)-total(s,1-perspective);
    return v==0?(s.order[0]==perspective?.25:-.25):v;
  }
  int add(const State &source,int &transitions) {
    UniformNode n;n.key=publicHash(source);n.actor=source.actor;n.phase=source.phase;
    n.firstActions=legal(source);
    const State canonical=sampleHidden(source,0);const double base=value(canonical,source.actor);
    for(int g=0;g<int(n.firstActions.size());g++) {
      UniformEdge e;e.action=n.firstActions[g];e.group=g;e.path={e.action};
      auto next=advance(canonical,e.action);transitions++;legacyMctsTrace.heuristicActions++;
      e.legacyBias=value(next,source.actor)-base;n.edges.push_back(std::move(e));
    }
    if(source.phase==Over){n.solved=true;n.exact=terminal(source);}
    const int id=int(nodes.size());nodes.push_back(std::move(n));observed.emplace(nodes[id].key,id);return id;
  }
  void insert(int id,UniformEdge edge) {
    auto &edges=nodes[id].edges;
    for(auto &e:edges)if(e.prepared&&e.path==edge.path){e.legacyBias=std::max(e.legacyBias,edge.legacyBias);return;}
    for(auto &e:edges)if(!e.prepared&&e.group==edge.group){e=std::move(edge);return;}
    edges.push_back(std::move(edge));
  }
  void rootPlans(int id,const State &source,double deadline,int &transitions) {
    const double begin=wc_now();
    for(int world=0;world<3&&wc_now()<deadline;world++) {
      const State sampled=sampleHidden(source,world==0?0:uint32_t(world)*0xc2b2ae35u);
      SearchBudget budget{transitions,transitions+20000,std::min(deadline,begin+500.0*(world+1)/3)};
      auto plans=planTurn(sampled,128,16,budget);legacyMctsTrace.rootPlans++;
      for(const auto &p:plans) {
        legacyMctsTrace.candidateChains++;if(p.path.empty()||!turnDone(p.s,sampled))continue;
        auto &first=nodes[id].firstActions;
        auto it=std::find(first.begin(),first.end(),p.root);if(it==first.end())continue;
        insert(id,macroPrefix(sampled,p.path,int(it-first.begin()),p.v-positionValue(sampled,source.actor),transitions));
      }
    }
  }
  int select(int id) const {
    const auto &n=nodes[id];vector<int> groups(n.firstActions.size());
    for(const auto &e:n.edges)groups[e.group]+=e.visits;
    int unseen=-1;double bias=-1e99;
    // Distinct legal first actions precede alternative chains of a visited first action.
    for(int i=0;i<int(n.edges.size());i++)if(!groups[n.edges[i].group]&&n.edges[i].legacyBias>bias){unseen=i;bias=n.edges[i].legacyBias;}
    if(unseen>=0)return unseen;
    for(int i=0;i<int(n.edges.size());i++)if(!n.edges[i].visits)return i;
    int best=0;double maximum=-1e99;const double sign=n.actor==perspective?1:-1;
    for(int i=0;i<int(n.edges.size());i++) {
      const auto &e=n.edges[i];double u=sign*e.sum/e.visits+
        20.0*std::sqrt(2.0*std::log(n.visits+1.0)/e.visits)+e.legacyBias/(1.0+e.visits);
      if(u>maximum){maximum=u;best=i;}
    }
    return best;
  }
  int best(int id) const {
    const auto &n=nodes[id];int best=0;double sign=n.actor==perspective?1:-1;
    for(int i=1;i<int(n.edges.size());i++) {
      const auto &a=n.edges[i],&b=n.edges[best];
      if(a.visits>b.visits||(a.visits==b.visits&&a.visits&&sign*a.sum/a.visits>sign*b.sum/b.visits))best=i;
    }
    return best;
  }
  void prepare(int id,int ei,const State &state,double deadline,int &transitions) {
    if(nodes[id].edges[ei].prepared)return;
    const Action first=nodes[id].edges[ei].action;const int group=nodes[id].edges[ei].group;
    const State canonical=sampleHidden(state,0);State after=advance(canonical,first);transitions++;
    vector<vector<Action>> paths;
    if(macroChance(canonical,after)||turnDone(after,canonical))paths.push_back({first});
    else if(wc_now()<deadline) {
      SearchBudget budget{transitions,transitions+2200,deadline};auto plans=planTurn(after,16,2,budget);
      for(const auto &p:plans) {
        vector<Action> path{first};State tail=after;
        // A planner's budget fallback is an action, not its stored start state.
        for(const auto &a:p.path) {
          auto actions=legal(tail);if(std::find(actions.begin(),actions.end(),a)==actions.end())break;
          auto next=advance(tail,a);transitions++;path.push_back(a);
          const bool chance=macroChance(tail,next);tail=std::move(next);
          if(chance||turnDone(tail,canonical))break;
        }
        // Complete an unfinished chain with the unchanged old one-ply value.
        bool chance=false;State replay=canonical;
        for(const auto &a:path){auto next=advance(replay,a);transitions++;chance=macroChance(replay,next);replay=std::move(next);if(chance)break;}
        while(!chance&&!turnDone(replay,canonical)&&wc_now()<deadline) {
          auto actions=legal(replay);if(actions.empty())break;
          Action chosen=actions[0];double bestValue=-1e99;State chosenState;
          for(const auto &a:actions){auto next=advance(replay,a);transitions++;double v=value(next,replay.actor);if(v>bestValue){bestValue=v;chosen=a;chosenState=std::move(next);}}
          chance=macroChance(replay,chosenState);path.push_back(chosen);replay=std::move(chosenState);
        }
        paths.push_back(std::move(path));
      }
    }
    if(paths.empty())paths.push_back({first});
    for(const auto &path:paths) {
      const double bias=nodes[id].edges[ei].legacyBias;
      insert(id,macroPrefix(canonical,path,group,bias,transitions));
    }
  }
};
static UniformTree uniformTree;
struct UniformCache {
  uint32_t seed=0;int round=-1,turn=-1,actor=-1,lastStep=-1;bool diceStarted=false;
  double spent=0;uint64_t lastKey=0;Action last;
  vector<Action> plan;vector<uint64_t> keys;size_t cursor=0;
};
static UniformCache uniformCache;
Action uniformSearch(const State &source,int totalBudget,int &transitions) {
  const double begin=wc_now();uniformTrace={};legacyMctsTrace={};macroTrace={};
  auto actions=legal(source);if(actions.empty()){invalid=true;return {};}
  const uint64_t key=publicHash(source);
  bool same=uniformCache.seed==source.seed&&uniformCache.round==source.round&&uniformCache.turn==source.turn&&uniformCache.actor==source.actor&&source.steps>=uniformCache.lastStep;
  if(source.phase==Turn&&!uniformCache.diceStarted)same=false;
  if(!same){uniformTree=UniformTree{};uniformCache=UniformCache{};uniformCache.seed=source.seed;uniformCache.round=source.round;uniformCache.turn=source.turn;uniformCache.actor=source.actor;uniformTree.perspective=source.actor;}
  if(source.phase==Turn)uniformCache.diceStarted=true;
  uniformTrace.spentBefore=uniformCache.spent;uniformTrace.before=std::max(0.0,totalBudget-uniformCache.spent);
  auto deliver=[&](const Action &a){uniformCache.spent+=wc_now()-begin;uniformTrace.after=std::max(0.0,totalBudget-uniformCache.spent);uniformCache.lastKey=key;uniformCache.lastStep=source.steps;uniformCache.last=a;return a;};
  if(same&&uniformCache.lastKey==key&&uniformCache.lastStep==source.steps){uniformTrace.cacheHit=1;return deliver(uniformCache.last);}
  if(uniformCache.cursor<uniformCache.plan.size()&&uniformCache.keys[uniformCache.cursor]==key&&std::find(actions.begin(),actions.end(),uniformCache.plan[uniformCache.cursor])!=actions.end()){uniformTrace.cacheHit=1;uniformTrace.planLength=int(uniformCache.plan.size()-uniformCache.cursor);return deliver(uniformCache.plan[uniformCache.cursor++]);}
  if(actions.size()==1){uniformTrace.cacheHit=2;return deliver(actions[0]);}
  const double reserve=same?std::min(100.0,uniformTrace.before*.1):std::min(600.0,uniformTrace.before*.12);
  uniformTrace.allocated=std::max(0.0,uniformTrace.before-reserve);const double deadline=begin+uniformTrace.allocated;
  const int initialNodes=int(uniformTree.nodes.size());auto found=uniformTree.observed.find(key);
  const int root=found==uniformTree.observed.end()?uniformTree.add(source,transitions):found->second;
  uniformTrace.root=root;uniformTrace.reused=uniformTree.nodes[root].visits;
  // A promoted internal node has never received the root candidate search.
  uniformTree.rootPlans(root,source,deadline,transitions);
  struct Step{int parent,edge,child;};
  while(wc_now()<deadline) {
    State state=sampleHidden(source,++uniformTree.iteration*0x85ebca6bu);int current=root;
    vector<Step> path;bool complete=true;
    while(!uniformTree.nodes[current].solved) {
      if(wc_now()>=deadline){complete=false;break;}
      const int ei=uniformTree.select(current);uniformTree.prepare(current,ei,state,deadline,transitions);
      const auto planned=uniformTree.nodes[current].edges[ei].path;
      const auto expectedKeys=uniformTree.nodes[current].edges[ei].keys;
      bool chance=false;int played=0;
      for(size_t j=0;j<planned.size();j++) {
        if(wc_now()>=deadline){complete=false;break;}
        if(publicHash(state)!=expectedKeys[j]){macroTrace.invalidPaths++;complete=false;break;}
        auto next=advance(state,planned[j]);transitions++;played++;
        chance=macroChance(state,next);state=std::move(next);
        if(chance){macroTrace.revealStops++;break;}
      }
      if(!complete)break;
      macroTrace.traversals++;macroTrace.traversedActions+=played;
      uniformTree.nodes[current].edges[ei].chance|=chance;
      const uint64_t nextKey=publicHash(state);int child=-1;
      for(const auto &entry:uniformTree.nodes[current].edges[ei].children)if(entry.first==nextKey){child=entry.second;break;}
      const bool expanded=child<0;
      if(expanded){child=uniformTree.add(state,transitions);uniformTree.nodes[current].edges[ei].children.push_back({nextKey,child});}
      path.push_back({current,ei,child});current=child;if(expanded)break;
    }
    if(!complete){uniformTrace.incomplete++;break;}
    uniformTrace.maxDepth=std::max(uniformTrace.maxDepth,int(path.size()));double outcome;
    if(uniformTree.nodes[current].solved){outcome=uniformTree.nodes[current].exact;uniformTrace.terminalHits++;}
    else {
      SearchBudget budget{transitions,2147483647,deadline};const int steps=state.steps;
      legacyMctsTrace.rollouts++;const int before=transitions;
      const bool done=rollout(state,budget,16);legacyMctsTrace.policyTransitions+=transitions-before;
      if(!done){uniformTrace.incomplete++;break;}
      const int count=state.steps-steps;uniformTrace.rolloutSteps+=count;uniformTrace.maxRolloutSteps=std::max(uniformTrace.maxRolloutSteps,count);
      outcome=uniformTree.terminal(state);uniformTrace.rollouts++;
    }
    uniformTrace.iterations++;uniformTree.nodes[root].visits++;uniformTree.nodes[current].leafVisits++;
    for(const auto &step:path){auto &e=uniformTree.nodes[step.parent].edges[step.edge];e.visits++;e.sum+=outcome;uniformTree.nodes[step.child].visits++;uniformTrace.sameActorEdges+=uniformTree.nodes[step.parent].actor==uniformTree.nodes[step.child].actor;uniformTrace.opponentEdges+=uniformTree.nodes[step.parent].actor!=uniformTree.nodes[step.child].actor;uniformTrace.chanceEdges+=e.chance;}
    // A finite set of beam proposals is not an exhaustive minimax proof.
  }
  uniformTrace.newNodes=int(uniformTree.nodes.size())-initialNodes;
  uniformCache.plan.clear();uniformCache.keys.clear();uniformCache.cursor=0;
  const auto &rootNode=uniformTree.nodes[root];
  if(rootNode.visits>rootNode.leafVisits) {
    const auto &e=uniformTree.nodes[root].edges[uniformTree.best(root)];
    uniformCache.plan=e.path;uniformCache.keys=e.keys;
  }
  if(uniformCache.plan.empty()) {
    const State canonical=sampleHidden(source,0);Action chosen=actions[0];double bestValue=-1e99;
    for(const auto &a:actions){auto next=advance(canonical,a);transitions++;double v=value(next,source.actor);if(v>bestValue){bestValue=v;chosen=a;}}
    uniformCache.plan={chosen};uniformCache.keys={key};uniformTrace.fallback=1;legacyMctsTrace.heuristicFallbacks++;
  }
  uniformTrace.planLength=int(uniformCache.plan.size());uniformCache.cursor=1;return deliver(uniformCache.plan[0]);
}
void writeUniformTrace(const Action &action,int transitions,double elapsed) {
  put(2);writeAction(action);put(transitions);put(elapsed);
  put(uniformTrace.before);put(uniformTrace.allocated);put(uniformTrace.after);put(uniformTrace.spentBefore);put(uniformCache.spent);
  put(uniformTrace.iterations);put(uniformTrace.rollouts);put(uniformTrace.terminalHits);put(uniformTrace.incomplete);
  put(uniformTrace.maxDepth);put(uniformTrace.newNodes);put(uniformTrace.reused);put(uniformTrace.cacheHit);
  put(uniformTrace.fallback);put(uniformTrace.exactStop);put(uniformTrace.planLength);
  put(uniformTrace.sameActorEdges);put(uniformTrace.opponentEdges);put(uniformTrace.chanceEdges);
  put(uniformTrace.rolloutSteps);put(uniformTrace.maxRolloutSteps);put(uniformTree.nodes.size());
  if(uniformTrace.root<0){put(0);put(0);put(0);return;}
  const auto &root=uniformTree.nodes[uniformTrace.root];put(root.visits);put(root.leafVisits);put(root.firstActions.size());
  for(int g=0;g<int(root.firstActions.size());g++) {
    int visits=0,observations=0;double sum=0;bool chance=false;
    for(const auto &e:root.edges)if(e.group==g){visits+=e.visits;sum+=e.sum;chance|=e.chance;observations+=int(e.children.size());}
    writeAction(root.firstActions[g]);put(visits);put(sum);put(chance);put(observations);put(0);put(0);
  }
}
void writeMacroTrace() {
  put(1);put(macroTrace.prepared);put(macroTrace.complete);put(macroTrace.reveal);put(macroTrace.frontier);put(macroTrace.pathActions);put(macroTrace.maxPath);
  put(macroTrace.traversals);put(macroTrace.traversedActions);put(macroTrace.revealStops);put(macroTrace.invalidPaths);
  if(uniformTrace.root<0){put(0);return;}
  const auto &root=uniformTree.nodes[uniformTrace.root];put(root.edges.size());
  for(const auto &e:root.edges){put(e.group);put(e.visits);put(e.sum);put(e.prepared);put(e.boundary);put(e.path.size());for(const auto &a:e.path)writeAction(a);}
}
