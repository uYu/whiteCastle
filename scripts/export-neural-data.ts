import {readFileSync,readdirSync,mkdirSync,cpSync} from 'node:fs';
import {resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {NEURAL_FEATURE_VERSION,neuralTrajectory,writeNeuralData} from './value-neural-data.ts';
const root=resolve(process.argv[2]),core=await instantiateCore(readFileSync(resolve(root,'extract.wasm')));
const roots=['audits/selfplay-normal-20000-0ae1bd21816d/replays','audits/selfplay-normal-33000-1ba82d982885/replays',...process.argv.slice(3)];
mkdirSync(resolve(root,'historical-replays'),{recursive:true});const trajectories:any[]=[];
for(const folder of roots)for(const file of readdirSync(folder).filter(n=>n.endsWith('.json')).sort()){
const path=resolve(root,'historical-replays',file);cpSync(resolve(folder,file),path);const save=JSON.parse(readFileSync(path,'utf8'));trajectories.push(neuralTrajectory(core,save,path));}
writeNeuralData(resolve(root,'historical-trajectories.json.gz'),{features:4096,featureVersion:NEURAL_FEATURE_VERSION,trajectories});console.log({games:trajectories.length,positions:trajectories.reduce((n,g)=>n+g.states.length,0)});
