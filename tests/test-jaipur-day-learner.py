import gzip
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from jaipur_day_learner import (AUX_WEIGHT, ReplayBatch, checkpoint_dir, initialize, read, restore_network,
                                sha256, update, verified_checkpoint)
from jaipur_q import Network, export_model, write_json
from jaipur_q_inference import action_tokens, predict_candidates


MOVE = [[1, 0, 0, 0, 0]]
UNSEEN = [[12345, 0, 0, 0, 0]]
BOARD = [[3, -0.25], [41, 1.5]]


class DayLearnerTests(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(1)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.run = self.root / 'day'
        (self.run / 'checkpoints').mkdir(parents=True)
        self.model = self.root / 'original.json'
        torch.manual_seed(11)
        tokens = sorted(action_tokens(MOVE))
        write_json(self.model, export_model(Network(len(tokens), True, AUX_WEIGHT), tokens))
        self.initial = initialize(self.run, self.model)['modelSha256']

    def game(self, index, generation, parent_hash, count, opponent='self', override=None):
        dest = self.run / 'games' / f'{index:08d}'
        dest.mkdir(parents=True, exist_ok=True)
        rows = []
        for step in range(count):
            actor = 0 if opponent == 'default' else step % 2
            # A points tie decided in favor of seat 1 by the C++ rules.
            rows.append({'id': str(index), 'seed': 999+index, 'step': step, 'actor': actor, 'split': 'train',
                         'actions': MOVE if step % 3 == 0 else UNSEEN, 'board': BOARD,
                         'current': 2 if actor == 0 else -2, 'margin': 0, 'outcome': 1 if actor == 1 else -1})
        if override:
            rows[-1].update(override)
        samples = dest / 'samples.jsonl.gz'
        with gzip.open(samples, 'wt') as out:
            for row in rows:
                out.write(json.dumps(row) + '\n')
        write_json(dest / 'scores.json', {'game': index, 'generation': generation, 'modelSha256': parent_hash,
                   'opponent': opponent, 'modelSeat': 0, 'winner': 1, 'seed': 999+index,
                   'totals': [43, 43], 'scores': [[43, 0, 0, 0, 0, 0, 0]]*2,
                   'samples': count, 'cppReplayVerified': True, 'samplesSha256': sha256(samples)})
        return rows

    def test_equal_game_weight_and_model_parity_including_unseen_actions(self):
        self.assertEqual(sha256(self.model), sha256(checkpoint_dir(self.run, 0) / 'model.json'))
        model = read(self.model)
        network, tokens = restore_network(self.model)
        self.assertEqual(model, export_model(network, tokens))
        first = self.game(3, 1, self.initial, 2)
        second = self.game(4, 1, self.initial, 5, 'default')
        batch = {'firstGame': 3, 'lastGame': 4, 'generation': 1, 'parentModelSha256': self.initial}
        data = ReplayBatch(self.run, [batch], tokens)
        self.assertAlmostEqual(data.weights[:2].sum(), 1.)
        self.assertAlmostEqual(data.weights[2:].sum(), 1.)
        self.assertGreater(data.unknown_tokens, 0)
        with torch.no_grad():
            values = network(data, np.arange(7)).tolist()
        reference = [predict_candidates(model, row['board'], row['current'], [row['actions']])[0]
                     for row in first + second]
        np.testing.assert_allclose(values, reference, atol=1e-6)
        checkpoint = update(self.run, 1, 3, 4, 8)
        self.assertNotEqual(checkpoint['modelSha256'], self.initial)
        self.assertEqual(checkpoint['training']['games'], 2)
        self.assertEqual(checkpoint['training']['samples'], 7)
        self.assertEqual(checkpoint['training']['generations'], [1])
        before = checkpoint['training']['before']
        self.assertAlmostEqual(before['outcomeMse'], float(np.average((np.asarray(reference)-data.outcomes)**2,
                                                                    weights=data.weights)), places=6)
        self.assertAlmostEqual(before['loss'], before['outcomeMse'] + AUX_WEIGHT*before['marginResidualMse'])
        trained = read(checkpoint_dir(self.run, 1) / 'model.json')
        self.assertEqual(trained['actionWeights'].keys(), model['actionWeights'].keys())
        self.assertNotEqual(trained['auxiliaryMarginHead']['weight'], model['auxiliaryMarginHead']['weight'])
        self.assertNotEqual(trained['head'], model['head'])

    def test_resume_adam_rng_atomic_update_and_window(self):
        self.game(0, 1, self.initial, 130)
        first = update(self.run, 1, 0, 0, 2)
        self.assertEqual(first['optimizerSteps'], 2)
        self.assertEqual(first, update(self.run, 1, 0, 0, 2))
        with self.assertRaisesRegex(ValueError, 'Conflicting'):
            update(self.run, 1, 0, 0, 1)
        self.game(1, 2, first['modelSha256'], 4)
        # Simulate resuming the same run on another CPU process from the previous files.
        copy = self.root / 'resumed'
        shutil.copytree(self.run, copy)
        second = update(self.run, 2, 1, 1, 2)
        resumed = update(copy, 2, 1, 1, 2)
        self.assertEqual(second['training']['generations'], [1, 2])
        self.assertEqual(second['training']['samples'], 134)
        self.assertEqual(second['modelSha256'], resumed['modelSha256'])
        self.assertEqual(second['training'], resumed['training'])
        state = torch.load(checkpoint_dir(copy, 2) / 'learner.pt', weights_only=True)
        self.assertEqual({p['step'].item() for p in state['optimizer']['state'].values()}, {4})
        self.game(2, 3, second['modelSha256'], 2)
        third = update(self.run, 3, 2, 2, 2)
        self.assertEqual(third['training']['generations'], [2, 3])
        self.assertEqual(third['training']['samples'], 6)
        with self.assertRaisesRegex(ValueError, 'Gap or overlap'):
            update(self.run, 4, 4, 4, 2)

    def test_reject_leakage_wrong_perspective_wrong_actor_and_corruption(self):
        for override in ({'split': 'test'}, {'outcome': 1}, {'actor': 1, 'outcome': 1}, {'margin': 7}):
            self.game(1, 1, self.initial, 1, 'default', override)
            with self.assertRaisesRegex(ValueError, 'Invalid training observation'):
                update(self.run, 1, 1, 1, 8)
            self.assertFalse(checkpoint_dir(self.run, 1).exists())
        self.game(1, 1, 'different-model', 1)
        with self.assertRaisesRegex(ValueError, 'source model'):
            update(self.run, 1, 1, 1, 8)
        self.game(1, 1, self.initial, 1)
        first = update(self.run, 1, 1, 1, 8)
        self.game(2, 2, first['modelSha256'], 1)
        self.game(1, 1, self.initial, 2)
        with self.assertRaisesRegex(ValueError, 'Previously committed training data changed'):
            update(self.run, 2, 2, 2, 8)
        self.assertFalse(checkpoint_dir(self.run, 2).exists())
        with (checkpoint_dir(self.run, 1) / 'learner.pt').open('ab') as file:
            file.write(b'junk')
        with self.assertRaisesRegex(ValueError, 'Invalid checkpoint'):
            verified_checkpoint(self.run, 1)


if __name__ == '__main__':
    unittest.main()
