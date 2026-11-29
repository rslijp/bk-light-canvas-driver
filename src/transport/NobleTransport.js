/**
 * BLE transport using `@stoprocent/noble` (optional dependency, imported lazily).
 * @module transport/NobleTransport
 */
import { Transport } from './Transport.js';
import { scan, matchPeripheral, normaliseUuid, toDeviceInfo } from './discovery.js';
import { UUID_WRITE_SHORT, UUID_NOTIFY_SHORT, DEFAULTS } from '../protocol/constants.js';
import {
  BkLightError, DependencyMissingError, BluetoothUnavailableError, DeviceNotFoundError, TransportError,
} from '../errors.js';
import { noopLogger } from '../log.js';
import { createRequire } from 'node:module';

/** Packages tried in order by {@link loadNoble}. */
export const NOBLE_PACKAGES = Object.freeze(['@stoprocent/noble', '@abandonware/noble']);

const defaultImporter = (m) => import(m);
let cachedNoble = null;

// noble's native binding keeps the process alive until noble.stop(). We count live users
// (NobleTransport instances until close(), and running scanDevices() calls) and stop every
// noble we used once the count drops to zero. A stopped noble cannot be restarted in the
// same process.
let liveUsers = 0;
const usedNobles = new Set();
const stoppedNobles = new WeakSet();

function retainNoble() {
  liveUsers++;
}

function releaseNoble() {
  liveUsers = Math.max(0, liveUsers - 1);
  if (liveUsers > 0) return;
  // Defer one macrotask so `await scan(); connect()` in the same tick keeps noble alive.
  setImmediate(() => {
    if (liveUsers > 0) return;
    for (const n of usedNobles) {
      if (typeof n.stop === 'function') {
        try {
          n.stop();
        } catch {
          // ignore
        }
      }
      stoppedNobles.add(n);
    }
    usedNobles.clear();
  });
}

function useNoble(noble) {
  if (stoppedNobles.has(noble)) {
    throw new BkLightError(
      'noble was stopped after the last BLE user closed; it cannot be restarted in this process. ' +
        'Keep one display open, or create the next one before closing the previous one.',
    );
  }
  usedNobles.add(noble);
  return noble;
}

const requireHere = createRequire(import.meta.url);
const dbusInstalled = () => {
  try {
    requireHere.resolve('dbus-next');
    return true;
  } catch {
    return false;
  }
};

/**
 * On Linux, noble defaults to raw HCI sockets, which need root or a `setcap` on node. The
 * BlueZ D-Bus binding works as a normal user (in the `bluetooth` group, the default on
 * Raspberry Pi OS). Pick it when the user did not choose a binding and `dbus-next` is
 * installed. Must run before noble is imported: noble reads NOBLE_BINDINGS on import.
 * @returns {string|undefined} the binding that will be used, when known
 */
export function chooseLinuxBinding({ platform = process.platform, env = process.env, hasDbus = dbusInstalled } = {}) {
  if (platform !== 'linux') return undefined;
  if (env.NOBLE_BINDINGS) return env.NOBLE_BINDINGS.toLowerCase();
  if (!hasDbus()) return 'hci';
  env.NOBLE_BINDINGS = 'dbus';
  return 'dbus';
}

/**
 * Import noble lazily: `@stoprocent/noble`, then `@abandonware/noble`.
 * The result is cached when the default importer is used.
 * @param {(specifier: string) => Promise<any>} [importer]
 * @returns {Promise<any>} the noble singleton
 * @throws {DependencyMissingError}
 */
export async function loadNoble(importer = defaultImporter) {
  if (importer === defaultImporter && cachedNoble) return cachedNoble;
  chooseLinuxBinding();
  const errors = [];
  for (const pkg of NOBLE_PACKAGES) {
    try {
      const mod = await importer(pkg);
      const noble = mod?.default ?? mod;
      if (importer === defaultImporter) cachedNoble = noble;
      return noble;
    } catch (err) {
      errors.push({ pkg, err });
    }
  }
  // Prefer the error of a package that is installed but failed to load (e.g. native binding).
  const broken = errors.find(({ err }) => !isNotFound(err));
  if (broken) {
    throw new DependencyMissingError(
      `${broken.pkg} is installed but failed to load (native binding?): ${broken.err?.message ?? broken.err}. ` +
        `Try reinstalling it (\`npm install ${broken.pkg}\`) with the same Node version you run.`,
      { cause: broken.err },
    );
  }
  throw new DependencyMissingError(
    `Bluetooth support needs the optional package ${NOBLE_PACKAGES[0]}, which is not installed. ` +
      `Install it with \`npm install ${NOBLE_PACKAGES[0]}\`.`,
    { cause: errors[0]?.err },
  );
}

function isNotFound(err) {
  return err?.code === 'ERR_MODULE_NOT_FOUND' || err?.code === 'MODULE_NOT_FOUND';
}

const MAC_PERMISSION =
  'Open System Settings → Privacy & Security → Bluetooth and enable the app running Node ' +
  '(Terminal, iTerm2, VS Code…), then run again.';

