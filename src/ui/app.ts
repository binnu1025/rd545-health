import type { BleProbe } from '../bluetooth/BleProbe';
import { observedServiceUuid } from '../bluetooth/autoReceive';
import { identifyScale, type ScaleStage } from '../bluetooth/identityProbe';
import { ageAt, type ScaleProfile } from '../bluetooth/userProfile';
import { isSignedIn, NeedsSignIn, pickSpreadsheet, prepareGoogle, rememberedEmail, signedInEmail, signIn, signOut } from '../google/googleAuth';
import { adopt, deletePerson, deleteRecord, findOrCreate, load, moveRecord, savePerson, saveRecords, saveSetting, spreadsheetUrl, untag, type Store } from '../google/sheetStore';
import { fromRecord, loadSelectedPerson, saveSelectedPerson, toRecord, type Person, type SheetRecord } from '../storage/sheetClient';
import { renderBodyComposition, renderHeroKpis, renderSegmentSection, renderWholeBodySection, type ReportProfile } from './bodyFigure';
import { renderTrend } from './trendChart';
import { exportReport } from '../report/report';

/**
 * The whole everyday screen as one guided flow:
 * sign in → connect the scale (identity) → "is this you?" (owner from the scale's own profile) → home
 * (pick a person, one "開始量測" button, latest result, trend).
 */
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const hasBluetooth = typeof navigator !== 'undefined' && !!navigator.bluetooth;
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const familyConsentKey = 'rd545.familyConsent';
const scaleNamePrefix = 'TNT_BW', identityKey = '體脂計身分', deviceIdentityKey = 'rd545.identity';
const sheetIdKey = (email: string) => `rd545.sheetId.${email}`;
export const pendingRecordsKey = (email: string) => `rd545.pendingRecords.${email}`;
export const nextPersonHint = '要量下一位請先切換上方量測者，待體脂計畫面熄滅後再輕踩喚醒。';
const defaultStorage = () => (typeof localStorage !== 'undefined' ? localStorage : null);
const local = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* visit-only */ } },
  remove: (k: string) => { try { localStorage.removeItem(k); } catch { /* visit-only */ } },
};
export function loadPendingRecords(email: string, storage: Pick<Storage, 'getItem'> | null = defaultStorage()): SheetRecord[] {
  if (!email || !storage) return [];
  try {
    const raw = storage.getItem(pendingRecordsKey(email));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((r): r is SheetRecord => !!r && typeof r === 'object') : [];
  } catch { return []; }
}
export function addPendingRecords(email: string, records: SheetRecord[], storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultStorage()): SheetRecord[] {
  if (!email || !storage) return [];
  const existing = loadPendingRecords(email, storage);
  const seen = new Set(existing.map(r => String(r['紀錄鍵'] ?? '')));
  const merged = [...existing, ...records.filter(r => { const k = String(r['紀錄鍵'] ?? ''); if (!k || seen.has(k)) return false; seen.add(k); return true; })];
  try { storage.setItem(pendingRecordsKey(email), JSON.stringify(merged)); } catch { /* storage blocked */ }
  return merged;
}
export function removePendingRecords(email: string, keys: Set<string>, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = defaultStorage()): SheetRecord[] {
  if (!email || !storage) return [];
  const kept = loadPendingRecords(email, storage).filter(r => !keys.has(String(r['紀錄鍵'] ?? '')));
  try {
    if (kept.length) storage.setItem(pendingRecordsKey(email), JSON.stringify(kept));
    else storage.removeItem(pendingRecordsKey(email));
  } catch { /* storage blocked */ }
  return kept;
}
export function isFamilyHeightMismatch(family: { 身高cm: string } | null | undefined, measuredHeightCm: number | null): boolean {
  return !!(family && measuredHeightCm !== null && Math.abs(measuredHeightCm - Number(family.身高cm)) > 0.05);
}
export function extractRestoreWarning(text: string): string | null {
  const line = text.split('\n').find(l => l.includes('體脂計裡的個人資料還沒改回你的') || l.includes('還沒改回'));
  return line?.trim() || null;
}
export const measureButtonLabel = (person: { 姓名: string } | null | undefined) => person ? `開始量測（${person.姓名}）` : '開始量測';
export const PILL_SWITCHER_MAX = 6;
export const shouldUsePillSwitcher = (count: number) => count > 0 && count <= PILL_SWITCHER_MAX;
export function filterPeople(people: readonly Person[], query: string, group?: string | null): Person[] {
  const q = query.trim().toLowerCase();
  const activeGroup = group && group !== '全部' ? group : null;
  return people.filter(p => {
    if (activeGroup && p.群組 !== activeGroup) return false;
    if (!q) return true;
    return p.姓名.toLowerCase().includes(q) || p.群組.toLowerCase().includes(q);
  });
}
export function recentPeople(people: readonly Person[], records: readonly SheetRecord[], limit = 4): Person[] {
  if (limit <= 0 || !people.length || !records.length) return [];
  const byId = new Map(people.map(p => [p.id, p]));
  const latestAt = new Map<string, number>();
  for (const r of records) {
    const id = String(r['人員id'] ?? '');
    if (!id || !byId.has(id)) continue;
    const t = +new Date(String(r['量測時間'] ?? ''));
    if (Number.isNaN(t)) continue;
    const prev = latestAt.get(id);
    if (prev === undefined || t > prev) latestAt.set(id, t);
  }
  return [...latestAt.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => byId.get(id)!);
}
type ResultTab = 'detail' | 'figure' | 'trend';

