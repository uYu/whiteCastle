#define WC_POLICY_ENDPOINT_WITNESS
#define main whitecastle_cli_main
#include "witness-policy-source.cpp"
#undef main
void emitAction(const Action&a){std::cout<<'['<<a.t<<','<<a.a<<','<<a.b<<','<<a.c<<','<<a.d<<']';}
void emitPath(const vector<Action>&path){std::cout<<'[';bool first=true;for(const auto&a:path){if(!first)std::cout<<',';first=false;emitAction(a);}std::cout<<']';}
int main(){int length;while(std::cin>>length){if(length<0||length>CAP)return 2;for(int i=0;i<length;++i)std::cin>>input[i];reset_policy_core();int n=run(9,length,1);if(n<0)return 3;
std::cout<<"{\"paths\":[";int count=int(output[12]),at=15+2*int(output[14]);for(int c=0;c<count;++c){if(c)std::cout<<',';int boundary=int(output[at++]);at+=2;int len=int(output[at++]);std::cout<<'['<<boundary<<",[";for(int p=0;p<len;++p){if(p)std::cout<<',';std::cout<<'[';for(int f=0;f<5;++f){if(f)std::cout<<',';std::cout<<int(output[at++]);}std::cout<<']';}std::cout<<"]]";int nnz=int(output[at++]);at+=2*nnz;}std::cout<<"],\"mergeCount\":"<<policyEndpointMergeCount<<",\"overflow\":"<<policyEndpointMergeOverflowCount<<",\"witnesses\":[";
bool first=true;for(const auto&w:policyEndpointMergeWitnesses){if(!first)std::cout<<',';first=false;std::cout<<"{\"root\":";emitAction(w.root);std::cout<<",\"retained\":";emitPath(w.retained);std::cout<<",\"dropped\":";emitPath(w.dropped);std::cout<<",\"boundaries\":["<<w.retainedBoundary<<','<<w.droppedBoundary<<"]}";}std::cout<<"]}"<<'\n';}return 0;}
