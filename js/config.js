// BPack 的設定（reze-helper 的共用檔 db.js、cloud/*、ui.js 讀這裡）。網站自己的檔案。

import * as i18n from './i18n.js';

// 示範模式：用另一組儲存鍵（bp.demo.*），跟真實紀錄完全分開，也不連 Google（CLIENT_ID 空的）。切換時重新載入頁面
export const DEMO_FLAG = 'bp.demoMode';
let demo = false;
try { demo = globalThis.localStorage?.getItem(DEMO_FLAG) === '1'; } catch { /* 無痕模式 */ }
export const DEMO = demo;

// 專案代號（ui.js 的 local 用）。localStorage 的資料鍵用下面的 STORAGE_PREFIX（舊版就是 bp.）
export const APP_ID = 'bpack';
export const APP_NAME = 'BPack';
// 新建試算表的檔名：依當下介面語言
export const SPREADSHEET_TITLE = () => i18n.t('app.sheetTitle');

// 共用檔（ui.js、fontsize.js、install.js、db.js、cloud/*）的字跟著網站的語言走（reze-helper 的 docs/i18n.md）。
// 翻譯放在 locales 的 reze.<key>；中文介面用共用檔自己的中文，其他語言缺的 key（i18n.t 回傳 key 本身）也用中文
// 同步狀態有幾個用 BPack 自己的字（每種語言都換）：「只存在這台裝置」、可以點的「重新連線」
const OWN_KEYS = { 'sync.st.local': 'sync.st.local', 'sync.st.idle': 'sync.st.local', 'sync.st.expired': 'auth.reconnect' };
export const t = (key, vars) => {
  if (key === 'locale') return i18n.getLang();
  if (OWN_KEYS[key]) return i18n.t(OWN_KEYS[key], vars);
  if (i18n.getLang().startsWith('zh')) return undefined;
  const k = `reze.${key}`;
  const s = i18n.t(k, vars);
  return s === k ? undefined : s;
};
// 給各地的人用：語言、時區用使用者 Google 帳號的預設
export const SPREADSHEET_LOCALE = null;
export const SPREADSHEET_TIME_ZONE = null;

// Google Cloud Console → API 和服務 → 憑證 → OAuth 2.0 用戶端 ID（網頁應用程式）。
// 用戶端 ID 本來就會公開在前端，不是機密；真正的保護是「已授權的 JavaScript 來源」。
// BPack 有自己的 Cloud 專案（不跟 Headack 共用）：同意畫面的名稱才會正確，drive.file 也各自只看得到自己建的試算表。
// 示範模式不連 Google：示範資料不可能被同步到真的試算表。
export const CLIENT_ID = demo ? '' : '93972358096-sljsstiskvuv71bthre0ifh3u7ee5ofr.apps.googleusercontent.com';

// drive.file：只能存取本網站建立或使用者選取的檔案（非敏感權限）
// openid email：顯示目前登入的帳號（多帳號使用者要知道資料存在哪個帳號），續期時當 login_hint
export const SCOPES = 'https://www.googleapis.com/auth/drive.file openid email';

// 固定一份試算表（網站自己建、自己找回）
export const SHEET_MODE = 'own';
export const PICKER_API_KEY = '';
export const LOG_TABS = [];

// 標記在試算表的 Drive appProperties 上，用來找回網站建立的那份檔案（舊版就是這個，不能改）
export const APP_PROPERTY = { key: 'bpackLog', value: '1' };

// ---------------------------------------------------------------- 資料
// localStorage：bear1110.github.io 底下的網站共用同一個 localStorage，用 bp. 跟 Headack（hl.）分開。
// 資料表 bp.t.records.v1、待同步 bp.pending.v1、登入 bp.token／bp.email、試算表 bp.sheetId（舊版存成 JSON 字串，共用檔讀得懂）。
// 網站自己的偏好（bp.theme、bp.fontSize、bp.lang、bp.meds…）照舊，見 js/prefs.js。
export const STORAGE_PREFIX = demo ? 'bp.demo' : 'bp';
// 舊版（store.js）把紀錄存成一個 JSON 陣列、待送佇列另一個鍵：第一次打開時搬過來（寫成功才刪舊的）
export const LEGACY_KEYS = { records: `${STORAGE_PREFIX}.records` };
export const LEGACY_OUTBOX = { table: 'records', key: `${STORAGE_PREFIX}.outbox` };

// 試算表：records 是第一個分頁（sheetId 0），settings 是 sheetId 1（舊版建表時就是這樣）。
// 欄位依標題名稱對應，使用者搬動欄位、自己加欄位都沒關係。時間存本地時間字串 YYYY-MM-DDTHH:mm；多選用「;」隔開的代碼。
// 兩台同時改同一筆：逐格合併（只寫這台改了的那幾格；同一格兩邊都改了，updated_at 比較新的為準），跟舊版一樣。
export const TABLES = {
  records: {
    synced: true, sheetId: 0, updatedAt: 'updated_at', merge: 'fields',
    columns: {
      id: 'text', // UUID
      time: 'text', // 量測時間
      systolic: 'nreal', // 收縮壓 mmHg
      diastolic: 'nreal', // 舒張壓 mmHg
      pulse: 'nreal', // 心跳 bpm（可以空白）
      arm: 'text', // left / right / 空白
      tags: 'list', // 情境代碼（js/schema.js 的 OPTIONS.tags）
      notes: 'text',
      created_at: 'text',
      updated_at: 'text',
    },
    defaults: {},
  },
  settings: {
    synced: true, sheetId: 1, key: 'key',
    columns: { key: 'text', value: 'text' }, // 舊版的 settings 分頁沒有 id 欄
    defaults: {},
  },
};
export const RETIRED_SHEET_IDS = [];
export const SETTING_DEFAULTS = {};
export const LISTS = {};

// 只有 BPack 用的圖示（跟 ui.js 的共用圖示合併）：24×24、stroke
export const ICONS = {
  log: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  stats: '<path d="M3 20h18M6.5 20v-8M12 20V5M17.5 20v-5"/>',
  settings: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  demo: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5z"/>',
  language: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/>',
  'add-box': '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/>',
  github: '<path fill="currentColor" stroke="none" d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.19-3.08-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.83 1.19 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/>',
  theme: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/>',
  pill: '<rect x="2.5" y="7" width="19" height="10" rx="5"/><path d="M12 7v10"/>',
  heart: '<path d="M12 20s-7-4.4-9-9a4.6 4.6 0 0 1 9-2 4.6 4.6 0 0 1 9 2c-2 4.6-9 9-9 9z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
};
