const assert = require('node:assert/strict');
const test = require('node:test');
const { messages, resolveLocale, translate } = require('../src/i18n');
const { menuTemplate } = require('../src/menu');

test('maps system languages to supported locales and falls back to English', () => {
  for (const locale of ['zh-CN', 'zh-Hans', 'zh-Hans-TW', 'zh_SG']) assert.equal(resolveLocale(locale), 'zh-CN');
  for (const locale of ['zh-TW', 'zh-Hant', 'zh-Hant-CN', 'zh-HK', 'zh_MO']) assert.equal(resolveLocale(locale), 'zh-TW');
  for (const locale of ['en-US', 'en-GB', 'fr-FR', '', undefined]) assert.equal(resolveLocale(locale), 'en-US');
});

test('all translations have matching keys and interpolation parameters', () => {
  const reference = messages['en-US'];
  for (const locale of ['zh-CN', 'zh-TW', 'en-US']) {
    assert.deepEqual(Object.keys(messages[locale]).sort(), Object.keys(reference).sort());
    for (const key of Object.keys(reference)) {
      const placeholders = (value) => [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
      assert.deepEqual(placeholders(messages[locale][key]), placeholders(reference[key]), `${locale}: ${key}`);
    }
  }
  assert.equal(translate('zh-TW', 'started', { name: 'dev' }), 'dev 已啟動。');
  assert.equal(translate('en-US', 'runningCount', { count: 2 }), 'Running instances: 2');
  assert.throws(() => translate('en-US', 'started'), /Missing translation parameter/);
});

test('native menus use the selected language and keep standard roles', () => {
  const mac = menuTemplate('zh-TW', 'darwin');
  assert.equal(mac[1].label, '檔案');
  assert.ok(mac[0].submenu.some((item) => item.role === 'quit'));
  const linux = menuTemplate('en-US', 'linux');
  assert.equal(linux[0].label, 'File');
  assert.ok(linux[1].submenu.some((item) => item.role === 'copy'));
});
