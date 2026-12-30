#define main archiveMain
#include "../after.cpp"
#undef main
#include <iostream>
#include <fstream>
#include <cassert>
#include <map>
using namespace std;
vector<double> key(State s,int me) {
  for(int i=0;i<5;i++)s.players[me].res[i]=0;
  wi=0;writeState(s);assert(!invalid);
  return vector<double>(output, output+wi);
}
string encode(const Node &n){
 string p;
 for(auto &a:n.path) for(int x:{a.t,a.a,a.b,a.c,a.d})p+=to_string(x)+" ";
 return p;
}
int main(){
 int v,id,me;
 ofstream out("pairs.csv");
 out<<"world,id,ply,round,r,prior,extra,delta,sameRoot,lowRank,highRank,lowPath,highPath\n";
 int starts=0,checked=0;
 while(cin>>v>>id>>me>>ilen){
  assert(ilen>0&&ilen<CAP);
  for(int i=0;i<ilen;++i)cin>>input[i];
  if(v)continue;
  wi=ri=0;invalid=record=false;events.clear();
  int ver=get();readGlobals();State s=readState();
  if (ver==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(check(s)&&!invalid);
  int count=get(),j=0;
  for(int k=0;k<count;++k){
   if(s.phase==Turn&&s.actor==me&&s.used.empty()&&j==(s.round-1)*3+s.players[me].turns){
    j++;starts++;
    for (uint32_t w=0;w<3;w++){auto model=sampleHidden(s,w*0xc2b2ae35u);
    int nodes=0,nact=useful(s).size();
    SearchBudget b{nodes,max(20000,nact*1200),1e30};vector<Node> scoring;
    auto plans=planTurn(model,128,max(72,nact+32),b,&scoring);
    map<vector<double>,vector<int>> groups;
    for(int i=0;i<int(plans.size());i++){
      auto &n=plans[i];
      if(!turnDone(n.s,model)||n.s.rng!=model.rng||n.s.decks!=model.decks)continue;
      State t=s;
      for(auto a:n.path){auto allowed=legal(t);assert(find(allowed.begin(),allowed.end(),a)!=allowed.end());t=advance(std::move(t),a);}
      assert(!invalid&&turnDone(t,s)&&abs(positionValue(t,me)-n.v)<1e-6);
      groups[key(t,me)].push_back(i); checked++;
    }
    for(auto &[key,ids]:groups)for(int i:ids)for(int h:ids){
     const auto &lo=plans[i],&hi=plans[h];int r=-1;
     for(int z=0;z<5;z++){
      int delta=hi.s.players[me].res[z]-lo.s.players[me].res[z];
      if(delta==0)continue;
      if(delta<0||r!=-1){r=-1;break;}
      r=z;
     }
     if(r<0)continue;
     int n=lo.s.players[me].res[r];
     out<<w<<','<<id<<','<<j<<','<<s.round<<','<<r<<','<<n<<','<<hi.s.players[me].res[r]-n<<','<<hi.v-lo.v<<','<<(lo.root==hi.root)<<','<<i+1<<','<<h+1<<','<<encode(lo)<<','<<encode(hi)<<'\n';
    }
   }
   }
   Action a{get(),get(),get(),get(),get()};s=advance(std::move(s),a);assert(!invalid);
  }
  assert(j==9&&s.phase==Over);
 }
 cerr<<starts<<" starts "<<checked<<" legal plans\n";
}
