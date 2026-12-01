// Independent holdout worlds, shared by the incumbent and its challengers.
// Deltas are measured in final point margin from the searching seat.
struct PairedChoiceRow {
  int edge=-1,group=0,visits=0,samples=0;
  double treeMean=0,meanMargin=0,pairedDelta=0,m2=0,priorWeight=0,decisionDelta=0;
  bool exact=false;
  double exactMargin=0;
  void record(double margin,double delta) {
    ++samples;
    meanMargin+=(margin-meanMargin)/samples;
    const double step=delta-pairedDelta;
    pairedDelta+=step/samples;
    m2+=step*(delta-pairedDelta);
  }
  double standardError() const {
    return samples>1?std::sqrt(std::max(0.0,m2)/(samples*(samples-1.0))):0;
  }
  void compareWith(const PairedChoiceRow &anchor) {
    // UCT rollouts have adaptive, dependent sampling. Retain a sublinear,
    // bounded amount of that evidence instead of treating visits as iid data.
    priorWeight=std::min(12.0,std::sqrt(double(std::min(visits,anchor.visits))));
    const double priorDelta=treeMean-anchor.treeMean;
    decisionDelta=(priorWeight*priorDelta+samples*(pairedDelta-standardError()))/
                  (priorWeight+samples);
  }
};
struct PairedChoiceTrace {
  int original=-1,selected=-1,worlds=0,rollouts=0,interrupted=0;
  double elapsedMs=0;
  vector<PairedChoiceRow> rows;
};
static PairedChoiceTrace pairedChoice;

bool pairedChoiceReady(int root) {
  const auto &node=uniformTree.nodes[root];
  vector<bool> visited(node.firstActions.size());
  int eligible=0;
  for(const auto &edge:node.edges) {
    if(edge.visits)visited[edge.group]=true;
    if(edge.prepared&&edge.boundary&&edge.visits)++eligible;
  }
  return eligible>=2&&std::find(visited.begin(),visited.end(),false)==visited.end();
}

PairedChoiceRow pairedRow(const UniformNode &node,int id) {
  const auto &e=node.edges[id];
  PairedChoiceRow row;
  row.edge=id;row.group=e.group;row.visits=e.visits;
  row.treeMean=e.visits?e.sum/e.visits:0;
  return row;
}

vector<PairedChoiceRow> pairedShortlist(const UniformNode &node,int incumbent) {
  vector<int> ranked;
  for(int i=0;i<int(node.edges.size());++i) {
    const auto &e=node.edges[i];
    if(i!=incumbent&&e.prepared&&e.boundary&&e.visits)ranked.push_back(i);
  }
  double rootSum=0;
  for(const auto &e:node.edges)rootSum+=e.sum;
  const double rootMean=rootSum/std::max(1,node.visits-node.leafVisits);
  const auto quality=[&](int id) {
    const auto &e=node.edges[id];
    // Shrink small samples towards the root's average before ranking.
    return (e.sum+3*rootMean)/(e.visits+3);
  };
  std::stable_sort(ranked.begin(),ranked.end(),[&](int a,int b){return quality(a)>quality(b);});
  vector<PairedChoiceRow> rows;
  rows.push_back(pairedRow(node,incumbent));
  // Guarantee distinct first-action representatives before filling the other
  // seats with competitive continuations (including the incumbent's siblings).
  for(int id:ranked) {
    if(std::none_of(rows.begin(),rows.end(),[&](const auto &r){return r.group==node.edges[id].group;}))rows.push_back(pairedRow(node,id));
    if(rows.size()>=4)break;
  }
  for(int id:ranked) {
    if(std::none_of(rows.begin(),rows.end(),[&](const auto &r){return r.edge==id;}))rows.push_back(pairedRow(node,id));
    if(rows.size()>=8)break;
  }
  return rows;
}

