// BPack 換到 reze-helper 的資料層（js/db.js、js/cloud/*）之後，使用者現有的資料不能壞：
// 舊版留在瀏覽器的 localStorage（bp.records、bp.outbox、bp.sheetId、bp.token、bp.email）、
// 舊版建立的 Google 試算表（records／settings 分頁、欄位順序、使用者自己加的欄）、舊版匯出的備份檔都要照常能用。
// 用網站真正的 js/（含 js/config.js）載入，每個測試都是全新的模組。只用假資料（不是任何人的真實血壓）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { memoryStorage, installStorage } from './helpers/fake-site.mjs';
import { fakeGoogle } from './helpers/fake-google.mjs';
import { parseImport, buildExport } from '../js/importer.js';

const JS = fileURLToPath(new URL('../js/', import.meta.url));

/** 用 storage 這份 localStorage 載入網站的 js/（config.js 在載入時就讀示範模式的旗標，所以要先裝好） */
async function site(storage = {}, { google = null } = {}) {
  const ls = memoryStorage(storage);
  const uninstall = installStorage(ls);
  // 假的 Google 登入程式（GIS）：只要 initAuth 不去等真的 script
  const gis = { accounts: { oauth2: { initTokenClient: () => ({ requestAccessToken() {} }), hasGrantedAllScopes: () => true } } };
  globalThis.window.google = gis;
  globalThis.google = gis;
  if (google) globalThis.fetch = google.fetch;
  const dir = mkdtempSync(join(tmpdir(), 'bpack-site-'));
  cpSync(JS, dir, { recursive: true });
  const load = (f) => import(pathToFileURL(join(dir, f)).href);
  const db = await load('db.js');
  const config = await load('config.js');
  let sync = null;
  return {
    ls, db, config, load,
    async sync() {
      if (!sync) {
        (await load('cloud/sheets.js')).RETRY_DELAYS.fill(0);
        sync = await load('cloud/sync.js');
        await sync.auth.initAuth();
      }
      return sync;
    },
    done() {
      sync?.auth.invalidateToken();
      sync?.signOut(); // 清掉權杖到期的計時器（不然測試不會結束）
      uninstall();
      delete globalThis.google;
      delete globalThis.fetch;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const T0 = '2026-03-01T08:00:00.000Z';
const T1 = '2026-03-02T08:00:00.000Z';
const T2 = '2026-03-03T08:00:00.000Z';
// 舊版 store.js 存的紀錄（假資料）
const rec = (id, o = {}) => ({
  id, time: '2026-03-01T07:30', systolic: 121, diastolic: 79, pulse: 66, arm: 'left', tags: ['before_meds'], notes: '',
  created_at: T0, updated_at: T0, ...o,
});
const OLD_HEADER = ['id', 'time', 'systolic', 'diastolic', 'pulse', 'arm', 'tags', 'notes', 'created_at', 'updated_at'];
const toRow = (r) => [r.id, r.time, r.systolic, r.diastolic, r.pulse ?? '', r.arm, r.tags.join(';'), r.notes, r.created_at, r.updated_at];
const pick = (r) => ({ id: r.id, time: r.time, systolic: r.systolic, diastolic: r.diastolic, pulse: r.pulse, arm: r.arm, tags: r.tags, notes: r.notes, created_at: r.created_at, updated_at: r.updated_at });
const token = () => JSON.stringify({ token: 'fake-token', expiresAt: Date.now() + 3600_000 });

test('config：用舊版的儲存鍵（bp.*）、舊的紀錄鍵和待送佇列、舊的試算表標記與分頁 id', async () => {
  const s = await site();
  try {
    const c = s.config;
    assert.equal(s.db.PREFIX, 'bp');
    assert.deepEqual(c.LEGACY_KEYS, { records: 'bp.records' });
    assert.deepEqual(c.LEGACY_OUTBOX, { table: 'records', key: 'bp.outbox' });
    assert.deepEqual(c.APP_PROPERTY, { key: 'bpackLog', value: '1' });
    assert.equal(c.TABLES.records.sheetId, 0);
    assert.equal(c.TABLES.settings.sheetId, 1);
    assert.equal(c.TABLES.records.merge, 'fields');
    assert.deepEqual(Object.keys(c.TABLES.records.columns), OLD_HEADER); // 新建的試算表欄位順序跟舊版一樣
  } finally { s.done(); }
});

test('舊的 localStorage：bp.records 的紀錄原封不動搬過來，bp.outbox 待送的新增／修改／刪除都還在', async () => {
  const a = rec('a-0001');
  const b = rec('b-0002', { time: '2026-03-01T20:10', systolic: 138, diastolic: 88, pulse: null, arm: '', tags: ['after_meds', 'stress'], notes: '睡前量（假資料）' });
  const c = rec('c-0003', { time: '2026-03-02T07:05', notes: '改過的備註', updated_at: T1 });
  const outbox = [
    { type: 'upsert', record: b, isNew: true }, // 還沒送出的新紀錄
    { type: 'patch', id: 'c-0003', changes: { notes: '改過的備註', updated_at: T1 }, base: { notes: '', updated_at: T0 } },
    { type: 'delete', id: 'd-0004' }, // 刪掉、還沒同步的
  ];
  const prefs = { 'bp.meds': JSON.stringify({ on: true, name: '假藥名' }), 'bp.medsToday': '2026-03-02', 'bp.lang': 'en', 'bp.theme': 'dark', 'bp.fontSize': 'large', 'bp.ai': JSON.stringify({ preset: 'overview', days: 30, notes: true }) };
  const s = await site({ 'bp.records': JSON.stringify([a, b, c]), 'bp.outbox': JSON.stringify(outbox), ...prefs });
  try {
    s.db.load();
    const got = s.db.all('records').sort((x, y) => x.id.localeCompare(y.id));
    assert.deepEqual(got.map(pick), [a, b, c]);
    assert.equal(s.db.pendingCount(), 3);
    s.db.saveNow();
    assert.ok(s.ls.map.has('bp.t.records.v1'));
    assert.ok(!s.ls.map.has('bp.records') && !s.ls.map.has('bp.outbox')); // 搬好、存好才拿掉舊鍵
    for (const [k, v] of Object.entries(prefs)) assert.equal(s.ls.map.get(k), v, `${k} 不能被動到`);
    // 重新開網頁：讀新的鍵，內容一樣
    s.db.load();
    assert.deepEqual(s.db.all('records').sort((x, y) => x.id.localeCompare(y.id)).map(pick), [a, b, c]);
    assert.equal(s.db.pendingCount(), 3);
  } finally { s.done(); }
});

test('舊的試算表（使用者改過分頁名稱、加了自己的欄）：同步後不刪列、不重複、不另外建新的表，自己加的欄留著', async () => {
  const g = fakeGoogle({ email: 'tester@example.com' });
  const a = rec('a-0001');
  const b = rec('b-0002', { time: '2026-03-01T20:10', systolic: 134, diastolic: 86, tags: [] });
  const c = rec('c-0003', { time: '2026-03-02T07:05', tags: ['after_meds', 'poor_sleep'], notes: '頭有點暈（假資料）' });
  const header = [...OLD_HEADER, '我的備註'];
  const id = g.addFile({
    name: 'BPack 血壓紀錄', appProperties: { bpackLog: '1' },
    sheets: [
      { sheetId: 0, title: '我的血壓', rows: [header, [...toRow(a), '自己寫的'], toRow(b), toRow(c)] },
      { sheetId: 1, title: 'settings', rows: [['key', 'value'], ['schema_version', 1]] },
    ],
  });
  const fresh = rec('e-0005', { time: '2026-03-03T07:00', systolic: 126, diastolic: 81, created_at: T2, updated_at: T2 });
  const edited = { ...b, notes: '這台改的', updated_at: T2 };
  const s = await site({
    'bp.token': token(), 'bp.email': g.email, 'bp.sheetId': JSON.stringify(id), // 舊版的 sheetId 是 JSON 字串
    'bp.records': JSON.stringify([a, edited, c, fresh]),
    'bp.outbox': JSON.stringify([
      { type: 'upsert', record: fresh, isNew: true },
      { type: 'patch', id: 'b-0002', changes: { notes: '這台改的', updated_at: T2 }, base: { notes: '', updated_at: T0 } },
    ]),
  }, { google: g });
  try {
    const sync = await s.sync();
    s.db.load();
    await sync.syncNow();
    assert.equal(sync.state.status, 'synced');
    assert.equal(g.files.size, 1, '不能另外建一份試算表');
    assert.deepEqual(g.titles(id), { 0: '我的血壓', 1: 'settings' });
    const rows = g.tab(id, 0);
    assert.deepEqual(rows[0], header);
    const ids = rows.slice(1).map((r) => r[0]);
    assert.deepEqual([...ids].sort(), ['a-0001', 'b-0002', 'c-0003', 'e-0005']);
    assert.equal(new Set(ids).size, ids.length, '不能重複');
    const byId = Object.fromEntries(rows.slice(1).map((r) => [r[0], r]));
    assert.equal(byId['a-0001'][10], '自己寫的');
    assert.equal(byId['b-0002'][7], '這台改的');
    assert.equal(byId['c-0003'][6], 'after_meds;poor_sleep');
    assert.equal(byId['e-0005'][2], 126);
    assert.deepEqual(g.tab(id, 1), [['key', 'value'], ['schema_version', 1]]);
    assert.equal(s.ls.map.get('bp.sheetId'), id);
    // 再同步一次：什麼都不變
    const before = JSON.stringify(g.tab(id, 0));
    await sync.syncNow();
    assert.equal(JSON.stringify(g.tab(id, 0)), before);
    assert.equal(s.db.count('records'), 4);
  } finally { s.done(); }
});

test('新裝置登入：用 appProperties 找到舊版建的試算表，紀錄原樣讀回來（數字、多選、空白的心跳）', async () => {
  const g = fakeGoogle({ email: 'tester@example.com' });
  const a = rec('a-0001');
  const b = rec('b-0002', { pulse: null, arm: '', tags: ['after_exercise', 'unwell'], notes: 'a;b 有分號（假資料）' });
  const id = g.addFile({ appProperties: { bpackLog: '1' }, sheets: [
    { sheetId: 0, title: 'records', rows: [OLD_HEADER, toRow(a), toRow(b)] },
    { sheetId: 1, title: 'settings', rows: [['key', 'value'], ['schema_version', 1]] },
  ] });
  g.addFile({ name: '別的網站的表', appProperties: { headackLog: '1' }, sheets: [{ sheetId: 0, title: 'logs', rows: [['id']] }] });
  const s = await site({ 'bp.token': token(), 'bp.email': g.email }, { google: g });
  try {
    const sync = await s.sync();
    s.db.load();
    await sync.syncNow();
    assert.equal(sync.state.status, 'synced');
    assert.equal(s.ls.map.get('bp.sheetId'), id);
    const got = Object.fromEntries(s.db.all('records').map((r) => [r.id, pick(r)]));
    assert.deepEqual(got['a-0001'], a);
    assert.deepEqual(got['b-0002'], b);
    assert.deepEqual(g.tab(id, 0).length, 3);
  } finally { s.done(); }
});

test('刪除所有紀錄：試算表的列刪掉、分頁和使用者加的欄留著', async () => {
  const g = fakeGoogle();
  const a = rec('a-0001');
  const b = rec('b-0002', { time: '2026-03-02T07:00' });
  const id = g.addFile({ appProperties: { bpackLog: '1' }, sheets: [
    { sheetId: 0, title: 'records', rows: [[...OLD_HEADER, '自己的欄'], [...toRow(a), 'x'], toRow(b)] },
    { sheetId: 1, title: 'settings', rows: [['key', 'value'], ['schema_version', 1]] },
  ] });
  const s = await site({ 'bp.token': token(), 'bp.email': g.email, 'bp.sheetId': JSON.stringify(id), 'bp.records': JSON.stringify([a, b]) }, { google: g });
  try {
    const sync = await s.sync();
    s.db.load();
    await sync.syncNow();
    s.db.deleteAll();
    await sync.syncNow();
    assert.deepEqual(g.tab(id, 0), [[...OLD_HEADER, '自己的欄']]);
    assert.equal(s.db.count('records'), 0);
    assert.deepEqual(g.tab(id, 1), [['key', 'value'], ['schema_version', 1]]);
  } finally { s.done(); }
});

test('示範模式：資料在 bp.demo.*，不碰真的紀錄，也不能連 Google', async () => {
  const real = rec('real-0001');
  const demo = rec('demo-0001', { systolic: 150, diastolic: 95 });
  const s = await site({ 'bp.demoMode': '1', 'bp.records': JSON.stringify([real]), 'bp.demo.records': JSON.stringify([demo]), 'bp.email': 'tester@example.com' });
  try {
    assert.equal(s.config.DEMO, true);
    assert.equal(s.config.CLIENT_ID, '');
    assert.equal(s.db.PREFIX, 'bp.demo');
    s.db.load();
    assert.deepEqual(s.db.all('records').map(pick), [demo]);
    s.db.insert('records', rec('demo-0002'));
    s.db.saveNow();
    assert.equal(s.ls.map.get('bp.records'), JSON.stringify([real]), '真的紀錄不能被動到');
    assert.ok(![...s.ls.map.keys()].some((k) => k.startsWith('bp.t.')));
    const sync = await s.sync();
    assert.equal(sync.isConfigured(), false);
    assert.equal(sync.auth.getEmail(), null); // 示範模式看不到真的帳號
  } finally { s.done(); }
});

test('舊版匯出的備份檔（format: bpack）照樣能匯入；已經有的紀錄不會重複匯入', () => {
  const old = {
    format: 'bpack', version: 1, exported_at: '2026-03-03T09:00:00.000Z',
    records: [
      { time: '2026-03-01T07:30', systolic: 121, diastolic: 79, pulse: 66, arm: 'left', tags: ['before_meds'], notes: '' },
      { time: '2026-03-01T20:10', systolic: 138, diastolic: 88, pulse: null, arm: '', tags: ['after_meds', 'stress'], notes: '假資料' },
    ],
  };
  const { records, duplicates, errors } = parseImport(JSON.stringify(old, null, 2), []);
  assert.equal(errors.length, 0);
  assert.equal(duplicates, 0);
  assert.deepEqual(records.map((r) => [r.time, r.systolic, r.diastolic, r.pulse, r.arm, r.tags, r.notes]), [
    ['2026-03-01T07:30', 121, 79, 66, 'left', ['before_meds'], ''],
    ['2026-03-01T20:10', 138, 88, null, '', ['after_meds', 'stress'], '假資料'],
  ]);
  assert.ok(records.every((r) => typeof r.id === 'string' && r.id));
  // 同一個檔案再匯入一次：全部算重複
  const again = parseImport(JSON.stringify(old), records);
  assert.equal(again.records.length, 0);
  assert.equal(again.duplicates, 2);
  // 新版匯出的格式沒變：匯出再匯入一樣
  const exported = buildExport(records.map((r) => ({ ...r, created_at: T0, updated_at: T0 })));
  assert.equal(exported.format, 'bpack');
  assert.equal(parseImport(JSON.stringify(exported), []).records.length, 2);
});
