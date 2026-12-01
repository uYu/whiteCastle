// Top-down conditional Gumbel process, Kool et al. ICML 2019, Algorithm 1.
// Best-first traversal retains the frontier so later requests can resume it.
// No beam truncation, length normalization, or merging of different sequences.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <memory>
#include <utility>
#include <vector>

inline double prefixSoftplus(double x) {
  return std::max(0.0,x)+std::log1p(std::exp(-std::abs(x)));
}
inline double conditionGumbel(double raw,double maximum,double parent) {
  if(raw>=maximum)return parent;
  const double v=parent-raw+std::log(-std::expm1(raw-maximum));
  return parent-prefixSoftplus(v);
}

template<class StateT,class ActionT> class StochasticPrefixSampler {
public:
  struct Evaluation {StateT state;double logWeight;bool terminal;};
  struct Sample {StateT state;std::vector<ActionT> path;double logMass,gumbel;};
  int expanded=0,evaluated=0,emitted=0,highWater=1;
private:
  struct Prefix {
    std::unique_ptr<StateT> state;
    int parent=-1;ActionT action{};
    double logMass=0,gumbel=0;bool terminal=false;
  };
  struct PendingChild {Evaluation result;ActionT action;};
  std::vector<Prefix> prefixes;
  std::vector<int> heap;
  int pending=-1;std::vector<ActionT> choices;
  std::vector<PendingChild> children;
  uint32_t rng;
  const double uniformMix;
  double uniform() {
    rng^=rng<<13;rng^=rng>>17;rng^=rng<<5;
    return (double(rng)+.5)/4294967296.0;
  }
  bool lower(int a,int b) const {
    return prefixes[a].gumbel==prefixes[b].gumbel?a>b:prefixes[a].gumbel<prefixes[b].gumbel;
  }
  void push(int id) {
    heap.push_back(id);std::push_heap(heap.begin(),heap.end(),[&](int a,int b){return lower(a,b);});
    highWater=std::max(highWater,int(heap.size()));
  }
  int pop() {
    std::pop_heap(heap.begin(),heap.end(),[&](int a,int b){return lower(a,b);});
    int id=heap.back();heap.pop_back();return id;
  }
  void finishExpansion() {
    const double mass=prefixes[pending].logMass,parent=prefixes[pending].gumbel;
    double maximum=-std::numeric_limits<double>::infinity();
    for(const auto &c:children)maximum=std::max(maximum,c.result.logWeight);
    double sum=0;for(const auto &c:children)sum+=std::exp(c.result.logWeight-maximum);
    const double normalizer=maximum+std::log(sum);
    std::vector<double> masses,raw;double z=-std::numeric_limits<double>::infinity();
    for(const auto &c:children) {
      const double p=(1-uniformMix)*std::exp(c.result.logWeight-normalizer)+uniformMix/children.size();
      masses.push_back(mass+std::log(p));raw.push_back(masses.back()-std::log(-std::log(uniform())));z=std::max(z,raw.back());
    }
    for(int i=0;i<int(children.size());i++) {
      Prefix child;child.state=std::make_unique<StateT>(std::move(children[i].result.state));
      child.parent=pending;child.action=children[i].action;child.logMass=masses[i];
      child.gumbel=conditionGumbel(raw[i],z,parent);child.terminal=children[i].result.terminal;
      const int id=int(prefixes.size());prefixes.push_back(std::move(child));push(id);
    }
    prefixes[pending].state.reset();pending=-1;choices.clear();children.clear();expanded++;
  }
public:
  StochasticPrefixSampler(StateT state,uint32_t seed,double mix=.1):rng(seed?seed:1),uniformMix(mix) {
    Prefix root;root.state=std::make_unique<StateT>(std::move(state));prefixes.push_back(std::move(root));heap.push_back(0);
  }
  bool exhausted() const {return pending<0&&heap.empty();}
  template<class Clock,class Actions,class Evaluate>
  bool next(Sample &sample,double deadline,Clock now,Actions actions,Evaluate evaluate) {
    while(now()<deadline) {
      if(pending<0) {
        if(heap.empty())return false;
        int id=pop();
        if(prefixes[id].terminal) {
          std::vector<ActionT> path;for(int p=id;prefixes[p].parent>=0;p=prefixes[p].parent)path.push_back(prefixes[p].action);
          std::reverse(path.begin(),path.end());sample={std::move(*prefixes[id].state),std::move(path),prefixes[id].logMass,prefixes[id].gumbel};
          prefixes[id].state.reset();emitted++;return true;
        }
        pending=id;choices=actions(*prefixes[id].state);children.clear();
        // A valid finite action-prefix distribution must have a successor
        // at every nonterminal prefix. A dead end produces no fake sample.
        if(choices.empty()){prefixes[id].state.reset();pending=-1;continue;}
      }
      while(children.size()<choices.size()) {
        if(now()>=deadline)return false;
        const auto action=choices[children.size()];
        children.push_back({evaluate(*prefixes[pending].state,action),action});evaluated++;
      }
      finishExpansion();
    }
    return false;
  }
};
