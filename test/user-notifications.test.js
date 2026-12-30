import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import initSqlJs from 'sql.js';
import { createSession, hashPassword } from '../worker/src/auth.js';
import worker from '../worker/src/index.js';
import { createUnreadProjection, projectUnreadMessage } from '../worker/src/unread-projection.js';
import { createD1Adapter, createKvAdapter } from './support/d1.js';
import {
	decryptAesCbcBase64,
	encryptAesCbcBase64,
	isValidAesKey,
	randomAsciiIv,
} from '../worker/src/integrations/notification-channels/crypto.js';
import {
	BARK_SOUNDS,
	DEFAULT_BARK_SOUND,
	maskConfig,
	normalizeBarkSound,
	unmaskConfig,
	validateChannelConfig,
} from '../worker/src/integrations/notification-channels/channels.js';
import {
	buildNotificationContent,
	normalizeFallbackOrigin,
	resolveSiteLink,
	sendBark,
	sendNtfy,
	sendNotifyMe,
	sendTelegram,
} from '../worker/src/integrations/notification-channels/send.js';

const SQL = await initSqlJs();
const schema = readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8');
const password = await hashPassword('password');

function mockFetch(t, handler) {
	const requests = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		requests.push({ url: String(url), init });
		return handler(requests.length, { url: String(url), init });
	};
	t.after(() => { globalThis.fetch = originalFetch; });
	return requests;
}

async function harness() {
	const database = new SQL.Database();
	database.exec(schema);
	for (const name of ['admin', 'alice', 'bob']) {
		database.run(
			'INSERT INTO users (username, display_name, password_hash, password_salt) VALUES (?, ?, ?, ?)',
			[name, name, password.hash, password.salt],
		);
	}
	database.run('UPDATE users SET is_super_admin = 1 WHERE id = 1');
	const env = { DB: createD1Adapter(database), SESSIONS: createKvAdapter() };
	const admin = await createSession(env, {
		id: 1, username: 'admin', display_name: 'admin', is_super_admin: 1, session_version: 0,
	});
	const alice = await createSession(env, {
		id: 2, username: 'alice', display_name: 'alice', is_super_admin: 0, session_version: 0,
	});
	async function request(path, { token = alice.token, method = 'GET', body } = {}) {
		const response = await worker.fetch(new Request(`https://edgechat.test/api${path}`, {
			method,
			headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		}), env, {});
		return { status: response.status, payload: await response.json() };
	}
	return { database, env, admin, alice, request };
}

test('加密：AES-CBC 密钥长度与随机 IV 往返', async () => {
	assert.equal(isValidAesKey('1234567890123456'), true);
	assert.equal(isValidAesKey('123456789012345678901234'), true);
	assert.equal(isValidAesKey('12345678901234567890123456789012'), true);
	assert.equal(isValidAesKey('short'), false);
	assert.equal(isValidAesKey(''), false);
	const iv = randomAsciiIv();
	assert.equal(iv.length, 16);
	assert.match(iv, /^[A-Za-z0-9]{16}$/);
	assert.notEqual(randomAsciiIv(), randomAsciiIv());
	const key = '1234567890123456';
	const ciphertext = await encryptAesCbcBase64(key, iv, '{"title":"你好","body":"世界"}');
	assert.equal(await decryptAesCbcBase64(key, iv, ciphertext), '{"title":"你好","body":"世界"}');
});

test('声音：Bark 声音列表与默认声音', () => {
	assert.equal(BARK_SOUNDS.length, 32);
	assert.ok(BARK_SOUNDS.includes('minuet'));
	assert.ok(BARK_SOUNDS.includes('newsflash'));
	assert.equal(new Set(BARK_SOUNDS).size, BARK_SOUNDS.length);
	assert.equal(DEFAULT_BARK_SOUND, 'minuet');
	assert.equal(normalizeBarkSound('newsflash'), 'newsflash');
	assert.equal(normalizeBarkSound('不存在的声音'), 'minuet');
	assert.equal(normalizeBarkSound(''), 'minuet');
});

