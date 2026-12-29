<script setup lang="ts">
import {
  Bell,
  LoaderCircle,
  Save,
  Send
} from '@lucide/vue';
import { computed, onMounted, ref } from 'vue';
import api from '../../api.js';
import { useI18n } from '../../i18n.js';
import { isDemoMode } from '../../runtime.js';
import UiButton from '../ui/Button.vue';

// Bark 声音列表：前端静态常量，照抄 web-push-worker.js 的 BARK_SOUNDS（实际 32 个）。
const BARK_SOUNDS = [
  'silence', 'alarm', 'anticipate', 'bell', 'birdsong', 'bloom', 'calypso',
  'chime', 'choo', 'descent', 'electronic', 'fanfare', 'glass', 'gotosleep',
  'healthnotification', 'horn', 'ladder', 'mailsent', 'minuet',
  'multiwayinvitation', 'newmail', 'newsflash', 'noir', 'paymentsuccess',
  'shake', 'sherwoodforest', 'spell', 'suspense', 'telegraph', 'tiptoes',
  'typewriters', 'update'
];
const NTFY_PRIORITIES = ['min', 'low', 'default', 'high', 'urgent'];

type ChannelConfig = Record<string, string | number>;
type ChannelState = { channel: string; status: number; config: ChannelConfig };

const { t } = useI18n();
const channels = ref<ChannelState[]>([]);
const loading = ref(true);
const saving = ref(false);
const testingChannel = ref('');
const notice = ref('');
const noticeTone = ref<'info' | 'error'>('info');

const channelNames: Record<string, string> = {
  bark: 'Bark',
  notifyme: 'NotifyMe',
  ntfy: 'ntfy',
  webhook: 'Webhook',
  telegram: 'Telegram'
};

function channelOf(name: string): ChannelState | undefined {
  return channels.value.find((channel) => channel.channel === name);
}

function configOf(name: string): ChannelConfig {
  return channelOf(name)?.config ?? {};
}

function isEnabled(name: string): boolean {
  return channelOf(name)?.status === 1;
}

function setEnabled(name: string, enabled: boolean) {
  const channel = channelOf(name);
  if (channel) channel.status = enabled ? 1 : 0;
}

function setNotice(message = '', tone: 'info' | 'error' = 'info') {
  notice.value = message;
  noticeTone.value = tone;
}

async function loadNotifications() {
  try {
    const payload = await api.userNotifications();
    channels.value = payload.channels || [];
  } catch (currentError) {
    setNotice(currentError instanceof Error ? currentError.message : String(currentError), 'error');
  } finally {
    loading.value = false;
  }
}

async function saveNotifications() {
  if (saving.value) return;
  setNotice();
  saving.value = true;
  try {
    const payload = await api.updateUserNotifications({ channels: channels.value });
    channels.value = payload.channels || [];
    setNotice(t('settings.notifySaved'));
  } catch (currentError) {
    setNotice(currentError instanceof Error ? currentError.message : String(currentError), 'error');
  } finally {
    saving.value = false;
  }
}

async function testChannel(name: string) {
  if (testingChannel.value) return;
  setNotice();
  testingChannel.value = name;
  try {
    const channel = channelOf(name);
    const result = await api.testUserNotification({ channel: name, config: channel?.config ?? {} });
    if (result.ok) {
      setNotice(t('settings.notifyTestSent'));
    } else {
      setNotice(result.error || t('settings.notifyTestFailed'), 'error');
    }
  } catch (currentError) {
    setNotice(currentError instanceof Error ? currentError.message : String(currentError), 'error');
  } finally {
    testingChannel.value = '';
  }
}

onMounted(() => {
  if (isDemoMode) {
    loading.value = false;
    return;
  }
  void loadNotifications();
});
</script>

