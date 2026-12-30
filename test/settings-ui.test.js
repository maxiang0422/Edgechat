import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import enUS from '../frontend/src/locales/en-US.js';
import zhCN from '../frontend/src/locales/zh-CN.js';
import zhTW from '../frontend/src/locales/zh-TW.js';

const readFrontend = (path) =>
  readFileSync(new URL(`../frontend/src/${path}`, import.meta.url), 'utf8');

test('个人设置页不再挂载 Telegram 通知组件，推送通知由 NotificationChannelsSettings 维护', () => {
  const page = readFrontend('pages/SettingsPage.vue');

  assert.match(page, /import NotificationChannelsSettings from/);
  assert.match(page, /<NotificationChannelsSettings class="settings-section" \/>/);
  assert.doesNotMatch(page, /TelegramNotificationSettings/);
  assert.doesNotMatch(page, /telegramNotifications|createTelegramNotificationLink/);
});

test('个人推送通知包含 Telegram 通道：Bot Token + Chat ID + 设置提示', () => {
  const component = readFrontend('components/settings/NotificationChannelsSettings.vue');

  assert.match(component, /'bark', 'notifyme', 'ntfy', 'telegram'/);
  assert.doesNotMatch(component, /webhook/);
  assert.doesNotMatch(component, /notifyWebhookHint|notifyUrl|notifySecret|notifyRetry/);
  assert.match(component, /telegram: 'Telegram'/);
  assert.match(component, /configOf\('telegram'\)\.botToken/);
  assert.match(component, /configOf\('telegram'\)\.chatId/);
  assert.match(component, /t\('settings\.notifyTelegramBotToken'\)/);
  assert.match(component, /t\('settings\.notifyTelegramChatId'\)/);
  assert.match(component, /t\('settings\.notifyTelegramHint'\)/);
  // 测试发送复用每通道的测试接口，不另起接口。
  assert.match(component, /testChannel\(name\)/);
  assert.match(component, /api\.testUserNotification/);
});

test('个人 Telegram 推送的设置提示文案在三种语言中完整', () => {
  for (const locale of [zhCN, zhTW, enUS]) {
    for (const key of [
      'settings.notifyTelegramBotToken',
      'settings.notifyTelegramChatId',
      'settings.notifyTelegramHint'
    ]) {
      assert.ok(locale[key], key);
    }
    assert.match(locale['settings.notifyTelegramHint'], /@BotFather/);
    assert.match(locale['settings.notifyTelegramHint'], /@userinfobot/);
  }

  assert.equal(zhCN['settings.notifyTelegramBotToken'], 'Bot Token');
  assert.equal(zhTW['settings.notifyTelegramBotToken'], 'Bot Token');
  assert.equal(enUS['settings.notifyTelegramBotToken'], 'Bot token');
});

test('管理员 Bot 的个人 Telegram 通知文案已下线', () => {
  for (const locale of [zhCN, zhTW, enUS]) {
    for (const key of Object.keys(locale)) {
      assert.doesNotMatch(key, /^settings\.telegram/, key);
    }
  }
  assert.doesNotMatch(readFrontend('api.js'), /telegramNotifications|createTelegramNotificationLink|updateTelegramNotifications|disconnectTelegramNotifications/);
});

test('管理员推送通知页有发全文开关，文案在三种语言中完整', () => {
  const panel = readFrontend('components/admin/NotificationServersPanel.vue');
  assert.match(panel, /fullText: false/);
  assert.match(panel, /v-model="servers\.fullText"/);
  assert.match(panel, /t\('telegram\.notificationFullText'\)/);
  assert.match(panel, /t\('telegram\.notificationFullTextHint'\)/);
  for (const locale of [zhCN, zhTW, enUS]) {
    assert.ok(locale['telegram.notificationFullText'], 'telegram.notificationFullText');
    assert.match(locale['telegram.notificationFullTextHint'], /8/);
  }
  assert.equal(zhCN['telegram.notificationFullText'], '推送通知发全文');
  assert.equal(enUS['telegram.notificationFullText'], 'Send full text in push notifications');
});
