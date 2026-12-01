import importlib.util,sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
spec=importlib.util.spec_from_file_location('links',Path(__file__).resolve().parents[1]/'scripts/trial-douzero-action-links.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class TestObservation(unittest.TestCase):
    def test_only_new_links_masked_for_control(self):
        base=[[0]*20,[1]*20]
        added=[[1,owner,0,r,1,r+1,1,0]+[.1]*12 for owner in [1,2] for r in range(6)]
        actions=[[[2,0,0,0,0,1,-1],[8,0,0,0,0,2,-1],[11,0,0,0,0,2,6],[1,0,0,0,0,0,1]]]
        board,control=m.observation(base+added,actions,'control')
        self.assertEqual(board,base)
        self.assertTrue(all(a[5:]==[-1,-1] for a in control[0][:3]))
        self.assertEqual(control[0][-1],actions[0][-1])
        self.assertEqual(actions[0][0][5],1)
        treatment=m.observation(base+added,actions,'semantic')
        self.assertEqual(treatment,(base+added,actions))

    def test_same_training_and_evaluation_seeds_across_arms(self):
        trial=m.Trial.__new__(m.Trial)
        trial.games=3072;trial.version=11574;trial.config={'evaluationSeeds':[710000300+i for i in range(10)]}
        trial.arm='control';a=[trial.task('train',i) for i in range(16)]
        trial.arm='semantic';b=[trial.task('train',i) for i in range(16)]
        self.assertEqual(a,b)
        self.assertTrue(all(t['opponent']=='self' and t['epsilon']==.02 for t in a))
        evaluation=[trial.task('eval',i) for i in range(20)]
        self.assertEqual(len({t['seed'] for t in evaluation}),10)
        self.assertTrue(all(t['epsilon']==0 for t in evaluation))

if __name__=='__main__':unittest.main()