interface WakeLockHandle { release(): Promise<void> }
function requestWakeLock(): Promise<WakeLockHandle | null> {
  try {
    const wl = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockHandle> } }).wakeLock;
    return wl ? wl.request('screen').catch(() => null) : Promise.resolve(null);
  } catch { return Promise.resolve(null); }
}
async function releaseWakeLock(lockPromise: Promise<WakeLockHandle | null>) {
  try { const lock = await lockPromise; await lock?.release(); } catch { /* ignore */ }
}
const isOwner = (p: Person | null | undefined) => p?.體脂計本人 === 'true';
const missing = (p: Partial<Person>) => [!p.姓名?.trim() && '姓名', p.性別 !== 'male' && p.性別 !== 'female' && '性別', !/^\d{4}-\d{2}-\d{2}$/.test(p.出生日期 ?? '') && '生日', !(Number(p.身高cm) > 0) && '身高'].filter((x): x is string => !!x);
const complete = (p: Partial<Person>) => missing(p).length === 0;
const taipeiTime = (d: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
};
const stages: { key: ScaleStage | 'connect' | 'save'; label: string }[] = [
  { key: 'connect', label: '連線體脂計' }, { key: 'verify', label: '確認身分' }, { key: 'stand', label: '請赤腳站上體脂計' }, { key: 'read', label: '讀取結果' }, { key: 'save', label: '存檔' },
];

