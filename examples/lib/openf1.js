// Tiny client for the free OpenF1 API (https://openf1.org) plus a RaceFeed that keeps
// race state in Timelines, for live polling and for replaying a finished race.
import { Timeline, standings, trackStatus } from './f1.js';

export const OPENF1_BASE = 'https://api.openf1.org/v1';

/** Thrown when OpenF1 refuses the request (e.g. live data needs an account). */
export class LiveDataUnavailableError extends Error {
  constructor(status, detail) {
    super(`OpenF1 refused the request (HTTP ${status})${detail ? `: ${detail}` : ''}`);
    this.name = 'LiveDataUnavailableError';
    this.status = status;
  }
}

export const OPENF1_TOKEN_URL = 'https://api.openf1.org/token';

/**
 * Rate-limited OpenF1 GET client.
 *
 * OpenF1 allows 3 requests/second and 30/minute without an account, and 6/second and
 * 60/minute with one. Requests are queued, spaced `minIntervalMs` apart and capped at
 * `maxPerMinute` in any rolling minute (default 60 when logged in, else 30). When the API
 * still answers 429 the client waits (Retry-After, else 1 s, 2 s, 4 s ... up to 30 s) and
 * retries up to `maxRetries` times.
 *
 * Live sessions need an OpenF1 (sponsor) account. Either:
 *  - set OPENF1_USERNAME and OPENF1_PASSWORD: the client exchanges them for an access
 *    token at POST /token and fetches a new one shortly before it expires (tokens last
 *    an hour), or when the API answers 401; or
 *  - set OPENF1_TOKEN to a token you fetched yourself (it is not refreshed).
 */
export class OpenF1Client {
  /**
   * @param {{fetchImpl?: typeof fetch, token?: string, username?: string, password?: string,
   *          minIntervalMs?: number, maxPerMinute?: number, maxRetries?: number,
   *          base?: string, tokenUrl?: string, refreshMarginMs?: number,
   *          sleep?: (ms: number) => Promise<void>, now?: () => number}} [opts]
   */
  constructor({ fetchImpl = fetch, token = process.env.OPENF1_TOKEN,
    username = process.env.OPENF1_USERNAME, password = process.env.OPENF1_PASSWORD,
    minIntervalMs = 400, maxPerMinute, maxRetries = 5, base = OPENF1_BASE, tokenUrl = OPENF1_TOKEN_URL, refreshMarginMs = 120_000,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
    Object.assign(this, { fetchImpl, token, minIntervalMs, maxRetries, base, tokenUrl, refreshMarginMs, sleep, now });
    // Keep the credentials off enumerable properties so they never end up in logs.
    Object.defineProperty(this, '_credentials', {
      value: username && password ? { username, password } : null,
    });
    this._tokenExpires = this._credentials ? 0 : Infinity;
    this.maxPerMinute = maxPerMinute ?? (this._credentials || token ? 60 : 30);
    this._sent = []; // timestamps of requests in the last minute
    this._next = 0;
    this._queue = Promise.resolve();
  }

  /** True when the client logs in with a username and password. */
  get hasCredentials() {
    return this._credentials != null;
  }

  /** Wait until both the per-request spacing and the per-minute budget allow a request. */
  async _throttle() {
    for (;;) {
      const t = this.now();
      while (this._sent.length && this._sent[0] <= t - 60_000) this._sent.shift();
      const full = this._sent.length >= this.maxPerMinute ? this._sent[0] + 60_000 - t : 0;
      const wait = Math.max(this._next - t, full);
      if (wait <= 0) break;
      await this.sleep(wait);
    }
    const t = this.now();
    this._next = t + this.minIntervalMs;
    this._sent.push(t);
  }

  /** How long to wait after a 429: Retry-After (seconds or a date), else exponential. */
  _backoffMs(res, attempt) {
    const header = res.headers?.get?.('retry-after');
    if (header != null) {
      const secs = Number(header);
      const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(header) - Date.now();
      if (Number.isFinite(ms)) return Math.min(Math.max(ms, 0), 60_000);
    }
    return Math.min(1000 * 2 ** attempt, 30_000);
  }

  /** Exchange username/password for an access token (POST /token, form encoded). */
  async _login() {
    const { username, password } = this._credentials;
    await this._throttle();
    const res = await this.fetchImpl(this.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ username, password }).toString(),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.access_token) {
      throw new LiveDataUnavailableError(res.status, `login failed${body?.detail ? `: ${body.detail}` : ''}`);
    }
    const seconds = Number.parseInt(body.expires_in, 10); // documented as a string, e.g. "3600"
    this.token = body.access_token;
    this._tokenExpires = this.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000;
  }

  async _ensureToken() {
    if (this._credentials && this.now() >= this._tokenExpires - this.refreshMarginMs) await this._login();
  }

  /**
   * GET /v1/<endpoint>?<filters>. Filters are [key, op, value] triples, e.g. ['date', '>', iso].
   * "No results found" is returned as an empty array.
   * @param {string} endpoint
   * @param {Array<[string, string, string|number]>} filters
   */
  get(endpoint, filters = []) {
    const query = filters.map(([k, op, v]) => `${k}${op}${encodeURIComponent(v)}`).join('&');
    const url = `${this.base}/${endpoint}${query ? `?${query}` : ''}`;
    const send = async () => {
      await this._ensureToken();
      await this._throttle();
      const headers = { accept: 'application/json' };
      if (this.token) headers.authorization = `Bearer ${this.token}`;
      const res = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(30_000) });
      return { res, body: await res.json().catch(() => null) };
    };
    const run = async () => {
      let { res, body } = await send();
      for (let attempt = 0; res.status === 429 && attempt < this.maxRetries; attempt++) {
        await this.sleep(this._backoffMs(res, attempt)); // too many requests: back off and retry
        ({ res, body } = await send());
      }
      if (res.status === 401 && this._credentials) { // token revoked or expired early: log in again once
        this._tokenExpires = 0;
        ({ res, body } = await send());
      }
      if (res.status === 404 || (body && !Array.isArray(body) && /no results/i.test(body.detail ?? ''))) return [];
      if (res.status === 401 || res.status === 403) throw new LiveDataUnavailableError(res.status, body?.detail);
      if (!res.ok) throw new Error(`OpenF1 ${endpoint}: HTTP ${res.status} ${body?.detail ?? ''}`.trim());
      return Array.isArray(body) ? body : [];
    };
    const p = this._queue.then(run, run); // serialise requests to respect the rate limit
    this._queue = p.catch(() => {});
    return p;
  }
}

