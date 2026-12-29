<script setup>
import NotificationServersPanel from '../components/admin/NotificationServersPanel.vue';
import { t } from '../i18n.js';
</script>

<template>
  <div class="admin-section admin-telegram-page">
    <header class="admin-section__header">
      <div class="admin-section__heading">
        <h2>{{ t('admin.nav.notifications') }}</h2>
        <p>{{ t('admin.nav.notificationsDescription') }}</p>
      </div>
    </header>

    <div class="admin-section__body">
      <NotificationServersPanel />
    </div>
  </div>
</template>

<style scoped src="../styles/admin/telegram.css"></style>
