#define main coreEntry
#include "die.cpp"
#undef main
#include <iostream>
#include <cassert>
using namespace GARDEN_NAMESPACE;
double oracle(std::array<int,3> b) {
 if(b[0]+b[1]+b[2]<=3) return double(b[0]>0);
 double p=0;int n=0;
 for(int j=0;j<3;++j) if (b[j]>0) {
   auto next=b; --next[j];p+=oracle(next);++n;
 }
 return p/n;
}
bool close(double a,double b){return std::abs(a-b)<1e-10;}
int main(){
 const double future=oracle({3,3,3});
 int count=0;
 for(int i=0;i<4;i++)for(int j=0;j<4;j++)for(int k=0;k<4;k++){
   const std::array<int,3> nums{i,j,k};State s;
   for(int q=0;q<3;q++)s.bridges[q].resize(nums[q]);
   for(int q=0;q<3;q++){
     const double current=oracle({nums[q],nums[(q+1)%3],nums[(q+2)%3]});
     assert(close(bridgeChance(nums[q],nums[(q+1)%3],nums[(q+2)%3]),current));
     Garden g{2,3,q,0};s.phase=Turn;s.turn=0;
     s.round=1; assert(close(repeats(s,g),current+future));
     s.round=2; assert(close(repeats(s,g),current));
     s.round=3; assert(close(repeats(s,g),0));++count;
   }
 }
 gardens={{2,3,0,0},{4,7,1,1}};effects={make(Gain,5,2),make(Gain,5,1)};
 State s;s.order={0,1};s.phase=Round;s.round=2;s.turn=6;
 s.players[0].garden.push_back(0);s.players[0].garden.push_back(1);
 for(auto& b:s.bridges)b.resize(1);
 s.players[0].turns=s.players[1].turns=3;
 assert(close(recurringValue(s,s.players[0],3,1.),3.));
 s=advance(s,{NextA});assert(!invalid && s.phase==Resolve);
 assert(close(recurringValue(s,s.players[0],3,1.),0));
 assert(close(repeats(s,gardens[0]),0));
 s.round=1;assert(close(repeats(s,gardens[0]),future));s.round=2;
 s=advance(s,{ChooseA,0});
 assert(!invalid && s.round==3 && s.players[0].res[5]==3);
 s.phase=Over;s.turn=6;s.players[0].turns=s.players[1].turns=3;
 for(int i=0;i<2;++i)assert(close(evaluate(s,i),total(s,i)));
 assert(total(s,0)==13);
 std::cout<<"Verified "<<count<<" bridge/position permutations x 3 rounds, queued rewards, final totals.\n";
}
