import importlib.util
import json
import pathlib
import tempfile
import unittest
from unittest import mock
import signal
import numpy as np
spec=importlib.util.spec_from_file_location('rl',pathlib.Path('scripts/mcts-rl.py').resolve());rl=importlib.util.module_from_spec(spec);spec.loader.exec_module(rl)

def rows():
    return [{'x':[[[3,.4],[15,1]],[[3,.2],[23,1]]],'target':.7,'current':0,'actor':0,
             'roots':[{'f':[[2,1],[9,1]],'visits':8},{'f':[[5,1],[11,-1]],'visits':2}]},
            {'x':[[[15,.3]],[[23,.9]]],'target':-.3,'current':0,'actor':1,
             'roots':[{'f':[[4,1]],'visits':1},{'f':[[12,1]],'visits':5}]}]

class Tests(unittest.TestCase):
    def test_failure_is_not_success_and_recovery_stays_online(self):
        self.assertEqual(rl.finish_state('complete'),'success')
        self.assertEqual(rl.finish_state('failed'),'crashed')
        self.assertEqual(rl.finish_state('stopped'),'aborted')
        self.assertIsNone(rl.finish_state('failed',{'status':'recovering'}))
        self.assertIsNone(rl.finish_state('failed',{'status':'running'}))
    def test_worker_retry_preserves_rejected_archive_and_replaces_crash(self):
        class Worker:
            def __init__(self,values):self.values=iter(values)
            def run(self,_task):
                value=next(self.values)
                if isinstance(value,Exception):raise value
                return value
        bad=Worker([rl.WorkerFailure({'error':'temporary','checkpoint':{'turn':2}})])
        fresh=Worker([{'samplingAccepted':False,'completed':True,'replay':{'actions':[1]}},{'samplingAccepted':True,'id':'good'}])
        pool=[bad]
        result=rl.with_retries({'id':'good'},pool.pop,pool.append,lambda _old:fresh)
        self.assertEqual(result['payload']['id'],'good');self.assertEqual(len(result['attempts']),2)
        self.assertEqual(result['attempts'][0]['record']['checkpoint']['turn'],2)
        self.assertTrue(result['attempts'][1]['completed'])
    def test_worker_retry_is_bounded(self):
        class Worker:
            def run(self,_task):return {'samplingAccepted':False,'completed':True}
        pool=[Worker()];result=rl.with_retries({'id':'bad'},pool.pop,pool.append,lambda old:old)
        self.assertIsNone(result['payload']);self.assertEqual(len(result['attempts']),3)
    def test_failed_game_does_not_discard_other_nine_and_resume_updates_once(self):
        class Guard:
            pid=98765
            def poll(self):return None
            def terminate(self):pass
            def wait(self):return 0
        failure=[True]
        class FakeWorker:
            def __init__(self,*_args):pass
            def close(self):pass
            def run(self,task):
                if task['kind']=='train' and task['id'].endswith('-00') and failure[0]:raise rl.WorkerFailure({'error':'injected crash','checkpoint':{'turn':2}})
                score=[[35,0,0,0,0,0,0],[0,0,0,0,0,0,0]]
                return {**task,'completed':True,'samplingAccepted':True,'config':{'seed':task['seed']},'scores':score,'totals':[35,0],
                  'frames':[rows()[0]] if task['kind']=='train' else [],'macros':[],'decisions':[],
                  'replay':{'version':1,'rulesVersion':2,'config':{'seed':task['seed']},'actions':[{'type':'place'}]*18},
                  'stats':{'leafEvaluations':1,'tradeActions':0,'fallbacks':0},'maxCoreMs':1,'maxWallMs':1,'durationSeconds':1,'cppTransitions':18}
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory);(root/'runtime').mkdir();(root/'runtime/manifest.json').write_text('{"files":{}}')
            db,config=rl.setup(root,'node');config.update({'gradientStepsPerBatch':1,'minibatchSize':2});rl.put_meta(db,'config',config);db.commit();db.close()
            handlers={sig:signal.getsignal(sig) for sig in [signal.SIGTERM,signal.SIGINT]}
            try:
                with mock.patch.object(rl,'Worker',FakeWorker),mock.patch.object(rl.subprocess,'Popen',return_value=Guard()):
                    with self.assertRaises(rl.WorkerBatchError):rl.run(root,'node',True)
                    db=rl.connect(root)
                    self.assertEqual(db.execute("SELECT COUNT(*) FROM games WHERE kind='train'").fetchone()[0],9)
                    self.assertEqual(db.execute('SELECT COUNT(*) FROM attempts').fetchone()[0],3)
                    self.assertEqual(rl.current_model(db)[0],0);db.close()
                    failure[0]=False;rl.run(root,'node',True)
                    db=rl.connect(root);self.assertEqual(db.execute("SELECT COUNT(*) FROM games WHERE kind='train'").fetchone()[0],10)
                    self.assertEqual(rl.current_model(db)[0],1);self.assertEqual(db.execute('SELECT COUNT(*) FROM batches').fetchone()[0],1);db.close()
            finally:
                for sig,handler in handlers.items():signal.signal(sig,handler)
    def test_supervisor_restarts_controller_and_keeps_sleep_guard(self):
        class Guard:
            pid=97654
            def poll(self):return None
            def terminate(self):pass
            def wait(self):return 0
        class Child:
            pid=12345;returncode=0
            def poll(self):return 0
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory);(root/'runtime').mkdir();(root/'runtime/manifest.json').write_text('{"files":{}}')
            count=[0]
            def spawn(arguments,**_kwargs):
                if arguments[0]=='/usr/bin/caffeinate':return Guard()
                count[0]+=1;db=rl.connect(root)
                with db:rl.put_meta(db,'status',{'status':'failed' if count[0]==1 else 'complete','errorType':'WorkerBatchError'})
                db.close();return Child()
            handlers={sig:signal.getsignal(sig) for sig in [signal.SIGTERM,signal.SIGINT]}
            try:
                with mock.patch.object(rl.subprocess,'Popen',side_effect=spawn),mock.patch.object(rl.time,'sleep'):
                    rl.supervise(root,'node')
                db=rl.connect(root);state=rl.meta(db,'supervision');db.close()
                self.assertEqual(count[0],2);self.assertEqual(state['restarts'],1);self.assertEqual(state['status'],'complete')
            finally:
                for sig,handler in handlers.items():signal.signal(sig,handler)
    def test_fresh_initialization_reproducible_and_finite(self):
        a=rl.initialize(1);b=rl.initialize(1)
        self.assertEqual(len(a),73760);self.assertTrue(np.array_equal(a,b));self.assertTrue(np.isfinite(a).all())
        self.assertFalse(np.array_equal(a,rl.initialize(2)))
    def test_joint_policy_value_gradient_finite_difference(self):
        w=rl.initialize(3);loss,g,_=rl.loss_gradient(w,rows(),0)
        for i in [3*16+2,15*16+4,23*16+1,65536+2,65552+5,65568+2*16+3,65568+12*16+8]:
            delta=.002;a=w.copy();b=w.copy();a[i]+=delta;b[i]-=delta
            estimate=(rl.loss_gradient(a,rows(),0)[0]-rl.loss_gradient(b,rows(),0)[0])/(2*delta)
            self.assertAlmostEqual(estimate,float(g[i]),delta=6e-5)
        self.assertGreater(loss,0)
    def test_value_swapping_perspectives_negates_residual(self):
        w=rl.initialize(5);ws,b,v,_=rl.params(w);r=rows()[0]
        x=np.array([rl.dense(f,4096) for f in r['x']]);h=np.tanh(x@ws+b)
        self.assertEqual(float((h[0]-h[1])@v),-float((h[1]-h[0])@v))
    def test_atomic_update_restores_optimizer_and_excludes_evaluation(self):
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory);(root/'runtime').mkdir();(root/'runtime/manifest.json').write_text('{"files":{}}')
            db,config=rl.setup(root,'node');config.update({'gradientStepsPerBatch':2,'minibatchSize':4})
            frame=rows()[0]
            for i in range(10):
                summary={'durationSeconds':1,'frames':1,'stats':{'leafEvaluations':3,'tradeActions':1,'fallbacks':0},'maxWallMs':1000}
                db.execute('INSERT INTO games VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',(str(i),'train',1,i,0,'self',0,'[[0,0,0,0,0,0,0],[0,0,0,0,0,0,0]]','[35,0]',rl.packed({}),rl.packed([frame]),None,json.dumps(summary)))
            db.execute('INSERT INTO games VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',('eval','eval',0,999,0,'strongest',0,'[]','[100000,0]',rl.packed({}),b'invalid and must never be loaded',None,'{}'));db.commit()
            result=rl.train(db,config,1);generation,w,opt,step=rl.current_model(db)
            self.assertEqual(generation,1);self.assertEqual(step,2);self.assertEqual(result['bufferGames'],10)
            self.assertGreater(result['parameterDeltaL2'],0);self.assertGreater(float(np.linalg.norm(opt)),0)
            db.close();db=rl.connect(root);self.assertTrue(np.array_equal(w,rl.current_model(db)[1]));db.close()

if __name__=='__main__':unittest.main()
