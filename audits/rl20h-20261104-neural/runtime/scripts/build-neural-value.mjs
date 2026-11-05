import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,mkdirSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const dir=resolve(process.argv[2]),mode=process.argv[3]??'candidate';mkdirSync(dir,{recursive:true});
const hash=x=>createHash('sha256').update(x).digest('hex');
let source=readFileSync(join(dir,'baseline-source.cpp'),'utf8');const manifest=JSON.parse(readFileSync(join(dir,'baseline-build.json'),'utf8'));assert.equal(hash(source),manifest.sourceSha256);
const begin=source.indexOf('double resourceValueAt('),end=source.indexOf('vector<Action> useful(',begin);assert.ok(begin>0&&end>begin);
const encoding=readFileSync(new URL('./value-neural-encoder.hpp',import.meta.url),'utf8');
let weights='';
if(mode==='extract')weights='std::array<float,LEARN_O> neuralPrediction(const State &,int){return {};}';
else{
const m=JSON.parse(readFileSync(join(dir,'model.json'),'utf8'));assert.deepEqual(m.architecture,[4096,16,7]);
const flat=a=>a.flat(Infinity).map(x=>{assert.ok(Number.isFinite(x));const s=Number(x).toPrecision(9);return s+(s.includes('.')||/[eE]/.test(s)?'f':'.0f');}).join(',');
weights=`static constexpr float NW1[LEARN_D][LEARN_H]={${m.w1.map(r=>"{"+flat(r)+"}").join(",")}};\nstatic constexpr float NB1[LEARN_H]={${flat(m.b1)}};\nstatic constexpr float NW2[LEARN_H][LEARN_O]={${m.w2.map(r=>"{"+flat(r)+"}").join(",")}};\nstatic constexpr float NB2[LEARN_O]={${flat(m.b2)}};\nstd::array<float,LEARN_O> neuralPrediction(const State &s,int index){\n auto enc=PublicFeatureEncoder(s,index);float h[LEARN_H];for(int j=0;j<LEARN_H;j++)h[j]=NB1[j];\n for(int i=0;i<LEARN_D;i++)if(enc.x[i]!=0)for(int j=0;j<LEARN_H;j++)h[j]+=enc.x[i]*NW1[i][j];\n std::array<float,LEARN_O> out{};for(int o=0;o<LEARN_O;o++){out[o]=NB2[o];for(int j=0;j<LEARN_H;j++)out[o]+=std::max(0.f,h[j])*NW2[j][o];out[o]*=50;}return out;\n}`;
}
const value=`\ndouble evaluate(const State &s,int index){if(s.phase==Over)return total(s,index);auto p=neuralPrediction(s,index);double result=0;for(float v:p)result+=v;return result;}\ndouble positionValue(const State &s,int index){return evaluate(s,index)-evaluate(s,1-index);}\ndouble value(const State &s,int index){return positionValue(s,index);}\n`;
source=source.slice(0,begin)+encoding+'\n'+weights+value+source.slice(end);
source=source.replace('op > 3','op > 5').replace('  } else if (op == 2) {',`  } else if (op == 4) {\n    put(LEARN_D);for(int p=0;p<2;p++){for(int v:score(s,p))put(v);auto e=PublicFeatureEncoder(s,p);for(float x:e.x)put(x);}\n  } else if(op==5){for(int p=0;p<2;p++){auto v=neuralPrediction(s,p);for(float x:v)put(x);put(evaluate(s,p));}} else if (op == 2) {`);
source=source.replace('value(next, index) - (depth + 1) * .002','value(next, index)');
assert.ok(!source.includes('effectValue(')&&!source.includes('resourceValueAt('),'No handcrafted evaluator in learned core');
const name=mode==='extract'?'extract-source':'candidate-source',target=join(dir,mode==='extract'?'extract.wasm':'after.wasm');writeFileSync(join(dir,name+'.cpp'),source);
const r=spawnSync(process.env.EMXX??'em++',[join(dir,name+'.cpp'),...manifest.flags,'-o',target],{stdio:'inherit',env:{...process.env,EM_CACHE:process.env.EM_CACHE??join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});assert.equal(r.status,0);
writeFileSync(join(dir,mode==='extract'?'extract-build.json':'wasm-build.json'),JSON.stringify({...manifest,source:join(dir,name+'.cpp'),target,sourceSha256:hash(source),wasmSha256:hash(readFileSync(target)),learnedOnly:true,architecture:[4096,16,7],featureHashing:'signed FNV semantic paths; collisions possible',featureVersion:2},null,2)+'\n');console.log(target);
