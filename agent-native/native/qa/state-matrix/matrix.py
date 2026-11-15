"""Collect native matched-state evidence; completeness is not visual acceptance."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import subprocess
import time
import uuid


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def interval(m, run, now):
    start, end = m['capturedAt'], m['endedAt']
    if not all(math.isfinite(v) for v in (start, end)) or not run['startedAt'] <= start <= end <= now + 2 or now-start > 86400 or end-start > 30:
        raise ValueError('capture interval not fresh/bounded in this run')


def native(m):
    if not m['version'] or not m['bundleId'] or m['pid'] <= 0 or m['window'] <= 0:
        raise ValueError('missing process/build binding')
    b = m['bounds']
    if not all(math.isfinite(b[k]) for k in ('x', 'y', 'width', 'height')) or min(b['width'], b['height']) <= 0:
        raise ValueError('invalid window bounds')
    if m['axComplete'] is not True or not m['controls']:
        raise ValueError('AX controls missing/incomplete')
    if any(not c.get('role', '').startswith('AX') or not isinstance(c.get('name'), str) for c in m['controls']):
        raise ValueError('AX role/name missing')


def read_queue(path):
    states = [line[2:].strip() for line in path.read_text().splitlines() if line.startswith('- ')]
    if not states or len(set(states)) != len(states) or any(
            not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', state) for state in states):
        raise ValueError('queue must contain unique plain slug bullets')
    return states


def write(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n')


def initialize(root, queue, account, date_range):
    states = read_queue(queue)
    root.mkdir(parents=True, exist_ok=False)
    write(root / 'run.json', {'run': root.name, 'nonce': str(uuid.uuid4()),
                            'startedAt': time.time(), 'account': account,
                            'dateRange': date_range, 'queueHash': digest(queue), 'states': states})
    return root


def verify(root, queue):
    states = read_queue(queue)
    errors = []
    run = json.loads((root / 'run.json').read_text())
    if run['queueHash'] != digest(queue) or run['states'] != states:
        errors.append('queue changed since run initialization')
    now = time.time()
    for state in states:
        pair = []
        for side in ('original', 'ours'):
            label = f'{state}/{side}'
            try:
                folder = root / state / side
                m = json.loads((folder / 'capture.json').read_text())
                for key, expected in [('run', run['run']), ('state', state), ('side', side),
                                      ('account', run['account']), ('dateRange', run['dateRange']), ('nonce', run['nonce'])]:
                    if m[key] != expected:
                        raise ValueError(f'wrong {key}')
                interval(m, run, now)
                native(m)
                b = m['bounds']
                if not m['hoverPoints']:
                    raise ValueError('hover points missing')
                for point in m['hoverPoints']:
                    if len(point) != 2 or not (b['x'] <= point[0] < b['x']+b['width'] and b['y'] <= point[1] < b['y']+b['height']):
                        raise ValueError('hover outside window')
                names = ['base.png'] + [f'hover-{i}.png' for i in range(len(m['hoverPoints']))]
                for name in names:
                    frame = folder / name
                    data = frame.read_bytes()
                    if (len(data) < 45 or data[:8] != b'\x89PNG\r\n\x1a\n' or
                            data[12:16] != b'IHDR' or min(struct.unpack('!II', data[16:24])) < 1 or
                            data[-8:-4] != b'IEND' or digest(frame) != m['frames'][name]):
                        raise ValueError(f'invalid/changed frame {name}')
                    pixels = struct.unpack('!II', data[16:24])
                    scale = pixels[0] / b['width']
                    if not 1 <= scale <= 4 or abs(pixels[1] - b['height'] * scale) > 1:
                        raise ValueError('image pixel dimensions inconsistent with native bounds')
                    ax_path = folder / f'{name}.ax.json'
                    if digest(ax_path) != m['axFrames'][name]:
                        raise ValueError('changed AX snapshot')
                    ax = json.loads(ax_path.read_text())
                    interval(ax, run, now)
                    native(ax)
                    for key in ('pid', 'window', 'bundleId', 'version', 'bounds'):
                        if ax[key] != m[key]:
                            raise ValueError(f'frame {key} differs from capture')
                    if not m['capturedAt'] <= ax['capturedAt'] <= ax['endedAt'] <= m['endedAt']:
                        raise ValueError('frame outside capture interval')
                    if ax['hover'] != (name != 'base.png'):
                        raise ValueError('wrong hover frame')
                    if name != 'base.png' and ax['hoverPoint'] != m['hoverPoints'][names.index(name)-1]:
                        raise ValueError('actual hover position differs from requested point')
                pair.append(m)
            except (OSError, ValueError, KeyError, TypeError, OverflowError) as error:
                errors.append(f'{label}: {error}')
        if len(pair) == 2:
            if max(m['endedAt'] for m in pair) - min(m['capturedAt'] for m in pair) > 300:
                errors.append(f'{state}: pair more than five minutes apart')
            if pair[0]['frames']['base.png'] == pair[1]['frames']['base.png']:
                errors.append(f'{state}: identical original/ours frame')
            if pair[0]['pid'] == pair[1]['pid']:
                errors.append(f'{state}: original and ours are the same process')
            for dimension in ('width', 'height'):
                if pair[0]['bounds'][dimension] != pair[1]['bounds'][dimension]:
                    errors.append(f'{state}: mismatched window {dimension}')
    return {'verdict': 'FAIL' if errors else 'PASS', 'kind': 'capture-completeness-only',
            'states': len(states), 'queueHash': digest(queue), 'run': run['run'], 'errors': errors}


def capture(root, queue, state, side, helper, pid, window, bundle_id, points):
    """Only captures an already prepared state. Never launches, focuses or logs in."""
    run = json.loads((root / 'run.json').read_text())
    if state not in read_queue(queue) or digest(queue) != run['queueHash']:
        raise ValueError('state/queue not bound to this run')
    folder = root / state / side
    folder.mkdir(parents=True, exist_ok=False)
    started = time.time()
    command = [str(helper), str(pid), str(window), bundle_id]
    # Native helper verifies PID + bundle + window and refuses incomplete AX reads.
    m = None
    for index in range(-1, len(points)):
        name = 'base.png' if index == -1 else f'hover-{index}.png'
        args = command + [str(folder / name)]
        if index >= 0:
            args += [str(v) for v in points[index]]
        cursor = None
        if index >= 0:
            cursor = json.loads(subprocess.run([str(helper), '--cursor'], check=True,
                                               capture_output=True, text=True, timeout=5).stdout)
            if len(cursor) != 2 or not all(math.isfinite(v) for v in cursor):
                raise ValueError('invalid cursor restoration point')
        try:
            current = json.loads(subprocess.run(args, check=True, capture_output=True, text=True, timeout=20).stdout)
        finally:
            # Also restores when the snapshot helper times out before its own defer can run.
            if cursor is not None:
                subprocess.run([str(helper), '--restore', *map(str, cursor)], check=True,
                               capture_output=True, text=True, timeout=5)
        native(current)
        interval(current, run, time.time())
        if current['pid'] != pid or current['window'] != window or current['bundleId'] != bundle_id:
            raise ValueError('helper captured wrong target')
        if m is None:
            m = dict(current)
            m.update(run=run['run'], nonce=run['nonce'], state=state, side=side, account=run['account'],
                     dateRange=run['dateRange'], capturedAt=started, hoverPoints=points, frames={}, axFrames={})
        if any(current[k] != m[k] for k in ('pid', 'window', 'bundleId', 'version', 'bounds')):
            raise ValueError('window/build changed during capture')
        m['frames'][name] = digest(folder / name)
        write(folder / f'{name}.ax.json', current)
        m['axFrames'][name] = digest(folder / f'{name}.ax.json')
    m['endedAt'] = time.time()
    write(folder / 'capture.json', m)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('init', 'capture', 'verify'))
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--queue', type=Path, required=True)
    parser.add_argument('--account', help='opaque same-account label, never credentials')
    parser.add_argument('--date-range')
    parser.add_argument('--state')
    parser.add_argument('--side', choices=('original', 'ours'))
    parser.add_argument('--helper', type=Path)
    parser.add_argument('--pid', type=int)
    parser.add_argument('--window', type=int)
    parser.add_argument('--bundle-id')
    parser.add_argument('--hover', action='append', help='absolute x,y; repeat for each hover frame')
    args = parser.parse_args()
    try:
        if args.operation == 'init':
            if not args.account or not args.date_range:
                raise ValueError('account and date-range required')
            initialize(args.run, args.queue, args.account, args.date_range)
        elif args.operation == 'capture':
            if not all((args.state, args.side, args.helper, args.pid, args.window, args.bundle_id, args.hover)):
                raise ValueError('capture requires state, side, helper, pid, window, bundle-id, hover')
            points = [[float(v) for v in point.split(',')] for point in args.hover]
            capture(args.run, args.queue, args.state, args.side, args.helper,
                    args.pid, args.window, args.bundle_id, points)
        else:
            result = verify(args.run, args.queue)
            write(args.run / 'matrix-result.json', result)
            print(json.dumps(result, indent=2))
            return 0 if result['verdict'] == 'PASS' else 1
        return 0
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        # Do not print subprocess output (may contain private app content).
        print(json.dumps({'verdict': 'FAIL', 'errorType': type(error).__name__}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
