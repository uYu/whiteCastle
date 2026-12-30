#define main archiveMain
#include "../after.cpp"
#undef main
#include <iostream>
#include <fstream>
#include <cassert>
using namespace std;
struct Info{double bonus,light,garden,proj;};
Info components(const State &s,int i){
 auto &p=s.players[i];
 int left=(3-s.round)*3+3-p.turns;
 double horizon=clamp(left/3.,0.,1.),l=0,g=0;
 for(int k:p.lantern)l+=effectValue(s,effects[k],p);
 for(int k:p.garden)g+=effectValue(s,effects[gardens[k].effect],p);
 return {stockPremium(p,score(s,i)[1],horizon),l*left*.38*horizon,g*(3-s.round)*.55*horizon,evaluate(s,i)};
}
int main(){
 int v,id,me;
 ofstream out("states.csv"),d("extra-unit.csv");
 out<<"v,id,ply,round,seat,inside,warriors,training,gardeners,iron,pearl,proj,bank,premium,lantern,garden,expectedTriggers,actualTriggers,warriorPts,oppProj,oppBank,oppPremium,oppLantern,oppGarden,finalNet\n";
 d<<"id,ply,round,r,prior,delta,stockDelta,lightDelta,gardenDelta,lantern,garden\n";
 while(cin>>v>>id>>me>>ilen){
  assert(ilen>0&&ilen<CAP);
  for(int i=0;i<ilen;++i)cin>>input[i];
  wi=ri=0;invalid=record=false;events.clear();
  int ver=get();readGlobals();State s=readState();
  if (ver==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(check(s)&&!invalid);
  vector<State> pre;vector<int> lights;int triggers=0;
  int count=get();
  for(int k=0;k<count;++k){
   if(s.phase==Turn&&s.actor==me&&s.used.empty()&&int(pre.size())==(s.round-1)*3+s.players[me].turns){pre.push_back(s);lights.push_back(triggers);}
   Action a{get(),get(),get(),get(),get()};
   auto allowed=legal(s);assert(find(allowed.begin(),allowed.end(),a)!=allowed.end());
   events.clear();record=true;s=advance(move(s),a);record=false;assert(!invalid);
   for(const auto &e:events)triggers+=e.type==2&&e.player==me;
  }
  assert(pre.size()==9&&s.phase==Over);
  for(int i:{0,1})for(auto pts:score(s,i))assert(get()==pts);
  assert(!invalid&&ri==ilen);
  double net=total(s,me)-total(s,1-me);
  pre.push_back(s);lights.push_back(triggers);
  for(int j=0;j<10;++j){
   const auto &t=pre[j];const auto &p=t.players[me];
   int inside=0,training=0;
   for(auto &c:p.court)inside+=c.floor>0;
   for(int k:p.warrior)training+=yards[k].value;
   auto a=components(t,me);auto z=components(t,1-me);
   assert(inside*training==score(t,me)[5]);
   out<<v<<','<<id<<','<<j+1<<','<<t.round<<','<<me<<','<<inside<<','<<p.warrior.size()<<','<<training<<','<<p.garden.size()<<','<<p.res[1]<<','<<p.res[2]<<','<<a.proj<<','<<total(t,me)<<','<<a.bonus<<','<<a.light<<','<<a.garden<<','<<(9-j)*.38<<','<<(triggers-lights[j])<<','<<score(t,me)[5]<<','<<z.proj<<','<<total(t,1-me)<<','<<z.bonus<<','<<z.light<<','<<z.garden<<','<<net<<'\n';
   if(v||j==9)continue;
   for(int k=0;k<5;++k){
    if(p.res[k]>=(k==4?5:k==3?100000:7))continue;
    State u=t;u.players[me].res[k]++;
    auto b=components(u,me);
    auto ds=b.bonus-a.bonus+total(u,me)-total(t,me);
    assert(abs(b.proj-a.proj-ds-(b.light-a.light)-(b.garden-a.garden))<1e-6);
    d<<id<<','<<j+1<<','<<t.round<<','<<k<<','<<p.res[k]<<','<<b.proj-a.proj<<','<<ds<<','<<b.light-a.light<<','<<b.garden-a.garden<<','<<a.light<<','<<a.garden<<'\n';
   }
  }
 }
}
