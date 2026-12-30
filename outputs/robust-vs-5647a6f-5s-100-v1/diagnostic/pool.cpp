#include <cassert>
#include <iomanip>
using std::cin;
using std::cout;
int main(){
 assert(cin>>screenCount>>trainingCount>>validationCount>>ilen);assert(ilen>0&&ilen<CAP);
 for(int i=0;i<ilen;i++)assert(cin>>input[i]);
 ri=wi=0;invalid=record=false;events.clear();const int ver=get();readGlobals();State s=readState();
 if(ver==2){s.confirmRewardsAfterStep=get();s.confirmRewardsMask=get();}
 assert(!invalid&&check(s)&&ri==ilen&&s.phase==Turn);
 int nodes=0;search(s,1,nodes);
 assert(!invalid&&linked::counters[linked::Validate]);
 cout<<std::setprecision(12)<<"{\"nodes\":"<<nodes<<",\"types\":["<<linked::types[0]<<","<<linked::types[1]<<"],\"mainCandidates\":"<<linked::nMain<<",\"mainShortlist\":"<<linked::mainFinals;
 cout<<",\"estimates\":[";
 int j=0;
 for(auto v:linked::results)cout<<(j++?",":"")<<v;
 cout<<"],\"pool\":[";
 j=0;for(auto &t:linked::pool){
   cout<<(j++?",":"")<<"["<<t.stage<<","<<t.rank<<","<<t.n<<","<<t.mainAction;
   for(auto &a:t.path)for(int k:{a.t,a.a,a.b,a.c,a.d})cout<<","<<k;
   cout<<"]";
 }
 cout<<"],\"chosen\":[";
 j=0;for(auto &a:cached.actions)for(int k:{a.t,a.a,a.b,a.c,a.d})cout<<(j++?",":"")<<k;
 cout<<"],\"forecasts\":[";
 j=0;for(int i=0;i<132;i++)if(linked::robust_count(i))cout<<(j++?",":"")<<"["<<i<<","<<linked::robust_count(i)<<"]";
 cout<<"],\"diag\":[";
 j=0;for(int k:linked::counters)cout<<(j++?",":"")<<k;
 const auto &d=diagnostics;
 for(int k:{d.worlds,d.active,d.linkedChanged,d.replyBranches,d.followBranches,d.eliminated,d.candidates,d.linkedCandidates})cout<<","<<k;
 cout<<"]}\n";
}
