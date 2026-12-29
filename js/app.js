// BPack 的畫面：記錄、列表、日曆、統計、設定。資料層是 reze-helper 的 js/db.js（records、settings 兩張表），
// 同步是 js/cloud/sync.js，共用的視窗、提示、圖示在 js/ui.js。計算在 stats.js（有測試），這個檔案只負責畫面。

import * as db from './db.js';
import * as sync from './cloud/sync.js';
import { DEMO, DEMO_FLAG } from './config.js';
import { OPTIONS, LIMITS, NUMERIC_FIELDS, newId } from './schema.js';
import { t, getLang, setLang, initI18n, LANGS, dateLabel, clockLabel } from './i18n.js';
import { localDate, dayOf, pad, parseDay, addDays, bpText, classify, periodOf, average, groupByDay, inRange, sevenTwoTwo, CATEGORIES } from './stats.js';
import { createStatsView } from './statsview.js';
import { renderCalendar as calendarHtml, circleSvg } from './calendar.js';
import { buildPrompt, parseImport, buildExport } from './importer.js';
import { AI_PRESETS, AI_DAYS, buildAnalysisPrompt, aiLinks } from './aianalysis.js';
import { applyIcons, icon, toast, guardSubmit, initListTables, initSegmented, withBusy, downloadFile, copyText,
  formModal, guardClose, confirmTyped, openModal, modalHeader, closeModal, modal } from './ui.js';
import { fontSizeCard } from './fontsize.js';
import { installCard, install as installApp, onInstallChange } from './install.js';
import { esc, catDot, chipHtml } from './html.js';
import { readJson, writeJson } from './prefs.js';
import { APP_VERSION } from './version.js';
import { initTabbar, expandTabbar } from './tabbar.js';
import { updateNow, watchForUpdate } from './update.js';

const $ = (sel) => document.querySelector(sel);
const isRtl = () => document.documentElement.dir === 'rtl';
const CLOUD = sync.isConfigured(); // 沒設定 Google 用戶端（或示範模式）時只做本機記錄

// 一組 role=radio 按鈕：依 data-* 的值同步 aria-checked 與 .active
function syncRadios(selector, key, value) {
  document.querySelectorAll(selector).forEach((b) => {
    const on = b.dataset[key] === value;
    b.setAttribute('aria-checked', String(on));
    b.classList.toggle('active', on);
  });
}

const records = () => db.all('records');

function nowLocal() {
  const d = new Date();
  return `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${dateLabel(d)} ${clockLabel(d)}`;
}

const formatDay = (day) => dateLabel(parseDay(day));
const formatTime = (iso) => clockLabel(new Date(iso));

// 手機上的觸覺回饋（支援的瀏覽器才會震動；iOS 網頁不支援，安靜略過）
const buzz = (ms = 20) => { try { navigator.vibrate?.(ms); } catch { /* ignore */ } };

// 存檔、同步時會連續通知好幾次，合併到下一個畫面更新再重畫一次
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

// ---------- 同步 ----------

const STATUS_KEY = { local: 'sync.st.local', idle: 'sync.st.local', 'signed-out': 'sync.st.signedOut', expired: 'auth.reconnect', syncing: 'sync.syncing', synced: 'sync.synced', pending: 'sync.st.pending', error: 'sync.st.error' };
const SYNC_ICON = { synced: 'cloud-check', pending: 'cloud-up', syncing: 'cloud-sync' }; // 其他：cloud-off
const offline = () => !navigator.onLine;

function statusText(status = sync.state.status) {
  if (status === 'error' && offline()) return t('sync.st.offline');
  return t(STATUS_KEY[status] ?? 'sync.st.local');
}

function renderSyncPill() {
  const pill = $('#sync-pill');
  pill.hidden = !CLOUD;
  if (!CLOUD) return;
  const { status } = sync.state;
  const n = ['syncing', 'local', 'idle'].includes(status) ? 0 : db.pendingCount();
  const text = statusText(status);
  pill.dataset.status = status;
  $('#sync-icon').setAttribute('href', `#i-${SYNC_ICON[status] || 'cloud-off'}`);
  $('#sync-count').textContent = n || '';
  $('#sync-pill-text').textContent = text + (n ? ` · ${n}` : '');
  const tip = [
    text,
    n ? t('sync.pending', { n }) : '',
    status === 'error' && sync.state.error && !offline() ? sync.state.error : '',
    ['expired', 'signed-out'].includes(status) ? t('sync.tipSignIn') : t('sync.tipSettings'),
  ].filter(Boolean).join('\n');
  pill.title = tip;
  pill.setAttribute('aria-label', tip);
}

// 登入過期／未登入：直接登入（彈窗要在點擊裡同步打開）；其他狀態：到設定頁
function onSyncPillClick() {
  if (sync.needsSignIn()) return signIn();
  showView('settings');
}

// 必須在點擊事件中同步呼叫（Google 彈窗）。quiet：自動重連失敗時不跳錯誤提示
function signIn({ quiet = false } = {}) {
  sync.signIn()
    .then((email) => { if (!quiet) toast(t('auth.signedIn', { email }), 'success'); scheduleRender(); })
    .catch((e) => {
      console.warn('sign-in', e);
      if (quiet || /popup_closed|superseded/.test(e.message)) return;
      toast(/popup_failed_to_open/.test(e.message) ? t('error.popup') : t('error.auth'), 'error');
      scheduleRender();
    });
}

// 權杖過期時，使用者下一次點畫面任何地方就順便重新連線（等同替他按「重新連線」）。
// 不能用程式呼叫 button.click()：沒有真的使用者手勢，Google 彈窗會被瀏覽器擋掉。
// 每次過期只自動試一次；被關掉或失敗就留給右上角的雲朵手動按，避免每點一下都跳彈窗。
let autoReconnectArmed = false;
let autoReconnectTried = false;
const needsReconnect = () => sync.state.status === 'expired' && sync.auth.isAuthReady();

function onAutoReconnectClick(e) {
  setAutoReconnect(false);
  if (!needsReconnect() || offline()) return;
  // 這些按鈕自己會開登入彈窗：一次點擊只能開一個彈窗，這裡先開的話按鈕自己的會被擋
  if (e.target.closest?.('#sync-pill, #btn-signin, #btn-backup, [data-action="sign-in"]')) return;
  autoReconnectTried = true;
  signIn({ quiet: true }); // 原本的點擊照常進行，不攔
}

