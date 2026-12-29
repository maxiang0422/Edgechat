// 个人推送通知（Bark / NotifyMe / ntfy / Webhook / Telegram）的发送与触发。
// 触发条件：私信全推、群聊仅 @（见 unread-projection.js 的调用处）。
// 异步直发：调用方 projectUnreadMessage 本来就跑在 ChannelRoom 的 this.state.waitUntil
// 里，不阻塞消息主流程；投递是即时的，内容直接取投影里已解密的原文，
// 但成员 / 账号有效 / 拉黑仍在发送前重核一次。
// 节流：每收件人每通道 1 分钟只打扰一次，用 user_notification_channels.last_notified_at
// 做原子 claim（并发也不超发）；五个渠道之间不共享预算，各自走不同的服务器。

import { getNotificationServers, normalizeNotificationServerUrl, NOTIFY_SERVER_DEFAULTS } from '../../data/site-settings.js';
import { activeUserSql } from '../../user-status.js';
import {
	buildNotifyMePayload,
	normalizeBarkSound,
	parseConfig,
	validateChannelConfig,
} from './channels.js';
import { encryptAesCbcBase64, randomAsciiIv } from './crypto.js';

const FETCH_TIMEOUT_MS = 8000;

function pickServer(value, fallback) {
	const raw = String(value || '').trim();
	if (!raw) {
		return fallback;
	}
	return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

async function fetchJson(url, options) {
	const res = await fetch(url, {
		...options,
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
	});
	if (!res.ok) {
		throw new Error(`status: ${res.status} response: ${(await res.text()).slice(0, 200)}`);
	}
	return res;
}

// 与各通道共用同一份“标题 + 8 字符预览 + 站内链接”。
function preview(text) {
	let result = '';
	let length = 0;
	// 按 Unicode 码点而非 UTF-16 单元截取，避免切断 emoji；不把余下正文交给第三方。
	for (const character of String(text || '').trim()) {
		if (length === 8) return `${result}…`;
		result += /\s/u.test(character) ? ' ' : character;
		length++;
	}
	return result;
}

function label(text) {
	return String(text || 'SkyChat').replace(/[\r\n]/g, ' ').slice(0, 80);
}

export function buildNotificationContent({ kind, room, message, link }) {
	const senderName = message.sender?.displayName || message.sender?.username || '用户';
	const roomName = kind === 'dm' ? senderName : (room.name || 'SkyChat');
	const title = kind === 'dm' ? label(senderName) : `${label(roomName)} · ${label(senderName)}`;
	const previewText = preview(message.content);
	const hasAttachment = Boolean(message.attachment);
	const body = `${previewText || '[无文字内容]'}${hasAttachment ? '\n[有附件，请在站内查看]' : ''}${link ? `\n打开 SkyChat 查看：${link}` : ''}`;
	return {
		title,
		body,
		senderName,
		roomName,
		preview: previewText,
		link: link || '',
		// Webhook 只含最小字段（发送者、房间、预览、链接），不含全文：
		// 站内通知不推正文（只发 8 字符预览），Webhook 保持同一原则，
		// 与 cloud-mail 全局 Webhook 含全文的做法不同。
		webhook: { sender: senderName, room: roomName, preview: previewText, link: link || '' }
	};
}

// 推送链接的解析顺序：管理员配置的推送链接（site_settings.notify_site_url）
// 优先；留空时回退到本次请求的 origin（发送者实际访问的站点地址，即上一轮
// “只从管理员已配的 HTTPS Webhook URL 取 origin”规则的等价实现——Telegram
// Webhook 源已随互通移除，改用真实请求 origin）；再没有就只发短预览、不带链接。
// 回退 origin 只接受 https 且带点的 host：本地 http 与 DO 内部调用用的
// https://cfchat.internal（.internal 保留域）都会被滤掉，不会发出打不开的链接。
export function normalizeFallbackOrigin(value) {
	try {
		const url = new URL(String(value || "").trim());
		if (url.protocol !== "https:") return "";
		if (!url.hostname.includes(".")) return "";
		if (url.hostname.endsWith(".internal")) return "";
		return url.origin;
	} catch {
		return "";
	}
}

function roomLink(baseUrl, room) {
	try {
		const url = new URL(baseUrl);
		url.searchParams.set("notificationRoomKind", room.kind);
		url.searchParams.set("notificationRoomId", String(room.id));
		return url.href;
	} catch {
		return "";
	}
}

export function resolveSiteLink({ siteUrl, fallbackOrigin, room } = {}) {
	const base = normalizeNotificationServerUrl(siteUrl) || normalizeFallbackOrigin(fallbackOrigin);
	if (!base) return "";
	if (!room) return base;
	return roomLink(base, room);
}

export async function sendBark(config, title, body, url, server) {
	const payload = { device_key: config.key };
	const sound = normalizeBarkSound(config.sound);
	if (config.encryptKey) {
		// 加密推送（Bark 官方文档）：把推送参数拼成 JSON，用 App 里配的密钥 AES-CBC 加密，
		// 密文放 ciphertext，随机 IV 放 iv；服务器和 APNs 都看不到明文。
		const inner = { title, body, sound };
		if (url) {
			inner.url = url;
		}
		const iv = randomAsciiIv();
		payload.ciphertext = await encryptAesCbcBase64(config.encryptKey, iv, JSON.stringify(inner));
		payload.iv = iv;
	} else {
		payload.title = title;
		payload.body = body;
		payload.sound = sound;
		if (url) {
			payload.url = url;
		}
	}
	await fetchJson(`${server}/push`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload)
	});
}

