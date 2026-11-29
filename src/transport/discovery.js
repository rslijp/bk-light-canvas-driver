/**
 * Device matching and scanning helpers. Matching is pure; `scan()` takes the noble
 * object as a parameter so it can be tested with a fake.
 * @module transport/discovery
 */
import { DEFAULT_NAME_PREFIX } from '../protocol/constants.js';
import { TransportError } from '../errors.js';

/**
 * @typedef {object} Selector
 * @property {string} [id] CoreBluetooth UUID (macOS) or noble id; exact, case-insensitive
 * @property {string} [address] MAC address, any separator (not available on macOS)
 * @property {string} [name] advertised local name prefix, default `LED_BLE_`
 */

/**
 * @typedef {object} DeviceInfo
 * @property {string} id
 * @property {string|null} address
 * @property {string} name
 * @property {number} rssi
 */

/**
 * Lower-case a MAC address and drop separators: `31:C3:BD:32:14:7A` → `31c3bd32147a`.
 * Empty, `unknown` or missing addresses (macOS) give `''`.
 * @param {string|null|undefined} address
 * @returns {string}
 */
export function normaliseAddress(address) {
  if (!address || typeof address !== 'string') return '';
  const s = address.toLowerCase().replace(/[^0-9a-f]/g, '');
  return address.toLowerCase() === 'unknown' ? '' : s;
}

/**
 * Normalise a GATT UUID to noble's form: lower-case, no dashes, and SIG-base UUIDs
 * shortened (`0000fa02-0000-1000-8000-00805f9b34fb` → `fa02`).
 * @param {string} uuid
 * @returns {string}
 */
export function normaliseUuid(uuid) {
  const s = String(uuid).toLowerCase().replace(/-/g, '');
  const m = /^0000([0-9a-f]{4})00001000800000805f9b34fb$/.exec(s);
  return m ? m[1] : s;
}

/**
 * Normalise a peripheral id for comparison: lower-case, dashes removed
 * (CoreBluetooth UUIDs are printed with dashes by bleak, without by some noble versions).
 * @param {string|null|undefined} id
 * @returns {string}
 */
export function normaliseId(id) {
  return typeof id === 'string' ? id.toLowerCase().replace(/-/g, '') : '';
}

/** True for a 48-bit MAC address (12 hex digits after removing separators). */
export function isMacAddress(value) {
  return typeof value === 'string' && /^[0-9a-f]{12}$/.test(value.toLowerCase().replace(/[:\-_. ]/g, ''));
}

/**
 * Build a selector from user options and the environment.
 * - `BK_LIGHT_ADDRESS` is used only when no `id`, `address` or `name` is passed.
 * - An address that is not a MAC (e.g. a CoreBluetooth UUID, as bleak users on macOS have)
 *   is treated as an `id`.
 * @param {Selector} options
 * @param {Record<string, string|undefined>} [env=process.env]
 * @returns {Selector}
 */
export function resolveSelector({ id, address, name } = {}, env = process.env) {
  if (id === undefined && address === undefined && name === undefined && env.BK_LIGHT_ADDRESS) {
    address = env.BK_LIGHT_ADDRESS;
  }
  if (address !== undefined && !isMacAddress(address)) {
    id ??= address;
    address = undefined;
  }
  const sel = {};
  if (id !== undefined) sel.id = id;
  if (address !== undefined) sel.address = address;
  if (name !== undefined) sel.name = name;
  return sel;
}

/**
 * Does a noble peripheral match the selector? Priority: `id` > `address` > `name` prefix.
 * @param {{id?: string, uuid?: string, address?: string, advertisement?: {localName?: string}}} peripheral
 * @param {Selector} [selector]
 * @returns {boolean}
 */
export function matchPeripheral(peripheral, selector = {}) {
  if (!peripheral) return false;
  if (selector.id) {
    const want = normaliseId(selector.id);
    return [peripheral.id, peripheral.uuid].some((v) => normaliseId(v) === want);
  }
  if (selector.address) {
    const want = normaliseAddress(selector.address);
    return want !== '' && normaliseAddress(peripheral.address) === want;
  }
  const prefix = selector.name ?? DEFAULT_NAME_PREFIX;
  const name = peripheral.advertisement?.localName;
  return typeof name === 'string' && name.startsWith(prefix);
}

/**
 * Plain description of a peripheral.
 * @param {any} p noble peripheral
 * @returns {DeviceInfo}
 */
export function toDeviceInfo(p) {
  return {
    id: p.id ?? p.uuid ?? '',
    address: normaliseAddress(p.address) ? p.address : null,
    name: p.advertisement?.localName ?? '',
    rssi: typeof p.rssi === 'number' ? p.rssi : NaN,
  };
}

let scanLock = Promise.resolve();

/**
 * Scan for peripherals that pass `filter`. noble is a process-wide singleton, so scans are
 * serialised with a module-level mutex. Resolves with the matches (deduplicated by id) when
 * the timeout elapses, or at the first match with `stopOnFirst`.
 * Duplicates are requested from noble because the local name often arrives in a later
 * scan response.
 * @param {any} noble
 * @param {{timeoutMs: number, filter?: (p: any) => boolean, stopOnFirst?: boolean, signal?: AbortSignal}} options
 * @returns {Promise<any[]>}
 */
export function scan(noble, { timeoutMs, filter = () => true, stopOnFirst = false, signal }) {
  const run = scanLock.then(() => new Promise((resolve, reject) => {
    const found = new Map();
    let done = false;
    let started = Promise.resolve();
    const finish = async (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      noble.removeListener('discover', onDiscover);
      signal?.removeEventListener('abort', onAbort);
      try {
        // Stopping before the start has settled would leave the adapter scanning.
        await started;
        await noble.stopScanningAsync();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve([...found.values()]);
    };
    const onDiscover = (p) => {
      if (!filter(p)) return;
      found.set(p.id ?? p.uuid, p);
      if (stopOnFirst) finish();
    };
    const onAbort = () => finish(signal.reason);
    const timer = setTimeout(() => finish(), timeoutMs);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    noble.on('discover', onDiscover);
    started = Promise.resolve()
      .then(() => noble.startScanningAsync([], true))
      .catch((e) => {
        finish(new TransportError(`scan failed: ${e?.message ?? e}`, { cause: e }));
      });
  }));
  scanLock = run.catch(() => {});
  return run;
}
