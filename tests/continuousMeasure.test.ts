import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BleProbe } from '../src/bluetooth/BleProbe';
import { observedServiceUuid } from '../src/bluetooth/autoReceive';
import { ExperimentalAssembler } from '../src/bluetooth/experimentalDecoder';
import { identifyScale, type ScaleHooks, type ScaleResult } from '../src/bluetooth/identityProbe';
import { birthCount } from '../src/bluetooth/userInfo';
import { NeedsSignIn } from '../src/google/googleAuth';
import { saveRecords, type Store } from '../src/google/sheetStore';
import { toRecord, type Person } from '../src/storage/sheetClient';

// Entirely synthetic test data (never copied from real captures or RD545Private/).
const syntheticUuid = '00000000-0000-4000-8000-000000000000';
const suffix = '-6b90-4779-83b8-b8bf1dadac35';
const rxUuid = '273e510e' + suffix;
const txUuid = '273e5107' + suffix;

const ownerProfile = { birth: birthCount('1990-01-05'), sex: 0, height: 1750 }; // 175.0 cm, male
const familyB = { name: '測試B', birthDate: '1965-04-12', sex: 'female' as const, heightCm: 158.5 };
const familyC = { name: '測試C', birthDate: '1998-09-20', sex: 'male' as const, heightCm: 182.0 };

// Full 346-byte b010 layout matching decodeBodyComposition & decodeExperimentalResult.
const b010Layout: [number, number][] = [
  [0x6a32, 2], [0x6a33, 3], [0x6a38, 1], [0x6a3e, 2], [0x6a3b, 1], [0x6021, 2], [0x6056, 2], [0x6022, 2], [0x6042, 2], [0x603c, 2],
  [0x6036, 2], [0x6030, 2], [0x6048, 2], [0x6070, 1], [0x6023, 2], [0x6045, 2], [0x603f, 2], [0x6039, 2], [0x6033, 2], [0x604b, 2],
  [0x6029, 2], [0x6074, 1], [0x6073, 1], [0x6072, 1], [0x6071, 1], [0x6075, 1], [0x6076, 1], [0x6024, 1], [0x6077, 1], [0x6047, 1],
  [0x607b, 1], [0x6041, 1], [0x607a, 1], [0x603b, 1], [0x6079, 1], [0x6035, 1], [0x6078, 1], [0x604d, 1], [0x607c, 1], [0x605a, 1],
  [0x6027, 2], [0x602f, 2], [0x6028, 1], [0x6025, 2], [0x607d, 1], [0x602b, 2], [0x605b, 1], [0x607e, 1], [0x605c, 1], [0x6621, 1],
  [0x605d, 1], [0x6622, 1], [0x605e, 1], [0x6623, 1], [0x605f, 1], [0x6624, 1], [0x606c, 1], [0x606d, 1], [0x606e, 1], [0x606f, 1],
  [0x6f21, 2], [0x6f22, 2], [0x6143, 2], [0x613b, 2], [0x6133, 2], [0x612b, 2], [0x6123, 2], [0x6721, 2], [0x614b, 2], [0x6722, 2],
  [0x6144, 2], [0x613c, 2], [0x6134, 2], [0x612c, 2], [0x6124, 2], [0x6723, 2], [0x614c, 2], [0x6724, 2], [0x6725, 2], [0x6726, 2],
  [0x6727, 2], [0x6728, 2], [0x6729, 2], [0x672a, 2], [0x6152, 2], [0x672b, 2], [0x672c, 2], [0x672d, 2], [0x672e, 2], [0x672f, 2],
  [0x6730, 2], [0x6731, 2], [0x6151, 2], [0x6732, 2],
];

const syntheticDay = (Date.UTC(2026, 9, 8) - Date.UTC(2000, 0, 1)) / 86400000;
const halfSec = (h: number, m: number, s: number) => (h * 3600 + m * 60 + s) * 2;

