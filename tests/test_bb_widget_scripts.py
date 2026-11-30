"""The two bb Widget scripts, run against stand-in bb, Xcode and device tools."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

EXTRA = Path(__file__).resolve().parents[1] / 'extras' / 'bb-widget'
TOKEN = 'a1b2c3d4' * 8
LOGGER = '''#!/usr/bin/env python3
import json, os, sys
name = os.path.basename(sys.argv[0])
with open(os.environ['TEST_CALLS'], 'a') as f: f.write(json.dumps([name] + sys.argv[1:]) + '\\n')
if name == 'bb' and sys.argv[1:] == ['plugin', 'list']: print(os.environ.get('TEST_PLUGINS', ''))
if name == 'xcodebuild':
    out = sys.argv[sys.argv.index('-derivedDataPath') + 1]
    if os.environ.get('TEST_NO_APP') != '1': os.makedirs(os.path.join(out, 'Build/Products/Debug-iphoneos/BBWidget.app'), exist_ok=True)
if name == 'xcrun' and 'launch' in sys.argv:
    print('Launched with ' + ' '.join(sys.argv[1:]))
    sys.exit(int(os.environ.get('TEST_FAIL_LAUNCH', '0')))
if name == 'bb' and sys.argv[1:3] == ['duo-layout', 'widget']: sys.exit(int(os.environ.get('TEST_FAIL_CHECK', '0')))
sys.exit(int(os.environ.get('TEST_FAIL_' + name.upper(), '0')))
'''
DUO = 'duo-layout@0.5.0  running\n  source: git:https://example.com/repo.git@main'


class ScriptTest(unittest.TestCase):
    def run_script(self, script, *flags, code=0, signing=None, token=True, tools=('bb', 'xcrun', 'xcodebuild', 'xcodegen'), **values):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bins = root / 'bin'; bins.mkdir()
            for name in tools:
                p = bins / name; p.write_text(LOGGER); p.chmod(0o755)
            app = root / 'bb-widget'; (app / 'Config').mkdir(parents=True)
            for name in ('mac-setup.sh', 'phone-install.sh'): shutil.copy(EXTRA / name, app / name)
            (app / 'project.yml').write_text('name: BBWidget\n')
            if signing is not None: (app / 'Config' / 'Signing.xcconfig').write_text(signing)
            home = root / 'home'; (home / '.navaigate').mkdir(parents=True)
            if token: (home / '.navaigate' / 'health-ingest.token').write_text(TOKEN + '\n')
            log = root / 'calls.jsonl'
            path = str(bins) + os.pathsep + '/usr/bin:/bin'
            env = dict(PATH=path, HOME=str(home), TEST_CALLS=str(log), BB_WIDGET_BUILD_DIR=str(root / 'build'), **values)
            result = subprocess.run(['/bin/bash', str(app / script), *flags], env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, code, result.stdout + result.stderr)
            self.signing = (app / 'Config' / 'Signing.xcconfig').read_text() if (app / 'Config' / 'Signing.xcconfig').exists() else None
            calls = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
            return calls, result.stdout + result.stderr

    # ---- mac-setup.sh

    def test_mac_setup_switches_the_portal_on_then_makes_the_token_then_shows_the_checklist(self):
        calls, out = self.run_script('mac-setup.sh', TEST_PLUGINS=DUO)
        self.assertEqual(calls[1:], [['bb', 'plugin', 'config', 'duo-layout', 'set', 'widgetPortal', 'true'],
                                     ['bb', 'plugin', 'reload', 'duo-layout'], ['bb', 'duo-layout', 'token'], ['bb', 'duo-layout', 'widget']])
        self.assertIn("never anything to bb's own port", out)

    def test_mac_setup_passes_the_address_on_and_copies_only_when_asked(self):
        calls, _ = self.run_script('mac-setup.sh', '--address', 'https://w.example.com/now', '--copy-token', TEST_PLUGINS=DUO)
        self.assertIn(['bb', 'duo-layout', 'token', '--copy'], calls)
        self.assertIn(['bb', 'duo-layout', 'widget', '--address', 'https://w.example.com/now'], calls)
        self.assertFalse(any('--show' in c for c in calls))

    def test_mac_setup_stops_without_the_plugin_or_when_it_is_disabled(self):
        calls, out = self.run_script('mac-setup.sh', code=1, TEST_PLUGINS='')
        self.assertIn('not installed', out); self.assertEqual(len(calls), 1)
        calls, out = self.run_script('mac-setup.sh', code=1, TEST_PLUGINS=DUO.replace('running', 'disabled'))
        self.assertIn('disabled', out); self.assertEqual(len(calls), 1)

    def test_mac_setup_dry_run_changes_nothing(self):
        calls, out = self.run_script('mac-setup.sh', '--dry-run', TEST_PLUGINS=DUO)
        self.assertEqual(calls, [['bb', 'plugin', 'list']])
        self.assertIn('$ bb duo-layout token', out)

    # ---- phone-install.sh

    def test_first_run_writes_the_signing_file_builds_and_installs(self):
        calls, out = self.run_script('phone-install.sh', '--team', 'A1B2C3D4E5', '--prefix', 'com.example', '--device', 'My iPhone')
        self.assertEqual(self.signing, 'DEVELOPMENT_TEAM = A1B2C3D4E5\nBUNDLE_ID_PREFIX = com.example\n')
        self.assertEqual([c[0] for c in calls], ['xcodegen', 'xcodebuild', 'xcrun'])
        self.assertIn('-allowProvisioningUpdates', calls[1])
        self.assertEqual(calls[2][1:6], ['devicectl', 'device', 'install', 'app', '--device'])
        self.assertEqual(calls[2][6], 'My iPhone')
        self.assertIn('paste your address and token', out)

    def test_an_existing_signing_file_is_kept_and_gives_the_bundle_id(self):
        calls, out = self.run_script('phone-install.sh', '--team', 'ZZZZZZZZZZ', '--prefix', 'org.other', '--device', 'P',
                                     '--address', 'https://w.example.com/now', signing='DEVELOPMENT_TEAM = A1B2C3D4E5\nBUNDLE_ID_PREFIX = com.example\n')
        self.assertEqual(self.signing, 'DEVELOPMENT_TEAM = A1B2C3D4E5\nBUNDLE_ID_PREFIX = com.example\n')
        launch = calls[-1]
        self.assertEqual(launch[-1], 'com.example.bbwidget')
        sent = json.loads(launch[launch.index('--environment-variables') + 1])
        self.assertEqual(sent, {'BB_WIDGET_ADDRESS': 'https://w.example.com/now', 'BB_WIDGET_TOKEN': TOKEN})

    def test_the_token_never_shows_in_the_output_even_when_the_tool_echoes_it(self):
        _, out = self.run_script('phone-install.sh', '--device', 'P', '--address', 'https://w.example.com/now',
                                 signing='DEVELOPMENT_TEAM = A1B2C3D4E5\nBUNDLE_ID_PREFIX = com.example\n')
        self.assertNotIn(TOKEN, out)
        self.assertNotIn(TOKEN[:16], out)
        self.assertIn('press Check now', out)

    def test_bad_input_stops_before_any_build(self):
        for flags, words in [
            (('--device', 'P'), 'First run'),
            (('--team', 'short', '--prefix', 'com.example', '--device', 'P'), 'team id is 10'),
            (('--team', 'A1B2C3D4E5', '--prefix', 'nodots', '--device', 'P'), 'looks like com.yourname'),
            (('--team', 'A1B2C3D4E5', '--prefix', 'com.example'), 'Which phone'),
            (('--team', 'A1B2C3D4E5', '--prefix', 'com.example', '--device', 'P', '--address', 'http://w.example.com/now'), 'https address that ends in /now'),
            (('--team', 'A1B2C3D4E5', '--prefix', 'com.example', '--device', 'P', '--address', 'https://w.example.com/'), 'https address that ends in /now'),
            (('--team', 'A1B2C3D4E5', '--prefix', 'com.example', '--device', 'P', '--address', 'https://w.example.com/x?y=/now'), 'https address that ends in /now'),
        ]:
            calls, out = self.run_script('phone-install.sh', *flags, code=1)
            self.assertIn(words, out, flags); self.assertEqual(calls, [], flags)

    def test_an_address_without_a_token_file_stops_before_any_build(self):
        calls, out = self.run_script('phone-install.sh', '--team', 'A1B2C3D4E5', '--prefix', 'com.example', '--device', 'P',
                                     '--address', 'https://w.example.com/now', code=1, token=False)
        self.assertIn('bb duo-layout token', out); self.assertEqual(calls, [])

    def test_the_address_is_checked_with_bb_before_anything_is_built(self):
        calls, _ = self.run_script('phone-install.sh', '--device', 'P', '--address', 'https://w.example.com/now',
                                   signing='DEVELOPMENT_TEAM = A1B2C3D4E5\nBUNDLE_ID_PREFIX = com.example\n')
        self.assertEqual(calls[0], ['bb', 'duo-layout', 'widget', '--address', 'https://w.example.com/now'])
        self.assertEqual([c[0] for c in calls], ['bb', 'xcodegen', 'xcodebuild', 'xcrun', 'xcrun'])

    def test_an_address_that_fails_the_check_stops_before_the_build_and_sends_no_token(self):
        calls, out = self.run_script('phone-install.sh', '--device', 'P', '--address', 'https://w.example.com/now', code=1, TEST_FAIL_CHECK='1',
                                     signing='DEVELOPMENT_TEAM = A1B2C3D4E5\nBUNDLE_ID_PREFIX = com.example\n')
        self.assertEqual([c[0] for c in calls], ['bb'])
        self.assertIn('your token was not sent', out)

    def test_without_bb_on_this_mac_the_address_is_not_checked_and_the_user_is_told(self):
        calls, out = self.run_script('phone-install.sh', '--device', 'P', '--address', 'https://w.example.com/now', tools=('xcrun', 'xcodebuild', 'xcodegen'),
                                     signing='DEVELOPMENT_TEAM = A1B2C3D4E5\nBUNDLE_ID_PREFIX = com.example\n')
        self.assertEqual([c[0] for c in calls], ['xcodegen', 'xcodebuild', 'xcrun', 'xcrun'])
        self.assertIn('the address is not checked here', out)

    def test_a_failed_launch_is_reported_and_still_hides_the_token(self):
        _, out = self.run_script('phone-install.sh', '--device', 'P', '--address', 'https://w.example.com/now', code=1, TEST_FAIL_LAUNCH='1',
                                 signing='DEVELOPMENT_TEAM = A1B2C3D4E5\nBUNDLE_ID_PREFIX = com.example\n')
        self.assertIn('could not be started', out)
        self.assertIn('[token hidden]', out)
        self.assertNotIn(TOKEN, out)

    def test_a_team_or_prefix_with_a_line_break_is_refused(self):
        for flags in [('--team', 'A1B2C3D4E5\nOTHER = 1', '--prefix', 'com.example', '--device', 'P'),
                      ('--team', 'A1B2C3D4E5', '--prefix', 'com.example\nOTHER = 1', '--device', 'P')]:
            calls, _ = self.run_script('phone-install.sh', *flags, code=1)
            self.assertEqual(calls, []); self.assertIsNone(self.signing)

    def test_a_missing_tool_is_named(self):
        _, out = self.run_script('phone-install.sh', '--device', 'P', code=1, tools=('xcrun', 'xcodebuild'))
        self.assertIn('brew install xcodegen', out)

    def test_a_build_with_no_app_stops_before_the_install(self):
        calls, out = self.run_script('phone-install.sh', '--team', 'A1B2C3D4E5', '--prefix', 'com.example', '--device', 'P', code=1, TEST_NO_APP='1')
        self.assertEqual([c[0] for c in calls], ['xcodegen', 'xcodebuild']); self.assertIn('is missing', out)

    def test_a_failed_build_stops(self):
        calls, _ = self.run_script('phone-install.sh', '--team', 'A1B2C3D4E5', '--prefix', 'com.example', '--device', 'P', code=1, TEST_FAIL_XCODEBUILD='1')
        self.assertEqual([c[0] for c in calls], ['xcodegen', 'xcodebuild'])

    def test_dry_run_writes_nothing_and_runs_nothing(self):
        calls, out = self.run_script('phone-install.sh', '--team', 'A1B2C3D4E5', '--prefix', 'com.example', '--device', 'P',
                                     '--address', 'https://w.example.com/now', '--dry-run')
        self.assertEqual(calls, []); self.assertIsNone(self.signing)
        self.assertIn('$ xcodebuild', out); self.assertNotIn(TOKEN, out)
        self.assertIn('$ bb duo-layout widget --address https://w.example.com/now', out)

    def test_list_devices_only_lists(self):
        calls, _ = self.run_script('phone-install.sh', '--list-devices')
        self.assertEqual(calls, [['xcrun', 'devicectl', 'list', 'devices']])


if __name__ == '__main__':
    unittest.main()
