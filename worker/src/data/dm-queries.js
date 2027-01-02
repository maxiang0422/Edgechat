import { publicFileUrl } from "../utils.js";
import { conversationUnreadCte } from "./conversation-unread.ts";
import { lastMessagePreview } from "./messages.js";

async function mapUserDm(row, env) {
	const item = {
		id: Number(row.id),
		kind: "dm",
		name: row.dm_key,
		lastMessageAt: row.last_message_at || null,
		lastMessageText: null,
		lastMessageKind: null,
		unreadCount: Number(row.unread_count || 0),
		mentionUnreadCount: Number(row.attention_unread_count || 0),
		otherUser: {
			id: Number(row.other_user_id),
			username: row.other_username,
			displayName: row.other_display_name,
			avatarUrl: row.other_avatar_key ? publicFileUrl(row.other_avatar_key) : "",
		},
		isBlockedByMe: Boolean(row.blocked_by_me),
	};
	if (env) {
		const preview = await lastMessagePreview(env, row);
		item.lastMessageText = preview.text;
		item.lastMessageKind = preview.kind;
	}
	return item;
}

function mapAdminDm(row) {
	return {
		id: Number(row.id),
		name: row.dm_key,
		participants: row.participants,
		createdAt: row.created_at,
		messageCount: Number(row.message_count),
	};
}

export async function listUserDms(db, userId, env) {
	const { results } = await db
		.prepare(
			`${conversationUnreadCte("dm")} SELECT
			   c.id, c.dm_key,
			   other.id AS other_user_id,
			   other.username AS other_username,
			   other.display_name AS other_display_name,
			   other.avatar_key AS other_avatar_key,
			   EXISTS(SELECT 1 FROM user_blocks ub WHERE ub.blocker_id = viewer.user_id AND ub.blocked_id = other.id) AS blocked_by_me,
			   (SELECT MAX(m.created_at) FROM messages m WHERE m.channel_id = c.id AND m.deleted_at IS NULL) AS last_message_at,
			   lm.id AS last_message_id,
			   lm.content AS last_message_content,
			   lm.sender_id AS last_message_sender_id,
			   lm.sender_kind AS last_message_sender_kind,
			   lm.external_sender_id AS last_message_external_sender_id,
			   lm.source AS last_message_source,
			   lm.attachment_key AS last_message_attachment_key,
			   lm.attachment_kind AS last_message_attachment_kind,
			   lm.attachment_type AS last_message_attachment_type,
			   lm.attachment_name AS last_message_attachment_name,
			   COALESCE(unread.unread_count, 0) AS unread_count,
			   COALESCE(unread.attention_unread_count, 0) AS attention_unread_count
			 FROM viewer CROSS JOIN channels c
			 JOIN channel_members me ON me.channel_id = c.id AND me.user_id = viewer.user_id
			 JOIN channel_members peer ON peer.channel_id = c.id AND peer.user_id != viewer.user_id
			 JOIN users other ON other.id = peer.user_id
			 LEFT JOIN unread ON unread.channel_id = c.id
			 LEFT JOIN messages lm ON lm.id = (
			   SELECT m.id FROM messages m
			   WHERE m.channel_id = c.id AND m.deleted_at IS NULL
			   ORDER BY m.created_at DESC, m.id DESC LIMIT 1
			 )
			 WHERE c.kind = 'dm' AND c.deleted_at IS NULL AND other.deleted_at IS NULL
			 ORDER BY last_message_at DESC NULLS LAST, c.id DESC`,
			)
		.bind(Number(userId))
		.all();
	return Promise.all(results.map((row) => mapUserDm(row, env)));
}

export async function listAdminDms(db) {
	const { results } = await db
		.prepare(
			`SELECT
			   c.id, c.dm_key, c.created_at,
			   (SELECT GROUP_CONCAT(display_name, ' / ')
			    FROM (SELECT u.display_name AS display_name
			          FROM channel_members cm JOIN users u ON u.id = cm.user_id
			          WHERE cm.channel_id = c.id AND u.deleted_at IS NULL
			          ORDER BY u.id ASC)) AS participants,
			   (SELECT COUNT(*) FROM messages m WHERE m.channel_id = c.id AND m.deleted_at IS NULL) AS message_count
			 FROM channels c
			 WHERE c.kind = 'dm' AND c.deleted_at IS NULL
			 ORDER BY c.created_at DESC`,
		)
		.all();
	return results.map(mapAdminDm);
}
