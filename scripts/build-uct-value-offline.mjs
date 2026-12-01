// Feature extraction / offline inference only. No value call is added to UCT.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
const dir=resolve(process.argv[2]),modelPath=process.argv[3]?resolve(process.argv[3]):null;
assert.ok(dir&&!existsSync(join(dir,'manifest.json')),'Choose a fresh build directory');
const sha=x=>createHash('sha256').update(x).digest('hex');
const parentDir=resolve('outputs/uct-uniform-20261107/core');
const parent=JSON.parse(readFileSync(join(parentDir,'manifest.json'),'utf8'));
const original=readFileSync(join(parentDir,'uct-uniform.cpp'),'utf8');assert.equal(sha(original),parent.sourceSha256);
const archive=resolve('outputs/policy-overnight-20261105/checkpoints/generation-12694');
const encoderSource=readFileSync(join(archive,'policy-source.cpp'),'utf8');
assert.equal(sha(encoderSource),JSON.parse(readFileSync(join(archive,'wasm-build.json'),'utf8')).sourceSha256);
const a=encoderSource.indexOf('// Included only in isolated training cores.'),b=encoderSource.indexOf('vector<Action> useful(',a);
assert.ok(a>0&&b>a);const encoder=encoderSource.slice(a,b);
let source=original;
function replace(before,after){assert.equal(source.split(before).length,2,before);source=source.replace(before,after);}
replace(`bool canPlace(const State &s, int color, int side, int space) {
  if (space < 0 || space > 10)
    return false;
  Die d = getDie(s, color, side);`,`bool canPlace(const State &s, int color, const Die &d, int space) {
  if (space < 0 || space > 10) return false;`);
replace('int domainRow(int card, int color) {',`bool canPlace(const State &s, int color, int side, int space) {
  return canPlace(s, color, getDie(s, color, side), space);
}
int domainRow(int card, int color) {`);
replace('vector<int> visible(const State &s, int player, int color) {','int visibleCount(const State &s, int player, int color) {');
replace(`  return vector<int>(domain[color].begin(),
                     domain[color].begin() + std::min(n + 1, 6));`,`  return std::min(n + 1, 6);
}
vector<int> visible(const State &s, int player, int color) {
  return vector<int>(domain[color].begin(), domain[color].begin() + visibleCount(s,player,color));`);
let weights='double offlineFuture(const PublicFeatureEncoder &) { return 0; }';
let modelBytes=null;
if(modelPath){
 modelBytes=readFileSync(modelPath);const model=JSON.parse(modelBytes);
 assert.deepEqual(model.architecture,[4096,16,1]);assert.equal(model.featureVersion,3);
 assert.equal(model.objective,'antisymmetric-terminal-margin-residual-v1');assert.equal(model.scale,50);
 const vector=(row,n)=>{assert.equal(row.length,n);return row.map(x=>{assert.ok(Number.isFinite(x));return x.toExponential(8)+'f';}).join(',');};
 assert.equal(model.w1.length,4096);
 weights=`static constexpr float VW1[4096][16]={${model.w1.map(row=>'{'+vector(row,16)+'}').join(',')}};
static constexpr float VB1[16]={${vector(model.b1,16)}};
static constexpr float VW2[16]={${vector(model.w2,16)}};
double offlineFuture(const PublicFeatureEncoder &enc) {
  auto hidden=std::to_array(VB1);
  for(unsigned group=0;group<enc.touched.size();group++)
    for(uint64_t bits=enc.touched[group];bits;bits&=bits-1) {
      unsigned i=group*64+std::countr_zero(bits);
      if(enc.x[i]!=0) for(int j=0;j<16;j++) hidden[j]+=enc.x[i]*VW1[i][j];
    }
  double value=0;
  for(int j=0;j<16;j++) value+=double(std::tanh(hidden[j]))*VW2[j];
  return value;
}`;
}
replace('struct UniformEdge {',encoder+'\n'+weights+'\nstruct UniformEdge {');
replace('(op > 2 && op != 13)', '(op > 2 && op != 13 && op != 16 && op != 17)');
replace('  readGlobals();','  featureBoardReady=false;\n  readGlobals();');
replace('  } else if (op == 2) {',`  } else if (op == 16) {
    const PublicFeatureFacts facts(s);
    put(1); put(4096); put(3);
    for(int p=0;p<2;p++) {
      for(int n:facts.scores[p]) put(n);
      const PublicFeatureEncoder enc(s,p,facts);
      int count=0; for(float x:enc.x) count+=x!=0;
      put(count);
      for(int i=0;i<4096;i++) if(enc.x[i]!=0) {put(i);put(enc.x[i]);}
    }
  } else if (op == 17) {
    const PublicFeatureFacts facts(s);
    double current=total(s,0)-total(s,1), residual=0;
    if(s.phase!=Over) residual=50*(offlineFuture(PublicFeatureEncoder(s,0,facts))-offlineFuture(PublicFeatureEncoder(s,1,facts)));
    put(1);put(current);put(residual);put(current+residual);put(-current-residual);put(s.phase==Over?0:2);
  } else if (op == 2) {`);
assert.ok(!source.includes('resourceValueAt(')&&!source.includes('planTurn('));
// The entire UCT implementation is unchanged and never references the head.
const treeStart=original.indexOf('struct UniformEdge {'),treeEnd=original.indexOf('int count(int limit = 2048)',treeStart);
assert.ok(source.includes(original.slice(treeStart,treeEnd)));
mkdirSync(dir,{recursive:true});const path=join(dir,'uct-value-offline.cpp'),target=join(dir,'after.wasm');writeFileSync(path,source);
const env={...process.env,EM_CACHE:process.env.EM_CACHE??join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const result=spawnSync(process.env.EMXX??'em++',[path,...parent.flags,'-o',target],{env,stdio:'inherit'});
if(result.error)throw result.error;assert.equal(result.status,0);
writeFileSync(join(dir,'manifest.json'),JSON.stringify({schemaVersion:1,sourceSha256:sha(source),wasmSha256:sha(readFileSync(target)),
 parentUctSourceSha256:parent.sourceSha256,parentUctWasmSha256:parent.wasmSha256,productionSourceSha256:parent.parentSourceSha256,
 productionWasmSha256:parent.productionWasmSha256,encoderSha256:sha(encoder),featureVersion:3,architecture:[4096,16,1],
 modelSha256:modelBytes?sha(modelBytes):null,operations:{16:'C++ sparse public features and seven score components',17:'Offline symmetric margin inference'},
 formula:'V0=currentCppMargin+50*(f(public0)-f(public1)); V1=-V0; terminal uses exact C++ score',
 searchIntegration:'None; UCT code copied unchanged and does not call offlineFuture',flags:parent.flags},null,2)+'\n');
console.log(target);
