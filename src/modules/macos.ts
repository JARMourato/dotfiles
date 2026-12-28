import os from 'node:os';
import path from 'node:path';
import { log } from '@clack/prompts';
import type { ModuleV2 } from '../types';
import { backupDefault } from '../defaults-backup';
import { realHome, realUser, runAsUser, runCommand, runInteractive } from '../utils/shell';
import { REMOTE_ACCESS_COMMANDS, autoLoginArgs, fileVaultIsOn, loginItemScript, serverPowerCommands } from './macos-server';

async function runDefaults(args: string[], opts: { dryRun: boolean }): Promise<void> {
  await runAsUser('defaults', args, { dryRun: opts.dryRun });
}

type MacosConfig = Record<string, any>;

const macosItems = [
  { id: 'dock', label: 'Dock' },
  { id: 'finder', label: 'Finder' },
  { id: 'keyboard', label: 'Keyboard' },
  { id: 'trackpad', label: 'Trackpad' },
  { id: 'mouse', label: 'Mouse' },
  { id: 'power', label: 'Power' },
  { id: 'screenshots', label: 'Screenshots' },
  { id: 'menu-bar', label: 'Menu Bar' },
  { id: 'hot-corners', label: 'Hot Corners' },
  { id: 'window-tiling', label: 'Window Tiling' },
  { id: 'language-region', label: 'Language & Region' },
  { id: 'activity-monitor', label: 'Activity Monitor' },
  { id: 'app-store', label: 'App Store' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'time-machine', label: 'Time Machine' },
  { id: 'xcode', label: 'Xcode Defaults' },
  { id: 'remote-access', label: 'Remote access', description: 'SSH and Screen Sharing' },
  { id: 'auto-login', label: 'Automatic login', description: 'Log in by itself after a restart (needs FileVault off)' },
  { id: 'login-items', label: 'Login items', description: 'Open the apps in config.macos.login_items at login' },
];

/** Server-only items: opt-in, so profiles that take the defaults are unchanged. */
const SERVER_ITEMS = new Set(['remote-access', 'auto-login', 'login-items']);

const sectionKeyByItem: Record<string, string> = {
  dock: 'dock',
  finder: 'finder',
  keyboard: 'keyboard',
  trackpad: 'trackpad',
  mouse: 'mouse',
  power: 'power',
  screenshots: 'screen',
  'menu-bar': 'menu_bar',
  'hot-corners': 'hot_corners',
  'window-tiling': 'window_tiling',
  'language-region': 'language_region',
  'activity-monitor': 'activity_monitor',
  'app-store': 'app_store',
  terminal: 'terminal',
  'time-machine': 'time_machine',
  xcode: 'xcode',
};

function asBool(value: unknown): boolean {
  return value === true || value === 'true';
}

function asString(value: unknown): string {
  return String(value);
}

function toDefaultsType(value: unknown): 'bool' | 'int' | 'float' | 'string' {
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'float';
  return 'string';
}

async function defaultsWrite(
  domain: string,
  key: string,
  value: unknown,
  dryRun: boolean,
): Promise<void> {
  if (!dryRun) {
    await backupDefault(domain, key);
  }
  const type = toDefaultsType(value);
  const flag = `-${type}`;
  const normalized = typeof value === 'boolean' ? String(value) : asString(value);
  await runDefaults(['write', domain, key, flag, normalized], { dryRun });
}

async function defaultsWriteWithArgs(
  domain: string,
  key: string,
  args: string[],
  dryRun: boolean,
): Promise<void> {
  if (!dryRun) {
    await backupDefault(domain, key);
  }
  await runDefaults(args, { dryRun });
}

