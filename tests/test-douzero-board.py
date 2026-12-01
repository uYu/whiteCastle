import io
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import base64
import hashlib
import json
import threading
import tempfile
import time
import zlib
import importlib.util
import torch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from douzero_model import BoardQ, boards_tensor, actions_tensor
spec=importlib.util.spec_from_file_location('dmc_runner',Path(__file__).resolve().parents[1]/'scripts/run-douzero-board.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)


class TestBoardQ(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(2)
        torch.manual_seed(17)
        self.model = BoardQ().eval()
        self.board = [[0, 0, 0, 0, 0, 0, -1, 0]+[0.]*12,
                      [1, 1, 1, 0, 0, 0, 0, 0]+[.3]*12,
                      [2, 0, 2, 0, 1, 0, 0, 0]+[.4]*12]
        self.actions = [[[1, .1, .2, .3, 0, 1, 2]],
                        [[11, .1, 0, 0, 0, -1, -1], [1, .1, .2, .3, 0, 1, 2]]]

    def test_shared_board_candidate_independence_padding(self):
        q = self.model.candidates(self.board, self.actions)
        individual = torch.cat([self.model.candidates(self.board, [a]) for a in self.actions])
        torch.testing.assert_close(q, individual, atol=1e-6, rtol=1e-5)
        reversed_q = self.model.candidates(self.board, self.actions[::-1], chunk=1)
        torch.testing.assert_close(q, reversed_q.flip(0), atol=1e-6, rtol=1e-5)

    def test_entity_permutation_with_relinked_actions(self):
        q = self.model.candidates(self.board, self.actions)
        permuted = [self.board[i] for i in [0, 2, 1]]
        relinked = [[a[:5]+[{-1: -1, 0: 0, 1: 2, 2: 1}[int(i)] for i in a[5:]] for a in seq] for seq in self.actions]
        torch.testing.assert_close(q, self.model.candidates(permuted, relinked), atol=1e-6, rtol=1e-5)

    def test_gradient_and_exact_restore(self):
        b, bp = boards_tensor([self.board]*2)
        a, ap = actions_tensor(self.actions)
        optimizer = torch.optim.RMSprop(self.model.parameters(), lr=1e-4, eps=1e-5)
        loss = (self.model(b,bp,a,ap) - torch.tensor([1., -1.])).square().mean()
        optimizer.zero_grad();loss.backward()
        norm = torch.nn.utils.clip_grad_norm_(self.model.parameters(), 40, error_if_nonfinite=True)
        optimizer.step()
        self.assertTrue(torch.isfinite(norm))
        buffer=io.BytesIO();torch.save(dict(model=self.model.state_dict(),optimizer=optimizer.state_dict(),rng=torch.get_rng_state()),buffer)
        saved=torch.load(io.BytesIO(buffer.getvalue()),weights_only=False)
        copy=BoardQ();copy.load_state_dict(saved['model']);copy.eval()
        torch.testing.assert_close(self.model.candidates(self.board,self.actions),copy.candidates(self.board,self.actions),rtol=0,atol=0)

    def test_failed_game_isolated_no_game_storage(self):
        class Stream:
            def __init__(self,child): self.child=child
            def __iter__(self):
                task=json.loads(self.child.stdin.getvalue())
                if task['seed']==0:
                    yield json.dumps(dict(type='error'))+'\n'
                else:
                    result=dict(version=0,scores=[[0]*7,[0]*7],totals=[0,0],winner=0,frames=[],
                        macros=[dict(kind='dice',wallMs=1) for _ in range(18)])
                    payload=base64.b64encode(zlib.compress(json.dumps(result).encode())).decode()
                    yield json.dumps(dict(type='result',payload=payload))+'\n'
        class Child:
            def __init__(self,*args,**kwargs):
                self.stdin=io.StringIO();self.stdout=Stream(self);self.code=None
            def poll(self): return self.code
            def kill(self): self.code=-9
            def wait(self): return self.code
        runner=module.Runner.__new__(module.Runner)
        runner.root=Path('/private/tmp');runner.stop=threading.Event();runner.lock=threading.RLock()
        runner.children=set();runner.failures=0;runner.version=0;runner.config={'workers':2}
        with patch.object(module.subprocess,'Popen',side_effect=Child):
            result=runner.batch([dict(kind='train',seed=0),dict(kind='train',seed=1)])
        self.assertEqual(len(result),1)
        self.assertEqual(runner.failures,3)
        self.assertEqual(len(runner.children),0)
        with tempfile.TemporaryDirectory() as directory:
            db=module.connect(Path(directory))
            tables={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            self.assertEqual(tables,{'metadata','sources','checkpoints','metrics'})
            db.close()

    def test_checkpoint_retention_max_five_no_per_batch_model_write(self):
        with tempfile.TemporaryDirectory() as directory:
            runner=module.Runner.__new__(module.Runner)
            runner.lock=threading.RLock();runner.db=module.connect(Path(directory))
            runner.model=torch.nn.Linear(2,1)
            runner.optimizer=torch.optim.RMSprop(runner.model.parameters())
            runner.rng=__import__('random').Random(17)
            runner.elapsed=0;runner.boot=time.monotonic();runner.metric_step=0
            runner.games=0;runner.failures=0
            for version in range(8):
                runner.version=version
                runner.save(best=version==0,best_evaluation={'version':0,'wins':0,'margin':0})
            rows=runner.db.execute('SELECT name,version,bytes FROM checkpoints').fetchall()
            self.assertEqual(len(rows),5)
            self.assertIn(0,[row[1] for row in rows])
            self.assertIn(7,[row[1] for row in rows])
            before={name:hashlib.sha256(payload).hexdigest() for name,_,payload in rows}
            runner.record_metrics({'训练/版本':8})
            after={name:hashlib.sha256(payload).hexdigest() for name,_,payload in runner.db.execute('SELECT * FROM checkpoints')}
            self.assertEqual(before,after)
            saved=torch.load(io.BytesIO(next(row[2] for row in rows if row[1]==7)),weights_only=False)
            self.assertEqual(set(saved),{'model','optimizer','rng','torchRng','version','elapsed','metricStep','games','failures'})
            runner.db.close()

    def test_skip_initial_evaluation_and_twenty_paired_games(self):
        with tempfile.TemporaryDirectory() as directory:
            runner=module.Runner.__new__(module.Runner)
            runner.db=module.connect(Path(directory));runner.lock=threading.RLock()
            runner.config={'evaluationGames':20,'evaluationEverySeconds':18000,'extraCandidates':32}
            runner.version=1;runner.stop=threading.Event()
            runner.active=lambda:0
            self.assertFalse(runner.evaluation_due())
            runner.active=lambda:17999
            self.assertFalse(runner.evaluation_due())
            runner.active=lambda:18000
            self.assertTrue(runner.evaluation_due())
            requested=[];captured=[]
            def batch(tasks):
                requested.extend(tasks)
                return [dict(t,scores=[[0]*7,[0]*7],totals=[0,0],winner=0) for t in tasks]
            runner.batch=batch;runner.status=lambda *a,**k:None
            runner.save=lambda metrics,**kwargs:captured.append((metrics,kwargs))
            runner.write_report=lambda:None
            runner.evaluate(0)
            self.assertEqual(len(requested),20)
            seeds={t['seed'] for t in requested}
            self.assertEqual(len(seeds),10)
            for seed in seeds:
                self.assertEqual({t['seat'] for t in requested if t['seed']==seed},{0,1})
            self.assertEqual(captured[0][0]['评测/对旧最强胜率'],.5)
            self.assertEqual(len(module.meta(runner.db,'lastEvaluation')['rows']),20)
            runner.db.close()


if __name__=='__main__':
    unittest.main()
