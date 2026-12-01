#define main whitecastle_cli_main
#include "formula-policy-source.cpp"
#undef main
int main(){std::cout<<std::setprecision(17);int count;double temperature;while(std::cin>>count>>temperature){vector<PolicyCandidate>candidates(count);vector<double>logits(count),weights;for(int i=0;i<count;++i){auto&a=candidates[i].root;std::cin>>a.t>>a.a>>a.b>>a.c>>a.d>>logits[i];}double sum=policyRootMeanExpWeights(candidates,logits,temperature,weights);std::cout<<'[';for(int i=0;i<count;++i){if(i)std::cout<<',';std::cout<<weights[i]/sum;}std::cout<<"]\n";}return 0;}
