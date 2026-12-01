// Offline enumeration on one archived world. All legal transitions are executed by the production C++ core.
#include <cassert>
#include <iostream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#define main whitecastle_protocol_main
#include "../native/white_castle.cpp"
#undef main

// Use the exact numeric state written by the rules ABI, including RNG, both ordered decks,
// step number, status, pending rewards and cost choices. Globals and confirmation mode are
// fixed for this invocation. No game log is consumed by the rules or continuation policy.
std::string stateKey(const State &state) {
  wi=0;
  writeState(state);
  assert(!invalid);
  std::string data;
  data.reserve(wi+12);
  for(int i=0;i<wi;i++) {
    int64_t n=static_cast<int64_t>(output[i]);
    if(n>=0 && n<254) data.push_back(static_cast<char>(n));
    else if(n==-1) data.push_back(static_cast<char>(254));
    else {
      data.push_back(static_cast<char>(255));
      uint32_t bits=static_cast<uint32_t>(n);
      for(int j=0;j<4;j++) {data.push_back(static_cast<char>(bits&255));bits>>=8;}
    }
  }
  return data;
}

bool complete(const State &s,const State &root) {
  return s.turn!=root.turn || s.round!=root.round || s.phase==Round || s.phase==Over;
}
struct Endpoint {
  vector<Action> path;
  int rootIndex;
  double value;
  int advantage,publicPrefixLength;
};
struct ActionGroup {
  int expanded=0, merged=0, terminalPaths=0;
  std::unordered_set<int> endpointIds;
  vector<Action> representative;
};
class Enumeration {
  const State &root;
  std::unordered_map<std::string,int> endpointIndex;
  std::unordered_set<std::string> visited;
  vector<Action> path;

  void visit(const State &s,int groupId,ActionGroup &g,int reveal) {
    std::string key=stateKey(s);
    if(complete(s,root)) {
      g.terminalPaths++;
      auto [it,added]=endpointIndex.try_emplace(std::move(key),int(endpoints.size()));
      if(added) endpoints.push_back({path,groupId,positionValue(s,root.actor),int(total(s,root.actor)-total(s,1-root.actor)),reveal?reveal:int(path.size())});
      g.endpointIds.insert(it->second);
      if(g.representative.empty())g.representative=path;
      return;
    }
    if(!visited.insert(std::move(key)).second) {g.merged++;return;}
    assert(s.actor==root.actor);
    g.expanded++;
    const auto actions=legal(s);
    assert(!actions.empty() && path.size()<500);
    for(const auto &a:actions) {
      path.push_back(a);
      State next=advance(s,a);
      int prefix=reveal;
      if(!prefix && (s.rng!=next.rng || s.decks[0].size()!=next.decks[0].size() || s.decks[1].size()!=next.decks[1].size()))prefix=int(path.size());
      visit(next,groupId,g,prefix);
      path.pop_back();
    }
  }
public:
  vector<Endpoint> endpoints;
  explicit Enumeration(const State &s):root(s){}
  int id(const State &s) const {return endpointIndex.at(stateKey(s));}
  ActionGroup run(const Action &first,int index) {
    visited.clear();
    path={first};
    ActionGroup group;
    State next=advance(root,first);
    bool reveal=root.rng!=next.rng||root.decks[0].size()!=next.decks[0].size()||root.decks[1].size()!=next.decks[1].size();
    visit(next,index,group,reveal?1:0);
    return group;
  }
};
void printAction(const Action &a) { std::cout<<a.t<<' '<<a.a<<' '<<a.b<<' '<<a.c<<' '<<a.d; }
void printPath(const vector<Action> &path) {
  std::cout<<path.size();
  for(const auto &a:path){std::cout<<' ';printAction(a);}
}
#ifndef WC_ENDPOINT_LIBRARY
int main(int argc,char **argv) {
  const bool lookup=argc>1 && std::string(argv[1])=="--lookup";
  const bool emitScores=argc==2 && std::string(argv[1])=="--all-scores";
  assert(argc==1 || (argc==2 && (lookup||emitScores)));
  std::cin>>ilen;
  assert(ilen>0 && ilen<=CAP);
  for(int i=0;i<ilen;i++)std::cin>>input[i];
  const int version=get();
  assert(version==1||version==2);
  readGlobals();
  State s=readState();
  if(version==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(!invalid && ri==ilen && check(s) && s.phase==Turn);
  int played=0;std::cin>>played;
  State actual=s;
  for(int i=0;i<played;i++){
    Action a;std::cin>>a.t>>a.a>>a.b>>a.c>>a.d;
    auto legalActions=legal(actual);assert(!complete(actual,s)&&std::find(legalActions.begin(),legalActions.end(),a)!=legalActions.end());
    actual=advance(std::move(actual),a);
  }
  if(played)assert(complete(actual,s));
  auto first=legal(s);
  Enumeration enumeration(s);
  for(size_t i=0;i<first.size();i++) {
    ActionGroup g=enumeration.run(first[i],int(i));
    if(lookup)continue;
    std::cout<<"G "<<i<<' ';printAction(first[i]);
    std::cout<<' '<<g.expanded<<' '<<g.merged<<' '<<g.terminalPaths<<' '<<g.endpointIds.size();
    std::vector<int> ids(g.endpointIds.begin(),g.endpointIds.end());
    std::sort(ids.begin(),ids.end());
    for(int id:ids)std::cout<<' '<<id;
    std::cout<<' ';printPath(g.representative);
    std::cout<<'\n';
  }
  if(lookup) {
    int queries=0;std::cin>>queries;
    for(int i=0;i<queries;i++) {
      State st=s;
      int length;std::cin>>length;bool allowed=true;
      for(int step=0;step<length;step++) {
        Action a;std::cin>>a.t>>a.a>>a.b>>a.c>>a.d;
        if(!allowed)continue;
        const auto acts=legal(st);
        allowed=!complete(st,s)&&std::find(acts.begin(),acts.end(),a)!=acts.end();
        if(allowed)st=advance(std::move(st),a);
      }
      std::cout<<(allowed&&complete(st,s)?enumeration.id(st):-1)<<'\n';
    }
    return 0;
  }
  for(size_t i=0;i<enumeration.endpoints.size();i++){
    auto &e=enumeration.endpoints[i];
    std::cout<<"E "<<i<<' '<<e.rootIndex<<' '<<e.value<<' '<<e.advantage<<' '<<e.publicPrefixLength<<' ';printPath(e.path);
    if(emitScores) {
      State after=s;for(const auto &a:e.path)after=advance(std::move(after),a);
      for(int player=0;player<2;player++)for(int n:score(after,player))std::cout<<' '<<n;
      std::cout<<' '<<after.order[0];
    }
    std::cout<<'\n';
  }
  std::cout<<"N "<<enumeration.endpoints.size()<<' '<<(played?enumeration.id(actual):-1)<<'\n';
}

#endif