function setAutoReconnect(on) {
  if (on === autoReconnectArmed) return;
  autoReconnectArmed = on;
  if (on) document.addEventListener('click', onAutoReconnectClick, true);
  else document.removeEventListener('click', onAutoReconnectClick, true);
}

function updateAutoReconnect() {
  if (sync.auth.hasValidToken()) autoReconnectTried = false; // 連上了：下次過期可以再自動試一次
  setAutoReconnect(needsReconnect() && !autoReconnectTried);
}

function signOut() {
  sync.signOut({ clearData: true }); // 跟舊版一樣：登出就清掉這台的紀錄（試算表裡的不受影響）
  render();
}

function onSyncStatus() {
  const fixed = sync.takeIssues(); // 試算表上有缺 id、重複的列，同步時修好了
  if (fixed.length) toast(t('sync.fixed', { n: fixed.length }), 'info', { id: 'sync-fixed' });
  renderSyncPill();
  renderBanner();
  updateAutoReconnect();
  renderSettings();
  renderBackupCard();
}

// ---------- 紀錄操作 ----------

function save(record, isNew) {
  const now = new Date().toISOString();
  const row = { ...record, updated_at: now };
  if (isNew) {
    row.created_at = now;
    db.insert('records', row);
  } else {
    db.update('records', record.id, row);
  }
}

// 刪除後可復原：用原本的 id 放回去（修改時間改成現在，同步時才不會被當成舊資料）
function deleteWithUndo(record) {
  db.remove('records', record.id);
  toast(t('undo.deleted'), 'success', {
    action: {
      label: t('undo.undo'),
      run: () => db.insertMissing('records', [{ ...record, updated_at: new Date().toISOString() }]),
    },
  });
}

function emptyRecord() {
  return { id: newId(), time: nowLocal(), systolic: null, diastolic: null, pulse: null, arm: '', tags: [], notes: '' };
}

// ---------- 血壓藥 ----------
//
// 「我有在吃血壓藥」是長期設定；「今天吃了沒」以天為單位記住：
// 早上量時是「還沒吃」，點過「吃了」之後當天的紀錄都算吃藥後，隔天自動回到「還沒吃」。
// 吃藥前（早上）的血壓是醫師最想看的數字，所以不能只是記住上一次的勾選。

const MEDS_KEY = 'bp.meds';
const MEDS_TODAY_KEY = 'bp.medsToday';
const MED_TAGS = ['before_meds', 'after_meds'];

const getMedsPref = () => ({ on: false, name: '', ...readJson(MEDS_KEY, {}) });
const setMedsPref = (patch) => writeJson(MEDS_KEY, { ...getMedsPref(), ...patch });
function medsTakenToday() {
  try { return localStorage.getItem(MEDS_TODAY_KEY) === localDate(new Date()); } catch { return false; }
}
function setMedsTaken(taken) {
  try {
    if (taken) localStorage.setItem(MEDS_TODAY_KEY, localDate(new Date()));
    else localStorage.removeItem(MEDS_TODAY_KEY);
  } catch { /* ignore */ }
}

// ---------- 表單（首頁與編輯對話框共用同一組欄位） ----------

// dialog：編輯對話框一律顯示時間欄並保留完整的情境選項；首頁改用「現在／改時間」，
// 有在吃藥時用「今天的血壓藥」開關取代吃藥前／後兩個情境（開關本身就是 tags 的 radio，readForm 直接讀得到）
function fieldsHtml({ dialog }) {
  const num = (name, hint, unit, placeholder, big = true) => `
    <label class="bp-field ${big ? 'big' : 'pulse'}">
      <span class="bp-label">${esc(t(`log.${name}`))} <small>${esc(t(`log.${hint}`))}</small></span>
      <span class="bp-input">
        <input type="number" inputmode="numeric" name="${name}" min="${LIMITS[name][0]}" max="${LIMITS[name][1]}" step="1" placeholder="${placeholder}" autocomplete="off">
        <span class="bp-unit">${esc(t(unit))}</span>
      </span>
    </label>`;
  const meds = getMedsPref();
  const medsSwitch = !dialog && meds.on;
  const chips = (field, type) => OPTIONS[field].filter((c) => !(medsSwitch && MED_TAGS.includes(c)))
    .map((c) => chipHtml(type, field, c, t(`opt.${field}.${c}`))).join('');
  const taken = medsTakenToday();
  const medsRow = medsSwitch ? `
    <div class="meds-row">
      <span class="meds-label">${icon('pill')}${esc(t('log.medsToday'))}${meds.name ? ` <small>${esc(meds.name)}</small>` : ''}</span>
      <div class="seg meds-seg" role="radiogroup" aria-label="${esc(t('log.medsToday'))}">
        <label><input type="radio" name="tags" value="before_meds"${taken ? '' : ' checked'}><span>${esc(t('log.medsNo'))}</span></label>
        <label><input type="radio" name="tags" value="after_meds"${taken ? ' checked' : ''}><span>${esc(t('log.medsYes'))}</span></label>
      </div>
    </div>` : '';
  const bpInputs = `
    <div class="bp-inputs">
      ${num('systolic', 'systolicHint', 'log.unit', '120')}
      <span class="bp-slash" aria-hidden="true">/</span>
      ${num('diastolic', 'diastolicHint', 'log.unit', '80')}
      ${num('pulse', 'pulseHint', 'log.pulseUnit', '70', false)}
    </div>`;
  const moreFields = `
      <fieldset class="field"><legend>${esc(t('log.arm'))}</legend><div class="chips">${chips('arm', 'radio')}</div></fieldset>
      <fieldset class="field"><legend>${esc(t('log.tags'))}</legend><div class="chips">${chips('tags', 'checkbox')}</div></fieldset>
      <div class="form-group"><label>${esc(t('log.notes'))}<textarea name="notes" rows="2"></textarea></label></div>`;
  // 對話框：一欄由上往下、分區塊（時間 → 數值 → 可不填的情況與備註），全部攤開不收合
  if (dialog) return `
    <h4 class="form-section">${esc(t('form.secReading'))}</h4>
    <div class="form-group"><label>${esc(t('log.time'))}<input type="datetime-local" name="time" required></label></div>
    ${bpInputs}
    <h4 class="form-section">${esc(t('form.secMore'))}</h4>
    ${moreFields}`;
  return `
    ${bpInputs}
    <div class="log-time">
      ${icon('clock')}<span class="log-time-text" data-time-text></span>
      <button type="button" class="btn-text" data-toggle-time>${esc(t('log.changeTime'))}</button>
      <input type="datetime-local" name="time" class="log-time-input" hidden aria-label="${esc(t('log.time'))}">
    </div>
    ${medsRow}
    <details class="fold log-more">
      <summary>${esc(t('log.more'))}</summary>
      ${moreFields}
    </details>`;
}