function buildSyntheticB010(opts: {
  day?: number;
  timeHalfSec: number;
  heightTenths: number;
  weightHundredths: number;
  status?: number;
  recordNumber?: number;
}): Uint8Array {
  const f = new Uint8Array(346);
  f[0] = 1; f[1] = 88; f[2] = 0xb0; f[3] = 0x10;
  f[4] = opts.status ?? 0;
  f[5] = opts.recordNumber ?? 1;
  const values: Record<number, number> = {
    0x6a32: opts.day ?? syntheticDay,
    0x6a33: opts.timeHalfSec,
    0x6a3e: opts.heightTenths,
    0x6021: opts.weightHundredths,
    0x6022: 200,
    0x6023: 4500,
    0x6025: 60,
    0x605b: 75,
  };
  let i = 6;
  for (const [tag, size] of b010Layout) {
    f[i] = tag >> 8; f[i + 1] = tag & 255;
    const v = values[tag] ?? 0;
    for (let k = 0; k < size; k++) f[i + 2 + k] = (v >> (8 * (size - 1 - k))) & 255;
    i += 2 + size;
  }
  f[345] = (255 - f.reduce((a, b) => a + b, 0)) & 255;
  return f;
}

interface StoredRecordSpec {
  timeHalfSec: number;
  heightTenths: number;
  weightHundredths: number;
  status?: number;
  day?: number;
}

interface MeasureScript {
  /** Delay before 0x2010 replies (ms). Real measurements take 15–30s. */
  measureDelayMs?: number;
  /** Weight (x100 kg) produced by this measurement. */
  weightHundredths?: number;
  /** Time (half-seconds) stamped on this measurement. */
  timeHalfSec?: number;
  /** If set, 0x2010 itself replies with this non-zero status (e.g. 4). */
  measureStatus?: number;
  /** If set, this measurement is stored with a non-zero 0x3010 status (e.g. 5 = RECEIVE_DATA_ERROR). */
  recordStatus?: number;
  /** If true, disconnect mid-0x2010 instead of replying. */
  disconnectDuringMeasure?: boolean;
  /** If true, never reply to 0x2010 (forces timeout). */
  timeoutMeasure?: boolean;
  /** If true, fail the restore 0x1002 write (2nd 0x1002 in a family measurement). */
  failRestoreWrite?: boolean;
  /** If true, disconnect on 0x1002 restore. */
  disconnectOnRestore?: boolean;
}

/**
 * Stateful Web Bluetooth RD-545AS simulator wired to the REAL BleProbe class.
 * Tracks stored profile, accumulated measurement records, GATT connection state, auth state, and command history.
 */