export async function sendNotifyMe(config, title, body, url, server) {
	let finalTitle = title;
	let finalBody = body;
	let encrypted = null;
	if (config.encryptKey) {
		// 加密推送（NotifyMe 官方文档）：AES/CBC/PKCS5Padding，只加密标题和正文，
		// 每条消息一个随机 IV；App 用设置里的 AesKey 解密。
		const iv = randomAsciiIv();
		finalTitle = await encryptAesCbcBase64(config.encryptKey, iv, title);
		finalBody = await encryptAesCbcBase64(config.encryptKey, iv, body);
		encrypted = { iv };
	}
	const payload = buildNotifyMePayload(config, finalTitle, finalBody, url, encrypted);
	const res = await fetch(server, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload),
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
	});
	if (!res.ok) {
		throw new Error(`status: ${res.status} response: ${(await res.text()).slice(0, 200)}`);
	}
	// POST 接口的返回不保证有 isSuccess，只有明确写了 false 才算失败。
	const data = await res.json().catch(() => null);
	if (data && data.isSuccess === false) {
		throw new Error(`NotifyMe 返回失败: ${JSON.stringify(data)?.slice(0, 200)}`);
	}
}

export async function sendNtfy(config, title, body, url, server) {
	// 用 JSON 体发到服务器根地址，避免标题里的中文放进 HTTP 头会报错。
	// ntfy 官方不支持端到端加密，这里不加密。
	const payload = {
		topic: config.topic,
		title,
		message: body,
		priority: config.priority,
		tags: ['skychat']
	};
	if (url) {
		payload.click = url;
	}
	const headers = { 'Content-Type': 'application/json' };
	if (config.token) {
		headers.Authorization = `Bearer ${config.token}`;
	}
	await fetchJson(server, {
		method: 'POST',
		headers,
		body: JSON.stringify(payload)
	});
}

export async function sendTelegram(config, title, body) {
	// 个人 Telegram 通道：用用户自己的 Bot 发给用户自己的 Chat ID，不走管理员 Bot。
	// 正文就是各通道共用的“标题 + 8 字符预览”，带推送链接时正文末尾附“打开 SkyChat 查看：链接”。
	// Token 在 URL 路径里：失败时的错误只含响应状态和响应文本，不含 URL，不会外泄 Token。
	await fetchJson(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ chat_id: config.chatId, text: `${title}\n${body}` })
	});
}

