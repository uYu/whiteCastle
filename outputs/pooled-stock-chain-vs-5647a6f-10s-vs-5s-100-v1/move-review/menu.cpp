#define main archiveMain
#include "menu-core.cpp"
#undef main
#include <iostream>
#include <fstream>
#include <cassert>
using namespace std;
int main(int argc,char**argv){
 ifstream f("goals");int id,v;
 cout<<"b,n,i,prior,size,worlds,done,active,activeNow,played,alt,rankPlay,rankAlt\n";
 while(cin>>v>>id>>ilen){
  for(int k=0;k<ilen;k++)cin>>input[k];
  wi=ri=0;invalid=record=false;
  int ver=get();readGlobals();State s=readState();
  if(ver==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(check(s)&&!invalid);int count=get();vector<State> all{s};vector<Action> acts;
  for(int k=0;k<count;k++){Action a{get(),get(),get(),get(),get()};s=advance(std::move(s),a);all.push_back(s);acts.push_back(a);}
  assert(s.phase==Over&&!invalid);for(int j:{0,1})for(auto pt:score(s,j))assert(get()==pt);
  int me=get();
  for(int i=1;i<=9;i++){
   int a=get(),e=get(),is=get(),n=get();
   while(n-->0)for(int q=0;q<5;q++)get();
   if(!is)continue;
   int b,g,j,sz,w,left,run,size;
   f>>b>>g>>j>>sz>>w>>left>>run>>size;
   assert(b==(v?10:5)&&g==id&&i==j);
   direct.clear();
   for(int r=0;r<size;r++){Action x;f>>x.t>>x.a>>x.b>>x.c>>x.d;direct.push_back(x);}
   if(v!=atoi(argv[1]))continue;
   actual=vector<Action>(acts.begin()+a,acts.begin()+e);
   assert(me==all[a].actor);cached=CachedPlan{};ai=di=rankA=rankD=-1;targetRounds=run?w:0;
   int nodes=0;search(all[a],1,nodes);assert(!invalid);
   cout<<b<<','<<id<<','<<i<<','<<sz<<','<<diagnostics.candidates<<','<<w<<','<<diagnostics.worlds<<','<<left<<','<<diagnostics.active<<','<<ai<<','<<di<<','<<rankA<<','<<rankD<<endl;
  }
 }
}
