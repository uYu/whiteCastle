// Compile with -I<directory containing the experimental die.cpp>.
#define main whiteCastleMain
#include "die.cpp"
#undef main
#include <cassert>
#include <iostream>

int main() {
  using namespace routeEval;
  assert(bridgeChance(0,2,2)==0);
  assert(bridgeChance(2,1,1)==1);
  assert(bridgeChance(1,1,1)==1);
  for(int i=0;i<=3;++i) for(int j=0;j<=3;++j) for(int k=0;k<=3;++k) {
    const double prob=bridgeChance(i,j,k);
    assert(prob>=0 && prob<=1);
    assert(std::abs(prob-bridgeChance(i,k,j))<1.e-10);
  }
  State s;
  Garden g{1,2,0,0};
  s.bridges[1].resize(2); s.bridges[2].resize(1);
  s.turn=6; s.phase=Round;
  assert(repeats(s,g)==bridgeChance(3,3,3));
  s.round=2;
  assert(repeats(s,g)==0);
  s.bridges[1].pop_back(); s.bridges[0].resize(1);
  assert(repeats(s,g)==1);
  s.phase=Resolve;
  assert(repeats(s,g)==0);
  s.round=3; s.phase=Turn; s.turn=0;
  assert(repeats(s,g)==0);
  yards={{1,1,{}},{5,2,{}}};
  Player &p=s.players[0];
  p.res[2]=2;
  p.court.push_back({0,-1});
  p.warrior.push_back(0);
  auto weak=Pairing(p,3);
  p.warrior[0]=1;
  assert(Pairing(p,3).premium()>weak.premium());
  assert(score(s,0)[5]==0);
  const auto v=effectValue(s,make(Court,0,1),p);
  p.court[0].floor=1;
  assert(score(s,0)[5]==2);
  assert(v-effectValue(s,make(Court,0,1),p)==2);
  assert(Pairing(p,0).premium()==0);
  s.phase=Over; p.turns=s.players[1].turns=3;
  assert(evaluate(s,0)==total(s,0));
  assert(evaluate(s,1)==total(s,1));
  std::cout << "bridge, queue, pairing, terminal OK\n";
}
