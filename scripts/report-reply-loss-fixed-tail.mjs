import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import {newGame} from '../src/game/engine.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {Codec,encodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
const archive=resolve('outputs/mcts-reply-ab-v1'),screen=resolve('outputs/mcts-reply-loss-review-v1/screen'),dir=join(screen,'original-tail');
mkdirSync(join(dir,'replays'),{recursive:true});
const read=p=>JSON.parse(readFileSync(p)),sum=a=>a.reduce((a,b)=>a+b,0);
const ref=await instantiateCore(readFileSync(join(archive,'rules.wasm'))),report=[],rows=[];
const source=join(mkdtempSync(join(tmpdir(),'wc-frozen-lookup-')),'lookup');
execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/mcts-resource-alternatives.cpp','-o',source]);
const serial=p=>[p.length,...p.flatMap(encodeAction)].join(' ');
function snapshot(s){const {log,...state}=s;return state;}
for(const [id,step,index] of [[7,120,40],[6,126,235],[7,179,71]]){
  const tag='case-'+id+'-'+step,replay=read(join(archive,'replays','game-'+id+'.json')),m=read(join(archive,'games','game-'+id+'.json')).moves.find(m=>m.firstStep===step);
  const filter=read(join(dir,tag+'.json')),src=read(join(screen,tag+'.json')),path=src.fastCandidates.find(x=>x.index===index).path;
  const root=replay.actions.slice(0,step).reduce((s,a)=>ref.advance(s,a),newGame(replay.config)),tail=replay.actions.slice(m.endStep);
  const records=gunzipSync(readFileSync(join(dir,filter.allLegalScores))).toString().trim().split('\n').map(JSON.parse);
  const r=records.find(x=>x.index===index&&x.source==='screen');assert(r);
  const candidate={game:id,step,seat:m.seat,alternativeIndex:index,arms:[]};
  const save=(label,branch,next,expected)=>{
    let s=root;const actions=[...branch,...next];
    const labels=[];
    for(const [i,a] of actions.entries()){
      assert(ref.actions(s).some(v=>JSON.stringify(v)===JSON.stringify(a)));
      labels.push(formatAction(s,a).label);s=ref.advance(s,a);
    }
    assert.equal(s.phase,'over');assert.deepEqual(ref.scores(s),expected);
    const file='replays/'+tag+'-'+label+'.json';
    writeFileSync(join(dir,file),JSON.stringify({...replay,actions:[...replay.actions.slice(0,step),...actions]})+'\n');
    const totals=expected.map(sum),margin=totals[m.seat]-totals[1-m.seat],winner=totals[0]===totals[1]?s.order[0]:Number(totals[1]>totals[0]);
    const result={label,scores:expected,totals,margin,winner,replay:file,pathLabels:labels.slice(0,branch.length),tailLabels:labels.slice(branch.length)};
    candidate.arms.push(result);
    for(const [seat,x] of expected.entries())rows.push([id,step,label,seat===m.seat?'行动方':'对手',...x,totals[seat],margin,file]);
    return result;
  };
  const history=save('recorded',src.actual.path,tail,filter.historical.scores);
  const hypothetical=save('same-tail',path,tail,r.scores);
  candidate.tailLabelsIdentical=JSON.stringify(history.tailLabels)===JSON.stringify(hypothetical.tailLabels);
  assert(candidate.tailLabelsIdentical);
  if(id===7&&step===179){
    const d=read(join(screen,'two-die',tag+'.json')),encoded=new Codec(root).encode();
    const input=[encoded.length,encoded.join(' '),'0','1',serial(path)].join('\n')+'\n';
    const endid=Number(execFileSync(source,['--lookup'],{input,encoding:'utf8'}).trim());
    const replies=gunzipSync(readFileSync(join(screen,'two-die',d.otherBounds))).toString().trim().split('\n').map(JSON.parse);
    const defense=replies.find(x=>x.index===endid);
    assert.deepEqual(snapshot(path.reduce((s,a)=>ref.advance(s,a),root)),snapshot(defense.path.reduce((s,a)=>ref.advance(s,a),root)));
    candidate.defenseStatus=defense.status;
    save('legal-defense',path,defense.reply,defense.scores);
  }
  for(const arm of candidate.arms)delete arm.tailLabels;
  report.push(candidate);
}
const covered=read(join(dir,'summary.json')),verifiedForks=[];
for(const [id,step] of [[9,155],[9,64],[9,92],[9,41],[9,118],[1,65],[1,108],[5,88],[5,136]]){
 const f=read(join(dir,'full-forks','case-'+id+'-'+step+'.json'));verifiedForks.push({game:id,step,...f.summary});
}
writeFileSync(join(dir,'frozen-tail-report.json'),JSON.stringify({definition:'Hold the original remaining atomic choices, acting seat, phase, turn and round fixed. No opponent optimizes against the observed move change. For the three displayed examples every later human-readable action label is also identical. A legal defending reply need not be the worst one.',
  surveyed:covered.length,positionsWithImprovement:covered.filter(x=>x.above).length,examples:report,additionalExhaustive:verifiedForks},null,2)+'\n');
const header=['原局','起始步 (0起)','分支','计分方','家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁','总分','行动方净分','重放'];
writeFileSync(join(dir,'example-scores.csv'),'\uFEFF'+[header,...rows].map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
console.log(report.map(x=>[x.game,x.step,x.tailLabelsIdentical,x.arms.map(a=>[a.label,a.margin,a.totals])]));
