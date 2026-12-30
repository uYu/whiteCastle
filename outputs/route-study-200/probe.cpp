#define main protocolMain
#include "core.cpp"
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
#include <fstream>
using std::cout;
static int timeId,id,seat,ply;
static std::ofstream logs;
static int mask(const State&a,const State&b,int k){
 auto x=mainActionSignature(a,k),y=mainActionSignature(b,k);
 return (x[0]!=y[0]||x[3]!=y[3]) + 2*(x[2]!=y[2])+4*(x[1]!=y[1]);
}
static void show(const State&s,int k){
 const auto&p=s.players[k]; int inside=0,v=0;
 for(auto c:p.court)inside+=c.floor>0;
 for(int w:p.warrior)v+=yards[w].value;
 cout<<inside<<' '<<v<<' ';
 for(int x:score(s,k))cout<<x<<' ';
 cout<<total(s,1-k)<<' ';
}
static uint32_t salt(int n){
 return uint32_t(0xab000000u+((timeId*128+id)*16+ply)*128+n)*0x9e3779b9u;
}
static double play(const State&world,const Path&p,int w,int width,int route,int no){
 State s=world;
 traceActions=p;
 for(auto a:p)s=checked(s,a);
 int nodes=0;SearchBudget b{nodes,10000000,1e100};
 assert(rolloutPolicy(s,b,width,width==8?1:2) && !invalid && s.phase==Over);
 auto replay=world; int real=0;
 for(auto a:traceActions){
   const bool own=!turnDone(replay,world);
   replay=checked(replay,a);
   if(own && turnDone(replay,world))real=mask(world,replay,seat);
 }
 assert((real&route)==route);
 assert(replay.phase==Over&&replay.order==s.order);
 logs<<timeId<<' '<<id<<' '<<ply<<' '<<seat<<' '<<route<<' '<<no<<' '<<w<<' '<<salt(w)<<' '<<width<<' '<<real<<' '<<s.order[0];
 for(int k:{0,1}){
   auto v=score(s,k);assert(score(replay,k)==v);
   for(int x:v)logs<<' '<<x;
 }
 logs<<' '<<p.size()<<' '<<traceActions.size();
 for(auto a:traceActions)logs<<' '<<a.t<<' '<<a.a<<' '<<a.b<<' '<<a.c<<' '<<a.d;
 logs<<'\n';
 return total(s,seat)-total(s,1-seat);
}
static void test(const State& base){
 vector<Path> pools[9];
 for(int z:{1,2}){
  auto model=sampleHidden(base,salt(z));
  int nodes=0; SearchBudget b{nodes,160000,1e100};
  const auto plans=planTurn(model,256,256,b);
  for(const auto&plan:plans){
   if(!turnDone(plan.s,model))continue;
   auto n=model;
   Path p;
   for(auto a:plan.path){
    p.push_back(a); n=advance(n,a);
    if(turnDone(n,model)||n.rng!=model.rng||n.decks[0].size()!=model.decks[0].size()||n.decks[1].size()!=model.decks[1].size())break;
   }
   int k=mask(model,n,seat);
   if(!k)continue;
   if(k!=1&&k!=2&&k!=4)k=8;
   auto &pool=pools[k];
   if(pool.size()<2&&std::find(pool.begin(),pool.end(),p)==pool.end())pool.push_back(p);
  }
 }
 int cnt=0;
 for(auto &v:pools)cnt+=!v.empty();
 if(cnt<2)return;
 for(int k:{1,2,4,8}){
   auto &pool=pools[k];if(pool.empty())continue;
   int pick=0;
   auto route=[&](int j){State t=base;for(auto a:pool[j])t=advance(t,a);return mask(base,t,seat);};
   if(pool.size()>1){
    double sums[2]{};
    for(int w=3;w<6;w++){
     const auto world=sampleHidden(base,salt(w));
     for(int j:{0,1}) sums[j]+=play(world,pool[j],w,10,route(j),j);
    }
    pick=sums[1]>sums[0];
   }
   for(int w=10;w<16;w++)for(int width:{8,16})
    play(sampleHidden(base,salt(w)),pool[pick],w,width,route(pick),pick);
 }
}
int main(int argc,char**argv){
 assert(argc>=2);logs.open(argv[1]);assert(logs);
 while(std::cin>>timeId>>id>>ilen){
  assert(ilen>0&&ilen<CAP);
  for(int j=0;j<ilen;j++)std::cin>>input[j];
  ri=wi=0;invalid=record=false;events.clear();
  const int v=get();readGlobals();State s=readState();
  assert(v==1||v==2);
  if(v==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(!invalid&&check(s));
  vector<State> states{s};
  for(auto a:path()){s=checked(s,a);states.push_back(s);}
  assert(s.phase==Over);
  seat=get();ply=0;
  for(int j=0;j<18;j++){
   int l=get(),h=get(),k=get(),pr=get();
   auto &a=states[l],&b=states[h];
   assert(a.actor==k&&a.phase==Turn&&turnDone(b,a)&&total(b,k)==pr);
   cout<<timeId<<' '<<id<<' '<<k<<' '<<l<<' '<<mask(a,b,k)<<' ';
   show(a,k); show(b,k);cout<<'\n';
   if(k==seat){++ply;if(argc==2)test(a);}
  }
  for(int k:{0,1})for(int x:score(s,k))assert(get()==x);
  assert(ri==ilen&&ply==9&&!invalid);cout.flush();logs.flush();assert(logs);
 }
}
