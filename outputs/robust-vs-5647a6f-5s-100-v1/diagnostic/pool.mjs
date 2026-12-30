import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {Codec,encodeAction,instantiateCore} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';
const p=resolve('outputs/robust-vs-5647a6f-5s-100-v1'),dir=join(p,'diagnostic');
const file=f=>readFileSync(join(p,f)),read=f=>JSON.parse(file(f));
const sha=x=>createHash('sha256').update(x).digest('hex');
let src=file('after.cpp').toString();
assert.equal(sha(src),'e37f91c7af336dd058eeaebd07142b874d1eaa1356f2cfc7c39e3bfe90085605');
assert.equal(sha(file('after.wasm')),read('protocol.json').hashes.after);
function sub(a,b){assert.equal(src.split(a).length,2,a);src=src.replace(a,()=>b)}
src=src.replace(/#include <chrono>[\s\S]*?\n#endif/,'extern "C" double wc_now() { return 0.; }\n#endif');
sub('constexpr int CAP = 131072;',`static int screenCount, trainingCount, validationCount;
constexpr int CAP = 131072;`);
sub('      if (diceSearch && diagnostics.worlds >= 2) {',`      if (diagnostics.worlds>=screenCount)break;
      if (diceSearch && diagnostics.worlds >= 2) {`);
sub('    const double begin = wc_now();\n    const bool deep',`    if (counters[Train]>=trainingCount)break;
    const double begin = wc_now();
    const bool deep`);
sub('    const bool challenge = counters[Validate] % 2 == 1;',`    if (counters[Validate]>=validationCount)break;
    const bool challenge = counters[Validate] % 2 == 1;`);
sub('struct Observation : Sample {',`static int types[2]{}, nMain=0, mainFinals=0;
struct Initial { int stage; double rank; int n; bool mainAction; vector<Action> path; };
static vector<Initial> pool;
static double results[10]{};
int type(const State& source,const Trial& trial){
  if (trial.mainAction) return 1;
  State t=sampleHidden(source,trial.salt);
  bool gain=false;
  int a=source.actor;
  for(auto act:trial.plan.path){
    auto old=t.players[a].res;
    t=advance(std::move(t),act);
    for(int k=0;k<5;k++)gain|=t.players[a].res[k]>old[k];
  }
  auto& q=t.players[a];auto& b=source.players[a];
  if (gain&&q.card==b.card&&q.res[5]==b.res[5]&&q.influence==b.influence&&q.lantern.size()==b.lantern.size()&&source.favors==t.favors)return 2;
  return 3;
}
struct Observation : Sample {`);
sub('  Evidence paired;',`  Evidence paired, normal, other;
  types[0]=type(source,trials[incumbent]);types[1]=type(source,trials[candidates[challenger].id]);
  for(size_t i=0;i<trials.size();++i){
    const Trial& t=trials[i];
    int stage=0;
    for(auto &c:candidates)if(i==c.id)stage=1;
    if (i==incumbent)stage=2;
    if (i==candidates[challenger].id)stage=3;
    pool.push_back({stage,t.rank(),int(t.outcomes.size()),t.mainAction,t.plan.path});
  }
  nMain=std::count_if(trials.begin(),trials.end(),[](auto &t){return t.mainAction;});
  for(auto& c:candidates)mainFinals+=trials[c.id].mainAction;`);
sub('    paired.add(pair[1].margin-pair[0].margin);',`    paired.add(pair[1].margin-pair[0].margin);
    (challenge?other:normal).add(pair[1].margin-pair[0].margin);`);
sub('  selectedForecast=profiles[change ? 1 : 0].counts;',`  results[0]=normal.mean();results[1]=other.mean();results[2]=paired.mean();results[3]=paired.error();
  results[4]=profiles[0].downside();results[5]=profiles[1].downside();
  results[6]=profiles[0].sum/paired.n;results[7]=profiles[1].sum/paired.n;
  results[8]=race.gain;results[9]=trials[candidates[challenger].id].rank()-trials[incumbent].rank();
  selectedForecast=profiles[change ? 1 : 0].counts;`);
src='#define main archivedMain\n'+src+'\n#undef main\n'+file('diagnostic/pool.cpp').toString();
writeFileSync(join(dir,'all.cpp'),src);
const flags=['-std=c++20','-O3','-ffp-contract=off','-Wall','-Wextra','-Werror'];
if(process.platform==='darwin')flags.push('-isystem',join(execFileSync('xcrun',['--show-sdk-path'],{encoding:'utf8'}).trim(),'usr/include/c++/v1'));
execFileSync('c++',[...flags,'all.cpp','-o','all'],{cwd:dir,stdio:'inherit'});
const run=promisify(execFile);
const referee=await instantiateCore(file('after.wasm'));
const jobs=[];
for(let id=1;id<=100;++id){
 const g=read('games/game-'+id+'.json'),r=read(g.replayPath);
 const states=[newGame(r.config)];for(const a of r.actions)states.push(referee.advance(states.at(-1),a));
 assert.deepEqual(referee.scores(states.at(-1)),g.scores);
 for(const [j,m] of g.moves.filter(v=>v.version==='after').entries()){
  const d=g.decisions.find(x=>x.step===m.firstStep),h=d.diagnostics,t=h.triple;
  if(!t.validationBatches||!m.resource)continue;
  const v=new Codec(states[m.firstStep]).encode();
  jobs.push({id,ply:j+1,seat:m.seat,pure:m.resource,main:m.main,risk:t.riskAdjusted,changed:h.linkedChanged,
    input:[h.worlds,t.trainingBatches,t.validationBatches,v.length,...v].join(' ')+'\n',
    expected:[...Object.values(t),h.worlds,h.active,h.linkedChanged,h.replyBranches,h.followBranches,h.eliminated,h.candidates,h.linkedCandidates],
    forecasts:h.robustForecast,actual:r.actions.slice(m.firstStep,m.endStep).flatMap(encodeAction),nodes:d.nodes});
 }
}
console.log('Reconstructing',jobs.length);
let n=0,done=0;
async function worker(){
 while(n<jobs.length){
  const {input,expected,forecasts,actual,nodes,...data}=jobs[n++];
  const cmd=run(join(dir,'all'));cmd.child.stdin.end(input);
  const {stdout}=await cmd;const r=JSON.parse(stdout);
  const ok=JSON.stringify(r.diag)===JSON.stringify(expected)&&JSON.stringify(forecasts)===JSON.stringify(r.forecasts)&&JSON.stringify(actual)===JSON.stringify(r.chosen)&&r.nodes<=nodes;
  if(!ok)console.log('mismatch',data.id,data.ply);
  if(++done%15===0)console.log(done);
  writeFileSync(join(dir,'pool-'+data.id+'-'+data.ply+'.json'),JSON.stringify({...data,...r,ok}));
 }
}
await Promise.all(Array.from({length:7},worker));
