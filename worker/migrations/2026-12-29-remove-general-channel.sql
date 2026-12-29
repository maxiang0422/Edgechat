-- general 系统群机制已于 2026-12-29 移除：已有 general 频道连同全部历史消息
-- 一并删除，不保留为普通群。
-- 双路径设计：迁移清单里的本迁移对仍带 general 触发器的旧库会被规划器判定为
-- 基线而跳过执行，真正清理走修复 worker/repairs/2026-12-29-remove-general-triggers.sql
-- （按触发器存在与否触发）；触发器已被清掉、但 general 频道还在的库（例如曾经手动
-- 清过触发器），以及全新安装的库，走本迁移执行同样的删除（新库无匹配行，是空操作）。
-- 两份文件里的删除语句保持一致，任一路径都能把 general 删干净。
-- 注意：以下目标只匹配系统 general（public / private），升级时刻名字为 general
-- 的频道只有系统群一个——旧版 API 禁止创建名为 general 的群。
-- 先删触发器：prevent_general_member_removal 会拦截 general 的成员删除。
DROP TRIGGER IF EXISTS add_new_user_to_general;
DROP TRIGGER IF EXISTS prevent_general_member_removal;
DROP TRIGGER IF EXISTS protect_general_channel;

-- 附件与频道头像先排入 R2 待删队列（与 channel-deletion.ts 的 hardDeleteChannels
-- 一致），再删消息；R2 对象由已有队列 GC 分批清理，uploaded_files 的孤儿行
-- 同样走已有 GC（7 天宽限），这里不直接删。
INSERT OR IGNORE INTO pending_r2_delete (object_key)
SELECT attachment_key FROM messages
WHERE channel_id IN (SELECT id FROM channels WHERE name = 'general' AND kind IN ('public', 'private'))
  AND attachment_key IS NOT NULL AND attachment_key != ''
UNION
SELECT avatar_key FROM channels
WHERE name = 'general' AND kind IN ('public', 'private')
  AND avatar_key IS NOT NULL AND avatar_key != '';

-- telegram_notification_outbox 的 channel_id / message_id 没有外键，须显式清掉，
-- 否则留下指向已删消息的孤儿行；instance_bindings 与 realtime_tickets 的
-- channel / room 引用同样没有外键，一并清掉（桥接 outbox / receipts 随绑定级联，
-- 过期票据本身也已失效）。
-- 注意：Telegram 互通移除后，全新安装的库没有 telegram_notification_outbox
-- 表（schema.sql 已不再建它），直接 DELETE 会在 prepare 时报错导致整个
-- 迁移计划失败；先 CREATE TABLE IF NOT EXISTS 建一张空表兜底（旧库是 no-op），
-- 删完后由 2026-12-29-remove-telegram-interop 再 DROP TABLE IF EXISTS 删掉。
CREATE TABLE IF NOT EXISTS telegram_notification_outbox (
  channel_id INTEGER,
  message_id INTEGER
);
DELETE FROM telegram_notification_outbox
WHERE channel_id IN (SELECT id FROM channels WHERE name = 'general' AND kind IN ('public', 'private'));
DELETE FROM instance_bindings
WHERE channel_id IN (SELECT id FROM channels WHERE name = 'general' AND kind IN ('public', 'private'));
DELETE FROM realtime_tickets
WHERE room_kind IN ('public', 'private')
  AND room_id IN (SELECT id FROM channels WHERE name = 'general' AND kind IN ('public', 'private'));

-- 消息先删：message_events / channel_pins / telegram_mappings / telegram_dm_prompts
-- 随频道或消息级联；message_reads 没有级联外键，须显式删；频道行最后删
-- （messages / channel_members / message_reads 的 channel_id 外键无级联，
-- 必须先删干净才能删频道行）。
DELETE FROM messages
WHERE channel_id IN (SELECT id FROM channels WHERE name = 'general' AND kind IN ('public', 'private'));
DELETE FROM channel_members
WHERE channel_id IN (SELECT id FROM channels WHERE name = 'general' AND kind IN ('public', 'private'));
DELETE FROM message_reads
WHERE channel_id IN (SELECT id FROM channels WHERE name = 'general' AND kind IN ('public', 'private'));
DELETE FROM channels
WHERE name = 'general' AND kind IN ('public', 'private');