test('配置：脱敏只露前 4 位，合并时留空或掩码保留旧值', () => {
	assert.deepEqual(
		maskConfig('bark', { key: 'abcdef123456', encryptKey: '1234567890123456', sound: 'minuet' }),
		{ key: 'abcd******', encryptKey: '1234******', sound: 'minuet' },
	);
	assert.deepEqual(
		maskConfig('ntfy', { server: 'https://ntfy.sh', topic: 'mytopic', token: 'tokentoken' }),
		{ server: 'https://ntfy.sh', topic: 'mytopic', token: 'toke******' },
	);
	const stored = { key: 'original-key-123', encryptKey: '1234567890123456', sound: 'bell' };
	assert.deepEqual(
		unmaskConfig('bark', { key: 'orig******', encryptKey: '', sound: 'newsflash' }, stored),
		{ key: 'original-key-123', encryptKey: '1234567890123456', sound: 'newsflash' },
	);
	assert.deepEqual(
		unmaskConfig('bark', { key: 'brand-new-key-9' }, stored),
		{ key: 'brand-new-key-9', encryptKey: '1234567890123456', sound: 'bell' },
	);
	assert.deepEqual(unmaskConfig('bark', { key: '' }, {}), {});
	assert.deepEqual(
		maskConfig('telegram', { botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '123456789' }),
		{ botToken: '1234******', chatId: '123456789' },
	);
	assert.deepEqual(
		unmaskConfig('telegram', { botToken: '1234******', chatId: '987654321' }, { botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '123456789' }),
		{ botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '987654321' },
	);
	assert.deepEqual(unmaskConfig('telegram', { botToken: '' }, {}), {});
});

test('配置：各通道校验与归一化', () => {
	assert.throws(() => validateChannelConfig('bark', { key: 'short' }, true), /Bark key 不正确/);
	assert.deepEqual(validateChannelConfig('bark', { key: 'short' }, false), { key: 'short', encryptKey: '', sound: 'minuet' });
	assert.throws(() => validateChannelConfig('bark', { key: 'validkey123', encryptKey: 'bad' }, true), /加密密钥长度不对/);
	assert.equal(validateChannelConfig('bark', { key: 'validkey123', sound: 'nope' }, true).sound, 'minuet');
	assert.deepEqual(validateChannelConfig('notifyme', { uuid: 'uuid-1234', server: 'https://self.example.test/' }, true), {
		server: 'https://self.example.test', uuid: 'uuid-1234', group: '', encryptKey: '',
	});
	assert.equal(validateChannelConfig('notifyme', { uuid: 'uuid-1234' }, true).server, '');
	assert.throws(() => validateChannelConfig('notifyme', { uuid: 'x' }, true), /NotifyMe UUID 不正确/);
	assert.throws(() => validateChannelConfig('notifyme', { uuid: 'uuid-1234', server: 'ftp://x' }, true), /服务器地址不正确/);
	assert.equal(validateChannelConfig('ntfy', { topic: 'abc', priority: 'bogus' }, true).priority, 'default');
	assert.throws(() => validateChannelConfig('ntfy', { topic: 'bad topic!' }, true), /ntfy topic 不正确/);
	assert.throws(() => validateChannelConfig('webhook', {}, true), /未知的提醒通道/);
	assert.deepEqual(validateChannelConfig('telegram', { botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '123456789' }, true), {
		botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '123456789',
	});
	assert.throws(() => validateChannelConfig('telegram', { botToken: 'not-a-token', chatId: '123456789' }, true), /Bot Token 不正确/);
	assert.throws(() => validateChannelConfig('telegram', { botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: 'abc' }, true), /Chat ID 不正确/);
	assert.deepEqual(validateChannelConfig('telegram', { botToken: '', chatId: '' }, false), { botToken: '', chatId: '' });
	assert.throws(() => validateChannelConfig('unknown', {}, true), /未知的提醒通道/);
});

test('内容：标题 + 8 字符预览 + 站内链接', () => {
	const content = buildNotificationContent({
		kind: 'dm',
		room: { id: 10, kind: 'dm', name: '' },
		message: {
			content: '你好世界这是一条很长的测试消息内容',
			sender: { displayName: 'Alice' },
			attachment: { key: 'file/1' },
		},
		link: 'https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10',
	});
	assert.equal(content.title, 'Alice');
	assert.equal(content.preview, '你好世界这是一条…');
	assert.equal(content.body, '你好世界这是一条…\n[有附件，请在站内查看]\n打开 SkyChat 查看：https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10');
	const mention = buildNotificationContent({
		kind: 'mention',
		room: { id: 11, kind: 'public', name: 'Team' },
		message: { content: 'hi', sender: { displayName: 'Bob' }, attachment: null },
		link: '',
	});
	assert.equal(mention.title, 'Team · Bob');
	assert.equal(mention.body, 'hi');
});

