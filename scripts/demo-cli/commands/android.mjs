import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from '../lib/constants.mjs';
import {
  buildAndInstallApk,
  connectAndroidInteractive,
  connectWirelessDevice,
  detectAdbDevicesDetailed,
  ensureAdbServer,
  findAdbBin,
  launchAndroidApp,
  launchScrcpy,
} from '../lib/adb.mjs';
import { installHint, isValidFps, isValidHostPort, sleep } from '../lib/process.mjs';
import { ensureRequiredRepos } from '../lib/workspace.mjs';
import { c, createSpinner, isInteractiveTty, ui } from '../lib/ui.mjs';

function reportDeviceIssues(issues) {
  for (const issue of issues) {
    if (issue.state === 'unauthorized') {
      ui.warn(`Device ${issue.serial} is unauthorized. Unlock your phone and tap "Allow USB debugging".`);
    } else {
      ui.warn(`Device ${issue.serial} is ${issue.state}. Replug USB or run: node scripts/demo-cli/run-demo.mjs android restart-adb`);
    }
  }
}

async function resolveTargetSerial({ adb, device, wireless, noInput }) {
  if (wireless) {
    if (!isValidHostPort(wireless)) {
      ui.error('--wireless requires <ip:port> (e.g. 192.168.10.1:44775).');
      return { serial: '', wirelessAddr: '', exitCode: EXIT_USAGE };
    }
    const res = await connectWirelessDevice(adb, wireless);
    if (res.output) ui.info(res.output);
    if (res.ok) {
      return { serial: res.serial, wirelessAddr: wireless, exitCode: EXIT_OK };
    }
    reportDeviceIssues(res.issues);
    ui.error(`Could not establish an online ADB session to ${wireless}.`);
    return { serial: '', wirelessAddr: '', exitCode: EXIT_ERROR };
  }

  const { ready, issues } = await detectAdbDevicesDetailed();
  if (device) {
    const matched = ready.find((d) => d.serial === device);
    if (matched) return { serial: matched.serial, wirelessAddr: '', exitCode: EXIT_OK };
    const matchedIssue = issues.find((d) => d.serial === device);
    if (matchedIssue) {
      reportDeviceIssues([matchedIssue]);
    } else {
      ui.error(`Requested ADB device '${device}' is not connected.`);
    }
    return { serial: '', wirelessAddr: '', exitCode: EXIT_ERROR };
  }

  if (ready.length > 0) {
    return { serial: ready[0].serial, wirelessAddr: '', exitCode: EXIT_OK };
  }

  if (issues.length > 0) {
    reportDeviceIssues(issues);
  }

  if (isInteractiveTty(noInput)) {
    const conn = await connectAndroidInteractive();
    if (conn.serial) {
      return { serial: conn.serial, wirelessAddr: conn.wirelessAddr || '', exitCode: EXIT_OK };
    }
  }

  ui.error('No online Android device detected via ADB.');
  ui.info('Connect a USB device or run: node scripts/demo-cli/run-demo.mjs android connect');
  return { serial: '', wirelessAddr: '', exitCode: EXIT_ERROR };
}

export async function runAndroidConnectCommand({ noInput = false } = {}) {
  ui.intro('Android ADB Connection Wizard');
  if (!isInteractiveTty(noInput)) {
    ui.error('android connect requires an interactive terminal.');
    return EXIT_USAGE;
  }
  const res = await connectAndroidInteractive();
  ui.outro(res.serial ? c.green(`Ready on ${res.serial}`) : 'No device connected.');
  return EXIT_OK;
}

export async function runAndroidRestartAdbCommand({ noInput = false } = {}) {
  const adb = findAdbBin();
  if (!adb) {
    ui.error(`ADB is not installed. Install with: ${installHint('adb')}`);
    return EXIT_ERROR;
  }
  ui.intro('Restart ADB Daemon');
  const s = createSpinner(noInput);
  s.start('Restarting ADB daemon...');
  await ensureAdbServer(true);
  await sleep(1000);
  const { ready, issues } = await detectAdbDevicesDetailed(false);
  s.stop('ADB server restarted.');
  if (ready.length > 0) {
    ui.note(ready.map((d) => `• ${d.model} (${c.cyan(d.serial)})`).join('\n'), `Discovered ${ready.length} Device(s)`);
  } else {
    ui.info('No online devices currently detected.');
  }
  if (issues.length > 0) {
    reportDeviceIssues(issues);
  }
  ui.outro(c.green('Done.'));
  return EXIT_OK;
}

export async function runAndroidApkCommand(
  ws,
  { env = 'local', device = '', wireless = '', mirror = false, alwaysOnTop = false, fps = '60', noInput = false } = {}
) {
  if (!['local', 'prod'].includes(env)) {
    ui.error(`Invalid --env value '${env}'. Expected 'local' or 'prod'.`);
    return EXIT_USAGE;
  }
  if (!isValidFps(fps)) {
    ui.error(`Invalid --fps value '${fps}'. Expected an integer between 15 and 240.`);
    return EXIT_USAGE;
  }

  ui.intro(`Build & Install Android APK (${env === 'prod' ? 'Live Firebase' : 'Local Emulator'})`);
  await ensureRequiredRepos(ws, { needApi: false, needFlutter: true, noInput });

  const adb = findAdbBin();
  if (!adb) {
    ui.error(`ADB is not installed. Install with: ${installHint('adb')}`);
    return EXIT_ERROR;
  }

  const resolved = await resolveTargetSerial({ adb, device, wireless, noInput });
  if (!resolved.serial) return resolved.exitCode;

  const result = buildAndInstallApk({
    adb,
    serial: resolved.serial,
    flutterDir: ws.flutterDir,
    envMode: env,
  });
  if (!result.ok) {
    ui.error(result.error);
    return EXIT_ERROR;
  }

  if (mirror || alwaysOnTop) {
    const session = launchScrcpy({
      serial: resolved.serial,
      fps,
      alwaysOnTop,
      adbReverse: env === 'local',
      wireless: resolved.wirelessAddr || wireless,
    });
    if (!session.launched) return EXIT_ERROR;
    ui.info('Close the scrcpy window or press Ctrl+C to finish.');
    const outcome = await session.done;
    if (outcome.reason === 'failed' || outcome.reason === 'max-retries') {
      return EXIT_ERROR;
    }
  }

  ui.outro(c.green('APK ready on device.'));
  return EXIT_OK;
}

export async function runAndroidMirrorCommand({
  device = '',
  wireless = '',
  alwaysOnTop = false,
  fps = '60',
  noInput = false,
} = {}) {
  if (!isValidFps(fps)) {
    ui.error(`Invalid --fps value '${fps}'. Expected an integer between 15 and 240.`);
    return EXIT_USAGE;
  }
  ui.intro('Android Screen Mirror (scrcpy)');
  const adb = findAdbBin();
  if (!adb) {
    ui.error(`ADB is not installed. Install with: ${installHint('adb')}`);
    return EXIT_ERROR;
  }
  const resolved = await resolveTargetSerial({ adb, device, wireless, noInput });
  if (!resolved.serial) return resolved.exitCode;

  launchAndroidApp(adb, resolved.serial);
  const session = launchScrcpy({
    serial: resolved.serial,
    fps,
    alwaysOnTop,
    wireless: resolved.wirelessAddr || wireless,
  });
  if (!session.launched) return EXIT_ERROR;

  ui.info('Close the scrcpy window or press Ctrl+C to exit.');
  const outcome = await session.done;
  return outcome.reason === 'failed' || outcome.reason === 'max-retries' ? EXIT_ERROR : EXIT_OK;
}
