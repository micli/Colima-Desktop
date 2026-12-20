import assert from 'node:assert/strict';
import test from 'node:test';
import { messages, resolveLocale, translate } from '../src/i18n';
import { menuTemplate } from '../src/menu';

test('maps system languages to supported locales and falls back to English', () => {
  for (const locale of ['zh-CN', 'zh-Hans', 'zh-Hans-TW', 'zh_SG']) assert.equal(resolveLocale(locale), 'zh-CN');
  for (const locale of ['zh-TW', 'zh-Hant', 'zh-Hant-CN', 'zh-HK', 'zh_MO']) assert.equal(resolveLocale(locale), 'zh-TW');
  for (const locale of ['en-US', 'en-GB', 'fr-FR', '', undefined]) assert.equal(resolveLocale(locale), 'en-US');
});

test('all translations have matching keys and interpolation parameters', () => {
  const reference = messages['en-US'];
  const expected = new Map(Object.entries(reference));
  for (const locale of ['zh-CN', 'zh-TW', 'en-US'] as const) {
    assert.deepEqual(Object.keys(messages[locale]).sort(), Object.keys(reference).sort());
    for (const [key, value] of Object.entries(messages[locale])) {
      const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
      const original = expected.get(key);
      if (original === undefined) throw new Error(`Missing reference translation: ${key}`);
      assert.deepEqual(placeholders(value), placeholders(original), `${locale}: ${key}`);
    }
  }
  assert.equal(translate('zh-TW', 'started', { name: 'dev' }), 'dev 已啟動。');
  assert.equal(translate('en-US', 'runningCount', { count: 2 }), 'Running instances: 2');
  assert.throws(() => translate('en-US', 'started'), /Missing translation parameter/);
});

test('native menus use the selected language and keep standard roles', () => {
  const mac = menuTemplate('zh-TW', 'darwin');
  assert.equal(mac[1]?.label, '檔案');
  const macSubmenu = mac[0]?.submenu;
  assert.ok(Array.isArray(macSubmenu) && macSubmenu.some((item) => item.role === 'quit'));
  const linux = menuTemplate('en-US', 'linux');
  assert.equal(linux[0]?.label, 'File');
  const linuxSubmenu = linux[1]?.submenu;
  assert.ok(Array.isArray(linuxSubmenu) && linuxSubmenu.some((item) => item.role === 'copy'));
});
