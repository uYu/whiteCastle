// The only inputs to search are a public decision position and work counts.
// The actual continuation is decoded after the simulated decision is frozen.
#define main whiteCastleProtocolMain
#include "traced.cpp"
#undef main
#include <cassert>
#include <iostream>
using std::cout;
using linked::Spot;

static void printSpot(const Spot &p) {
  cout<<'['<<p.color<<','<<p.side<<','<<p.space<<','<<p.value<<','<<p.id<<']';
}
static void printSignature(MainActionSignature a) {
  cout<<'['<<a[0]<<','<<a[1]<<','<<a[2]<<','<<a[3]<<']';
}
static bool allowed(const State &s,const Action &a) {
  const auto moves=legal(s);
  return std::find(moves.begin(),moves.end(),a)!=moves.end();
}
static bool same(const Spot &a,const Spot &b) {
  return a.color==b.color&&a.side==b.side&&a.space==b.space&&a.value==b.value&&a.id==b.id;
}
// A different die (even with the same value) may have taken the old slot.
// Distinguish a missing die from an occupied location and an unpaid price.
static const char* transfer(const linked::Projection &p, State s, int &post) {
  const auto &target=p.next;
  const auto d=getDie(s,target.color,target.side);
  if (d.id!=target.id || d.value!=target.value) return "die";
  if (target.space!=5 && s.occupied[occupiedKey(s,target.space)].value>0) return "space";
  const int actor=s.actor,round=s.round,turn=s.turn;
  const auto from=mainActionSignature(s,actor);
  for (const auto &a:p.actions) {
    if (s.phase==Round||s.phase==Over||s.actor!=actor||s.turn!=turn||s.round!=round)
      return "chain";
    if (!allowed(s,a)) {
      auto funded=s;
      for(int j=0;j<5;++j)funded.players[actor].res[j]=std::max(7,funded.players[actor].res[j]);
      if(allowed(funded,a))return "stock";
      for(int j=0;j<5;++j){
        auto one=s; one.players[actor].res[j]=std::max(7,one.players[actor].res[j]);
        if(allowed(one,a))return "stock";
      }
      return "chain";
    }
    s=advance(std::move(s),a);
    assert(!invalid);
  }
  if (s.phase!=Round&&s.phase!=Over&&s.actor==actor&&s.turn==turn&&s.round==round)
    return "chain";
  auto change=mainActionSignature(s,actor);
  for(int k=0;k<4;++k)change[k]-=from[k];
  if(change!=p.change)return "effect";
  post=total(s,actor);
  return "ok";
}
int main(){
  assert(std::cin>>screenCount>>trainingCount>>validationCount>>ilen);
  assert(ilen>0&&ilen<CAP);
  for(int i=0;i<ilen;++i)assert(std::cin>>input[i]);
  ri=wi=0; invalid=record=false; events.clear();
  int version=get();assert(version==1||version==2);
  readGlobals();State s=readState();
  if(version==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(!invalid&&check(s)&&s.phase==Turn);
  const int actor=s.actor;
  int nodes=0;
  auto decision=search(s,1,nodes);
  assert(!invalid);
  int stop=get(),next=get(),end=get();
  vector<Action> current,actual;
  State live;
  Spot reply,placed;
  for(int j=0;j<end;++j){
    Action a{get(),get(),get(),get(),get()};
    assert(allowed(s,a));
    if(j==next)live=s;
    if(j<stop)current.push_back(a);
    else if(j>=next){
      actual.push_back(a);
      if(a.t==PlaceA)placed.set(s,a);
    } else if(a.t==PlaceA&&reply.id<0)reply.set(s,a);
    s=advance(std::move(s),a);
  }
  assert(!invalid&&ri==ilen&&live.actor==actor&&live.phase==Turn&&placed.id>=0);
  const auto &d=diagnostics;
  auto change=mainActionSignature(s,actor),from=mainActionSignature(live,actor);
  for(int j=0;j<4;j++)change[j]-=from[j];
  cout<<"{\"equal\":"<<(current==cached.actions&&current.front()==decision)
      <<",\"nodes\":"<<nodes<<",\"pre\":"<<total(live,actor)<<",\"post\":"<<total(s,actor)<<",\"change\":";
  printSignature(change);
  cout<<",\"actualSpot\":";printSpot(placed);
  cout<<",\"actualReply\":";printSpot(reply);
  cout<<",\"diag\":["<<d.candidates;
  for(auto x:{d.worlds,d.active,d.eliminated,d.generatedRoots,d.retainedRoots,d.comparedRoots,d.planLength,
              d.linkedCandidates,d.linkedWorlds,d.linkedChanged,d.replyBranches,d.followBranches})cout<<','<<x;
  for(int v:linked::counters)cout<<','<<v;
  cout<<"]}\n";
  for(const auto &p:linked::forecasts[d.linkedChanged]){
    assert(p.complete&&p.next.id>=0);
    int post=-1;
    auto why=transfer(p,live,post);
    cout<<"{\"stress\":"<<p.alternate<<",\"known\":"<<p.learned<<",\"spot\":";printSpot(p.next);
    cout<<",\"reply\":";printSpot(p.reply);
    cout<<",\"pre\":"<<p.pre<<",\"post\":"<<p.post<<",\"own\":"<<p.own<<",\"opp\":"<<p.opponent
        <<",\"transfer\":\""<<why<<"\",\"replayed\":"<<post<<",\"match\":"<<same(placed,p.next)
        <<",\"replyMatch\":"<<same(reply,p.reply)<<",\"exact\":"<<(actual==p.actions&&same(placed,p.next)&&change==p.change)
        <<",\"change\":";printSignature(p.change);
    cout<<",\"path\":[";
    bool first=true;
    for(const auto &a:p.actions){
      if(!first)cout<<',';
      cout<<'['<<a.t<<','<<a.a<<','<<a.b<<','<<a.c<<','<<a.d<<']';first=false;
    }
    cout<<"]}\n";
  }
}
