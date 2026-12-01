#include <cassert>
#define main whiteCastleProtocolMain
#include UCT_SOURCE
#undef main
int main() {
  UniformTree tree;
  tree.perspective = 0;
  UniformNode node{};
  node.actor = 0; node.visits = 20;
  for (double outcome : {2.0, 9.0}) {
    UniformEdge edge; edge.visits = 10; edge.sum = outcome * 10;
    node.edges.push_back(edge);
  }
  tree.nodes.push_back(node);
  assert(tree.select(0) == 1); // consecutive same-player choices maximize
  tree.nodes[0].actor = 1;
  assert(tree.select(0) == 0); // opponent minimizes root-player margin
  tree.nodes[0].edges[1].visits = 0;
  assert(tree.select(0) == 1); // cover every legal edge before revisiting
  tree.nodes[0].edges.resize(1);
  tree.nodes[0].edges[0].children.push_back({1, 1});
  tree.nodes[0].edges[0].chance = true;
  UniformNode terminal{}; terminal.solved = true; terminal.exact = 9;
  tree.nodes.push_back(terminal);
  tree.solve(0);
  assert(!tree.nodes[0].solved); // one sampled outcome is never a proof
  tree.nodes[0].edges[0].chance = false;
  tree.solve(0);
  assert(tree.nodes[0].solved && tree.nodes[0].exact == 9);
}
