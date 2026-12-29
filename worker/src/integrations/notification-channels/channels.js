// 个人提醒通道的纯逻辑（校验、归一化、脱敏、请求体拼装）：不依赖数据库和网络，
// 可以单独用 node --test 测。带副作用的发送逻辑在 send.js 里。
// 校验与脱敏规则照抄 cloud-mail 的 user-notify-channels.js，
// 只改两处 SkyChat 自己的约定：开关 1 = 开启、0 = 关闭；
// NotifyMe / ntfy 的 server 留空时用管理员配的全局服务器，不在保存时写死默认值。

import { isValidAesKey } from './crypto.js';

const MASK = '******';
export const NOTIFY_MASK = MASK;

export const NOTIFY_CHANNELS = ['bark', 'notifyme', 'ntfy', 'webhook', 'telegram'];
// 开关沿用 SkyChat 现有 Telegram 的约定：1 = 开，0 = 关（与 cloud-mail 的 0 = 开相反）。
export const NOTIFY_STATUS = { OPEN: 1, CLOSE: 0 };

// Bark 声音列表：照抄 web-push-worker.js 的 BARK_SOUNDS（文件实际 32 个）。
export const BARK_SOUNDS = [
	'silence', 'alarm', 'anticipate', 'bell', 'birdsong', 'bloom', 'calypso',
	'chime', 'choo', 'descent', 'electronic', 'fanfare', 'glass', 'gotosleep',
	'healthnotification', 'horn', 'ladder', 'mailsent', 'minuet',
	'multiwayinvitation', 'newmail', 'newsflash', 'noir', 'paymentsuccess',
	'shake', 'sherwoodforest', 'spell', 'suspense', 'telegraph', 'tiptoes',
	'typewriters', 'update'
];
export const DEFAULT_BARK_SOUND = 'minuet';

export function normalizeBarkSound(sound) {
	return BARK_SOUNDS.includes(sound) ? sound : DEFAULT_BARK_SOUND;
}

// 各通道配置里算密钥的字段：读接口只返回脱敏后的值，前端留空或原样提交都表示“不改”。
// Telegram 只脱敏 botToken；chatId 是公开的对话标识（@userinfobot 可查），明文返回。
const SECRET_FIELDS = {
	bark: ['key', 'encryptKey'],
	notifyme: ['uuid', 'encryptKey'],
	ntfy: ['token'],
	webhook: ['secret'],
	telegram: ['botToken']
};

function maskValue(value) {
	if (!value) {
		return '';
	}
	return String(value).slice(0, 4) + MASK;
}

export function maskConfig(channel, config) {
	const masked = { ...(config || {}) };
	for (const field of SECRET_FIELDS[channel] || []) {
		if (masked[field]) {
			masked[field] = maskValue(masked[field]);
		}
	}
	return masked;
}

// 把前端提交的配置和库里已存的合并：密钥字段留空或带着 ****** 提交时保留旧值。
export function unmaskConfig(channel, incoming, stored) {
	const merged = { ...(stored || {}), ...(incoming || {}) };
	for (const field of SECRET_FIELDS[channel] || []) {
		const value = incoming?.[field];
		if (value === undefined || value === '' || String(value).includes(MASK)) {
			if (stored?.[field]) {
				merged[field] = stored[field];
			} else {
				delete merged[field];
			}
		}
	}
	return merged;
}

export function parseConfig(value) {
	if (!value) {
		return {};
	}
	try {
		const parsed = JSON.parse(value);
		return parsed && typeof parsed === 'object' ? parsed : {};
	} catch {
		return {};
	}
}

function normalizeServerUrl(value) {
	const raw = String(value || '').trim();
	if (!raw) {
		return '';
	}
	return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

function isHttpUrl(value) {
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:';
	} catch {
		return false;
	}
}

function isIpHost(value) {
	try {
		const host = new URL(value).hostname;
		return /^\d+\.\d+\.\d+\.\d+$/.test(host) || host === 'localhost';
	} catch {
		return false;
	}
}

