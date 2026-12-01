"""Continue the frozen outcome Q network with completed games from one training run."""
import argparse
from array import array
import fcntl
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import tempfile

import numpy as np
import torch

from jaipur_q import BATCH, BOARD_SIZE, SCALE, SEED, Bags, Network, export_model, write_json
from jaipur_q_inference import action_tokens


AUX_WEIGHT = 0.1
LEARNING_RATE = 0.0003
WEIGHT_DECAY = 0.001
PARAMETERS = {"epochsPerGeneration": 1, "batchSize": BATCH, "learningRate": LEARNING_RATE,
              "weightDecay": WEIGHT_DECAY, "auxWeight": AUX_WEIGHT, "marginScale": SCALE,
              "vocabulary": "frozen", "optimizer": "AdamW", "betas": [0.9, 0.999], "eps": 1e-8}


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def checkpoint_dir(run, generation):
    return run / 'checkpoints' / f'{generation:06d}'


def restore_network(path):
    model = read(path)
    aux = model.get('auxiliaryMarginHead') or {}
    if (model['kind'] != 'white-castle-outcome-q-v2' or model['output'] != 'tanh'
            or model['labels'] != {'win': 1, 'loss': -1} or aux.get('scale') != SCALE
            or aux.get('target') != '(terminalMargin-currentMargin)/50'):
        raise ValueError('Expected a trained v2 outcome Q network with the score residual head')
    tokens = sorted(model['actionWeights'])
    net = Network(len(tokens), outcome=True, aux_weight=AUX_WEIGHT)
    weights = {'board.weight': model['boardWeights'], 'action.weight': [model['actionWeights'][t] for t in tokens],
               'bias': model['bias'], 'head.weight': [model['head']], 'head.bias': [model['intercept']],
               'margin_head.weight': [aux['weight']], 'margin_head.bias': [aux['bias']]}
    state = {k: torch.tensor(v, dtype=torch.float32) for k, v in weights.items()}
    if not all(t.isfinite().all().item() for t in state.values()):
        raise ValueError('Non-finite input weights')
    net.load_state_dict(state, strict=True)
    return net, tokens


class ReplayBatch:
    """Read one bounded window of played observations into compact sparse arrays."""
    def __init__(self, run, generations, tokens):
        token_indices = {t: i for i, t in enumerate(tokens)}
        features, feature_values, features_ptr = array('i'), array('f'), [0]
        actions, actions_ptr = array('i'), [0]
        outcomes, residuals, weights = array('f'), array('f'), array('f')
        self.unknown_tokens = self.total_tokens = 0
        self.games = 0
        self.batches = []
        game_ids = set()
        for batch in generations:
            digest = hashlib.sha256()
            initial_count = len(outcomes)
            for index in range(batch['firstGame'], batch['lastGame'] + 1):
                folder = run / 'games' / f'{index:08d}'
                score_path, sample_path = folder / 'scores.json', folder / 'samples.jsonl.gz'
                scores = read(score_path)
                if (scores['game'] != index or scores['generation'] != batch['generation']
                        or scores['modelSha256'] != batch['parentModelSha256']
                        or scores['opponent'] not in ('self', 'default')
                        or scores['cppReplayVerified'] is not True
                        or scores['modelSeat'] not in (0, 1) or scores['winner'] not in (0, 1)):
                    raise ValueError(f'Invalid training game identity or source model in {score_path}')
                totals = scores['totals']
                if (len(totals) != 2 or len(scores['scores']) != 2
                        or not all(len(parts) == 7 for parts in scores['scores'])
                        or totals != [sum(parts) for parts in scores['scores']]
                        or not all(math.isfinite(v) for v in totals)
                        or totals[scores['winner']] < totals[1-scores['winner']]):
                    raise ValueError(f'Inconsistent final scores in {score_path}')
                sample_sha = sha256(sample_path)
                if sample_sha != scores['samplesSha256']:
                    raise ValueError(f'Wrong sample hash in game {index}')
                digest.update(f'{index} {sha256(score_path)} {sample_sha}\n'.encode())
                previous_step, game_id = -1, None
                start = len(outcomes)
                with gzip.open(sample_path, 'rt', encoding='utf-8') as stream:
                    for line in stream:
                        row = json.loads(line)
                        actor, step, terminal = row['actor'], row['step'], row['outcome']
                        if (row['split'] != 'train' or row['seed'] != scores['seed']
                                or type(step) is not int or step <= previous_step
                                or type(actor) is not int or actor not in (0, 1)
                                or type(terminal) is not int or terminal != (1 if actor == scores['winner'] else -1)
                                or row['margin'] != totals[actor] - totals[1-actor]
                                or not math.isfinite(row['current']) or not row['actions']
                                or (scores['opponent'] == 'default' and actor != scores['modelSeat'])):
                            raise ValueError(f'Invalid training observation in game {index} at step {step}')
                        if game_id is None:
                            game_id = row['id']
                        if type(game_id) is not str or not game_id or row['id'] != game_id or game_id in game_ids:
                            raise ValueError(f'Invalid or duplicate game ID in {sample_path}')
                        previous_step = step
                        for feature, value in row['board']:
                            if type(feature) is not int or not 0 <= feature < BOARD_SIZE or not math.isfinite(value):
                                raise ValueError(f'Invalid board feature in game {index} at step {step}')
                            features.append(feature)
                            feature_values.append(value)
                        features_ptr.append(len(features))
                        for token in action_tokens(row['actions']):
                            self.total_tokens += 1
                            if token in token_indices:
                                actions.append(token_indices[token])
                            else:
                                self.unknown_tokens += 1
                        actions_ptr.append(len(actions))
                        outcomes.append(terminal)
                        residuals.append((row['margin'] - row['current']) / SCALE)
                count = len(outcomes) - start
                if not count or count != scores['samples']:
                    raise ValueError(f'Missing game observations in {sample_path}')
                game_ids.add(game_id)
                weights.extend([1 / count] * count)
                self.games += 1
            current = {k: batch[k] for k in ('generation', 'firstGame', 'lastGame', 'parentModelSha256')}
            current.update({'games': batch['lastGame'] - batch['firstGame'] + 1, 'samples': len(outcomes) - initial_count,
                            'dataSha256': digest.hexdigest()})
            if 'dataSha256' in batch and batch != current:
                raise ValueError(f'Previously committed training data changed for generation {batch["generation"]}')
            self.batches.append(current)
        self.board = Bags(features_ptr, features, feature_values)
        self.actions = Bags(actions_ptr, actions, np.ones(len(actions), dtype=np.float32))
        self.outcomes = np.asarray(outcomes, dtype=np.float32)
        self.residuals = np.asarray(residuals, dtype=np.float32)
        self.weights = np.asarray(weights, dtype=np.float32)


