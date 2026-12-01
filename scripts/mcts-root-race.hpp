// Included within ReplySearch. Each challenger is evaluated against the same
// reference on a fresh, common hidden world. The reference fixes the origin
// of the relative scores even when the leading challenger changes.
struct Difference {
  int pairs=0;
  double mean=0, m2=0;
  void add(double delta) {
    ++pairs;
    const double residual=delta-mean;
    mean+=residual/pairs;
    m2+=residual*(delta-mean);
  }
  double error() const {
    // Two prior observations keep a single tied sample from claiming certainty.
    return std::sqrt((m2+2*64.)/((pairs+2.)*(pairs+2.)));
  }
};
int raceRoot=-1, reference=-1, racingPairs=0;
vector<Difference> differences;

bool directTerminal(int id,int edge) const {
  const auto &e=uniformTree.nodes[id].edges[edge];
  if(!e.visits||e.chance)return false;
  const auto &b=graph[id].branches[edge];
  return b.outcomes.size()==1&&uniformTree.nodes[b.outcomes.front().child].solved;
}

double relativeValue(int id,int edge) const {
  const double prior=branchValue(id,edge)-branchValue(id,reference);
  if(edge==reference||directTerminal(id,edge))return prior;
  const auto &d=differences[edge];
  // The graph backup includes exploratory replies. Give it bounded weight
  // as matched terminal comparisons from the actual acting policies accrue.
  return (3.*prior+d.pairs*d.mean)/(3.+d.pairs);
}

double decisionValue(int id,int edge) const {
  if(id!=raceRoot||!racingPairs||edge>=int(differences.size()))return branchValue(id,edge);
  if(edge==reference||directTerminal(id,edge))return branchValue(id,edge);
  return branchValue(id,reference)+relativeValue(id,edge)-.5*differences[edge].error();
}

bool firstsCovered(int id) const {
  const auto &n=uniformTree.nodes[id];
  vector<bool> seen(n.firstActions.size());
  for(const auto &e:n.edges)if(e.visits)seen[e.group]=true;
  return std::find(seen.begin(),seen.end(),false)==seen.end();
}

int challenger(int id) {
  const auto &n=uniformTree.nodes[id];
  differences.resize(n.edges.size());
  const double multiplier=std::sqrt(2.*std::log(2.+racingPairs));
  int best=-1;
  double upper=-1e100;
  for(int i=0;i<int(n.edges.size());i++) {
    const auto &e=n.edges[i];
    if(i==reference||!e.visits||!e.prepared)continue;
    if(directTerminal(id,i)&&directTerminal(id,reference))continue;
    const double bound=relativeValue(id,i)+multiplier*differences[i].error();
    if(bound>upper){upper=bound;best=i;}
  }
  return best;
}
