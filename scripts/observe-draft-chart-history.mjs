// Presentation-only observer for an already-running older telemetry format.
// It never advances a game, changes a score, or writes to the match database.
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {inflateSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';

const root=resolve(process.argv[2]),suite=JSON.parse(readFileSync(join(root,'suite.json'),'utf8'));
const file=join(root,'chart-history.json');
const out=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{groups:{},roundActors:{}};
const dbs=new Map();
let last='';
try{
 while(true){
  const suiteStatus=JSON.parse(readFileSync(join(root,'suite-status.json'),'utf8'));
  for(const group of suite.groups){
   const dir=join(root,group.path),state=JSON.parse(readFileSync(join(dir,'status.json'),'utf8'));
   const target=out.groups[group.id]??={};
   const order=out.roundActors[group.id]??={};
   if(existsSync(join(dir,'run.sqlite3'))){
    if(!dbs.has(group.id))dbs.set(group.id,new DatabaseSync(join(dir,'run.sqlite3'),{readOnly:true}));
    const db=dbs.get(group.id);
    for(const game of state.games.filter(g=>g.status==='complete'&&!target[g.game]?.complete)){
     const row=db.prepare('SELECT payload FROM games WHERE game=?').get(game.game);if(!row)continue;
     const saved=JSON.parse(inflateSync(row.payload).toString());
     target[game.game]={complete:true,history:saved.history.map((h,i)=>({...h,actor:saved.macros[i].actor,controller:saved.macros[i].controller,round:saved.macros[i].round,turn:saved.macros[i].turn}))};
    }
   }
   const current=state.games.find(g=>g.game===state.currentGame);
   if(current&&current.status!=='complete'){
    // Turn order is read from a real completed macro, then used only to label
    // that same round's existing plot points. The runner's setup is humanFirst.
    const actors=order[current.game]??={1:0};
    if(current.lastMacro){const m=current.lastMacro;actors[m.round]=m.turn%2?1-m.actor:m.actor;}
    const history=(current.history||[]).map((h,i)=>{
     if(h.controller)return h;
     const round=Math.floor(i/6)+1,turn=i%6,first=actors[round];
     if(first==null)return {...h,round,turn};
     const actor=turn%2?1-first:first;
     return {...h,round,turn,actor,controller:actor===current.newSeat?'new':'old'};
    });
    target[current.game]={complete:false,history};
   }
  }
  const encoded=JSON.stringify(out);
  if(encoded!==last){out.updatedAt=new Date().toISOString();writeFileSync(file+'.tmp',JSON.stringify(out));renameSync(file+'.tmp',file);last=JSON.stringify(out);}
  if(['complete','complete_with_errors','failed','stopped'].includes(suiteStatus.status))break;
  await delay(200);
 }
}finally{for(const db of dbs.values())db.close();}
