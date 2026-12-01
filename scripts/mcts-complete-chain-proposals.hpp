// Widen a public decision with completed chains. Before a reveal, canonical
// hidden state is used only to run the rules; proposals stop at the reveal.
namespace complete_chains {
struct Signature {
  std::array<int,13> values{};
};
inline Signature signature(const State &s,int seat) {
  Signature v;
  const auto own=score(s,seat),other=score(s,1-seat);
  for(size_t i=0;i<own.size();++i)v.values[i]=own[i]-other[i];
  for(size_t i=0;i<s.players[seat].res.size();++i)
    v.values[own.size()+i]=s.players[seat].res[i]-s.players[1-seat].res[i];
  return v;
}
inline int distance(const Signature &a,const Signature &b) {
  int d=0;for(size_t i=0;i<a.values.size();++i)d+=std::abs(a.values[i]-b.values[i]);
  return d;
}
inline uint64_t mixKey(uint64_t k) {
  k=(k^(k>>30))*0xbf58476d1ce4e5b9ULL;
  k=(k^(k>>27))*0x94d049bb133111ebULL;
  return k^(k>>31);
}
inline double noise(uint64_t key) {return double(mixKey(key)>>32)/4294967296.;}
struct Prefix {
  State state;
  vector<Action> path;
  int family;
  double priority;
};
struct Candidate {
  vector<Action> path;
  uint64_t key;
  int family;
  double score;
  Signature outcome;
};
struct Group {
  int waves=0,added=0;
  bool exhausted=false,indexed=false;
  std::unordered_map<uint64_t,bool> known;
  vector<Candidate> pool;
  vector<Signature> representatives;
  vector<int> families;
};
struct Menu { int cursor=0;vector<Group> groups; };
static std::unordered_map<int,Menu> menus;

inline uint64_t endpoint(const State &before,const State &after,const Action &a,bool reveal) {
  // At a chance edge, agreement for one canonical draw does not prove that
  // two actions induce the same distribution. Identify the public experiment.
  if(reveal){
    auto key=publicHash(before);
    for(int n:{a.t,a.a,a.b,a.c,a.d})key=mix(key,n);
    return key;
  }
  return publicHash(after);
}
inline bool boundary(const State &before,const State &after,const State &root) {
  return turnDone(after,root)||macroChance(before,after);
}
inline void generate(Group &group,const State &root,Action first,int width,double deadline,int &transitions) {
  State after=advance(root,first);++transitions;
  const int seat=root.actor; const uint64_t salt=uint64_t(++group.waves)*0x9e3779b97f4a7c15ULL;
  auto finish=[&](const State &before,const State &state,const Action &action,vector<Action> path,int family) {
    const bool reveal=macroChance(before,state);
    const auto key=endpoint(before,state,action,reveal);
    if(!group.known.emplace(key,true).second)return;
    const State &visible=reveal?before:state;
    group.pool.push_back({std::move(path),key,family,positionValue(visible,seat),signature(visible,seat)});
  };
  if(boundary(root,after,root)){finish(root,after,first,{first},-1);group.exhausted=true;return;}
  vector<Prefix> layer;layer.push_back({std::move(after),{first},-1,0});
  bool truncated=false;
  // Some families have many immediately collected rewards. Reserve a slot
  // for each distinct next choice even if another family ranks higher now.
  while(!layer.empty()&&wc_now()<deadline) {
    vector<Prefix> nextLayer;
    std::unordered_map<uint64_t,bool> seen;
    for(const auto &prefix:layer){
      if(wc_now()>=deadline)return;
      auto actions=searchActions(prefix.state);
      for(int i=0;i<int(actions.size());++i) {
        State next=advance(prefix.state,actions[i]);++transitions;
        int family=prefix.family;
        if(family<0&&actions.size()>1)family=i;
        auto path=prefix.path;path.push_back(actions[i]);
        if(boundary(prefix.state,next,root)){
          finish(prefix.state,next,actions[i],std::move(path),family);continue;
        }
        const uint64_t key=mix(positionHash(next),next.clock);
        if(!seen.emplace(key,true).second)continue;
        // Different widening waves retain different legal, near-tied
        // partial paths. This changes only proposals, never backed-up value.
        // Codec card indices are local to one message; only the semantic
        // public fingerprint may influence ordering across physical deals.
        const double priority=value(next,seat)+(group.waves==1?1.25:4.)*noise(publicHash(next)^salt);
        nextLayer.push_back({std::move(next),std::move(path),family,priority});
      }
    }
    if(int(nextLayer.size())<=width){layer=std::move(nextLayer);continue;}
    truncated=true;
    std::stable_sort(nextLayer.begin(),nextLayer.end(),[](const Prefix &a,const Prefix &b){return a.priority>b.priority;});
    layer.clear();vector<int> keptFamilies;
    for(auto &p:nextLayer){
      if(std::find(keptFamilies.begin(),keptFamilies.end(),p.family)!=keptFamilies.end())continue;
      keptFamilies.push_back(p.family);layer.push_back(std::move(p));
      if(int(layer.size())==width)break;
    }
    for(auto &p:nextLayer){
      if(int(layer.size())==width)break;
      if(!p.path.empty())layer.push_back(std::move(p));
    }
  }
  if(layer.empty()&&!truncated)group.exhausted=true;
}

inline int candidate(const Group &g) {
  int best=-1,minimum=2147483647;
  double priority=-1e100;
  for(int i=0;i<int(g.pool.size());++i) {
    const auto &c=g.pool[i];
    const int used=int(std::count(g.families.begin(),g.families.end(),c.family));
    int novelty=0;
    if(!g.representatives.empty()){
      novelty=2147483647;
      for(const auto &s:g.representatives)novelty=std::min(novelty,distance(s,c.outcome));
    }
    const double merit=c.score+(g.added%2?1.25:.25)*std::log1p(double(novelty));
    if(used<minimum||(used==minimum&&merit>priority)){best=i;priority=merit;minimum=used;}
  }
  return best;
}

template<class Tree> void widen(Tree &tree,int id,const State &source,double deadline,int &transitions) {
  if(wc_now()>=deadline)return;
  const auto &node=tree.nodes[id];
  const int groups=int(node.firstActions.size());
  if(!groups)return;
  auto &menu=menus[id];
  if(menu.groups.empty())menu.groups.resize(groups);
  for(int i=0;i<groups;++i){
    const int g=menu.cursor++%groups;
    auto &group=menu.groups[g];
    int visits=0,placeholder=-1;
    for(int j=0;j<int(node.edges.size());++j)if(node.edges[j].group==g) {
      visits+=node.edges[j].visits;
      if(!node.edges[j].prepared)placeholder=j;
    }
    // Visits expand this family over time. A root with a single legal
    // first action can still widen multiple choices later in the chain.
    if(group.added>=2+int(.7*std::sqrt(double(visits)))||(group.exhausted&&group.pool.empty()))continue;
    const State root=sampleHidden(source,0);
    if(placeholder>=0)tree.prepare(id,placeholder,root,deadline,transitions);
    if(!group.indexed){
      for(const auto &edge:node.edges)if(edge.group==g&&edge.prepared&&edge.boundary){
        State s=root;
        for(const auto &a:edge.path){
          State next=advance(s,a);++transitions;
          if(boundary(s,next,root)){
            const bool reveal=macroChance(s,next);
            group.known.emplace(endpoint(s,next,a,reveal),true);
            group.representatives.push_back(signature(reveal?s:next,root.actor));break;
          }
          s=std::move(next);
        }
      }
      group.indexed=true;
    }
    if(group.pool.empty()&&!group.exhausted){
      const int initialWidth=groups<=4?40:16;
      const int width=initialWidth+std::min(72,group.waves*8);
      generate(group,root,node.firstActions[g],width,deadline,transitions);
    }
    if(group.pool.empty())return;
    const int k=candidate(group);
    Candidate picked=std::move(group.pool[k]);
    group.pool[k]=std::move(group.pool.back());group.pool.pop_back();
    auto edge=macroPrefix(root,picked.path,g,picked.score-positionValue(root,root.actor),transitions);
    if(!edge.boundary)return;
    tree.insert(id,std::move(edge));++group.added;
    group.representatives.push_back(picked.outcome);group.families.push_back(picked.family);
    return;
  }
}
} // namespace complete_chains