test('内容：发全文开关开且有链接时发全文，无链接时仍只发短预览', () => {
	const base = {
		kind: 'dm',
		room: { id: 10, kind: 'dm', name: '' },
		message: {
			content: '你好世界这是一条很长的测试消息内容',
			sender: { displayName: 'Alice' },
			attachment: null,
		},
	};
	const withLink = buildNotificationContent({
		...base,
		link: 'https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10',
		fullText: true,
	});
	assert.equal(
		withLink.body,
		'你好世界这是一条很长的测试消息内容\n打开 SkyChat 查看：https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10',
	);
	// 开关开但没有可用链接时仍只发短预览。
	const noLink = buildNotificationContent({ ...base, link: '', fullText: true });
	assert.equal(noLink.body, '你好世界这是一条…');
	// 开关关（默认）时有链接也只发预览。
	const off = buildNotificationContent({
		...base,
		link: 'https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10',
		fullText: false,
	});
	assert.equal(off.body, '你好世界这是一条…\n打开 SkyChat 查看：https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10');
});

test('发送：Bark 明文与加密请求体', async (t) => {
	const requests = mockFetch(t, () => Response.json({}));
	await sendBark({ key: 'testkey123', sound: 'newsflash' }, 'Alice', '你好世界这是一条…', '', 'https://api.day.app');
	assert.equal(requests[0].url, 'https://api.day.app/push');
	assert.deepEqual(JSON.parse(requests[0].init.body), {
		device_key: 'testkey123', title: 'Alice', body: '你好世界这是一条…', sound: 'newsflash',
	});
	await sendBark(
		{ key: 'testkey123', encryptKey: '1234567890123456', sound: 'minuet' },
		'Alice', 'hello', 'https://chat.example.test/', 'https://bark.example.test',
	);
	const encrypted = JSON.parse(requests[1].init.body);
	assert.equal(encrypted.device_key, 'testkey123');
	assert.equal(encrypted.title, undefined);
	assert.match(encrypted.iv, /^[A-Za-z0-9]{16}$/);
	assert.equal(
		await decryptAesCbcBase64('1234567890123456', encrypted.iv, encrypted.ciphertext),
		JSON.stringify({ title: 'Alice', body: 'hello', sound: 'minuet', url: 'https://chat.example.test/' }),
	);
});

test('发送：NotifyMe 请求体与加密共用一个 IV', async (t) => {
	const requests = mockFetch(t, () => Response.json({ isSuccess: true }));
	await sendNotifyMe({ uuid: 'uuid-1234', group: 'edgechat' }, 'Alice', 'hello', '', 'https://notifyme-server.wzn556.top');
	const payload = JSON.parse(requests[0].init.body);
	assert.equal(payload.data.uuid, 'uuid-1234');
	assert.equal(payload.data.ttl, 86400);
	assert.equal(payload.data.priority, 'high');
	assert.equal(payload.data.data.title, 'Alice');
	assert.equal(payload.data.data.body, 'hello');
	assert.equal(payload.data.data.group, 'edgechat');
	assert.equal(payload.data.data.encryption, false);
	assert.equal(payload.data.data.actionType, '0');
	assert.equal(payload.data.data.action, '');
	await sendNotifyMe(
		{ uuid: 'uuid-1234', encryptKey: '1234567890123456' },
		'Alice', 'hello', 'https://chat.example.test/', 'https://notifyme.example.test',
	);
	const encrypted = JSON.parse(requests[1].init.body);
	assert.equal(encrypted.data.data.encryption, true);
	assert.equal(encrypted.data.data.actionType, '1');
	assert.equal(encrypted.data.data.action, 'https://chat.example.test/');
	assert.ok(encrypted.data.data.iv);
	assert.equal(await decryptAesCbcBase64('1234567890123456', encrypted.data.data.iv, encrypted.data.data.title), 'Alice');
	assert.equal(await decryptAesCbcBase64('1234567890123456', encrypted.data.data.iv, encrypted.data.data.body), 'hello');
});

test('发送：NotifyMe 明确返回失败时报错', async (t) => {
	mockFetch(t, () => Response.json({ isSuccess: false, message: 'bad uuid' }));
	await assert.rejects(
		sendNotifyMe({ uuid: 'uuid-1234' }, 't', 'b', '', 'https://notifyme-server.wzn556.top'),
		/NotifyMe 返回失败/,
	);
});

