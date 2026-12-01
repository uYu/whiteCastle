import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
const root=resolve(process.argv[2]),resume=process.argv.includes('--resume');
function run(args){return new Promise((done,reject)=>{const child=spawn(process.execPath,args,{stdio:'inherit'});child.once('error',reject);child.once('exit',(code,signal)=>done({code,signal}));});}
const result=await run(['scripts/run-draft-horizon-suite.mjs',root,...(resume?['--resume']:[])]);
console.log(JSON.stringify({suiteExit:result}));
// A reporting failure cannot invalidate already archived games.
try{console.log(JSON.stringify({reportExit:await run(['--experimental-strip-types','scripts/report-optimized-match.ts',root])}));}
catch(error){console.error('Report failed; match archive preserved: '+String(error));}
process.exitCode=result.code??1;
