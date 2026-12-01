"""Publish day-run scalar summaries. Start with the run directory as the only required argument."""
import argparse
import fcntl
import getpass
import json
import math
import os
from pathlib import Path
import sys
import subprocess
import time
import uuid


SCORE_NAMES = ('family', 'coins_seals', 'resources', 'influence', 'courtiers', 'warriors', 'gardeners')
EVALUATIONS = ('06h', '12h', '18h', 'final')
API_HOST = 'https://api.swanlab.cn'


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def save(path, state):
    temp = path.with_suffix('.tmp')
    state['updatedAt'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    with temp.open('w', encoding='utf-8') as target:
        json.dump(state, target, allow_nan=False, indent=2)
        target.write('\n')
        target.flush()
        os.fsync(target.fileno())
    temp.replace(path)


def score_metrics(prefix, rows):
    if not rows:
        return {}
    if any(len(row) != len(SCORE_NAMES) for row in rows):
        raise ValueError('Expected seven score components')
    means = {f'{prefix}/{name}': sum(column) / len(rows) for name, column in zip(SCORE_NAMES, zip(*rows))}
    means[f'{prefix}/total'] = sum(map(sum, rows)) / len(rows)
    return means


def batch_event(root, batch):
    generation = batch['generation']
    checkpoint = read(root / 'checkpoints' / f'{generation:06}' / 'checkpoint.json')
    if checkpoint['generation'] != generation:
        raise ValueError('Batch/checkpoint generation mismatch')
    info = checkpoint['training']
    values = {'training/generation': generation, 'training/completed_games': batch['lastGame'],
              'training/batch_games': batch['lastGame'] - batch['firstGame'] + 1,
              'training/self_games': batch['selfGames'], 'training/default_games': batch['defaultGames'],
              'training/active_hours': batch['activeSeconds'] / 3600,
              'learning/total_optimizer_steps': checkpoint['optimizerSteps']}
    self_scores, model_scores, default_scores = [], [], []
    model_wins = model_margin = 0
    for game_id in range(batch['firstGame'], batch['lastGame'] + 1):
        game = read(root / 'games' / f'{game_id:08}' / 'scores.json')
        if game['game'] != game_id or not game['cppReplayVerified']:
            raise ValueError('Unverified game')
        scores, seat = game['scores'], game['modelSeat']
        if game['opponent'] == 'self':
            self_scores.extend(scores)
        elif game['opponent'] == 'default':
            model_scores.append(scores[seat])
            default_scores.append(scores[1-seat])
            model_wins += int(game['winner'] == seat)
            model_margin += sum(scores[seat]) - sum(scores[1-seat])
        else:
            raise ValueError('Unknown opponent')
    if len(model_scores) != batch['defaultGames'] or len(self_scores) != 2 * batch['selfGames']:
        raise ValueError('Batch game counts disagree')
    values.update(score_metrics('selfplay_per_seat', self_scores))
    values.update(score_metrics('training_vs_default_model', model_scores))
    values.update(score_metrics('training_vs_default_opponent', default_scores))
    if model_scores:
        values.update({'training_vs_default/model_wins': model_wins,
                       'training_vs_default/model_win_rate': model_wins / len(model_scores),
                       'training_vs_default/model_mean_margin': model_margin / len(model_scores)})
    for field in ('games', 'samples', 'optimizerSteps', 'actionTokens', 'unknownActionTokens'):
        values[f'learning/{field}'] = info[field]
    for when in ('before', 'after'):
        for field in ('outcomeMse', 'brier', 'marginResidualMse', 'loss'):
            values[f'learning_{when}/{field}'] = info[when][field]
    return values


def evaluation_event(report, stage):
    if report['cppReplayed'] != 10 or report['pairedOpenings'] != 5 or len(report['results']) != 10:
        raise ValueError('Incomplete ten-game evaluation')
    # Final uses fresh seeds, so it has a separate series from the repeated monitor set.
    prefix = 'eval_holdout' if stage == 'final' else 'eval_monitor'
    values = {f'{prefix}/{key}': report[key] for key in ('games','modelWins','defaultWins','modelFirstWins',
              'modelSecondWins','modelMean','defaultMean','meanMargin','cppReplayed')}
    values[f'{prefix}/hour'] = 24 if stage == 'final' else int(stage[:-1])
    for who in ('model', 'default'):
        rows = [g['scores'][g['modelSeat'] if who == 'model' else 1-g['modelSeat']] for g in report['results']]
        values.update(score_metrics(f'{prefix}_{who}', rows))
    return values


def events(root, done):
    for path in sorted((root / 'batches').glob('[0-9][0-9][0-9][0-9][0-9][0-9].json')):
        tag = 'generation-' + path.stem
        if tag not in done:
            yield tag, batch_event(root, read(path))
    for stage in EVALUATIONS:
        tag = 'eval-' + stage
        path = root / 'evaluations' / stage / 'match-report.json'
        if tag not in done and path.is_file():
            yield tag, evaluation_event(read(path), stage)


class PublicProjectError(Exception):
    pass


def settings(swanlab):
    return swanlab.Settings(interactive=False, terminal=swanlab.Settings.Terminal(proxy_type='none'),
        probe=swanlab.Settings.Probe(hardware=False, runtime=False, requirements=False, conda=False,
                                    git=False, swanlab=False, monitor=False))


def ensure_private(api, project):
    path = f'{api.username}/{project}'
    entity = api.project(path)
    if not entity.project_id:
        api.create_project(name=project, visibility='PRIVATE')
        entity = api.project(path)
    if not entity.project_id:
        raise ConnectionError('Project status unavailable')
    if entity.visibility != 'PRIVATE':
        raise PublicProjectError('Select a private project')
    return path


def missing_values(remote, values, step):
    observed = remote.summary(keys=list(values))
    missing = {}
    for key, expected in values.items():
        entry = observed.get(key, {})
        if entry.get('step') == step and isinstance(entry.get('value'), (float, int)):
            if math.isclose(expected, entry['value'], rel_tol=1e-6, abs_tol=1e-8):
                continue
        missing[key] = expected
    return missing


def publish(run, remote, path, state, tag, values):
    if not all(type(value) in (float, int) and math.isfinite(value) for value in values.values()):
        raise ValueError('Only finite scalar metrics are supported')
    pending = state.get('pending')
    if pending:
        if tag != pending['tag'] or values != pending['values']:
            raise ValueError('Committed training input changed during an upload')
    else:
        pending = {'tag': tag, 'step': len(state['confirmed']) + 1, 'values': values}
        state['pending'] = pending
        save(path, state)
    step = pending['step']
    missing = missing_values(remote, values, step)
    if missing:
        run.log(missing, step=step)
        # log() queues local data. Advance only after every scalar is visible on the server.
        for delay in (2, 4, 8, 16, 25, 35):
            time.sleep(delay)
            if not missing_values(remote, values, step):
                break
        else:
            raise TimeoutError('Cloud acknowledgement pending')
    state['confirmed'].append(tag)
    state.pop('pending')
    save(path, state)


def session(root, swanlab, api_key, path, state):
    swanlab.login(api_key=api_key, host=API_HOST, save=False, relogin=True, timeout=20)
    api = swanlab.Api(api_key=api_key, host=API_HOST)
    project_path = ensure_private(api, state['project'])
    run = swanlab.init(workspace=api.username, project=state['project'], name=root.name, public=False,
                       mode='online', id=state['runId'], resume='allow', config={}, callbacks=[],
                       log_dir=str(root / 'swanlab-sdk' / 'logs'), settings=settings(swanlab))
    try:
        if run.mode != 'online' or run.id != state['runId']:
            raise ConnectionError('Online session unavailable')
        remote = api.run(f'{project_path}/{run.id}')
        state.update(status='online', url=run.url)
        state.pop('lastErrorType', None)
        save(path, state)
        while True:
            pending = state.get('pending')
            if pending:
                publish(run, remote, path, state, pending['tag'], pending['values'])
            for tag, values in events(root, set(state['confirmed'])):
                publish(run, remote, path, state, tag, values)
            local = root / 'state.json'
            if local.exists() and read(local).get('phase') == 'complete':
                # Rescan after the completion marker since files can appear during the first scan.
                for tag, values in events(root, set(state['confirmed'])):
                    publish(run, remote, path, state, tag, values)
                if 'eval-final' not in state['confirmed']:
                    raise FileNotFoundError('Waiting for final evaluation')
                break
            time.sleep(15)
    finally:
        run.finish()
    state['status'] = 'complete'
    save(path, state)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run', type=Path)
    parser.add_argument('--project', default='white-castle-value-selfplay')
    parser.add_argument('--standby', action='store_true', help='Detach a backup uploader that resumes after the active uploader releases its lock')
    parser.add_argument('--wait-for-active', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    root = args.run.resolve(strict=True)
    path = root / 'swanlab.json'
    sdkdir = root / 'swanlab-sdk'
    sdkdir.mkdir(exist_ok=True)
    if args.standby:
        key = getpass.getpass('SwanLab API key: ') if sys.stdin.isatty() else sys.stdin.readline().strip()
        if not key:
            raise SystemExit('No credential supplied on stdin')
        with (sdkdir / 'standby.log').open('a') as log:
            proc = subprocess.Popen([sys.executable, '-B', str(Path(__file__).resolve()), str(root),
                                     '--project', args.project, '--wait-for-active'],
                                    stdin=subprocess.PIPE, stdout=log, stderr=log, start_new_session=True)
            proc.stdin.write((key+'\n').encode())
            proc.stdin.close()
        print(f'Background uploader {proc.pid}', flush=True)
        return
    with (sdkdir / '.uploader.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX if args.wait_for_active else fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = read(path) if path.exists() else {'project': args.project, 'runId': uuid.uuid4().hex[:16],
                                                   'confirmed': [], 'status': 'starting'}
        if state['project'] != args.project:
            raise SystemExit('Output run already bound to another project')
        if state['status'] == 'complete':
            return
        save(path, state)
        # Keep SDK probes and settings discovery outside the training project.
        for key in list(os.environ):
            if key.startswith('SWANLAB_'):
                del os.environ[key]
        os.environ['SWANLAB_ROOT'] = str(sdkdir)
        os.environ['SWANLAB_CONFIG_DIR'] = str(sdkdir / 'config')
        os.chdir(sdkdir)
        import swanlab
        key = getpass.getpass('SwanLab API key: ') if sys.stdin.isatty() else sys.stdin.readline().strip()
        if not key:
            raise SystemExit('No credential supplied on stdin')
        delay = 10
        while True:
            try:
                session(root, swanlab, key, path, state)
                return
            except PublicProjectError:
                state['status'] = 'private-project-required'
                save(path, state)
                raise SystemExit('The requested project is public')
            except Exception as error:
                state['status'] = 'retrying'
                state['lastErrorType'] = type(error).__name__
                save(path, state)
                time.sleep(delay)
                delay = min(delay * 2, 120)


if __name__ == '__main__':
    main()
