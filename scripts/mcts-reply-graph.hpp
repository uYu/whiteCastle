// Public information-set graph. Decision edges are legal action chains up to
// the next observation. Their values are expectations over observed children.
// Every decision node backs up for the player who actually acts there.
struct ReplyOutcome { int child, count; };
struct ReplyBranch { vector<ReplyOutcome> outcomes; double estimate=0; };
struct ReplyNode {
  int steps=0, leafSamples=0, marked=0;
  double leafSum=0, estimate=0;
  vector<int> parents;
  vector<ReplyBranch> branches;
};
struct ReplySearch {
  vector<ReplyNode> graph;
  std::unordered_map<uint64_t,int> publicStates;
  vector<uint64_t> cardKeys;
  int serial=0, shared=0, opponent=0, replans=0, worlds=0, matched=0;
  void startCall() { shared=opponent=replans=worlds=matched=0;cardKeys.clear(); }

  // Include the possible cards in each tier, never their hidden permutation
  // or future dice RNG. Card indices in the bridge are local to one ABI call.
  uint64_t observation(const State &s) {
    if(cardKeys.empty())for(int i=0;i<int(cards.size());++i)cardKeys.push_back(cardHash(i));
    uint64_t key=publicHash(s);
    for(const auto &deck:s.decks){
      uint64_t bag=0;
      for(int id:deck)bag+=cardKeys[id]*0x9e3779b97f4a7c15ULL;
      key=(key^bag)*1099511628211ULL;
    }
    return key;
  }

  int locate(const State &s,int &transitions) {
    const uint64_t key=observation(s);
    const auto it=publicStates.find(key);
    if(it!=publicStates.end())return it->second;
    int id=uniformTree.add(s,transitions);ensure(id,s);publicStates.emplace(key,id);return id;
  }

  void ensure(int id,const State &s) {
    if(int(graph.size())<=id)graph.resize(id+1);
    auto &g=graph[id];
    g.steps=s.steps;
    if(uniformTree.nodes[id].solved)g.estimate=uniformTree.nodes[id].exact;
  }

  // Keep first actions separate so legal alternatives get coverage. All paths
  // reaching an identical public state share its replies and leaf evidence.
  int successor(int parent,int edge,const State &s,int &transitions) {
    const uint64_t key=observation(s);
    for(const auto &o:uniformTree.nodes[parent].edges[edge].children)
      if(o.first==key)return o.second;
    const auto found=publicStates.find(key);
    int id;
    if(found!=publicStates.end()){id=found->second;++shared;}
    else {id=uniformTree.add(s,transitions);ensure(id,s);publicStates.emplace(key,id);}
    uniformTree.nodes[parent].edges[edge].children.push_back({key,id});
    auto &parents=graph[id].parents;
    if(std::find(parents.begin(),parents.end(),parent)==parents.end())parents.push_back(parent);
    return id;
  }

  void record(int id,int edge,int child) {
    auto &g=graph[id];
    if(g.branches.size()<=size_t(edge))g.branches.resize(edge+1);
    auto &out=g.branches[edge].outcomes;
    for(auto &o:out)if(o.child==child){++o.count;return;}
    out.push_back({child,1});
  }

  double branchValue(int id,int edge) const {return graph[id].branches[edge].estimate;}

  void update(int id) {
    const auto &n=uniformTree.nodes[id];
    auto &g=graph[id];
    if(n.solved){g.estimate=n.exact;return;}
    double total=g.leafSum;
    for(const auto &e:n.edges)total+=e.sum;
    const double prior=n.visits?total/n.visits:0;
    const int sign=n.actor==uniformTree.perspective?1:-1;
    double best=-1e100;
    for(int i=0;i<int(g.branches.size());++i) {
      auto &b=g.branches[i];
      if(b.outcomes.empty())continue;
      double sum=0;int count=0;
      for(const auto &o:b.outcomes){sum+=o.count*graph[o.child].estimate;count+=o.count;}
      // Shrink a scarcely sampled reply toward this node's pooled terminal
      // evidence. Exact terminal successors need no prior.
      const bool terminal=b.outcomes.size()==1 && !n.edges[i].chance &&
                          uniformTree.nodes[b.outcomes.front().child].solved;
      const double weight=terminal?0.:2.;
      b.estimate=(sum+weight*prior)/(count+weight);
      best=std::max(best,sign*b.estimate);
    }
    g.estimate=best==-1e100?prior:sign*best;
  }

