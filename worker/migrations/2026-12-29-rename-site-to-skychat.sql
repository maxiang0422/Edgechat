-- 站点品牌由 Edgechat 更名为 SkyChat：把仍为默认站点名的存量值改掉。
-- 只改值恰好为 'Edgechat' 的行（2026-04-09-site-settings.sql 的种子默认值）；
-- 管理员在后台自定义过的站点名不受影响。
-- 全新安装的库种子值已是 'SkyChat'（worker/schema.sql），本迁移是空操作，只登记基线。
UPDATE site_settings SET setting_value = 'SkyChat' WHERE setting_key = 'site_name' AND setting_value = 'Edgechat';
