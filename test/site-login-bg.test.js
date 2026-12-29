import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import initSqlJs from "sql.js";

import worker from "../worker/src/index.js";
import { createSession } from "../worker/src/auth.js";
import { getUserByUsername } from "../worker/src/data/users.js";
import { getSiteSettings, normalizeSiteExternalUrl, updateSiteSettings } from "../worker/src/data/site-settings.js";
import { canAccessFile } from "../worker/src/data/uploaded-files.js";
import { createD1Adapter, createKvAdapter } from "./support/d1.js";

const SQL = await initSqlJs();
const schemaSql = readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8");

function createHarness(key = "1/bg.png") {
	const database = new SQL.Database();
	database.exec(schemaSql);
	database.run(
		`INSERT INTO users (id, username, display_name, password_hash, password_salt)
		 VALUES (1, 'admin', 'Admin', 'hash', 'salt')`,
	);
	database.run(
		"INSERT INTO uploaded_files (object_key, owner_user_id, content_type, created_at) VALUES (?, 1, 'image/png', datetime('now', '-2 day'))",
		[key],
	);
	return { database, db: createD1Adapter(database), key };
}

test("外部链接只接受完整 URL，裸域名补 https，非法协议丢弃", () => {
	assert.equal(normalizeSiteExternalUrl(""), "");
	assert.equal(normalizeSiteExternalUrl("news.example.com"), "https://news.example.com/");
	assert.equal(normalizeSiteExternalUrl("https://mail.example.com/inbox"), "https://mail.example.com/inbox");
	assert.equal(normalizeSiteExternalUrl("http://news.example.com"), "http://news.example.com/");
	assert.equal(normalizeSiteExternalUrl("ftp://files.example.com"), "");
	assert.equal(normalizeSiteExternalUrl("not a url"), "");
});

test("登录背景图与图标共用 r2: 存储格式，外部链接与背景图可独立保存与清除", async () => {
	const { database, db } = createHarness();
	const saved = await updateSiteSettings(db, {
		loginBgUrl: "/files/1%2Fbg.png",
		newsUrl: "news.example.com",
		mailUrl: "https://mail.example.com",
		siteOrigin: "https://chat.example",
	});
	assert.equal(saved.loginBgUrl, "/files/1%2Fbg.png");
	assert.equal(saved.newsUrl, "https://news.example.com/");
	assert.equal(saved.mailUrl, "https://mail.example.com/");
	assert.equal(
		database.exec("SELECT setting_value FROM site_settings WHERE setting_key = 'site_login_bg_url'")[0].values[0][0],
		"r2:1/bg.png",
	);
	const cleared = await updateSiteSettings(db, { loginBgUrl: "", newsUrl: "", mailUrl: "" });
	assert.equal(cleared.loginBgUrl, "");
	assert.equal(cleared.newsUrl, "");
	assert.equal(cleared.mailUrl, "");
	database.close();
});

test("登录背景图引用不存在的 R2 对象时触发器拒绝写入", async () => {
	const { database, db } = createHarness();
	await assert.rejects(
		updateSiteSettings(db, { loginBgUrl: "/files/1%2Fmissing.png" }),
		/r2_local_object_unavailable/,
	);
	const saved = await updateSiteSettings(db, { loginBgUrl: "/files/1%2Fbg.png" });
	assert.equal(saved.loginBgUrl, "/files/1%2Fbg.png");
	database.close();
});

test("登录背景图可匿名读取，非图片与待删对象仍禁止访问", async () => {
	const { database, db, key } = createHarness();
	await updateSiteSettings(db, { loginBgUrl: "/files/1%2Fbg.png" });
	assert.equal(await canAccessFile(db, key, null), true);
	database.run("UPDATE uploaded_files SET content_type = 'application/pdf' WHERE object_key = ?", [key]);
	assert.equal(await canAccessFile(db, key, null), false);
	database.run("UPDATE uploaded_files SET content_type = 'image/png' WHERE object_key = ?", [key]);
	database.run("INSERT INTO pending_r2_delete (object_key) VALUES (?)", [key]);
	assert.equal(await canAccessFile(db, key, null), false);
	database.close();
});

async function workerHarness() {
	const database = new SQL.Database();
	database.exec(schemaSql);
	for (const name of ["root", "editor"]) {
		database.run(
			`INSERT INTO users (username, display_name, password_hash, password_salt, is_super_admin)
			 VALUES (?, ?, 'hash', 'salt', ?)`,
			[name, name, name === "root" ? 1 : 0],
		);
	}
	database.run("INSERT INTO rbac_roles (id, key, name) VALUES (3, 'editors', 'editors')");
	database.run("INSERT INTO rbac_role_permissions VALUES (3, 'site.read'), (3, 'site.appearance.update')");
	database.run("UPDATE rbac_user_roles SET role_id = 3 WHERE user_id = 2");
	database.run(
		"INSERT INTO uploaded_files (object_key, owner_user_id, content_type, created_at) VALUES ('1/bg.png', 1, 'image/png', datetime('now'))",
	);
	const env = { DB: createD1Adapter(database), SESSIONS: createKvAdapter() };
	const tokens = {};
	for (const name of ["root", "editor"]) {
		tokens[name] = (await createSession(env, await getUserByUsername(env.DB, name))).token;
	}
	async function request(body, name = "editor", path = "/api/admin/site-settings") {
		const response = await worker.fetch(
			new Request(`https://bg.test${path}`, {
				method: body === undefined ? "GET" : "PATCH",
				headers: { "Content-Type": "application/json", ...(tokens[name] ? { Authorization: `Bearer ${tokens[name]}` } : {}) },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			}),
			env,
			{ waitUntil() {} },
		);
		return { status: response.status, body: await response.json() };
	}
	return { database, request };
}

