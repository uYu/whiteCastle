#define main archiveMain
#include "../after.cpp"
#undef main
#include <iostream>
#include <fstream>
#include <cassert>
using namespace std;
double premium(const State&s,int i){
 auto&p=s.players[i];
 return stockPremium(p,score(s,i)[1],clamp(((3-s.round)*3+3-p.turns)/3.,0.,1.));
}
double bank(const State&s,int i){auto a=score(s,i);return a[1]+a[2];}
int pieces(const State&s,int i){
 auto&p=s.players[i];int v=p.garden.size()+p.court.size()+p.warrior.size();
 for(auto c:p.court)v+=c.floor;
 return v;
}
int main(){
 int id,j,me;
 ofstream o("pure.csv");
 o<<"id,ply,round,n,staticGap,noPremiumGap,noInventoryGap,bankDiff,premiumDiff,otherDiff,path\n";
 while(cin>>id>>j>>me>>ilen){
  assert(ilen>0&&ilen<CAP);
  for(int i=0;i<ilen;++i)cin>>input[i];
  wi=ri=0;invalid=record=false;events.clear();
  int ver=get();readGlobals();State s=readState();
  if (ver==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(check(s)&&!invalid);
  int first=get(),end=get();
  auto step=[](State &n){Action a{get(),get(),get(),get(),get()};n=advance(std::move(n),a);assert(!invalid);};
  for(int k=0;k<first;k++)step(s);
  State actual=s;
  for(int k=first;k<end;k++)step(actual);
  assert(ri==ilen&&turnDone(actual,s)&&s.actor==me&&s.phase==Turn&&pieces(actual,me)==pieces(s,me));
  vector<double> best(3,-1e6);int count=0;string path;double bp=0,bb=0;
  for(uint32_t w=0;w<3;w++){
    auto model=sampleHidden(s,w*0xc2b2ae35u);
    int nodes=0,nact=useful(s).size();
    SearchBudget budget{nodes,max(20000,nact*1200),1e30};vector<Node> scoring;
    auto plans=planTurn(model,128,max(72,nact+32),budget,&scoring);
    for(auto &n:plans){
      if(!turnDone(n.s,model)||n.s.rng!=model.rng||n.s.decks!=model.decks||pieces(n.s,me)<=pieces(s,me))continue;
      State t=s;
      for(auto a:n.path){auto allowed=legal(t);assert(find(allowed.begin(),allowed.end(),a)!=allowed.end());t=advance(std::move(t),a);}
      assert(!invalid&&turnDone(t,s)&&abs(positionValue(t,me)-n.v)<1e-6);
      count++;
      double v=n.v-positionValue(actual,me),p=premium(actual,me)-premium(t,me),b=bank(actual,me)-bank(t,me);
      if(v>best[0]){path="";for(auto a:n.path)for(int x:{a.t,a.a,a.b,a.c,a.d})path+=to_string(x)+" ";bp=p;bb=b;}
      best[0]=max(best[0],v);best[1]=max(best[1],v+p);best[2]=max(best[2],v+p+b);
    }
  }
  o<<id<<','<<j<<','<<s.round<<','<<count;
  for(double d:best)o<<','<<(count?-d:0);
  o<<','<<bb<<','<<bp<<','<<(count?-best[0]-bb-bp:0)<<','<<path<<'\n';
 }
}