const linuxChecks = (binding = process.env.NOBLE_BINDINGS || 'hci') =>
  'On Linux (e.g. Raspberry Pi) check: ' +
  '1) the adapter is up: `bluetoothctl show` says "Powered: yes" (else `bluetoothctl power on`; ' +
  'if `rfkill list bluetooth` says "Soft blocked: yes", run `sudo rfkill unblock bluetooth` once); ' +
  '2) the no-root BlueZ D-Bus binding is used: `npm install dbus-next` ' +
  `(binding in use: ${binding}); ` +
  '3) your user is in the `bluetooth` group: `groups` (else `sudo usermod -aG bluetooth $USER` once and log in again).';

/**
 * Human-readable help for a noble adapter state that prevents use.
 * @param {string} state `unauthorized`, `poweredOff`, `unsupported`, or anything else for a timeout
 * @param {string} [platform=process.platform]
 * @returns {string}
 */
export function stateHelp(state, platform = process.platform) {
  switch (state) {
    case 'unauthorized':
      if (platform === 'darwin') return `Bluetooth permission denied. ${MAC_PERMISSION}`;
      if (platform === 'win32') {
        return 'Bluetooth access denied. Check Settings → Privacy & security → Radios / Bluetooth and allow desktop apps to use it.';
      }
      return 'Bluetooth access denied. Use the BlueZ D-Bus binding (NOBLE_BINDINGS=dbus, npm install dbus-next), ' +
        'or grant node raw HCI access once: sudo setcap cap_net_raw,cap_net_admin+eip $(readlink -f $(which node))';
    case 'poweredOff':
      return platform === 'linux'
        ? `Bluetooth is turned off. ${linuxChecks()}`
        : 'Bluetooth is turned off. Turn it on and try again.';
    case 'unsupported':
      return platform === 'linux'
        ? `No usable Bluetooth LE adapter (is bluetoothd running? \`systemctl status bluetooth\`). ${linuxChecks()}`
        : 'This machine has no supported Bluetooth LE adapter.';
    default: {
      const base = `Bluetooth adapter not ready (state: ${state}).`;
      // On macOS the state stays 'unknown' while the permission prompt is pending or was never shown.
      if (platform === 'darwin' && (state === 'unknown' || !state)) {
        return `${base} macOS may be waiting for Bluetooth permission. ${MAC_PERMISSION}`;
      }
      if (platform === 'linux') return `${base} ${linuxChecks()}`;
      return base;
    }
  }
}

const BLOCKING_STATES = new Set(['unauthorized', 'poweredOff', 'unsupported']);

/**
 * Wait until the adapter reports `poweredOn`. `unauthorized`, `poweredOff` and
 * `unsupported` fail immediately with a {@link BluetoothUnavailableError}.
 * @param {any} noble
 * @param {number} [timeoutMs=10000]
 * @returns {Promise<void>}
 */
export function waitForPoweredOn(noble, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const check = (state) => {
      if (state === 'poweredOn') return done();
      if (BLOCKING_STATES.has(state)) return done(new BluetoothUnavailableError(stateHelp(state), { state }));
    };
    const done = (err) => {
      clearTimeout(timer);
      noble.removeListener('stateChange', check);
      err ? reject(err) : resolve();
    };
    const timer = setTimeout(
      () => done(new BluetoothUnavailableError(stateHelp(noble.state), { state: noble.state })),
      timeoutMs,
    );
    noble.on('stateChange', check);
    check(noble.state);
  });
}

/**
 * List nearby panels.
 * @param {{timeoutMs?: number, name?: string, all?: boolean, noble?: any, importer?: Function}} [options]
 *   `all: true` lists every advertising device, not only `name`-prefixed ones
 * @returns {Promise<import('./discovery.js').DeviceInfo[]>}
 */
