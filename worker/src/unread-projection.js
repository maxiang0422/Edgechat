import {
	countUnreadAttention,
	countUnreadMessages,
	listRoomMemberIds,
} from "./data/unread.js";
import { notifyUserInbox } from "./do-bridge.js";
import { notifyUserChannels } from "./integrations/notification-channels/send.js";

function logProjectionFailure(message, data) {
	console.warn(JSON.stringify({ message, ...data }));
}

export function createUnreadProjection({
	countUnread = countUnreadMessages,
	countMentions = countUnreadAttention,
	listMemberIds = listRoomMemberIds,
	notifyInbox = notifyUserInbox,
	logFailure = logProjectionFailure,
	notifyChannels = notifyUserChannels,
} = {}) {
	async function notifyRecipient(env, room, message, userId, replyToSenderId, senderId, origin = "") {
		try {
			const mentionsMe = (message.mentionUserIds || []).includes(Number(userId));
			const replyToMe =
				Number(replyToSenderId ?? message.replyTo?.sender?.id) === Number(userId) &&
				(replyToSenderId !== null && replyToSenderId !== undefined
					? true
					: message.replyTo?.sender?.kind === "local");
			const needsAttention = mentionsMe || replyToMe;
			const [unreadCount, mentionUnreadCount] = await Promise.all([
				countUnread(env.DB, { channelId: room.id, userId }),
				needsAttention
					? countMentions(env.DB, { channelId: room.id, userId })
					: Promise.resolve(undefined),
			]);
			await notifyInbox(env, userId, {
				protocolVersion: 1,
				type: "room_message",
				room: {
					id: Number(room.id),
					kind: room.kind,
					name: room.name,
				},
				messageId: Number(message.id),
				createdAt: message.createdAt,
				unreadCount,
				...(mentionUnreadCount === undefined ? {} : { mentionUnreadCount }),
				mentionsMe,
				replyToMe,
				contentPreview: String(message.content || "").slice(0, 160),
				// 列表最近消息预览需要附件类型（无正文时显示“图片 / 语音消息”这类代称）。
				...(message.attachment
					? {
							attachment: {
								kind: message.attachment.kind || null,
								type: message.attachment.type || null,
								name: message.attachment.name || null,
							},
						}
					: {}),
				sender: message.sender,
			});
		} catch (error) {
			logFailure("unread recipient projection failed", {
				roomId: Number(room.id),
				userId: Number(userId),
				error: error instanceof Error ? error.message : String(error),
			});
		}
		if (room.kind === "dm" || (message.mentionUserIds || []).includes(Number(userId))) {
			// 个人推送（Bark / NotifyMe / ntfy / Webhook / Telegram）：私信全推、群聊仅 @，
			// 异步直发，失败只记日志、不影响消息主流程。origin 是发送者本次请求的 origin，
			// 推送链接未配置时用它回退（见 send.js 的 resolveSiteLink）。
			try {
				await notifyChannels(env, {
					userId,
					senderId,
					room,
					message,
					kind: room.kind === "dm" ? "dm" : "mention",
					origin,
				});
			} catch (error) {
				logFailure("user notification channels projection failed", {
					roomId: Number(room.id), userId: Number(userId),
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	return async function projectUnreadMessage(
		env,
		{ room, senderId, message, replyToSenderId = null, origin = "" },
	) {
		try {
			const memberIds = await listMemberIds(env.DB, room.id);
			const recipientIds = memberIds.filter(
				(userId) => Number(userId) !== Number(senderId),
			);
			await Promise.all(
				recipientIds.map((userId) =>
					notifyRecipient(env, room, message, userId, replyToSenderId, senderId, origin),
				),
			);
		} catch (error) {
			logFailure("unread projection failed", {
				roomId: Number(room.id),
				error: error instanceof Error ? error.message : String(error),
			});
		}
	};
}

export const projectUnreadMessage = createUnreadProjection();