<template>
  <section class="notify-settings">
    <header class="notify-heading">
      <div class="notify-heading__title">
        <span class="notify-heading__icon" aria-hidden="true"><Bell :size="17" /></span>
        <h2>{{ t('settings.notifyTitle') }}</h2>
      </div>
    </header>

    <p class="notify-description">{{ t('settings.notifyDescription') }}</p>

    <div v-if="loading" class="notify-loading" role="status">
      <LoaderCircle :size="18" aria-hidden="true" />
      <span>{{ t('settings.notifyLoading') }}</span>
    </div>

    <p v-else-if="isDemoMode" class="notify-unavailable">
      {{ t('settings.notifyDemo') }}
    </p>

    <template v-else>
      <div v-for="name in ['bark', 'notifyme', 'ntfy', 'webhook', 'telegram']" :key="name" class="notify-channel">
        <div class="notify-channel__head">
          <strong>{{ channelNames[name] }}</strong>
          <label class="notify-switch">
            <input
              type="checkbox"
              :checked="isEnabled(name)"
              :disabled="saving"
              @change="setEnabled(name, ($event.target as HTMLInputElement).checked)"
            />
            <span aria-hidden="true"></span>
            <span class="notify-switch__label">{{ isEnabled(name) ? t('common.enabled') : t('common.disabled') }}</span>
          </label>
        </div>

        <div v-if="isEnabled(name)" class="notify-fields">
          <template v-if="name === 'bark'">
            <label class="notify-field">
              <span>{{ t('settings.notifyKey') }}</span>
              <input v-model.trim="configOf('bark').key" type="password" autocomplete="off" />
            </label>
            <label class="notify-field">
              <span>{{ t('settings.notifyEncryptKey') }}</span>
              <input v-model.trim="configOf('bark').encryptKey" type="password" autocomplete="off" />
            </label>
            <p class="notify-hint">{{ t('settings.notifyEncryptHint') }}</p>
            <label class="notify-field">
              <span>{{ t('settings.notifySound') }}</span>
              <select v-model="configOf('bark').sound">
                <option v-for="sound in BARK_SOUNDS" :key="sound" :value="sound">{{ sound }}</option>
              </select>
            </label>
          </template>

          <template v-else-if="name === 'notifyme'">
            <label class="notify-field">
              <span>{{ t('settings.notifyServer') }}</span>
              <input v-model.trim="configOf('notifyme').server" type="url" autocomplete="off" placeholder="https://notifyme-server.wzn556.top" />
            </label>
            <p class="notify-hint">{{ t('settings.notifyServerHint') }}</p>
            <label class="notify-field">
              <span>{{ t('settings.notifyUuid') }}</span>
              <input v-model.trim="configOf('notifyme').uuid" type="password" autocomplete="off" />
            </label>
            <label class="notify-field">
              <span>{{ t('settings.notifyGroup') }}</span>
              <input v-model.trim="configOf('notifyme').group" type="text" autocomplete="off" />
            </label>
            <label class="notify-field">
              <span>{{ t('settings.notifyEncryptKey') }}</span>
              <input v-model.trim="configOf('notifyme').encryptKey" type="password" autocomplete="off" />
            </label>
            <p class="notify-hint">{{ t('settings.notifyEncryptHint') }}</p>
          </template>

          <template v-else-if="name === 'ntfy'">
            <label class="notify-field">
              <span>{{ t('settings.notifyServer') }}</span>
              <input v-model.trim="configOf('ntfy').server" type="url" autocomplete="off" placeholder="https://ntfy.sh" />
            </label>
            <p class="notify-hint">{{ t('settings.notifyServerHint') }}</p>
            <label class="notify-field">
              <span>{{ t('settings.notifyTopic') }}</span>
              <input v-model.trim="configOf('ntfy').topic" type="text" autocomplete="off" />
            </label>
            <label class="notify-field">
              <span>{{ t('settings.notifyToken') }}</span>
              <input v-model.trim="configOf('ntfy').token" type="password" autocomplete="off" />
            </label>
            <label class="notify-field">
              <span>{{ t('settings.notifyPriority') }}</span>
              <select v-model="configOf('ntfy').priority">
                <option v-for="priority in NTFY_PRIORITIES" :key="priority" :value="priority">{{ priority }}</option>
              </select>
            </label>
            <p class="notify-hint">{{ t('settings.notifyNtfyNoEncryption') }}</p>
          </template>

          <template v-else-if="name === 'webhook'">
            <label class="notify-field">
              <span>{{ t('settings.notifyUrl') }}</span>
              <input v-model.trim="configOf('webhook').url" type="url" autocomplete="off" placeholder="https://example.com/skychat-hook" />
            </label>
            <label class="notify-field">
              <span>{{ t('settings.notifySecret') }}</span>
              <input v-model.trim="configOf('webhook').secret" type="password" autocomplete="off" />
            </label>
            <label class="notify-field">
              <span>{{ t('settings.notifyRetry') }}</span>
              <select v-model.number="configOf('webhook').retry">
                <option v-for="count in [0, 1, 2, 3, 4, 5]" :key="count" :value="count">{{ count }}</option>
              </select>
            </label>
            <p class="notify-hint">{{ t('settings.notifyWebhookHint') }}</p>
          </template>

          <template v-else-if="name === 'telegram'">
            <label class="notify-field">
              <span>{{ t('settings.notifyTelegramBotToken') }}</span>
              <input v-model.trim="configOf('telegram').botToken" type="password" autocomplete="off" placeholder="123456789:AA..." />
            </label>
            <label class="notify-field">
              <span>{{ t('settings.notifyTelegramChatId') }}</span>
              <input v-model.trim="configOf('telegram').chatId" type="text" inputmode="numeric" autocomplete="off" placeholder="123456789" />
            </label>
            <p class="notify-hint">{{ t('settings.notifyTelegramHint') }}</p>
          </template>

          <div class="notify-actions">
            <UiButton size="sm" variant="secondary" :disabled="Boolean(testingChannel) || saving" @click="testChannel(name)">
              <Send :size="16" aria-hidden="true" />
              {{ testingChannel === name ? t('settings.notifyTesting') : t('settings.notifyTest') }}
            </UiButton>
          </div>
        </div>
      </div>

      <div class="notify-actions">
        <UiButton size="sm" :disabled="saving" @click="saveNotifications">
          <Save :size="16" aria-hidden="true" />
          {{ saving ? t('common.saving') : t('common.save') }}
        </UiButton>
      </div>
    </template>

    <p
      v-if="notice"
      class="notify-notice"
      :class="`notify-notice--${noticeTone}`"
      :role="noticeTone === 'error' ? 'alert' : 'status'"
    >
      {{ notice }}
    </p>
  </section>
