// Included after macroPrefix. Enumerate whole public continuations separately
// for every first action. Each deviation from a greedy suffix is saved, so a
// later pass can explore a different decision anywhere in that suffix.
#ifndef WHITE_CASTLE_MCTS_CONTINUATION_PROPOSALS_HPP
#define WHITE_CASTLE_MCTS_CONTINUATION_PROPOSALS_HPP
struct ContinuationProposalTrace {
  int groups=0, expanded=0, generated=0, inserted=0, duplicates=0;
  double elapsedMs=0;
};
static ContinuationProposalTrace continuationProposalTrace;
inline void resetContinuationProposals() { continuationProposalTrace={}; }
inline void writeContinuationProposals() {
  const auto &trace=continuationProposalTrace;
  put(trace.groups); put(trace.expanded); put(trace.generated); put(trace.inserted);
  put(trace.duplicates); put(trace.elapsedMs);
}
namespace continuation_proposals {
struct Prefix {
  State state;
  vector<Action> path;
  double loss=0, bias=0;
  bool boundary=false;
};
struct ChainGroup {
  int id=0, added=0;
  vector<Prefix> frontier;
  vector<uint64_t> endpoints;
};
inline bool boundary(const State &before,const State &after,const State &root) {
  return macroChance(before,after)||turnDone(after,root);
}
// Keep the most promising deferred alternatives. The bound is per first
// action: a large opening exchange cannot displace another die's suffixes.
inline void defer(ChainGroup &group,Prefix alternative) {
  auto &frontier=group.frontier;
  auto at=std::upper_bound(frontier.begin(),frontier.end(),alternative.loss,
    [](double loss,const Prefix &prefix){return loss<prefix.loss;});
  constexpr size_t limit=16;
  if(at==frontier.end()&&frontier.size()>=limit)return;
  frontier.insert(at,std::move(alternative));
  if(frontier.size()>limit)frontier.pop_back();
}
struct Choice { State state; Action action; double score; bool boundary; };
inline bool complete(ChainGroup &group,Prefix &prefix,const State &root,double stop,int &transitions) {
  while(!prefix.boundary&&wc_now()<stop) {
    continuationProposalTrace.expanded++;
    vector<Choice> choices;
    const double before=value(prefix.state,root.actor);
    for(const auto &action:useful(prefix.state)) {
      if(wc_now()>=stop)return false;
      State next=advance(prefix.state,action); transitions++;
      const bool reveal=macroChance(prefix.state,next), end=reveal||turnDone(next,root);
      // The revealed card is unknown when choosing this edge. Use its public
      // parent's value for proposals; subsequent simulations value the draw.
      const double score=reveal?before:value(next,root.actor);
      choices.push_back({std::move(next),action,score,end});
    }
    if(choices.empty())return false;
    std::stable_sort(choices.begin(),choices.end(),[](const Choice &a,const Choice &b){return a.score>b.score;});
    for(size_t i=1;i<choices.size();i++) {
      const double loss=prefix.loss+std::log1p(double(i))+(choices[0].score-choices[i].score)/6.;
      if(group.frontier.size()>=16&&loss>=group.frontier.back().loss)break;
      auto path=prefix.path; path.push_back(choices[i].action);
      defer(group,{std::move(choices[i].state),std::move(path),loss,choices[i].score,choices[i].boundary});
    }
    prefix.path.push_back(choices[0].action); prefix.state=std::move(choices[0].state);
    prefix.bias=choices[0].score; prefix.boundary=choices[0].boundary;
  }
  return prefix.boundary;
}
} // namespace continuation_proposals

template<class Tree> void proposeContinuations(Tree &tree,int id,const State &source,double deadline,int &transitions) {
  using namespace continuation_proposals;
  const double begin=wc_now(), available=deadline-begin;
  if(available<=0)return;
  const double stop=begin+std::min(420.,available*.12);
  const State root=sampleHidden(source,0);
  const double base=value(root,root.actor);
  const auto &node=tree.nodes[id];
  vector<ChainGroup> groups(node.firstActions.size());
  // Deduplicate against the existing candidate set by resulting public state,
  // also when two reward orders have different paths but the same outcome.
  for(const auto &edge:node.edges) {
    if(wc_now()>=stop)break;
    if(!edge.prepared||!edge.boundary)continue;
    State state=root;
    for(const auto &a:edge.path) {
      State next=advance(state,a); transitions++;
      const bool end=boundary(state,next,root); state=std::move(next);
      if(end){groups[edge.group].endpoints.push_back(publicHash(state));break;}
    }
  }
  for(int i=0;i<int(groups.size())&&wc_now()<stop;i++) {
    ChainGroup &group=groups[i]; group.id=i;
    const Action first=node.firstActions[i]; State next=advance(root,first); transitions++;
    const bool end=boundary(root,next,root);
    const double estimate=macroChance(root,next)?base:value(next,root.actor);
    group.frontier.push_back({std::move(next),{first},0,estimate,end});
  }
  std::stable_sort(groups.begin(),groups.end(),[](const ChainGroup &a,const ChainGroup &b){return a.endpoints.size()<b.endpoints.size();});
  for(int pass=0;pass<12&&wc_now()<stop;pass++) {
    bool active=false;
    for(auto &group:groups) {
      if(wc_now()>=stop)break;
      if(group.frontier.empty()||group.added>=4)continue;
      active=true;
      if(pass==0)continuationProposalTrace.groups++;
      Prefix next=std::move(group.frontier.front()); group.frontier.erase(group.frontier.begin());
      if(!complete(group,next,root,stop,transitions))continue;
      continuationProposalTrace.generated++;
      const uint64_t key=publicHash(next.state);
      if(std::find(group.endpoints.begin(),group.endpoints.end(),key)!=group.endpoints.end()) {
        continuationProposalTrace.duplicates++; continue;
      }
      group.endpoints.push_back(key);
      tree.insert(id,macroPrefix(root,next.path,group.id,next.bias-base,transitions));
      continuationProposalTrace.inserted++; group.added++;
    }
    if(!active)break;
  }
  continuationProposalTrace.elapsedMs+=wc_now()-begin;
}
#endif