function buildForms() {
  $('#log-fields').innerHTML = fieldsHtml({ dialog: false });
  logTimeMode = 'now';
  renderLogTime();
}

// 首頁的時間：預設「現在」（存檔那一刻），按「改時間」才出現選擇器（補登用）
let logTimeMode = 'now'; // now | custom
function renderLogTime() {
  const form = $('#log-form');
  const text = form.querySelector('[data-time-text]');
  const input = form.elements.time;
  const btn = form.querySelector('[data-toggle-time]');
  if (!text) return;
  if (logTimeMode === 'now') {
    text.textContent = `${t('log.now')} · ${formatDateTime(nowLocal())}`;
    text.hidden = false;
    input.hidden = true;
    btn.textContent = t('log.changeTime');
  } else {
    text.hidden = true;
    input.hidden = false;
    if (!input.value) input.value = nowLocal();
    input.max = nowLocal();
    btn.textContent = t('log.useNow');
  }
}

function toggleLogTime() {
  logTimeMode = logTimeMode === 'now' ? 'custom' : 'now';
  renderLogTime();
  if (logTimeMode === 'custom') $('#log-form').elements.time.focus();
}

// 讀取表單 → 紀錄；數值不合理時丟錯誤（guardSubmit 顯示在表單的 .form-error）
function readForm(form, base) {
  const f = form.elements;
  const nums = {};
  for (const name of NUMERIC_FIELDS) {
    const raw = f[name].value.trim();
    if (!raw) {
      nums[name] = null;
      continue;
    }
    const v = Number(raw);
    const [min, max] = LIMITS[name];
    if (!Number.isInteger(v) || v < min || v > max) throw new Error(t('log.range', { field: t(`log.${name}`), min, max }));
    nums[name] = v;
  }
  if (nums.systolic == null || nums.diastolic == null) throw new Error(t('log.required'));
  if (nums.systolic <= nums.diastolic) throw new Error(t('log.invalid'));
  if (!f.time.value) throw new Error(t('log.required'));
  return {
    ...base,
    time: f.time.value,
    ...nums,
    arm: form.querySelector('input[name="arm"]:checked')?.value ?? '',
    tags: [...form.querySelectorAll('input[name="tags"]:checked')].map((el) => el.value),
    notes: f.notes.value.trim(),
  };
}

function fillForm(form, r) {
  const f = form.elements;
  for (const name of NUMERIC_FIELDS) f[name].value = r[name] ?? '';
  f.time.value = r.time || '';
  form.querySelectorAll('input[name="arm"]').forEach((el) => { el.checked = el.value === r.arm; });
  form.querySelectorAll('input[name="tags"]').forEach((el) => { el.checked = !!r.tags?.includes(el.value); });
  f.notes.value = r.notes || '';
  const more = form.querySelector('.log-more'); // 只有首頁的表單收合，對話框全部攤開
  if (more) more.open = !!(r.arm || r.tags?.length || r.notes);
}

// 首頁存檔：成功後清空數字、保留「更多」裡的設定（同一個人通常同一隻手）
function submitLog() {
  const form = $('#log-form');
  if (logTimeMode === 'now') form.elements.time.value = nowLocal(); // 存檔那一刻才取時間
  const record = readForm(form, emptyRecord());
  buzz(30);
  save(record, true);
  for (const name of NUMERIC_FIELDS) form.elements[name].value = '';
  logTimeMode = 'now';
  form.elements.time.value = '';
  renderLogTime();
  afterSave(record);
  form.elements.systolic.blur();
}

// 存檔後的回饋：提示分級；非常高時另外顯示就醫提醒（留在畫面上，不會自己消失）
function afterSave(r) {
  const cat = classify(r.systolic, r.diastolic);
  toast(t('log.saved', { bp: bpText(r.systolic, r.diastolic), cat: t(`cat.${cat}`) }), 'success');
  const note = $('#crisis-note');
  note.hidden = cat !== 'crisis';
  if (cat === 'crisis') note.textContent = t('log.crisis');
}

// 編輯 / 補登：共用的 formModal（按鈕、錯誤訊息、刪除、連點只存一次都由 ui.js 處理），欄位跟首頁的記錄卡同一組
const formSnapshot = (form) => JSON.stringify([...new FormData(form)].filter(([, v]) => typeof v === 'string'));

function openForm(record, preset = {}) {
  const form = formModal({
    title: t(record ? 'form.titleEdit' : 'form.titleNew'),
    fields: [],
    extra: `<div class="record-fields">${fieldsHtml({ dialog: true })}</div>`,
    submitLabel: t('form.save'),
    onSave: (_, f) => {
      const r = readForm(f, record ?? emptyRecord());
      save(r, !record);
      afterSave(r);
    },
    onDelete: record ? () => { deleteWithUndo(record); } : undefined,
  });
  fillForm(form, record ?? { ...emptyRecord(), ...preset });
  form.elements.time.max = nowLocal();
  // 欄位是自己畫的（extra），formModal 看不到：改了任何一格，按關閉、Esc、點外面先問要不要放棄
  const opened = formSnapshot(form);
  guardClose(() => formSnapshot(form) !== opened);
  if (!record) form.elements.systolic.focus(); // 新增：先填數字
}

// ---------- 清空所有紀錄 ----------
// 共用的 confirmTyped：要打字確認。本機先刪（記成待同步的刪除），登入中就馬上同步到試算表；過期的話重新連線後會自己刪

function openClearDialog() {
  const n = db.count('records');
  const linked = !!sync.auth.getEmail();
  confirmTyped({
    title: t('clear.title'),
    body: esc(t(linked ? 'clear.body' : 'clear.bodyLocal', { n })),
    restore: esc(t(linked ? 'clear.restore' : 'clear.restoreLocal')),
    word: t('clear.word'),
    confirmLabel: t('clear.confirm'),
    onConfirm: async () => {
      db.deleteAll();
      toast(t('clear.done'), 'success');
      if (sync.auth.hasValidToken()) {
        await sync.syncNow();
        if (sync.state.status === 'error') toast(t('clear.notSynced'), 'error', { timeout: 15000 });
      }
    },
  });
}

// ---------- 匯出 / 匯入 ----------

