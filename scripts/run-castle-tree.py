"""Generate, fit and verify the offline Castle value model from recorded replays."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)


def digest(file):
    return hashlib.sha256(Path(file).read_bytes()).hexdigest()


def run(*args):
    subprocess.run(args, check=True)


def build(out, model=False):
    flags = ['-std=c++20', '-O3', '-Wall', '-Wextra', '-Wpedantic', '-Werror']
    if sys.platform == 'darwin':
        sdk = subprocess.check_output(['xcrun', '--show-sdk-path'], text=True).strip()
        headers = Path(sdk, 'usr/include/c++/v1')
        if headers.exists():
            flags.extend(['-isystem', headers])
    if model:
        flags.extend(['-DWC_TREE_MODEL', '-I', out])
    target = out / ('predict' if model else 'extract')
    run(os.environ.get('CXX', 'c++'), *flags, 'scripts/castle-tree-data.cpp', '-o', target)
    return target


def resource_check(manifest, features, predictions):
    """Post-fit diagnostic. Match logs are used only to group external errors."""
    groups = {'next': [], 'own': []}
    for i, record in enumerate(manifest['records']):
        if record['source'] != 'external':
            continue
        file = Path(manifest['match'], 'games', Path(record['replay']).name)
        game = json.loads(file.read_text())
        assert game['scores'] == record['scores'] and game['seed'] == record['seed']
        final = sum(record['scores'][0]) - sum(record['scores'][1])
        moves = game['moves']
        assert len(moves) == 18
        for j, move in enumerate(moves[:-1]):
            if not move['resource']:
                continue
            own = next((k for k in range(j+1, len(moves)) if moves[k]['seat'] == move['seat']), None)
            for group, k in [('next', j+1), ('own', own)]:
                if k is not None:
                    groups[group].append([record['seed'], abs(features[i, k, 1] - final),
                                          abs(predictions[i, k] - final)])
    result = {}
    for key, rows in groups.items():
        if not rows:
            continue
        seed, base, model = np.array(rows).T
        keys, inv = np.unique(seed, return_inverse=True)
        draw = np.random.default_rng(20261215).integers(len(keys), size=(5000, len(keys)))
        deltas = np.bincount(inv, weights=base - model)[draw].sum(axis=1)
        samples = np.bincount(inv)[draw].sum(axis=1)
        result[key] = dict(n=len(rows), base=float(base.mean()), model=float(model.mean()),
                           gain=float((base - model).mean()), ci=np.quantile(deltas/samples, [.025, .975]).tolist())
    return result


def verify(out):
    metrics = json.loads((out / 'metrics.json').read_text())
    assert digest(out / 'model.cbm') == metrics['modelSha256']
    assert digest(out / 'manifest.json') == metrics['manifestSha256']
    manifest = json.loads((out / 'manifest.json').read_text())
    assert digest('native/white_castle.cpp') == manifest['rules']
    run(sys.executable, '-B', 'scripts/export-castle-tree.py', out / 'model.cbm', out / 'castle-tree-weights.hpp')
    run(build(out, True), out / 'replays.bin', out / 'cpp.bin', out / 'cpp-columns.txt')
    assert (out / 'cpp-columns.txt').read_bytes() == (out / 'columns.txt').read_bytes()
    python = np.fromfile(out / 'predictions.bin', dtype=np.float64)
    cpp = np.fromfile(out / 'cpp.bin', dtype=np.float64)
    assert len(cpp) == 18 * len(manifest['records'])
    np.testing.assert_allclose(cpp, python, rtol=0, atol=1e-6, equal_nan=False)
    metrics['cppMaxError'] = float(np.max(np.abs(cpp - python)))
    features = np.memmap(out / 'features.bin', dtype=np.float64, mode='r',
                         shape=(len(manifest['records']), 18, metrics['features']))
    metrics['resourceCheck'] = resource_check(manifest, features, cpp.reshape(-1, 18))
    metrics['weightsSha256'] = digest(out / 'castle-tree-weights.hpp')
    metrics['sources'] = {f: digest(f) for f in ['native/white_castle.cpp', 'scripts/castle-tree-features.hpp',
                          'scripts/castle-tree-value.hpp', 'scripts/castle-tree-data.cpp',
                          'scripts/train-castle-tree.py', 'scripts/export-castle-tree.py',
                          'scripts/prepare-castle-tree.mjs']}
    (out / 'metrics.json').write_text(json.dumps(metrics, indent=2) + '\n')
    print(f"{len(cpp)} predictions checked. Maximum absolute error {metrics['cppMaxError']:.3g} points.")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('out', type=Path)
    parser.add_argument('--history', default='outputs/jaipur-outcome-selfplay-24h-20261122')
    parser.add_argument('--match', default='outputs/linked-search-5647a6f-100-v1')
    parser.add_argument('--verify-only', action='store_true')
    args = parser.parse_args()
    directory = args.out.resolve()
    if not args.verify_only:
        run('node', '--experimental-strip-types', 'scripts/prepare-castle-tree.mjs', directory, args.history, args.match)
        run(build(directory), directory / 'replays.bin', directory / 'features.bin', directory / 'columns.txt')
        run(sys.executable, '-B', '-u', 'scripts/train-castle-tree.py', directory)
    verify(directory)
    run(sys.executable, '-B', 'scripts/report-castle-tree.py', directory)