function createSimulatedScale(opts: { initialRecords?: StoredRecordSpec[]; rejectDuplicateAuth?: boolean } = {}) {
  const stored = { ...ownerProfile };
  const original = { ...ownerProfile };
  const records: StoredRecordSpec[] = [...(opts.initialRecords ?? [])];
  const sentAll: number[] = [];
  let sentThisConn: number[] = [];
  let authedThisConn = false;
  let write1002CountInRun = 0;
  let nextScript: MeasureScript = {};
  let remembered = false;
  let delayedDisconnectMs = 0;

  let assembler = new ExperimentalAssembler();
  let notificationsActive = false;

  const device = Object.assign(new EventTarget(), {
    name: 'TNT_BW_SYNTH',
    id: 'synth-scale-1',
    gatt: null as unknown as BluetoothRemoteGATTServer,
  });

  const makeRx = () => {
    const rx = Object.assign(new EventTarget(), {
      uuid: rxUuid,
      service: { uuid: observedServiceUuid },
      properties: { read: false, write: false, writeWithoutResponse: false, notify: true, indicate: false },
      value: new DataView(new ArrayBuffer(0)),
      startNotifications: vi.fn(async () => { notificationsActive = true; return rx; }),
      stopNotifications: vi.fn(async () => { notificationsActive = false; return rx; }),
    });
    return rx;
  };

  let currentRx = makeRx();

  const notifyFrame = (frame: Uint8Array) => {
    if (!gatt.connected || !notificationsActive) return;
    for (let off = 0; off < frame.length; off += 16) {
      const n = Math.min(16, frame.length - off);
      const p = new Uint8Array(20);
      p[0] = off >> 8; p[1] = off & 255;
      p[2] = Math.ceil(frame.length / 16) - 1;
      p[3] = n;
      p.set(frame.subarray(off, off + n), 4);
      currentRx.value = new DataView(p.buffer);
      currentRx.dispatchEvent(new Event('characteristicvaluechanged'));
    }
  };

  const reply = (command: number, payload: number[], status = 0) => {
    const f = new Uint8Array(payload.length + 6);
    f[0] = (f.length - 2) >> 8; f[1] = (f.length - 2) & 255;
    f[2] = (command >> 8) | 128; f[3] = command & 255;
    f[4] = status;
    f.set(payload, 5);
    f[f.length - 1] = (255 - f.reduce((a, b) => a + b, 0)) & 255;
    notifyFrame(f);
  };

  const profilePayload = () => [
    0x6a, 0x32, 0, 0, 0x6a, 0x33, 0, 0, 0,
    0x7e, 0x22, 10, 84, 69, 83, 84, 0, 0, 0, 0, 0, 0,
    0x6a, 0x3c, stored.birth >> 8, stored.birth & 255,
    0x6a, 0x37, stored.sex,
    0x6a, 0x38, 0,
    0x6a, 0x3e, stored.height >> 8, stored.height & 255,
    0x6a, 0x3b, 0,
    0x60, 0x4f, 0, 0,
    0x6a, 0x13, 7,
    0x6a, 0x15, 0, 0, 0, 1,
  ];

  const handleCommand = (req: Uint8Array) => {
    const command = req[2] * 256 + req[3];
    sentAll.push(command);
    sentThisConn.push(command);
    const body = req.subarray(4, req.length - 1);

    if (command === 0x0003) {
      // Real RD-545AS rejects duplicate 0x0003 on an already-authenticated connection with SEQUENCE_ERROR (7).
      if (authedThisConn && opts.rejectDuplicateAuth) return reply(0x0003, [0], 7);
      authedThisConn = true;
      return reply(0x0003, [0]);
    }
    if (command === 0x0010) return reply(0x0010, [0]);
    if (command === 0x0020) return reply(0x0020, [...new TextEncoder().encode('RD-545AS')]);
    if (command === 0x1000) return reply(0x1000, profilePayload());
    if (command === 0x1002) {
      write1002CountInRun++;
      if (write1002CountInRun >= 2 && nextScript.disconnectOnRestore) {
        gatt.connected = false;
        device.dispatchEvent(new Event('gattserverdisconnected'));
        return;
      }
      if (write1002CountInRun >= 2 && nextScript.failRestoreWrite) {
        return reply(0x1002, [0], 5);
      }
      for (let i = 0; i < body.length - 1; i++) {
        const t = body[i] * 256 + body[i + 1];
        if (t === 0x6a3c) stored.birth = body[i + 2] * 256 + body[i + 3];
        if (t === 0x6a37) stored.sex = body[i + 2];
        if (t === 0x6a3e) stored.height = body[i + 2] * 256 + body[i + 3];
      }
      return reply(0x1002, profilePayload());
    }
    if (command === 0x2010) {
      const script = { ...nextScript };
      if (script.timeoutMeasure) return;
      if (script.measureStatus) return reply(0x2010, [0], script.measureStatus);
      const finishMeasure = () => {
        if (!gatt.connected) return;
        if (script.disconnectDuringMeasure) {
          gatt.connected = false;
          device.dispatchEvent(new Event('gattserverdisconnected'));
          return;
        }
        records.push({
          timeHalfSec: script.timeHalfSec ?? halfSec(8, records.length + 1, 0),
          heightTenths: stored.height,
          weightHundredths: script.weightHundredths ?? 7000 + records.length * 100,
          status: script.recordStatus ?? 0,
          day: script.recordStatus ? 0 : syntheticDay,
        });
        reply(0x2010, [0]);
      };
      if (script.measureDelayMs && script.measureDelayMs > 0) {
        setTimeout(finishMeasure, script.measureDelayMs);
      } else {
        finishMeasure();
      }
      return;
    }
    if (command === 0x3000) return reply(0x3000, [records.length]);
    if (command === 0x3010) {
      const recNo = body[0];
      const spec = records[recNo - 1];
      if (!spec) return reply(0x3010, [recNo], 5);
      const frame = buildSyntheticB010({
        day: spec.day,
        timeHalfSec: spec.timeHalfSec,
        heightTenths: spec.heightTenths,
        weightHundredths: spec.weightHundredths,
        status: spec.status ?? 0,
        recordNumber: recNo,
      });
      notifyFrame(frame);
      return;
    }
    if (command === 0x0001) {
      reply(0x0001, [0]);
      return;
    }
    return reply(command, [0]);
  };

  const makeTx = () => ({
    uuid: txUuid,
    service: { uuid: observedServiceUuid },
    properties: { read: false, write: false, writeWithoutResponse: true, notify: false, indicate: false },
    writeValueWithoutResponse: vi.fn(async (buf: BufferSource) => {
      if (!gatt.connected) throw new Error('GATT Server is disconnected.');
      const u8 = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      const req = assembler.push(u8);
      if (req) handleCommand(req);
    }),
  });

  const gatt = {
    connected: false,
    connect: vi.fn(async () => {
      gatt.connected = true;
      authedThisConn = false;
      assembler = new ExperimentalAssembler();
      sentThisConn = [];
      write1002CountInRun = 0;
      notificationsActive = false;
      currentRx = makeRx();
      return gatt;
    }),
    disconnect: vi.fn(() => {
      const wasConnected = gatt.connected;
      gatt.connected = false;
      if (wasConnected) {
        if (delayedDisconnectMs > 0) {
          setTimeout(() => device.dispatchEvent(new Event('gattserverdisconnected')), delayedDisconnectMs);
        } else {
          device.dispatchEvent(new Event('gattserverdisconnected'));
        }
      }
    }),
    getPrimaryServices: vi.fn(async () => [{
      uuid: observedServiceUuid,
      getCharacteristics: vi.fn(async () => [currentRx, makeTx()]),
    }]),
  };
  device.gatt = gatt as unknown as BluetoothRemoteGATTServer;

  const requestDevice = vi.fn(async () => {
    remembered = true;
    return device;
  });
  const getDevices = vi.fn(async () => (remembered ? [device] : []));

  return {
    device,
    gatt,
    stored,
    original,
    records,
    sentAll,
    get sentThisConn() { return sentThisConn; },
    requestDevice,
    getDevices,
    setRemembered(v: boolean) { remembered = v; },
    setDelayedDisconnectMs(ms: number) { delayedDisconnectMs = ms; },
    scriptNext(s: MeasureScript) { nextScript = s; },
    installBluetooth() {
      vi.stubGlobal('isSecureContext', true);
      vi.stubGlobal('navigator', {
        userAgent: 'TestBrowser',
        platform: 'Win32',
        bluetooth: { getDevices, requestDevice },
      });
    },
  };
}

