import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const parentDir=resolve('outputs/mcts-reuse-ab-20261121');
const dir=resolve(process.argv[2]??'outputs/mcts-reply-ab-v1');
const sha=data=>createHash('sha256').update(data).digest('hex');
const parent=JSON.parse(readFileSync(join(parentDir,'mcts-build.json'),'utf8'));
assert(!existsSync(join(dir,'protocol.json')),'A recorded match already uses this core');
mkdirSync(dir,{recursive:true});
assert.equal(sha(readFileSync('native/white_castle.cpp')),parent.rulesSourceSha256);
const builds={};
for(const stage of ['opening','macro']) {
  const input=stage+'-after', meta=parent.builds[input];
  const cpp=readFileSync(join(parentDir,input+'.cpp'),'utf8');
  const wasm=readFileSync(join(parentDir,input+'.wasm'));
  assert.equal(sha(cpp),meta.sourceSha256);assert.equal(sha(wasm),meta.wasmSha256);
  for(const side of ['before','after']) {
    const stem=stage+'-'+side,cppFile=join(dir,stem+'.cpp'),wasmFile=join(dir,stem+'.wasm');
    if(stage==='macro' && side==='after') {
      let source=cpp;
      const replace=(from,to)=>{
        assert.equal(source.split(from).length,2,from);
        source=source.replace(from,()=>to);
      };
      const header=name=>readFileSync(new URL(name,import.meta.url),'utf8').replace(/^#pragma once\s*/,'');
      replace('struct UniformCache {',header('reply-public-rollout.hpp')+'\n'+header('mcts-reply-graph.hpp')+'\nstruct UniformCache {');
      replace('uniformTrace={};legacyMctsTrace={};','replySearch.startCall();uniformTrace={};legacyMctsTrace={};');
      replace('if(!same){uniformTree=UniformTree{};','if(!same){replySearch=ReplySearch{};uniformTree=UniformTree{};');
      replace('uniformTree.endRound=realSearchEndRound(source,uniformCache.diceStarted);','uniformTree.endRound=0;');
      replace('auto found=uniformTree.observed.find(key);\n  const int root=found==uniformTree.observed.end()?uniformTree.add(source,transitions):found->second;',
        'const int root=replySearch.locate(source,transitions);');
      const start=source.indexOf('  struct Step{int parent,edge,child;};');
      const end=source.indexOf('  uniformTrace.newNodes=',start);
      assert.ok(start>=0 && end>start && source.slice(start,end).includes('uniformTree.select(current)'));
      source=source.slice(0,start)+'  replySearch.search(source,root,deadline,transitions);\n'+source.slice(end);
      replace('uniformTree.nodes[root].edges[uniformTree.best(root)]','uniformTree.nodes[root].edges[replySearch.choose(root,false)]');
      replace('op != 20) || difficulty','op != 20 && op != 22) || difficulty');
      replace('} else if(op==20){','} else if(op==22){writeReplyTrace();\n  } else if(op==20){');
      writeFileSync(cppFile,source);
      const cmd=spawnSync(process.env.EMXX??'em++',[cppFile,...meta.flags,'-o',wasmFile],{stdio:'inherit',
        env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
      if(cmd.error)throw cmd.error;assert.equal(cmd.status,0);
    } else {
      writeFileSync(cppFile,cpp);
      writeFileSync(wasmFile,wasm);
    }
    builds[stem]={stage,side,parentWasmSha256:meta.wasmSha256,parentSourceSha256:meta.sourceSha256,
      wasmSha256:sha(readFileSync(wasmFile)),sourceSha256:sha(readFileSync(cppFile)),flags:meta.flags};
  }
}
copyFileSync(join(parentDir,'rules.wasm'),join(dir,'rules.wasm'));
assert.equal(sha(readFileSync(join(dir,'rules.wasm'))),parent.rulesHash);
const manifest={experiment:'reply-search-ab',openingMode:'frozen-prefix',sharedOpening:true,
  title:'公开局面对抗搜索 · 十局换座对照',candidate:'公开局面对抗搜索',versions:['冻结的宏行动 MCTS','公开局面对抗搜索'],
  builds,rulesHash:parent.rulesHash,rulesSourceSha256:parent.rulesSourceSha256,budgetMs:5000,workers:4,
  seeds:[6112401,6112402,6112403,6112404,6112405],routing:{round1:'fixed opening-link op6 shared prefix',
    round2:'macro-before UCT / macro-after public decision graph op13',round3:'same as round2'},
  replyTrace:{op:22,fields:['transpositionHits','opponentDecisions','publicReplans','completedWorlds','rootValue','rootEdgesWithReply','comparisons']},
  headers:Object.fromEntries(['reply-public-rollout.hpp','mcts-reply-graph.hpp'].map(n=>[n,sha(readFileSync(new URL(n,import.meta.url)))]))};
writeFileSync(join(dir,'mcts-build.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(dir,builds['macro-after'].wasmSha256);
