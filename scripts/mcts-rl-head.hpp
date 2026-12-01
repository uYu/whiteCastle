// Trainable shared public encoder + atomic-action prior + antisymmetric value.
// This file contains no rules, transition logic, tactical weights or old models.
constexpr int RL_W = 4096 * 16, RL_B = RL_W, RL_V = RL_B + 16;
constexpr int RL_A = RL_V + 16, RL_SIZE = RL_A + 512 * 16;
static float rlWeights[RL_SIZE]{};
static bool rlTraining = false;
static uint32_t rlRandom = 1;
struct RlActionFeatures {
  std::array<float,512> x{};
  void num(uint64_t k,float value) {
    k=PublicFeatureEncoder::key(k,797);
    k=(k^(k>>33))*0xff51afd7ed558ccdULL;
    k=(k^(k>>33))*0xc4ceb9fe1a85ec53ULL;k^=k>>33;
    x[k&511]+=(k>>63)?-value:value;
  }
  explicit RlActionFeatures(const Action &a) {
    const std::array<int,5> fields={a.t,a.a,a.b,a.c,a.d};
    for(int field=0;field<5;field++) {
      auto k=PublicFeatureEncoder::key(0x524c4143ULL,field);
      num(PublicFeatureEncoder::key(k,fields[field]),1);
    }
  }
};
std::array<float,16> rlHidden(const PublicFeatureEncoder &enc) {
  std::array<float,16> h;
  for(int j=0;j<16;j++)h[j]=rlWeights[RL_B+j];
  for(unsigned group=0;group<enc.touched.size();group++)
    for(uint64_t bits=enc.touched[group];bits;bits&=bits-1) {
      unsigned i=group*64+std::countr_zero(bits);
      if(enc.x[i]!=0)for(int j=0;j<16;j++)h[j]+=enc.x[i]*rlWeights[i*16+j];
    }
  for(float &v:h)v=std::tanh(v);
  return h;
}
double offlineFuture(const PublicFeatureEncoder &enc) {
  const auto h=rlHidden(enc);double value=0;
  for(int j=0;j<16;j++)value+=h[j]*double(rlWeights[RL_V+j]);
  return value;
}
double rlLogit(const std::array<float,16> &h,const Action &action) {
  const RlActionFeatures f(action);std::array<float,16> a{};
  for(int i=0;i<512;i++)if(f.x[i]!=0)
    for(int j=0;j<16;j++)a[j]+=f.x[i]*rlWeights[RL_A+i*16+j];
  double value=0;for(int j=0;j<16;j++)value+=h[j]*double(std::tanh(a[j]));
  return value/4;
}
vector<double> rlPriors(const State &s,const vector<Action> &actions,int perspective,double &value) {
  value=total(s,perspective)-total(s,1-perspective);
  if(s.phase==Over)return {};
  const PublicFeatureFacts facts(s);
  const auto h0=rlHidden(PublicFeatureEncoder(s,0,facts)),h1=rlHidden(PublicFeatureEncoder(s,1,facts));
  double residual=0;for(int j=0;j<16;j++)residual+=(h0[j]-h1[j])*double(rlWeights[RL_V+j]);
  value+=(perspective==0?50:-50)*residual;
  vector<double> probabilities;double maximum=-1e99,sum=0;
  for(const auto &action:actions){double v=rlLogit(s.actor==0?h0:h1,action);probabilities.push_back(v);maximum=std::max(maximum,v);}
  for(double &v:probabilities){v=std::exp(std::max(-40.0,v-maximum));sum+=v;}
  for(double &v:probabilities)v/=sum;
  return probabilities;
}
