import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildScrcpyArgs,
  classifyAdbTransport,
  isAdbGetStateHealthy,
  launchScrcpy,
  parseAdbDevicesOutput,
  parseAdbProtocolVersion,
  parseMdnsServicesOutput,
} from '../lib/adb.mjs';
import { CLI_VERSION, EXIT_OK, EXIT_USAGE } from '../lib/constants.mjs';
import { isValidDeviceSerial, isValidFps, isValidHostPort } from '../lib/process.mjs';
import { DEFAULT_SEED_FILE, loadDemoSeedConfig, resolveSeedDate } from '../lib/seeder.mjs';
import { resolveWorkspace } from '../lib/workspace.mjs';
import { buildFlutterRunArgs, resolveFlutterRunPlan } from '../commands/start.mjs';
import { normalizeLegacyArgv } from '../run-demo.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(__dirname, '../run-demo.mjs');

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
}

test('prints CLI version with --version', () => {
  const res = runCli(['--version']);
  assert.equal(res.status, EXIT_OK);
  assert.equal(res.stdout.trim(), CLI_VERSION);
});

test('prints root and subcommand help cleanly', () => {
  for (const args of [['--help'], ['start', '--help'], ['android', '--help'], ['seed', '--help']]) {
    const res = runCli(args);
    assert.equal(res.status, EXIT_OK);
    assert.match(res.stdout, /Usage:/);
  }
});

test('normalizeLegacyArgv maps legacy flags to canonical subcommands', () => {
  assert.deepEqual(normalizeLegacyArgv(['--doctor', '--json']), ['doctor', '--json']);
  assert.deepEqual(normalizeLegacyArgv(['--status', '--json']), ['status', '--json']);
  assert.deepEqual(normalizeLegacyArgv(['--stop']), ['stop']);
  assert.deepEqual(normalizeLegacyArgv(['--restart-adb']), ['android', 'restart-adb']);
  assert.deepEqual(normalizeLegacyArgv(['--all', '--empty', '--reset-db', '--no-input']), [
    'start',
    'all',
    '--data',
    'empty',
    '--db',
    'reset',
    '--no-input',
  ]);
  assert.deepEqual(normalizeLegacyArgv(['--install-prod-apk', '--scrcpy-fps', '120', '--no-input']), [
    'android',
    'apk',
    '--env',
    'prod',
    '--fps',
    '120',
    '--no-input',
  ]);
});

test('validates host:port, device serial, and FPS inputs strictly', () => {
  assert.equal(isValidHostPort('192.168.10.1:44775'), true);
  assert.equal(isValidHostPort('invalid-host'), false);
  assert.equal(isValidHostPort('192.168.1.1:80;rm -rf'), false);

  assert.equal(isValidDeviceSerial('web-server'), true);
  assert.equal(isValidDeviceSerial('adb-1234._tcp'), true);
  assert.equal(isValidDeviceSerial('bad serial;id'), false);

  assert.equal(isValidFps('60'), true);
  assert.equal(isValidFps('120'), true);
  assert.equal(isValidFps('5'), false);
  assert.equal(isValidFps('abc'), false);
});

test('rejects invalid start options with EXIT_USAGE (2)', () => {
  const badTarget = runCli(['start', 'invalid-target', '--no-input']);
  assert.equal(badTarget.status, EXIT_USAGE);

  const badWireless = runCli(['start', 'api', '--wireless', 'not-an-ip', '--no-input']);
  assert.equal(badWireless.status, EXIT_USAGE);

  const badFps = runCli(['start', 'api', '--scrcpy-fps', '999', '--no-input']);
  assert.equal(badFps.status, EXIT_USAGE);
});

test('doctor --json and status --json emit valid machine-readable JSON', () => {
  const docRes = runCli(['doctor', '--json', '--no-input']);
  assert.ok(docRes.status === 0 || docRes.status === 1);
  const docJson = JSON.parse(docRes.stdout);
  assert.equal(typeof docJson.ok, 'boolean');
  assert.equal(typeof docJson.catalogSeedReady, 'boolean');
  assert.ok(Array.isArray(docJson.checks));

  const statRes = runCli(['status', '--json']);
  assert.equal(statRes.status, EXIT_OK);
  const statJson = JSON.parse(statRes.stdout);
  assert.equal(statJson.ports.length, 6);
  assert.ok(Array.isArray(statJson.devices));
});

