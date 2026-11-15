"""Validate real daily-user evidence. This command never drives or simulates an app."""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

SURFACES = {'direct', 'dispatch', 'desktop'}
COMMON = {
    'connect-account', 'open-existing-history', 'chrome-menus', 'account-switcher',
    'settings', 'daily-dictation-actions', 'edit-existing-content', 'provider-error-retry',
    'plain-app-url', 'default-model-cost', 'no-disabled-features', 'qa-cleanup',
}
NATIVE = {
    'permissions-status-retry', 'model-download-progress', 'shortcut-and-guided-sample',
    'hold-release-textedit', 'hold-release-chrome', 'hold-release-slack',
    'hands-free-toggle', 'widget-focus-and-states', 'menu-bar-actions',
    'settings-restart', 'history-copy',
}


def required_steps(surface):
    return COMMON | (NATIVE if surface == 'desktop' else {'no-native-widget-mirror'})


def load_receipt(path):
    if not path.is_file():
        raise ValueError('NOT RUN: missing real daily-user receipt: ' + str(path))
    value = json.loads(path.read_text())
    if not isinstance(value, dict):
        raise ValueError('receipt must be an object')
    return value


def verify_file(proof):
    if not isinstance(proof, dict):
        raise ValueError('missing machine evidence')
    path = Path(proof.get('path', ''))
    if not path.is_file():
        raise ValueError('missing machine evidence file')
    if hashlib.sha256(path.read_bytes()).hexdigest() != proof.get('sha256'):
        raise ValueError('machine evidence hash mismatch')


def validate(receipt, surface, expected_sha, visual_gate):
    errors = []
    if surface not in SURFACES or receipt.get('surface') != surface:
        errors.append('missing or mismatched surface')
    if not re.fullmatch(r'[0-9a-f]{40}', expected_sha) or receipt.get('sourceSha') != expected_sha:
        errors.append('missing or mismatched sourceSha/QA_SHA')
    if receipt.get('realAccount') is not True or receipt.get('synthetic') is not False:
        errors.append('real account and non-synthetic execution not established')
    try:
        captured = dt.datetime.fromisoformat(receipt['capturedAt'])
        if captured.tzinfo is None:
            errors.append('capturedAt requires timezone')
        elif not dt.timedelta(0) <= dt.datetime.now(dt.timezone.utc) - captured <= dt.timedelta(hours=24):
            errors.append('walk stale or in future')
    except (KeyError, ValueError, TypeError):
        errors.append('missing or invalid capturedAt')
    if surface == 'desktop':
        bundle = receipt.get('bundle', {})
        if not isinstance(bundle, dict) or not (
            str(bundle.get('ciRun', '')).isdigit()
            and isinstance(bundle.get('artifactName'), str)
            and bundle['artifactName'].endswith('-notarized')
            and bundle.get('sourceSha') == expected_sha
            and bundle.get('installedQaCopy') is True
            and isinstance(bundle.get('installedAppPath'), str)
            and Path(bundle['installedAppPath']).parent.name == 'QA'
            and Path(bundle['installedAppPath']).suffix == '.app'
            and re.fullmatch(r'[0-9a-f]{64}', str(bundle.get('asarSha256', '')))
        ):
            errors.append('installed notarized QA bundle binding missing')
        else:
            try:
                verify_file(bundle.get('verification'))
            except (ValueError, OSError, TypeError) as error:
                errors.append('bundle: ' + str(error))
    steps = receipt.get('steps', [])
    if not isinstance(steps, list) or any(not isinstance(step, dict) for step in steps):
        steps = []
        errors.append('steps must be objects')
    ids = [step.get('id') for step in steps]
    if any(not isinstance(label, str) for label in ids):
        errors.append('invalid step id')
    elif len(ids) != len(set(ids)) or set(ids) != required_steps(surface):
        errors.append('required steps missing, duplicated or unexpected')
    for step in steps:
        label = str(step.get('id', 'unknown'))
        if step.get('result') != 'pass' or step.get('originalObserved') is not True:
            errors.append(label + ': real original behavior not proven')
        if step.get('originalProvenance') not in {'running-app-capture', 'user-supplied-capture'}:
            errors.append(label + ': original provenance missing; source reconstruction is insufficient')
        try:
            verify_file(step.get('evidence'))
        except (ValueError, OSError, TypeError) as error:
            errors.append(label + ': ' + str(error))
        folder = step.get('visualGateFolder')
        if not isinstance(folder, str) or not Path(folder).is_dir() or not visual_gate.is_file():
            errors.append(label + ': real-app visual comparison unavailable')
        else:
            try:
                result = subprocess.run([sys.executable, '-I', str(visual_gate), folder],
                                        capture_output=True, text=True, timeout=60)
                if result.returncode:
                    errors.append(label + ': real-app visual gate failed')
            except (OSError, subprocess.TimeoutExpired):
                errors.append(label + ': visual gate could not run')
    scan = receipt.get('disabledScan', {})
    if not isinstance(scan, dict) or type(scan.get('count')) is not int or scan.get('count') != 0:
        errors.append('disabled feature count missing or nonzero')
    else:
        try:
            verify_file(scan.get('evidence'))
        except (ValueError, OSError, TypeError) as error:
            errors.append('disabled scan: ' + str(error))
    if receipt.get('cleanupVerified') is not True or type(receipt.get('leftoverQaItems')) is not int or receipt.get('leftoverQaItems') != 0:
        errors.append('QA cleanup readback missing or leftovers remain')
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--receipts', type=Path, required=True)
    parser.add_argument('--visual-gate', type=Path, required=True)
    args = parser.parse_args()
    surface = os.environ.get('QA_SURFACE', '')
    if surface not in SURFACES:
        sys.exit('NOT RUN: QA_SURFACE must be direct, dispatch or desktop')
    try:
        receipt = load_receipt(args.receipts / (surface + '.json'))
        errors = validate(receipt, surface, os.environ.get('QA_SHA', ''), args.visual_gate)
    except (ValueError, OSError, TypeError) as error:
        sys.exit(str(error))
    if errors:
        sys.exit('FAIL: ' + '; '.join(errors))
    print('PASS: current real-account walk evidence verified for ' + surface)


if __name__ == '__main__':
    main()