test('发送：ntfy 请求体与 Bearer token，不加密', async (t) => {
	const requests = mockFetch(t, () => Response.json({}));
	await sendNtfy(
		{ topic: 'mytopic', token: 'tokentoken', priority: 'high' },
		'Alice', 'hello', 'https://chat.example.test/', 'https://ntfy.example.test',
	);
	assert.equal(requests[0].url, 'https://ntfy.example.test');
	assert.equal(requests[0].init.headers.Authorization, 'Bearer tokentoken');
	assert.deepEqual(JSON.parse(requests[0].init.body), {
		topic: 'mytopic', title: 'Alice', message: 'hello', priority: 'high',
		tags: ['skychat'], click: 'https://chat.example.test/',
	});
});

test('发送：Telegram 用自己的 Bot 发给自己的 Chat ID，失败时报错', async (t) => {
	const requests = mockFetch(t, (n) => n === 1
		? Response.json({ ok: true })
		: new Response('Forbidden: bot was blocked by the user', { status: 403 }));
	await sendTelegram({ botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '123456789' }, 'Alice', '你好世界这是一条…');
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, 'https://api.telegram.org/bot123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/sendMessage');
	assert.deepEqual(JSON.parse(requests[0].init.body), { chat_id: '123456789', text: 'Alice\n你好世界这是一条…' });
	await assert.rejects(
		() => sendTelegram({ botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '123456789' }, 'Alice', 'hi'),
		/status: 403/,
	);
});

test('API：读取默认全关，保存后密钥脱敏，掩码提交保留旧值', async (t) => {
	const { request } = await harness();
	const empty = await request('/me/notifications');
	assert.equal(empty.status, 200);
	assert.deepEqual(empty.payload.channels.map((c) => c.channel), ['bark', 'notifyme', 'ntfy', 'telegram']);
	assert.ok(empty.payload.channels.every((c) => c.status === 0));
	assert.deepEqual(empty.payload.channels[0].config, { key: '', encryptKey: '', sound: 'minuet' });

	const saved = await request('/me/notifications', {
		method: 'PUT',
		body: { channels: [{ channel: 'bark', status: 1, config: { key: 'testkey123', encryptKey: '', sound: 'newsflash' } }] },
	});
	assert.equal(saved.status, 200);
	assert.equal(saved.payload.channels[0].status, 1);
	assert.equal(saved.payload.channels[0].config.key, 'test******');
	assert.equal(saved.payload.channels[0].config.sound, 'newsflash');

	const masked = saved.payload.channels[0].config;
	const resaved = await request('/me/notifications', {
		method: 'PUT',
		body: { channels: [{ channel: 'bark', status: 1, config: { ...masked, sound: 'bell' } }] },
	});
	assert.equal(resaved.status, 200);
	assert.equal(resaved.payload.channels[0].config.key, 'test******');

	// 脱敏值提交后，库里仍是原始 key：测试接口发出的 device_key 必须是原值。
	const requests = mockFetch(t, () => Response.json({}));
	const tested = await request('/me/notifications/test', { method: 'POST', body: { channel: 'bark' } });
	assert.deepEqual(tested.payload, { ok: true });
	assert.equal(JSON.parse(requests[0].init.body).device_key, 'testkey123');
});

test('API：校验失败返回 400，测试接口失败返回 ok:false 不抛错', async (t) => {
	const { request } = await harness();
	const bad = await request('/me/notifications', {
		method: 'PUT',
		body: { channels: [{ channel: 'bark', status: 1, config: { key: 'short' } }] },
	});
	assert.equal(bad.status, 400);
	assert.match(bad.payload.error, /Bark key 不正确/);

	const unknown = await request('/me/notifications', {
		method: 'PUT',
		body: { channels: [{ channel: 'signal', status: 1, config: {} }] },
	});
	assert.equal(unknown.status, 400);
	assert.match(unknown.payload.error, /未知的提醒通道/);

	mockFetch(t, () => new Response('bad gateway', { status: 502 }));
	const failed = await request('/me/notifications/test', {
		method: 'POST',
		body: { channel: 'bark', config: { key: 'short' } },
	});
	assert.deepEqual(failed.payload.ok, false);
	assert.match(failed.payload.error, /Bark key 不正确/);

	const noChannel = await request('/me/notifications/test', { method: 'POST', body: { channel: 'signal' } });
	assert.deepEqual(noChannel.payload, { ok: false, error: '未知的提醒通道' });

	// 未配必填项时测试接口同样返回 ok:false。
	const missing = await request('/me/notifications/test', { method: 'POST', body: { channel: 'ntfy' } });
	assert.equal(missing.payload.ok, false);
	assert.match(missing.payload.error, /ntfy topic 不正确/);
});

