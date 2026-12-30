import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {applyRouteCoverage} from './route-coverage.mjs';

const read=f=>readFileSync(f,'utf8');
const sha=v=>createHash('sha256').update(v).digest('hex');
const base=JSON.parse(read('native/baselines/current.json'));
const parent=read(base.fromFirstDie.source);
assert.equal(sha(parent),base.fromFirstDie.sourceSha256);
assert.equal(base.id,'opening-pick-adaptive-v1');
const gardenOnly=process.argv[2]==='--garden';
const dir=resolve(process.argv[gardenOnly?3:2]||(gardenOnly?'outputs/garden-engine-v1':'outputs/route-engine-v1'));
const save=(file,data)=>writeFileSync(join(dir,file),data,{flag:'wx'});
const flags=JSON.parse(read(base.build)).die;
const sourceHeader=read('scripts/route-value.hpp');
const bridge=sourceHeader.indexOf('// Prior for the bridge');
assert(bridge>0);
const header=gardenOnly ? 'namespace routeEval {\n'+sourceHeader.slice(bridge) : sourceHeader;
let code=gardenOnly ? parent : applyRouteCoverage(parent);
function edit(a,b) {
  assert.equal(code.split(a).length,2,a);
  code=code.replace(a,()=>b);
}
function section(begin,end,replace){
  const i=code.indexOf(begin), j=code.indexOf(end,i);
  assert(i>=0 && j>i,begin);
  edit(code.slice(i,j),replace);
}
const anchor='double effectValue(const State &s, const Effect &e, const Player &p,';
edit(anchor,header+'\n'+anchor);
edit(`        v = std::max(v, g.points - g.cost * .8 + val(g.effect) +
                            (3 - s.round) * .5);`,`        v = std::max(v, g.points - g.cost * .8 +
                         val(g.effect) * (1. + .5 * routeEval::repeats(s,g)));`);
edit('branch(g.effect,g.points-g.cost*.8+(3-s.round)*.5);','branch(g.effect,g.points-g.cost*.8);');
edit('income.add(s,p,e,(3 - s.round) * .55);','income.add(s,p,e,routeEval::repeats(s,gardens[i]));');

if (gardenOnly) {
  const search='double evaluate(const State &s, int index)';
  assert(code.includes(search));
  assert.equal(code.slice(code.indexOf(search)),parent.slice(parent.indexOf(search)));
  assert(!/Pairing|pendingStrength|routeStep/.test(code));
} else {
  section('    return (gate && p.court.size()','  }\n  case Gardener:',`    const bool canGate = gate && p.court.size() < 5 && p.res[3] >= 2;
    double v = canGate ? 1.8 : 0.;
    if (climb && p.res[2] >= 2) {
      bool first = canGate, higher = false;
      for (const auto &c:p.court) {
        first |= c.floor==0;
        higher |= c.floor>0 && c.floor<3;
      }
      if (first || higher) v += 5.;
      if (first) {
        // First entry adds all existing yard points. Going higher does not.
        for (int w:p.warrior) v += yards[w].value;
      }
    }
    return v;
`);
  edit(`    int inside = 0;
    for (const auto &c : p.court)
      inside += c.floor > 0;`,`    const double inside = routeEval::pendingStrength(s,p);`);
  edit('y.value * std::max(1, inside)','y.value * inside');
  edit(`        int inside=0;
        for (const auto &c:p.court) inside += c.floor>0;`,
     '        const double inside = routeEval::pendingStrength(s,p);');
  edit('y.value*std::max(1,inside)','y.value*inside');
  edit('  double investment = p.warrior.size() * (3 - s.round) * .55;',
     '  double investment = routeEval::Pairing(p,remaining).premium();');
}
assert(code.includes('const double totalBudget = difficulty == 2 ? 8000 : 5000;'));
assert.equal(code.slice(0,code.indexOf(header)),parent.slice(0,parent.indexOf(anchor)));
mkdirSync(dir,{recursive:false});
save('die.cpp',code);
const env={...process.env,EM_CACHE:process.env.EM_CACHE||join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
execFileSync(process.env.EMXX||'em++',['die.cpp',...flags,'-o','die.wasm'],{cwd:dir,env,stdio:'inherit'});
const sourceSha256=sha(code), wasmSha256=sha(readFileSync(join(dir,'die.wasm')));
assert.notEqual(wasmSha256,base.fromFirstDie.wasmSha256);
const meta={base:base.id,parent:base.fromFirstDie,sourceSha256,wasmSha256,flags,gardenOnly,
  components:['scripts/build-route-engine.mjs','scripts/route-value.hpp',...(gardenOnly?[]:['scripts/route-coverage.mjs'])].map(path=>({path,sha256:sha(readFileSync(path))}))};
save('build.json',JSON.stringify(meta,null,2)+'\n');
console.log(dir,sourceSha256,wasmSha256);
