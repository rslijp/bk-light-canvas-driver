import { DisplaySession } from '../../src/session/DisplaySession.js';
import { MockTransport } from '../../src/transport/MockTransport.js';

export const FAST = { ackTimeoutMs: 30, handshakeDelayMs: 0, frameDelayMs: 0, reconnectDelayMs: 0 };

export function setup(mockOpts = {}, sessionOpts = {}) {
  const transport = new MockTransport(mockOpts);
  const session = new DisplaySession(transport, { ...FAST, ...sessionOpts });
  return { transport, session };
}
