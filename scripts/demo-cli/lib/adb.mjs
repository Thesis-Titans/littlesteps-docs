import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { ANDROID_APP_ID, IS_WIN, IS_WSL } from './constants.mjs';
import {
  commandExists,
  getPortPids,
  installHint,
  isShuttingDown,
  isValidHostPort,
  onShutdown,
  runProbe,
  runSync,
  sleep,
  spawnManaged,
} from './process.mjs';
import { c, createSpinner, promptOrCancel, ui } from './ui.mjs';

const scrcpyCapabilitiesCache = new Map();
const WSL_WINDOWS_ADB_PORT = 5038;
const USER_SET_ADB_SERVER_ENV = Boolean(process.env.ANDROID_ADB_SERVER_PORT || process.env.ADB_SERVER_SOCKET);

let cachedWinAdbBin;
let cachedBridgeWinAdb;
let wslBridgeActive = false;
let wslBridgeFailed = false;

export function findAdbBin() {
  if (commandExists('adb')) return 'adb';
  const candidates = IS_WIN
    ? [
        path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
        path.join(process.env.ANDROID_HOME || '', 'platform-tools', 'adb.exe'),
        path.join(process.env.ANDROID_SDK_ROOT || '', 'platform-tools', 'adb.exe'),
      ]
    : [
        path.join(process.env.ANDROID_HOME || '', 'platform-tools', 'adb'),
        path.join(process.env.ANDROID_SDK_ROOT || '', 'platform-tools', 'adb'),
        path.join(os.homedir(), 'Android', 'Sdk', 'platform-tools', 'adb'),
        path.join(os.homedir(), 'android-sdk', 'platform-tools', 'adb'),
        path.join(os.homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
      ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Classifies an ADB serial into `'usb'`, `'wireless'`, or `'mdns'`.
 */
export function classifyAdbTransport(serial = '') {
  if (serial.includes('_adb-tls-connect._tcp')) return 'mdns';
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(serial)) return 'wireless';
  return 'usb';
}

/**
 * Evaluates an `adb get-state` probe result without treating multi-device or
 * unauthorized-device errors as a crashed daemon.
 */
export function isAdbGetStateHealthy(probe) {
  if (!probe) return false;
  if (probe.status === 0) return true;
  return /no devices|device offline|more than one device|unauthorized|recovery|sideload|authorizing/i.test(
    probe.stderr || ''
  );
}

export function isAdbServerHealthy() {
  const adb = findAdbBin();
  if (!adb) return false;
  return isAdbGetStateHealthy(runProbe(adb, ['get-state'], 2000));
}

export function parseAdbProtocolVersion(output = '') {
  const match = String(output || '').match(/Android Debug Bridge version\s+([0-9.]+)/i);
  return match ? match[1] : '';
}

export function getActiveAdbPort() {
  return String(process.env.ANDROID_ADB_SERVER_PORT || '5037');
}

export function isWindowsAdbBridgeActive() {
  return wslBridgeActive;
}

function listWslInteropSockets() {
  try {
    if (!fs.existsSync('/run/WSL')) return [];
    return fs
      .readdirSync('/run/WSL')
      .filter((name) => name.endsWith('_interop') && name !== '1_interop')
      .map((name) => {
        const fullPath = path.join('/run/WSL', name);
        try {
          return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .map((item) => item.fullPath);
  } catch {
    return [];
  }
}

function runWindowsAdb(winAdb, args, { timeout = 5000, stdio = 'pipe' } = {}) {
  const envInterop = process.env.WSL_INTEROP && fs.existsSync(process.env.WSL_INTEROP) ? process.env.WSL_INTEROP : '';
  const latestSockets = listWslInteropSockets();
  const primaryInterop = envInterop || latestSockets[0] || '';
  const buildEnv = (interopPath) => (interopPath ? { ...process.env, WSL_INTEROP: interopPath } : { ...process.env });

  let res = spawnSync(winAdb, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    stdio,
    env: buildEnv(primaryInterop),
  });

  if (res.error?.code === 'ETIMEDOUT') {
    const newest = listWslInteropSockets()[0] || '';
    if (newest && newest !== primaryInterop) {
      res = spawnSync(winAdb, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout,
        stdio,
        env: buildEnv(newest),
      });
    }
  }
  return res;
}

function findWindowsAdbBin() {
  if (!IS_WSL) return null;
  if (cachedWinAdbBin !== undefined) return cachedWinAdbBin;

  if (commandExists('adb.exe')) {
    cachedWinAdbBin = 'adb.exe';
    return cachedWinAdbBin;
  }

  const candidates = [];
  const currentUser = process.env.USER || '';
  if (currentUser) {
    candidates.push(`/mnt/c/Users/${currentUser}/AppData/Local/Android/Sdk/platform-tools/adb.exe`);
  }
  try {
    const usersDir = '/mnt/c/Users';
    if (fs.existsSync(usersDir)) {
      const skip = new Set(['All Users', 'Default', 'Default User', 'Public', 'WsiAccount']);
      for (const entry of fs.readdirSync(usersDir)) {
        if (!skip.has(entry)) {
          candidates.push(`/mnt/c/Users/${entry}/AppData/Local/Android/Sdk/platform-tools/adb.exe`);
        }
      }
    }
  } catch {
    // Ignore Windows profile scan errors
  }
  candidates.push('/mnt/c/platform-tools/adb.exe');

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      cachedWinAdbBin = candidate;
      return cachedWinAdbBin;
    }
  }
  cachedWinAdbBin = null;
  return null;
}

function hasWslAttachedUsbDevices() {
  try {
    const root = '/dev/bus/usb';
    if (!fs.existsSync(root)) return false;
    for (const bus of fs.readdirSync(root)) {
      const busPath = path.join(root, bus);
      if (fs.statSync(busPath).isDirectory() && fs.readdirSync(busPath).length > 0) {
        return true;
      }
    }
  } catch {
    // Ignore missing USB sysfs/devfs inside WSL2
  }
  return false;
}

function isTcpPortOpen(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function canBridgeWindowsAdb(linuxAdb) {
  if (!IS_WSL || USER_SET_ADB_SERVER_ENV || !linuxAdb) return null;
  if (cachedBridgeWinAdb !== undefined) return cachedBridgeWinAdb;

  const winAdb = findWindowsAdbBin();
  if (!winAdb) {
    cachedBridgeWinAdb = null;
    return null;
  }

  const linuxVer = parseAdbProtocolVersion(runProbe(linuxAdb, ['version'], 2500).stdout);
  const winVer = parseAdbProtocolVersion(runWindowsAdb(winAdb, ['version'], { timeout: 4000 }).stdout);
  cachedBridgeWinAdb = linuxVer && winVer && linuxVer === winVer ? winAdb : null;
  return cachedBridgeWinAdb;
}

async function activateWslWindowsAdbBridge(linuxAdb, { forceRestart = false } = {}) {
  if (!IS_WSL || USER_SET_ADB_SERVER_ENV || hasWslAttachedUsbDevices()) return false;
  if (!forceRestart && wslBridgeFailed) return false;

  const winAdb = canBridgeWindowsAdb(linuxAdb);
  if (!winAdb) return false;

  const portStr = String(WSL_WINDOWS_ADB_PORT);
  if (forceRestart) {
    wslBridgeFailed = false;
    runWindowsAdb(winAdb, ['-P', portStr, 'kill-server'], { timeout: 3000, stdio: 'ignore' });
  }

  let alreadyReachable =
    !forceRestart && getPortPids(WSL_WINDOWS_ADB_PORT).length === 0 && (await isTcpPortOpen('127.0.0.1', WSL_WINDOWS_ADB_PORT));

  if (!alreadyReachable) {
    if (getPortPids(WSL_WINDOWS_ADB_PORT).length > 0) return false;
    runWindowsAdb(winAdb, ['-P', portStr, 'start-server'], { timeout: 8000, stdio: 'ignore' });
    for (let i = 0; i < 10; i++) {
      if (await isTcpPortOpen('127.0.0.1', WSL_WINDOWS_ADB_PORT)) {
        alreadyReachable = true;
        break;
      }
      await sleep(250);
    }
  }

  if (!alreadyReachable || getPortPids(WSL_WINDOWS_ADB_PORT).length > 0) {
    wslBridgeFailed = true;
    return false;
  }

  process.env.ANDROID_ADB_SERVER_PORT = portStr;
  wslBridgeActive = true;

  if (!isAdbServerHealthy()) {
    delete process.env.ANDROID_ADB_SERVER_PORT;
    wslBridgeActive = false;
    wslBridgeFailed = true;
    return false;
  }

  return true;
}

/**
 * Starts or restarts the standard ADB server daemon cleanly.
 */
export async function ensureAdbServer(forceRestart = false) {
  const adb = findAdbBin();
  if (!adb) return false;

  if (IS_WSL && !USER_SET_ADB_SERVER_ENV && !hasWslAttachedUsbDevices()) {
    if (forceRestart) wslBridgeFailed = false;
    if (wslBridgeActive || forceRestart) {
      if (await activateWslWindowsAdbBridge(adb, { forceRestart })) {
        return true;
      }
      wslBridgeActive = false;
      delete process.env.ANDROID_ADB_SERVER_PORT;
    }
  }

  if (!forceRestart && isAdbServerHealthy()) return true;

  if (forceRestart) {
    runProbe(adb, ['kill-server'], 2000);
  }
  spawnSync(adb, ['start-server'], {
    stdio: 'ignore',
    windowsHide: true,
    timeout: 5000,
  });

  for (let i = 0; i < 8; i++) {
    if (isAdbServerHealthy()) return true;
    await sleep(250);
  }
  return isAdbServerHealthy();
}

/**
 * Parses `adb devices -l` output into deduplicated online `ready` devices and
 * non-ready `issues` (`unauthorized`, `offline`, etc.).
 */
export function parseAdbDevicesOutput(stdout = '') {
  const byModel = new Map();
  const issues = [];

  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('*') || /^List of devices attached/i.test(trimmed)) {
      continue;
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) continue;

    const serial = parts[0];
    const state = parts[1];
    const modelToken = parts.find((p) => p.startsWith('model:'));
    const model = modelToken ? modelToken.slice(6) : 'Android';
    const transport = classifyAdbTransport(serial);
    const rank = transport === 'usb' ? 1 : transport === 'wireless' ? 2 : 3;

    if (state === 'device') {
      const existing = byModel.get(model);
      if (!existing || rank < existing.rank) {
        byModel.set(model, { serial, state, model, transport, rank });
      }
    } else {
      issues.push({ serial, state, model, transport, rank });
    }
  }

  const ready = [...byModel.values()].sort((a, b) => a.rank - b.rank || a.model.localeCompare(b.model));
  return { ready, issues };
}

