// Fake noble singleton + peripherals for NobleTransport / discovery tests.
import { EventEmitter } from 'node:events';

export class FakeCharacteristic extends EventEmitter {
  constructor(uuid) {
    super();
    this.uuid = uuid;
    this.writes = [];
    this.subscribed = false;
  }
  async writeAsync(data, withoutResponse) {
    this.writes.push({ data, withoutResponse });
  }
  async subscribeAsync() {
    this.subscribed = true;
  }
  async unsubscribeAsync() {
    this.subscribed = false;
  }
}

export class FakePeripheral extends EventEmitter {
  constructor({ id, address = '', name, rssi = -60, uuids = ['fa02', 'fa03'] }) {
    super();
    this.id = id;
    this.uuid = id;
    this.address = address;
    this.rssi = rssi;
    this.mtu = 185;
    this.advertisement = { localName: name };
    this.chars = uuids.map((u) => new FakeCharacteristic(u));
    this.state = 'disconnected';
    this.calls = [];
  }
  async connectAsync() {
    this.calls.push('connect');
    this.state = 'connected';
  }
  async discoverSomeServicesAndCharacteristicsAsync(services, chars) {
    this.calls.push(['discover', services, chars]);
    return { services: [], characteristics: this.chars };
  }
  cancelConnect() {
    this.calls.push('cancelConnect');
  }
  async disconnectAsync() {
    this.calls.push('disconnect');
    this.state = 'disconnected';
  }
}

export class FakeNoble extends EventEmitter {
  constructor({ state = 'poweredOn', peripherals = [] } = {}) {
    super();
    this.state = state;
    this.peripherals = peripherals;
    this.scans = 0;
    this.scanning = false;
  }
  setState(state) {
    this.state = state;
    this.emit('stateChange', state);
  }
  async startScanningAsync() {
    if (this.scanning) throw new Error('already scanning');
    this.scanning = true;
    this.scans++;
    setTimeout(() => {
      for (const p of this.peripherals) if (this.scanning) this.emit('discover', p);
    }, 1);
  }
  stop() {
    this.stopped = (this.stopped ?? 0) + 1;
  }
  async stopScanningAsync() {
    this.scanning = false;
  }
}
