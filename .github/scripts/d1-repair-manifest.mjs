export const D1_REPAIRS = [
  {
    id: "2026-08-16-legacy-channel-reads",
    file: "worker/repairs/2026-08-16-legacy-channel-reads.sql",
    whenArtifacts: ["table:channel_reads"],
  },
  {
    id: "2026-12-29-remove-general-triggers",
    file: "worker/repairs/2026-12-29-remove-general-triggers.sql",
    whenArtifacts: [
      "trigger:add_new_user_to_general",
      "trigger:prevent_general_member_removal",
      "trigger:protect_general_channel",
    ],
  },
  {
    id: "2026-12-29-remove-telegram-tables",
    file: "worker/repairs/2026-12-29-remove-telegram-tables.sql",
    // Telegram 互通已于 2026-12-29 移除。六张表与触发器齐全的旧库才触发；
    // 缺任何一张的库由迁移 2026-12-29-remove-telegram-interop（rerunnable）
    // 执行同样的删除。本修复排在 general 修复之后：general 修复会先
    // DELETE telegram_notification_outbox 里的 general 关联行，须在删表之前执行。
    whenArtifacts: [
      "table:telegram_bridge_config",
      "table:telegram_mappings",
      "table:telegram_notification_users",
      "table:telegram_notification_outbox",
      "table:telegram_dm_prompts",
      "table:telegram_notification_gate",
      "trigger:clear_telegram_prompt_after_rebind",
    ],
  },
];