/**
 * Parses `adb mdns services` output for Android 11+ Wireless Debugging targets.
 */
export function parseMdnsServicesOutput(stdout = '') {
  const services = [];
  const seen = new Set();

  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('*') || /^List of discovered/i.test(trimmed)) {
      continue;
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const [name, rawType, address] = parts;
    const type = rawType.replace(/\.$/, '');
    if (type !== '_adb-tls-connect._tcp') continue;
    if (!isValidHostPort(address) || seen.has(address)) continue;
    seen.add(address);
    services.push({ name, type, address });
  }

  return services;
}

/**
 * Detects ADB devices and separates ready targets from unauthorized/offline issues.
 */
export async function detectAdbDevicesDetailed(autoStart = true) {
  const adb = findAdbBin();
  if (!adb) return { ready: [], issues: [] };

  let res = runProbe(adb, ['devices', '-l'], 3500);
  if ((res.status !== 0 || res.error) && autoStart) {
    await ensureAdbServer(true);
    res = runProbe(adb, ['devices', '-l'], 3500);
  }
  if (res.status !== 0) return { ready: [], issues: [] };

  const parsed = parseAdbDevicesOutput(res.stdout);
  if (
    parsed.ready.length === 0 &&
    parsed.issues.length === 0 &&
    IS_WSL &&
    autoStart &&
    !wslBridgeActive &&
    !wslBridgeFailed &&
    !USER_SET_ADB_SERVER_ENV &&
    !hasWslAttachedUsbDevices()
  ) {
    const bridged = await activateWslWindowsAdbBridge(adb, { forceRestart: false });
    if (bridged) {
      const res2 = runProbe(adb, ['devices', '-l'], 3500);
      if (res2.status === 0) return parseAdbDevicesOutput(res2.stdout);
    }
  }

  return parsed;
}

