"""Train a seat-symmetric CatBoost correction for the C++ position value."""
import argparse
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path

import catboost
from catboost import CatBoostRegressor, Pool
import numpy as np

PARAMS = dict(iterations=600, depth=4, learning_rate=.05, l2_leaf_reg=50,
              loss_function='RMSE', eval_metric='MAE', random_seed=20261215,
              allow_writing_files=False, verbose=100, thread_count=4)


def fold(seed):
    index = int(hashlib.sha256(f'duel-tree/{seed}'.encode()).hexdigest(), 16) % 10
    return ('validation', 'test')[index] if index < 2 else 'train'


def mirror(x):
    opposite = -x
    opposite[:, 0] = x[:, 0]
    return opposite


def pool(x, y, seeds, columns):
    flat = x.reshape(-1, len(columns))
    residual = np.repeat(y, 18) - flat[:, 1]
    counts = Counter(seeds)
    weights = np.repeat([1 / counts[key] for key in seeds], 18)
    return Pool(np.vstack([flat, mirror(flat)]), np.r_[residual, -residual],
                weight=np.tile(weights / weights.mean(), 2), feature_names=columns)


def statistics(err, baseline_err, seeds):
    # Bootstrap entire independent setups, retaining both seats and all turns.
    delta = (np.abs(baseline_err) - np.abs(err)).mean(axis=1)
    keys, inverse = np.unique(seeds, return_inverse=True)
    per_seed = np.bincount(inverse, weights=delta) / np.bincount(inverse)
    rng = np.random.default_rng(20261215)
    means = np.concatenate([rng.choice(per_seed, size=(100, len(keys))).mean(axis=1) for _ in range(50)])
    return dict(baseMae=float(np.abs(baseline_err).mean()), mae=float(np.abs(err).mean()),
                baseRmse=float(np.sqrt(np.mean(baseline_err**2))), rmse=float(np.sqrt(np.mean(err**2))),
                gain=float(delta.mean()), ci=np.quantile(means, [.025, .975]).tolist())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def train(root):
    records = json.loads((root / 'manifest.json').read_text())['records']
    columns = (root / 'columns.txt').read_text().splitlines()
    assert columns[:3] == ['ply', 'heuristic', 'secured'] and len(columns) == len(set(columns))
    x = np.fromfile(root / 'features.bin', dtype=np.float64).reshape(len(records), 18, len(columns))
    assert np.isfinite(x).all() and (x[:, :, 0] == np.arange(1, 19)).all()
    seeds = np.array([r['seed'] for r in records])
    labels = np.array([sum(r['scores'][0]) - sum(r['scores'][1]) for r in records])
    assert {r['source'] for r in records} == {'self', 'external'}
    split = np.array(['external' if r['source'] == 'external' else fold(r['seed']) for r in records])
    masks = {key: split == key for key in ['train', 'validation', 'test', 'external']}
    partitions = [set(seeds[mask]) for mask in masks.values()]
    assert all(partitions) and sum(map(len, partitions)) == len(set(seeds))
    assert set(Counter(seeds[masks['external']]).values()) == {2}

    def dataset(key):
        mask = masks[key]
        return pool(x[mask], labels[mask], seeds[mask], columns)

    model = CatBoostRegressor(**PARAMS)
    model.fit(dataset('train'), eval_set=dataset('validation'), early_stopping_rounds=60, use_best_model=True)
    # Freeze before computing any predictions on test or external games.
    model.save_model(str(root / 'model.cbm'))
    model = CatBoostRegressor().load_model(str(root / 'model.cbm'))
    flat = x.reshape(-1, len(columns))
    corrected = (model.predict(flat, thread_count=4) - model.predict(mirror(flat), thread_count=4)) * .5
    prediction = x[:, :, 1] + corrected.reshape(len(x), 18)
    prediction.tofile(root / 'predictions.bin')
    base_error, error = x[:, :, 1] - labels[:, None], prediction - labels[:, None]
    importance = model.get_feature_importance(thread_count=4)
    report = dict(params=PARAMS, trees=model.tree_count_, features=len(columns), earlyStopping=60,
                  transitions=sum(g['steps'] for g in records), modelSha256=digest(root / 'model.cbm'),
                  manifestSha256=digest(root / 'manifest.json'), catboost=catboost.__version__,
                  importance=sorted([dict(name=n, value=float(v)) for n, v in zip(columns, importance)],
                                    key=lambda item: -item['value']), splits={})
    for key, mask in masks.items():
        e, b = error[mask], base_error[mask]
        overall = statistics(e, b, seeds[mask])
        report['splits'][key] = dict(
            games=len(e), positions=int(e.size), seeds=len(set(seeds[mask])),
            improved=int((np.abs(e).mean(axis=1) < np.abs(b).mean(axis=1)).sum()),
            overall=overall,
            rounds=[statistics(e[:, i:i+6], b[:, i:i+6], seeds[mask]) for i in range(0, 18, 6)])
        print(key, len(e), overall, flush=True)
    with (root / 'games.csv').open('w', encoding='utf-8-sig', newline='') as table:
        writer = csv.writer(table)
        names = ['家族分', '钱币与印章', '剩余资源', '岁时影响力', '家臣', '武士', '园丁', '总分']
        writer.writerow(['index', 'split', 'seed', 'replay', 'baseMae', 'mae', 'gain'] +
                        [f'座位{seat}{name}' for seat in [0, 1] for name in names])
        for i, game in enumerate(records):
            b, e = np.abs(base_error[i]).mean(), np.abs(error[i]).mean()
            writer.writerow([i+1, split[i], seeds[i], game['replay'], b, e, b-e] +
                            [v for scores in game['scores'] for v in scores + [sum(scores)]])
    with (root / 'positions.csv').open('w', encoding='utf-8-sig', newline='') as table:
        writer = csv.writer(table)
        writer.writerow(['index', 'split', 'seed', 'ply', 'secured', 'heuristic', 'prediction', 'finalMargin'])
        for i in range(len(records)):
            for j in range(18):
                writer.writerow([i+1, split[i], seeds[i], j+1, x[i,j,2], x[i,j,1], prediction[i,j], labels[i]])
    (root / 'metrics.json').write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    train(parser.parse_args().output)
