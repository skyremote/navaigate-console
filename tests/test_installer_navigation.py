"""Full installer contract tests against an isolated, synthetic BB CLI."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

INSTALLER = Path(__file__).resolve().parents[1] / 'install.sh'
PRO = 'navaigate-workspace@1.8.1  running\n  source: git:https://github.com/skyremote/navaigate-console.git@main'
PERSONAL = 'navaigate-skin@0.33.1  running\n  source: path:/Users/example/own-skin'
SIMPLE = 'navaigate-simple@1.0.0  running\n  source: git:https://github.com/skyremote/navaigate-console.git@main'
CONSOLE = 'navaigate-skin@0.34.0  running\n  source: git:https://github.com/skyremote/navaigate-console.git@main'
REPO = 'git:https://github.com/skyremote/navaigate-console.git@main'
OLD_URL = 'git:https://github.com/skyremote/bb-overlay.git@main'
OTHER_URL = 'git:https://github.com/skyremote/navaigate-console-other.git@main'
FAKE_BB = '''#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ['TEST_CALLS'], 'a') as f: f.write(json.dumps(args)+'\\n')
if args == ['--version']: print(os.environ.get('TEST_VERSION','0.48.0'))
elif args == ['plugin','list']: print(os.environ.get('TEST_PLUGINS',''))
elif args[:3] == ['settings','ui','get']:
    print(json.dumps(os.environ.get('TEST_NAV','navigation/rail') if args[3]=='sidebar.navigationProvider' else os.environ.get('TEST_LIST','navaigate-workspace/rail')))
elif args == ['theme','show']: print('Active: Default (default)')
elif args[:2] == ['plugin','install'] and os.environ.get('TEST_FAIL_INSTALL') in args and os.environ.get('TEST_FAIL_INSTALL'): sys.exit(1)
elif args[:2] == ['plugin','reload'] and os.environ.get('TEST_FAIL_RELOAD') in args and os.environ.get('TEST_FAIL_RELOAD'): sys.exit(1)
elif args[:3] == ['settings','ui','set'] and os.environ.get('TEST_FAIL_SETTING') in args and os.environ.get('TEST_FAIL_SETTING'): sys.exit(1)
'''

class InstallerTest(unittest.TestCase):
    def run_installer(self,*flags,code=0,**values):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for name,content in [('bb',FAKE_BB),('git','#!/bin/sh\nexit 0\n')]:
                p=root/name;p.write_text(content);p.chmod(0o755)
            log=root/'calls.jsonl'
            home=root/'home';home.mkdir()
            env=dict(os.environ,PATH=tmp+os.pathsep+os.environ['PATH'],TEST_CALLS=str(log),XDG_CONFIG_HOME=str(root/'config'),HOME=str(home),**values)
            result=subprocess.run(['bash',str(INSTALLER),*flags],env=env,capture_output=True,text=True)
            self.assertEqual(result.returncode,code,result.stdout+result.stderr)
            self.saved=sorted(str(f.relative_to(root/'config')) for f in (root/'config').rglob('*') if f.is_file())
            self.home_files=sorted(str(f.relative_to(home)) for f in home.rglob('*'))
            self.stderr=result.stderr
            return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else [],result.stdout

    def installs(self,calls):
        return [c[c.index('--plugin')+1] if '--plugin' in c else c[2] for c in calls if c[:2]==['plugin','install']]

    def test_every_plugin_the_installer_names_is_in_the_repository_list(self):
        # A stranger's "bb plugin install ... --plugin <name>" reads .bb/plugins.json.
        root=INSTALLER.parent
        listed={p['name']:p['source'] for p in json.loads((root/'.bb'/'plugins.json').read_text())['plugins']}
        calls,out=self.run_installer('--edition','pro')
        asked={c[c.index('--plugin')+1] for c in calls if c[:2]==['plugin','install'] and '--plugin' in c}
        self.assertIn('duo-layout',asked)
        for name in sorted(asked):
            self.assertIn(name,listed)
            self.assertTrue((root/listed[name]/'package.json').is_file(),name)

    def test_voice_is_available_by_name_and_both_presets_leave_it_optional(self):
        root = INSTALLER.parent
        entries = json.loads((root / '.bb' / 'plugins.json').read_text())['plugins']
        self.assertEqual([p['source'] for p in entries if p['name'] == 'codex-voice'], ['./plugins/codex-voice'])
        manifest = json.loads((root / 'plugins/codex-voice/package.json').read_text())
        self.assertEqual(manifest['name'], 'bb-plugin-codex-voice')
        for edition in ('simple', 'pro'):
            calls, _ = self.run_installer('--edition', edition, TEST_VERSION='0.52.0')
            self.assertNotIn('codex-voice', self.installs(calls))

    def test_software_factory_is_available_by_name_and_both_presets_leave_it_optional(self):
        root = INSTALLER.parent
        entries = json.loads((root / '.bb' / 'plugins.json').read_text())['plugins']
        self.assertEqual([p['source'] for p in entries if p['name'] == 'software-factory'], ['./plugins/software-factory'])
        manifest = json.loads((root / 'plugins/software-factory/package.json').read_text())
        self.assertEqual(manifest['name'], 'bb-plugin-software-factory')
        for edition in ('simple', 'pro'):
            calls, _ = self.run_installer('--edition', edition, TEST_VERSION='0.52.0')
            self.assertNotIn('software-factory', self.installs(calls))

    def test_widget_flag_switches_the_portal_on_and_makes_the_token_without_showing_it(self):
        calls,out=self.run_installer('--widget')
        self.assertIn(['plugin','config','duo-layout','set','widgetPortal','true'],calls)
        self.assertIn(['plugin','reload','duo-layout'],calls)
        self.assertIn(['duo-layout','token'],calls)
        self.assertFalse(any('--show' in c or '--copy' in c for c in calls))
        self.assertLess(calls.index(['plugin','config','duo-layout','set','widgetPortal','true']),calls.index(['duo-layout','token']))
        self.assertIn('Phone widget, Mac half',out)
        self.assertIn('extras/bb-widget/phone-install.sh',out)
        self.assertIn('never anything to bb\'s own port',out)

    def test_without_the_widget_flag_nothing_about_the_widget_runs(self):
        calls,out=self.run_installer()
        self.assertFalse(any(c[:1]==['duo-layout'] or 'widgetPortal' in c for c in calls))
        self.assertNotIn('Phone widget',out)

    def test_widget_flag_without_duo_layout_is_skipped_not_failed(self):
        calls,out=self.run_installer('--widget','--no-mods')
        self.assertFalse(any(c[:1]==['duo-layout'] or 'widgetPortal' in c for c in calls))
        self.assertIn('Phone widget: Duo Layout is not running',out)

    def test_widget_flag_on_an_existing_install_with_duo_layout(self):
        calls,out=self.run_installer('--widget',TEST_PLUGINS=CONSOLE+'\nduo-layout@0.5.0  running\n  source: '+REPO)
        self.assertIn(['duo-layout','token'],calls)
        calls,out=self.run_installer('--widget',TEST_PLUGINS=CONSOLE+'\nduo-layout@0.5.0  disabled\n  source: '+REPO)
        self.assertFalse(any(c[:1]==['duo-layout'] for c in calls))

    def test_widget_flag_in_a_dry_run_changes_nothing(self):
        calls,out=self.run_installer('--widget','--dry-run')
        self.assertFalse(any(c[:1]==['duo-layout'] or 'widgetPortal' in c for c in calls))
        self.assertIn('$ bb duo-layout token',out)

    def test_no_mods_skips_duo_layout(self):
        calls,out=self.run_installer('--no-mods')
        self.assertNotIn('duo-layout',self.installs(calls))
        self.assertNotIn('Duo Layout',out)

    def test_a_disabled_duo_layout_stays_disabled(self):
        calls,out=self.run_installer(TEST_PLUGINS=CONSOLE+'\nduo-layout@0.2.0  disabled\n  source: '+REPO)
        self.assertNotIn('duo-layout',self.installs(calls))
        self.assertIn('Duo Layout (phone layout) (disabled by you)',out)

    def test_fresh_defaults_to_the_console_on_the_simple_preset(self):
        calls,out=self.run_installer()
        self.assertEqual(self.installs(calls),['console','helper-desk','cache-clock','reflect','screen-share','duo-layout','navmotion-skin','agent-flow','inline-images','dock','onboarding'])
        self.assertIn(['settings','ui','set','sidebar.threadListProvider','navaigate-skin/rail'],calls)
        self.assertIn(['settings','ui','set','sidebar.navigationProvider','navigation/rail'],calls)
        self.assertIn(['theme','set','plugin:navaigate-skin:navaigate'],calls)
        self.assertIn(['plugin','config','navaigate-skin','set','preset','simple'],calls)
        self.assertIn(['plugin','config','bb-overlay-guide','set','edition','console'],calls)
        self.assertIn('extras/brain-selfhost-kit',out)
        self.assertNotIn('install-hook.sh',out)

    def test_bb_049_also_gets_add_mcp(self):
        calls,_=self.run_installer(TEST_VERSION='0.49.0')
        self.assertIn('add-mcp',self.installs(calls))
        self.assertNotIn('daily-brief',self.installs(calls))

    def test_bb_050_adds_paper_slate_without_switching_the_theme(self):
        calls,out=self.run_installer(TEST_VERSION='0.50.1')
        self.assertIn('paper-slate',self.installs(calls))
        self.assertNotIn(['theme','set','plugin:paper-slate:paper-slate'],calls)
        self.assertIn(['theme','set','plugin:navaigate-skin:navaigate'],calls)
        self.assertNotIn('Paper and Slate needs bb 0.50',out)

    def test_bb_049_skips_paper_slate(self):
        calls,out=self.run_installer(TEST_VERSION='0.49.0')
        self.assertNotIn('paper-slate',self.installs(calls))
        self.assertIn('Paper and Slate needs bb 0.50 or later',out)

    def test_bb_050_adds_glass_without_switching_the_theme(self):
        calls,out=self.run_installer(TEST_VERSION='0.50.1')
        self.assertIn('glass',self.installs(calls))
        self.assertFalse(any(c[:2]==['theme','set'] and len(c)>2 and c[2].startswith('plugin:glass:') for c in calls))
        self.assertIn(['theme','set','plugin:navaigate-skin:navaigate'],calls)
        self.assertNotIn('Glass needs bb 0.50',out)

    def test_bb_049_skips_glass(self):
        calls,out=self.run_installer(TEST_VERSION='0.49.0')
        self.assertNotIn('glass',self.installs(calls))
        self.assertIn('Glass needs bb 0.50 or later',out)

    def test_pro_on_bb_049_gets_daily_brief_and_navi(self):
        calls,_=self.run_installer('--edition','pro',TEST_VERSION='0.49.0')
        for p in ['daily-brief','navi','add-mcp','dock']: self.assertIn(p,self.installs(calls))

    def test_pro_on_bb_048_skips_daily_brief_and_navi(self):
        calls,out=self.run_installer('--edition','pro')
        self.assertNotIn('daily-brief',self.installs(calls))
        self.assertIn('Daily Brief and Navi need bb 0.49 or later',out)

    def test_fresh_pro_adds_fleet_prompt_stack_and_the_pro_extras(self):
        calls,out=self.run_installer('--edition','pro')
        installs=self.installs(calls)
        for plugin in ['console','fleet','prompt-stack','kanban','finder-links','tasks']: self.assertIn(plugin,installs)
        self.assertTrue(any('bb-plugin-project-folders' in value for value in installs))
        self.assertTrue(any('bb-plugin-agent-board' in value for value in installs))
        self.assertNotIn('simple',installs);self.assertNotIn('workspace',installs)
        self.assertIn(['plugin','config','navaigate-skin','set','preset','pro'],calls)
        self.assertIn(['settings','ui','set','sidebar.threadListProvider','navaigate-skin/rail'],calls)

    def test_fresh_pro_prints_the_hook_command_and_never_touches_claude_settings(self):
        calls,out=self.run_installer('--edition','pro')
        self.assertIn('plugins/prompt-stack/claude-plugin/install-hook.sh',out)
        self.assertIn('never touches ~/.claude/settings.json',out)
        self.assertFalse([f for f in self.home_files if f.startswith('.claude')])
        self.assertFalse(any('settings.json' in ' '.join(c) for c in calls))

    def test_existing_pro_preserves_exact_appearance(self):
        calls,out=self.run_installer(TEST_PLUGINS=PRO)
        self.assertFalse(any(c[:3]==['settings','ui','set'] or c[:2]==['theme','set'] for c in calls))
        self.assertEqual(self.installs(calls),['onboarding'])
        self.assertFalse(any('navaigate-skin' in c for c in calls))
        self.assertFalse(any(c[:2]==['plugin','disable'] for c in calls))
        self.assertIn(['plugin','config','bb-overlay-guide','set','edition','pro'],calls)
        self.assertEqual(out.count('--console'),1)

    def test_personal_pro_is_not_replaced_by_public_workspace(self):
        calls,_=self.run_installer(TEST_PLUGINS=PERSONAL,TEST_LIST='navaigate-skin/rail')
        self.assertEqual(self.installs(calls),['onboarding'])
        self.assertFalse(any(c[:2]==['plugin','disable'] for c in calls))
        self.assertFalse(any(c[:3]==['settings','ui','set'] for c in calls))

    def test_disabled_helper_is_not_reenabled_or_updated(self):
        plugins=PRO+'\nhelper-desk@0.1.0  disabled\n  source: git:https://github.com/skyremote/navaigate-console.git@main'
        calls,_=self.run_installer(TEST_PLUGINS=plugins)
        self.assertNotIn(['plugin','enable','helper-desk'],calls)
        self.assertFalse(any(c[:3]==['plugin','update','helper-desk'] for c in calls))

    def test_existing_simple_preserves_look_and_edition(self):
        calls,out=self.run_installer(TEST_PLUGINS=SIMPLE,TEST_LIST='navaigate-simple/rail')
        self.assertNotIn('workspace',self.installs(calls));self.assertNotIn('console',self.installs(calls))
        self.assertFalse(any(c[:3]==['settings','ui','set'] for c in calls))
        self.assertFalse(any(c[:2]==['plugin','disable'] for c in calls))
        self.assertFalse(any('navaigate-skin' in c for c in calls))
        self.assertIn(['plugin','config','bb-overlay-guide','set','edition','simple'],calls)
        self.assertEqual(out.count('--console'),1)

    def test_no_look_is_respected(self):
        calls,_=self.run_installer('--no-look')
        self.assertFalse(any(c[:3]==['settings','ui','set'] or c[:2]==['theme','set'] for c in calls))

    def test_dry_run_does_not_mutate(self):
        calls,out=self.run_installer('--dry-run')
        self.assertIn('navaigate-skin/rail',out)
        self.assertFalse(any(c[:2] in [['plugin','install'],['plugin','config'],['plugin','disable'],['plugin','reload']] or c[:3]==['settings','ui','set'] for c in calls))

    def test_failed_main_install_never_switches_or_starts_guide(self):
        calls,_=self.run_installer('--edition','simple',TEST_PLUGINS=PERSONAL,TEST_FAIL_INSTALL='simple',code=1)
        self.assertFalse(any(c[:2]==['plugin','disable'] or c[:2]==['plugin','config'] or c[:3]==['settings','ui','set'] for c in calls))

    def test_explicit_simple_switch_disables_only_pro_core_and_never_uninstalls(self):
        calls,_=self.run_installer('--edition=simple',TEST_PLUGINS=PERSONAL+'\nagent-flow@1.0.0  running\n  source: path:/example/flow')
        self.assertNotIn(['plugin','disable','navaigate-skin'],calls)
        self.assertNotIn(['plugin','disable','agent-flow'],calls)
        self.assertFalse(any(c[:2]==['plugin','remove'] for c in calls))

    def test_return_to_personal_pro_does_not_add_absent_optional_plugins(self):
        plugins='navaigate-simple@1.0.0  running\n  source: git:https://github.com/skyremote/navaigate-console.git@main\nnavaigate-skin@0.33.1  disabled\n  source: path:/example/own-skin'
        calls,_=self.run_installer('--edition','pro',TEST_PLUGINS=plugins)
        self.assertEqual(self.installs(calls),['onboarding'])
        self.assertIn(['plugin','enable','navaigate-skin'],calls)
        self.assertIn(['plugin','disable','navaigate-simple'],calls)

    def test_switch_with_no_look_is_rejected_before_mutations(self):
        calls,_=self.run_installer('--edition','simple','--no-look',TEST_PLUGINS=PERSONAL,TEST_LIST='navaigate-skin/rail',code=1)
        self.assertFalse(any(c[:2] in [['plugin','disable'],['plugin','install']] for c in calls))

    def test_selected_pro_provider_wins_over_coinstalled_simple(self):
        plugins=PERSONAL+'\nnavaigate-simple@0.1.0  running\n  source: git:https://github.com/skyremote/navaigate-console.git@main'
        calls,_=self.run_installer(TEST_PLUGINS=plugins,TEST_LIST='navaigate-skin/rail')
        self.assertIn(['plugin','config','bb-overlay-guide','set','edition','pro'],calls)
        self.assertFalse(any(c[:3]==['settings','ui','set'] for c in calls))

    def test_reload_failure_keeps_pro_core_and_appearance(self):
        calls,_=self.run_installer('--edition','simple',TEST_PLUGINS=PERSONAL,TEST_LIST='navaigate-skin/rail',TEST_FAIL_RELOAD='navaigate-simple',code=1)
        self.assertFalse(any(c[:2]==['plugin','disable'] or c[:3]==['settings','ui','set'] for c in calls))

    def test_appearance_failure_restores_previous_and_keeps_pro_core(self):
        calls,_=self.run_installer('--edition','simple',TEST_PLUGINS=PERSONAL,TEST_LIST='navaigate-skin/rail',TEST_FAIL_SETTING='navaigate-simple/rail',code=1)
        self.assertFalse(any(c[:2]==['plugin','disable'] for c in calls))
        self.assertIn(['settings','ui','set','sidebar.threadListProvider','"navaigate-skin/rail"'],calls)
        self.assertFalse(any(c[:2]==['plugin','config'] for c in calls))

    def test_explicit_pro_keeps_selected_public_core_over_disabled_personal_core(self):
        plugins=PRO+'\nnavaigate-skin@0.33.1  disabled\n  source: path:/example/own-skin'
        calls,_=self.run_installer('--edition','pro',TEST_PLUGINS=plugins,TEST_LIST='navaigate-workspace/rail')
        self.assertNotIn(['plugin','enable','navaigate-skin'],calls)
        self.assertFalse(any(c[:3]==['settings','ui','set'] for c in calls))

    def test_no_mods_still_gets_the_console_and_guide(self):
        calls,_=self.run_installer('--no-mods')
        self.assertEqual(self.installs(calls),['console','onboarding'])

    def test_guide_configured_last_without_resetting_progress(self):
        calls,_=self.run_installer()
        config=[c for c in calls if c[:2]==['plugin','config'] and c[2]=='bb-overlay-guide']
        self.assertEqual(config,[['plugin','config','bb-overlay-guide','set','edition','console'],['plugin','config','bb-overlay-guide','set','autoStart','true']])
        self.assertGreater(calls.index(config[0]),max(i for i,c in enumerate(calls) if c[:2]==['plugin','install']))

    def test_old_bb_stops_before_any_install(self):
        calls,_=self.run_installer(TEST_VERSION='0.46.1',code=1)
        self.assertFalse(self.installs(calls))

    def test_invalid_edition_fails_before_bb_commands(self):
        calls,_=self.run_installer('--edition','unknown',code=2)
        self.assertEqual(calls,[])

    # ---- 1.12: the Console
    def test_dry_run_changes_nothing_including_the_preset(self):
        calls,out=self.run_installer('--dry-run','--edition','pro')
        mutating=[c for c in calls if c[:2] in [['plugin','install'],['plugin','config'],['plugin','disable'],['plugin','enable'],['plugin','reload'],['plugin','update']] or c[:3]==['settings','ui','set'] or c[:2]==['theme','set']]
        self.assertEqual(mutating,[])
        self.assertIn('preset pro',out);self.assertEqual(self.saved,[])

    def test_existing_console_is_updated_but_never_given_a_preset_or_a_new_look(self):
        calls,_=self.run_installer(TEST_PLUGINS=CONSOLE,TEST_LIST='navaigate-skin/rail')
        self.assertIn(['plugin','update','navaigate-skin','--yes'],calls)
        self.assertFalse(any(c[:3]==['plugin','config','navaigate-skin'] for c in calls))
        self.assertFalse(any(c[:3]==['settings','ui','set'] or c[:2]==['theme','set'] or c[:2]==['plugin','disable'] for c in calls))
        self.assertIn(['plugin','config','bb-overlay-guide','set','edition','console'],calls)

    def test_existing_console_on_bb_050_gains_paper_slate_and_glass_but_keeps_its_theme(self):
        calls,_=self.run_installer(TEST_PLUGINS=CONSOLE,TEST_LIST='navaigate-skin/rail',TEST_VERSION='0.50.1')
        self.assertIn('paper-slate',self.installs(calls))
        self.assertIn('glass',self.installs(calls))
        self.assertFalse(any(c[:2]==['theme','set'] for c in calls))

    def test_pro_flag_on_an_existing_console_adds_the_extras_without_a_preset(self):
        calls,_=self.run_installer('--edition','pro',TEST_PLUGINS=CONSOLE,TEST_LIST='navaigate-skin/rail')
        self.assertIn('fleet',self.installs(calls));self.assertIn('prompt-stack',self.installs(calls))
        self.assertFalse(any(c[:3]==['plugin','config','navaigate-skin'] for c in calls))
        self.assertFalse(any(c[:3]==['settings','ui','set'] for c in calls))

    def test_console_switch_from_simple_installs_first_then_switches_and_disables(self):
        calls,_=self.run_installer('--console',TEST_PLUGINS=SIMPLE,TEST_LIST='navaigate-simple/rail')
        i_install=min(i for i,c in enumerate(calls) if 'console' in c and c[:2]==['plugin','install'])
        i_reload=calls.index(['plugin','reload','navaigate-skin'])
        i_set=calls.index(['settings','ui','set','sidebar.threadListProvider','navaigate-skin/rail'])
        i_off=calls.index(['plugin','disable','navaigate-simple'])
        self.assertTrue(i_install<i_reload<i_set<i_off)
        self.assertIn(['plugin','config','navaigate-skin','set','preset','simple'],calls)
        self.assertFalse(any(c[:2]==['plugin','remove'] for c in calls))
        self.assertIn('bb-overlay/before-console/thread-list.json',self.saved);self.assertIn('bb-overlay/before-console/theme.txt',self.saved)

    def test_console_switch_from_pro_carries_the_pro_preset_and_keeps_the_old_core_enabled_until_then(self):
        calls,_=self.run_installer('--console',TEST_PLUGINS=PRO)
        self.assertIn(['plugin','config','navaigate-skin','set','preset','pro'],calls)
        self.assertIn(['plugin','disable','navaigate-workspace'],calls)
        self.assertFalse(any(c[:2]==['plugin','remove'] for c in calls))
        for left_out in ['fleet','prompt-stack','kanban','finder-links','tasks']: self.assertNotIn(left_out,self.installs(calls))

    def test_console_switch_from_pro_with_the_pro_flag_adds_the_pro_plugins(self):
        calls,_=self.run_installer('--console','--edition','pro',TEST_PLUGINS=PRO)
        for plugin in ['fleet','prompt-stack','kanban']: self.assertIn(plugin,self.installs(calls))

    def test_console_switch_rolls_back_when_the_appearance_fails(self):
        calls,_=self.run_installer('--console',TEST_PLUGINS=PRO,TEST_LIST='navaigate-workspace/rail',TEST_FAIL_SETTING='navaigate-skin/rail',code=1)
        self.assertFalse(any(c[:2]==['plugin','disable'] for c in calls))
        self.assertIn(['settings','ui','set','sidebar.threadListProvider','"navaigate-workspace/rail"'],calls)
        self.assertFalse(any(c[:2]==['plugin','config'] for c in calls))

    def test_console_switch_stops_when_the_reload_fails(self):
        calls,_=self.run_installer('--console',TEST_PLUGINS=SIMPLE,TEST_LIST='navaigate-simple/rail',TEST_FAIL_RELOAD='navaigate-skin',code=1)
        self.assertFalse(any(c[:2]==['plugin','disable'] or c[:3]==['settings','ui','set'] or c[:2]==['plugin','config'] for c in calls))

    def test_console_switch_stops_when_the_install_fails(self):
        calls,_=self.run_installer('--console',TEST_PLUGINS=SIMPLE,TEST_LIST='navaigate-simple/rail',TEST_FAIL_INSTALL='console',code=1)
        self.assertFalse(any(c[:2]==['plugin','disable'] or c[:3]==['settings','ui','set'] or c[:2]==['plugin','config'] for c in calls))

    def test_console_switch_with_no_look_is_rejected_before_any_change(self):
        calls,_=self.run_installer('--console','--no-look',TEST_PLUGINS=PRO,code=1)
        self.assertFalse(any(c[:2] in [['plugin','install'],['plugin','disable'],['plugin','config']] for c in calls))

    def test_a_navaigate_skin_from_another_source_is_left_alone(self):
        for flags in [(),('--edition','pro'),('--edition','simple')]:
            with self.subTest(flags=flags):
                calls,_=self.run_installer(*flags,TEST_PLUGINS=PERSONAL,TEST_LIST='navaigate-skin/rail')
                self.assertNotIn('console',self.installs(calls))
                self.assertFalse(any(c[:3]==['plugin','config','navaigate-skin'] for c in calls))
                self.assertFalse(any(c[:2] in [['plugin','disable'],['plugin','update']] and 'navaigate-skin' in c for c in calls))
                if flags!=('--edition','simple'): self.assertFalse(any(c[:3]==['settings','ui','set'] or c[:2]==['theme','set'] for c in calls))

    def test_console_flag_with_a_navaigate_skin_from_another_source_stops_before_any_change(self):
        for flags in [('--console',),('--console','--edition','simple'),('--console','--edition','pro')]:
            with self.subTest(flags=flags):
                calls,_=self.run_installer(*flags,TEST_PLUGINS=PERSONAL,TEST_LIST='navaigate-skin/rail',code=2)
                self.assertFalse(any(c[:2] in [['plugin','install'],['plugin','update'],['plugin','disable'],['plugin','enable'],['plugin','reload'],['plugin','config']] or c[:3]==['settings','ui','set'] or c[:2]==['theme','set'] for c in calls))

    def test_plain_rerun_on_an_existing_pro_console_updates_installed_pro_plugins_and_adds_none(self):
        plugins=CONSOLE+'\nfleet@0.2.0  running\n  source: '+REPO+'\nkanban@1.0.0  running\n  source: '+REPO+'\nprompt-stack@0.1.0  disabled\n  source: '+REPO
        calls,out=self.run_installer(TEST_PLUGINS=plugins,TEST_LIST='navaigate-skin/rail')
        self.assertIn(['plugin','update','fleet','--yes'],calls);self.assertIn(['plugin','update','kanban','--yes'],calls)
        self.assertFalse(any(c[:3]==['plugin','update','prompt-stack'] for c in calls))
        for absent in ['finder-links','tasks']: self.assertNotIn(absent,self.installs(calls))
        self.assertFalse(any('bb-plugin-agent-board' in v or 'project-folders' in v for v in self.installs(calls)))
        self.assertFalse(any(c[:3]==['settings','ui','set'] for c in calls))

    def test_a_disabled_console_stays_disabled_without_the_flag(self):
        calls,_=self.run_installer(TEST_PLUGINS=CONSOLE.replace('running','disabled'),TEST_LIST='navaigate-skin/rail')
        self.assertFalse(any(c[:2]==['plugin','enable'] for c in calls))
        self.assertFalse(any(c[:3]==['plugin','config','navaigate-skin'] for c in calls))

    def test_edition_without_console_still_switches_a_1_11_install(self):
        calls,_=self.run_installer('--edition','simple',TEST_PLUGINS=PRO)
        self.assertIn('simple',self.installs(calls));self.assertNotIn('console',self.installs(calls))
        self.assertIn(['plugin','disable','navaigate-workspace'],calls)

    # ---- 1.12.1: the repository was renamed from skyremote/bb-overlay
    def test_an_install_recorded_from_the_old_repository_name_is_still_ours_and_updates(self):
        console=CONSOLE.replace(REPO,OLD_URL)
        self.assertIn(OLD_URL,console)
        calls,_=self.run_installer(TEST_PLUGINS=console,TEST_LIST='navaigate-skin/rail')
        self.assertIn(['plugin','update','navaigate-skin','--yes'],calls)
        self.assertFalse(any(c[:3]==['plugin','config','navaigate-skin'] for c in calls))
        self.assertFalse(any(c[:2]==['plugin','remove'] for c in calls))

    def test_a_1_11_install_recorded_from_the_old_name_can_move_to_the_console(self):
        for old in (PRO,SIMPLE):
            calls,_=self.run_installer('--console',TEST_PLUGINS=old.replace(REPO,OLD_URL))
            self.assertIn('console',self.installs(calls))
            self.assertFalse(any(c[:2]==['plugin','remove'] for c in calls))

    def test_a_1_11_pro_install_recorded_from_the_old_name_is_updated_in_place(self):
        calls,_=self.run_installer(TEST_PLUGINS=PRO.replace(REPO,OLD_URL))
        self.assertIn(['plugin','update','navaigate-workspace','--yes'],calls)
        foreign=PRO.replace(REPO,'git:https://github.com/someone/else.git@main')
        calls,_=self.run_installer(TEST_PLUGINS=foreign)
        self.assertNotIn(['plugin','update','navaigate-workspace','--yes'],calls)

    def test_our_plugins_are_only_installed_from_the_new_repository(self):
        calls,_=self.run_installer()
        sources=[c[2] for c in calls if c[:2]==['plugin','install']]
        self.assertTrue(sources and all(s==REPO for s in sources),sources)
        self.assertFalse(any('bb-overlay' in s for s in sources))

    def test_the_other_repository_is_not_treated_as_ours(self):
        calls,_=self.run_installer(TEST_PLUGINS=CONSOLE.replace(REPO,OTHER_URL),TEST_LIST='navaigate-skin/rail')
        self.assertNotIn(['plugin','update','navaigate-skin','--yes'],calls)

if __name__=='__main__': unittest.main()