  // A better opponent reply can change several *other* root plans that
  // transpose here. Propagate to all parents in reverse step order.
  void propagate(int leaf) {
    ++serial;
    vector<int> touched{leaf};graph[leaf].marked=serial;
    for(size_t i=0;i<touched.size();i++)for(int p:graph[touched[i]].parents) {
      if(graph[p].marked!=serial){graph[p].marked=serial;touched.push_back(p);}
    }
    std::sort(touched.begin(),touched.end(),[&](int a,int b){return graph[a].steps>graph[b].steps;});
    for(int id:touched)update(id);
  }

  int choose(int id,bool explore,int avoid=-1) const {
    const auto &n=uniformTree.nodes[id];
    const int groups=int(n.firstActions.size());
    const double sign=n.actor==uniformTree.perspective?1.:-1.;
    struct Group { int visits=0,played=0,fresh=-1,leader=-1,uct=-1;double best=-1e100,score=-1e100; };
    vector<Group> stats(groups);
    for(int i=0;i<int(n.edges.size());++i) {
      const auto &e=n.edges[i];auto &g=stats[e.group];
      if(i==avoid){g.visits+=e.visits+1;continue;}
      if(!e.visits){
        if(g.fresh<0||e.legacyBias>n.edges[g.fresh].legacyBias)g.fresh=i;
        continue;
      }
      g.visits+=e.visits;++g.played;
      const double backed=sign*branchValue(id,i);
      if(backed>g.best || (backed==g.best && e.visits>n.edges[g.leader].visits)){
        g.best=backed;g.leader=i;
      }
    }
    if(explore) {
      int fresh=-1;
      for(const auto &g:stats)if(!g.visits && g.fresh>=0 &&
          (fresh<0 || n.edges[g.fresh].legacyBias>n.edges[fresh].legacyBias))fresh=g.fresh;
      if(fresh>=0)return fresh;
    }
    int winner=-1;double best=-1e100;
    for(int group=0;group<groups;++group){
      auto &g=stats[group];
      if(!g.visits||g.leader<0)continue;
      const double score=g.best+(explore?14.*std::sqrt(std::log1p(n.visits)/g.visits):0.);
      if(score>best){best=score;winner=group;}
    }
    if(winner<0)return -1;
    auto &g=stats[winner];
    if(!explore)return g.leader;
    if(g.fresh>=0 && g.played<1+int(std::sqrt(double(g.visits))))return g.fresh;
    for(int i=0;i<int(n.edges.size());++i){
      const auto &e=n.edges[i];
      if(i==avoid||e.group!=winner||!e.visits)continue;
      const double score=sign*branchValue(id,i)+14.*std::sqrt(std::log1p(g.visits)/e.visits);
      if(score>g.score){g.score=score;g.uct=i;}
    }
    return g.uct;
  }

  struct Leg {int parent,edge,child;bool chance;};
  struct Sample {vector<Leg> path;int leaf=-1;double result=0;};