function exportRecords() {
  const list = records();
  downloadFile(`bpack-${localDate(new Date())}.json`, JSON.stringify(buildExport(list), null, 2));
  toast(t('export.done', { n: list.length }), 'success');
}

// 匯入：AI 整理 → 貼上 → 預覽 → 匯入；或直接選擇本網站匯出的 JSON 檔
let importPrompt = '';
let pendingImport = [];

function openImport() {
  importPrompt = buildPrompt();
  const links = aiLinks(importPrompt);
  pendingImport = [];
  const form = formModal({
    title: t('import.title'),
    subtitle: t('import.privacy'),
    fields: [],
    wide: true,
    submitLabel: t('import.title'),
    extra: `
      <h4 class="form-section">${esc(t('import.step1'))}</h4>
      <div class="settings-actions ai-buttons">
        <a class="btn btn-outline btn-sm" href="${esc(links.chatgpt)}" target="_blank" rel="noopener noreferrer">${esc(t('import.openChatgpt'))}</a>
        <a class="btn btn-outline btn-sm" href="${esc(links.claude)}" target="_blank" rel="noopener noreferrer">${esc(t('import.openClaude'))}</a>
        <button type="button" class="btn btn-outline btn-sm" data-copy-prompt>${esc(t('import.copyPrompt'))}</button>
      </div>
      <h4 class="form-section">${esc(t('import.step2'))}</h4>
      <textarea name="import-text" class="mono" rows="6" placeholder="${esc(t('import.placeholder'))}" aria-label="${esc(t('import.step2'))}"></textarea>
      <label class="file-pick"><span>${esc(t('import.file'))}</span><input type="file" name="import-file" accept=".json,application/json,text/plain"></label>
      <div class="import-preview"></div>`,
    onSave: () => {
      if (!pendingImport.length) throw new Error(t('import.noJson'));
      const now = new Date().toISOString();
      const list = pendingImport.map((r) => ({ ...r, created_at: now, updated_at: now }));
      for (const r of list) db.insert('records', r);
      pendingImport = [];
      toast(t('import.done', { n: list.length }), 'success');
    },
    afterSave: () => showView('list'),
  });
  const text = form.elements['import-text'];
  text.addEventListener('input', () => previewImport(form));
  form.querySelector('[data-copy-prompt]').addEventListener('click', () => copyText(importPrompt, t('import.copied')));
  // 直接選擇匯出的 JSON 檔：讀進文字框，沿用同一套解析與預覽
  form.elements['import-file'].addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    text.value = await file.text();
    e.target.value = '';
    previewImport(form);
  });
  previewImport(form);
  guardClose(() => text.value.trim() !== '');
}

// 貼上後即時解析與預覽；儲存鈕（標題列、底部）寫要匯入幾筆
function previewImport(form) {
  const text = form.elements['import-text'].value.trim();
  const box = form.querySelector('.import-preview');
  const setBtns = (label, disabled) => form.querySelectorAll('button[type=submit]').forEach((b) => { b.textContent = label; b.disabled = disabled; });
  pendingImport = [];
  setBtns(t('import.title'), true);
  if (!text) {
    box.innerHTML = '';
    return;
  }
  let result;
  try {
    result = parseImport(text, records());
  } catch {
    box.innerHTML = `<p class="soft-note soft-bad">${esc(t('import.noJson'))}</p>`;
    return;
  }
  pendingImport = result.records;
  const n = pendingImport.length;
  const shown = pendingImport.slice(0, 20).map((r) => `<li>${esc(`${formatDateTime(r.time)} · ${bpText(r.systolic, r.diastolic)}${r.pulse != null ? ` · ${t('list.pulse', { n: r.pulse })}` : ''}`)}</li>`).join('');
  box.innerHTML = `
    <p class="import-ok">${esc(t('import.ready', { n }))}</p>
    ${result.duplicates ? `<p class="form-hint">${esc(t('import.duplicates', { n: result.duplicates }))}</p>` : ''}
    ${result.errors.length ? `<p class="import-errors">${esc(t('import.errors', { n: result.errors.length }))}</p>` : ''}
    ${n ? `<ul>${shown}${n > 20 ? `<li class="text-muted">${esc(t('import.more', { n: n - 20 }))}</li>` : ''}</ul>` : ''}`;
  setBtns(t('import.confirm', { n }), !n);
}

// ---------- 日曆 ----------
//
// 一次一個月，‹ › 或左右滑動切換，月份標籤是原生的年月選擇器；旁邊的明細面板
// 沒選日期時列出整個月的紀錄，選了日期就列出當天的紀錄，並可從那天補登。

const thisMonth = () => localDate(new Date()).slice(0, 7);
const shiftMonth = (ym, n) => localDate(new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1)).slice(0, 7);
let calMonth = thisMonth(); // 'YYYY-MM'
let calSelected = null; // 'YYYY-MM-DD'

function goCal({ month = calMonth, selected = null } = {}) {
  calMonth = month > thisMonth() ? thisMonth() : month;
  calSelected = selected;
  renderCalendarView();
}

function renderCalendarView() {
  const input = $('#cal-month-input');
  input.max = thisMonth();
  if (document.activeElement !== input && input.value !== calMonth) input.value = calMonth;
  $('#cal-next').disabled = calMonth >= thisMonth();
  $('#cal-today').disabled = calMonth === thisMonth();
  const list = records().filter((r) => r.time?.startsWith(calMonth));
  $('#calendar-month').innerHTML = calendarHtml({ records: list, month: calMonth, lang: getLang(), t, selected: calSelected });
  renderDayDetail();
}

function renderCalLegend() {
  const sample = (m, e, other = 0) => circleSvg({ morning: m && { cat: m }, evening: e && { cat: e }, other }, { small: true });
  $('#cal-legend').innerHTML = `
    <span>${sample('normal', 'stage1')}${esc(`${t('cal.legendTop')} · ${t('cal.legendBottom')}`)}</span>
    <span>${sample('normal', null)}${esc(t('cal.legendEmpty'))}</span>
    <span>${sample('normal', 'normal', 1)}${esc(t('cal.legendOther'))}</span>
    <span>${circleSvg({ morning: { cat: 'normal' }, evening: { cat: 'normal' }, meds: true }, { small: true })}${esc(t('cal.legendMeds'))}</span>
    <span class="cal-legend-cats">${CATEGORIES.map((c) => `${catDot(c)}${esc(t(`cat.${c}`))}`).join(' ')}</span>`;
}