export async function sendWebhook(config, payload) {
	const headers = { 'Content-Type': 'application/json' };
	if (config.secret) {
		headers.Authorization = config.secret;
	}
	const body = JSON.stringify(payload);
	let lastError = '';
	for (let attempt = 0; attempt <= config.retry; attempt++) {
		try {
			const res = await fetch(config.url, {
				method: 'POST',
				headers,
				body,
				signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
			});
			if (res.ok) {
				return;
			}
			lastError = `status: ${res.status} response: ${(await res.text()).slice(0, 200)}`;
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
	}
	throw new Error(`Webhook 推送失败: ${lastError}`);
}

export async function sendOne(channel, config, content, servers = {}) {
	if (channel === 'bark') {
		await sendBark(config, content.title, content.body, content.link,
			pickServer(servers.barkServer, NOTIFY_SERVER_DEFAULTS.barkServer));
		return;
	}
	if (channel === 'notifyme') {
		await sendNotifyMe(config, content.title, content.body, content.link,
			pickServer(config.server, pickServer(servers.notifymeServer, NOTIFY_SERVER_DEFAULTS.notifymeServer)));
		return;
	}
	if (channel === 'ntfy') {
		await sendNtfy(config, content.title, content.body, content.link,
			pickServer(config.server, pickServer(servers.ntfyServer, NOTIFY_SERVER_DEFAULTS.ntfyServer)));
		return;
	}
	if (channel === 'webhook') {
		await sendWebhook(config, content.webhook);
		return;
	}
	if (channel === 'telegram') {
		await sendTelegram(config, content.title, content.body);
		return;
	}
	throw new Error('未知的提醒通道');
}

export async function sendTestNotification(channel, config, servers = {}, fallbackOrigin = "") {
	const link = resolveSiteLink({ siteUrl: servers.siteUrl, fallbackOrigin });
	const body = '这是一条测试通知，说明该通道已接通。';
	await sendOne(channel, config, {
		title: 'SkyChat 测试通知',
		body: link ? `${body}\n打开 SkyChat 查看：${link}` : body,
		senderName: 'SkyChat',
		roomName: '测试通知',
		preview: preview(body),
		link,
		webhook: { sender: 'SkyChat', room: '测试通知', preview: preview(body), link }
	}, servers);
}

// 消息触发点：只推给该收件人开启的通道；各通道并行发、各自失败互不影响，整体永不抛错。
export async function notifyUserChannels(env, { userId, senderId, room, message, kind, origin = "" }) {
	if (kind !== 'dm' && kind !== 'mention') {
		return;
	}
	const { results } = await env.DB.prepare(
		'SELECT channel, config FROM user_notification_channels WHERE user_id = ? AND status = 1'
	).bind(userId).all();
	if (!results.length) {
		return;
	}
	// 发送前重核：仍是房间成员、账号有效、DM 未被拉黑。
	const member = await env.DB.prepare(`SELECT 1 AS ok
		FROM channel_members me
		JOIN channels c ON c.id = me.channel_id AND c.deleted_at IS NULL
		JOIN users u ON u.id = me.user_id AND u.deleted_at IS NULL AND ${activeUserSql('u')}
		WHERE me.channel_id = ? AND me.user_id = ?
		AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE c.kind = 'dm'
			AND ((b.blocker_id = ? AND b.blocked_id = ?) OR (b.blocker_id = ? AND b.blocked_id = ?)))
		LIMIT 1`).bind(room.id, userId, userId, senderId ?? 0, senderId ?? 0, userId).first();
	if (!member) {
		return;
	}
	let servers = {};
	try {
		servers = await getNotificationServers(env.DB);
	} catch {
		servers = {};
	}
	const content = buildNotificationContent({
		kind,
		room,
		message,
		link: resolveSiteLink({ siteUrl: servers.siteUrl, fallbackOrigin: origin, room })
	});
	await Promise.allSettled(results.map(async (row) => {
		const channel = row.channel;
		// 每收件人每通道 1 分钟只打扰一次（原子 claim，并发也不超发）；
		// claim 失败（1 分钟内已推过）就跳过，不报错。
		const claimed = await env.DB.prepare(`UPDATE user_notification_channels
			SET last_notified_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
			WHERE user_id = ? AND channel = ? AND status = 1
			AND last_notified_at <= datetime('now', '-1 minute')
			RETURNING channel`).bind(userId, channel).first().catch(() => null);
		if (!claimed) {
			return;
		}
		try {
			const config = validateChannelConfig(channel, parseConfig(row.config), true);
			await sendOne(channel, config, content, servers);
		} catch (error) {
			console.warn(JSON.stringify({
				message: 'user_notification_channel_failed',
				channel,
				userId: Number(userId),
				error: error instanceof Error ? error.message : String(error)
			}));
		}
	}));
}
