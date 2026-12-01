import assert from 'node:assert/strict';

export const oldStockReturn=`  return total(s, index) + std::min(1.0, remaining / 3.0) *
                               (resources * .72 + std::min(p.res[3], 12) * .4 +
                                std::min(p.res[4], 4) * .55 + investment +
                                lantern * remaining * .38 + garden);`;
export const newStockReturn=`  // Retaining stock and spending it are alternative uses of the same tokens.
  // Preserve exact terminal scoring; replace only the additive stock premium.
  const auto scored = score(s, index);
  double current = 0;
  for (int n : scored) current += n;
  const double discount = std::clamp(remaining / 3.0, 0.0, 1.0);
  const double use = resources * .72 + std::min(p.res[3], 12) * .4 +
                     std::min(p.res[4], 4) * .55;
  const double retained = scored[1] + scored[2];
  return current + std::max(0.0, discount * use - retained) +
         discount * (investment + lantern * remaining * .38 + garden);`;

export function patchStockValue(original,{diagnostics=false}={}){
 const count=original.split(oldStockReturn).length-1;
 assert.ok(count===1||count===2,'Expected default evaluator or optimized evaluator plus reference');
 let source=original.replaceAll(oldStockReturn,newStockReturn);
 if(diagnostics){
  const marker='double evaluate(const State &s, int index) {';
  const begin=original.indexOf(marker);assert.ok(begin>0);
  let end=begin+marker.length,depth=1;
  for(;depth&&end<original.length;end++){if(original[end]==='{')depth++;else if(original[end]==='}')depth--;}
  assert.equal(depth,0);
  const reference=original.slice(begin,end).replace(marker,'double stockValueOriginalEvaluate(const State &s, int index) {');
  // Add the independent old formula only in the global scope, before the ABI.
  const where='extern "C" {\nint abi_version()';assert.equal(source.split(where).length,2);
  source=source.replace(where,reference+'\n'+where);
  if(source.includes('op > 4 || difficulty'))source=source.replace('op > 4 || difficulty','(op > 4 && op != 28) || difficulty');
  else {assert.ok(source.includes('op != 19 && op != 20)'));source=source.replace('op != 19 && op != 20)','op != 19 && op != 20 && op != 28)');}
  const branch='  } else if (op == 2) {';assert.equal(source.split(branch).length,2);
  source=source.replace(branch,`  } else if (op == 28) {
    put(1);for(int p=0;p<2;p++){
      put(evaluate(s,p));put(stockValueOriginalEvaluate(s,p));
      for(int v:score(s,p))put(v);
    }
`+branch);
 }
 assert.equal(source.slice(0,source.indexOf('double resourceValueAt(')),original.slice(0,original.indexOf('double resourceValueAt(')),'Rules and scoring must remain byte identical');
 return source;
}
