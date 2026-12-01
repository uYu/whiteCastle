// Experimental final comparison of complete macro paths using true terminal
// score differences and common hidden worlds. No rule or valuation changes.
struct TerminalReviewRow {
  int edge=0;
  double sum=0;
  std::array<double,14> scores{};
};
struct TerminalReviewTrace {
  int root=-1,worlds=0,rollouts=0,interrupted=0,original=-1,selected=-1;
  double elapsed=0;
  vector<TerminalReviewRow> rows;
};
static TerminalReviewTrace terminalReviewTrace;

int terminalReviewBest(const State &source,int root,int original,
                       double deadline,int &transitions) {
  const double begin=wc_now();
  auto &trace=terminalReviewTrace;
  trace.root=root;trace.original=original;trace.selected=original;
  const auto &edges=uniformTree.nodes[root].edges;
  vector<int> ranked;
  for(int i=0;i<int(edges.size());i++)
    if(edges[i].prepared&&edges[i].visits>0)ranked.push_back(i);
  std::stable_sort(ranked.begin(),ranked.end(),[&](int a,int b){
    if(edges[a].visits!=edges[b].visits)return edges[a].visits>edges[b].visits;
    return edges[a].sum/edges[a].visits>edges[b].sum/edges[b].visits;
  });
  // Reserve half the shortlist for different first actions; use the remaining
  // slots for alternative resource/payment/reward continuations of any root.
  vector<int> selected,groups;
  for(int i:ranked) {
    if(std::find(groups.begin(),groups.end(),edges[i].group)!=groups.end())continue;
    selected.push_back(i);groups.push_back(edges[i].group);
    if(selected.size()>=6)break;
  }
  for(int i:ranked) {
    if(selected.size()>=12)break;
    if(std::find(selected.begin(),selected.end(),i)==selected.end())selected.push_back(i);
  }
  for(int i:selected)trace.rows.push_back({i,0,{}});
  if(trace.rows.size()<2){trace.elapsed=wc_now()-begin;return original;}
  for(uint32_t world=1;wc_now()<deadline;world++) {
    const uint32_t salt=world*0x9e3779b9u;
    vector<double> outcomes;
    vector<std::array<double,14>> scoreBatch;
    bool complete=true;
    for(const auto &row:trace.rows) {
      if(wc_now()>=deadline){complete=false;break;}
      State state=sampleHidden(source,salt);
      const auto &edge=edges[row.edge];
      for(size_t j=0;j<edge.path.size();j++) {
        if(wc_now()>=deadline){complete=false;break;}
        if(publicHash(state)!=edge.keys[j]){complete=false;break;}
        auto next=advance(state,edge.path[j]);transitions++;
        const bool chance=macroChance(state,next);state=std::move(next);
        if(chance||turnDone(state,source))break;
      }
      if(!complete)break;
      SearchBudget budget{transitions,2147483647,deadline};
      if(!rollout(state,budget,16,0)||state.phase!=Over){complete=false;break;}
      trace.rollouts++;
      outcomes.push_back(uniformTree.terminal(state));
      std::array<double,14> scores{};
      for(int p=0;p<2;p++){auto values=score(state,p);for(int i=0;i<7;i++)scores[p*7+i]=values[i];}
      scoreBatch.push_back(scores);
    }
    // Only a complete common-world batch may affect the final comparison.
    if(!complete){trace.interrupted++;break;}
    for(size_t i=0;i<trace.rows.size();i++) {
      trace.rows[i].sum+=outcomes[i];
      for(int j=0;j<14;j++)trace.rows[i].scores[j]+=scoreBatch[i][j];
    }
    trace.worlds++;
  }
  if(trace.worlds) {
    const TerminalReviewRow *best=&trace.rows[0];
    for(const auto &row:trace.rows)if(row.sum>best->sum)best=&row;
    trace.selected=best->edge;
  }
  trace.elapsed=wc_now()-begin;
  return trace.selected;
}
void writeTerminalReviewTrace() {
  const auto &trace=terminalReviewTrace;
  put(1);put(trace.worlds);put(trace.rollouts);put(trace.interrupted);
  put(trace.original);put(trace.selected);put(trace.elapsed);put(trace.rows.size());
  for(const auto &row:trace.rows) {
    const auto &e=uniformTree.nodes[trace.root].edges[row.edge];
    put(row.edge);put(e.visits);put(row.sum);put(e.path.size());for(const auto &a:e.path)writeAction(a);
    for(double v:row.scores)put(v);
  }
}