test('API：Telegram 通道保存后 Token 脱敏、Chat ID 明文，测试发送用原值', async (t) => {
	const { request } = await harness();
	const saved = await request('/me/notifications', {
		method: 'PUT',
		body: { channels: [{ channel: 'telegram', status: 1, config: { botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '123456789' } }] },
	});
	assert.equal(saved.status, 200);
	const telegram = saved.payload.channels.find((c) => c.channel === 'telegram');
	assert.equal(telegram.status, 1);
	assert.equal(telegram.config.botToken, '1234******');
	assert.equal(telegram.config.chatId, '123456789');

	// 脱敏值提交后，库里仍是原始 Token：测试接口发出的请求必须用原值。
	const requests = mockFetch(t, (n) => n === 1
		? Response.json({ ok: true })
		: new Response('Forbidden: bot was blocked by the user', { status: 403 }));
	const tested = await request('/me/notifications/test', { method: 'POST', body: { channel: 'telegram' } });
	assert.deepEqual(tested.payload, { ok: true });
	assert.equal(requests[0].url, 'https://api.telegram.org/bot123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/sendMessage');
	assert.deepEqual(JSON.parse(requests[0].init.body), { chat_id: '123456789', text: 'SkyChat 测试通知\n这是一条测试通知，说明该通道已接通。\n打开 SkyChat 查看：https://edgechat.test' });

	// Bot API 报错时测试接口返回 ok:false，不抛错。
	const failed = await request('/me/notifications/test', { method: 'POST', body: { channel: 'telegram' } });
	assert.equal(failed.payload.ok, false);
	assert.match(failed.payload.error, /status: 403/);
});

test('API：管理员通知服务器读写走 RBAC，空值恢复默认', async () => {
	const { request, admin } = await harness();
	const defaults = await request('/admin/notification-servers', { token: admin.token });
	assert.equal(defaults.status, 200);
	assert.deepEqual(defaults.payload, {
		barkServer: 'https://api.day.app',
		notifymeServer: 'https://notifyme-server.wzn556.top',
		ntfyServer: 'https://ntfy.sh',
		siteUrl: '',
		fullText: false,
	});

	const forbidden = await request('/admin/notification-servers');
	assert.equal(forbidden.status, 403);

	const saved = await request('/admin/notification-servers', {
		token: admin.token, method: 'PUT',
		body: { barkServer: 'https://bark.example.test/', notifymeServer: 'https://notifyme.example.test', siteUrl: 'bfk.de5.net', fullText: true },
	});
	assert.equal(saved.status, 200);
	assert.equal(saved.payload.barkServer, 'https://bark.example.test');
	assert.equal(saved.payload.notifymeServer, 'https://notifyme.example.test');
	assert.equal(saved.payload.ntfyServer, 'https://ntfy.sh');
	assert.equal(saved.payload.siteUrl, 'https://bfk.de5.net');
	assert.equal(saved.payload.fullText, true);

	const invalid = await request('/admin/notification-servers', {
		token: admin.token, method: 'PUT',
		body: { ntfyServer: 'not a url with spaces' },
	});
	assert.equal(invalid.status, 400);

	const invalidSiteUrl = await request('/admin/notification-servers', {
		token: admin.token, method: 'PUT',
		body: { siteUrl: 'not a url with spaces' },
	});
	assert.equal(invalidSiteUrl.status, 400);
	assert.match(invalidSiteUrl.payload.error, /推送链接地址不正确/);

	const reset = await request('/admin/notification-servers', {
		token: admin.token, method: 'PUT',
		body: { barkServer: '' },
	});
	assert.equal(reset.payload.barkServer, 'https://api.day.app');
});

