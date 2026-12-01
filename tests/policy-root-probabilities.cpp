// c++ -std=c++20 -O0 '-DWC_POLICY_SOURCE="/absolute/rootnorm/policy-source.cpp"' \
//   tests/policy-root-probabilities.cpp -o /tmp/policy-root-probabilities && /tmp/policy-root-probabilities
#include <cassert>
#ifndef WC_POLICY_SOURCE
#error Define WC_POLICY_SOURCE to a generated root-mean-exp policy-source.cpp
#endif
#define main whitecastle_cli_main
#include WC_POLICY_SOURCE
#undef main

int main() {
  static_assert(POLICY_ROOT_MEAN_EXP);
  const Action a{PlaceA,0,0,1,0},b{PlaceA,0,0,1,1},c{PlaceA,0,1,1,0};
  auto candidate=[](const Action &root){return PolicyCandidate{State{},{root},root,0,1};};
  auto probabilities=[&](const vector<PolicyCandidate> &candidates,const vector<double> &logits,double temperature=1) {
    vector<double> values;
    const double sum=policyRootMeanExpWeights(candidates,logits,temperature,values);
    assert(std::isfinite(sum) && sum>0);
    for(double &value:values){value/=sum;assert(std::isfinite(value) && value>=0 && value<=1);}
    double total=0;for(double value:values)total+=value;assert(std::abs(total-1)<1e-12);
    return values;
  };
  auto mass=[](const vector<PolicyCandidate> &candidates,const vector<double> &values,const Action &root) {
    double sum=0;for(size_t i=0;i<values.size();++i)if(candidates[i].root==root)sum+=values[i];return sum;
  };
  vector<PolicyCandidate> unequal{candidate(a)};
  for(int i=0;i<3;i++)unequal.push_back(candidate(b));
  for(int i=0;i<7;i++)unequal.push_back(candidate(c));
  const auto equal=probabilities(unequal,vector<double>(unequal.size(),42));
  for(const auto &root:{a,b,c})assert(std::abs(mass(unequal,equal,root)-1.0/3)<1e-12);
  // A root differing only in Action.d must remain a separate group.
  assert(std::abs(equal[0]-1.0/3)<1e-12);assert(std::abs(equal[1]-1.0/9)<1e-12);

  const vector<PolicyCandidate> original{candidate(a),candidate(a),candidate(b)};
  const vector<double> logits{0,std::log(3.0),std::log(2.0)};
  const auto first=probabilities(original,logits);
  const vector<PolicyCandidate> duplicated{candidate(a),candidate(a),candidate(a),candidate(a),candidate(b)};
  const auto second=probabilities(duplicated,{0,std::log(3.0),0,std::log(3.0),std::log(2.0)});
  assert(std::abs(mass(original,first,a)-mass(duplicated,second,a))<1e-12);
  assert(std::abs(first[2]-second[4])<1e-12);
  assert(std::abs(first[0]-second[0]-second[2])<1e-12);
  assert(std::abs(first[1]-second[1]-second[3])<1e-12);
  assert(std::abs(first[1]/first[0]-3)<1e-12);
  const auto cold=probabilities(original,logits,.5);
  assert(std::abs(cold[1]/cold[0]-9)<1e-12);

  // The max shift happens before dividing by group size. Extreme finite
  // logits and very small positive T cannot overflow the exponentiation.
  const auto large=probabilities(original,{1e300,1e300,-1e300});
  assert(large[2]==0);assert(std::abs(large[0]-.5)<1e-12);
  const auto negative=probabilities(original,{-1e300,-1e300,-1e300});
  assert(std::abs(negative[0]-.25)<1e-12);assert(std::abs(negative[2]-.5)<1e-12);
  const auto sharp=probabilities(original,{0,1,2},1e-300);
  assert(sharp[0]==0 && sharp[1]==0 && sharp[2]==1);
  std::cout << "root mean-exp probability checks passed\n";
}