/**
 * Detects connected ADB devices deduplicated by model (USB > IP:port > mDNS).
 */
export async function detectAdbDevices(autoStart = true) {
  const { ready } = await detectAdbDevicesDetailed(autoStart);
  return ready;
}

export function discoverMdnsWirelessDevices() {
  const adb = findAdbBin();
  if (!adb) return [];
  const res = runProbe(adb, ['mdns', 'services'], 2500);
  if (res.status !== 0) return [];
  return parseMdnsServicesOutput(res.stdout);
}

/**
 * Connects to a Wireless Debugging `ip:port` endpoint, clearing stale offline
 * sockets first and verifying that the target transitions to `device`.
 */
export async function connectWirelessDevice(adb, address) {
  const current = await detectAdbDevicesDetailed(false);
  if (current.issues.some((d) => d.serial === address && d.state === 'offline')) {
    runProbe(adb, ['disconnect', address], 2500);
  }

  const res = runProbe(adb, ['connect', address], 5000);
  const output = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  const status = await detectAdbDevicesDetailed(false);
  const matched = status.ready.find((d) => d.serial === address) || null;

  return {
    ok: Boolean(matched),
    serial: matched?.serial || '',
    model: matched?.model || '',
    issues: status.issues,
    output,
  };
}

export async function connectAndroidInteractive() {
  const adb = findAdbBin();
  if (!adb) {
    ui.error(`ADB is not installed. Install with: ${installHint('adb')}`);
    return { serial: '', wirelessAddr: '' };
  }

  while (true) {
    const mode = await promptOrCancel(
      clack.select({
        message: 'How would you like to connect your Android phone?',
        options: [
          { value: 'usb', label: 'USB Cable', hint: 'plug in & scan' },
          { value: 'wireless', label: 'Wireless Debugging (connect)', hint: 'mDNS auto-detect or IP:port' },
          { value: 'pair', label: 'Wireless Debugging (pair + connect)', hint: 'Android 11+ 6-digit code' },
          { value: 'restart', label: 'Restart ADB Server', hint: 'unfreeze stale USB/Wi-Fi sockets' },
          { value: 'skip', label: 'Skip for now' },
        ],
        initialValue: 'skip',
      })
    );

    if (mode === 'skip') return { serial: '', wirelessAddr: '' };

    if (mode === 'usb') {
      const checklist = [
        '• Connect phone via a USB data cable',
        '• Enable Settings → Developer options → USB debugging',
        '• Tap "Allow USB debugging" on your phone screen',
        ...(IS_WSL
          ? [
              '• WSL Notice: With mirrored networking + Windows Platform-Tools, USB bridges automatically via adb.exe; otherwise use "usbipd wsl attach" or Wireless Debugging.',
            ]
          : []),
      ].join('\n');
      ui.note(checklist, 'USB Setup Checklist');
      await promptOrCancel(clack.confirm({ message: 'Ready to scan for USB device?', initialValue: true }));
      const { ready, issues } = await detectAdbDevicesDetailed();
      if (ready.length > 0) {
        ui.success(`Connected: ${ready[0].model} (${c.cyan(ready[0].serial)})`);
        return { serial: ready[0].serial, wirelessAddr: '' };
      }
      if (issues.length > 0) {
        for (const issue of issues) {
          if (issue.state === 'unauthorized') {
            ui.warn(
              `Device ${issue.serial} is unauthorized. Unlock your phone and tap "Allow USB debugging".`
            );
          } else {
            ui.warn(
              `Device ${issue.serial} is ${issue.state}. Replug the USB cable or choose Restart ADB Server.`
            );
          }
        }
      } else {
        ui.warn('No device detected yet. Check the cable/prompt or try Restart ADB Server.');
      }
      continue;
    }

    if (mode === 'restart') {
      const s = createSpinner();
      s.start('Restarting ADB daemon...');
      await ensureAdbServer(true);
      await sleep(1000);
      const { ready } = await detectAdbDevicesDetailed(false);
      s.stop(ready.length > 0 ? `Discovered ${ready[0].model} (${ready[0].serial})` : 'ADB daemon restarted.');
      if (ready.length > 0) {
        return { serial: ready[0].serial, wirelessAddr: '' };
      }
      continue;
    }

    if (mode === 'pair') {
      ui.info('On phone: Settings → Developer options → Wireless debugging → Pair device with pairing code');
      const pairAddr = await promptOrCancel(
        clack.text({
          message: 'Pairing IP:port:',
          placeholder: '192.168.10.1:37123',
          validate: (v) => (!isValidHostPort(v.trim()) ? 'Enter valid IP:port (e.g. 192.168.10.1:37123)' : undefined),
        })
      );
      const pairCode = await promptOrCancel(
        clack.text({
          message: '6-digit Wi-Fi pairing code:',
          placeholder: '123456',
          validate: (v) => (!/^\d{6}$/.test(v.trim()) ? 'Enter the 6-digit pairing code' : undefined),
        })
      );
      runSync(adb, ['pair', pairAddr.trim(), pairCode.trim()], { stdio: 'inherit' });
    }

    if (mode === 'wireless' || mode === 'pair') {
      let targetAddr = '';
      const discovered = discoverMdnsWirelessDevices();
      if (discovered.length > 0) {
        const picked = await promptOrCancel(
          clack.select({
            message: 'Select discovered Wireless Debugging device or enter manually:',
            options: [
              ...discovered.map((svc) => ({
                value: svc.address,
                label: svc.address,
                hint: svc.name,
              })),
              { value: '__manual__', label: 'Enter IP:port manually' },
            ],
            initialValue: discovered[0].address,
          })
        );
        if (picked !== '__manual__') targetAddr = picked;
      }

      if (!targetAddr) {
        ui.info('On phone: Settings → Developer options → Wireless debugging (main screen IP & port)');
        const addr = await promptOrCancel(
          clack.text({
            message: 'Connect IP:port:',
            placeholder: '192.168.10.1:44775',
            validate: (v) => (!isValidHostPort(v.trim()) ? 'Enter valid IP:port (e.g. 192.168.10.1:44775)' : undefined),
          })
        );
        targetAddr = addr.trim();
      }

      const res = await connectWirelessDevice(adb, targetAddr);
      if (res.output) ui.info(res.output);
      if (res.ok) {
        ui.success(`Connected: ${res.model} (${c.cyan(res.serial)})`);
        return { serial: res.serial, wirelessAddr: targetAddr };
      }
      ui.warn(`Could not verify online connection to ${targetAddr}. Check IP/port and Wi-Fi network.`);
    }
  }
}