bool pairedTerminal(const State &world,const UniformEdge &edge,PairedChoiceRow &row,
                    double deadline,int &transitions,double &outcome) {
  if(row.exact){outcome=row.exactMargin;return true;}
  State state=world;
  bool revealed=false;
  for(size_t j=0;j<edge.path.size();++j) {
    if(wc_now()>=deadline||publicHash(state)!=edge.keys[j])return false;
    auto next=advance(state,edge.path[j]);++transitions;
    revealed=macroChance(state,next);state=std::move(next);
    if(revealed||turnDone(state,world))break;
  }
  if(state.phase==Over&&!revealed) {
    row.exact=true;row.exactMargin=outcome=uniformTree.terminal(state);
    return true;
  }
  SearchBudget budget{transitions,2147483647,deadline};
  if(!rollout(state,budget,16)||state.phase!=Over||wc_now()>=deadline)return false;
  ++pairedChoice.rollouts;
  outcome=uniformTree.terminal(state);
  return true;
}

int pairedChoiceBest(const State &source,int root,int original,double deadline,int &transitions) {
  const double begin=wc_now();
  auto &trace=pairedChoice;
  trace.original=trace.selected=original;
  const auto &node=uniformTree.nodes[root];
  trace.rows=pairedShortlist(node,original);
  if(trace.rows.size()<2)return original;
  for(uint32_t world=1;wc_now()<deadline;++world) {
    // Every compared path gets exactly the same unseen deck permutation and RNG.
    const State sampled=sampleHidden(source,0x40f71a23u ^ (world*0x9e3779b9u));
    auto &anchor=trace.rows.front();
    double reference=0;
    if(!pairedTerminal(sampled,node.edges[original],anchor,deadline,transitions,reference)) {
      ++trace.interrupted;break;
    }
    ++trace.worlds;anchor.record(reference,0);
    bool completed=true;
    for(size_t offset=0;offset+1<trace.rows.size();++offset) {
      // Rotate the first challenger so the final partial world cannot always
      // favor the first shortlist position. Commit only matched pairs.
      const size_t i=1+(world-1+offset)%(trace.rows.size()-1);
      auto &row=trace.rows[i];
      if(anchor.exact&&row.exact&&row.samples)continue;
      double margin=0;
      if(!pairedTerminal(sampled,node.edges[row.edge],row,deadline,transitions,margin)) {
        completed=false;break;
      }
      row.record(margin,margin-reference);
    }
    if(!completed){++trace.interrupted;break;}
    if(std::all_of(trace.rows.begin(),trace.rows.end(),[](const auto &r){return r.exact;})) {
      // Known scores need no repeat samples. Spend the balance on root paths
      // outside the shortlist, including wrappers not visited during UCT.
      const auto previous=trace.rows.size();
      for(int i=0;i<int(node.edges.size())&&wc_now()<deadline;++i) {
        if(std::any_of(trace.rows.begin(),trace.rows.end(),[&](const auto &r){return r.edge==i;}))continue;
        if(!node.edges[i].prepared)uniformTree.prepare(root,i,sampled,deadline,transitions);
        if(node.edges[i].prepared)trace.rows.push_back(pairedRow(node,i));
        if(trace.rows.size()==previous+8)break;
      }
      if(trace.rows.size()==previous)break;
    }
  }
  const auto &anchor=trace.rows.front();
  double bestGain=0;
  for(size_t i=1;i<trace.rows.size();++i) {
    auto &row=trace.rows[i];
    if(!row.samples)continue;
    row.compareWith(anchor);
    const bool exactPair=anchor.exact&&row.exact;
    if(exactPair)row.decisionDelta=row.exactMargin-anchor.exactMargin;
    // A very short or unlucky holdout must leave the tree winner in place.
    if((exactPair||row.samples>=3)&&row.decisionDelta>bestGain) {
      bestGain=row.decisionDelta;trace.selected=row.edge;
    }
  }
  trace.elapsedMs=wc_now()-begin;
  return trace.selected;
}

void writePairedChoiceTrace() {
  const auto &t=pairedChoice;
  put(1);put(t.original);put(t.selected);put(t.worlds);put(t.rollouts);put(t.interrupted);put(t.elapsedMs);
  put(t.rows.size());
  for(const auto &r:t.rows) {
    put(r.edge);put(r.group);put(r.visits);put(r.treeMean);put(r.samples);put(r.meanMargin);
    put(r.pairedDelta);put(r.standardError());put(r.priorWeight);put(r.decisionDelta);put(r.exact);
  }
  writeContinuationProposals();
}