test('resolveWorkspace discovers sibling LittleSteps repositories', () => {
  const ws = resolveWorkspace();
  assert.ok(ws.rootDir);
  assert.ok(ws.apiDir && ws.apiDir.endsWith('littlesteps-api'));
  assert.ok(ws.reactDir && ws.reactDir.endsWith('littlesteps-react'));
  assert.ok(ws.flutterDir && ws.flutterDir.endsWith('LittleSteps'));
});

test('loadDemoSeedConfig loads and validates external JSON seed file', () => {
  const cfg = loadDemoSeedConfig(DEFAULT_SEED_FILE);
  assert.equal(cfg.seedFilePath, DEFAULT_SEED_FILE);
  assert.ok(cfg.caregiver.email.includes('@'));
  assert.ok(cfg.caregiver.password.length >= 6);
  assert.ok(cfg.children.length >= 1);
  assert.ok(Array.isArray(cfg.children[0].plans));

  const tmpFile = path.join(os.tmpdir(), `littlesteps-seed-test-${Date.now()}.json`);
  try {
    fs.writeFileSync(
      tmpFile,
      JSON.stringify({
        caregiver: { email: 'custom@example.com', password: 'Secret123!' },
        children: [{ nickname: 'Kai', ageBand: '36-47m' }],
      }),
      'utf8'
    );
    const custom = loadDemoSeedConfig(tmpFile);
    assert.equal(custom.caregiver.email, 'custom@example.com');
    assert.equal(custom.children.length, 1);
    assert.equal(custom.children[0].nickname, 'Kai');
    assert.deepEqual(custom.children[0].plans, []);

    fs.writeFileSync(
      tmpFile,
      JSON.stringify({
        caregiver: { email: 'bad@example.com', password: 'Secret123!' },
        children: [{ nickname: 'Bad', ageBand: '99-100m' }],
      }),
      'utf8'
    );
    assert.throws(() => loadDemoSeedConfig(tmpFile), /ageBand/);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test('resolveSeedDate supports explicit ISO dates and relative dayOffset', () => {
  const base = new Date('2026-12-01T12:00:00.000Z');
  assert.equal(resolveSeedDate({ dayOffset: 0, baseDate: base }), '2026-12-01');
  assert.equal(resolveSeedDate({ dayOffset: -2, baseDate: base }), '2026-11-29');
  assert.equal(resolveSeedDate({ explicitDate: '2026-11-15', dayOffset: 0, baseDate: base }), '2026-11-15');
});

test('resolveFlutterRunPlan avoids debug flutter run collision after installing Android APK', () => {
  assert.deepEqual(
    resolveFlutterRunPlan({
      target: 'all',
      device: 'adb-1234._adb-tls-connect._tcp',
      androidSerial: 'adb-1234._adb-tls-connect._tcp',
      installApkMode: 'local',
    }),
    { shouldRunFlutter: true, flutterTargetDevice: 'web-server' }
  );

  assert.deepEqual(
    resolveFlutterRunPlan({
      target: 'flutter',
      device: 'adb-1234._adb-tls-connect._tcp',
      androidSerial: 'adb-1234._adb-tls-connect._tcp',
      installApkMode: 'local',
    }),
    { shouldRunFlutter: false, flutterTargetDevice: null }
  );

  assert.deepEqual(
    resolveFlutterRunPlan({
      target: 'flutter',
      device: 'adb-1234._adb-tls-connect._tcp',
      androidSerial: 'adb-1234._adb-tls-connect._tcp',
      installApkMode: 'none',
    }),
    { shouldRunFlutter: true, flutterTargetDevice: 'adb-1234._adb-tls-connect._tcp' }
  );

  for (const target of ['react', 'android', 'api']) {
    assert.deepEqual(
      resolveFlutterRunPlan({ target, device: '', androidSerial: '', installApkMode: 'none' }),
      { shouldRunFlutter: false, flutterTargetDevice: null }
    );
  }
});

test('classifyAdbTransport, parseAdbDevicesOutput, and parseMdnsServicesOutput handle multi-transport states', () => {
  assert.equal(classifyAdbTransport('R58N1234ABC'), 'usb');
  assert.equal(classifyAdbTransport('192.168.1.42:44775'), 'wireless');
  assert.equal(classifyAdbTransport('adb-R58N1234ABC-xyz._adb-tls-connect._tcp'), 'mdns');

  const parsed = parseAdbDevicesOutput([
    '* daemon started successfully',
    'List of devices attached',
    'adb-R58N-xyz._adb-tls-connect._tcp device product:a54 model:SM_A546E transport_id:4',
    '192.168.1.42:44775 offline product:a54 model:SM_A546E transport_id:5',
    'R58N1234ABC device usb:1-1 product:a54 model:SM_A546E transport_id:2',
    'PIXEL9999 unauthorized usb:1-2 transport_id:6',
  ].join('\n'));

  assert.equal(parsed.ready.length, 1);
  assert.equal(parsed.ready[0].serial, 'R58N1234ABC');
  assert.equal(parsed.ready[0].transport, 'usb');

  assert.equal(parsed.issues.length, 2);
  assert.deepEqual(
    parsed.issues.map((i) => ({ serial: i.serial, state: i.state })),
    [
      { serial: '192.168.1.42:44775', state: 'offline' },
      { serial: 'PIXEL9999', state: 'unauthorized' },
    ]
  );

  const mdns = parseMdnsServicesOutput([
    'List of discovered mdns services',
    'adb-R58N-xyz\t_adb-tls-connect._tcp.\t192.168.1.42:37123',
    'adb-R58N-pair\t_adb-tls-pairing._tcp\t192.168.1.42:41234',
  ].join('\n'));
  assert.deepEqual(mdns, [{ name: 'adb-R58N-xyz', type: '_adb-tls-connect._tcp', address: '192.168.1.42:37123' }]);
});

test('isAdbGetStateHealthy avoids false restarts when multiple or unauthorized devices exist', () => {
  assert.equal(isAdbGetStateHealthy({ status: 0, stderr: '' }), true);
  assert.equal(isAdbGetStateHealthy({ status: 1, stderr: 'error: no devices/emulators found' }), true);
  assert.equal(isAdbGetStateHealthy({ status: 1, stderr: 'error: device offline' }), true);
  assert.equal(isAdbGetStateHealthy({ status: 1, stderr: 'error: more than one device/emulator' }), true);
  assert.equal(isAdbGetStateHealthy({ status: 1, stderr: 'error: device unauthorized.' }), true);
  assert.equal(isAdbGetStateHealthy({ status: 1, stderr: 'adb: failed to check server version: Connection refused' }), false);
  assert.equal(isAdbGetStateHealthy(null), false);
});

test('parseAdbProtocolVersion extracts X.Y.Z across Linux and Windows outputs', () => {
  assert.equal(
    parseAdbProtocolVersion(
      'Android Debug Bridge version 1.0.41\nVersion 37.0.1-15733141\nInstalled as /home/markc/android-sdk/platform-tools/adb\n'
    ),
    '1.0.41'
  );
  assert.equal(
    parseAdbProtocolVersion(
      'Android Debug Bridge version 1.0.41\r\nVersion 37.0.0-14910828\r\nInstalled as C:\\Users\\markc\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe\r\n'
    ),
    '1.0.41'
  );
  assert.equal(parseAdbProtocolVersion(''), '');
  assert.equal(parseAdbProtocolVersion('unexpected output'), '');
});

test('buildScrcpyArgs tunes bitrate per transport and gates optional flags', () => {
  const usbArgs = buildScrcpyArgs({
    serial: 'R58N1234ABC',
    fps: '90',
    alwaysOnTop: false,
    supportsScreenOffTimeout: true,
  });
  assert.ok(usbArgs.includes('--video-bit-rate=8M'));
  assert.ok(usbArgs.includes('--max-fps=90'));
  assert.ok(usbArgs.includes('--screen-off-timeout=1800'));
  assert.ok(!usbArgs.includes('--always-on-top'));

  const wirelessArgs = buildScrcpyArgs({
    serial: '192.168.1.42:44775',
    fps: '60',
    alwaysOnTop: true,
    supportsScreenOffTimeout: false,
    renderDriver: 'software',
  });
  assert.ok(wirelessArgs.includes('--video-bit-rate=4M'));
  assert.ok(!wirelessArgs.includes('--screen-off-timeout=1800'));
  assert.ok(wirelessArgs.includes('--always-on-top'));
  assert.ok(wirelessArgs.includes('--render-driver=software'));
});

test('buildFlutterRunArgs wires config/local.device.json only for non-desktop/web targets', () => {
  const ws = resolveWorkspace();
  assert.deepEqual(buildFlutterRunArgs({ flutterTargetDevice: 'web-server', flutterDir: ws.flutterDir }), [
    'run',
    '-d',
    'web-server',
    '--web-port=5174',
    '--web-hostname=0.0.0.0',
  ]);
  assert.deepEqual(buildFlutterRunArgs({ flutterTargetDevice: 'chrome', flutterDir: ws.flutterDir }), [
    'run',
    '-d',
    'chrome',
  ]);
  assert.deepEqual(buildFlutterRunArgs({ flutterTargetDevice: 'R58N1234ABC', flutterDir: ws.flutterDir }), [
    'run',
    '-d',
    'R58N1234ABC',
    '--dart-define-from-file=config/local.device.json',
  ]);
});

function createFakeChild(pid = 1001) {
  const child = new EventEmitter();
  child.pid = pid;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    queueMicrotask(() => child.emit('exit', 0));
  };
  return child;
}

test('launchScrcpy resolves user-closed on clean exit without reconnecting', async () => {
  const children = [];
  const tmpLog = path.join(os.tmpdir(), `littlesteps-scrcpy-test-clean-${Date.now()}.log`);
  const session = launchScrcpy({
    serial: 'R58N1234ABC',
    _deps: {
      adbBin: 'adb',
      commandExists: () => true,
      detectScrcpyCapabilities: () => ({ supportsScreenOffTimeout: true, supportsRenderDriver: true }),
      spawnManaged: () => {
        const c = createFakeChild();
        children.push(c);
        return c;
      },
      detectAdbDevicesDetailed: async () => ({ ready: [{ serial: 'R58N1234ABC', model: 'Pixel' }], issues: [] }),
      connectWirelessDevice: async () => ({ ok: true, serial: 'R58N1234ABC', model: 'Pixel', issues: [] }),
      applyAdbReverse: () => ({ ok: true }),
      sleep: async () => {},
      isShuttingDown: () => false,
      onShutdown: () => () => {},
      logPath: tmpLog,
    },
  });

  try {
    assert.equal(session.launched, true);
    assert.equal(children.length, 1);
    children[0].emit('exit', 0);
    const outcome = await session.done;
    assert.deepEqual(outcome, { reason: 'user-closed', exitCode: 0 });
    assert.equal(children.length, 1);
  } finally {
    if (fs.existsSync(tmpLog)) fs.unlinkSync(tmpLog);
  }
});

test('launchScrcpy auto-reconnects after unexpected disconnect and re-applies adb reverse', async () => {
  const children = [];
  let reverseCalls = 0;
  const tmpLog = path.join(os.tmpdir(), `littlesteps-scrcpy-test-reconn-${Date.now()}.log`);

  const session = launchScrcpy({
    serial: '192.168.1.42:44775',
    adbReverse: true,
    wireless: '192.168.1.42:44775',
    _deps: {
      adbBin: 'adb',
      commandExists: () => true,
      detectScrcpyCapabilities: () => ({ supportsScreenOffTimeout: true, supportsRenderDriver: true }),
      spawnManaged: () => {
        const c = createFakeChild(2000 + children.length);
        children.push(c);
        if (children.length === 2) {
          queueMicrotask(() => c.emit('exit', 0));
        }
        return c;
      },
      detectAdbDevicesDetailed: async () => ({
        ready: [{ serial: '192.168.1.42:44775', model: 'Pixel' }],
        issues: [],
      }),
      connectWirelessDevice: async () => ({
        ok: true,
        serial: '192.168.1.42:44775',
        model: 'Pixel',
        issues: [],
      }),
      applyAdbReverse: () => {
        reverseCalls += 1;
        return { ok: true };
      },
      sleep: async () => {},
      isShuttingDown: () => false,
      onShutdown: () => () => {},
      logPath: tmpLog,
    },
  });

  try {
    assert.equal(session.launched, true);
    children[0].emit('exit', 1);
    const outcome = await session.done;
    assert.deepEqual(outcome, { reason: 'user-closed', exitCode: 0 });
    assert.equal(children.length, 2);
    assert.equal(reverseCalls, 1);
  } finally {
    if (fs.existsSync(tmpLog)) fs.unlinkSync(tmpLog);
  }
});

test('launchScrcpy stops retrying after maxConsecutiveFastFailures', async () => {
  const tmpLog = path.join(os.tmpdir(), `littlesteps-scrcpy-test-maxfail-${Date.now()}.log`);
  let spawns = 0;
  const session = launchScrcpy({
    serial: 'R58N1234ABC',
    maxConsecutiveFastFailures: 3,
    _deps: {
      adbBin: 'adb',
      commandExists: () => true,
      detectScrcpyCapabilities: () => ({ supportsScreenOffTimeout: false, supportsRenderDriver: false }),
      spawnManaged: () => {
        const c = createFakeChild(3000 + spawns);
        spawns += 1;
        queueMicrotask(() => c.emit('exit', 1));
        return c;
      },
      detectAdbDevicesDetailed: async () => ({ ready: [{ serial: 'R58N1234ABC', model: 'Pixel' }], issues: [] }),
      connectWirelessDevice: async () => ({ ok: true, serial: 'R58N1234ABC', model: 'Pixel', issues: [] }),
      applyAdbReverse: () => ({ ok: true }),
      sleep: async () => {},
      isShuttingDown: () => false,
      onShutdown: () => () => {},
      logPath: tmpLog,
    },
  });

  try {
    const outcome = await session.done;
    assert.deepEqual(outcome, { reason: 'max-retries', exitCode: 1 });
    assert.equal(spawns, 3);
  } finally {
    if (fs.existsSync(tmpLog)) fs.unlinkSync(tmpLog);
  }
});

test('launchScrcpy cancels reconnect cleanly when stop() is called during backoff', async () => {
  const children = [];
  const tmpLog = path.join(os.tmpdir(), `littlesteps-scrcpy-test-stop-${Date.now()}.log`);
  let releaseSleep;

  const session = launchScrcpy({
    serial: 'R58N1234ABC',
    _deps: {
      adbBin: 'adb',
      commandExists: () => true,
      detectScrcpyCapabilities: () => ({ supportsScreenOffTimeout: true, supportsRenderDriver: false }),
      spawnManaged: () => {
        const c = createFakeChild();
        children.push(c);
        return c;
      },
      detectAdbDevicesDetailed: async () => ({ ready: [], issues: [] }),
      connectWirelessDevice: async () => ({ ok: false, serial: '', model: '', issues: [] }),
      applyAdbReverse: () => ({ ok: true }),
      sleep: () =>
        new Promise((resolve) => {
          releaseSleep = resolve;
        }),
      isShuttingDown: () => false,
      onShutdown: () => () => {},
      logPath: tmpLog,
    },
  });

  try {
    children[0].emit('exit', 1);
    await new Promise((r) => setTimeout(r, 15));
    session.stop();
    if (releaseSleep) releaseSleep();
    const outcome = await session.done;
    assert.deepEqual(outcome, { reason: 'stopped', exitCode: 0 });
    assert.equal(children.length, 1);
  } finally {
    if (fs.existsSync(tmpLog)) fs.unlinkSync(tmpLog);
  }
});
