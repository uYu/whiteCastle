// Prepare by default. --start explicitly launches the resumable 20h allocation.
import {existsSync, mkdirSync, openSync, closeSync, symlinkSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
const root=resolve('outputs/douzero-board-20261108');
if(process.argv.includes('--start')&&process.argv.includes('--smoke'))throw Error('--start and --smoke are mutually exclusive');
const python='/private/tmp/whitecastle-douzero-runtime/bin/python';
if(!existsSync(python)){
 const v=spawnSync('/opt/miniconda3/envs/azul/bin/python',['-m','venv','--system-site-packages','/private/tmp/whitecastle-douzero-runtime'],{stdio:'inherit'});if(v.status!==0)process.exit(v.status??1);
 const p=spawnSync(python,['-m','pip','install','--index-url','https://pypi.org/simple','swanlab==0.10.4'],{stdio:'inherit'});if(p.status!==0)process.exit(p.status??1);
}
mkdirSync(root,{recursive:true});
if(!existsSync(resolve(root,'core/manifest.json'))){const result=spawnSync('node',['scripts/build-douzero-core.mjs',root],{stdio:'inherit'});if(result.status!==0)process.exit(result.status??1);}
let destination=root;
if(process.argv.includes('--smoke')){destination=resolve(root,'validation');mkdirSync(destination,{recursive:true});if(!existsSync(resolve(destination,'core')))symlinkSync('../core',resolve(destination,'core'));}
const args=['scripts/run-douzero-board.py','--directory',destination];
if(process.argv.includes('--smoke'))args.push('--smoke');
else if(!process.argv.includes('--start'))args.push('--prepare');
else args.push('--hours','20');
if(process.argv.includes('--offline'))args.push('--offline');
if(!process.argv.includes('--start')){const r=spawnSync(python,args,{stdio:'inherit'});process.exit(r.status??1);}
if(existsSync(resolve(root,'STOP')))throw Error('STOP file exists; remove it deliberately before resuming.');
const preflight=spawnSync(python,['scripts/run-douzero-board.py','--directory',root,'--prepare'],{stdio:'inherit'});if(preflight.status!==0)process.exit(preflight.status??1);
const fd=openSync(resolve(root,'runtime-errors.log'),'a',0o600);
const child=spawn(python,args,{detached:true,stdio:['ignore','ignore',fd],cwd:process.cwd()});
child.unref();closeSync(fd);
console.log(JSON.stringify({pid:child.pid,report:resolve(root,'index.html'),resume:'same command; cumulative active budget20h'}));