test('触发：DM 全推、群聊仅 @ 推、普通群聊不推', async (t) => {
	const database = new SQL.Database();
	t.after(() => database.close());
	database.exec(schema);
	for (const [id, name] of [[1, 'alice'], [2, 'bob']]) {
		database.run(
			'INSERT INTO users (id, username, display_name, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)',
			[id, name, name, 'hash', 'salt'],
		);
	}
	database.run("INSERT INTO channels (id, kind, name) VALUES (10, 'dm', ''), (11, 'public', 'Team')");
	database.run('INSERT INTO channel_members (channel_id, user_id) VALUES (10, 1), (10, 2), (11, 1), (11, 2)');
	database.run(`INSERT INTO user_notification_channels (user_id, channel, status, config) VALUES
		(2, 'bark', 1, '{"key":"testkey123","sound":"minuet"}')`);
	const env = { DB: createD1Adapter(database), SESSIONS: createKvAdapter() };
	const requests = mockFetch(t, () => Response.json({}));
	const message = (mentionUserIds = []) => ({
		id: 5,
		content: '你好世界这是一条很长的测试消息内容',
		mentionUserIds,
		sender: { displayName: 'Alice' },
		attachment: null,
		createdAt: '2026-12-29 00:00:00',
	});

	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message: message() });
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, 'https://api.day.app/push');
	assert.equal(JSON.parse(requests[0].init.body).title, 'Alice');
	assert.equal(JSON.parse(requests[0].init.body).body, '你好世界这是一条…');

	// 1 分钟内同一收件人同一通道只打扰一次：第二条私信不再外发。
	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message: message() });
	assert.equal(requests.length, 1);

	// 群聊无 @ 不推；@ 到才推。
	await projectUnreadMessage(env, { room: { id: 11, kind: 'public', name: 'Team' }, senderId: 1, message: message() });
	assert.equal(requests.length, 1);
	database.run("UPDATE user_notification_channels SET last_notified_at = '1970-01-01 00:00:00'");
	await projectUnreadMessage(env, { room: { id: 11, kind: 'public', name: 'Team' }, senderId: 1, message: message([2]) });
	assert.equal(requests.length, 2);
	assert.equal(JSON.parse(requests[1].init.body).title, 'Team · Alice');

	// 拉黑后 DM 不推。
	database.run("UPDATE user_notification_channels SET last_notified_at = '1970-01-01 00:00:00'");
	database.run('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (2, 1)');
	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message: message() });
	assert.equal(requests.length, 2);
});

test('触发：Telegram 个人通道 DM 全推、1 分钟内节流', async (t) => {
	const database = new SQL.Database();
	t.after(() => database.close());
	database.exec(schema);
	for (const [id, name] of [[1, 'alice'], [2, 'bob']]) {
		database.run(
			'INSERT INTO users (id, username, display_name, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)',
			[id, name, name, 'hash', 'salt'],
		);
	}
	database.run("INSERT INTO channels (id, kind, name) VALUES (10, 'dm', '')");
	database.run('INSERT INTO channel_members (channel_id, user_id) VALUES (10, 1), (10, 2)');
	database.run(`INSERT INTO user_notification_channels (user_id, channel, status, config) VALUES
		(2, 'telegram', 1, '{"botToken":"123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","chatId":"123456789"}')`);
	const env = { DB: createD1Adapter(database), SESSIONS: createKvAdapter() };
	const requests = mockFetch(t, () => Response.json({ ok: true }));
	const message = () => ({
		id: 5,
		content: '你好世界这是一条很长的测试消息内容',
		mentionUserIds: [],
		sender: { displayName: 'Alice' },
		attachment: null,
		createdAt: '2026-12-29 00:00:00',
	});

	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message: message() });
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, 'https://api.telegram.org/bot123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/sendMessage');
	assert.deepEqual(JSON.parse(requests[0].init.body), { chat_id: '123456789', text: 'Alice\n你好世界这是一条…' });

	// 1 分钟内同一收件人同一通道只打扰一次：第二条私信不再外发。
	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message: message() });
	assert.equal(requests.length, 1);
});

