import importlib.util
import pathlib
import unittest
import numpy as np

path=pathlib.Path(__file__).resolve().parents[1]/'scripts/train-uct-value-offline.py'
spec=importlib.util.spec_from_file_location('offline_value',path)
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)


class ValueHeadTests(unittest.TestCase):
    def setUp(self):
        rng=np.random.default_rng(19)
        self.x=rng.normal(size=(5,2,6))
        self.params={'w1':rng.normal(size=(6,3))*.1,'b1':rng.normal(size=3)*.1,'w2':rng.normal(size=3)*.1}
        self.y=rng.normal(size=5)*.2
        self.weights=np.asarray([1.,2.,.5,1.,1.])

    def test_exchanging_perspectives_negates_prediction(self):
        a=module.forward(self.params,self.x)[0]
        b=module.forward(self.params,self.x[:,::-1])[0]
        np.testing.assert_allclose(a,-b,rtol=0,atol=1e-15)

    def test_pair_gradient_matches_finite_differences(self):
        _,grads=module.gradient(self.params,self.x,self.y,self.weights)
        for name,index in [('w1',(2,1)),('w1',(0,0)),('b1',(1,)),('w2',(2,))]:
            original=self.params[name][index];epsilon=1e-6
            self.params[name][index]=original+epsilon
            plus=module.gradient(self.params,self.x,self.y,self.weights)[0]
            self.params[name][index]=original-epsilon
            minus=module.gradient(self.params,self.x,self.y,self.weights)[0]
            self.params[name][index]=original
            self.assertAlmostEqual(grads[name][index],(plus-minus)/(2*epsilon),places=8)

    def test_training_loader_rejects_external_or_heldout_split(self):
        for split in ['validation','selfplay-test','strong-test']:
            with self.assertRaisesRegex(ValueError,'Only train'):
                module.load_split(pathlib.Path('/unused'),{},split,True)

    def test_metrics_weight_seeds_and_games_not_repeated_rows(self):
        data={'metadata':[{'seed':1,'id':'a','target':1}]*10+[{'seed':2,'id':'b','target':4}]}
        prediction=np.zeros(11)
        result=module.seed_metrics(data,prediction)
        self.assertAlmostEqual(result['rmse'],np.sqrt((1+16)/2))
        self.assertEqual(result['seeds'],2)
        # Duplicating the first game's snapshots must not increase its weight.
        data2={'metadata':[{'seed':1,'id':'a','target':1}]+[{'seed':2,'id':'b','target':4}]}
        self.assertEqual(module.seed_metrics(data2,np.zeros(2))['rmse'],result['rmse'])


if __name__=='__main__':
    unittest.main()
