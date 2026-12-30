import { normalizeSiteFileForStorage, siteFileUrlFromStored } from "../site-icon.js";
import { normalizeSiteColorTheme } from "../../../shared/site-theme.ts";

function upsertSetting(db, key, value) {
	return db
		.prepare(
			`INSERT INTO site_settings (setting_key, setting_value, updated_at)
			 VALUES (?, ?, CURRENT_TIMESTAMP)
			 ON CONFLICT(setting_key) DO UPDATE
			 SET setting_value = excluded.setting_value,
			     updated_at = CURRENT_TIMESTAMP`,
		)
		.bind(key, value);
}

// 外部链接只接受完整 URL：管理员手填裸域名时补 https://，避免前端解析成站内相对地址。
export function normalizeSiteExternalUrl(value) {
	const raw = String(value || "").trim();
	if (!raw) return "";
	try {
		const url = new URL(raw);
		return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
	} catch {
		try {
			return new URL(`https://${raw}`).href;
		} catch {
			return "";
		}
	}
}

export async function getSiteSettings(db) {
	const { results } = await db
		.prepare("SELECT setting_key, setting_value FROM site_settings")
		.all();
	const map = Object.fromEntries(
		results.map((row) => [row.setting_key, row.setting_value]),
	);
	return {
		siteName: String(map.site_name || "SkyChat"),
		siteIconUrl: siteFileUrlFromStored(map.site_icon_url),
		loginBgUrl: siteFileUrlFromStored(map.site_login_bg_url),
		newsUrl: String(map.site_news_url || "").trim(),
		mailUrl: String(map.site_mail_url || "").trim(),
		colorTheme: normalizeSiteColorTheme(map.site_color_theme),
	};
}

export async function updateSiteSettings(
	db,
	{ siteName, siteIconUrl, loginBgUrl, newsUrl, mailUrl, colorTheme, siteOrigin = "" },
) {	const statements = [];
	if (siteName !== undefined) {
		statements.push(
			upsertSetting(db, "site_name", String(siteName || "SkyChat").trim() || "SkyChat"),
		);
	}
	if (siteIconUrl !== undefined) {
		statements.push(
			upsertSetting(db, "site_icon_url", normalizeSiteFileForStorage(siteIconUrl, [siteOrigin])),
		);
	}
	if (loginBgUrl !== undefined) {
		statements.push(
			upsertSetting(
				db,
				"site_login_bg_url",
				normalizeSiteFileForStorage(loginBgUrl, [siteOrigin]),
			),
		);
	}
	if (newsUrl !== undefined) {
		statements.push(upsertSetting(db, "site_news_url", normalizeSiteExternalUrl(newsUrl)));
	}
	if (mailUrl !== undefined) {
		statements.push(upsertSetting(db, "site_mail_url", normalizeSiteExternalUrl(mailUrl)));
	}
	if (colorTheme !== undefined) {
		statements.push(upsertSetting(db, "site_color_theme", colorTheme));
	}
	if (statements.length) {
		await db.batch(statements);
	}
	return getSiteSettings(db);
}

// 个人推送通知的全局配置（Bark / NotifyMe / ntfy 服务器 + 推送链接）：管理员在后台配，
// 存在 site_settings 里。注意 getSiteSettings() 的公开返回对象里不加这些字段，
// 它们只走管理员接口读；用户在个人配置里填了自部署地址时优先用个人的。
export const NOTIFY_SERVER_DEFAULTS = {
	barkServer: "https://api.day.app",
	notifymeServer: "https://notifyme-server.wzn556.top",
	ntfyServer: "https://ntfy.sh",
};

const NOTIFY_SERVER_KEYS = {
	barkServer: "notify_bark_server",
	notifymeServer: "notify_notifyme_server",
	ntfyServer: "notify_ntfy_server",
	siteUrl: "notify_site_url",
	fullText: "notify_full_text",
};

export async function getNotificationServers(db) {
	const { results } = await db
		.prepare(
			"SELECT setting_key, setting_value FROM site_settings WHERE setting_key IN ('notify_bark_server', 'notify_notifyme_server', 'notify_ntfy_server', 'notify_site_url', 'notify_full_text')",
		)
		.all();
	const map = Object.fromEntries(
		results.map((row) => [row.setting_key, row.setting_value]),
	);
	return {
		barkServer:
			String(map.notify_bark_server || "").trim() || NOTIFY_SERVER_DEFAULTS.barkServer,
		notifymeServer:
			String(map.notify_notifyme_server || "").trim() ||
			NOTIFY_SERVER_DEFAULTS.notifymeServer,
		ntfyServer:
			String(map.notify_ntfy_server || "").trim() || NOTIFY_SERVER_DEFAULTS.ntfyServer,
		// 推送链接（点通知打开的站点地址）：管理员在后台“推送通知”页配置；
		// 留空表示未配置，发送时回退到本次请求的 origin，再没有就不带链接。
		siteUrl: normalizeNotificationServerUrl(map.notify_site_url || ""),
		// 发全文开关：管理员在后台“推送通知”页配置；默认关（只发 8 字预览），
		// 开时各个人通道的通知正文用消息全文代替预览（没有可用链接时仍只发短预览）。
		fullText: String(map.notify_full_text || "") === "1",
	};
}

// 只接受完整 http(s) URL；空字符串表示恢复默认（不校验失败）。
export function normalizeNotificationServerUrl(value) {
	const raw = String(value || "").trim();
	if (!raw) return "";
	try {
		const url = new URL(raw);
		if (url.protocol !== "http:" && url.protocol !== "https:") return "";
		return url.href.replace(/\/$/, "");
	} catch {
		try {
			return new URL(`https://${raw}`).href.replace(/\/$/, "");
		} catch {
			return "";
		}
	}
}

export async function updateNotificationServers(
	db,
	{ barkServer, notifymeServer, ntfyServer, siteUrl, fullText },
) {
	const statements = [];
	if (barkServer !== undefined) {
		statements.push(
			upsertSetting(db, NOTIFY_SERVER_KEYS.barkServer, normalizeNotificationServerUrl(barkServer)),
		);
	}
	if (notifymeServer !== undefined) {
		statements.push(
			upsertSetting(db, NOTIFY_SERVER_KEYS.notifymeServer, normalizeNotificationServerUrl(notifymeServer)),
		);
	}
	if (ntfyServer !== undefined) {
		statements.push(
			upsertSetting(db, NOTIFY_SERVER_KEYS.ntfyServer, normalizeNotificationServerUrl(ntfyServer)),
		);
	}
	if (siteUrl !== undefined) {
		statements.push(
			upsertSetting(db, NOTIFY_SERVER_KEYS.siteUrl, normalizeNotificationServerUrl(siteUrl)),
		);
	}
	if (fullText !== undefined) {
		statements.push(
			upsertSetting(db, NOTIFY_SERVER_KEYS.fullText, fullText ? "1" : "0"),
		);
	}
	if (statements.length) {
		await db.batch(statements);
	}
	return getNotificationServers(db);
}
