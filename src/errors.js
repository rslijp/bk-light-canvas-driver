/**
 * Error classes. Every error thrown by the driver extends {@link BkLightError}
 * and carries a stable `code`.
 * @module errors
 */

/** Base class for all driver errors. */
export class BkLightError extends Error {
  /**
   * @param {string} message
   * @param {{cause?: unknown}} [options]
   */
  constructor(message, options) {
    super(message, options);
    this.name = new.target.name;
    /** @type {string} */
    this.code = /** @type {any} */ (new.target).code ?? 'ERR_BKLIGHT';
  }
}

/** The BLE library (`@stoprocent/noble`) could not be imported. */
export class DependencyMissingError extends BkLightError {
  static code = 'ERR_BKLIGHT_DEPENDENCY';
}

/** The Bluetooth adapter is off, unauthorized or unsupported. */
export class BluetoothUnavailableError extends BkLightError {
  static code = 'ERR_BKLIGHT_BLUETOOTH';
  /**
   * @param {string} message
   * @param {{cause?: unknown, state?: string}} [options]
   */
  constructor(message, options = {}) {
    super(message, options);
    /** Adapter state reported by the BLE library. @type {string|undefined} */
    this.state = options.state;
  }
}

/** A scan finished without finding a matching panel. */
export class DeviceNotFoundError extends BkLightError {
  static code = 'ERR_BKLIGHT_NOT_FOUND';
}

/** An expected ACK notification did not arrive in time. */
export class AckTimeoutError extends BkLightError {
  static code = 'ERR_BKLIGHT_ACK_TIMEOUT';
  /**
   * @param {string} message
   * @param {{cause?: unknown, stage?: string}} [options]
   */
  constructor(message, options = {}) {
    super(message, options);
    /** Which ACK was awaited: `stage1`, `stage2` or `frame`. @type {string|undefined} */
    this.stage = options.stage;
  }
}

/** Connect, subscribe or write failed, or the link dropped unexpectedly. */
export class TransportError extends BkLightError {
  static code = 'ERR_BKLIGHT_TRANSPORT';
}

/** The canvas size differs from the expected logical size (`fit: 'exact'`). */
export class SizeMismatchError extends BkLightError {
  static code = 'ERR_BKLIGHT_SIZE';
}

/** The display or session was used after `close()`. */
export class DisplayClosedError extends BkLightError {
  static code = 'ERR_BKLIGHT_CLOSED';
  /** @param {string} [message] */
  constructor(message = 'display is closed', options) {
    super(message, options);
  }
}
