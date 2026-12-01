import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const pooled=process.argv.includes('--pooled');
const parent=resolve('outputs/mcts-draft-r1-vs-r2-20261113-10s/'+(pooled?'performance/pooled':'match'));
const cores=pooled?parent:join(parent,'cores');
const root=resolve(process.argv[2]??'outputs/mcts-draft-r1-vs-r2-20261113-10s/performance');
assert.ok(!existsSync(join(root,'build.json')),'Preserve existing profiling evidence');mkdirSync(root,{recursive:true});
const protocol=JSON.parse(readFileSync(join(parent,pooled?'build.json':'protocol.json'),'utf8'));
const hash=x=>createHash('sha256').update(x).digest('hex');
function code(bytes){let i=8;const uleb=()=>{let n=0,b,shift=0;do{b=bytes[i++];n|=(b&127)<<shift;shift+=7;}while(b&128);return n;};while(i<bytes.length){const id=bytes[i++],length=uleb(),start=i;i+=length;if(id===10)return bytes.subarray(start,i);}throw Error('Missing code section');}
const builds=[];
for(const b of protocol.builds){
 const source=join(cores,b.name+'.cpp'),target=join(root,b.name+'.wasm');
 assert.equal(hash(readFileSync(source)),b.sourceSha256);
 const result=spawnSync(process.env.EMXX??'em++',[source,...b.flags,'--profiling-funcs','-o',target],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
 if(result.error)throw result.error;assert.equal(result.status,0);
 const before=readFileSync(join(cores,b.name+'.wasm')),after=readFileSync(target);
 assert.deepEqual(code(after),code(before),'Profiling names must not change executable Wasm instructions');
 builds.push({name:b.name,draftEndRound:b.draftEndRound,parentWasmSha256:b.wasmSha256,wasmSha256:hash(after),executableCodeSectionIdentical:true});
}
writeFileSync(join(root,'build.json'),JSON.stringify({scope:'Named Wasm CPU sampling only; frozen C++ source and executable instructions unchanged',builds},null,2));console.log(root);