function stubLocalStorage() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
  vi.stubGlobal('localStorage', storage);
  return { map, storage };
}

/** Captures a promise outcome before advancing fake timers so Vitest never sees an unhandled rejection. */
async function settleWithTimers<T>(promise: Promise<T>, advanceMs: number): Promise<T> {
  const settled = promise.then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error }),
  );
  await vi.advanceTimersByTimeAsync(advanceMs);
  const res = await settled;
  if (!res.ok) throw res.error;
  return res.value;
}

/** Runs one full app.ts `useScale` BLE cycle: connect -> enumerate -> identifyScale -> disconnect (on success). */
async function runScaleCycle(
  probe: BleProbe,
  mode: true | 'stored' | 'profile',
  opts: { measureFor?: ScaleHooks['measureFor'] } = {},
) {
  const results: { result: ScaleResult; when: string }[] = [];
  if (probe.status !== 'Connected') await probe.connect([observedServiceUuid], 'TNT_BW');
  if (!probe.characteristics.size) await probe.enumerate();
  const text = await identifyScale(
    probe,
    syntheticUuid,
    mode,
    () => {},
    (result, when) => { results.push({ result, when }); },
    { measureFor: opts.measureFor },
  );
  if (mode !== 'profile') probe.disconnect();
  return { text, results };
}

