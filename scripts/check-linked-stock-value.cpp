// Compile with -DCORE_FILE pointing at the generated stock experiment.
#define main archivedSearchMain
#include CORE_FILE
#undef main
#include <cassert>
#include <iostream>

int main() {
  State s{};
  auto &p=s.players[0];
  s.round=1;
  auto check=[&](double expected) {
    assert(std::abs(evaluate(s,0)-expected)<1e-9);
  };
#ifdef CHECK_ZERO_EARLY_STOCK
  // Isolate direct stock effects from actions that the stock can unlock.
  effects.push_back(make(Gain,5,3));
  const int reward=int(effects.size())-1;
  Effect payment=make(Pay,3,2);
  payment.kids.push_back(reward);
  for(int round : {1,2}) {
    s.round=round;
    for(int r=0;r<5;++r)
      assert(effectValue(s,make(Gain,r,3),p)==0);
    assert(effectValue(s,make(Resource,2),p)==0);
    assert(effectValue(s,make(Overflow,1),p)==0);
    assert(effectValue(s,make(Well),p)==0);
    assert(effectValue(s,effects[reward],p)==3);
    p.res[3]=1;
    assert(effectValue(s,payment,p)==0);
    p.res[3]=2;
    assert(effectValue(s,payment,p)==3);
    p.res[3]=0;
  }
  s.round=3;
  assert(effectValue(s,make(Gain,0,1),p)>0);
  assert(effectValue(s,make(Well),p)>0);
#endif
  check(0);
  p.res[0]=3;
  check(.80*.72*1.3*(1.2+1.2+.85));
  p.res[0]=0;
  p.res[2]=3;
  check(.80*.72*1.8*(1.2+1.2+.85));
  p.res[2]=0;
  p.res[3]=5;
  check(1.6);
  s.round=3;
  p.turns=2;
  check(1);
  int cases=0;
  for(int f=0;f<=7;++f) for(int i=0;i<=7;++i) for(int z=0;z<=7;++z)
    for(int c=0;c<=16;++c) for(int t=0;t<=5;++t) {
      p.res={f,i,z,c,t,0};
      const auto points=score(s,0);
      const double bank=total(s,0);
      assert(bank==points[1]+points[2]);
#ifdef CHECK_ZERO_EARLY_STOCK
      for (int round : {1,2}) {
        s.round=round;
        p.turns=1;
        check(0);
        assert(realized(s,0)==0);
        assert(total(s,0)==bank);
        p.res[5]=3;
        check(3);
        assert(realized(s,0)==3);
        p.res[5]=0;
      }
      s.round=3;
      assert(realized(s,0)==bank);
#endif
      p.turns=3;
      check(bank);
      double prev=bank;
      for(int k=2;k>=0;--k) {
        p.turns=k;
        const double now=evaluate(s,0);
        assert(now+1e-9>=prev);
        assert(score(s,0)==points);
        prev=now;
      }
      ++cases;
    }
  std::cout<<"Inventory cases verified: "<<cases<<"\n";
}
