import {
	getNotificationServers,
	normalizeNotificationServerUrl,
	updateNotificationServers,
} from "../data/site-settings.js";
import {
	maskConfig,
	NOTIFY_CHANNELS,
	parseConfig,
	unmaskConfig,
	validateChannelConfig,
} from "../integrations/notification-channels/channels.js";
import { sendTestNotification } from "../integrations/notification-channels/send.js";
import { errorResponse, parseJsonRequest } from "../utils.js";

function isNoSuchTableError(error) {
	return String(error?.message || error).includes("no such table");
}

async function loadStoredConfigs(db, userId) {
	try {
		const { results } = await db
			.prepare("SELECT channel, config FROM user_notification_channels WHERE user_id = ?")
			.bind(userId)
			.all();
		return new Map(results.map((row) => [row.channel, parseConfig(row.config)]));
	} catch (error) {
		// 表还没迁移出来（旧库）时不报错，前端仍能正常显示四个关闭的通道。
		if (isNoSuchTableError(error)) {
			return new Map();
		}
		throw error;
	}
}

// 读当前用户的全部通道配置，密钥字段脱敏后返回。
async function listUserNotificationChannels(db, userId) {
	let rows = [];
	try {
		const result = await db
			.prepare("SELECT channel, status, config FROM user_notification_channels WHERE user_id = ?")
			.bind(userId)
			.all();
		rows = result.results;
	} catch (error) {
		if (isNoSuchTableError(error)) {
			rows = [];
		} else {
			throw error;
		}
	}
	const byChannel = new Map(rows.map((row) => [row.channel, row]));
	return NOTIFY_CHANNELS.map((channel) => {
		const row = byChannel.get(channel);
		const config = row ? parseConfig(row.config) : {};
		let normalized;
		try {
			normalized = validateChannelConfig(channel, config, false);
		} catch {
			normalized = config;
		}
		return {
			channel,
			status: row ? Number(row.status) : 0,
			config: maskConfig(channel, normalized),
		};
	});
}

// 保存当前用户的通道配置：只写提交里出现的通道，密钥留空或带 ****** 时保留旧值。
async function saveUserNotificationChannels(db, userId, channels) {
	if (!Array.isArray(channels)) {
		throw new Error("参数不正确");
	}
	// 注意：这里必须读库里的原始配置来合并，不能用 list 的返回值，
	// list 里的密钥是脱敏过的（带 ******），拿它当旧值会把掩码存进去。
	const storedConfigByChannel = await loadStoredConfigs(db, userId);
	for (const item of channels) {
		if (!NOTIFY_CHANNELS.includes(item.channel)) {
			throw new Error("未知的提醒通道");
		}
		if (item.status !== 0 && item.status !== 1) {
			throw new Error("参数不正确");
		}
		const merged = unmaskConfig(item.channel, item.config, storedConfigByChannel.get(item.channel) || {});
		const normalized = validateChannelConfig(item.channel, merged, item.status === 1);
		await db
			.prepare(
				`INSERT INTO user_notification_channels (user_id, channel, status, config, updated_at)
				 VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
				 ON CONFLICT(user_id, channel) DO UPDATE SET status = excluded.status,
				     config = excluded.config, updated_at = CURRENT_TIMESTAMP`,
			)
			.bind(userId, item.channel, item.status, JSON.stringify(normalized))
			.run();
	}
	return listUserNotificationChannels(db, userId);
}

export function registerUserNotificationRoutes(app) {
	app.get("/api/me/notifications", async (c) => {
		try {
			return c.json({ channels: await listUserNotificationChannels(c.env.DB, c.get("session").userId) });
		} catch (error) {
			return errorResponse(error?.message || "读取通知设置失败", 500);
		}
	});

	app.put("/api/me/notifications", async (c) => {
		const payload = await parseJsonRequest(c.req.raw);
		try {
			const channels = await saveUserNotificationChannels(
				c.env.DB,
				c.get("session").userId,
				payload.channels,
			);
			return c.json({ channels });
		} catch (error) {
			return errorResponse(error?.message || "保存通知设置失败");
		}
	});

	// 给单个通道发一条测试提醒，返回 { ok, error }，失败时不抛错，由前端展示原因。
	// config 不传时用已存的；传了则与已存的合并（脱敏值表示保留旧值）。
	app.post("/api/me/notifications/test", async (c) => {
		const payload = await parseJsonRequest(c.req.raw);
		const channel = payload.channel;
		if (!NOTIFY_CHANNELS.includes(channel)) {
			return c.json({ ok: false, error: "未知的提醒通道" });
		}
		try {
			const stored = await loadStoredConfigs(c.env.DB, c.get("session").userId);
			const config = validateChannelConfig(
				channel,
				unmaskConfig(channel, payload.config, stored.get(channel) || {}),
				true,
			);
			const servers = await getNotificationServers(c.env.DB);
			// 测试通知同样带推送链接：点通知打开网站。回退 origin 取本次请求的 origin
			//（管理员在站内点的测试，origin 就是站点地址）。
			await sendTestNotification(channel, config, servers, new URL(c.req.url).origin);
			return c.json({ ok: true });
		} catch (error) {
			return c.json({ ok: false, error: error?.message || "发送失败" });
		}
	});
}

export function registerNotificationServerAdminRoutes(app) {
	app.get("/api/admin/notification-servers", async (c) => {
		return c.json(await getNotificationServers(c.env.DB));
	});

	app.put("/api/admin/notification-servers", async (c) => {
		const payload = await parseJsonRequest(c.req.raw);
		for (const key of ["barkServer", "notifymeServer", "ntfyServer"]) {
			if (payload[key] !== undefined && String(payload[key] || "").trim() !== "" &&
				!normalizeNotificationServerUrl(payload[key])) {
				return errorResponse("通知服务器地址不正确");
			}
		}
		if (payload.siteUrl !== undefined && String(payload.siteUrl || "").trim() !== "" &&
			!normalizeNotificationServerUrl(payload.siteUrl)) {
			return errorResponse("推送链接地址不正确");
		}
		return c.json(await updateNotificationServers(c.env.DB, payload));
	});
}