</template>

<style scoped>
.notify-settings {
  min-width: 0;
}

.notify-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgba(91, 141, 191, 0.08);
}

.notify-heading__title {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 9px;
}

.notify-heading__title h2 {
  margin: 0;
  color: #2c4a6e;
  font-size: 14px;
  font-weight: 700;
}

.notify-heading__icon {
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  background: rgba(34, 158, 217, 0.11);
  color: #1679a8;
}

.notify-description,
.notify-unavailable,
.notify-notice,
.notify-hint {
  margin: 0;
  color: #6b7c93;
  font-size: 13px;
  line-height: 1.6;
}

.notify-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin: 0;
  color: #52708f;
  font-size: 13px;
  font-weight: 600;
}

.notify-loading svg {
  animation: notifySpin 1s linear infinite;
}

.notify-channel {
  padding: 12px 0;
  border-bottom: 1px solid rgba(91, 141, 191, 0.08);
}

.notify-channel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: #2c4a6e;
  font-size: 13px;
}

.notify-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.notify-switch input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}

.notify-switch > span[aria-hidden="true"] {
  position: relative;
  width: 38px;
  height: 22px;
  border: 1px solid rgba(91, 141, 191, 0.2);
  border-radius: 999px;
  background: rgba(107, 124, 147, 0.16);
  transition: background-color 160ms ease, border-color 160ms ease;
}

.notify-switch > span[aria-hidden="true"]::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 4px rgba(44, 74, 110, 0.22);
  transition: transform 160ms ease;
}

.notify-switch input:checked + span[aria-hidden="true"] {
  border-color: rgba(34, 158, 217, 0.72);
  background: #229ed9;
}

.notify-switch input:checked + span[aria-hidden="true"]::after {
  transform: translateX(16px);
}

.notify-switch input:focus-visible + span[aria-hidden="true"] {
  outline: 3px solid rgba(34, 158, 217, 0.2);
  outline-offset: 2px;
}

.notify-switch input:disabled + span[aria-hidden="true"] {
  cursor: not-allowed;
  opacity: 0.55;
}

.notify-switch__label {
  color: #52708f;
  font-size: 12px;
  font-weight: 600;
}

.notify-fields {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
}

.notify-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: #2c4a6e;
  font-size: 13px;
  font-weight: 600;
}

.notify-field input,
.notify-field select {
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid rgba(91, 141, 191, 0.25);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.7);
  color: #2c4a6e;
  font-size: 13px;
}

.notify-field input:focus-visible,
.notify-field select:focus-visible {
  outline: 3px solid rgba(34, 158, 217, 0.2);
  outline-offset: 1px;
}

.notify-hint {
  font-size: 12px;
}

.notify-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 12px;
}

.notify-notice {
  padding-top: 10px;
  border-top: 1px solid rgba(91, 141, 191, 0.08);
}

.notify-notice--info {
  color: #52708f;
}

.notify-notice--error {
  color: #a13f4d;
}

.notify-spin {
  animation: notifySpin 1s linear infinite;
}

@keyframes notifySpin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .notify-loading svg,
  .notify-spin {
    animation: none;
  }
}
</style>