test('触发：推送链接已配时各通道 payload 带该地址', async (t) => {
	const database = new SQL.Database();
	t.after(() => database.close());
	database.exec(schema);
	for (const [id, name] of [[1, 'alice'], [2, 'bob']]) {
		database.run(
			'INSERT INTO users (id, username, display_name, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)',
			[id, name, name, 'hash', 'salt'],
		);
	}
	database.run("INSERT INTO channels (id, kind, name) VALUES (10, 'dm', '')");
	database.run('INSERT INTO channel_members (channel_id, user_id) VALUES (10, 1), (10, 2)');
	database.run("INSERT INTO site_settings (setting_key, setting_value) VALUES ('notify_site_url', 'https://chat.example.test')");
	database.run(`INSERT INTO user_notification_channels (user_id, channel, status, config) VALUES
		(2, 'bark', 1, '{"key":"testkey123","sound":"minuet"}'),
		(2, 'notifyme', 1, '{"uuid":"uuid-1234"}'),
		(2, 'ntfy', 1, '{"topic":"mytopic"}'),
		(2, 'telegram', 1, '{"botToken":"123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","chatId":"123456789"}')`);
	const env = { DB: createD1Adapter(database), SESSIONS: createKvAdapter() };
	const requests = mockFetch(t, () => Response.json({ ok: true }));
	const message = {
		id: 5,
		content: '你好世界这是一条很长的测试消息内容',
		mentionUserIds: [],
		sender: { displayName: 'Alice' },
		attachment: null,
		createdAt: '2026-12-29 00:00:00',
	};
	const deepLink = 'https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10';

	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message });
	assert.equal(requests.length, 4);
	const byUrl = Object.fromEntries(requests.map((request) => [request.url, JSON.parse(request.init.body)]));
	assert.equal(byUrl['https://api.day.app/push'].url, deepLink);
	assert.equal(byUrl['https://api.day.app/push'].body, `你好世界这是一条…\n打开 SkyChat 查看：${deepLink}`);
	assert.equal(byUrl['https://notifyme-server.wzn556.top'].data.data.actionType, '1');
	assert.equal(byUrl['https://notifyme-server.wzn556.top'].data.data.action, deepLink);
	assert.equal(byUrl['https://ntfy.sh'].click, deepLink);
	assert.equal(byUrl['https://api.telegram.org/bot123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/sendMessage'].text,
		`Alice\n你好世界这是一条…\n打开 SkyChat 查看：${deepLink}`);
});

test('触发：推送链接未配时回退到请求 origin，再没有就不带链接', async (t) => {
	const database = new SQL.Database();
	t.after(() => database.close());
	database.exec(schema);
	for (const [id, name] of [[1, 'alice'], [2, 'bob']]) {
		database.run(
			'INSERT INTO users (id, username, display_name, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)',
			[id, name, name, 'hash', 'salt'],
		);
	}
	database.run("INSERT INTO channels (id, kind, name) VALUES (10, 'dm', '')");
	database.run('INSERT INTO channel_members (channel_id, user_id) VALUES (10, 1), (10, 2)');
	database.run(`INSERT INTO user_notification_channels (user_id, channel, status, config) VALUES
		(2, 'bark', 1, '{"key":"testkey123","sound":"minuet"}')`);
	const env = { DB: createD1Adapter(database), SESSIONS: createKvAdapter() };
	const requests = mockFetch(t, () => Response.json({}));
	const message = {
		id: 5,
		content: '你好世界这是一条很长的测试消息内容',
		mentionUserIds: [],
		sender: { displayName: 'Alice' },
		attachment: null,
		createdAt: '2026-12-29 00:00:00',
	};

	// 回退 origin 可用：深链取该 origin。
	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message, origin: 'https://chat.example.test/' });
	assert.equal(requests.length, 1);
	assert.equal(JSON.parse(requests[0].init.body).url, 'https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10');

	// origin 是 DO 内部地址时不带链接；没有 origin 时也不带链接。
	database.run("UPDATE user_notification_channels SET last_notified_at = '1970-01-01 00:00:00'");
	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message, origin: 'https://cfchat.internal/client-action' });
	assert.equal(requests.length, 2);
	assert.equal(JSON.parse(requests[1].init.body).url, undefined);
	assert.equal(JSON.parse(requests[1].init.body).body, '你好世界这是一条…');

	database.run("UPDATE user_notification_channels SET last_notified_at = '1970-01-01 00:00:00'");
	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message });
	assert.equal(requests.length, 3);
	assert.equal(JSON.parse(requests[2].init.body).url, undefined);
});

