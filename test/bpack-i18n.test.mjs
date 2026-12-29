// 共用檔（ui.js、fontsize.js、install.js、db.js、cloud/*）的字在 js/strings.js 的 STRINGS 裡，預設中文；
// BPack 的 config.js 用 t 把它們換成目前語言的 reze.<key>（reze-helper docs/i18n.md）。
// 範本以後加字時這裡會擋下來：BPack 支援的每個非中文語言都要有翻譯，不然英文介面會冒出中文。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS } from '../js/strings.js';
import { LANGS } from '../js/i18n.js';

const keys = Object.keys(STRINGS).filter((k) => k !== 'locale');

for (const lang of Object.keys(LANGS).filter((l) => !l.startsWith('zh'))) {
  test(`範本 STRINGS 的每個 key 在 ${lang} 都有翻譯（reze.<key>）`, async () => {
    const messages = (await import(`../js/locales/${lang}.js`)).default;
    const missing = keys.filter((k) => typeof messages[`reze.${k}`] !== 'string' || !messages[`reze.${k}`].trim());
    assert.deepEqual(missing, [], `js/locales/${lang}.js 缺：${missing.map((k) => `reze.${k}`).join(', ')}`);
    // {name} 變數要原樣保留，不然 tr() 帶不進去
    for (const k of keys) {
      const vars = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
      assert.equal(vars(messages[`reze.${k}`]), vars(STRINGS[k]), `reze.${k} 的 {變數} 跟範本不一樣`);
    }
  });
}

test('config.t：英文回英文、中文交給範本預設（回 undefined）、locale 回目前語言', async () => {
  const i18n = await import('../js/i18n.js');
  const { t } = await import('../js/config.js');
  assert.equal(i18n.getLang(), 'en'); // 還沒 initI18n 前是英文
  for (const k of keys) assert.ok(typeof t(k) === 'string' && t(k) !== `reze.${k}`, `英文缺 ${k}`);
  assert.equal(t('locale'), 'en');
});
