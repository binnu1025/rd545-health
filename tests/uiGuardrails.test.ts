import { describe, expect, it } from 'vitest';
import {
  addPendingRecords,
  extractRestoreWarning,
  filterPeople,
  isFamilyHeightMismatch,
  loadPendingRecords,
  measureButtonLabel,
  nextPersonHint,
  pendingRecordsKey,
  PILL_SWITCHER_MAX,
  recentPeople,
  removePendingRecords,
  shouldUsePillSwitcher,
} from '../src/ui/app';
import type { Person, SheetRecord } from '../src/storage/sheetClient';
import { kpiDeltaText } from '../src/ui/bodyFigure';
import { clampTipLeft, PRIMARY_METRIC_COUNT } from '../src/ui/trendChart';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    raw: map,
  };
}

describe('UI measurement guardrails', () => {
  it('persists, deduplicates, and removes pending records per account email', () => {
    const storage = memoryStorage();
    const email = 'user@example.com';
    const r1 = { 紀錄鍵: '2026-10-01T00:00:00.000Z|p1', 體重kg: 65.2 };
    const r2 = { 紀錄鍵: '2026-10-02T00:00:00.000Z|p2', 體重kg: 52.1 };

    expect(loadPendingRecords(email, storage)).toEqual([]);
    addPendingRecords(email, [r1], storage);
    addPendingRecords(email, [r1, r2], storage);
    expect(loadPendingRecords(email, storage)).toEqual([r1, r2]);
    expect(storage.raw.has(pendingRecordsKey(email))).toBe(true);

    removePendingRecords(email, new Set([String(r1['紀錄鍵'])]), storage);
    expect(loadPendingRecords(email, storage)).toEqual([r2]);

    removePendingRecords(email, new Set([String(r2['紀錄鍵'])]), storage);
    expect(loadPendingRecords(email, storage)).toEqual([]);
    expect(storage.raw.has(pendingRecordsKey(email))).toBe(false);
  });

  it('ignores corrupt localStorage data safely', () => {
    const storage = memoryStorage();
    storage.setItem(pendingRecordsKey('bad@example.com'), '{not-json');
    expect(loadPendingRecords('bad@example.com', storage)).toEqual([]);
  });

  it('detects family height mismatch beyond 0.05 cm tolerance', () => {
    expect(isFamilyHeightMismatch({ 身高cm: '160' }, 175)).toBe(true);
    expect(isFamilyHeightMismatch({ 身高cm: '160' }, 160.04)).toBe(false);
    expect(isFamilyHeightMismatch({ 身高cm: '160' }, null)).toBe(false);
    expect(isFamilyHeightMismatch(null, 175)).toBe(false);
  });

  it('extracts 0x1002 restore failure warning without swallowing it', () => {
    const output = '量測時間：2026-10-01 08:00:00（台北時間）\n體重：55.0 kg\n體脂計裡的個人資料還沒改回你的（寫回後核對不符）。下次連線時會自動先改回。';
    expect(extractRestoreWarning(output)).toBe('體脂計裡的個人資料還沒改回你的（寫回後核對不符）。下次連線時會自動先改回。');
    expect(extractRestoreWarning('量測時間：2026-10-01 08:00:00\n體重：55.0 kg')).toBeNull();
  });

  it('formats person-specific measure button label and next-person hint', () => {
    expect(measureButtonLabel({ 姓名: '小明' })).toBe('開始量測（小明）');
    expect(measureButtonLabel(null)).toBe('開始量測');
    expect(nextPersonHint).toContain('要量下一位請先切換上方量測者');
  });

  it('uses pill switcher for up to 6 people and falls back to grouped select above 6', () => {
    expect(PILL_SWITCHER_MAX).toBe(6);
    expect(shouldUsePillSwitcher(0)).toBe(false);
    expect(shouldUsePillSwitcher(1)).toBe(true);
    expect(shouldUsePillSwitcher(6)).toBe(true);
    expect(shouldUsePillSwitcher(7)).toBe(false);
  });

  it('formats KPI delta text against previous measurement', () => {
    expect(kpiDeltaText(65.0, 65.4, 1, 'kg')).toBe('比上次 ▼0.4 kg');
    expect(kpiDeltaText(22.5, 22.0, 1, '%')).toBe('比上次 ▲0.5 %');
    expect(kpiDeltaText(10.0, 10.0, 1, '等級')).toBe('與上次相同');
    expect(kpiDeltaText(65.0, null, 1, 'kg')).toBe('');
    expect(kpiDeltaText(null, 65.0, 1, 'kg')).toBe('');
  });
});

