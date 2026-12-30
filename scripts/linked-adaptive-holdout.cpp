// The traced pooled-stock core only records the actions its rolloutPolicy
// already applies. Reuse it unchanged for both branches and replay checks.
#define main protocolMain
#include CORE_FILE
#undef main
#include <cassert>
#include <iostream>
using Path=vector<Action>;
static State checked(const State& s,Action a) {
  const auto moves=legal(s);
  assert(std::find(moves.begin(),moves.end(),a)!=moves.end());
  auto n=advance(s,a);
  assert(!invalid);
  return n;
}
static Path path(){
  Path p;
  for(int count=get();count>0;--count)p.push_back({get(),get(),get(),get(),get()});
  return p;
}
static void branch(const State& start,const Path& p,int width){
  auto s=start;
  traceActions.clear();
  for(const auto& a:p) {
    s=checked(s,a);
    traceActions.push_back(a);
    // The archived plan cannot use information from a different reveal.
    if(turnDone(s,start) || s.rng!=start.rng ||
       s.decks[0].size()!=start.decks[0].size() ||
       s.decks[1].size()!=start.decks[1].size()) break;
  }
  const auto prefix=traceActions.size();
  int nodes=0;
  SearchBudget b{nodes,10000000,1e100};
  assert(rolloutPolicy(s,b,width,width==16?2:1) && !invalid && s.phase==Over);
  auto replay=start;
  for(const auto& a:traceActions)replay=checked(replay,a);
  assert(replay.phase==Over&&replay.order==s.order);
  std::cout<<"{\"prefix\":"<<prefix<<",\"firstSeat\":"<<s.order[0]<<",\"scores\":[";
  for(int k:{0,1}) {
    auto v=score(s,k);
    assert(score(replay,k)==v);
    std::cout<<(k?",[":"[");
    for(int j=0;j<7;++j)std::cout<<(j?",":"")<<v[j];
    std::cout<<']';
  }
  std::cout<<"],\"actions\":[";
  bool first=true;
  for(auto a:traceActions){
    if(!first)std::cout<<',';
    first=false;
    std::cout<<a.t<<','<<a.a<<','<<a.b<<','<<a.c<<','<<a.d;
  }
  std::cout<<"]}";
}
int main(){
  int id,ply;
  while(std::cin>>id>>ply>>ilen) {
    assert(ilen>0&&ilen<CAP);
    for(int j=0;j<ilen;j++)std::cin>>input[j];
    ri=wi=0;invalid=record=false;events.clear();
    const int v=get();readGlobals();State s=readState();
    assert(v==1||v==2);
    if(v==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
    assert(!invalid&&check(s));
    for(auto a:path())s=checked(s,a);
    assert(s.phase==Turn);
    auto a=path(),b=path();
    assert(ri==ilen&&!invalid&&a!=b);
    for(int w=0;w<24;w++){
      const uint32_t salt=(0x71000000u | (uint32_t(id)<<16) | (uint32_t(ply)<<8) | uint32_t(w+1))*0x9e3779b9u;
      const auto world=sampleHidden(s,salt);
      for(int width:{16,8}) {
        std::cout<<"{\"id\":"<<id<<",\"ply\":"<<ply<<",\"seat\":"<<s.actor
                 <<",\"salt\":"<<salt<<",\"width\":"<<width<<",\"old\":";
        branch(world,a,width);
        std::cout<<",\"new\":";
        branch(world,b,width);
        std::cout<<"}\n";
      }
    }
    std::cout.flush();
  }
}