/** Race state for one session, fed by OpenF1 and read as snapshots at any time. */
export class RaceFeed {
  /** @param {{client: OpenF1Client, sessionKey: number|string}} opts */
  constructor({ client, sessionKey }) {
    this.client = client;
    this.sessionKey = sessionKey;
    this.drivers = new Map();
    this.stints = [];
    this.positions = new Timeline((e) => e.driver_number);
    this.intervals = new Timeline((e) => e.driver_number);
    this.laps = new Timeline((e) => e.driver_number, 'date_start');
    this.raceControl = new Timeline((e) => `${e.date}|${e.message}`);
    this.lapEntries = [];
    this._refreshes = 0;
  }

  _session() {
    return ['session_key', '=', this.sessionKey];
  }

  _since(timeline, field = 'date') {
    return timeline.lastDate ? [[field, '>', timeline.lastDate]] : [];
  }

  /**
   * Fetch everything new since the previous call (everything on the first call).
   * Drivers and stints are refreshed on the first call and then every 5th call.
   */
  async refresh() {
    const s = this._session();
    if (this._refreshes++ % 5 === 0) {
      const drivers = await this.client.get('drivers', [s]);
      for (const d of drivers) this.drivers.set(d.driver_number, d);
      this.stints = await this.client.get('stints', [s]);
    }
    this.positions.add(await this.client.get('position', [s, ...this._since(this.positions)]));
    this.intervals.add(await this.client.get('intervals', [s, ...this._since(this.intervals)]));
    const laps = await this.client.get('laps', [s, ...this._since(this.laps, 'date_start')]);
    this.lapEntries.push(...laps);
    this.laps.add(laps);
    this.raceControl.add(await this.client.get('race_control', [s, ...this._since(this.raceControl)]));
  }

  /**
   * State at `tMs` (must not go backwards between calls).
   * @returns {{rows: ReturnType<typeof standings>, status: string, leaderLap: number, hasData: boolean}}
   */
  snapshot(tMs, n = 3) {
    const positions = this.positions.advance(tMs);
    const rows = standings({
      drivers: this.drivers,
      positions,
      intervals: this.intervals.advance(tMs),
      laps: this.laps.advance(tMs),
      stints: this.stints,
    }, n);
    this.raceControl.advance(tMs);
    return {
      rows,
      status: trackStatus(this.raceControl.applied()),
      leaderLap: rows[0]?.lap ?? 0,
      hasData: rows.length > 0,
    };
  }
}
