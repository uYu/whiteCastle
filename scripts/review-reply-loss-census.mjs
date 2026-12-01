import {execFileSync,spawn} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {Codec,instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
const archive=resolve('outputs/mcts-reply-ab-v1'),screen=resolve('outputs/mcts-reply-loss-review-v1/screen'),out=join(screen,'census');
mkdirSync(out,{recursive:true});
const binary=join(mkdtempSync(join(tmpdir(),'wc-loss-census-')),'census');
execFileSync(process.env.CXX??'c++',['-std=c++20','-O3','scripts/reply-loss-census.cpp','-o',binary]);
const limit=Number(process.argv[2]??1300000);
const read=f=>JSON.parse(readFileSync(f)),rules=await instantiateCore(readFileSync(join(archive,'rules.wasm'))),queue=[];
for(const c of read(join(screen,'coverage.json'))){
  const path=join(out,'case-'+c.game+'-'+c.step+'.json');if(existsSync(path)){const old=read(path);if(old.exhaustive||old.visited>limit)continue;}
  queue.push(async()=>{
    const replay=read(join(archive,'replays','game-'+c.game+'.json'));
    const r=replay.actions.slice(0,c.step).reduce((s,a)=>rules.advance(s,a),newGame(replay.config)),input=new Codec(r).encode();
    const cp=spawn(binary,[String(limit)],{stdio:['pipe','pipe','inherit']});let buf='';cp.stdout.setEncoding('utf8');cp.stdout.on('data',s=>buf+=s);
    cp.stdin.end(input.length+'\n'+input.join(' ')+'\n');const [code]=await once(cp,'exit');if(code!==0)throw Error('census '+code);
    const [distinctEndpoints,uniqueIntermediate,visited,capped]=buf.trim().split(' ').map(Number);
    writeFileSync(path,JSON.stringify({game:c.game,step:c.step,distinctEndpoints,uniqueIntermediate,visited,
      exhaustive:!capped,fastEndpoints:c.exactEndpointsFast,wideEndpoints:c.exactEndpointsWide})+'\n');
    console.log(c.game,c.step,distinctEndpoints,capped?'lower bound':'exact');
  });
}
async function lane(){while(queue.length)await queue.shift()();}
await Promise.all(limit<=1300000?[lane(),lane()]:[lane()]);
