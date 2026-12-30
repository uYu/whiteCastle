#define main archiveMain
#include "../plan-audit/alternative-core.cpp"
#undef main
#include <fstream>
#include <cassert>
#include <iostream>
#include <numeric>
using namespace std;
using Stock=array<int,5>;
bool step(State& s,Action a){
 auto l=legal(s);if(find(l.begin(),l.end(),a)==l.end())return false;
 s=advance(std::move(s),a);assert(!invalid);return true;
}
vector<double> key(State t,int me){
 for(int k=0;k<5;k++)t.players[me].res[k]=0;
 wi=0;writeState(t);assert(!invalid);return vector<double>(output,output+wi);
}
int main(){
 ofstream o("units.csv"),a("cross.jsonl");
 o<<"b,n,i,units,scalar,need1,need2,needEnd,needScore,vec1,vec2,vecEnd\n";
 int v,id,ncross=0;
 while(cin>>v>>id>>ilen){
  assert(ilen>0&&ilen<CAP);
  for(int k=0;k<ilen;++k)cin>>input[k];
  wi=ri=0;invalid=record=false;events.clear();
  int ver=get();readGlobals();State s=readState();
  if(ver==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(check(s)&&!invalid);int count=get();
  vector<State> all{s};vector<Action> acts;
  for(int k=0;k<count;++k){Action x{get(),get(),get(),get(),get()};assert(step(s,x));all.push_back(s);acts.push_back(x);}
  assert(s.phase==Over);for(int j:{0,1})for(auto pt:score(s,j))assert(get()==pt);
  int me=get();int start[10],end[10],pure[10];vector<Action> alt[10];
  for(int i=1;i<=9;i++){
   start[i]=get();end[i]=get();pure[i]=get();int n=get();
   while(n-->0)alt[i].push_back({get(),get(),get(),get(),get()});
  }
  assert(ri==ilen);
  vector<vector<double>> keys;
  for(auto &t:all)keys.push_back(key(t,me));
  for(int i=1;i<=9;i++)if(pure[i]){
   State t=all[end[i]];Stock net{};
   for(int r=0;r<5;++r)net[r]=max(0,t.players[me].res[r]-all[start[i]].players[me].res[r]);
   int size=accumulate(net.begin(),net.end(),0),best[]={1000,1000,1000,1000};
   Stock saved[4];int limits[]={end[min(i+1,9)],end[min(i+2,9)],count,count};
   auto test=[&](auto &self,int r,int n,Stock x)->void{
    if(r!=5){for(int k=0;k<=net[r];++k){x[r]=k;self(self,r+1,n+k,x);}return;}
    State u=t;for(int k=0;k<5;k++)u.players[me].res[k]-=net[k]-x[k];
    int j=end[i];
    for(int z=0;z<4;z++){
     for(;j<limits[z];++j){if(!step(u,acts[j])||key(u,me)!=keys[j+1])return;}
     if(z==3&&score(u,me)!=score(s,me))return;
     if(n<best[z]){best[z]=n;saved[z]=x;}
    }
   };
   test(test,0,0,{});assert(best[3]<=size);
   o<<(v?10:5)<<','<<id<<','<<i<<','<<size<<','<<positionValue(t,me)-positionValue(all[start[i]],me);
   for(int z:best)o<<','<<z;
   for(int z=0;z<3;z++){o<<',';for(int x:saved[z])o<<x<<' ';}
   o<<'\n';
   if(alt[i].empty())continue;
   ++ncross;
   for(int w=0;w<32;w++)for(int policy:{0,1})for(int use:{0,1}){
    uint32_t salt=((6u<<24)|(uint32_t(id)<<16)|(uint32_t(i)<<8)|uint32_t(w+1))*0x9e3779b9u;
    State x=sampleHidden(all[start[i]],salt);State y=x;traceActions.clear();
    vector<Action> path=use?alt[i]:vector<Action>(acts.begin()+start[i],acts.begin()+end[i]);
    for(auto mv:path){assert(step(x,mv));traceActions.push_back(mv);
     if(x.decks!=y.decks||x.rng!=y.rng||turnDone(x,y))break;
    }
    int prefix=traceActions.size();
    int nodes=0;SearchBudget b{nodes,10000000,1e100};
    assert(rolloutPolicy(x,b,policy?8:16,policy?1:2));assert(x.phase==Over);
    for(auto mv:traceActions)assert(step(y,mv));
    assert(x.order==y.order&&y.phase==Over);
    a<<"{\"n\":"<<id<<",\"i\":"<<i<<",\"b\":"<<(v?10:5)<<",\"seat\":"<<me<<",\"w\":"<<w<<",\"salt\":"<<salt<<",\"policy\":"<<policy<<",\"advance\":"<<use<<",\"prefix\":"<<prefix<<",\"scores\":[";
    for(int z:{me,1-me}){
     assert(score(x,z)==score(y,z));auto pts=score(x,z);
     a<<(z==me?"[":",[");for(int k=0;k<7;++k)a<<(k?",":"")<<pts[k];a<<"]";
    }
    a<<"],\"actions\":[";bool first=true;
    for(auto mv:traceActions)for(int k:{mv.t,mv.a,mv.b,mv.c,mv.d}){a<<(first?"":",")<<k;first=false;}
    a<<"]}\n";
   }
  }
 }
 cerr<<ncross<<" cross positions\n";assert(ncross==20);
}
