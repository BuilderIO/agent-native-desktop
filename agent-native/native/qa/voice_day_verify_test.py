"""Synthetic verifier tests; these never represent an app walk."""
import importlib.util
import tempfile
import datetime as dt
import hashlib
from unittest.mock import patch
from types import SimpleNamespace
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).with_name('voice_day_verify.py')
spec = importlib.util.spec_from_file_location('voice_day_verify', MODULE_PATH)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class EvidenceGateTest(unittest.TestCase):
    def test_missing_receipt_cannot_pass(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaisesRegex(ValueError, 'NOT RUN'):
                module.load_receipt(Path(folder) / 'desktop.json')

    def test_missing_build_or_wrong_surface_cannot_pass(self):
        errors = module.validate({}, 'desktop', '', Path('/missing/gate'))
        self.assertTrue(any('sourceSha' in error for error in errors))
        self.assertTrue(any('surface' in error for error in errors))

    def test_native_requires_real_keys_paste_focus_and_bundle(self):
        required = module.required_steps('desktop')
        for step in ['hold-release-textedit', 'hold-release-chrome', 'hold-release-slack',
                     'widget-focus-and-states', 'hands-free-toggle', 'settings-restart']:
            self.assertIn(step, required)
        errors = module.validate({}, 'desktop', 'a' * 40, Path('/missing/gate'))
        self.assertTrue(any('notarized' in error for error in errors))

    def test_web_requires_native_surface_separation(self):
        for surface in ['direct', 'dispatch']:
            self.assertIn('no-native-widget-mirror', module.required_steps(surface))
            self.assertNotIn('hold-release-textedit', module.required_steps(surface))

    def test_changed_evidence_is_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'proof.json'
            path.write_text('{}')
            with self.assertRaisesRegex(ValueError, 'hash'):
                module.verify_file({'path': str(path), 'sha256': '0' * 64})

    def test_naive_timestamp_is_rejected_not_crashed(self):
        errors = module.validate({'capturedAt': '2026-11-03T12:00:00'}, 'direct', 'a' * 40, Path('/missing/gate'))
        self.assertTrue(any('timezone' in error for error in errors))

    def test_complete_synthetic_schema_and_negative_mutations(self):
        # Mock gate result tests validation only, never produces acceptance receipts.
        with tempfile.TemporaryDirectory() as folder:
            proof = Path(folder) / 'proof.json'
            proof.write_text('{"fixture": true}')
            evidence = {'path': str(proof), 'sha256': hashlib.sha256(proof.read_bytes()).hexdigest()}
            receipt = {
                'surface': 'direct', 'sourceSha': 'a' * 40,
                'realAccount': True, 'synthetic': False,
                'capturedAt': dt.datetime.now(dt.timezone.utc).isoformat(),
                'cleanupVerified': True, 'leftoverQaItems': 0,
                'disabledScan': {'count': 0, 'evidence': evidence},
                'steps': [{'id': step, 'result': 'pass', 'originalObserved': True,
                           'originalProvenance': 'running-app-capture', 'evidence': evidence,
                           'visualGateFolder': folder}
                          for step in sorted(module.required_steps('direct'))],
            }
            with patch.object(module.subprocess, 'run', return_value=SimpleNamespace(returncode=0)):
                self.assertEqual(module.validate(receipt, 'direct', 'a' * 40, proof), [])
                receipt['steps'][0]['originalProvenance'] = 'source-reconstruction'
                self.assertTrue(any('provenance' in e for e in module.validate(receipt, 'direct', 'a' * 40, proof)))
                receipt['steps'][0]['originalProvenance'] = 'running-app-capture'
                receipt['disabledScan']['count'] = 1
                self.assertTrue(any('disabled feature' in e for e in module.validate(receipt, 'direct', 'a' * 40, proof)))
                receipt['disabledScan']['count'] = 0
            with patch.object(module.subprocess, 'run', return_value=SimpleNamespace(returncode=1)):
                self.assertTrue(any('gate failed' in e for e in module.validate(receipt, 'direct', 'a' * 40, proof)))


if __name__ == '__main__':
    unittest.main()
