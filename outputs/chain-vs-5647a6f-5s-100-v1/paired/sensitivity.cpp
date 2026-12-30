#define main archiveMain
#include "../after.cpp"
#undef main
#include <iostream>
#include <cassert>
// Keep the first generation world's completed candidate pool fixed.
// Recompute the incremental estimate only, keeping score() intact.
double bonus(const State& s, int i){
 const Player& p=s.players[i]; double r=0;
 for(int k=0;k<3;k++)for(int n=0;n<p.res[k];++n)r+=resourceValueAt(n,k);
 return std::min(1.,((3-s.round)*3+3-p.turns)/3.)*(r*.72+std::min(12,p.res[3])*.4+std::min(4,p.res[4])*.55);
}
int kind(const State&s,const Node&n) {
 int i=s.actor;
 if(completedMainAction(mainActionSignature(s,i),n.s,i))return 1;
 auto &p=s.players[i],&q=n.s.players[i];
 if(q.res[5]>p.res[5]||q.influence>p.influence||p.card!=q.card||q.lantern.size()>p.lantern.size()||s.favors!=n.s.favors)return 2;
 State t=s;
 for(const auto&a:n.path){
  auto old=t.players[i].res;
  t=advance(std::move(t),a);
  for(int k=0;k<5;k++)if(t.players[i].res[k]>old[k])return 0;
 }
 return 2;
}
int main(){
 int id,ply,actual;
 std::cout<<"game,ply,played_pure,n,orig,lower20,changed,gap,bonus_gap\n";
 while(std::cin>>id>>ply>>actual>>ilen){
  assert(ilen>0&&ilen<CAP);
  for(int i=0;i<ilen;++i)std::cin>>input[i];
  ri=wi=0;invalid=record=false;events.clear();int v=get();readGlobals();State orig=readState();
  if(v==2){orig.confirmRewardsAfterStep=get();orig.confirmRewardsMask=get();}
  assert(check(orig)&&!invalid&&ri==ilen&&orig.phase==Turn&&orig.round==1);
  State s=sampleHidden(orig,0);
  int i=s.actor,nodes=0,na=int(useful(s).size());
  SearchBudget b{nodes,std::max(20000,na*1200),1e99};
  vector<Node> scoring;
  auto pool=planTurn(s,128,std::max(72,na+32),b,&scoring);
  for(auto &n:scoring)if(std::none_of(pool.begin(),pool.end(),[&](const Node&t){return t.path==n.path;}))pool.push_back(std::move(n));
  assert(!pool.empty()&&!invalid);
  auto diff=[&](const Node &n){return bonus(n.s,i)-bonus(n.s,1-i);};
  size_t best=0;
  for(size_t j=0;j<pool.size();j++){
   auto &n=pool[j];
   assert(turnDone(n.s,s)&&std::abs(n.v-positionValue(n.s,i))<1e-7&&n.v<=pool[0].v+1e-7);
   if(n.v-.2*diff(n)>pool[best].v-.2*diff(pool[best])+1e-7)best=j;
  }
  auto &a=pool.front(),&z=pool[best];
  std::cout<<id<<","<<ply<<","<<actual<<","<<pool.size()<<","<<kind(s,a)<<","<<kind(s,z)<<","<<(best!=0)<<","<<a.v-z.v<<","<<diff(a)-diff(z)<<"\n";
 }
}
