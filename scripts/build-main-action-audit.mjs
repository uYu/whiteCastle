// Diagnostic ABI for the exact production preference helper; no AI choose is invoked.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const root=resolve('outputs/main-action-tiebreak-20261116');mkdirSync(root,{recursive:true});
const parent=read('native/white_castle.cpp','utf8'),before=read(join(root,'baseline/white_castle.cpp'),'utf8');
const prefix=before.slice(0,before.indexOf('double resourceValueAt('));assert.equal(parent.slice(0,prefix.length),prefix,'Rules and scores remain byte-identical');
let source=parent.replace('op > 4 || difficulty','(op > 4 && op != 50) || difficulty');assert.notEqual(source,parent);
const marker='  } else {\n    int nodes = 0;\n    double start = wc_now();';assert.equal(source.split(marker).length,2);
source=source.replace(marker,`  } else if(op==50){
    if(ri>=ilen)return -3;const double margin=input[ri++];const int count=get();
    if(!std::isfinite(margin)||margin<0||margin>2||count<1||count>1000||s.phase!=Turn)return -3;
    const int actor=s.actor;const auto baseline=mainActionSignature(s,actor);
    vector<MainActionOption> options;vector<size_t> active;
    for(int i=0;i<count;i++){
      const int length=get();if(length<1||length>80)return -3;State end=s;bool known=true,mainAction=false;
      for(int j=0;j<length;j++){
        const Action a{get(),get(),get(),get(),get()};const auto acts=legal(end);if(invalid||std::find(acts.begin(),acts.end(),a)==acts.end())return -4;
        const uint32_t rng=end.rng;const std::array<size_t,2> sizes{end.decks[0].size(),end.decks[1].size()};
        end=advance(std::move(end),a);observePublicMainAction(baseline,end,actor,rng,sizes,known,mainAction);
      }
      if(!known||!turnDone(end,s)||!end.pending.empty())return -7;
      double score=positionValue(end,actor);if(end.phase==Over&&score==0)score=end.order[0]==actor?.25:-.25;
      options.push_back({score,mainAction,end.phase==Over});active.push_back(i);
    }
    if(invalid||ri!=ilen)return -3;size_t best=0;for(size_t i:active)if(options[i].score>options[best].score)best=i;
    const size_t preferred=preferMainAction(options,active,best,margin);put(1);put(best);put(preferred);put(options.size());
    for(const auto &o:options){put(o.score);put(o.mainAction);put(o.terminal);}
  } else {
    int nodes = 0;
    double start = wc_now();`);
const path=join(root,'diagnostic.cpp'),out=join(root,'diagnostic.wasm');write(path,source);
const flags=JSON.parse(read('native/wasm-build.json')).flags;
const b=spawnSync(process.env.EMXX??'em++',[path,...flags,'-o',out],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});if(b.error)throw b.error;assert.equal(b.status,0);
const sha=x=>createHash('sha256').update(x).digest('hex');write(join(root,'build.json'),JSON.stringify({sourceSha256:sha(parent),diagnosticSha256:sha(source),wasmSha256:sha(read(out)),parentSha256:sha(before),rulesAndScoresByteIdentical:true,tieMargin:.5,scope:'Final same-sample candidate choice only; no heuristic/rollout/candidate-generation change',flags},null,2));
console.log(out);