test("管理接口接受登录背景图与外部链接字段并经 /api/site 公开下发，额外字段仍拒绝", async () => {
	const h = await workerHarness();
	const patched = await h.request({
		loginBgUrl: "/files/1%2Fbg.png",
		newsUrl: "news.example.com",
		mailUrl: "https://mail.example.com",
	});
	assert.equal(patched.status, 200);
	assert.equal(patched.body.site.loginBgUrl, "/files/1%2Fbg.png");
	assert.equal(patched.body.site.newsUrl, "https://news.example.com/");
	assert.equal(patched.body.site.mailUrl, "https://mail.example.com/");
	const anonymous = await h.request(undefined, "", "/api/site");
	assert.equal(anonymous.status, 200);
	assert.equal(anonymous.body.site.loginBgUrl, "/files/1%2Fbg.png");
	assert.equal(anonymous.body.site.newsUrl, "https://news.example.com/");
	assert.equal((await h.request({ loginBgUrl: "x", stealthEnabled: true })).status, 400);
	assert.deepEqual(await getSiteSettings(createD1Adapter(h.database)), {
		siteName: "SkyChat",
		siteIconUrl: "",
		loginBgUrl: "/files/1%2Fbg.png",
		newsUrl: "https://news.example.com/",
		mailUrl: "https://mail.example.com/",
		colorTheme: "default",
	});
	h.database.close();
});

const loginPage = readFileSync(new URL("../frontend/src/pages/LoginPage.vue", import.meta.url), "utf8");
const registerPage = readFileSync(new URL("../frontend/src/pages/RegisterPage.vue", import.meta.url), "utf8");
const authFonts = readFileSync(new URL("../frontend/src/auth-fonts.js", import.meta.url), "utf8");
const colorThemes = readFileSync(new URL("../frontend/src/styles/color-themes.css", import.meta.url), "utf8");
const appearance = readFileSync(
	new URL("../frontend/src/components/admin/AdminSiteAppearance.vue", import.meta.url),
	"utf8",
);
const storeSource = readFileSync(new URL("../frontend/src/store.js", import.meta.url), "utf8");

test("登录页用后台背景图做背景并保留渐变回退，标题字号响应式", () => {
	assert.match(loginPage, /store\.site\.loginBgUrl/);
	assert.match(loginPage, /backgroundImage: `url\(\$\{loginBgUrl\}\)`/);
	assert.match(loginPage, /class="login-bg"/);
	assert.match(loginPage, /class="login-bg-overlay"/);
	assert.match(loginPage, /clamp\(28px, 7vw, 40px\)/);
	assert.match(loginPage, /max-width: 400px/);
	assert.doesNotMatch(loginPage, /Dancing Script|Great Vibes/);
	assert.match(loginPage, /background: var\(--auth-brand/);
	assert.match(loginPage, /border: 1px solid var\(--auth-line/);
	assert.match(loginPage, /\.login-container\s*{[^}]*z-index:\s*1;/s);
});

test("登录与注册页字体换成 Inter + Noto Sans SC 且带系统回退", () => {
	assert.match(authFonts, /family=Inter:wght@400;500;600;700/);
	assert.match(authFonts, /family=Noto\+Sans\+SC:wght@400;500;700/);
	assert.doesNotMatch(authFonts, /Dancing Script|Great Vibes/);
	assert.doesNotMatch(registerPage, /Dancing Script|Great Vibes/);
	assert.match(loginPage, /'Inter', 'Noto Sans SC', -apple-system/);
	assert.match(registerPage, /'Inter', 'Noto Sans SC', -apple-system/);
});

test("默认主题集中定义 --auth-* 令牌，樱花粉主题仍覆盖", () => {
	assert.match(colorThemes, /:root\s*{[^}]*--auth-canvas:\s*#eef2f6;/s);
	assert.match(colorThemes, /:root\s*{[^}]*--auth-brand:\s*#2563eb;/s);
	assert.match(colorThemes, /:root\[data-color-theme="cream-sakura"\]\s*{[^}]*--auth-canvas:\s*#fffafd;/s);
});

test("后台站点外观可上传登录背景图并配置新闻与邮箱地址", () => {
	assert.match(appearance, /uploadLoginBg/);
	assert.match(appearance, /bgPreviewUrl/);
	assert.match(appearance, /v-model\.trim="siteForm\.loginBgUrl"/);
	assert.match(appearance, /v-model\.trim="siteForm\.newsUrl"/);
	assert.match(appearance, /v-model\.trim="siteForm\.mailUrl"/);
	assert.match(appearance, /t\('site\.externalLinks'\)/);
	assert.match(storeSource, /loginBgUrl: String\(site\?\.loginBgUrl/);
	assert.match(storeSource, /newsUrl: String\(site\?\.newsUrl/);
	assert.match(storeSource, /mailUrl: String\(site\?\.mailUrl/);
});
