// Compare the fixed legal paths from the 73-win audit, without regenerating
// a different beam under the new evaluator. Use -DCORE_FILE for each build.
#define main archiveMain
#include CORE_FILE
#undef main
#include <iostream>
#include <fstream>
#include <cassert>
#include <map>
#include <sstream>
#include <iomanip>
using namespace std;
struct Pair { int r,prior,extra; double old; string lo,hi; };
State follow(State s,const string &path) {
  istringstream stream(path);
  Action a;
  while(stream>>a.t>>a.a>>a.b>>a.c>>a.d) {
    auto actions=legal(s);
    assert(find(actions.begin(),actions.end(),a)!=actions.end());
    s=advance(std::move(s),a);
    assert(!invalid);
  }
  return s;
}
vector<double> serialize(const State &s) {
  wi=0;writeState(s);assert(!invalid);return {output,output+wi};
}
int main(int argc,char**argv){
 assert(argc==4);
 ifstream pairs(argv[1]); ofstream report(argv[2]),units(argv[3]);
 report<<setprecision(12)<<"id,ply,round,r,prior,extra,old,now,lowPath,highPath\n";
 units<<setprecision(12)<<"id,ply,round,r,prior,delta\n";
 map<std::pair<int,int>,vector<Pair>> byPos;
 string line;getline(pairs,line);
 while(getline(pairs,line)){
  istringstream in(line);vector<string> f;
  for(string x;getline(in,x,',');)f.push_back(x);
  assert(f.size()==13);
  auto &group=byPos[{stoi(f[1]),stoi(f[2])}];
  if(any_of(group.begin(),group.end(),[&](auto &q){return q.lo==f[11]&&q.hi==f[12];})) continue;
  group.push_back({stoi(f[4]),stoi(f[5]),stoi(f[6]),stod(f[7]),f[11],f[12]});
 }
 int v,id,me,n=0,bad=0,still=0,flat=0,other=0,unitN=0,unitBad=0,games=0;
 while(cin>>v>>id>>me>>ilen) {
  assert(ilen>0&&ilen<CAP);
  for(int i=0;i<ilen;++i)cin>>input[i];
  if(v)continue;
  wi=ri=0;invalid=record=false;events.clear();
  int ver=get();readGlobals();State s=readState();
  if(ver==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
  assert(check(s)&&!invalid);
  int count=get(),j=0;
  for(int k=0;k<count;k++){
   if(s.phase==Turn&&s.actor==me&&s.used.empty()&&j==(s.round-1)*3+s.players[me].turns){
    ++j;
    for(int r=0;r<5;r++){
     State u=s;auto &amt=u.players[me].res[r];
     if(amt>=(r==4?5:r==3?100000:7)) continue;
     ++amt;
     double d=evaluate(u,me)-evaluate(s,me);
     ++unitN;unitBad+=d< -1e-7;
     units<<id<<','<<j<<','<<s.round<<','<<r<<','<<amt-1<<','<<d<<'\n';
    }
    for(auto &q:byPos[{id,j}]){
     auto lo=follow(s,q.lo),hi=follow(s,q.hi);
     assert(turnDone(lo,s)&&turnDone(hi,s));
     assert(lo.players[me].res[q.r]==q.prior);
     double d=positionValue(hi,me)-positionValue(lo,me);
     assert(isfinite(d));
     hi.players[me].res[q.r]-=q.extra;
     assert(serialize(lo)==serialize(hi));
     n++;if(q.old< -1e-5){bad++;still+=d< -1e-7;flat+=abs(d)<1e-7;}
     else other+=d< -1e-7;
#ifdef ORIGINAL
     assert(abs(d-q.old)<1e-5*max(1.,abs(d)));
#endif
     report<<id<<','<<j<<','<<s.round<<','<<q.r<<','<<q.prior<<','<<q.extra<<','<<q.old<<','<<d<<','<<q.lo<<','<<q.hi<<'\n';
    }
   }
   Action a{get(),get(),get(),get(),get()};
   auto choices=legal(s);assert(find(choices.begin(),choices.end(),a)!=choices.end());
   s=advance(std::move(s),a);assert(!invalid);
  }
  assert(j==9&&s.phase==Over);
  for(int seat:{0,1}){
   for(int points:score(s,seat))assert(get()==points);
   assert(abs(evaluate(s,seat)-total(s,seat))<1e-8);
  }
  assert(!invalid&&ri==ilen);++games;
 }
 assert(games==100&&n==1111&&bad==45&&unitN==4424);
 cout<<"games "<<games<<" pairs "<<n<<" previous inversions "<<bad<<" still "<<still<<" tied "<<flat<<" new inversions "<<other<<" unit drops "<<unitBad<<"/"<<unitN<<'\n';
}