def batch_errors(net, data, rows):
    hidden = net.encode(data, rows)
    errors = (net.value(hidden) - torch.from_numpy(data.outcomes[rows])).square()
    margin = net.margin_head(hidden).squeeze(-1)
    margin_errors = (margin - torch.from_numpy(data.residuals[rows])).square()
    return errors, margin_errors


@torch.no_grad()
def metrics(net, data):
    net.eval()
    mse = aux = 0.
    count = len(data.outcomes)
    for start in range(0, count, BATCH):
        rows = np.arange(start, min(count, start + BATCH))
        primary, residual = batch_errors(net, data, rows)
        weight = torch.from_numpy(data.weights[rows]).double()
        mse += (primary * weight).sum().item()
        aux += (residual * weight).sum().item()
    mse, aux = mse/data.games, aux/data.games
    if not math.isfinite(mse + aux):
        raise ValueError('Non-finite loss, keeping last committed checkpoint')
    return {'outcomeMse': mse, 'brier': mse/4, 'marginResidualMse': aux, 'loss': mse + AUX_WEIGHT * aux}


def train_epoch(net, optimizer, data, rng):
    net.train()
    count = len(data.outcomes)
    order = rng.permutation(count)
    # Normalize all observations by one fixed factor. Each game contributes weight 1,
    # including the examples in the final, possibly shorter minibatch.
    scale = count / (data.games * min(count, BATCH))
    for start in range(0, count, BATCH):
        rows = order[start:start+BATCH]
        primary, residual = batch_errors(net, data, rows)
        weight = torch.from_numpy(data.weights[rows])
        loss = ((primary + AUX_WEIGHT * residual) * weight).sum() * scale
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        optimizer.step()
    return math.ceil(count/BATCH)


def verified_checkpoint(run, generation):
    folder = checkpoint_dir(run, generation)
    info = read(folder / 'checkpoint.json')
    if (info['generation'] != generation or info['parameters'] != PARAMETERS
            or sha256(folder / 'model.json') != info['modelSha256']
            or sha256(folder / 'learner.pt') != info['learnerSha256']):
        raise ValueError(f'Invalid checkpoint {folder}')
    return info