export async function scanDevices({ timeoutMs = DEFAULTS.scanTimeoutMs, name, all = false, noble, importer } = {}) {
  retainNoble();
  try {
    const n = useNoble(noble ?? (await loadNoble(importer)));
    await waitForPoweredOn(n);
    const found = await scan(n, { timeoutMs, filter: all ? () => true : (p) => matchPeripheral(p, { name }) });
    return found.map(toDeviceInfo).sort((a, b) => (b.rssi || -999) - (a.rssi || -999));
  } finally {
    releaseNoble();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Settle with `promise`, or reject with the abort reason as soon as `signal` aborts. */
function untilAborted(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

/** Transport over Bluetooth LE via noble. */
export class NobleTransport extends Transport {
  /**
   * @param {import('./discovery.js').Selector} [selector]
   * @param {{scanTimeoutMs?: number, poweredOnTimeoutMs?: number, logger?: import('../log.js').Logger,
   *          noble?: any, importer?: (m: string) => Promise<any>}} [options]
   *   `noble` / `importer` are injection points for tests
   */
  constructor(selector = {}, { scanTimeoutMs = DEFAULTS.scanTimeoutMs, poweredOnTimeoutMs = 10_000, logger = noopLogger, noble, importer } = {}) {
    super();
    retainNoble();
    this._released = false;
    this.selector = { ...selector };
    this.scanTimeoutMs = scanTimeoutMs;
    this.poweredOnTimeoutMs = poweredOnTimeoutMs;
    this.logger = logger;
    this._noble = noble ?? null;
    this._importer = importer;
    this._peripheral = null;
    this._write = null;
    this._notify = null;
    this._connected = false;
  }

  get connected() {
    return this._connected;
  }

  get info() {
    const p = this._peripheral;
    if (!p) return {};
    return { ...toDeviceInfo(p), mtu: p.mtu ?? undefined };
  }

  /** @param {{signal?: AbortSignal}} [opts] */
  async connect({ signal } = {}) {
    if (this._connected) return;
    if (this._released) throw new TransportError('transport is closed');
    const noble = useNoble(this._noble ?? (this._noble = await loadNoble(this._importer)));
    await waitForPoweredOn(noble, this.poweredOnTimeoutMs);
    const [p] = await scan(noble, {
      timeoutMs: this.scanTimeoutMs,
      filter: (x) => matchPeripheral(x, this.selector),
      stopOnFirst: true,
      signal,
    });
    if (!p) {
      throw new DeviceNotFoundError(
        `no panel matching ${JSON.stringify(this.selector)} found within ${this.scanTimeoutMs} ms ` +
          '(is it powered and not connected to another app? run `npx bk-light-scan` to list devices)',
      );
    }
    this.logger.info('found', toDeviceInfo(p));
    this._peripheral = p;
    // On abort (session close or connect timeout) cancel a pending connection attempt.
    const onAbort = () => {
      try {
        p.cancelConnect?.();
      } catch {
        // ignore
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await untilAborted(p.connectAsync(), signal);
      const { characteristics } = await untilAborted(
        p.discoverSomeServicesAndCharacteristicsAsync([], [UUID_WRITE_SHORT, UUID_NOTIFY_SHORT]), signal);
      const byUuid = (u) => characteristics.find((c) => normaliseUuid(c.uuid) === u);
      this._write = byUuid(UUID_WRITE_SHORT);
      this._notify = byUuid(UUID_NOTIFY_SHORT);
      if (!this._write || !this._notify) throw new TransportError('panel does not expose the fa02/fa03 characteristics');
      this._onData = (data) => this.emitNotify(Uint8Array.from(data));
      this._notify.on('data', this._onData);
      await this._notify.subscribeAsync();
      this._onDisconnect = () => {
        if (!this._connected) return;
        this._cleanup();
        this._peripheral = null;
        this.emitDisconnect(new TransportError('peripheral disconnected'));
      };
      p.once('disconnect', this._onDisconnect);
      if (signal?.aborted) throw signal.reason;
      this._connected = true;
      this.logger.info('connected, mtu', p.mtu ?? 'unknown');
    } catch (err) {
      this._cleanup();
      await this._teardown(p);
      throw err instanceof BkLightError ? err : new TransportError(`connect failed: ${err?.message ?? err}`, { cause: err });
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * @param {Uint8Array} bytes
   * @param {{withResponse: boolean}} opts
   */
  async write(bytes, { withResponse } = { withResponse: false }) {
    if (!this._connected) throw new TransportError('not connected');
    // noble's flag is inverted: the second argument means "without response"
    if (withResponse) {
      // the stack turns an oversized acknowledged write into a long (prepare/execute) write
      await this._write.writeAsync(Buffer.from(bytes), false);
      return;
    }
    // A write command cannot exceed ATT_MTU - 3 bytes, so split it ourselves.
    const size = this.chunkSize;
    for (let off = 0; off < bytes.length || off === 0; off += size) {
      if (!this._connected) throw new TransportError('disconnected during write');
      await this._write.writeAsync(Buffer.from(bytes.subarray(off, off + size)), true);
    }
  }

  /** Payload bytes per write-without-response: negotiated MTU − 3, or 20 when unknown. @type {number} */
  get chunkSize() {
    const mtu = this._peripheral?.mtu;
    return Number.isInteger(mtu) && mtu > 23 ? mtu - 3 : 20;
  }

  async disconnect() {
    const p = this._peripheral;
    if (!p) return;
    const notify = this._notify;
    const wasConnected = this._connected;
    this._cleanup();
    if (wasConnected && notify) {
      try {
        await notify.unsubscribeAsync();
      } catch {
        // ignore
      }
      await sleep(DEFAULTS.disconnectSettleMs);
    }
    await this._teardown(p);
  }

  /**
   * Disconnect and release this transport's hold on noble. When the last live transport
   * closes, `noble.stop()` is called so the process can exit. Idempotent.
   */
  async close() {
    await this.disconnect();
    if (this._released) return;
    this._released = true;
    releaseNoble();
  }

  _cleanup() {
    this._connected = false;
    if (this._notify && this._onData) this._notify.removeListener('data', this._onData);
    if (this._peripheral && this._onDisconnect) this._peripheral.removeListener('disconnect', this._onDisconnect);
    this._write = null;
    this._notify = null;
    this._onData = null;
    this._onDisconnect = null;
  }

  async _teardown(p) {
    this._peripheral = null;
    try {
      await p.disconnectAsync();
    } catch {
      // ignore
    }
  }
}
