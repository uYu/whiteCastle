#include <cassert>
#include <iostream>
#include <map>
#include <set>
#include "../scripts/stochastic-prefix.hpp"

using Sampler=StochasticPrefixSampler<int,int>;
uint32_t seedFor(uint32_t n) {
  n+=0x9e3779b9u;n=(n^(n>>16))*0x85ebca6bu;n=(n^(n>>13))*0xc2b2ae35u;return n^(n>>16);
}
std::vector<int> choices(int state) {assert(state==0||state==2);return {0,1};}
Sampler::Evaluation evaluate(int state,int action) {
  if(state==0)return {action==0?1:2,std::log(.5),action==0};
  assert(state==2);return {action==0?3:4,std::log(action==0?.4:.6),true};
}
int main() {
  assert(conditionGumbel(7,7,3)==3);
  assert(std::isfinite(conditionGumbel(-10000,10000,0)));
  int trials=60000;std::map<int,int> first;std::map<std::pair<int,int>,int> ordered;
  std::map<int,double> probabilities{{1,.5},{3,.2},{4,.3}};
  for(int i=0;i<trials;i++) {
    Sampler sampler(0,seedFor(i),0);Sampler::Sample sample{};std::set<int> seen;int a=-1,b=-1;double last=1;
    while(sampler.next(sample,1,[]{return 0.;},choices,evaluate)) {
      assert(seen.insert(sample.state).second);assert(sample.gumbel<=last);last=sample.gumbel;
      assert(std::abs(std::exp(sample.logMass)-probabilities[sample.state])<1e-12);
      if(a<0)a=sample.state;else if(b<0)b=sample.state;
    }
    assert(seen.size()==3&&sampler.exhausted());assert(sampler.expanded==2&&sampler.evaluated==4);
    first[a]++;ordered[{a,b}]++;
  }
  double maxError=0;
  for(const auto &[a,p]:probabilities) {
    double error=std::abs(double(first[a])/trials-p);maxError=std::max(maxError,error);assert(error<.012);
    for(const auto &[b,q]:probabilities)if(a!=b) {
      error=std::abs(double(ordered[{a,b}])/trials-p*q/(1-p));maxError=std::max(maxError,error);assert(error<.012);
    }
  }
  for(int seed=0;seed<100;seed++) {
    Sampler full(0,seedFor(seed),0),paused(0,seedFor(seed),0);Sampler::Sample a{},b{};
    std::vector<Sampler::Sample> expected,actual;
    while(full.next(a,1,[]{return 0.;},choices,evaluate))expected.push_back(a);
    double ticks=0;
    for(int attempt=0;attempt<100&&!paused.exhausted();attempt++) {
      double deadline=ticks+3.5;
      if(paused.next(b,deadline,[&]{return ++ticks;},choices,evaluate))actual.push_back(b);
    }
    assert(actual.size()==expected.size());
    for(size_t i=0;i<actual.size();i++){assert(actual[i].path==expected[i].path);assert(actual[i].gumbel==expected[i].gumbel);assert(actual[i].logMass==expected[i].logMass);}
    assert(paused.evaluated==4&&paused.expanded==2);
  }
  std::cout<<"{\"distributionTrials\":"<<trials<<",\"maximumProbabilityError\":"<<maxError<<",\"resumeSeeds\":100,\"duplicateSamples\":0}";
}
