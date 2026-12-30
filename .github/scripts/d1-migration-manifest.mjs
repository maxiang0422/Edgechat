export const D1_MIGRATIONS = [
  {
    id: "2026-04-05-private-groups",
    file: "worker/migrations/2026-04-05-private-groups.sql",
    artifacts: ["column:channel_members.role", "column:channel_members.invited_by"],
  },
  {
    id: "2026-04-09-registration-invites",
    file: "worker/migrations/2026-04-09-registration-invites.sql",
    artifacts: ["column:users.registration_invite_id", "table:registration_invites"],
  },
  {
    id: "2026-04-09-site-settings",
    file: "worker/migrations/2026-04-09-site-settings.sql",
    artifacts: ["table:site_settings"],
  },
  {
    id: "2026-04-12-channel-avatar",
    file: "worker/migrations/2026-04-12-channel-avatar.sql",
    artifacts: ["column:channels.avatar_key"],
  },
  {
    id: "2026-04-18-admin-session-version",
    file: "worker/migrations/2026-04-18-admin-session-version.sql",
    artifacts: ["column:users.is_admin", "column:users.session_version"],
  },
  {
    id: "2026-04-19-gc-maintenance",
    file: "worker/migrations/2026-04-19-gc-maintenance.sql",
    artifacts: ["table:pending_r2_delete"],
  },
  {
    id: "2026-07-02-message-read-badges",
    file: "worker/migrations/2026-07-02-message-read-badges.sql",
    artifacts: ["table:message_reads"],
  },
  {
    id: "2026-07-09-uploaded-files",
    file: "worker/migrations/2026-07-09-uploaded-files.sql",
    artifacts: ["table:uploaded_files", "index:idx_uploaded_files_owner"],
  },
  {
    id: "2026-07-28-general-channel",
    file: "worker/migrations/2026-07-28-general-channel.sql",
    // general 系统群机制已于 2026-12-29 移除：新库 schema 不再种子化 general，
    // 也不再创建这三个触发器。清单不再把它们列为本迁移的产物，否则新库规划会
    // 重新执行本迁移并把 general 群与触发器种回来；旧库由修复清单清理触发器。
    artifacts: [],
    rerunnable: true,
  },
  {
    id: "2026-07-29-registration-invite-usage",
    file: "worker/migrations/2026-07-29-registration-invite-usage.sql",
    artifacts: [
      "column:registration_invites.max_uses",
      "column:registration_invites.used_count",
      "table:registration_invite_uses",
      "trigger:validate_registration_invite_use",
      "trigger:consume_registration_invite_use",
      "index:idx_registration_invite_uses_invite",
      "index:idx_registration_invites_usage",
    ],
  },
  {
    id: "2026-08-12-telegram-bridge",
    file: "worker/migrations/2026-08-12-telegram-bridge.sql",
    // Telegram 互通已于 2026-12-29 移除：本迁移 SQL 里创建的 telegram_bridge_config /
    // telegram_mappings / idx_telegram_mappings_channel 不再登记为产物，否则新库
    // schema（已无这些表）会被判定为“只完成了一部分”而阻断部署；messages 的
    // 外部发送者列仍是现行结构，继续登记。旧库的 Telegram 表由
    // 2026-12-29-remove-telegram-interop / 修复清单删除。
    artifacts: [
      "column:messages.sender_kind",
      "column:messages.external_sender_id",
      "column:messages.external_sender_name",
      "column:messages.external_sender_avatar_url",
      "column:messages.source",
      "column:messages.source_message_id",
      "index:idx_messages_external_source",
    ],
  },
  {
    id: "2026-08-12-telegram-files",
    file: "worker/migrations/2026-08-12-telegram-files.sql",
    artifacts: [
      "column:messages.source_attachment_id",
      "column:messages.source_attachment_unique_id",
    ],
  },
  {
    id: "2026-08-20-user-ban-expiry",
    file: "worker/migrations/2026-08-20-user-ban-expiry.sql",
    artifacts: ["column:users.disabled_until"],
  },
  {
    id: "2026-08-30-mobile-client-v1",
    file: "worker/migrations/2026-08-30-mobile-client-v1.sql",
    artifacts: [
      "column:messages.client_message_id",
      "column:uploaded_files.client_upload_id",
      "table:device_sessions",
      "table:realtime_tickets",
      "table:message_events",
      // 此索引已被下一次迁移替换；不能再要求最终 schema 保留，否则全新安装无法登记基线。
      "index:idx_uploaded_files_client_upload",
      "index:idx_device_sessions_refresh_token",
      "index:idx_device_sessions_user_installation_active",
      "index:idx_device_sessions_user_active",
      "index:idx_realtime_tickets_expiry",
      "index:idx_message_events_channel_sequence",
      "trigger:record_message_created_event",
      "trigger:record_message_deleted_event",
    ],
  },
  {
    id: "2026-08-30-native-client-hardening",
    file: "worker/migrations/2026-08-30-native-client-hardening.sql",
    artifacts: [
      "index:idx_messages_channel_client_message",
      "table:message_event_compaction",
    ],
  },
  {
    id: "2026-08-30-pinned-messages",
    file: "worker/migrations/2026-08-30-pinned-messages.sql",
    artifacts: ["table:channel_pins", "trigger:clear_pin_after_message_soft_delete"],
  },
		{
			id: "2026-09-01-message-mentions",
			file: "worker/migrations/2026-09-01-message-mentions.sql",
			artifacts: ["column:messages.mention_user_ids"],
		},
		{
			id: "2026-09-02-voice-messages",
		file: "worker/migrations/2026-09-02-voice-messages.sql",
		artifacts: [
			"column:messages.attachment_kind",
			"column:messages.attachment_duration_ms",
			"column:messages.attachment_waveform",
			],
		},
	{
		id: "2026-09-04-message-replies",
		file: "worker/migrations/2026-09-04-message-replies.sql",
		artifacts: [
			"column:messages.reply_to_message_id",
			"column:messages.reply_to_sender_id",
			"index:idx_messages_reply_attention",
		],
	},
	{
		id: "2026-09-11-r2-cleanup-guards",
		file: "worker/migrations/2026-09-11-r2-cleanup-guards.sql",
		artifacts: [
			"index:idx_gc_uploaded_created",
			"index:idx_gc_message_attachment",
			"index:idx_gc_user_avatar",
			"index:idx_gc_channel_avatar",
			"trigger:prevent_pending_message_attachment_insert",
			"trigger:prevent_pending_message_attachment_update",
			"trigger:prevent_pending_user_avatar_insert",
			"trigger:prevent_pending_user_avatar_update",
			"trigger:prevent_pending_channel_avatar_insert",
			"trigger:prevent_pending_channel_avatar_update",
		],
	},
	{
		id: "2026-09-11-user-blocks",
		file: "worker/migrations/2026-09-11-user-blocks.sql",
		artifacts: ["table:user_blocks", "index:idx_user_blocks_blocked"],
	},
	{
		id: "2026-09-12-r2-reference-invariants",
		file: "worker/migrations/2026-09-12-r2-reference-invariants.sql",
		artifacts: [
			// prevent_general_member_removal 已于 2026-12-29 随 general 系统群机制移除，
			// 不再列为本迁移的产物，否则新库规划会重新执行本迁移并把它重建回来。
			"trigger:prevent_pending_message_attachment_insert",
			"trigger:prevent_pending_message_attachment_update",
			"trigger:prevent_pending_user_avatar_insert",
			"trigger:prevent_pending_user_avatar_update",
			"trigger:prevent_pending_channel_avatar_insert",
			"trigger:prevent_pending_channel_avatar_update",
			"trigger:prevent_pending_site_icon_insert",
			"trigger:prevent_pending_site_icon_update",
		],
		rerunnable: true,
	},
	{
		id: "2026-09-12-user-bio",
		file: "worker/migrations/2026-09-12-user-bio.sql",
		artifacts: ["column:users.bio"],
	},
  {
    id: "2026-09-19-instance-bridge",
    file: "worker/migrations/2026-09-19-instance-bridge.sql",
    artifacts: [
      "column:messages.bridge_binding_id", "column:messages.source_instance",
      "column:messages.bridge_event_id", "column:messages.bridge_sent_at", "column:messages.bridge_target_revision",
      "table:bridge_instance", "table:instance_bindings", "table:bridge_outbox", "table:bridge_receipts",
      "trigger:enqueue_instance_bridge_message", "trigger:validate_instance_bridge_message",
      "trigger:revoke_instance_bridge_deleted_channel",
      "trigger:cancel_instance_bridge_deleted_message", "trigger:revoke_instance_bridge_soft_deleted_channel",
      "trigger:cancel_instance_bridge_generation", "index:idx_instance_bindings_channel",
      "trigger:validate_instance_binding_group", "trigger:count_instance_bridge_deleted_message",
      "index:idx_instance_bindings_control", "index:idx_bridge_outbox_due", "index:idx_bridge_receipts_expiry",
    ],
  },
  {
    id: "2026-09-26-telegram-notifications",
    file: "worker/migrations/2026-09-26-telegram-notifications.sql",
    // Telegram 互通已于 2026-12-29 移除：本迁移只建 Telegram 通知表，产物为空，
    // 规划器恒判为基线，不再创建已删的表；旧库的这些表由
    // 2026-12-29-remove-telegram-interop / 修复清单删除。
    artifacts: [],
  },
  {
    id: "2026-10-05-user-login-info",
    file: "worker/migrations/2026-10-05-user-login-info.sql",
    artifacts: ["table:user_login_info"],
  },
  {
    id: "2026-10-05-user-webrtc",
    file: "worker/migrations/2026-10-05-user-webrtc.sql",
    artifacts: ["column:user_login_info.login_probe_id", "column:user_login_info.webrtc_ips", "column:user_login_info.webrtc_status", "column:user_login_info.webrtc_checked_at"],
  },
  {
    id: "2026-10-05-users-login-history",
    file: "worker/migrations/2026-10-05-users-login-history.sql",
    artifacts: ["column:user_login_info.id", "column:user_login_info.ip", "column:user_login_info.login_at", "index:idx_user_login_info_recent", "trigger:limit_user_login_info"],
  },
  {
    id: "2026-10-06-rbac",
    file: "worker/migrations/2026-10-06-rbac.sql",
    artifacts: ["column:users.is_super_admin", "column:users.management_protected", "column:users.authz_version",
      "table:rbac_roles", "table:rbac_role_permissions", "table:rbac_user_roles", "table:admin_write_guard", "table:admin_audit_log",
      "index:idx_rbac_members", "index:idx_admin_audit_time", "trigger:limit_admin_audit", "trigger:assign_new_user_rbac",
      "trigger:protect_default_rbac_update", "trigger:protect_default_rbac_delete", "trigger:protect_default_rbac_permissions",
      "trigger:protect_super_rbac_assignment", "trigger:protect_last_super_update", "trigger:protect_last_super_delete"],
  },
  {
    id: "2026-10-11-telegram-notification-budgets",
    file: "worker/migrations/2026-10-11-telegram-notification-budgets.sql",
    // 同 2026-09-26-telegram-notifications：只改 Telegram 通知表，产物为空，恒判基线。
    artifacts: [],
  },
  {
    id: "2026-10-23-conversation-query-index",
    file: "worker/migrations/2026-10-23-conversation-query-index.sql",
    artifacts: ["index:idx_messages_channel_live_time"],
  },
  {
    id: "2026-10-31-telegram-direct-messages",
    file: "worker/migrations/2026-10-31-telegram-direct-messages.sql",
    // 同 2026-09-26-telegram-notifications：只建 Telegram 私信提示表和触发器，产物为空，恒判基线。
    artifacts: [],
  },
  {
    id: "2026-12-29-friend-requests",
    file: "worker/migrations/2026-12-29-friend-requests.sql",
    artifacts: [
      "table:friend_requests",
      "index:idx_friend_requests_requester",
      "index:idx_friend_requests_target",
    ],
  },
  {
    id: "2026-12-29-login-background",
    file: "worker/migrations/2026-12-29-login-background.sql",
    artifacts: ["trigger:prevent_pending_site_icon_insert", "trigger:prevent_pending_site_icon_update"],
  },
  {
    id: "2026-12-29-remove-general-channel",
    file: "worker/migrations/2026-12-29-remove-general-channel.sql",
    // 2026-12-29 修正：Telegram 互通移除后新库没有 telegram_notification_outbox
    // 表，SQL 里加了 CREATE TABLE IF NOT EXISTS 兜底；旧校验值登记在
    // compatibleChecksums，线上已登记旧值的库接受修正并更新 ledger。
    compatibleChecksums: ["13f0e99a76c883e4662a4c8ba00975555c697e12e168caa012d6ec385560e7d4"],
    // 本迁移删除 general 频道及全部关联数据。仍带 general 触发器的旧库上，
    // 三个触发器产物齐全，规划器会把本迁移判定为基线而跳过，实际清理走修复清单
    // 的 2026-12-29-remove-general-triggers（两份文件里的删除语句一致）；
    // 触发器已被清掉、但 general 频道还在的库走本迁移执行删除；新库无匹配行，
    // 是空操作，只登记基线。
    artifacts: [
      "trigger:add_new_user_to_general",
      "trigger:prevent_general_member_removal",
      "trigger:protect_general_channel",
    ],
  },
  {
    id: "2026-12-29-remove-telegram-interop",
    file: "worker/migrations/2026-12-29-remove-telegram-interop.sql",
    // Telegram 互通已于 2026-12-29 移除。仍带这些表的旧库上，产物齐全，
    // 规划器会把本迁移判定为基线而跳过，实际清理走修复清单的
    // 2026-12-29-remove-telegram-tables（两份文件里的删除语句一致）；
    // 表已被清掉的库走本迁移执行删除；新库无匹配表，是空操作，只登记基线。
    // 本迁移排在 2026-12-29-remove-general-channel 之后：general 清理会
    // DELETE telegram_notification_outbox 的行，须在删表之前执行。
    rerunnable: true,
    artifacts: [
      "table:telegram_bridge_config",
      "table:telegram_mappings",
      "table:telegram_notification_users",
      "table:telegram_notification_outbox",
      "table:telegram_dm_prompts",
      "table:telegram_notification_gate",
      "trigger:clear_telegram_prompt_after_rebind",
    ],
  },
  {
    id: "2026-12-29-rename-site-to-skychat",
    file: "worker/migrations/2026-12-29-rename-site-to-skychat.sql",
    // 站点品牌由 Edgechat 更名为 SkyChat：本迁移只改 site_settings 里值恰好为
    // 'Edgechat' 的 site_name 行（种子默认值）；后台自定义过的站点名不受影响。
    // 值更新没有可识别的 schema 产物，登记一个永不存在的标记产物
    // column:site_settings.skychat_site_name_marker，让规划器在未登记时执行
    // 本迁移一次；执行后由 ledger 登记，之后跳过。新库种子值已是 'SkyChat'，
    // 执行是空操作，只登记基线。
    artifacts: [
      "column:site_settings.skychat_site_name_marker",
    ],
  },
  {
    id: "2026-12-29-user-notification-channels",
    file: "worker/migrations/2026-12-29-user-notification-channels.sql",
    artifacts: [
      "table:user_notification_channels",
      "column:user_notification_channels.user_id",
      "column:user_notification_channels.channel",
      "column:user_notification_channels.status",
      "column:user_notification_channels.config",
      "column:user_notification_channels.last_notified_at",
      "column:user_notification_channels.created_at",
      "column:user_notification_channels.updated_at",
    ],
  },
  {
    id: "2026-12-29-user-notification-telegram-channel",
    file: "worker/migrations/2026-12-29-user-notification-telegram-channel.sql",
    // channel CHECK 增加 'telegram'：CHECK 无法 ALTER，只能重建表。
    // CHECK 本身不是规划器能识别的产物（表和列在新旧库都存在），因此登记一个
    // 永不存在的标记产物 column:user_notification_channels.telegram_channel_marker，
    // 让规划器在未登记时执行本迁移；执行后由 ledger 登记，之后跳过。
    // 本迁移排在 2026-12-29-user-notification-channels 之后（重建的是它建的表）。
    artifacts: [
      "column:user_notification_channels.telegram_channel_marker",
    ],
  },
  {
    id: "2026-12-30-remove-webhook-channel",
    file: "worker/migrations/2026-12-30-remove-webhook-channel.sql",
    // 个人 Webhook 推送通道已于 2026-12-30 移除：先删 webhook 行，再重建表
    // 把 channel CHECK 从 ('bark', 'notifyme', 'ntfy', 'webhook', 'telegram')
    // 收窄为 ('bark', 'notifyme', 'ntfy', 'telegram')。CHECK 无法 ALTER，只能重建表。
    // CHECK 本身不是规划器能识别的产物（表和列在新旧库都存在），因此登记一个
    // 永不存在的标记产物 column:user_notification_channels.webhook_channel_removed_marker，
    // 让规划器在未登记时执行本迁移；执行后由 ledger 登记，之后跳过。
    // 本迁移排在 2026-12-29-user-notification-telegram-channel 之后（重建的是同一张表）。
    artifacts: [
      "column:user_notification_channels.webhook_channel_removed_marker",
    ],
  },
];

// b3f6855 曾发布、0c13e8f 已撤回的迁移：仅识别历史 ledger，不要求新安装创建废弃表，也不删除旧数据。
// 保留当时 LF/CRLF 的精确校验值，不能把所有早于当前版本的未知迁移一律当成正常。
export const D1_RETIRED_MIGRATIONS = [{
  id: "2026-08-10-server-encryption",
  checksum: "c9af2652aa817120a1b2b06230f4c8bd487b96da94579dbc22914e7457209393",
  compatibleChecksums: ["e2139b1aeded7c3214b39fa6d9b92db4c93c700f34fba3d696f3ca489111b6bb"]
}];
