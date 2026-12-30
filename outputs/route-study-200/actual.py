from pathlib import Path
s=Path('probe.cpp').read_text()
s=s[:s.index('static void test(')]+'''
static void original(const State&base,const Path&played,int l,int h){
 Path p;State n=base;
 for(int j=l;j<h;j++){
   p.push_back(played.at(j));n=checked(n,p.back());
   if(turnDone(n,base)||n.rng!=base.rng||n.decks[0].size()!=base.decks[0].size()||n.decks[1].size()!=base.decks[1].size())break;
 }
 int k=mask(base,n,seat);
 for(int w=10;w<16;w++)for(int width:{8,16})
    play(sampleHidden(base,salt(w)),p,w,width,k,0);
}
'''+s[s.index('int main('):]
s=s.replace('for(auto a:path())','const auto played=path();for(auto a:played)').replace('if(argc==2)test(a);','if(argc==2)original(a,played,l,h);')
Path('original.cpp').write_text(s)