type Run = (op: () => Promise<void>, success: string) => Promise<void>;
type Notify = (text: string, error?: boolean) => void;
export function mountApp(root: HTMLElement, probe: BleProbe, run: Run, notify?: Notify) {
  const section = document.createElement('section');
  section.className = 'card app';
  root.prepend(section);
  let store: Store | null = null, offline = false, offlineSavedAt = '', needIdentity = false, askFamilyConsent = false, uuid = '', selectedId = loadSelectedPerson(), message = '', busy = false;
  let scaleProfile: ScaleProfile | null = null, stage: string | null = null, fresh: HTMLElement | null = null;
  let restoreWarning = '', exportMessage = '', activeTab: ResultTab = 'detail';
  let closeSheet: (() => void) | null = null;
  const people = () => store?.people ?? [];
  const selected = () => people().find(p => p.id === selectedId) ?? null;
  const owner = () => people().find(isOwner) ?? null;
  const accountEmail = () => signedInEmail() || rememberedEmail();
  void prepareGoogle().catch(() => { if (!isSignedIn() && useOfflineCopy()) render(); });

  const fail = (e: unknown) => { message = e instanceof Error ? e.message : String(e); };
  async function act(op: () => Promise<string | void>) { busy = true; render(); try { message = (await op()) || ''; } catch (e) { fail(e); } busy = false; render(); }

  async function flushPendingRecords(): Promise<string> {
    if (!store || offline || !isSignedIn()) return '';
    const email = accountEmail();
    const pending = loadPendingRecords(email);
    if (!pending.length) return '';
    const n = await saveRecords(store, pending);
    removePendingRecords(email, new Set(pending.map(r => String(r['紀錄鍵'] ?? ''))));
    if (fresh && !fresh.querySelector('.warn')) fresh = null;
    return n
      ? `已補存 ${n} 筆先前的量測紀錄到試算表。${nextPersonHint}`
      : '先前的待存紀錄已在試算表中，已清除暫存。';
  }

  async function connectGoogle() {
    message = '正在登入 Google…'; busy = true; render();
    try {
      const email = await signIn();
      message = '正在開啟你的試算表…'; render();
      // A new account simply gets its own spreadsheet; switching to an existing one lives in 設定.
      const id = local.get(sheetIdKey(email));
      await (id ? openSheet(id) : Promise.reject()).catch(async () => openSheet(await findOrCreate()));
      message = await flushPendingRecords();
    } catch (e) { fail(e); }
    busy = false; render();
  }

  async function reSignIn() {
    message = '正在重新登入 Google…'; busy = true; render();
    try {
      const prevEmail = accountEmail();
      const email = await signIn();
      if (!store || (prevEmail && prevEmail !== email)) {
        message = '正在開啟你的試算表…'; render();
        const id = local.get(sheetIdKey(email));
        await (id ? openSheet(id) : Promise.reject()).catch(async () => openSheet(await findOrCreate()));
      }
      const flushed = await flushPendingRecords();
      message = flushed || '已重新登入 Google，可以開始量測。';
    } catch (e) { fail(e); }
    busy = false; render();
  }
  async function openSheet(id: string) {
    store = await load(id);
    local.set(sheetIdKey(signedInEmail()), id);
    // A device set up with the old setup code still remembers the identity: adopt it instead of asking for the file.
    const legacyIdentity = local.get(deviceIdentityKey);
    if (!uuid && legacyIdentity && uuidPattern.test(legacyIdentity)) uuid = legacyIdentity.toLowerCase();
    await keepIdentity();
    if (!selected()) { selectedId = owner()?.id ?? people()[0]?.id ?? null; saveSelectedPerson(selectedId); }
  }
  /** The spreadsheet is the one place every device reads the scale identity from: take it from there, or put ours there. */
  async function keepIdentity() {
    if (!store) return;
    if (store.settings[identityKey]) uuid = store.settings[identityKey];
    else if (uuid) await saveSetting(store, identityKey, uuid);
    // The identity belongs to the scale, not to a Google account: remember it on this device for every account.
    if (uuid) local.set(deviceIdentityKey, uuid);
  }
  /** Rarely needed: point this account at a spreadsheet it already had (e.g. from the earlier Apps Script version). */
  async function useExistingSheet() {
    const picked = await pickSpreadsheet();
    if (!picked) return '沒有選擇試算表。';
    const previous = store?.spreadsheetId;
    await adopt(picked);
    if (previous && previous !== picked) await untag(previous);
    await openSheet(picked);
    return `已改用選擇的試算表${previous && previous !== picked ? '。原本那份不再使用，可自行從雲端硬碟刪除' : ''}。`;
  }


  /** Connects and verifies the scale; `mode` decides whether to only read its profile, read stored results, or measure. */
  function useScale(mode: 'profile' | 'stored' | true, done: string) {
    if (mode !== 'profile' && !isSignedIn()) {
      message = 'Google 登入已過期，請先按上方「重新登入 Google」再開始量測。';
      render();
      return Promise.resolve();
    }
    return run(async () => {
      busy = true; message = ''; restoreWarning = ''; exportMessage = ''; stage = 'connect'; render();
      const wakeLockPromise = requestWakeLock();
      let pendingSave: Promise<void> | null = null;
      let savedMessage = '';
      try {
        // Chrome only opens the Bluetooth chooser within a few seconds of the tap, so connect before anything that waits.
        if (probe.status !== 'Connected') await probe.connect([observedServiceUuid], scaleNamePrefix);
        await keepIdentity().catch(() => { /* saving is retried next time; measuring does not depend on it */ });
        if (!probe.characteristics.size) await probe.enumerate();
        const person = selected(), family = mode === true && person && !isOwner(person) ? person : null;
        const text = await identifyScale(probe, uuid, mode, t => { message = t; render(); }, (result, when, profile) => {
          if (!result.detail) return;
          stage = 'save'; render();
          const view = document.createElement('div');
          const status = document.createElement('p'); status.className = 'save-status'; status.textContent = '正在存到你的試算表…';
          // A family member's result is judged with their own sex and age; the owner's with the scale's profile.
          const reportProfile: ReportProfile | null = family ? personProfile(family, result.measuredAt)
            : profile && { sex: profile.sex, age: ageAt(profile.birthDate, result.measuredAt), heightCm: profile.heightCm };
          view.append(status, renderBodyComposition(result.detail, when, reportProfile, family ? '試算表人員資料' : '體脂計個人設定',
            person && store ? { previous: previousOf(person, result.measuredAt), goals: goalsOf(person) } : {}));
          fresh = view;
          // The result carries the height the scale used: it must be the family member's, or the numbers are not theirs.
          if (isFamilyHeightMismatch(family, result.detail.heightCm) && family) {
            const warn = document.createElement('p'); warn.className = 'warn';
            warn.textContent = `體脂計這次用的身高是 ${result.detail.heightCm} cm，與 ${family.姓名} 的 ${family.身高cm} cm 不同，數值可能不是用他的資料計算，因此未自動存檔。請確認後重新量測。`;
            view.prepend(warn);
            status.className = 'warn';
            status.textContent = '身高不符，未寫入試算表。';
            return;
          }
          if (store && person && (isOwner(person) || family)) {
            const record = toRecord(person, result.measuredAt, result.detail);
            pendingSave = (async () => {
              try {
                const n = await saveRecords(store!, [record]);
                const nextHint = mode === true ? ` ${nextPersonHint}` : '';
                status.textContent = n ? `已存到你的試算表（${person.姓名}）。${nextHint}` : `這筆結果先前已存過，未重複寫入。${nextHint}`;
                savedMessage = status.textContent;
                // Once saved, show it like any saved result, which carries the export button. A warning stays on screen instead.
                if (fresh === view && !view.querySelector('.warn')) fresh = null;
              } catch (e) {
                const email = accountEmail();
                if (email) addPendingRecords(email, [record]);
                status.className = 'warn';
                status.textContent = e instanceof NeedsSignIn
                  ? 'Google 登入已過期，量測結果已暫存在這台裝置，不會遺失。請按上方「重新登入並存檔」。'
                  : `存檔失敗（${e instanceof Error ? e.message : e}），量測結果已暫存在這台裝置，不會遺失。請按上方「重試存檔」。`;
              }
            })();
          }
        }, { stage: s => { stage = s; render(); }, profile: p => { scaleProfile = p; },
          measureFor: family ? { name: family.姓名, birthDate: family.出生日期, sex: family.性別, heightCm: Number(family.身高cm) } : undefined });
        if (mode !== 'profile') probe.disconnect();
        if (pendingSave) await pendingSave;
        const restoreWarn = extractRestoreWarning(text);
        if (restoreWarn) {
          restoreWarning = restoreWarn;
          if (fresh) {
            const warn = document.createElement('p'); warn.className = 'warn'; warn.textContent = restoreWarn;
            fresh.prepend(warn);
          }
        }
        if (mode === 'profile') message = text;
        else if (savedMessage) message = savedMessage;
        else message = fresh ? '' : text;
      } catch (e) { fail(e); throw e; }
      finally { void releaseWakeLock(wakeLockPromise); busy = false; stage = null; render(); }
    }, done);
  }

  function signInView() {
    const hint = rememberedEmail();
    const pendingCount = hint ? loadPendingRecords(hint).length : 0;
    section.innerHTML = `<h2>歡迎</h2><p class="hint">用 Google 帳號登入。人員和量測紀錄會存在你自己雲端硬碟裡的試算表，任何手機或電腦登入同一個帳號都看得到。</p>
      ${pendingCount ? `<p class="warn">這台裝置上尚有 ${pendingCount} 筆未存檔的量測紀錄，登入後會自動存到試算表。</p>` : ''}
      <button class="big" data-act="signin" ${busy ? 'disabled' : ''}>${hint ? `繼續以 ${esc(hint)} 使用` : '用 Google 登入'}</button>
      ${hint ? '<button class="quiet" data-act="other">改用其他 Google 帳號</button>' : ''}<p role="status">${esc(message)}</p>`;
    on('signin', () => void connectGoogle());
    on('other', () => { signOut(); void connectGoogle(); });
  }

  /** File input for the scale identity, shown only when a measurement needs it and none is stored yet. */
  function identityBox() {
    return `<div class="import identity-box"><h3>第一次量測：連接體脂計</h3>
      <p class="hint">網頁需要一組「身分」才能和你的體脂計對話。載入一次就會存進你的試算表，之後每台裝置都會自動取得。</p>
      <label>身分檔（identity-probe.json）<input type="file" accept=".json" data-field="identity"></label>
      <p class="hint">網頁自己和體脂計配對的功能開發中，完成後這裡會改成「按一下配對」。</p></div>`;
  }
  function bindIdentityBox() {
    section.querySelector<HTMLInputElement>('[data-field=identity]')?.addEventListener('change', e => void act(async () => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      if (file.size > 2048) throw Error('這不是身分檔，請選擇 identity-probe.json');
      const data = JSON.parse(await file.text());
      if (data.purpose !== 'RD545_IDENTITY_PROBE' || typeof data.appUuid !== 'string' || !uuidPattern.test(data.appUuid)) throw Error('身分檔格式錯誤');
      uuid = data.appUuid.toLowerCase(); needIdentity = false; local.set(deviceIdentityKey, uuid);
      await saveSetting(store!, identityKey, uuid);
      return '已連接體脂計。請再按一次「開始量測」。';
    }));
  }

  function homeView() {
    const person = selected(), groups = [...new Set(people().map(x => x.群組))], p = scaleProfile;
    const canMeasure = !!person && (isOwner(person) || complete(person));
    const signedIn = isSignedIn();
    const pendingCount = offline ? 0 : loadPendingRecords(accountEmail()).length;
    const authOrPendingBanner = offline ? '' : !signedIn
      ? `<div class="warn auth-banner"><p>${pendingCount ? `Google 登入已過期，尚有 ${pendingCount} 筆量測結果暫存在這台裝置尚未存檔。` : 'Google 登入已過期，重新登入後才能量測與存檔。'}</p><button type="button" data-act="reauth" ${busy ? 'disabled' : ''}>${pendingCount ? '重新登入並存檔' : '重新登入 Google'}</button></div>`
      : pendingCount
        ? `<div class="warn auth-banner"><p>尚有 ${pendingCount} 筆量測結果暫存在這台裝置尚未存到試算表。</p><button type="button" data-act="retry-save" ${busy ? 'disabled' : ''}>重試存檔</button></div>`
        : '';
    const personBar = `<div class="person-bar-wrap">
      <button type="button" class="person-bar" data-act="open-picker" ${busy ? 'disabled' : ''} aria-haspopup="dialog" aria-label="切換量測者">
        <div class="person-bar-info">
          <span class="person-bar-label">量測者</span>
          <div class="person-bar-main">
            <span class="person-bar-name">${esc(person?.姓名 ?? '請選擇量測者')}</span>
            ${person?.群組 ? `<span class="person-bar-group">${esc(person.群組)}</span>` : ''}
            ${isOwner(person) ? '<span class="owner-tag">本人</span>' : ''}
          </div>
        </div>
        <span class="person-bar-action" aria-hidden="true">切換 ▾</span>
      </button>
      ${offline ? '' : `<div class="person-actions">${person ? `<button type="button" class="link" data-act="edit" ${busy ? 'disabled' : ''}>編輯資料</button>` : ''}<button type="button" class="link" data-act="add" ${busy ? 'disabled' : ''}>＋ 新增家人</button></div>`}
    </div>`;
    const picker = people().length
      ? `${personBar}
        ${person && !complete(person) ? `<p class="warn">${esc(person.姓名)} 的資料不完整（${missing(person).join('、')}），無法依性別年齡判定標準。請按「編輯資料」補上。</p>` : ''}
        ${person ? `<form class="add" data-form="edit" hidden>${personFields(person, groups)}<div class="form-actions"><button type="submit">儲存</button>${person.體脂計本人 === 'true' ? '' : `<button type="button" class="quiet danger" data-act="delete-person">刪除 ${esc(person.姓名)}</button>`}</div></form>` : ''}
        <form class="add" data-form="member" hidden>${personFields({ 群組: groups[0] ?? '家人' }, groups)}<div class="form-actions"><button type="submit">新增</button></div></form>`
      : `<div class="import"><h3>先新增你自己</h3><p class="hint">填好之後就能開始量測。${uuid ? '體脂計在旁邊的話，可以按「從體脂計讀取」自動帶入性別、生日與身高。' : ''}</p>
        ${uuid && !p ? `<button class="secondary" data-act="profile" ${busy ? 'disabled' : ''}>從體脂計讀取</button>` : ''}
        <form class="add" data-form="owner">${personFields({ 群組: '家人', 性別: p?.sex, 出生日期: p ? p.birthDate.toISOString().slice(0, 10) : '', 身高cm: p ? String(p.heightCm) : '' }, [])}
          <button type="submit" ${busy ? 'disabled' : ''}>完成</button></form></div>`;
    section.innerHTML = `<div class="heading app-heading"><h2>你的紀錄</h2><span class="badge account-badge">${offline ? '離線模式' : esc(accountEmail())}</span></div>
      ${offline ? `<p class="warn">目前沒有網路，顯示 ${esc(offlineSavedAt)} 存在這台裝置上的資料，只能查看。連上網路後重新整理即可量測與存檔。</p>` : ''}
      ${authOrPendingBanner}
      ${restoreWarning ? `<p class="warn">${esc(restoreWarning)}</p>` : ''}
      ${picker}
      ${!offline && people().length && !hasBluetooth ? noBluetoothBox() : ''}
      ${!offline && people().length && hasBluetooth ? `<div class="measure-panel"><button class="big measure" data-act="measure" ${busy || !canMeasure ? 'disabled' : ''}>${esc(measureButtonLabel(person))}</button>
      ${canMeasure && !busy ? `<p class="hint measure-hint">先輕踩喚醒體脂計螢幕，再按「${esc(measureButtonLabel(person))}」。${person && !isOwner(person) ? `替 ${esc(person.姓名)} 量測會暫時寫入其資料，量完自動改回本人。` : ''}</p>` : ''}
      ${askFamilyConsent && person && !isOwner(person) ? `<div class="import"><h3>替 ${esc(person.姓名)} 量測</h3><p class="hint">體脂計會用存在機器裡的生日、性別、身高計算。網頁會把 ${esc(person.姓名)} 的這三項暫時寫入體脂計，量完自動改回你的資料，並核對確實改回。這個說明只會出現一次。</p><div class="actions"><button data-act="family-ok">我了解，開始替 ${esc(person.姓名)} 量測</button><button class="quiet" data-act="family-cancel">取消</button></div></div>` : ''}
      ${needIdentity && !uuid ? identityBox() : ''}${progress()}${message ? `<p class="app-status" role="status">${esc(message)}</p>` : ''}
      ${isOwner(person) ? `<button class="link sync-link" data-act="sync" ${busy ? 'disabled' : ''}>已經在體脂計上量過了？只同步結果</button>` : ''}</div>` : `${progress()}${message ? `<p class="app-status" role="status">${esc(message)}</p>` : ''}`}
      <div class="report"></div>
      ${offline ? '' : `<details class="settings"><summary>設定與試算表</summary><div class="actions">
        <a class="button secondary" href="${spreadsheetUrl(store!.spreadsheetId)}" target="_blank" rel="noopener">開啟試算表</a>
        <button class="secondary" data-act="refresh">重新整理</button>
        <button class="secondary" data-act="switch-sheet">改用其他試算表</button>
        <button class="quiet" data-act="signout">登出</button></div></details>`}`;
    const switchPerson = (nextId: string | null) => {
      if (busy || !nextId || nextId === selectedId) return;
      selectedId = nextId;
      saveSelectedPerson(selectedId);
      fresh = null; message = ''; exportMessage = ''; askFamilyConsent = false;
      render();
    };
    const toggle = (form: 'edit' | 'member', forceOpen = false) => () => {
      const target = section.querySelector<HTMLFormElement>(`[data-form=${form}]`);
      if (!target) return;
      const nextHidden = forceOpen ? false : !target.hidden;
      const other = section.querySelector<HTMLFormElement>(`[data-form=${form === 'edit' ? 'member' : 'edit'}]`);
      if (other && !nextHidden) other.hidden = true;
      target.hidden = nextHidden;
      if (!nextHidden) {
        target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        target.querySelector<HTMLInputElement>('input')?.focus();
      }
    };
    const openPersonSheet = () => {
      if (busy || !people().length) return;
      closeSheet?.();
      const allPeople = people();
      const allGroups = [...new Set(allPeople.map(x => x.群組).filter(Boolean))];
      const recents = recentPeople(allPeople, store?.records ?? [], 4);
      let query = '';
      let activeGroup = '全部';

      const backdrop = document.createElement('div');
      backdrop.className = 'sheet-backdrop';
      const sheet = document.createElement('div');
      sheet.className = 'sheet';
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', 'true');
      sheet.setAttribute('aria-labelledby', 'person-sheet-title');

      const handle = document.createElement('div');
      handle.className = 'sheet-handle';
      handle.setAttribute('aria-hidden', 'true');

      const header = document.createElement('div');
      header.className = 'sheet-header';
      header.innerHTML = `<div class="sheet-title-wrap"><h3 id="person-sheet-title">選擇量測者</h3><span class="sheet-count">${allPeople.length} 位</span></div>
        <button type="button" class="sheet-close" aria-label="關閉">×</button>`;

      const controls = document.createElement('div');
      controls.className = 'sheet-controls';
      const searchInput = document.createElement('input');
      searchInput.type = 'search';
      searchInput.className = 'sheet-search';
      searchInput.placeholder = '搜尋姓名或群組…';
      searchInput.autocomplete = 'off';
      searchInput.setAttribute('aria-label', '搜尋姓名或群組');
      controls.append(searchInput);

      const groupRow = document.createElement('div');
      groupRow.className = 'sheet-groups';
      groupRow.setAttribute('role', 'group');
      groupRow.setAttribute('aria-label', '依群組篩選');
      const groupTabs = ['全部', ...allGroups];
      const groupButtons: HTMLButtonElement[] = [];
      for (const g of groupTabs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sheet-group-pill';
        btn.textContent = g;
        btn.setAttribute('aria-pressed', String(g === activeGroup));
        btn.addEventListener('click', () => {
          activeGroup = g;
          for (const b of groupButtons) b.setAttribute('aria-pressed', String(b.textContent === activeGroup));
          renderSheetBody();
        });
        groupButtons.push(btn);
        groupRow.append(btn);
      }
      controls.append(groupRow);

      const body = document.createElement('div');
      body.className = 'sheet-body';

      const teardown = () => {
        removeEventListener('keydown', onKeyDown);
        backdrop.remove();
        if (closeSheet === teardown) closeSheet = null;
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          teardown();
        }
      };
      closeSheet = teardown;

      const selectAndClose = (id: string) => {
        teardown();
        switchPerson(id);
      };

      const makeCard = (x: Person) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'person-card';
        const isCurrent = x.id === selectedId;
        card.setAttribute('aria-pressed', String(isCurrent));
        card.innerHTML = `<div class="person-card-main"><span class="person-card-name">${esc(x.姓名)}</span>${isOwner(x) ? '<span class="owner-tag">本人</span>' : ''}</div>${isCurrent ? '<span class="person-card-check" aria-hidden="true">✓</span>' : ''}`;
        card.addEventListener('click', () => selectAndClose(x.id));
        return card;
      };

      const renderSheetBody = () => {
        body.replaceChildren();
        const showRecent = !query.trim() && activeGroup === '全部' && recents.length > 0;
        if (showRecent) {
          const recentBox = document.createElement('div');
          recentBox.className = 'sheet-recent';
          const label = document.createElement('div');
          label.className = 'sheet-section-label';
          label.textContent = '最近量過';
          const row = document.createElement('div');
          row.className = 'sheet-recent-row';
          for (const r of recents) {
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'recent-pill';
            pill.setAttribute('aria-pressed', String(r.id === selectedId));
            pill.innerHTML = `<span>${esc(r.姓名)}</span>${isOwner(r) ? '<span class="owner-tag">本人</span>' : ''}`;
            pill.addEventListener('click', () => selectAndClose(r.id));
            row.append(pill);
          }
          recentBox.append(label, row);
          body.append(recentBox);
        }

        const filtered = filterPeople(allPeople, query, activeGroup);
        if (!filtered.length) {
          const empty = document.createElement('p');
          empty.className = 'sheet-empty';
          empty.textContent = '找不到符合的量測者';
          body.append(empty);
          return;
        }

        if (activeGroup === '全部') {
          const grouped = new Map<string, Person[]>();
          for (const x of filtered) {
            const key = x.群組 || '未分類';
            const list = grouped.get(key);
            if (list) list.push(x);
            else grouped.set(key, [x]);
          }
          for (const [groupName, items] of grouped) {
            const grp = document.createElement('div');
            grp.className = 'sheet-group-section';
            const title = document.createElement('div');
            title.className = 'sheet-group-title';
            title.innerHTML = `<span>${esc(groupName)}</span><span class="sheet-group-count">${items.length}</span>`;
            const grid = document.createElement('div');
            grid.className = 'sheet-grid';
            for (const x of items) grid.append(makeCard(x));
            grp.append(title, grid);
            body.append(grp);
          }
        } else {
          const grid = document.createElement('div');
          grid.className = 'sheet-grid';
          for (const x of filtered) grid.append(makeCard(x));
          body.append(grid);
        }
      };

      searchInput.addEventListener('input', () => {
        query = searchInput.value;
        renderSheetBody();
      });

      header.querySelector<HTMLButtonElement>('.sheet-close')?.addEventListener('click', teardown);
      backdrop.addEventListener('click', e => {
        if (e.target === backdrop) teardown();
      });
      addEventListener('keydown', onKeyDown);

      sheet.append(handle, header, controls, body);
      if (!offline) {
        const footer = document.createElement('div');
        footer.className = 'sheet-footer';
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'sheet-add-btn';
        addBtn.textContent = '＋ 新增家人';
        addBtn.addEventListener('click', () => {
          teardown();
          toggle('member', true)();
        });
        footer.append(addBtn);
        sheet.append(footer);
      }

      backdrop.append(sheet);
      document.body.append(backdrop);
      renderSheetBody();
    };
    on('open-picker', openPersonSheet);
    on('reauth', () => void reSignIn());
    on('retry-save', () => void act(flushPendingRecords));
    on('add', toggle('member'));
    on('edit', toggle('edit'));
    personForm('member', false);
    personForm('owner', true);
    if (person) personForm('edit', isOwner(person), person);
    on('delete-person', () => {
      if (!person || isOwner(person)) return;
      const count = store!.records.filter(r => r['人員id'] === person.id).length;
      if (!confirm(`確定刪除「${person.姓名}」？${count ? `他的 ${count} 筆量測紀錄也會一起刪除，` : ''}刪除後無法復原。`)) return;
      void act(async () => { const n = await deletePerson(store!, person); selectedId = owner()?.id ?? people()[0]?.id ?? null; saveSelectedPerson(selectedId); fresh = null;
        return `已刪除 ${person.姓名}${n ? `和 ${n} 筆紀錄` : ''}。`; });
    });
    bindIdentityBox();
    // The scale is only needed when measuring; check sign-in and identity before touching Bluetooth.
    const needsScale = (go: () => void) => () => {
      if (!isSignedIn()) { message = 'Google 登入已過期，請先按上方「重新登入 Google」再開始量測。'; render(); return; }
      if (!uuid) { needIdentity = true; message = ''; render(); return; }
      go();
    };
    on('measure', needsScale(() => {
      if (person && !isOwner(person) && local.get(familyConsentKey) !== '1') { askFamilyConsent = true; render(); return; }
      void useScale(true, '量測完成。');
    }));
    on('family-ok', () => { local.set(familyConsentKey, '1'); askFamilyConsent = false; void useScale(true, '量測完成。'); });
    on('family-cancel', () => { askFamilyConsent = false; render(); });
    on('sync', needsScale(() => void useScale('stored', '已同步體脂計的結果。')));
    on('profile', () => void useScale('profile', '已讀取體脂計資料。'));
    on('refresh', () => void act(async () => { store = await load(store!.spreadsheetId); await keepIdentity(); return await flushPendingRecords(); }));
    on('switch-sheet', () => void act(useExistingSheet));
    on('signout', () => { signOut(); store = null; fresh = null; restoreWarning = ''; exportMessage = ''; message = '已登出。'; render(); });
    // Result area: a fresh reading from this visit, otherwise Hero 2×2 KPIs + export + 3-tab view.
    const report = section.querySelector<HTMLElement>('.report')!;
    if (fresh) {
      report.append(fresh);
      if (person) report.append(renderTrend(store!.records, person, goalsOf(person)));
      if (person && !offline) report.append(manageRecords(person));
    } else if (person) {
      const rows = store!.records.filter(r => r['人員id'] === person.id).sort((a, b) => +new Date(String(a['量測時間'])) - +new Date(String(b['量測時間'])));
      const saved = rows.length ? fromRecord(rows[rows.length - 1]) : null;
      if (saved) {
        const birth = new Date(`${person.出生日期}T00:00:00Z`), height = Number(person.身高cm);
        const profile = isNaN(+birth) || !height ? null : { sex: person.性別, age: ageAt(birth, saved.measuredAt), heightCm: height };
        const previous = previousOf(person, saved.measuredAt), goals = goalsOf(person);
        report.append(renderHeroKpis(saved.detail, `最新一次・${taipeiTime(saved.measuredAt)}`, profile, '試算表人員資料', { previous, goals }));

        const exportWrap = document.createElement('div'); exportWrap.className = 'export-area';
        const exportBtn = document.createElement('button'); exportBtn.type = 'button'; exportBtn.className = 'secondary export-btn'; exportBtn.textContent = '輸出報告圖片'; exportBtn.disabled = busy;
        exportBtn.onclick = () => void act(async () => {
          const history = rows.map(r => fromRecord(r)).filter((x): x is NonNullable<typeof x> => !!x).map(x => ({ at: x.measuredAt, weight: x.detail.weightKg, fat: x.detail.bodyFatPct, muscle: x.detail.muscleMassKg }));
          const out = await exportReport({ name: person.姓名, profile, measuredAt: saved.measuredAt, detail: saved.detail, history, previous, goals });
          const text = `已下載「${out.name}」（${out.width}×${out.height}，${(out.bytes / 1048576).toFixed(1)} MB）。請從「下載」資料夾開啟原檔；傳給別人時請選「原圖」或以檔案傳送，避免被壓縮。`;
          exportMessage = text;
          notify?.(`已下載「${out.name}」`);
          return '';
        });
        exportWrap.append(exportBtn);
        if (exportMessage) {
          const statusEl = document.createElement('p'); statusEl.className = 'save-status export-status'; statusEl.setAttribute('role', 'status'); statusEl.textContent = exportMessage;
          exportWrap.append(statusEl);
        }
        report.append(exportWrap);

        const tabs: { key: ResultTab; label: string }[] = [
          { key: 'detail', label: '詳細指標' },
          { key: 'figure', label: '部位人形' },
          { key: 'trend', label: '歷史趨勢' },
        ];
        const tabBar = document.createElement('div');
        tabBar.className = 'segmented-tabs';
        tabBar.setAttribute('role', 'tablist');
        tabBar.setAttribute('aria-label', '量測結果分頁');
        const panel = document.createElement('div');
        panel.className = 'tab-panel';
        panel.setAttribute('role', 'tabpanel');

        const renderTab = () => {
          tabBar.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(b => {
            b.setAttribute('aria-selected', String(b.dataset.tab === activeTab));
          });
          panel.replaceChildren();
          if (activeTab === 'detail') {
            panel.append(renderWholeBodySection(saved.detail, profile, { previous, goals }));
          } else if (activeTab === 'figure') {
            panel.append(renderSegmentSection(saved.detail));
          } else {
            panel.append(renderTrend(store!.records, person, goals));
            if (!offline) panel.append(manageRecords(person));
          }
        };

        for (const t of tabs) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'segmented-tab';
          btn.dataset.tab = t.key;
          btn.setAttribute('role', 'tab');
          btn.setAttribute('aria-selected', String(activeTab === t.key));
          btn.textContent = t.label;
          btn.onclick = () => {
            if (activeTab === t.key) return;
            activeTab = t.key;
            renderTab();
          };
          tabBar.append(btn);
        }
        renderTab();
        report.append(tabBar, panel);
      } else {
        report.append(renderTrend(store!.records, person, goalsOf(person)));
        if (!offline) report.append(manageRecords(person));
      }
    }
    on('copy-link', () => void navigator.clipboard.writeText(location.origin + location.pathname).then(() => { message = '網址已複製，請到 Bluefy 貼上開啟。'; render(); }, () => { message = `請手動複製網址：${location.origin + location.pathname}`; render(); }));
  }

  const goalsOf = (p: Person) => { const n = (v?: string) => v && Number(v) > 0 ? Number(v) : null; return { weightKg: n(p.目標體重kg), bodyFatPct: n(p['目標體脂率%']) }; };
  /** The person's saved measurement just before `at`, for "比上次". */
  function previousOf(p: Person, at: Date) {
    const before = store!.records.filter(r => r['人員id'] === p.id).map(r => fromRecord(r)).filter((x): x is NonNullable<typeof x> => !!x && +x.measuredAt < +at - 1000)
      .sort((a, b) => +b.measuredAt - +a.measuredAt);
    return before[0]?.detail ?? null;
  }
  function personProfile(p: Person, at: Date): ReportProfile | null {
    const birth = new Date(`${p.出生日期}T00:00:00Z`), height = Number(p.身高cm);
    return isNaN(+birth) || !height ? null : { sex: p.性別, age: ageAt(birth, at), heightCm: height };
  }

  /** iPhone/iPad browsers (all WebKit) have no Web Bluetooth; viewing works, measuring needs a Bluetooth-capable browser. */
  function noBluetoothBox() {
    return isIos
      ? `<div class="import no-bt"><h3>iPhone／iPad 無法直接量測</h3>
        <p class="hint">蘋果不開放網頁使用藍牙，所以 Safari、Chrome 都連不上體脂計。看紀錄、趨勢和輸出報告不受影響。要在 iPhone 量測，請改用免費的 Bluefy 瀏覽器：</p>
        <ol class="qr-steps"><li>下載 <a href="https://apps.apple.com/app/id1492822055" target="_blank" rel="noopener">Bluefy – Web BLE Browser</a></li><li><button type="button" class="link" data-act="copy-link">複製這個網址</button>，在 Bluefy 貼上開啟</li><li>用 Google 登入後就能按「開始量測」</li></ol></div>`
      : '<div class="import no-bt"><h3>這個瀏覽器不支援藍牙</h3><p class="hint">請改用 Chrome 或 Edge（Android 手機或電腦）開啟這個網頁才能量測。看紀錄、趨勢和輸出報告不受影響。</p></div>';
  }

  /** Delete a wrong measurement, or move it to the person who actually stood on the scale. Values are never edited. */
  function manageRecords(person: Person): HTMLElement {
    const rows = store!.records.filter(r => r['人員id'] === person.id).map(r => ({ r, at: new Date(String(r['量測時間'])) })).filter(x => !isNaN(+x.at)).sort((a, b) => +b.at - +a.at);
    const box = document.createElement('details'); box.className = 'manage';
    const summary = document.createElement('summary'); summary.textContent = `管理紀錄（${rows.length} 筆）`; box.append(summary);
    const others = people().filter(x => x.id !== person.id);
    for (const { r, at } of rows) {
      const key = String(r['紀錄鍵']), item = document.createElement('div'); item.className = 'record-row';
      const text = document.createElement('span');
      const num = (k: string, d: number, u: string) => typeof r[k] === 'number' ? `${(r[k] as number).toFixed(d)}${u}` : '—';
      text.textContent = `${taipeiTime(at).slice(0, 16)}　${num('體重kg', 1, ' kg')}　體脂 ${num('體脂率%', 1, '%')}`;
      const del = document.createElement('button'); del.className = 'quiet'; del.textContent = '刪除';
      del.onclick = () => { if (confirm(`刪除 ${taipeiTime(at).slice(0, 16)} 這筆紀錄？刪除後無法復原。`)) void act(async () => { await deleteRecord(store!, key); fresh = null; return '已刪除這筆紀錄。'; }); };
      item.append(text, del);
      if (others.length) {
        const pick = document.createElement('select'); pick.className = 'move-to';
        pick.append(new Option('移給…', ''), ...others.map(o => new Option(o.姓名, o.id)));
        pick.onchange = () => { const to = others.find(o => o.id === pick.value); if (!to) return;
          if (!confirm(`把這筆紀錄改成 ${to.姓名} 的？`)) { pick.value = ''; return; }
          void act(async () => { await moveRecord(store!, key, to); fresh = null; return `已移給 ${to.姓名}。`; }); };
        item.append(pick);
      }
      box.append(item);
    }
    if (!rows.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = '還沒有紀錄。'; box.append(p); }
    return box;
  }

  /** Name, birth date and sex are required for every person: the standards depend on sex and age. */
  function personFields(v: Partial<Person>, groups: string[]) {
    const sex = v.性別 === 'male' || v.性別 === 'female' ? v.性別 : '';
    return `<label>姓名<input name="姓名" required value="${esc(v.姓名 ?? '')}"></label>
      <label>群組<input name="群組" required list="rd545-groups" placeholder="例如：家人、爸媽家" value="${esc(v.群組 ?? '')}"><small class="hint">可從清單選，或直接輸入新名稱建立新群組</small></label><datalist id="rd545-groups">${groups.map(g => `<option value="${esc(g)}">`).join('')}</datalist>
      <label>性別<select name="性別" required><option value="" ${sex ? '' : 'selected'} disabled>請選擇</option><option value="male" ${sex === 'male' ? 'selected' : ''}>男</option><option value="female" ${sex === 'female' ? 'selected' : ''}>女</option></select></label>
      <label>出生日期<input name="出生日期" type="date" required max="${new Date().toISOString().slice(0, 10)}" value="${esc(v.出生日期 ?? '')}"></label>
      <label>身高 (cm)<input name="身高cm" type="number" min="80" max="250" step="0.1" required value="${esc(v.身高cm ?? '')}"></label>
      <label>目標體重 (kg，選填)<input name="目標體重kg" type="number" min="20" max="300" step="0.1" value="${esc(v.目標體重kg ?? '')}"></label>
      <label>目標體脂率 (%，選填)<input name="目標體脂率%" type="number" min="3" max="60" step="0.1" value="${esc(v['目標體脂率%'] ?? '')}"></label>`;
  }
  function personForm(name: 'owner' | 'member' | 'edit', asOwner: boolean, existing?: Person) {
    const form = section.querySelector<HTMLFormElement>(`[data-form=${name}]`);
    if (!form) return;
    form.onsubmit = event => {
      event.preventDefault();
      const d = new FormData(form);
      const person = { ...existing, 群組: String(d.get('群組')).trim(), 姓名: String(d.get('姓名')).trim(), 性別: d.get('性別') as Person['性別'],
        出生日期: String(d.get('出生日期')), 身高cm: String(d.get('身高cm')), 體脂計本人: asOwner ? 'true' : 'false',
        目標體重kg: String(d.get('目標體重kg') ?? '').trim(), '目標體脂率%': String(d.get('目標體脂率%') ?? '').trim() };
      if (!complete(person)) { message = `請填完整：${missing(person).join('、')}`; render(); return; }
      void act(async () => { const saved = await savePerson(store!, person); selectedId = saved.id; saveSelectedPerson(selectedId); return existing ? `已更新 ${saved.姓名} 的資料。` : asOwner ? '' : `已新增 ${saved.姓名}。`; });
    };
  }

  const on = (act: string, handler: () => void) => section.querySelector<HTMLButtonElement>(`[data-act=${act}]`)?.addEventListener('click', handler);
  function progress() {
    if (!stage) return '';
    const at = stages.findIndex(s => s.key === stage);
    return `<ol class="progress">${stages.map((s, i) => `<li class="${i < at ? 'done' : i === at ? 'now' : ''}">${s.label}</li>`).join('')}</ol>`;
  }
  /** People and records kept on this device after each online load, so the page can still show them without a network. */
  const offlineKey = (email: string) => `rd545.offline.${email}`;
  function keepOfflineCopy() {
    if (!store || offline || !signedInEmail()) return;
    local.set(offlineKey(signedInEmail()), JSON.stringify({ savedAt: new Date().toISOString(), spreadsheetId: store.spreadsheetId, people: store.people, records: store.records }));
  }
  function useOfflineCopy(): boolean {
    const raw = local.get(offlineKey(rememberedEmail()));
    if (!raw) return false;
    try {
      const copy = JSON.parse(raw) as { savedAt: string; spreadsheetId: string; people: Person[]; records: Store['records'] };
      store = { spreadsheetId: copy.spreadsheetId, people: copy.people, records: copy.records, settings: {} };
      offline = true; offlineSavedAt = taipeiTime(new Date(copy.savedAt)).slice(0, 16);
      if (!selected()) selectedId = owner()?.id ?? people()[0]?.id ?? null;
      return true;
    } catch { return false; }
  }
  addEventListener('offline', () => { if (!isSignedIn() && !fresh && useOfflineCopy()) render(); });
  addEventListener('online', () => {
    if (offline) { offline = false; store = null; message = '已恢復網路，請登入以更新資料。'; render(); }
    else if (store && isSignedIn() && !busy && loadPendingRecords(accountEmail()).length) void act(flushPendingRecords);
  });

  function render() {
    closeSheet?.();
    if (offline && store) homeView();
    else if (!store) signInView();
    else { homeView(); if (isSignedIn()) keepOfflineCopy(); }
  }
  if (!navigator.onLine) useOfflineCopy();
  render();
  if (navigator.onLine && isSignedIn()) void (async () => {
    busy = true; message = '正在開啟你的試算表…'; render();
    try {
      const id = local.get(sheetIdKey(signedInEmail()));
      await (id ? openSheet(id) : Promise.reject()).catch(async () => openSheet(await findOrCreate()));
      message = await flushPendingRecords();
    }
    catch (e) { fail(e); }
    busy = false; render();
  })();
}