  bool trajectory(State world,int root,int rootEdge,double deadline,int &transitions,Sample &sample) {
    auto &path=sample.path;int current=root;
    bool finished=true;
    while(!uniformTree.nodes[current].solved) {
      if(wc_now()>=deadline){finished=false;break;}
      // Round-boundary resolution is an ordinary public Next edge: the next
      // random dice are supplied by the live sampled world when it executes.
      int edge=path.empty()?rootEdge:choose(current,true);
      if(edge<0){finished=false;break;}
      uniformTree.prepare(current,edge,world,deadline,transitions);
      const auto &e=uniformTree.nodes[current].edges[edge];
      bool chance=false;int played=0;
      for(size_t i=0;i<e.path.size();++i){
        if(wc_now()>=deadline){finished=false;break;}
        if(publicHash(world)!=e.keys[i]){++macroTrace.invalidPaths;finished=false;break;}
        State next=advance(world,e.path[i]);++transitions;++played;
        chance=macroChance(world,next);world=std::move(next);
        if(chance){++macroTrace.revealStops;break;}
      }
      if(!finished||!played){finished=false;break;}
      ++macroTrace.traversals;macroTrace.traversedActions+=played;
      const int child=successor(current,edge,world,transitions);
      path.push_back({current,edge,child,chance});current=child;
      if(!uniformTree.nodes[current].visits)break;
    }
    if(!finished||path.empty()){++uniformTrace.incomplete;return false;}
    double result;
    if(uniformTree.nodes[current].solved){result=uniformTree.nodes[current].exact;++uniformTrace.terminalHits;}
    else {
      SearchBudget budget{transitions,2147483647,deadline};
      const int steps=world.steps,before=transitions;
      ++legacyMctsTrace.rollouts;
      const bool complete=replyPublicRollout(world,budget,replans);
      legacyMctsTrace.policyTransitions+=transitions-before;
      if(!complete){++uniformTrace.incomplete;return false;}
      result=uniformTree.terminal(world);++uniformTrace.rollouts;
      uniformTrace.rolloutSteps+=world.steps-steps;
      uniformTrace.maxRolloutSteps=std::max(uniformTrace.maxRolloutSteps,world.steps-steps);
    }
    sample.leaf=current;sample.result=result;return true;
  }

  void commit(int root,const Sample &sample) {
    const int current=sample.leaf;const double result=sample.result;
    const auto &path=sample.path;
    auto &leaf=graph[current];++leaf.leafSamples;leaf.leafSum+=result;
    ++uniformTrace.iterations;++uniformTree.nodes[root].visits;++uniformTree.nodes[current].leafVisits;
    uniformTrace.maxDepth=std::max(uniformTrace.maxDepth,int(path.size()));
    for(const auto &leg:path) {
      auto &n=uniformTree.nodes[leg.parent];auto &e=n.edges[leg.edge];
      ++e.visits;e.sum+=result;e.chance|=leg.chance;++uniformTree.nodes[leg.child].visits;
      record(leg.parent,leg.edge,leg.child);
      const bool same=n.actor==uniformTree.nodes[leg.child].actor;
      uniformTrace.sameActorEdges+=same;uniformTrace.opponentEdges+=!same;
      uniformTrace.chanceEdges+=leg.chance;
      if(n.actor!=uniformTree.perspective && n.firstActions.size()>1)++opponent;
    }
    propagate(current);
  }

  void search(const State &source,int root,double deadline,int &transitions) {
    ensure(root,source);
    while(wc_now()<deadline) {
      proposeStochastic(uniformTree,root,source,deadline,transitions);
      // Choose both competitors before either observes the sampled world.
      // Commit only after both walks, so a shared reply cannot borrow hidden
      // information from the other walk in the same scenario.
      const int first=choose(root,true);
      if(first<0)break;
      const int second=choose(root,true,first);
      const uint32_t salt=++uniformTree.iteration*0x85ebca6bu;
      Sample a,b;
      if(!trajectory(sampleHidden(source,salt),root,first,deadline,transitions,a))break;
      ++worlds;
      const bool hasPair=second>=0&&second!=first;
      const bool both=hasPair&&trajectory(sampleHidden(source,salt),root,second,deadline,transitions,b);
      commit(root,a);
      if(both){++matched;commit(root,b);}
      if(hasPair&&!both)break;
    }
  }
};
static ReplySearch replySearch;

void writeReplyTrace() {
  const int root=uniformTrace.root;
  int withReply=0;
  if(root>=0)for(const auto &b:replySearch.graph[root].branches) {
    for(const auto &o:b.outcomes)if(uniformTree.nodes[o.child].actor!=uniformTree.perspective &&
        uniformTree.nodes[o.child].visits>uniformTree.nodes[o.child].leafVisits){++withReply;break;}
  }
  put(1);put(replySearch.shared);put(replySearch.opponent);put(replySearch.replans);put(replySearch.worlds);
  put(root<0?0:replySearch.graph[root].estimate);put(withReply);put(replySearch.matched);
}
