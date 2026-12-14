// Extract policy demonstrations and value labels from full C++ replays.
#define WC_HYBRID
#define WC_TRAIN_GUIDE
#define main white_castle_cli
#include "../native/white_castle.cpp"
#undef main
#include <cassert>
namespace hybrid {
#include "../native/hybrid-guide.hpp"
}
int main() {
  using namespace hybrid;
  int seed, won, count;
  while(std::cin >> seed >> won >> ilen) {
    assert(ilen > 0 && ilen < CAP);
    for(int i=0; i<ilen; ++i) std::cin >> input[i];
    ri=0;
    const int v=get();
    readGlobals();
    auto s=readState();
    if (v==2) {s.confirmRewardsAfterStep=get(); s.confirmRewardsMask=get();}
    assert(ri==ilen && check(s) && !invalid && s.phase==Turn);
    std::cin >> count;
    Path real(count);
    for(auto &a:real) std::cin >> a.t >> a.a >> a.b >> a.c >> a.d;
    int nodes=0;
    SearchBudget b{nodes,10000000,wc_now()+5000};
    auto world=sampleHidden(s,0x3762dd45u);
    auto played=prefix(world,real,b);
    auto paths=proposals(s,b,16,true);
    auto target=world;
    follow(target,played,b);
    auto key=observation(target);
    vector<GuideFeatures> features;
    int label=-1;
    vector<std::string> seen;
    for(auto &path:paths) {
      auto end=world;
      follow(end,path,b);
      auto obs=observation(end);
      if(std::find(seen.begin(),seen.end(),obs)!=seen.end()) continue;
      if(obs==key) label=int(features.size());
      seen.push_back(obs);
      features.push_back(guideFeatures(world,end));
    }
    const int original=int(features.size());
    if(label<0) {label=original;features.push_back(guideFeatures(world,target));}
    assert(!invalid&&!b.exhausted());
    std::cout << seed << ' ' << won << ' ' << original << ' ' << label << ' ' << features.size();
    for(const auto &x:features) for(float v:x) std::cout << ' ' << v;
    std::cout << '\n';
  }
}