describe('Continuous & multi-person (A -> B) measurement flows', () => {
  let ls: ReturnType<typeof stubLocalStorage>;

  beforeEach(() => {
    ls = stubLocalStorage();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // --- P0: BleProbe.ts:40 orphaned 10s setTimeout on knownDevice reconnect ---

  it('[P0 BUG] does not call gatt.disconnect() 10s after getDevices() reconnect succeeds (BleProbe.ts:40)', async () => {
    vi.useFakeTimers();
    const scale = createSimulatedScale();
    scale.setRemembered(true);
    scale.installBluetooth();

    const probe = new BleProbe();
    await probe.connect([observedServiceUuid], 'TNT_BW');
    expect(probe.status).toBe('Connected');
    expect(scale.gatt.disconnect).not.toHaveBeenCalled();

    // Advance past the 10s connect timeout: connection should stay alive!
    await vi.advanceTimersByTimeAsync(11000);
    expect(scale.gatt.disconnect).not.toHaveBeenCalled();
    expect(probe.status).toBe('Connected');
  });

  it('[P0 BUG] completes Owner A -> Owner A consecutive measurements when Run 2 takes 15s (BleProbe.ts:40)', async () => {
    vi.useFakeTimers();
    const scale = createSimulatedScale();
    scale.installBluetooth();
    const probe = new BleProbe();

    // Run 1: Owner A via requestDevice (first visit: no 10s timer)
    scale.scriptNext({ measureDelayMs: 15000, weightHundredths: 7200, timeHalfSec: halfSec(8, 0, 0) });
    const r1 = await settleWithTimers(runScaleCycle(probe, true), 16000);
    expect(r1.results[0].result.detail?.weightKg).toBe(72.0);

    // Run 2: Owner A via getDevices() (2nd run: BleProbe.ts:40 10s timer disconnects mid-0x2010!)
    scale.scriptNext({ measureDelayMs: 15000, weightHundredths: 7240, timeHalfSec: halfSec(8, 2, 0) });
    const r2 = await settleWithTimers(runScaleCycle(probe, true), 16000);
    expect(r2.results[0].result.detail?.weightKg).toBe(72.4);
  });

  it('[P0 BUG] completes Owner A -> Family B when Family B measurement takes 15s (BleProbe.ts:40 breaks measure & restore)', async () => {
    vi.useFakeTimers();
    const scale = createSimulatedScale();
    scale.installBluetooth();
    const probe = new BleProbe();

    // Run 1: Owner A succeeds via requestDevice
    scale.scriptNext({ measureDelayMs: 15000, weightHundredths: 7500, timeHalfSec: halfSec(7, 0, 0) });
    await settleWithTimers(runScaleCycle(probe, true), 16000);

    // Run 2: Switch to Family B (reconnects via getDevices(), takes 15s)
    scale.scriptNext({ measureDelayMs: 15000, weightHundredths: 5400, timeHalfSec: halfSec(7, 2, 0) });
    const rB = await settleWithTimers(runScaleCycle(probe, true, { measureFor: familyB }), 16000);

    expect(rB.results[0].result.detail?.heightCm).toBe(158.5);
    expect(rB.results[0].result.detail?.weightKg).toBe(54);
    expect(scale.stored).toEqual(scale.original);
    expect(ls.map.get('rd545.pendingOwnerProfile')).toBeUndefined();
  });

  // --- P1: Retry on kept connection after non-disconnect failure re-sends 0x0003 ---

  it('[P1 BUG] does not re-send 0x0003 when retrying immediately on a kept connection after 0x2010 rejection (identityProbe.ts:54)', async () => {
    const scale = createSimulatedScale({ rejectDuplicateAuth: true });
    scale.installBluetooth();
    const probe = new BleProbe();

    // Run 1: 0x2010 rejected with status 4; like app.ts:128, probe stays Connected on failure.
    scale.scriptNext({ measureStatus: 4 });
    await expect(runScaleCycle(probe, true)).rejects.toThrow('開始測量');
    expect(probe.status).toBe('Connected');

    // Run 2: Immediate retry on the SAME connection must reuse verification instead of re-sending 0x0003 (which triggers status 7).
    scale.scriptNext({ weightHundredths: 7350, timeHalfSec: halfSec(9, 5, 0) });
    const r2 = await runScaleCycle(probe, true);
    expect(scale.sentThisConn.filter(c => c === 0x0003)).toHaveLength(1);
    expect(r2.results[0].result.detail?.weightKg).toBe(73.5);
  });

  // --- P1: Stale record misattribution on A -> B when B's measurement fails with status 5 ---

  it('[P1 BUG] does not attribute Owner A stale record to Family B when Family B measurement fails with status 5 (identityProbe.ts:122)', async () => {
    const scale = createSimulatedScale({
      initialRecords: [
        { timeHalfSec: halfSec(7, 0, 0), heightTenths: 1750, weightHundredths: 7500, status: 0 },
      ],
    });
    scale.installBluetooth();
    const probe = new BleProbe();

    // Family B steps on, but the new record (Record 2) is rejected by the scale with status 5.
    scale.scriptNext({ recordStatus: 5, timeHalfSec: 0 });
    const seen: ScaleResult[] = [];
    await probe.connect([observedServiceUuid], 'TNT_BW');
    await probe.enumerate();

    // Expected: should NOT silently deliver Owner A's old 175 cm / 75 kg record as Family B's measurement!
    await expect(
      identifyScale(probe, syntheticUuid, true, () => {}, r => seen.push(r), { measureFor: familyB }),
    ).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  // --- P2: Delayed async gattserverdisconnected from previous BleProbe.disconnect() ---

  it('[P2 BUG] ignores delayed async gattserverdisconnected from previous disconnect when reconnecting same device (BleProbe.ts:60)', async () => {
    vi.useFakeTimers();
    const scale = createSimulatedScale();
    scale.setDelayedDisconnectMs(20); // Chrome/Android fires gattserverdisconnected asynchronously
    scale.installBluetooth();
    const probe = new BleProbe();

    await probe.connect([observedServiceUuid], 'TNT_BW');
    await probe.enumerate();
    expect(probe.status).toBe('Connected');

    // Reconnect immediately: probe.connect() calls this.disconnect() -> delayed event arrives 20ms later
    await probe.connect([observedServiceUuid], 'TNT_BW');
    await vi.advanceTimersByTimeAsync(50);

    expect(probe.status).toBe('Connected');
  });

  // --- Working baseline flows (pass today; guard against regressions) ---

  it('completes Owner A -> Owner A consecutive measurements (fast <10s) with reconnect and multi-record retention', async () => {
    const scale = createSimulatedScale();
    scale.installBluetooth();
    const probe = new BleProbe();

    // Run 1: Owner A (first time via requestDevice)
    scale.scriptNext({ weightHundredths: 7200, timeHalfSec: halfSec(8, 0, 0) });
    const r1 = await runScaleCycle(probe, true);
    expect(scale.requestDevice).toHaveBeenCalledTimes(1);
    expect(r1.results[0].result.detail?.weightKg).toBe(72.0);
    expect(scale.sentThisConn).toEqual([3, 16, 32, 0x1000, 0x2010, 0x3000, 0x3010, 1]);
    expect(probe.status).toBe('Disconnected');

    // Run 2: Owner A immediately again (reconnects via getDevices, scale keeps Record 1 + adds Record 2)
    scale.scriptNext({ weightHundredths: 7230, timeHalfSec: halfSec(8, 2, 0) });
    const r2 = await runScaleCycle(probe, true);
    expect(scale.requestDevice).toHaveBeenCalledTimes(1);
    expect(r2.results[0].result.detail?.weightKg).toBe(72.3);
    expect(r2.text).toContain('共 2 筆');
    expect(scale.sentThisConn).toEqual([3, 16, 32, 0x1000, 0x2010, 0x3000, 0x3010, 0x3010, 1]);
    expect(scale.sentAll).not.toContain(0x1002);
  });

  it('runs Owner A -> Family B -> Owner A -> Family C back-to-back (fast <10s) with exact 0x1002 switch & restore', async () => {
    const scale = createSimulatedScale();
    scale.installBluetooth();
    const probe = new BleProbe();

    // 1. Owner A
    scale.scriptNext({ weightHundredths: 7500, timeHalfSec: halfSec(7, 0, 0) });
    const rA1 = await runScaleCycle(probe, true);
    expect(rA1.results[0].result.detail?.heightCm).toBe(175);
    expect(rA1.results[0].result.detail?.weightKg).toBe(75);
    expect(scale.stored).toEqual(scale.original);

    // 2. Family B
    scale.scriptNext({ weightHundredths: 5400, timeHalfSec: halfSec(7, 2, 0) });
    const rB = await runScaleCycle(probe, true, { measureFor: familyB });
    expect(rB.results[0].result.detail?.heightCm).toBe(158.5);
    expect(rB.results[0].result.detail?.weightKg).toBe(54);
    expect(scale.stored).toEqual(scale.original);
    expect(ls.map.get('rd545.pendingOwnerProfile')).toBeUndefined();

    // 3. Owner A again
    scale.scriptNext({ weightHundredths: 7510, timeHalfSec: halfSec(7, 4, 0) });
    const rA2 = await runScaleCycle(probe, true);
    expect(rA2.results[0].result.detail?.heightCm).toBe(175);
    expect(rA2.results[0].result.detail?.weightKg).toBe(75.1);
    expect(scale.sentThisConn).not.toContain(0x1002);

    // 4. Family C
    scale.scriptNext({ weightHundredths: 8500, timeHalfSec: halfSec(7, 6, 0) });
    const rC = await runScaleCycle(probe, true, { measureFor: familyC });
    expect(rC.results[0].result.detail?.heightCm).toBe(182);
    expect(rC.results[0].result.detail?.weightKg).toBe(85);
    expect(scale.stored).toEqual(scale.original);
    expect(ls.map.get('rd545.pendingOwnerProfile')).toBeUndefined();
  });

  it('recovers pendingOwnerProfile on the next run after Family B disconnects mid-measurement', async () => {
    const scale = createSimulatedScale();
    scale.installBluetooth();
    const probe = new BleProbe();

    // Family B disconnects during 0x2010 -> restore 0x1002 also fails, leaving B's profile on the scale
    scale.scriptNext({ disconnectDuringMeasure: true });
    await expect(runScaleCycle(probe, true, { measureFor: familyB })).rejects.toThrow('還沒改回');
    expect(scale.stored.height).toBe(1585);
    expect(ls.map.get('rd545.pendingOwnerProfile')).toBeTruthy();

    // Next run: Owner A retries -> auto-restores Owner A via 0x1002 BEFORE 0x1000 & 0x2010
    scale.scriptNext({ weightHundredths: 7450, timeHalfSec: halfSec(8, 10, 0) });
    const rA = await runScaleCycle(probe, true);
    expect(scale.sentThisConn.slice(0, 5)).toEqual([3, 16, 32, 0x1002, 0x1000]);
    expect(scale.stored).toEqual(scale.original);
    expect(ls.map.get('rd545.pendingOwnerProfile')).toBeUndefined();
    expect(rA.results[0].result.detail?.heightCm).toBe(175);
    expect(rA.results[0].result.detail?.weightKg).toBe(74.5);
  });

  it('recovers pendingOwnerProfile on the next run when 0x1002 restore fails after Family B measurement succeeds', async () => {
    const scale = createSimulatedScale();
    scale.installBluetooth();
    const probe = new BleProbe();

    scale.scriptNext({ weightHundredths: 5420, timeHalfSec: halfSec(8, 0, 0), failRestoreWrite: true });
    const rB = await runScaleCycle(probe, true, { measureFor: familyB });
    expect(rB.results[0].result.detail?.weightKg).toBe(54.2);
    expect(rB.text).toContain('還沒改回');
    expect(scale.stored.height).toBe(1585);
    expect(ls.map.get('rd545.pendingOwnerProfile')).toBeTruthy();

    // Next run: Family C measures -> first restores Owner A, then writes C, then restores Owner A
    scale.scriptNext({ weightHundredths: 8400, timeHalfSec: halfSec(8, 5, 0) });
    const rC = await runScaleCycle(probe, true, { measureFor: familyC });
    expect(scale.sentThisConn.slice(0, 6)).toEqual([3, 16, 32, 0x1002, 0x1000, 0x1002]);
    expect(rC.results[0].result.detail?.heightCm).toBe(182);
    expect(scale.stored).toEqual(scale.original);
    expect(ls.map.get('rd545.pendingOwnerProfile')).toBeUndefined();
  });

  it('runs stored sync followed immediately by a live measurement without losing state', async () => {
    const scale = createSimulatedScale({
      initialRecords: [
        { timeHalfSec: halfSec(6, 30, 0), heightTenths: 1750, weightHundredths: 7400, status: 0 },
      ],
    });
    scale.installBluetooth();
    const probe = new BleProbe();

    const syncRes = await runScaleCycle(probe, 'stored');
    expect(syncRes.results[0].result.detail?.weightKg).toBe(74.0);
    expect(scale.sentThisConn).toEqual([3, 16, 32, 0x1000, 0x3000, 0x3010, 1]);

    scale.scriptNext({ weightHundredths: 7420, timeHalfSec: halfSec(6, 35, 0) });
    const liveRes = await runScaleCycle(probe, true);
    expect(liveRes.results[0].result.detail?.weightKg).toBe(74.2);
    expect(scale.sentThisConn).toEqual([3, 16, 32, 0x1000, 0x2010, 0x3000, 0x3010, 0x3010, 1]);
  });

  it('preserves store integrity when saveRecords hits NeedsSignIn mid-flow and succeeds on retry after re-auth', async () => {
    const scale = createSimulatedScale();
    scale.installBluetooth();
    const probe = new BleProbe();

    scale.scriptNext({ weightHundredths: 7150, timeHalfSec: halfSec(10, 0, 0) });
    const r1 = await runScaleCycle(probe, true);
    const { result } = r1.results[0];

    const personA: Person = {
      id: 'p-owner', 群組: '家人', 姓名: '測試A', 性別: 'male', 出生日期: '1990-01-05', 身高cm: '175', 體脂計本人: 'true',
    };
    const store: Store = { spreadsheetId: 'synth-sheet', people: [personA], records: [], settings: {} };
    const record = toRecord(personA, result.measuredAt, result.detail!);

    // Attempt 1: Google token expired -> NeedsSignIn
    const expiredApi = vi.fn(async () => { throw new NeedsSignIn(); });
    await expect(saveRecords(store, [record], expiredApi)).rejects.toBeInstanceOf(NeedsSignIn);
    expect(store.records).toHaveLength(0);

    // Attempt 2: After re-sign-in -> saves once, deduplicates on second call
    const okApi = vi.fn(async () => ({}) as never);
    expect(await saveRecords(store, [record], okApi)).toBe(1);
    expect(store.records).toHaveLength(1);
    expect(await saveRecords(store, [record], okApi)).toBe(0);
    expect(okApi).toHaveBeenCalledTimes(1);
  });
});