export const macosModule: ModuleV2 = {
  name: 'macos',
  label: 'macOS Defaults',
  description: 'Dock, Finder, keyboard, trackpad, power, screenshots, clock and more',
  items: macosItems,
  defaultItems: macosItems.map((item) => item.id).filter((id) => !SERVER_ITEMS.has(id)),
  async detect(selectedItems, _opts) {
    // defaults writes are idempotent — always re-apply to ensure they stick
    // (especially after restarts or if previously run under wrong user context)
    return { installed: [], missing: [...selectedItems], partial: false };
  },
  async install(selectedItems, opts) {
    const cfg = (opts.profile.config.macos ?? {}) as MacosConfig;
    const has = (item: string) => selectedItems.includes(item);

    await runCommand('osascript', ['-e', 'tell application "System Preferences" to quit'], {
      dryRun: opts.dryRun,
      continueOnError: true,
    });

    const activity = cfg.activity_monitor ?? {};
    if (has('activity-monitor')) {
      if ('open_main_window' in activity) {
        await defaultsWrite('com.apple.ActivityMonitor', 'OpenMainWindow', asBool(activity.open_main_window), opts.dryRun);
      }
      if (asBool(activity.show_all_processes)) {
        await defaultsWrite('com.apple.ActivityMonitor', 'ShowCategory', 0, opts.dryRun);
      }
      if (asBool(activity.sort_by_cpu)) {
        await defaultsWrite('com.apple.ActivityMonitor', 'SortColumn', 'CPUUsage', opts.dryRun);
        await defaultsWrite('com.apple.ActivityMonitor', 'SortDirection', 0, opts.dryRun);
      }
    }

    const appStore = cfg.app_store ?? {};
    if (has('app-store') && asBool(appStore.check_updates_daily)) {
      await defaultsWrite('com.apple.SoftwareUpdate', 'ScheduleFrequency', 1, opts.dryRun);
    }

    const dock = cfg.dock ?? {};
    if (has('dock')) {
      const dockMap: Array<[string, string]> = [
        ['autohide', 'autohide'],
        ['tile_size', 'tilesize'],
        ['large_size', 'largesize'],
        ['magnification', 'magnification'],
        ['minimize_to_application', 'minimize-to-application'],
        ['show_process_indicators', 'show-process-indicators'],
        ['orientation', 'orientation'],
      ];
      for (const [source, key] of dockMap) {
        if (dock[source] !== undefined) {
          await defaultsWrite('com.apple.dock', key, dock[source], opts.dryRun);
        }
      }
      if (asBool(dock.disable_rearrange_spaces)) {
        await defaultsWrite('com.apple.dock', 'mru-spaces', false, opts.dryRun);
      }
      if (asBool(dock.disable_recent_apps)) {
        await defaultsWrite('com.apple.dock', 'show-recents', false, opts.dryRun);
      }
    }

    const finder = cfg.finder ?? {};
    if (has('finder')) {
      if (finder.new_window_target === 'home') {
        await defaultsWrite('com.apple.finder', 'NewWindowTarget', 'PfLo', opts.dryRun);
        await defaultsWrite('com.apple.finder', 'NewWindowTargetPath', `file://${realHome()}`, opts.dryRun);
      }
      if (finder.new_window_target === 'desktop') {
        await defaultsWrite('com.apple.finder', 'NewWindowTarget', 'PfDe', opts.dryRun);
        await defaultsWrite('com.apple.finder', 'NewWindowTargetPath', `file://${path.join(realHome(), 'Desktop')}/`, opts.dryRun);
      }
      const finderMap: Array<[string, string]> = [
        ['show_external_drives', 'ShowExternalHardDrivesOnDesktop'],
        ['show_hard_drives', 'ShowHardDrivesOnDesktop'],
        ['show_servers', 'ShowMountedServersOnDesktop'],
        ['show_removable_media', 'ShowRemovableMediaOnDesktop'],
        ['show_hidden_files', 'AppleShowAllFiles'],
        ['show_status_bar', 'ShowStatusBar'],
        ['show_path_bar', 'ShowPathbar'],
        ['show_posix_path_title', '_FXShowPosixPathInTitle'],
        ['sort_folders_first', '_FXSortFoldersFirst'],
        ['empty_trash_securely', 'EmptyTrashSecurely'],
      ];
      for (const [source, key] of finderMap) {
        if (finder[source] !== undefined) {
          await defaultsWrite('com.apple.finder', key, finder[source], opts.dryRun);
        }
      }
      if (asBool(finder.search_current_folder)) {
        await defaultsWrite('com.apple.finder', 'FXDefaultSearchScope', 'SCcf', opts.dryRun);
      }
      if (finder.preferred_view) {
        const map: Record<string, string> = { icon: 'icnv', list: 'Nlsv', column: 'clmv', gallery: 'glyv' };
        await defaultsWrite('com.apple.finder', 'FXPreferredViewStyle', map[finder.preferred_view] ?? 'clmv', opts.dryRun);
      }
      if (asBool(finder.snap_to_grid)) {
        const finderPrefs = path.join(realHome(), 'Library/Preferences/com.apple.finder.plist');
        await runCommand('/usr/libexec/PlistBuddy', ['-c', 'Set :DesktopViewSettings:IconViewSettings:arrangeBy grid', finderPrefs], {
          dryRun: opts.dryRun,
          continueOnError: true,
        });
        await runCommand('/usr/libexec/PlistBuddy', ['-c', 'Set :FK_StandardViewSettings:IconViewSettings:arrangeBy grid', finderPrefs], {
          dryRun: opts.dryRun,
          continueOnError: true,
        });
        await runCommand('/usr/libexec/PlistBuddy', ['-c', 'Set :StandardViewSettings:IconViewSettings:arrangeBy grid', finderPrefs], {
          dryRun: opts.dryRun,
          continueOnError: true,
        });
      }
      if (asBool(finder.expand_info_panes)) {
        await defaultsWriteWithArgs(
          'com.apple.finder',
          'FXInfoPanesExpanded',
          ['write', 'com.apple.finder', 'FXInfoPanesExpanded', '-dict', 'General', '-bool', 'true', 'OpenWith', '-bool', 'true', 'Privileges', '-bool', 'true'],
          opts.dryRun,
        );
      }
    }

    const keyboard = cfg.keyboard ?? {};
    if (has('keyboard')) {
      const keyboardBooleanKeys: Array<[string, string, boolean]> = [
        ['disable_auto_capitalization', 'NSAutomaticCapitalizationEnabled', false],
        ['disable_smart_dashes', 'NSAutomaticDashSubstitutionEnabled', false],
        ['disable_period_substitution', 'NSAutomaticPeriodSubstitutionEnabled', false],
        ['disable_smart_quotes', 'NSAutomaticQuoteSubstitutionEnabled', false],
        ['disable_auto_correct', 'NSAutomaticSpellingCorrectionEnabled', false],
        ['disable_text_completion', 'NSAutomaticTextCompletionEnabled', false],
        ['disable_press_and_hold', 'ApplePressAndHoldEnabled', false],
      ];
      for (const [source, key, target] of keyboardBooleanKeys) {
        if (asBool(keyboard[source])) {
          await defaultsWrite('-g', key, target, opts.dryRun);
        }
      }
      if (keyboard.key_repeat_rate !== undefined) await defaultsWrite('-g', 'KeyRepeat', keyboard.key_repeat_rate, opts.dryRun);
      if (keyboard.initial_key_repeat !== undefined) await defaultsWrite('-g', 'InitialKeyRepeat', keyboard.initial_key_repeat, opts.dryRun);
      if (asBool(keyboard.enable_tab_navigation)) {
        await defaultsWriteWithArgs(
          '-g',
          'NSUserKeyEquivalents',
          ['write', '-g', 'NSUserKeyEquivalents', '-dict-add', 'Show Next Tab', '@~\\U2192'],
          opts.dryRun,
        );
        await defaultsWriteWithArgs(
          '-g',
          'NSUserKeyEquivalents',
          ['write', '-g', 'NSUserKeyEquivalents', '-dict-add', 'Show Previous Tab', '@~\\U2190'],
          opts.dryRun,
        );
      }
    }

    const lang = cfg.language_region ?? {};
    if (has('language-region')) {
      if (Array.isArray(lang.languages) && lang.languages.length > 0) {
        await defaultsWriteWithArgs(
          '-g',
          'AppleLanguages',
          ['write', '-g', 'AppleLanguages', '-array', ...lang.languages.map(String)],
          opts.dryRun,
        );
      }
      if (lang.locale) await defaultsWrite('-g', 'AppleLocale', lang.locale, opts.dryRun);
      if (lang.measurement_units) await defaultsWrite('-g', 'AppleMeasurementUnits', lang.measurement_units, opts.dryRun);
      if (lang.metric_units !== undefined) await defaultsWrite('-g', 'AppleMetricUnits', asBool(lang.metric_units), opts.dryRun);
      if (lang.temperature_unit) await defaultsWrite('-g', 'AppleTemperatureUnit', lang.temperature_unit, opts.dryRun);
      if (asBool(lang.force_24_hour)) await defaultsWrite('-g', 'AppleICUForce24HourTime', true, opts.dryRun);
      if (asBool(lang.hide_language_menu)) await defaultsWrite('com.apple.TextInputMenu', 'visible', false, opts.dryRun);
    }

    const mouse = cfg.mouse ?? {};
    if (has('mouse')) {
      if (mouse.tracking_speed !== undefined) await defaultsWrite('-g', 'com.apple.mouse.scaling', mouse.tracking_speed, opts.dryRun);
      if (mouse.double_click_threshold !== undefined) await defaultsWrite('-g', 'com.apple.mouse.doubleClickThreshold', mouse.double_click_threshold, opts.dryRun);
      if (mouse.scroll_speed !== undefined) await defaultsWrite('-g', 'com.apple.scrollwheel.scaling', mouse.scroll_speed, opts.dryRun);
    }

    const trackpad = cfg.trackpad ?? {};
    if (has('trackpad')) {
      if (asBool(trackpad.tap_to_click)) {
        await defaultsWrite('com.apple.driver.AppleBluetoothMultitouch.trackpad', 'Clicking', true, opts.dryRun);
        await defaultsWrite('com.apple.AppleMultitouchTrackpad', 'Clicking', true, opts.dryRun);
        await defaultsWrite('-g', 'com.apple.mouse.tapBehavior', 1, opts.dryRun);
      }
      if (asBool(trackpad.silent_clicking)) {
        await defaultsWrite('com.apple.AppleMultitouchTrackpad', 'ActuationStrength', 0, opts.dryRun);
        await defaultsWrite('com.apple.driver.AppleBluetoothMultitouch.trackpad', 'ActuationStrength', 0, opts.dryRun);
      }
      if (trackpad.haptic_feedback !== undefined) {
        await defaultsWrite('com.apple.AppleMultitouchTrackpad', 'FirstClickThreshold', trackpad.haptic_feedback, opts.dryRun);
        await defaultsWrite('com.apple.driver.AppleBluetoothMultitouch.trackpad', 'FirstClickThreshold', trackpad.haptic_feedback, opts.dryRun);
      }
      if (trackpad.tracking_speed !== undefined) await defaultsWrite('-g', 'com.apple.trackpad.scaling', trackpad.tracking_speed, opts.dryRun);
      if (asBool(trackpad.disable_swipe_navigation)) {
        await defaultsWrite('com.apple.AppleMultitouchTrackpad', 'TrackpadThreeFingerHorizSwipeGesture', 0, opts.dryRun);
        await defaultsWrite('com.apple.driver.AppleBluetoothMultitouch.trackpad', 'TrackpadThreeFingerHorizSwipeGesture', 0, opts.dryRun);
      }
    }

    const power = cfg.power ?? {};
    if (has('power')) {
      if (power.sleep_on_power !== undefined) {
        await runCommand('sudo', ['pmset', '-c', 'sleep', asString(power.sleep_on_power)], { dryRun: opts.dryRun, continueOnError: true });
      }
      if (power.sleep_on_battery !== undefined) {
        await runCommand('sudo', ['pmset', '-b', 'sleep', asString(power.sleep_on_battery)], { dryRun: opts.dryRun, continueOnError: true });
      }
      if (asBool(power.disable_proximity_wake)) {
        await runCommand('sudo', ['pmset', '-a', 'proximitywake', '0'], { dryRun: opts.dryRun, continueOnError: true });
      }
      if (asBool(power.disable_power_nap)) {
        await runCommand('sudo', ['pmset', '-c', 'powernap', '0'], { dryRun: opts.dryRun, continueOnError: true });
        await runCommand('sudo', ['pmset', '-b', 'powernap', '0'], { dryRun: opts.dryRun, continueOnError: true });
      }
      if (asBool(power.require_password_immediately)) {
        await defaultsWrite('com.apple.screensaver', 'askForPassword', 1, opts.dryRun);
        await defaultsWrite('com.apple.screensaver', 'askForPasswordDelay', 0, opts.dryRun);
      }
      for (const command of serverPowerCommands(power)) {
        await runCommand('sudo', command, { dryRun: opts.dryRun, continueOnError: true });
      }
    }

    if (has('remote-access')) {
      for (const command of REMOTE_ACCESS_COMMANDS) {
        const result = await runCommand('sudo', command, { dryRun: opts.dryRun, continueOnError: true });
        // bootstrap fails harmlessly when Screen Sharing is already loaded
        if (!result.ok && command[0] === 'systemsetup') {
          log.warn('Could not turn on Remote Login (SSH). Give the terminal Full Disk Access, or switch it on in System Settings > General > Sharing.');
        }
      }
      log.warn('Screen Sharing may be view-only until it is switched on once in System Settings > General > Sharing.');
    }

    if (has('auto-login')) {
      const user = realUser() ?? os.userInfo().username;
      if (opts.dryRun) {
        log.info(`[dry-run] would turn on automatic login for ${user} (macOS asks for the password)`);
      } else {
        const fileVault = await runCommand('fdesetup', ['status'], { continueOnError: true });
        const current = await runCommand('defaults', ['read', '/Library/Preferences/com.apple.loginwindow', 'autoLoginUser'], { continueOnError: true });
        if (fileVaultIsOn(fileVault.stdout)) {
          // Warn and carry on: the remaining macOS items must still be applied.
          log.warn('Automatic login was not turned on: FileVault is on, and auto-login needs it off. Turn FileVault off in System Settings > Privacy & Security, then run again.');
        } else if (!(current.ok && current.stdout.trim() === user)) {
          // macOS prompts for the password itself; it never passes through this program.
          const set = await runInteractive('sudo', autoLoginArgs(user));
          if (!set.ok) log.warn('Automatic login was not turned on. Set it in System Settings > Users & Groups.');
        }
      }
    }

    if (has('login-items')) {
      const loginItems = Array.isArray(cfg.login_items) ? cfg.login_items.map(String) : [];
      for (const appPath of loginItems) {
        const script = loginItemScript(appPath);
        const exists = await runCommand('test', ['-e', appPath], { continueOnError: true });
        if (!exists.ok) {
          log.warn(`Login item skipped, not installed: ${appPath}`);
          continue;
        }
        const added = await runAsUser('osascript', ['-e', script], { dryRun: opts.dryRun, continueOnError: true, timeoutMs: 20_000 });
        if (!added.ok) {
          log.warn(`Could not add ${appPath} to the login items (macOS may need you to allow it once on screen). Add it in System Settings > General > Login Items.`);
        }
      }
    }

    const screen = cfg.screen ?? {};
    if (has('screenshots')) {
      if (screen.font_smoothing !== undefined) {
        await defaultsWrite('-g', 'CGFontRenderingFontSmoothingDisabled', false, opts.dryRun);
        await defaultsWrite('-g', 'AppleFontSmoothing', screen.font_smoothing, opts.dryRun);
      }
      if (asBool(screen.enable_hidpi) || asBool(screen.enable_more_space)) {
        await runCommand('sudo', ['defaults', 'write', '/Library/Preferences/com.apple.windowserver', 'DisplayResolutionEnabled', '-bool', 'true'], {
          dryRun: opts.dryRun,
          continueOnError: true,
        });
      }
      if (screen.screenshot_location) {
        const location = asString(screen.screenshot_location).replace(/^~\//, `${realHome()}/`);
        await runCommand('mkdir', ['-p', location], { dryRun: opts.dryRun, continueOnError: true });
        // Ensure the directory is owned by the real user (not root when running under sudo)
        const user = process.env.SUDO_USER || process.env.USER;
        if (user) {
          await runCommand('chown', [user, location], { dryRun: opts.dryRun, continueOnError: true });
        }
        await defaultsWrite('com.apple.screencapture', 'location', location, opts.dryRun);
      }
      if (screen.screenshot_format) await defaultsWrite('com.apple.screencapture', 'type', screen.screenshot_format, opts.dryRun);
      if (screen.disable_screenshot_shadows !== undefined) {
        await defaultsWrite('com.apple.screencapture', 'disable-shadow', asBool(screen.disable_screenshot_shadows), opts.dryRun);
      }
    }

    const menu = cfg.menu_bar ?? {};
    if (has('menu-bar') && asBool(menu.show_full_date_time)) {
      await defaultsWrite('com.apple.menuextra.clock', 'DateFormat', menu.date_format ?? 'EEE MMM d  h:mm:ss a', opts.dryRun);
      await defaultsWrite('com.apple.menuextra.clock', 'Show24Hour', false, opts.dryRun);
      await defaultsWrite('com.apple.menuextra.clock', 'ShowDayOfWeek', true, opts.dryRun);
      await defaultsWrite('com.apple.menuextra.clock', 'ShowDate', 1, opts.dryRun);
      await defaultsWrite('com.apple.menuextra.clock', 'ShowSeconds', true, opts.dryRun);
      if (menu.flash_date_separators !== undefined) {
        await defaultsWrite('com.apple.menuextra.clock', 'FlashDateSeparators', asBool(menu.flash_date_separators), opts.dryRun);
      }
    }

    const terminal = cfg.terminal ?? {};
    if (has('terminal') && asBool(terminal.secure_keyboard_entry)) {
      await defaultsWrite('com.apple.terminal', 'SecureKeyboardEntry', true, opts.dryRun);
    }

    const timeMachine = cfg.time_machine ?? {};
    if (has('time-machine') && asBool(timeMachine.disable_new_disk_prompt)) {
      await defaultsWrite('com.apple.TimeMachine', 'DoNotOfferNewDisksForBackup', true, opts.dryRun);
    }

    const hotCorners = cfg.hot_corners ?? {};
    if (has('hot-corners')) {
      const corners: Array<[string, string, string]> = [
        ['top_left', 'wvous-tl-corner', 'wvous-tl-modifier'],
        ['top_right', 'wvous-tr-corner', 'wvous-tr-modifier'],
        ['bottom_left', 'wvous-bl-corner', 'wvous-bl-modifier'],
        ['bottom_right', 'wvous-br-corner', 'wvous-br-modifier'],
      ];
      for (const [source, cornerKey, modifierKey] of corners) {
        if (hotCorners[source] !== undefined) {
          await defaultsWrite('com.apple.dock', cornerKey, hotCorners[source], opts.dryRun);
          await defaultsWrite('com.apple.dock', modifierKey, 0, opts.dryRun);
        }
      }
    }

    const windowTiling = cfg.window_tiling ?? {};
    if (has('window-tiling')) {
      const windowTilingMap: Array<[string, string]> = [
        ['drag_to_screen_edges', 'EnableTilingByEdgeDrag'],
        ['drag_to_menu_bar', 'EnableTopTilingByEdgeDrag'],
        ['hold_option_to_tile', 'EnableTilingOptionAccelerator'],
        ['tiled_window_margins', 'EnableTiledWindowMargins'],
      ];
      for (const [source, key] of windowTilingMap) {
        if (windowTiling[source] !== undefined) {
          await defaultsWrite('com.apple.WindowManager', key, asBool(windowTiling[source]), opts.dryRun);
        }
      }
    }

    const xcode = cfg.xcode ?? {};
    if (has('xcode')) {
      const xcodeMap: Array<[string, string, unknown]> = [
        ['trim_whitespace', 'DVTTextEditorTrimTrailingWhitespace', true],
        ['trim_whitespace_only_lines', 'DVTTextEditorTrimWhitespaceOnlyLines', true],
        ['disable_case_indent', 'DVTTextIndentCase', false],
        ['indent_on_paste', 'DVTTextIndentOnPaste', true],
        ['hide_authors_panel', 'DVTTextShowAuthors', false],
        ['hide_minimap', 'DVTTextShowMinimap', false],
        ['show_build_steps', 'DVTBuildLogShowSteps', true],
        ['show_analyzer_results', 'DVTAnalyzerResultsViewerShowResultsInline', true],
        ['show_errors', 'DVTIssueNavigatorShowErrors', true],
        ['show_warnings', 'DVTIssueNavigatorShowWarnings', true],
        ['command_click_jumps', 'DVTTextEditorCommandClickJumpsToDefinition', true],
        ['show_indexing_progress', 'IDEIndexShowIndexingProgress', true],
        ['show_build_duration', 'ShowBuildOperationDuration', true],
      ];
      for (const [source, key, value] of xcodeMap) {
        if (asBool(xcode[source])) {
          await defaultsWrite('com.apple.dt.Xcode', key, value, opts.dryRun);
        }
      }
      if (xcode.overscroll_amount !== undefined) {
        await defaultsWrite('com.apple.dt.Xcode', 'DVTTextOverscrollAmount', xcode.overscroll_amount, opts.dryRun);
      }
    }

    await runCommand('killall', ['Dock'], { dryRun: opts.dryRun, continueOnError: true });
    await runCommand('killall', ['Finder'], { dryRun: opts.dryRun, continueOnError: true });
    await runCommand('killall', ['SystemUIServer'], { dryRun: opts.dryRun, continueOnError: true });
    await runCommand('killall', ['ControlStrip'], { dryRun: opts.dryRun, continueOnError: true });
  },
};
