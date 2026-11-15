import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import time
import unittest
from unittest import mock
import zlib

SPEC = importlib.util.spec_from_file_location('matrix', Path(__file__).with_name('matrix.py'))
matrix = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(matrix)


def png(value, width=123, height=152):
    def chunk(kind, data):
        return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))
    rows = (bytes([0]) + bytes([value, 0, 0]) * width) * height
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!2I5B', width, height, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))


class MatrixTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.queue = self.root / 'QUEUE.md'
        self.queue.write_text('# States\n- notice\n- nub\n')
        self.run = matrix.initialize(self.root / 'run', self.queue, 'synthetic-account', 'synthetic-range')
        for state in ('notice', 'nub'):
            for side, value in (('original', 20), ('ours', 40)):
                folder = self.run / state / side
                folder.mkdir(parents=True)
                (folder / 'base.png').write_bytes(png(value))
                (folder / 'hover-0.png').write_bytes(png(value + 1))
                stamp = time.time()
                metadata = {'run': self.run.name, 'nonce': json.loads((self.run / 'run.json').read_text())['nonce'], 'state': state, 'side': side,
                            'account': 'synthetic-account', 'dateRange': 'synthetic-range',
                            'capturedAt': stamp, 'endedAt': stamp, 'pid': 123 if side == 'original' else 124,
                            'window': 1, 'version': 'synthetic-1', 'bundleId': 'test.' + side,
                            'bounds': {'x': 1, 'y': 1, 'width': 123, 'height': 152},
                            'controls': [{'role': 'AXButton', 'name': 'Start'}],
                            'axComplete': True, 'hoverPoints': [[10, 10]], 'axFrames': {},
                            'frames': {'base.png': matrix.digest(folder / 'base.png'),
                                       'hover-0.png': matrix.digest(folder / 'hover-0.png')}}
                for name in ('base.png', 'hover-0.png'):
                    ax = dict(metadata, hover=name != 'base.png', hoverPoint=[10, 10])
                    path = folder / f'{name}.ax.json'
                    path.write_text(json.dumps(ax))
                    metadata['axFrames'][name] = matrix.digest(path)
                (folder / 'capture.json').write_text(json.dumps(metadata))

    def check(self):
        return matrix.verify(self.run, self.queue)

    def mutate(self, change, state='notice', side='original'):
        path = self.run / state / side / 'capture.json'
        value = json.loads(path.read_text())
        change(value)
        path.write_text(json.dumps(value))

    def test_complete_synthetic_matrix(self):
        self.assertEqual(self.check()['verdict'], 'PASS')
        self.assertEqual(self.check()['states'], 2)

    def test_one_original_removed_fails(self):
        (self.run / 'notice/original/base.png').unlink()
        self.assertEqual(self.check()['verdict'], 'FAIL')

    def test_every_queued_state_required(self):
        self.queue.write_text(self.queue.read_text() + '- settings\n')
        self.assertEqual(self.check()['verdict'], 'FAIL')

    def test_stale_or_wrong_run_account_range_ax_hover_and_bounds_fail(self):
        cases = [lambda m: m.update(capturedAt=time.time()-301),
                 lambda m: m.update(run='previous'), lambda m: m.update(account='other'),
                 lambda m: m.update(dateRange='other'), lambda m: m.update(axComplete=False),
                 lambda m: m.update(controls=[]), lambda m: m.update(hoverPoints=[]),
                 lambda m: m.update(bounds={'x': 0, 'y': 0, 'width': 0, 'height': 152}),
                 lambda m: m['controls'][0].update(role=''),
                 lambda m: m['frames'].update({'base.png': 'wrong'}),
                 lambda m: m.update(version=''), lambda m: m.update(endedAt=time.time()+10000),
                 lambda m: m.update(nonce='previous')]
        path = self.run / 'notice/original/capture.json'
        before = path.read_text()
        for change in cases:
            with self.subTest(change=change):
                path.write_text(before)
                self.mutate(change)
                self.assertEqual(self.check()['verdict'], 'FAIL')

    def test_copied_original_and_wrong_dimensions_fail(self):
        original = self.run / 'notice/original/base.png'
        ours = self.run / 'notice/ours/base.png'
        ours.write_bytes(original.read_bytes())
        self.mutate(lambda m: m['frames'].update({'base.png': matrix.digest(ours)}), side='ours')
        self.assertEqual(self.check()['verdict'], 'FAIL')

    def test_empty_queue_and_path_escape_rejected(self):
        for text in ('# Empty', '- ../../elsewhere', '- notice\n- notice'):
            self.queue.write_text(text)
            with self.assertRaises(ValueError):
                matrix.read_queue(self.queue)

    def test_partial_packet_fails_without_crashing(self):
        (self.run / 'nub/ours/capture.json').write_text('{}')
        self.assertEqual(self.check()['verdict'], 'FAIL')

    def test_missing_ax_and_small_image_fail(self):
        path = self.run / 'notice/original/base.png.ax.json'
        path.unlink()
        self.assertEqual(self.check()['verdict'], 'FAIL')
        # Restore fixture in a separate test run before testing the independent dimension guard.

    def test_tiny_image_with_correct_hash_still_fails(self):
        path = self.run / 'notice/original/base.png'
        path.write_bytes(png(20, 1, 1))
        self.mutate(lambda m: m['frames'].update({'base.png': matrix.digest(path)}))
        self.assertEqual(self.check()['verdict'], 'FAIL')

    def test_capture_refusal_publishes_no_final_packet(self):
        self.queue.write_text('- prepared\n')
        root = matrix.initialize(self.root / 'capture', self.queue, 'account', 'range')
        with mock.patch.object(matrix.subprocess, 'run', side_effect=matrix.subprocess.CalledProcessError(1, ['helper'])):
            with self.assertRaises(matrix.subprocess.CalledProcessError):
                matrix.capture(root, self.queue, 'prepared', 'ours', Path('helper'), 124, 1, 'test.ours', [[10, 10]])
        self.assertFalse((root / 'prepared/ours/capture.json').exists())

    def test_capture_contract_and_target_mismatch(self):
        self.queue.write_text('- prepared\n')
        for scenario in ('success', 'mismatch', 'missing-image'):
            with self.subTest(scenario=scenario):
                root = matrix.initialize(self.root / scenario, self.queue, 'account', 'range')
                source = json.loads((self.run / 'notice/ours/capture.json').read_text())
                def helper(command, **kwargs):
                    if command[1] == '--cursor':
                        return matrix.subprocess.CompletedProcess(command, 0, '[1, 2]')
                    if command[1] == '--restore':
                        return matrix.subprocess.CompletedProcess(command, 0, '')
                    source.update(capturedAt=time.time(), endedAt=time.time(), hover=len(command) == 7)
                    source['hoverPoint'] = [10, 10]
                    if scenario == 'mismatch':
                        source['pid'] = 999
                    if scenario != 'missing-image':
                        Path(command[4]).write_bytes(png(20))
                    return matrix.subprocess.CompletedProcess(command, 0, json.dumps(source))
                with mock.patch.object(matrix.subprocess, 'run', side_effect=helper):
                    if scenario == 'success':
                        matrix.capture(root, self.queue, 'prepared', 'ours', Path('helper'), 124, 1, 'test.ours', [[10, 10]])
                        self.assertTrue((root / 'prepared/ours/capture.json').exists())
                    else:
                        with self.assertRaises((ValueError, OSError)):
                            matrix.capture(root, self.queue, 'prepared', 'ours', Path('helper'), 124, 1, 'test.ours', [[10, 10]])
                        self.assertFalse((root / 'prepared/ours/capture.json').exists())

    def test_hover_timeout_restores_cursor_and_publishes_no_packet(self):
        self.queue.write_text('- prepared\n')
        root = matrix.initialize(self.root / 'timeout', self.queue, 'account', 'range')
        source = json.loads((self.run / 'notice/ours/capture.json').read_text())
        restored = []
        def helper(command, **kwargs):
            if command[1] == '--cursor':
                return matrix.subprocess.CompletedProcess(command, 0, '[17, 18]')
            if command[1] == '--restore':
                restored.append(command[2:])
                return matrix.subprocess.CompletedProcess(command, 0, '')
            if len(command) == 7:
                raise matrix.subprocess.TimeoutExpired(command, 20)
            source.update(capturedAt=time.time(), endedAt=time.time(), hover=False)
            Path(command[4]).write_bytes(png(20))
            return matrix.subprocess.CompletedProcess(command, 0, json.dumps(source))
        with mock.patch.object(matrix.subprocess, 'run', side_effect=helper):
            with self.assertRaises(matrix.subprocess.TimeoutExpired):
                matrix.capture(root, self.queue, 'prepared', 'ours', Path('helper'), 124, 1, 'test.ours', [[10, 10]])
        self.assertEqual(restored, [['17', '18']])
        self.assertFalse((root / 'prepared/ours/capture.json').exists())


if __name__ == '__main__':
    unittest.main()