function renderDayDetail() {
  const panel = $('#cal-detail');
  const all = records();
  const items = (calSelected
    ? all.filter((r) => dayOf(r.time) === calSelected)
    : all.filter((r) => r.time?.startsWith(calMonth)))
    .sort((a, b) => b.time.localeCompare(a.time));
  const title = calSelected ? formatDay(calSelected) : t('cal.monthEntries', { n: items.length });
  panel.innerHTML = `
    <div class="cal-detail-head">
      <h4>${esc(title)}</h4>
      ${calSelected ? `<button type="button" class="btn-text" data-clear-day>${esc(t('cal.showMonth'))}</button>` : ''}
    </div>
    ${items.length
      ? `<ul class="reading-list">${items.map((r) => readingHtml(r, { showDate: !calSelected })).join('')}</ul>`
      : `<p class="form-hint">${esc(t(calSelected ? 'cal.noEntries' : 'cal.noEntriesMonth'))}</p>`}
    ${calSelected ? `<button type="button" class="btn btn-outline btn-sm" data-add-day="${calSelected}">${icon('plus')}${esc(t('cal.addForDay'))}</button>` : ''}`;
}

// 點日期：只更新選取與明細（不重繪整個月曆）
function selectDay(day) {
  calSelected = calSelected === day ? null : day;
  document.querySelectorAll('#calendar-month .cal-day.selected').forEach((b) => {
    b.classList.remove('selected');
    b.setAttribute('aria-pressed', 'false');
  });
  const btn = calSelected && $('#calendar-month').querySelector(`[data-day="${calSelected}"]`);
  btn?.classList.add('selected');
  btn?.setAttribute('aria-pressed', 'true');
  renderDayDetail();
  const panel = $('#cal-detail');
  if (calSelected && panel.getBoundingClientRect().top > window.innerHeight - 120) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
function slideCalendar(dir) {
  if (reduceMotion.matches) return;
  const x = dir * (isRtl() ? -1 : 1) * 24;
  $('#calendar-month').animate(
    [{ transform: `translateX(${x}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
    { duration: 200, easing: 'cubic-bezier(.2, .8, .2, 1)' },
  );
}

function stepCalendar(n) {
  const before = calMonth;
  goCal({ month: shiftMonth(calMonth, n) });
  if (calMonth !== before) slideCalendar(n);
}

function onCalendarClick(e) {
  const el = e.target.closest('#cal-prev,#cal-next,#cal-today,[data-day],[data-clear-day],li[data-id],[data-add-day]');
  if (!el) return;
  if (el.id === 'cal-prev') return stepCalendar(-1);
  if (el.id === 'cal-next') return stepCalendar(1);
  if (el.id === 'cal-today') {
    goCal({ month: thisMonth() });
    return slideCalendar(1);
  }
  if (el.dataset.day) return selectDay(el.dataset.day);
  if (el.hasAttribute('data-clear-day')) return goCal();
  if (el.dataset.id) return openRecord(el.dataset.id);
  // 補登：日期用選取的那天，時間先帶早上 7 點
  if (el.dataset.addDay) openForm(null, { time: `${el.dataset.addDay}T07:00` });
}

// 左右滑動切換月份（往右滑 = 上個月）
function bindCalendarSwipe() {
  const box = $('#calendar-month');
  let x0 = null;
  let y0 = null;
  box.addEventListener('touchstart', (e) => { [x0, y0] = [e.touches[0].clientX, e.touches[0].clientY]; }, { passive: true });
  box.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    const dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    stepCalendar((dx > 0) !== isRtl() ? -1 : 1);
  }, { passive: true });
}

// ---------- AI 分析 ----------

const AI_KEY = 'bp.ai';
let aiPrompt = '';
const aiState = { preset: 'overview', days: 30, notes: true, ...readJson(AI_KEY, {}) };

function openAiDialog() {
  const preset = AI_PRESETS.includes(aiState.preset) ? aiState.preset : AI_PRESETS[0];
  const days = AI_DAYS.includes(aiState.days) ? aiState.days : AI_DAYS[0];
  openModal(`<div class="modal">${modalHeader(t('ai.title'))}<div class="ai-body">
    <p class="ai-privacy form-hint"></p>
    <fieldset class="field"><legend>${esc(t('ai.question'))}</legend><div class="chips ai-presets">${AI_PRESETS.map((p) => chipHtml('radio', 'ai-preset', p, t(`ai.p_${p}`), p === preset)).join('')}</div></fieldset>
    <fieldset class="field"><legend>${esc(t('ai.range'))}</legend><div class="chips ai-days">${AI_DAYS.map((n) => chipHtml('radio', 'ai-days', n, t('ai.daysN', { n }), n === days)).join('')}</div></fieldset>
    <label class="inline-check"><input type="checkbox" class="ai-notes"${aiState.notes ? ' checked' : ''}><span>${esc(t('ai.notes'))}</span></label>
    <div class="ai-buttons">
      <a class="btn btn-outline ai-link" data-ai="chatgpt" target="_blank" rel="noopener noreferrer">${esc(t('import.openChatgpt'))}</a>
      <a class="btn btn-outline ai-link" data-ai="claude" target="_blank" rel="noopener noreferrer">${esc(t('import.openClaude'))}</a>
      <button type="button" class="btn btn-outline ai-link" data-ai="copy">${esc(t('ai.copy'))}</button>
    </div>
    <p class="form-hint" data-ai-hint></p>
    <details class="table-view"><summary>${esc(t('ai.preview'))}</summary><pre class="ai-preview"></pre></details>
  </div><div class="form-actions"><span class="spacer"></span><button type="button" class="btn btn-outline" data-action="close-modal">${esc(t('import.close'))}</button></div></div>`);
  const box = $('.modal', modal);
  box.addEventListener('change', updateAiPrompt);
  box.addEventListener('click', (e) => { if (e.target.closest('.ai-link')) copyAiPrompt(); });
  updateAiPrompt();
}

function updateAiPrompt() {
  const q = (sel) => modal.querySelector(sel);
  aiState.preset = q('.ai-presets input:checked')?.value ?? 'overview';
  aiState.days = Number(q('.ai-days input:checked')?.value ?? 30);
  aiState.notes = q('.ai-notes').checked;
  writeJson(AI_KEY, aiState);
  const { prompt, count } = buildAnalysisPrompt(records(), { ...aiState, includeNotes: aiState.notes, lang: getLang(), medName: getMedsPref().name });
  aiPrompt = prompt;
  const links = aiLinks(prompt);
  q('[data-ai="chatgpt"]').href = links.chatgpt;
  q('[data-ai="claude"]').href = links.claude;
  q('.ai-privacy').textContent = t('ai.privacy', { n: count });
  q('[data-ai-hint]').textContent = count ? t(links.fits ? 'ai.hintFilled' : 'ai.hintPaste') : t('ai.noData');
  q('.ai-preview').textContent = prompt;
  for (const el of modal.querySelectorAll('.ai-link')) el.classList.toggle('disabled', !count);
}

// 開啟 AI 前一律先複製（內容太長、網址放不下時，使用者貼上即可）
function copyAiPrompt() {
  if (aiPrompt) copyText(aiPrompt, t('ai.copied'));
}

// ---------- 畫面 ----------

let updateReady = false; // 網站有新版本，但使用者正在填東西（update.js）：提醒條放「重新整理」

/**
 * 頁面最上面的提醒條，一次只放一則：有新版本 > Google 登入過期 > 同步失敗／離線 > 沒設定 Google > 還沒登入。
 * 「重新連線」要在點擊事件裡同步開彈窗，所以按鈕走 data-action="sign-in"（bindEvents 的委派）。
 */
function renderBanner() {
  $('#demo-banner').hidden = !DEMO;
  const el = $('#banner');
  const st = sync.state.status;
  const button = (action, label) => `<button type="button" class="btn btn-primary btn-sm" data-action="${action}">${esc(label)}</button>`;
  let html = '';
  if (updateReady) html = `<span>${esc(t('update.available'))}</span>${button('reload', t('update.reload'))}`;
  else if (DEMO) html = '';
  else if (!CLOUD) html = `<span>${esc(t('auth.notConfigured'))}</span>`;
  else if (st === 'expired') html = `<span>${esc(t('sync.expiredBanner'))}</span>${button('sign-in', t('auth.reconnect'))}`;
  else if (st === 'error') html = `<span>${esc(t(offline() ? 'sync.offline' : 'sync.failed'))}</span>`;
  else if (st === 'signed-out' && !(document.body.dataset.view === 'log' && needsBackup())) html = `<span>${esc(t('auth.localOnly'))}</span>`;
  if (el.innerHTML === html) return;
  el.innerHTML = html;
  el.hidden = !html;
}

// 一筆紀錄的一列：級別色點、時段與時間、血壓、心跳、情境
function readingHtml(r, { showDate = false } = {}) {
  const cat = classify(r.systolic, r.diastolic);
  const period = periodOf(r.time);
  const when = showDate ? formatDateTime(r.time) : formatTime(r.time); // 時段由圖示表示
  const tag = (cls, content) => `<span class="tag ${cls}">${content}</span>`;
  const tags = [
    r.tags?.includes('after_meds') ? tag('med', `${icon('pill')}${esc(t('opt.tags.after_meds'))}`) : '',
    r.tags?.includes('before_meds') ? tag('med before', esc(t('opt.tags.before_meds'))) : '',
    r.arm ? tag('', esc(t(`opt.arm.${r.arm}`))) : '',
    ...(r.tags ?? []).filter((x) => !MED_TAGS.includes(x)).map((x) => tag('', esc(t(`opt.tags.${x}`)))),
  ].filter(Boolean);
  return `
    <li class="reading" data-id="${esc(r.id)}">
      <i class="cat-dot cat-${cat}" title="${esc(t(`cat.${cat}`))}"></i>
      <span class="reading-when" title="${esc(t(`period.${period}`))}" aria-label="${esc(`${t(`period.${period}`)} ${when}`)}">${icon(period === 'morning' ? 'sun' : period === 'evening' ? 'moon' : 'clock')}${esc(when)}</span>
      <span class="reading-bp"><strong>${r.systolic}</strong><span class="bp-sep">/</span><strong>${r.diastolic}</strong></span>
      <span class="reading-pulse">${r.pulse != null ? `${icon('heart')}${r.pulse}` : ''}</span>
      ${tags.length || r.notes ? `<span class="reading-tags">${tags.join('')}${r.notes ? `<span class="tag note">${esc(r.notes)}</span>` : ''}</span>` : ''}
    </li>`;
}

function renderToday() {
  const today = localDate(new Date());
  const list = records().filter((r) => dayOf(r.time) === today).sort((a, b) => b.time.localeCompare(a.time));
  $('#today-list').innerHTML = list.length
    ? list.map((r) => readingHtml(r)).join('')
    : `<li class="form-hint">${esc(t('log.noToday'))}</li>`;
}

// 最近 7 天：平均與分級、722 習慣
function renderWeek() {
  const today = localDate(new Date());
  const all = records();
  const recent = inRange(all, addDays(today, -6), today);
  const card = $('#week-card');
  card.hidden = !recent.length;
  if (!recent.length) return;
  const a = average(recent);
  const cat = classify(a.systolic, a.diastolic);
  const habit = sevenTwoTwo(all, today);
  $('#week-body').innerHTML = `
    <div class="week-avg">
      <span class="week-bp cat-text cat-${cat}">${a.systolic}<span class="bp-sep">/</span>${a.diastolic}</span>
      <span class="cat-badge cat-${cat}">${esc(t(`cat.${cat}`))}</span>
      ${a.pulse != null ? `<span class="form-hint">${icon('heart')} ${a.pulse}</span>` : ''}
    </div>
    <p class="form-hint">${esc(t('log.habit', { both: habit.both }))}<br>${esc(t('log.habitHint'))}</p>`;
}

// 列表只先顯示最近幾天，避免紀錄多時頁面超長
const LIST_INITIAL = 14;
const LIST_STEP = 30;
let listLimit = LIST_INITIAL;

function renderList() {
  const all = records();
  if (!all.length) {
    $('#record-list').innerHTML = `<li class="form-hint">${esc(t('list.empty'))}</li>`;
    return;
  }
  const days = [...groupByDay(all).entries()].reverse(); // 新的在前
  const shown = days.slice(0, listLimit);
  const rows = shown.map(([day, list]) => {
    const a = average(list);
    const cat = classify(a.systolic, a.diastolic);
    const items = [...list].sort((x, y) => y.time.localeCompare(x.time)).map((r) => readingHtml(r)).join('');
    return `
      <li class="list-day">
        <span class="list-day-name">${esc(formatDay(day))}</span>
        ${list.length > 1 ? `<span class="list-day-avg cat-text cat-${cat}">${esc(t('list.dayAvg', { bp: bpText(a.systolic, a.diastolic) }))}</span>` : ''}
      </li>${items}`;
  });
  const rest = days.length - shown.length;
  $('#record-list').innerHTML = rows.join('')
    + (rest > 0 ? `<li class="list-more"><button type="button" class="btn btn-outline btn-wide" data-more>${esc(t('list.more', { n: Math.min(rest, LIST_STEP) }))}</button></li>` : '');
}

// 有紀錄但還沒登入：首頁顯示「尚未備份」卡片
const needsBackup = () => !DEMO && CLOUD && !sync.auth.getEmail() && db.count('records') > 0;
function renderBackupCard() {
  const show = needsBackup();
  $('#backup-card').hidden = !show;
  if (show) $('#backup-body').textContent = t('backup.body', { n: db.count('records') });
  $('#btn-backup').disabled = !sync.auth.isAuthReady();
}

function renderTagline() {
  const fresh = !db.count('records'); // 示範模式一定有資料
  $('#tagline').hidden = !fresh;
  $('#btn-try-demo').hidden = !fresh;
}

// ---------- 分享網站 ----------

// 只分享網站網址（不含任何紀錄）。支援的瀏覽器叫出系統分享面板，否則複製連結
async function shareSite() {
  const url = document.querySelector('link[rel="canonical"]')?.href ?? location.href;
  const data = { title: t('share.name'), text: t('share.text'), url };
  try {
    if (navigator.share) return await navigator.share(data);
    await navigator.clipboard.writeText(url);
    toast(t('share.copied'), 'success');
  } catch (e) {
    if (e?.name !== 'AbortError') toast(t('share.failed'), 'error'); // 使用者關掉分享面板不算失敗
  }
}

// ---------- 示範模式 ----------
//
// 示範資料存在 bp.demo.* 底下（config.js 的 STORAGE_PREFIX），不會碰到真的紀錄，也不能登入同步。
// 進入時把範例寫成舊版的 bp.demo.records（db.js 載入時會搬進新的表），離開時整組刪掉。

function removeDemoKeys() {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('bp.demo.')) localStorage.removeItem(k);
  } catch { /* ignore */ }
}

async function enterDemo() {
  const { buildDemoRecords } = await import('./demo.js');
  removeDemoKeys();
  try {
    localStorage.setItem('bp.demo.records', JSON.stringify(buildDemoRecords()));
    localStorage.setItem(DEMO_FLAG, '1');
  } catch { /* ignore */ }
  db.saveNow(); // 真的紀錄還沒寫進去的先寫好
  location.reload();
}

function exitDemo() {
  removeDemoKeys();
  try { localStorage.removeItem(DEMO_FLAG); } catch { /* ignore */ }
  location.reload();
}

// ---------- 加到主畫面 ----------

// 瀏覽器能直接安裝時，上方小按鈕直接裝；不能時帶去設定頁的「下載 App」卡看步驟
let canPromptInstall = false;
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function renderInstall() {
  $('#btn-install').hidden = isStandalone();
}

function onInstallPill() {
  if (canPromptInstall) { canPromptInstall = false; return installApp(); }
  showView('settings');
  $('#install-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// 字體大小卡、下載 App 卡由範本畫，切換語言時要重畫
function renderTemplateCards() {
  const font = $('#font-card');
  font.innerHTML = fontSizeCard();
  initSegmented(font);
  const inst = $('#install-card');
  inst.innerHTML = installCard();
  applyIcons(font);
  applyIcons(inst);
}

// js/theme.js 在 <head> 同步載入，bpackTheme 一定存在
const renderThemeChoice = () => syncRadios('[data-theme-choice]', 'themeChoice', window.bpackTheme.get());

// 點列表、今天、日曆明細裡的一筆 → 編輯
function openRecord(id) {
  const r = db.get('records', id);
  if (r) openForm(r);
}

function renderSettings() {
  $('#btn-demo').textContent = t(DEMO ? 'demo.exit' : 'demo.enter');
  const meds = getMedsPref();
  $('#meds-toggle').checked = meds.on;
  if (document.activeElement !== $('#meds-name')) $('#meds-name').value = meds.name;
  $('#meds-name').closest('.meds-name').hidden = !meds.on;
  renderThemeChoice();
  const email = sync.auth.getEmail();
  const status = sync.state.status;
  const hasToken = sync.auth.hasValidToken();
  $('#account-email').textContent = email || t(DEMO ? 'demo.noSync' : CLOUD ? 'auth.localOnly' : 'auth.notConfigured');
  $('#sync-meta').textContent = CLOUD ? statusText() : '';
  const pending = db.pendingCount();
  const detail = email ? [pending ? t('sync.pending', { n: pending }) : t('sync.allUploaded'),
    sync.state.lastSync ? t('sync.lastSync', { time: formatDateTime(sync.state.lastSync) }) : ''].filter(Boolean).join(' · ') : '';
  $('#sync-detail').textContent = detail;
  $('#sync-detail').hidden = !detail;
  $('#btn-signout').hidden = !email;
  $('#btn-signin').hidden = !CLOUD || hasToken;
  $('#btn-signin').textContent = t(status === 'expired' ? 'auth.reconnect' : 'auth.signIn');
  $('#btn-signin').disabled = !sync.auth.isAuthReady();
  $('#btn-sync').hidden = !hasToken || status === 'syncing';
  const hasRecords = db.count('records') > 0;
  $('#btn-clear').disabled = !hasRecords;
  $('#btn-export').disabled = !hasRecords;
  const link = $('#sheet-link');
  const url = sync.sheetURL();
  link.hidden = !url;
  if (url) link.href = url;
}

let statsView = null;

function render() {
  renderSyncPill();
  renderBanner();
  renderInstall();
  renderToday();
  renderWeek();
  renderBackupCard();
  renderTagline();
  renderList();
  // 日曆與統計隱藏時不畫（量不到寬度，也沒人看），切過去時由 showView 再畫
  if (document.body.dataset.view === 'calendar') renderCalendarView();
  if (document.body.dataset.view === 'stats') statsView?.render();
  renderSettings();
}

// 語言切換後重建由 JS 產生的文字（靜態文字由 i18n.applyI18n 處理）
function refreshLanguage() {
  $('#copyright').textContent = t('footer.copyright', { year: new Date().getFullYear() });
  $('#footer-version').textContent = `v${APP_VERSION}`;
  $('#app-version').textContent = t('settings.version', { v: APP_VERSION });
  buildForms();
  renderCalLegend();
  renderTemplateCards();
  render();
}

function showView(name) {
  document.body.dataset.view = name;
  renderBanner();
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (name === 'stats') statsView?.render(); // 隱藏時量不到圖表寬度，切過來再畫一次
  if (name === 'calendar') renderCalendarView();
  document.querySelectorAll('.nav-tabs .tab-btn').forEach((b) => {
    const on = b.dataset.view === name;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  expandTabbar();
}

// ---------- 啟動 ----------

function bindEvents() {
  $('#sync-pill').addEventListener('click', onSyncPillClick);
  $('#btn-signin').addEventListener('click', () => signIn());
  $('#btn-sync').addEventListener('click', (e) => withBusy(e.currentTarget, () => sync.syncNow()));
  $('#btn-signout').addEventListener('click', signOut);
  $('#btn-try-demo').addEventListener('click', enterDemo);
  $('#btn-demo-exit').addEventListener('click', exitDemo);
  $('#btn-demo').addEventListener('click', () => (DEMO ? exitDemo() : enterDemo()));
  $('#btn-share').addEventListener('click', shareSite);
  $('#btn-backup').addEventListener('click', () => signIn());
  document.getElementById('fab').addEventListener('click', () => openForm(null));
  // 提醒條的按鈕（重新連線要在點擊裡同步開彈窗）
  $('#banner').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (btn?.dataset.action === 'sign-in') signIn();
    if (btn?.dataset.action === 'reload') { btn.disabled = true; updateNow(); }
  });

  const logForm = $('#log-form');
  logForm.addEventListener('submit', (e) => { e.preventDefault(); guardSubmit(logForm, submitLog); });
  logForm.addEventListener('click', (e) => { if (e.target.closest('[data-toggle-time]')) toggleLogTime(); });
  // 「今天的血壓藥」開關：記住今天吃了沒（以天為單位）
  logForm.addEventListener('change', (e) => {
    if (e.target.matches('.meds-seg input') && e.target.checked) setMedsTaken(e.target.value === 'after_meds');
  });
  $('#meds-toggle').addEventListener('change', (e) => {
    setMedsPref({ on: e.target.checked });
    buildForms();
    render();
  });
  $('#meds-name').addEventListener('input', (e) => {
    setMedsPref({ name: e.target.value.trim() });
    buildForms();
  });
  // 定時更新「現在」的時間文字（分頁隱藏時不用）
  setInterval(() => { if (logTimeMode === 'now' && !document.hidden) renderLogTime(); }, 30000);

  // 單選膠囊：點已選的那一個可以取消（radio 預設不能取消）
  for (const form of [logForm, modal]) {
    form.addEventListener('pointerdown', (e) => {
      const input = e.target.closest('label.chip')?.querySelector('input[type="radio"]');
      if (input) input.dataset.wasChecked = String(input.checked);
    });
    form.addEventListener('click', (e) => {
      const input = e.target.closest('input[type="radio"]');
      if (input?.dataset.wasChecked === 'true') input.checked = false;
      if (input) delete input.dataset.wasChecked;
    });
  }

  // 範本彈窗的 ✕、取消
  document.addEventListener('click', (e) => { if (e.target.closest('[data-action="close-modal"]')) closeModal(); });

  const openById = (e) => {
    const li = e.target.closest('li[data-id]');
    if (li) openRecord(li.dataset.id);
  };
  $('#today-list').addEventListener('click', openById);
  $('#record-list').addEventListener('click', (e) => {
    if (e.target.closest('[data-more]')) {
      listLimit += LIST_STEP;
      return renderList();
    }
    openById(e);
  });

  statsView = createStatsView($('#view-stats'), { t, getLang, getRecords: records, onAiAnalysis: openAiDialog });

  $('.theme-seg').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme-choice]');
    if (!btn) return;
    window.bpackTheme.set(btn.dataset.themeChoice);
    renderThemeChoice();
  });

  $('#btn-clear').addEventListener('click', openClearDialog);

  $('#btn-install').addEventListener('click', onInstallPill);
  document.addEventListener('click', (e) => { if (e.target.closest('[data-action="install"]')) installApp(); });
  window.addEventListener('beforeinstallprompt', () => { canPromptInstall = true; });
  window.addEventListener('appinstalled', () => { canPromptInstall = false; renderInstall(); });
  onInstallChange(renderTemplateCards);

  $('#btn-export').addEventListener('click', exportRecords);
  $('#btn-import').addEventListener('click', openImport);

  $('#view-calendar').addEventListener('click', onCalendarClick);
  $('#cal-month-input').addEventListener('change', (e) => { if (e.target.value) goCal({ month: e.target.value }); });
  bindCalendarSwipe();

  const langSelect = $('#lang-select');
  langSelect.innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  langSelect.addEventListener('change', async () => {
    await setLang(langSelect.value);
    refreshLanguage();
  });

  document.querySelectorAll('.nav-tabs .tab-btn').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
  initTabbar({ tabs: '.nav-tabs' }); // 手機分頁列往下滑縮成左下角小圓

  window.addEventListener('online', () => { sync.syncNow(); scheduleRender(); });
  window.addEventListener('offline', scheduleRender);
  db.onChange(scheduleRender);
  db.onConflict((table, conflicts) => {
    if (table === 'records' && conflicts.length) toast(t('sync.conflicts', { n: conflicts.length }), 'info', { timeout: 8000 });
  });
  // 這台存不進去（通常是空間滿了）要明講還沒存好，不能默默失敗
  db.onSaveError((e) => e && toast(t('error.storageFull'), 'error', { timeout: 30000 }));
}

window.appRefresh = scheduleRender; // 同步拉到別台裝置的修改時（js/cloud/sync.js）

async function init() {
  db.load();
  applyIcons();
  bindEvents();
  initListTables();
  await initI18n();
  $('#lang-select').value = getLang();
  refreshLanguage();
  // 重新整理前先把修改寫進 localStorage、等進行中的同步結束（同步到一半重新整理，剛送出的新紀錄會再送一次）
  watchForUpdate({
    ask: () => { updateReady = true; renderBanner(); },
    save: async () => { db.saveNow(); if (sync.auth.hasValidToken()) await sync.syncNow(); db.saveNow(); },
  });
  sync.onStatus(onSyncStatus);
  await sync.initSync(); // 示範模式沒有 CLIENT_ID：狀態一直是「本機」
  render();
}

init();