def store_checkpoint(run, info, net, tokens, optimizer, rng, original=None):
    dest = checkpoint_dir(run, info['generation'])
    with tempfile.TemporaryDirectory(prefix='.writing-', dir=dest.parent) as temp:
        tmp = Path(temp)
        if original is None:
            write_json(tmp / 'model.json', export_model(net, tokens))
        else:
            shutil.copyfile(original, tmp / 'model.json')
        torch.save({'optimizer': optimizer.state_dict(), 'numpyRng': rng.bit_generator.state,
                    'torchRng': torch.get_rng_state()}, tmp / 'learner.pt')
        info.update({'modelSha256': sha256(tmp / 'model.json'), 'learnerSha256': sha256(tmp / 'learner.pt')})
        write_json(tmp / 'checkpoint.json', info)
        for path in tmp.iterdir():
            with path.open('rb') as file:
                os.fsync(file.fileno())
        os.rename(tmp, dest)
    return info


def make_optimizer(net):
    return torch.optim.AdamW(net.parameters(), lr=LEARNING_RATE, weight_decay=WEIGHT_DECAY)


def initialize(run, original):
    source_hash = sha256(original)
    if checkpoint_dir(run, 0).exists():
        info = verified_checkpoint(run, 0)
        if info['initialModelSha256'] != source_hash:
            raise ValueError('Training run already initialized from different weights')
        return info
    torch.manual_seed(SEED)
    net, tokens = restore_network(original)
    info = {'generation': 0, 'initialModelSha256': source_hash, 'parameters': PARAMETERS,
            'optimizerSteps': 0, 'currentBatch': None, 'training': None, 'seed': SEED}
    return store_checkpoint(run, info, net, tokens, make_optimizer(net), np.random.default_rng(SEED), original)


def update(run, generation, first, last, window):
    if generation < 1 or first < 0 or last < first or window < 1:
        raise ValueError('Expected positive generation/window and an inclusive game range')
    parent = verified_checkpoint(run, generation - 1)
    batch = {'generation': generation, 'firstGame': first, 'lastGame': last, 'parentModelSha256': parent['modelSha256']}
    if generation > 1 and first != parent['currentBatch']['lastGame'] + 1:
        raise ValueError('Gap or overlap in training games')
    if checkpoint_dir(run, generation).exists():
        info = verified_checkpoint(run, generation)
        if (any(info['currentBatch'][k] != v for k, v in batch.items()) or info['bufferGenerations'] != window
                or info['initialModelSha256'] != parent['initialModelSha256']):
            raise ValueError('Conflicting request for an existing generation')
        return info
    batches = []
    for gen in range(max(1, generation-window+1), generation):
        prior = parent if gen == generation-1 else read(checkpoint_dir(run, gen) / 'checkpoint.json')
        batches.append(prior['currentBatch'])
    batches.append(batch)
    previous = checkpoint_dir(run, generation-1)
    net, tokens = restore_network(previous / 'model.json')
    optimizer = make_optimizer(net)
    state = torch.load(previous / 'learner.pt', map_location='cpu', weights_only=True)
    optimizer.load_state_dict(state['optimizer'])
    rng = np.random.default_rng(SEED)
    rng.bit_generator.state = state['numpyRng']
    torch.set_rng_state(state['torchRng'])
    data = ReplayBatch(run, batches, tokens)
    before = metrics(net, data)
    steps = train_epoch(net, optimizer, data, rng)
    after = metrics(net, data)
    info = {'generation': generation, 'initialModelSha256': parent['initialModelSha256'],
            'parameters': PARAMETERS, 'optimizerSteps': parent['optimizerSteps'] + steps,
            'parentModelSha256': parent['modelSha256'], 'currentBatch': data.batches[-1],
            'bufferGenerations': window, 'training': {'games': data.games, 'samples': len(data.outcomes),
              'generations': [b['generation'] for b in data.batches], 'optimizerSteps': steps,
              'actionTokens': data.total_tokens, 'unknownActionTokens': data.unknown_tokens,
              'before': before, 'after': after, 'loss': after['loss']}}
    return store_checkpoint(run, info, net, tokens, optimizer, rng)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    init = commands.add_parser('init')
    init.add_argument('run', type=Path)
    init.add_argument('--model', type=Path, required=True)
    train = commands.add_parser('update')
    train.add_argument('run', type=Path)
    train.add_argument('--generation', type=int, required=True)
    train.add_argument('--first-game', type=int, required=True)
    train.add_argument('--last-game', type=int, required=True)
    train.add_argument('--buffer-generations', type=int, default=8)
    args = parser.parse_args()
    torch.set_num_threads(1)
    checkpoints = args.run / 'checkpoints'
    checkpoints.mkdir(parents=True, exist_ok=True)
    with (checkpoints / '.learner.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.command == 'init':
            result = initialize(args.run, args.model)
        else:
            result = update(args.run, args.generation, args.first_game, args.last_game, args.buffer_generations)
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))


if __name__ == '__main__':
    main()
