-- Telegram 互通已于 2026-12-29 移除：Bot 连接、群组映射、消息中继、
-- 管理员 Bot 通知队列与 DO 全部下线，相关表和触发器一并删除。
-- 双路径设计：迁移清单里的本迁移对仍带这些表的旧库会被规划器判定为基线
-- 而跳过执行，真正清理走修复 worker/repairs/2026-12-29-remove-telegram-tables.sql
-- （按表存在与否触发）；表已被清掉的库走本迁移执行同样的删除
-- （新库无匹配表，是空操作）。两份文件里的删除语句保持一致。
-- 顺序注意：本修复/迁移必须在 general 清理之后执行——general 的修复
-- （2026-12-29-remove-general-triggers）会 DELETE telegram_notification_outbox
-- 里的 general 关联行；若先删表再跑 general 清理，general 清理的 DELETE 会报错。
-- 因此修复清单与迁移清单里本项都排在 general 相关项之后。
-- 边缘情况：若某库的 general 触发器被手动清掉、但 general 频道和 Telegram 表都还在，
-- general 迁移会在本修复删表之后执行，命中已删的 outbox 表而失败；
-- 这种库需先手动恢复触发器或先跑 general 迁移，文档禁止手工改触发器，
-- 正常部署不会遇到。
DROP TRIGGER IF EXISTS clear_telegram_prompt_after_rebind;
DROP TABLE IF EXISTS telegram_bridge_config;
DROP TABLE IF EXISTS telegram_mappings;
DROP TABLE IF EXISTS telegram_notification_users;
DROP TABLE IF EXISTS telegram_notification_outbox;
DROP TABLE IF EXISTS telegram_dm_prompts;
DROP TABLE IF EXISTS telegram_notification_gate;