test('触发：发全文开关开且有链接时发全文，关时或无链接时只发预览', async (t) => {
	const database = new SQL.Database();
	t.after(() => database.close());
	database.exec(schema);
	for (const [id, name] of [[1, 'alice'], [2, 'bob']]) {
		database.run(
			'INSERT INTO users (id, username, display_name, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)',
			[id, name, name, 'hash', 'salt'],
		);
	}
	database.run("INSERT INTO channels (id, kind, name) VALUES (10, 'dm', '')");
	database.run('INSERT INTO channel_members (channel_id, user_id) VALUES (10, 1), (10, 2)');
	database.run("INSERT INTO site_settings (setting_key, setting_value) VALUES ('notify_site_url', 'https://chat.example.test')");
	database.run("INSERT INTO site_settings (setting_key, setting_value) VALUES ('notify_full_text', '1')");
	database.run(`INSERT INTO user_notification_channels (user_id, channel, status, config) VALUES
		(2, 'bark', 1, '{"key":"testkey123","sound":"minuet"}')`);
	const env = { DB: createD1Adapter(database), SESSIONS: createKvAdapter() };
	const requests = mockFetch(t, () => Response.json({}));
	const message = {
		id: 5,
		content: '你好世界这是一条很长的测试消息内容',
		mentionUserIds: [],
		sender: { displayName: 'Alice' },
		attachment: null,
		createdAt: '2026-12-29 00:00:00',
	};
	const deepLink = 'https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10';

	// 开关开且有链接：发全文。
	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message });
	assert.equal(requests.length, 1);
	assert.equal(JSON.parse(requests[0].init.body).body, `你好世界这是一条很长的测试消息内容\n打开 SkyChat 查看：${deepLink}`);

	// 开关关：只发预览。
	database.run("UPDATE site_settings SET setting_value = '0' WHERE setting_key = 'notify_full_text'");
	database.run("UPDATE user_notification_channels SET last_notified_at = '1970-01-01 00:00:00'");
	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message });
	assert.equal(requests.length, 2);
	assert.equal(JSON.parse(requests[1].init.body).body, `你好世界这是一条…\n打开 SkyChat 查看：${deepLink}`);

	// 开关开但没有可用链接：仍只发短预览。
	database.run("UPDATE site_settings SET setting_value = '1' WHERE setting_key = 'notify_full_text'");
	database.run("DELETE FROM site_settings WHERE setting_key = 'notify_site_url'");
	database.run("UPDATE user_notification_channels SET last_notified_at = '1970-01-01 00:00:00'");
	await projectUnreadMessage(env, { room: { id: 10, kind: 'dm', name: '' }, senderId: 1, message });
	assert.equal(requests.length, 3);
	assert.equal(JSON.parse(requests[2].init.body).body, '你好世界这是一条…');
	assert.equal(JSON.parse(requests[2].init.body).url, undefined);
});

test('推送链接解析：配置优先、origin 回退、非法 origin 滤掉', () => {
	const room = { id: 10, kind: 'dm' };
	assert.equal(
		resolveSiteLink({ siteUrl: 'https://chat.example.test', fallbackOrigin: 'https://other.example.test', room }),
		'https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10',
	);
	assert.equal(
		resolveSiteLink({ siteUrl: 'bfk.de5.net', room }),
		'https://bfk.de5.net/?notificationRoomKind=dm&notificationRoomId=10',
	);
	assert.equal(
		resolveSiteLink({ siteUrl: '', fallbackOrigin: 'https://chat.example.test/', room }),
		'https://chat.example.test/?notificationRoomKind=dm&notificationRoomId=10',
	);
	assert.equal(
		resolveSiteLink({ siteUrl: 'https://chat.example.test' }),
		'https://chat.example.test',
	);
	assert.equal(resolveSiteLink({ siteUrl: '', fallbackOrigin: '', room }), '');
	assert.equal(resolveSiteLink({}), '');
	assert.equal(normalizeFallbackOrigin('https://chat.example.test/some/path'), 'https://chat.example.test');
	assert.equal(normalizeFallbackOrigin('http://chat.example.test'), '');
	assert.equal(normalizeFallbackOrigin('https://cfchat.internal/client-action'), '');
	assert.equal(normalizeFallbackOrigin('https://localhost:8787'), '');
	assert.equal(normalizeFallbackOrigin('not a url'), '');
	assert.equal(normalizeFallbackOrigin(''), '');
});

test('触发：投影注入可替换通知渠道，条件不变', async () => {
	const calls = [];
	const project = createUnreadProjection({
		async countUnread() { return 0; },
		async countMentions() { return 0; },
		async listMemberIds() { return [1, 2]; },
		async notifyInbox() {},
		async notifyChannels(_env, args) { calls.push(args); },
	});
	await project({ DB: {} }, {
		room: { id: 4, kind: 'public', name: 'Team' },
		senderId: 1,
		message: { id: 8, content: '@bob hello', mentionUserIds: [2], sender: { displayName: 'Alice' } },
	});
	assert.equal(calls.length, 1);
	assert.equal(calls[0].kind, 'mention');
	assert.equal(calls[0].userId, 2);
});
