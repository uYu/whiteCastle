// Read the tree created with the archived number of completed simulations.
// At a reveal follow only the child matching the actual replay observation.
void writeAuditTree(const State &state,const State &start,int nodeId) {
  const auto &node=uniformTree.nodes[nodeId];
  put(node.edges.size());
  for(const auto &e:node.edges) {
    put(e.group);put(e.visits);put(e.sum);put(e.prepared);put(e.boundary);
    put(e.path.size());
    for(const auto &a:e.path)writeAction(a);
    int observation=-1;
    State after=state;
    if(e.prepared) {
      for(const auto &a:e.path) {
        const auto legalHere=legal(after);
        if(std::find(legalHere.begin(),legalHere.end(),a)==legalHere.end()){
          invalid=true;return;
        }
        after=advance(std::move(after),a);
      }
      const uint64_t actualKey=publicHash(after);
      for(const auto &child:e.children)
        if(child.first==actualKey){observation=child.second;break;}
    }
    put(observation<0?0:uniformTree.nodes[observation].visits);
    const bool descend=observation>=0&&!turnDone(after,start);
    put(descend);
    if(descend)writeAuditTree(after,start,observation);
  }
}