export function applyAdbReverse(adb, serial) {
  for (const port of ['5001', '9099']) {
    const res = runSync(adb, ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`]);
    if (res.status !== 0) {
      const detail = `${res.stderr || ''}\n${res.stdout || ''}`.trim() || `exit code ${res.status}`;
      const error = `ADB reverse failed for tcp:${port} on ${serial}: ${detail}`;
      ui.warn(`[Android] ${error}`);
      return { ok: false, error };
    }
  }
  ui.success(`[Android] ADB reverse active on ${serial} (ports 5001 & 9099).`);
  return { ok: true };
}

export function clearAdbReverse(adb, serial) {
  runSync(adb, ['-s', serial, 'reverse', '--remove-all']);
}

export function launchAndroidApp(adb, serial) {
  const res = runSync(adb, [
    '-s',
    serial,
    'shell',
    'monkey',
    '-p',
    ANDROID_APP_ID,
    '-c',
    'android.intent.category.LAUNCHER',
    '1',
  ]);
  const output = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  if (res.status !== 0 || output.includes('No activities found')) {
    ui.warn(
      `[Android] Could not launch ${ANDROID_APP_ID} on ${serial}. Install the APK first with: node scripts/demo-cli/run-demo.mjs android apk --env local`
    );
    return false;
  }
  return true;
}

/**
 * Probes `scrcpy --help` once per binary to check optional flag support.
 */
export function detectScrcpyCapabilities(scrcpyBin = 'scrcpy') {
  if (scrcpyCapabilitiesCache.has(scrcpyBin)) {
    return scrcpyCapabilitiesCache.get(scrcpyBin);
  }
  const probe = runProbe(scrcpyBin, ['--help'], 3000);
  const helpText = `${probe.stdout || ''}\n${probe.stderr || ''}`;
  const caps = {
    supportsScreenOffTimeout: helpText.includes('--screen-off-timeout'),
    supportsRenderDriver: helpText.includes('--render-driver'),
  };
  scrcpyCapabilitiesCache.set(scrcpyBin, caps);
  return caps;
}

/**
 * Builds scrcpy CLI arguments tuned to the active transport (`usb` vs `wireless`/`mdns`).
 */
export function buildScrcpyArgs({
  serial,
  fps = '60',
  alwaysOnTop = false,
  transport,
  supportsScreenOffTimeout = false,
  renderDriver = '',
}) {
  const resolvedTransport = transport || classifyAdbTransport(serial);
  const bitrate = resolvedTransport === 'wireless' || resolvedTransport === 'mdns' ? '4M' : '8M';
  const args = [
    '-s',
    serial,
    '--window-title',
    'LittleSteps — Android',
    '--stay-awake',
    `--max-fps=${fps}`,
    '--max-size=1080',
    `--video-bit-rate=${bitrate}`,
    '--video-codec=h264',
    '--no-audio',
  ];
  if (supportsScreenOffTimeout) args.push('--screen-off-timeout=1800');
  if (alwaysOnTop) args.push('--always-on-top');
  if (renderDriver) args.push(`--render-driver=${renderDriver}`);
  return args;
}

function readLogTail(logPath, byteOffset = 0, maxLines = 4) {
  try {
    if (!fs.existsSync(logPath)) return '';
    const raw = fs.readFileSync(logPath);
    const slice = byteOffset > 0 && raw.length > byteOffset ? raw.subarray(byteOffset) : raw;
    return slice
      .toString('utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-maxLines)
      .join(' | ');
  } catch {
    return '';
  }
}

/**
 * Validates the target dart-define config file, builds the arm64 APK,
 * installs it on the given ADB serial, and launches the app.
 */
export function buildAndInstallApk({ adb, serial, flutterDir, envMode }) {
  const cfgRelPath = envMode === 'prod' ? 'config/production.json' : 'config/local.device.json';
  const cfgFullPath = path.join(flutterDir, cfgRelPath);
  if (!fs.existsSync(cfgFullPath)) {
    const exampleHint =
      envMode === 'prod'
        ? `Copy config/production.example.json to config/production.json and fill in your live API_BASE_URL & FIREBASE_API_KEY.`
        : `Ensure ${cfgRelPath} exists in ${flutterDir}.`;
    return { ok: false, error: `Missing Flutter build config: ${cfgFullPath}\n${exampleHint}` };
  }

  const buildMode = envMode === 'prod' ? 'release' : 'profile';
  ui.step(`[Android] Building arm64 ${buildMode} APK (${cfgRelPath})...`);
  const built = runSync(
    'flutter',
    ['build', 'apk', `--${buildMode}`, '--target-platform', 'android-arm64', `--dart-define-from-file=${cfgRelPath}`],
    { cwd: flutterDir, stdio: 'inherit' }
  );
  if (built.status !== 0) {
    return { ok: false, error: `Flutter ${buildMode} APK build failed.` };
  }

  const apkPath = path.join(flutterDir, 'build', 'app', 'outputs', 'flutter-apk', `app-${buildMode}.apk`);
  ui.step(`[Android] Installing APK onto ${serial}...`);
  let installed = runSync(adb, ['-s', serial, 'install', '-r', apkPath]);
  if (installed.stdout) process.stdout.write(installed.stdout);
  if (installed.stderr) process.stderr.write(installed.stderr);

  const installLog = `${installed.stdout || ''}\n${installed.stderr || ''}`;
  if (installed.status !== 0 && installLog.includes('INSTALL_FAILED_UPDATE_INCOMPATIBLE')) {
    ui.warn(`[Android] Existing build signature differs; reinstalling ${ANDROID_APP_ID} cleanly...`);
    runSync(adb, ['-s', serial, 'uninstall', ANDROID_APP_ID], { stdio: 'inherit' });
    installed = runSync(adb, ['-s', serial, 'install', '-r', apkPath], { stdio: 'inherit' });
  }

  if (installed.status !== 0) {
    return { ok: false, error: `Failed to install APK on ${serial}.` };
  }

  if (envMode === 'prod') {
    clearAdbReverse(adb, serial);
  } else {
    const rev = applyAdbReverse(adb, serial);
    if (!rev.ok) return { ok: false, error: rev.error };
  }
  launchAndroidApp(adb, serial);
  ui.success(`[Android] Installed and launched (${envMode === 'prod' ? 'live Firebase' : 'local emulator'}).`);
  return { ok: true };
}

/**
 * Launches `scrcpy` under a supervisor loop that applies WSLg X11/software
 * rendering fallbacks when needed, preserves diagnostics in `/tmp/littlesteps-scrcpy.log`,
 * and automatically reconnects unexpected mid-session drops.
 */
export function launchScrcpy({
  serial,
  fps = '60',
  alwaysOnTop = false,
  adbReverse = false,
  wireless = '',
  autoReconnect = true,
  maxConsecutiveFastFailures = 5,
  _deps = {},
}) {
  const deps = {
    adbBin: 'adbBin' in _deps ? _deps.adbBin : findAdbBin(),
    commandExists: _deps.commandExists || commandExists,
    spawnManaged: _deps.spawnManaged || spawnManaged,
    detectAdbDevicesDetailed: _deps.detectAdbDevicesDetailed || detectAdbDevicesDetailed,
    connectWirelessDevice: _deps.connectWirelessDevice || connectWirelessDevice,
    applyAdbReverse: _deps.applyAdbReverse || applyAdbReverse,
    sleep: _deps.sleep || sleep,
    isShuttingDown: _deps.isShuttingDown || isShuttingDown,
    onShutdown: _deps.onShutdown || onShutdown,
    detectScrcpyCapabilities: _deps.detectScrcpyCapabilities || detectScrcpyCapabilities,
    logPath: _deps.logPath || path.join(os.tmpdir(), 'littlesteps-scrcpy.log'),
  };

  if (!deps.commandExists('scrcpy')) {
    ui.warn(`[Android] scrcpy is not installed. Install with: ${installHint('scrcpy')}`);
    return {
      launched: false,
      done: Promise.resolve({ reason: 'missing-binary', exitCode: 1 }),
      stop: () => {},
      logPath: deps.logPath,
    };
  }

  const caps = deps.detectScrcpyCapabilities('scrcpy');
  const backoffMs = [2000, 3000, 5000, 5000, 8000];
  let stopped = false;
  let activeSerial = serial;
  let activeModel = '';
  let activeChild = null;
  let renderDriver = '';
  let useX11Fallback = false;
  let appliedDisplayFallback = false;

  const stop = () => {
    stopped = true;
    if (activeChild && !activeChild.killed && activeChild.pid) {
      if (IS_WIN) {
        runSync('taskkill', ['/PID', String(activeChild.pid), '/T', '/F']);
      } else {
        try {
          activeChild.kill('SIGINT');
        } catch {
          // Ignore already-exited child
        }
      }
    }
  };

  const unregisterShutdown = deps.onShutdown(() => {
    stop();
  });

  const spawnAttempt = (appendLog) => {
    const transport = classifyAdbTransport(activeSerial);
    const scArgs = buildScrcpyArgs({
      serial: activeSerial,
      fps,
      alwaysOnTop,
      transport,
      supportsScreenOffTimeout: caps.supportsScreenOffTimeout,
      renderDriver: caps.supportsRenderDriver ? renderDriver : '',
    });

    let startByteOffset = 0;
    let spawnOpts = { stdio: 'ignore' };
    let fdToClose = null;
    try {
      if (appendLog && fs.existsSync(deps.logPath)) {
        startByteOffset = fs.statSync(deps.logPath).size;
        fs.appendFileSync(deps.logPath, `\n--- Reconnect ${new Date().toISOString()} (${activeSerial}) ---\n`);
        startByteOffset = fs.statSync(deps.logPath).size;
      }
      fdToClose = fs.openSync(deps.logPath, appendLog ? 'a' : 'w');
      spawnOpts = { stdio: ['ignore', fdToClose, fdToClose] };
    } catch {
      fdToClose = null;
    }

    if (useX11Fallback) {
      spawnOpts.env = { ...process.env, SDL_VIDEODRIVER: 'x11' };
    }

    const child = deps.spawnManaged('scrcpy', scArgs, spawnOpts);
    if (fdToClose !== null) {
      try {
        fs.closeSync(fdToClose);
      } catch {
        // Ignore close error
      }
    }
    return { child, startByteOffset, startedAt: Date.now() };
  };

  const initial = spawnAttempt(false);
  activeChild = initial.child;

  const initialTransport = classifyAdbTransport(activeSerial);
  const initialBitrate = initialTransport === 'wireless' || initialTransport === 'mdns' ? '4M' : '8M';
  ui.success(`[Android] scrcpy launched (${fps} fps, 1080p, ${initialBitrate}) for ${activeSerial}.`);

  const done = (async () => {
    let current = initial;
    let consecutiveFastFailures = 0;

    try {
      while (true) {
        const exitCode = await new Promise((resolve) => {
          current.child.once('exit', (code) => resolve(code ?? 0));
          current.child.once('error', () => resolve(1));
        });
        activeChild = null;

        if (stopped || deps.isShuttingDown()) {
          return { reason: 'stopped', exitCode: 0 };
        }

        if (exitCode === 0) {
          ui.info('[Android] scrcpy window closed.');
          return { reason: 'user-closed', exitCode: 0 };
        }

        const uptimeMs = Date.now() - current.startedAt;
        const tail = readLogTail(deps.logPath, current.startByteOffset);
        ui.warn(
          `[Android] scrcpy exited unexpectedly (code ${exitCode}${tail ? `: ${tail}` : ''}). See ${deps.logPath}`
        );

        // On Linux/WSLg, retry fast Wayland/OpenGL startup failures under X11/software rendering.
        if (!IS_WIN && !appliedDisplayFallback && uptimeMs < 5000 && tail) {
          const hasWaylandOrSdlErr = /wayland|SDL_VIDEODRIVER|OpenGL|EGL|renderer|GL context/i.test(tail);
          if (hasWaylandOrSdlErr) {
            appliedDisplayFallback = true;
            if (!process.env.SDL_VIDEODRIVER) useX11Fallback = true;
            if (/OpenGL|EGL|renderer|GL context/i.test(tail)) renderDriver = 'software';
            ui.step('[Android] Retrying scrcpy with X11/software rendering fallback...');
            current = spawnAttempt(true);
            activeChild = current.child;
            continue;
          }
        }

        if (!autoReconnect) {
          return { reason: 'failed', exitCode };
        }

        if (uptimeMs >= 15000) {
          consecutiveFastFailures = 0;
        } else {
          consecutiveFastFailures += 1;
        }

        if (consecutiveFastFailures >= maxConsecutiveFastFailures) {
          ui.error(`[Android] scrcpy failed ${consecutiveFastFailures} times quickly; stopping auto-reconnect.`);
          return { reason: 'max-retries', exitCode };
        }

        const waitMs = backoffMs[Math.min(consecutiveFastFailures, backoffMs.length) - 1] || 5000;
        ui.step(`[Android] Attempting scrcpy reconnect in ${Math.round(waitMs / 1000)}s...`);
        await deps.sleep(waitMs);
        if (stopped || deps.isShuttingDown()) {
          return { reason: 'stopped', exitCode: 0 };
        }

        if (wireless && deps.adbBin) {
          const wirelessRes = await deps.connectWirelessDevice(deps.adbBin, wireless);
          if (!wirelessRes.ok) {
            ui.warn(`[Android] Wireless target ${wireless} still offline; waiting for next reconnect attempt.`);
            continue;
          }
          activeSerial = wirelessRes.serial;
          activeModel = wirelessRes.model || activeModel;
        } else {
          const { ready } = await deps.detectAdbDevicesDetailed(false);
          const match =
            ready.find((d) => d.serial === activeSerial) ||
            (activeModel ? ready.find((d) => d.model === activeModel) : null) ||
            (ready.length === 1 ? ready[0] : null);
          if (match) {
            activeSerial = match.serial;
            activeModel = match.model || activeModel;
          } else {
            ui.warn('[Android] Phone still offline; waiting for next reconnect attempt.');
            continue;
          }
        }

        if (adbReverse && deps.adbBin) {
          deps.applyAdbReverse(deps.adbBin, activeSerial);
        }

        current = spawnAttempt(true);
        activeChild = current.child;
        ui.success(`[Android] scrcpy reconnected on ${activeSerial}.`);
      }
    } finally {
      unregisterShutdown();
    }
  })();

  return { launched: true, done, stop, logPath: deps.logPath };
}