// 校验并归一化单个通道的配置；enabled 为 true 时必填项缺失会抛 Error（消息直接展示给用户）。
export function validateChannelConfig(channel, config, enabled) {
	const raw = { ...(config || {}) };

	if (channel === 'bark') {
		// Bark 只存用户自己的 key；推送服务器是全局的，由管理员在后台配
		// （site_settings.notify_bark_server，为空时用官方 https://api.day.app），不在这里校验。
		// encryptKey 是加密推送的密钥（Bark App → 推送加密里设置的那个）：
		// 填了就走加密推送（AES-CBC，密钥 16/24/32 字节），留空则明文推送。
		const normalized = {
			key: String(raw.key || '').trim(),
			encryptKey: String(raw.encryptKey || '').trim(),
			sound: normalizeBarkSound(String(raw.sound || '').trim())
		};
		if (enabled && !/^[A-Za-z0-9_-]{8,64}$/.test(normalized.key)) {
			throw new Error('Bark key 不正确，请在 Bark App 里复制');
		}
		if (normalized.encryptKey && !isValidAesKey(normalized.encryptKey)) {
			throw new Error('Bark 加密密钥长度不对，应为 16、24 或 32 个字节（对应 AES-128/192/256），请与 Bark App 里设置的一致');
		}
		return normalized;
	}

	if (channel === 'notifyme') {
		// server 留空 = 用管理员配的全局服务器（默认 https://notifyme-server.wzn556.top），
		// 自部署就填自己的地址；保存时不写死默认值，管理员改全局地址后自动生效。
		const normalized = {
			server: normalizeServerUrl(raw.server),
			uuid: String(raw.uuid || '').trim(),
			group: String(raw.group || '').trim(),
			encryptKey: String(raw.encryptKey || '').trim()
		};
		if (normalized.server && !isHttpUrl(normalized.server)) {
			throw new Error('NotifyMe 服务器地址不正确');
		}
		if (enabled && !/^[A-Za-z0-9_-]{8,64}$/.test(normalized.uuid)) {
			throw new Error('NotifyMe UUID 不正确，请在 NotifyMe App 里复制');
		}
		if (normalized.group.length > 64) {
			throw new Error('NotifyMe 分组名称太长');
		}
		if (normalized.encryptKey && !isValidAesKey(normalized.encryptKey)) {
			throw new Error('NotifyMe 加密密钥（AesKey）长度不对，应为 16、24 或 32 个字节，请与 NotifyMe App 设置里的一致');
		}
		return normalized;
	}

	if (channel === 'ntfy') {
		// server 留空 = 用管理员配的全局服务器（默认 https://ntfy.sh），自部署就填自己的地址。
		// ntfy 官方不支持端到端加密，这里不提供加密密钥字段。
		const normalized = {
			server: normalizeServerUrl(raw.server),
			topic: String(raw.topic || '').trim(),
			token: String(raw.token || '').trim(),
			priority: String(raw.priority || 'default').trim() || 'default'
		};
		if (normalized.server && !isHttpUrl(normalized.server)) {
			throw new Error('ntfy 服务器地址不正确');
		}
		if (!['min', 'low', 'default', 'high', 'urgent'].includes(normalized.priority)) {
			normalized.priority = 'default';
		}
		if (enabled && !/^[A-Za-z0-9_-]{1,64}$/.test(normalized.topic)) {
			throw new Error('ntfy topic 不正确，只能用字母、数字、- 和 _，且不要用能猜到的名字');
		}
		return normalized;
	}

	if (channel === 'webhook') {
		const retry = Number(raw.retry);
		const normalized = {
			url: String(raw.url || '').trim(),
			secret: String(raw.secret || ''),
			retry: Number.isSafeInteger(retry) && retry >= 0 && retry <= 5 ? retry : 0
		};
		if (enabled) {
			if (!normalized.url || !isHttpUrl(normalized.url)) {
				throw new Error('Webhook 地址不正确');
			}
			if (isIpHost(normalized.url)) {
				throw new Error('Webhook 不能使用 IP 地址，请填写域名');
			}
		}
		return normalized;
	}

	if (channel === 'telegram') {
		// 个人 Telegram 通道：用户填自己的 Bot Token 和 Chat ID，不用管理员配置。
		// Bot Token 形如 <数字 id>:<35 位字符>（@BotFather 发的）；Chat ID 是与自己机器人
		// 对话的数字 id（@userinfobot 可查，群聊为负数，个人为正数）。
		const normalized = {
			botToken: String(raw.botToken || '').trim(),
			chatId: String(raw.chatId || '').trim()
		};
		if (enabled) {
			if (!/^\d{5,20}:[A-Za-z0-9_-]{30,40}$/.test(normalized.botToken)) {
				throw new Error('Telegram Bot Token 不正确，请在 @BotFather 复制完整的 Token');
			}
			if (!/^-?\d{5,20}$/.test(normalized.chatId)) {
				throw new Error('Telegram Chat ID 不正确，应为纯数字（个人为正数，群聊为负数）');
			}
		}
		return normalized;
	}

	throw new Error('未知的提醒通道');
}

// 拼 NotifyMe 的 POST 请求体（官方进阶文档，照抄 cloud-mail）：
// actionType "1" + action 填站内链接，点通知直接进聊天；不填地址时 actionType "0"（只打开 NotifyMe）。
// encrypted 为 { iv } 时 title/body 已经是 AES-CBC 加密后的 base64，iv 一起发过去解密。
export function buildNotifyMePayload(config, title, body, url, encrypted) {
	const data = {
		title,
		body,
		group: config.group || '',
		bigText: false,
		id: '0',
		encryption: !!encrypted,
		invisible: false,
		actionType: url ? '1' : '0',
		action: url || ''
	};
	if (encrypted) {
		data.iv = encrypted.iv;
	}
	return {
		data: {
			uuid: config.uuid,
			ttl: 86400,
			priority: 'high',
			data
		}
	};
}