describe('Trend chart mobile guardrails', () => {
  it('defaults to 5 primary metrics and clamps tooltip horizontal bounds', () => {
    expect(PRIMARY_METRIC_COUNT).toBe(5);
    // 320px mobile container, 140px tooltip, 8px padding -> min center 78px, max center 242px
    expect(clampTipLeft(0.05, 320, 140, 8)).toBe(78);
    expect(clampTipLeft(0.95, 320, 140, 8)).toBe(242);
    expect(clampTipLeft(0.5, 320, 140, 8)).toBe(160);
  });
});

describe('Bottom sheet person picker helpers', () => {
  const mkPerson = (id: string, name: string, group: string, owner = false): Person => ({
    id,
    群組: group,
    姓名: name,
    性別: 'male',
    出生日期: '1990-01-01',
    身高cm: '170',
    體脂計本人: owner ? 'true' : 'false',
  });

  const samplePeople: Person[] = [
    mkPerson('p1', '小明', '家人', true),
    mkPerson('p2', '小美', '家人'),
    mkPerson('p3', '阿華', '爸媽家'),
    mkPerson('p4', 'Amy', '朋友'),
    mkPerson('p5', '大寶', '爸媽家'),
  ];

  it('filters people by name, group, case-insensitively, and combined with group tab', () => {
    expect(filterPeople(samplePeople, '', '全部').map(p => p.id)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(filterPeople(samplePeople, '小', '全部').map(p => p.id)).toEqual(['p1', 'p2']);
    expect(filterPeople(samplePeople, '爸媽', '全部').map(p => p.id)).toEqual(['p3', 'p5']);
    expect(filterPeople(samplePeople, 'amy', '全部').map(p => p.id)).toEqual(['p4']);
    expect(filterPeople(samplePeople, 'AMY', '朋友').map(p => p.id)).toEqual(['p4']);
    expect(filterPeople(samplePeople, '小', '爸媽家')).toEqual([]);
    expect(filterPeople(samplePeople, '大', '爸媽家').map(p => p.id)).toEqual(['p5']);
  });

  it('returns recent people deduplicated, newest-first, limited, and ignoring deleted people', () => {
    const records: SheetRecord[] = [
      { 紀錄鍵: 'k1', 人員id: 'p1', 量測時間: '2026-10-01T08:00:00.000Z' },
      { 紀錄鍵: 'k2', 人員id: 'p2', 量測時間: '2026-10-03T08:00:00.000Z' },
      { 紀錄鍵: 'k3', 人員id: 'deleted-id', 量測時間: '2026-10-09T08:00:00.000Z' },
      { 紀錄鍵: 'k4', 人員id: 'p1', 量測時間: '2026-10-05T08:00:00.000Z' },
      { 紀錄鍵: 'k5', 人員id: 'p3', 量測時間: '2026-10-04T08:00:00.000Z' },
      { 紀錄鍵: 'k6', 人員id: 'p4', 量測時間: '2026-10-02T08:00:00.000Z' },
      { 紀錄鍵: 'k7', 人員id: 'p5', 量測時間: '2026-10-06T08:00:00.000Z' },
      { 紀錄鍵: 'k8', 人員id: 'p2', 量測時間: 'not-a-date' },
    ];

    expect(recentPeople(samplePeople, records).map(p => p.id)).toEqual(['p5', 'p1', 'p3', 'p2']);
    expect(recentPeople(samplePeople, records, 2).map(p => p.id)).toEqual(['p5', 'p1']);
    expect(recentPeople(samplePeople, []).map(p => p.id)).toEqual([]);
  });
});
