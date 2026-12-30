-- 个人 Webhook 推送通道已于 2026-12-30 移除：先删掉已有的 webhook 行，
-- 再重建表把 channel CHECK 从 ('bark', 'notifyme', 'ntfy', 'webhook', 'telegram')
-- 收窄为 ('bark', 'notifyme', 'ntfy', 'telegram')。CHECK 约束无法 ALTER，只能重建表；
-- 删除必须在重建的 INSERT ... SELECT 之前，否则 webhook 行会被抄过去撞上新的 CHECK。
-- 规划器说明：CHECK 的变化没有对应的结构产物（表和列在新旧库都存在），
-- 因此本迁移登记一个永不存在的标记产物
-- column:user_notification_channels.webhook_channel_removed_marker，
-- 让规划器在未登记时执行本迁移；执行后由 ledger 登记，之后跳过。
-- 新库 schema 已无 webhook，重建空表是无害的空操作；旧库重建时保留其余通道的全部行。
PRAGMA foreign_keys = OFF;

DELETE FROM user_notification_channels WHERE channel = 'webhook';

CREATE TABLE user_notification_channels_new (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('bark', 'notifyme', 'ntfy', 'telegram')),
  status INTEGER NOT NULL DEFAULT 1 CHECK (status IN (0, 1)),
  config TEXT NOT NULL DEFAULT '{}',
  last_notified_at TEXT NOT NULL DEFAULT '1970-01-01 00:00:00',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, channel)
);

INSERT INTO user_notification_channels_new
  (user_id, channel, status, config, last_notified_at, created_at, updated_at)
SELECT user_id, channel, status, config, last_notified_at, created_at, updated_at
FROM user_notification_channels;

DROP TABLE user_notification_channels;
ALTER TABLE user_notification_channels_new RENAME TO user_notification_channels;

PRAGMA foreign_keys = ON;
