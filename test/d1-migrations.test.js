import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import initSqlJs from "sql.js";

import { D1_MIGRATIONS } from "../.github/scripts/d1-migration-manifest.mjs";
import { buildD1MigrationPlan } from "../.github/scripts/d1-migration-plan.mjs";
import { D1_REPAIRS } from "../.github/scripts/d1-repair-manifest.mjs";

const repositoryRoot = new URL("../", import.meta.url);
const SQL = await initSqlJs({
	locateFile(file) {
		return fileURLToPath(new URL(`../node_modules/sql.js/dist/${file}`, import.meta.url));
	},
});
const schemaSql = readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8");

function readMigration(file) {
	return readFileSync(new URL(file, repositoryRoot), "utf8");
}

function artifactsThrough(migrationIndex) {
	return new Set(
		D1_MIGRATIONS.slice(0, migrationIndex + 1).flatMap((migration) => migration.artifacts),
	);
}

function createLegacyReadDatabase() {
	const db = new SQL.Database();
	db.exec(`
		PRAGMA foreign_keys = ON;

		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			username TEXT NOT NULL UNIQUE
		);
		CREATE TABLE channels (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL UNIQUE
		);
		CREATE TABLE messages (
			id INTEGER PRIMARY KEY,
			channel_id INTEGER NOT NULL REFERENCES channels(id),
			sender_id INTEGER NOT NULL REFERENCES users(id),
			content TEXT NOT NULL DEFAULT '',
			attachment_key TEXT,
			attachment_name TEXT,
			attachment_type TEXT,
			attachment_size INTEGER,
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			deleted_at TEXT
		);
		CREATE INDEX idx_messages_channel_created ON messages(channel_id, id DESC);
		CREATE INDEX idx_messages_sender_created ON messages(sender_id, id DESC);

		CREATE TABLE message_reads (
			channel_id INTEGER NOT NULL,
			user_id INTEGER NOT NULL,
			last_read_message_id INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (channel_id, user_id),
			FOREIGN KEY (channel_id) REFERENCES channels(id),
			FOREIGN KEY (user_id) REFERENCES users(id)
		);
		CREATE INDEX idx_message_reads_user ON message_reads(user_id, updated_at DESC);

		CREATE TABLE channel_reads (
			channel_id INTEGER NOT NULL,
			user_id INTEGER NOT NULL,
			last_read_message_id INTEGER NOT NULL DEFAULT 0,
			last_read_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (channel_id, user_id),
			FOREIGN KEY (channel_id) REFERENCES channels(id),
			FOREIGN KEY (user_id) REFERENCES users(id),
			FOREIGN KEY (last_read_message_id) REFERENCES messages(id)
		);

		INSERT INTO users (id, username) VALUES (1, 'alice');
		INSERT INTO channels (id, name) VALUES (1, 'general');
		INSERT INTO messages (id, channel_id, sender_id, content) VALUES
			(1, 1, 1, 'one'),
			(2, 1, 1, 'two'),
			(3, 1, 1, 'three');
		INSERT INTO message_reads (channel_id, user_id, last_read_message_id, updated_at)
		VALUES (1, 1, 2, '2026-08-12 09:00:00');
		INSERT INTO channel_reads (channel_id, user_id, last_read_message_id, last_read_at)
		VALUES (1, 1, 3, '2026-08-12 10:00:00');
	`);
	return db;
}

function count(db, table, where) {
	return db.exec(`SELECT COUNT(*) FROM ${table} WHERE ${where}`)[0].values[0][0];
}

// 仍带系统 general 的旧库：general 频道（id 1）有消息、成员、已读游标、置顶、
// 同步事件、Telegram 映射与待发通知、桥接绑定、实时票据和附件；random 频道（id 2）
// 是对照组，升级后必须原样保留。
function createGeneralLegacyDatabase({ withTriggers = true } = {}) {
	const db = new SQL.Database();
	db.exec(`
		PRAGMA foreign_keys = ON;

		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			username TEXT NOT NULL UNIQUE,
			deleted_at TEXT
		);
		CREATE TABLE channels (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL UNIQUE,
			kind TEXT NOT NULL DEFAULT 'public',
			avatar_key TEXT,
			deleted_at TEXT
		);
		CREATE TABLE channel_members (
			channel_id INTEGER NOT NULL REFERENCES channels(id),
			user_id INTEGER NOT NULL REFERENCES users(id),
			role TEXT NOT NULL DEFAULT 'member',
			invited_by INTEGER,
			PRIMARY KEY (channel_id, user_id)
		);
		CREATE TABLE messages (
			id INTEGER PRIMARY KEY,
			channel_id INTEGER NOT NULL REFERENCES channels(id),
			sender_id INTEGER REFERENCES users(id),
			content TEXT NOT NULL DEFAULT '',
			attachment_key TEXT,
			deleted_at TEXT
		);
		CREATE TABLE message_reads (
			channel_id INTEGER NOT NULL REFERENCES channels(id),
			user_id INTEGER NOT NULL REFERENCES users(id),
			last_read_message_id INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (channel_id, user_id)
		);
		CREATE TABLE channel_pins (
			channel_id INTEGER PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
			message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE
		);
		CREATE TABLE message_events (
			sequence INTEGER PRIMARY KEY AUTOINCREMENT,
			channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
			message_id INTEGER NOT NULL,
			event_type TEXT NOT NULL
		);
		CREATE TABLE message_event_compaction (
			channel_id INTEGER PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
			compacted_through INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE telegram_mappings (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			channel_id INTEGER NOT NULL UNIQUE REFERENCES channels(id) ON DELETE CASCADE
		);
		CREATE TABLE telegram_dm_prompts (
			user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
			channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
			prompt_message_id INTEGER NOT NULL,
			request_message_id INTEGER NOT NULL,
			expires_at TEXT NOT NULL
		);
		CREATE TABLE telegram_notification_outbox (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			sender_id INTEGER NOT NULL DEFAULT 0,
			channel_id INTEGER NOT NULL,
			message_id INTEGER NOT NULL,
			kind TEXT NOT NULL DEFAULT 'mention',
			room_name TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL DEFAULT 'pending'
		);
		CREATE TABLE instance_bindings (
			id TEXT PRIMARY KEY,
			channel_id INTEGER NOT NULL,
			status TEXT NOT NULL DEFAULT 'active'
		);
		CREATE TABLE realtime_tickets (
			token_hash TEXT PRIMARY KEY,
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			room_kind TEXT,
			room_id INTEGER,
			expires_at TEXT NOT NULL
		);
		CREATE TABLE pending_r2_delete (
			object_key TEXT PRIMARY KEY
		);

		INSERT INTO users (id, username) VALUES (1, 'alice'), (2, 'bob');
		INSERT INTO channels (id, name, kind, avatar_key) VALUES
			(1, 'general', 'public', 'avatars/general.png'),
			(2, 'random', 'public', NULL);
		INSERT INTO channel_members (channel_id, user_id) VALUES (1, 1), (1, 2), (2, 1);
		INSERT INTO messages (id, channel_id, sender_id, content, attachment_key) VALUES
			(1, 1, 1, 'hello', 'uploads/general-a.bin'),
			(2, 1, 2, 'hi', NULL),
			(3, 2, 1, 'control', 'uploads/random-a.bin');
		INSERT INTO message_reads (channel_id, user_id, last_read_message_id) VALUES (1, 1, 2), (2, 1, 3);
		INSERT INTO channel_pins (channel_id, message_id) VALUES (1, 1);
		INSERT INTO message_events (channel_id, message_id, event_type) VALUES (1, 1, 'created'), (1, 2, 'created'), (2, 3, 'created');
		INSERT INTO message_event_compaction (channel_id, compacted_through) VALUES (1, 2), (2, 3);
		INSERT INTO telegram_mappings (channel_id) VALUES (1);
		INSERT INTO telegram_dm_prompts (user_id, channel_id, prompt_message_id, request_message_id, expires_at)
			VALUES (1, 1, 1, 1, '2999-01-01 00:00:00');
		INSERT INTO telegram_notification_outbox (user_id, channel_id, message_id) VALUES (2, 1, 1), (2, 2, 3);
		INSERT INTO instance_bindings (id, channel_id) VALUES ('bind-general', 1), ('bind-random', 2);
		INSERT INTO realtime_tickets (token_hash, user_id, room_kind, room_id, expires_at)
			VALUES ('ticket-general', 1, 'public', 1, '2999-01-01 00:00:00'),
			       ('ticket-random', 1, 'public', 2, '2999-01-01 00:00:00');
	`);
	if (withTriggers) {
		// 与 2026-07-28-general-channel.sql 相同的三条触发器原文。
		db.exec(`
			CREATE TRIGGER add_new_user_to_general
			AFTER INSERT ON users
			WHEN NEW.deleted_at IS NULL
			BEGIN
			  INSERT OR IGNORE INTO channel_members (channel_id, user_id, role, invited_by)
			  SELECT id, NEW.id, 'member', NULL
			  FROM channels
			  WHERE name = 'general'
			    AND kind = 'public'
			    AND deleted_at IS NULL;
			END;
			CREATE TRIGGER prevent_general_member_removal
			BEFORE DELETE ON channel_members
			WHEN EXISTS (
			  SELECT 1
			  FROM channels
			  WHERE id = OLD.channel_id
			    AND name = 'general'
			)
			BEGIN
			  SELECT RAISE(ABORT, 'GENERAL_MEMBERSHIP_REQUIRED');
			END;
			CREATE TRIGGER protect_general_channel
			BEFORE UPDATE OF name, kind, deleted_at ON channels
			WHEN OLD.name = 'general'
			  AND (
			    NEW.name != 'general'
			    OR NEW.kind != 'public'
			    OR NEW.deleted_at IS NOT NULL
			  )
			BEGIN
			  SELECT RAISE(ABORT, 'GENERAL_CHANNEL_REQUIRED');
			END;
		`);
	}
	return db;
}

function assertGeneralRemoved(db) {
	// 频道、消息、成员、已读游标全部清掉。
	assert.equal(count(db, "channels", "name = 'general'"), 0);
	assert.equal(count(db, "messages", "channel_id = 1"), 0);
	assert.equal(count(db, "channel_members", "channel_id = 1"), 0);
	assert.equal(count(db, "message_reads", "channel_id = 1"), 0);
	// 级联表随频道或消息一起清掉。
	assert.equal(count(db, "channel_pins", "channel_id = 1"), 0);
	assert.equal(count(db, "message_events", "channel_id = 1"), 0);
	assert.equal(count(db, "message_event_compaction", "channel_id = 1"), 0);
	assert.equal(count(db, "telegram_mappings", "channel_id = 1"), 0);
	assert.equal(count(db, "telegram_dm_prompts", "channel_id = 1"), 0);
	// 无外键的派生表须显式清掉，否则留孤儿行。
	assert.equal(count(db, "telegram_notification_outbox", "channel_id = 1"), 0);
	assert.equal(count(db, "instance_bindings", "channel_id = 1"), 0);
	assert.equal(count(db, "realtime_tickets", "room_id = 1"), 0);
	// 触发器清掉，附件与头像进 R2 待删队列。
	assert.deepEqual(
		db.exec("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE '%general%'"),
		[],
	);
	assert.deepEqual(
		db.exec("SELECT object_key FROM pending_r2_delete ORDER BY object_key")[0].values,
		[["avatars/general.png"], ["uploads/general-a.bin"]],
	);
	// 对照组不受影响：另一个群的消息、成员、待发通知、绑定、票据都在。
	assert.equal(count(db, "channels", "name = 'random'"), 1);
	assert.equal(count(db, "messages", "channel_id = 2"), 1);
	assert.equal(count(db, "channel_members", "channel_id = 2"), 1);
	assert.equal(count(db, "telegram_notification_outbox", "channel_id = 2"), 1);
	assert.equal(count(db, "instance_bindings", "channel_id = 2"), 1);
	assert.equal(count(db, "realtime_tickets", "room_id = 2"), 1);
	assert.equal(db.exec("PRAGMA foreign_key_check").length, 0);
}

test("迁移清单覆盖全部 D1 SQL 且保持文件顺序", () => {
	const files = readdirSync(new URL("../worker/migrations/", import.meta.url))
		.filter((file) => file.endsWith(".sql"))
		.sort()
		.map((file) => `worker/migrations/${file}`);

	assert.deepEqual(
		D1_MIGRATIONS.map((migration) => migration.file),
		files,
	);
});

test("完整数据库只登记迁移基线，不重复执行历史 SQL", async () => {
	const plan = await buildD1MigrationPlan({
		migrations: D1_MIGRATIONS,
		repairs: D1_REPAIRS,
		appliedMigrations: new Map(),
		artifacts: artifactsThrough(D1_MIGRATIONS.length - 1),
		readSql: readMigration,
	});

	assert.deepEqual(
		plan.decisions.filter(({ action }) => action !== "baseline"),
		// 夹具数据库按旧 schema 汇总产物，仍带有 general 触发器与 Telegram 表：
		// 修复清单按触发器/表存在与否触发清理，其余迁移只登记基线。
		[
			{ id: "2026-12-29-remove-general-triggers", action: "repair" },
			{ id: "2026-12-29-remove-telegram-tables", action: "repair" },
		],
	);
	assert.doesNotMatch(plan.sql, /ALTER TABLE registration_invites/);
	assert.match(plan.sql, /CREATE TABLE IF NOT EXISTS edgechat_schema_migrations/);
});

test("旧库升级：带 general 触发器的库由修复删除 general 及全部关联数据", async () => {
	const migration = D1_MIGRATIONS.find((item) => item.id === "2026-12-29-remove-general-channel");
	const plan = await buildD1MigrationPlan({
		migrations: [migration],
		repairs: D1_REPAIRS,
		appliedMigrations: new Map(),
		artifacts: new Set([
			"trigger:add_new_user_to_general",
			"trigger:prevent_general_member_removal",
			"trigger:protect_general_channel",
		]),
		readSql: readMigration,
	});
	assert.deepEqual(plan.decisions, [
		{ id: "2026-12-29-remove-general-triggers", action: "repair" },
		{ id: "2026-12-29-remove-general-channel", action: "baseline" },
	]);

	const db = createGeneralLegacyDatabase({ withTriggers: true });
	db.exec(`BEGIN;\n${plan.sql}\nCOMMIT;`);
	assertGeneralRemoved(db);
	db.close();
});

test("触发器已被清掉的库由迁移本身删除 general", async () => {
	const migration = D1_MIGRATIONS.find((item) => item.id === "2026-12-29-remove-general-channel");
	const plan = await buildD1MigrationPlan({
		migrations: [migration],
		repairs: D1_REPAIRS,
		appliedMigrations: new Map(),
		artifacts: new Set(),
		readSql: readMigration,
	});
	assert.deepEqual(plan.decisions, [
		{ id: "2026-12-29-remove-general-channel", action: "apply" },
	]);

	const db = createGeneralLegacyDatabase({ withTriggers: false });
	db.exec(`BEGIN;\n${plan.sql}\nCOMMIT;`);
	assertGeneralRemoved(db);
	db.close();
});

function createTelegramLegacyDatabase() {
	const db = new SQL.Database();
	db.exec(`
		PRAGMA foreign_keys = ON;

		CREATE TABLE users (
			id INTEGER PRIMARY KEY,
			username TEXT NOT NULL UNIQUE
		);
		CREATE TABLE channels (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL UNIQUE
		);
		CREATE TABLE telegram_bridge_config (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			bot_token_ciphertext TEXT NOT NULL,
			webhook_secret_ciphertext TEXT NOT NULL,
			bot_username TEXT NOT NULL DEFAULT '',
			webhook_url TEXT NOT NULL DEFAULT '',
			updated_by INTEGER,
			updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		CREATE TABLE telegram_mappings (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			channel_id INTEGER NOT NULL UNIQUE REFERENCES channels(id) ON DELETE CASCADE,
			telegram_chat_id TEXT NOT NULL UNIQUE,
			telegram_chat_title TEXT NOT NULL DEFAULT '',
			enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))
		);
		CREATE TABLE telegram_notification_users (
			user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
			telegram_chat_id TEXT UNIQUE,
			telegram_name TEXT NOT NULL DEFAULT ''
		);
		CREATE TABLE telegram_notification_outbox (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			channel_id INTEGER NOT NULL,
			message_id INTEGER NOT NULL
		);
		CREATE TABLE telegram_dm_prompts (
			user_id INTEGER PRIMARY KEY REFERENCES telegram_notification_users(user_id) ON DELETE CASCADE,
			telegram_chat_id TEXT NOT NULL,
			channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
			prompt_message_id INTEGER NOT NULL,
			request_message_id INTEGER NOT NULL,
			expires_at TEXT NOT NULL
		);
		CREATE TRIGGER clear_telegram_prompt_after_rebind
		AFTER UPDATE OF telegram_chat_id ON telegram_notification_users
		BEGIN
		  DELETE FROM telegram_dm_prompts WHERE user_id = NEW.user_id;
		END;
		CREATE TABLE telegram_notification_gate (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			next_send_at TEXT NOT NULL DEFAULT '1970-01-01 00:00:00'
		);
		INSERT INTO telegram_notification_gate (id) VALUES (1);
		INSERT INTO users (id, username) VALUES (1, 'alice');
		INSERT INTO channels (id, name) VALUES (1, 'random');
		INSERT INTO telegram_bridge_config (id, bot_token_ciphertext, webhook_secret_ciphertext) VALUES (1, 'x', 'y');
		INSERT INTO telegram_mappings (channel_id, telegram_chat_id) VALUES (1, '-1001');
		INSERT INTO telegram_notification_users (user_id, telegram_chat_id) VALUES (1, '123');
		INSERT INTO telegram_notification_outbox (user_id, channel_id, message_id) VALUES (1, 1, 1);
		INSERT INTO telegram_dm_prompts (user_id, telegram_chat_id, channel_id, prompt_message_id, request_message_id, expires_at)
		VALUES (1, '123', 1, 1, 1, '2999-01-01 00:00:00');
	`);
	return db;
}

function assertTelegramRemoved(db) {
	for (const table of [
		"telegram_bridge_config", "telegram_mappings", "telegram_notification_users",
		"telegram_notification_outbox", "telegram_dm_prompts", "telegram_notification_gate",
	]) {
		assert.equal(
			db.exec(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '${table}'`)[0].values[0][0],
			0, table,
		);
	}
	assert.deepEqual(
		db.exec("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'clear_telegram_prompt_after_rebind'"),
		[],
	);
}

const TELEGRAM_ARTIFACTS = new Set([
	"table:telegram_bridge_config",
	"table:telegram_mappings",
	"table:telegram_notification_users",
	"table:telegram_notification_outbox",
	"table:telegram_dm_prompts",
	"table:telegram_notification_gate",
	"trigger:clear_telegram_prompt_after_rebind",
]);

test("旧库升级：带 Telegram 表的库由修复删除互通表", async () => {
	const migration = D1_MIGRATIONS.find((item) => item.id === "2026-12-29-remove-telegram-interop");
	const plan = await buildD1MigrationPlan({
		migrations: [migration],
		repairs: D1_REPAIRS,
		appliedMigrations: new Map(),
		artifacts: TELEGRAM_ARTIFACTS,
		readSql: readMigration,
	});
	assert.deepEqual(plan.decisions, [
		{ id: "2026-12-29-remove-telegram-tables", action: "repair" },
		{ id: "2026-12-29-remove-telegram-interop", action: "baseline" },
	]);

	const db = createTelegramLegacyDatabase();
	db.exec(`BEGIN;\n${plan.sql}\nCOMMIT;`);
	assertTelegramRemoved(db);
	db.close();
});

test("Telegram 表已被清掉的库由迁移本身删除互通表", async () => {
	const migration = D1_MIGRATIONS.find((item) => item.id === "2026-12-29-remove-telegram-interop");
	const plan = await buildD1MigrationPlan({
		migrations: [migration],
		repairs: D1_REPAIRS,
		appliedMigrations: new Map(),
		artifacts: new Set(),
		readSql: readMigration,
	});
	assert.deepEqual(plan.decisions, [
		{ id: "2026-12-29-remove-telegram-interop", action: "apply" },
	]);

	const db = createTelegramLegacyDatabase();
	db.exec("DROP TRIGGER IF EXISTS clear_telegram_prompt_after_rebind; DROP TABLE telegram_bridge_config; DROP TABLE telegram_mappings; DROP TABLE telegram_notification_users; DROP TABLE telegram_notification_outbox; DROP TABLE telegram_dm_prompts; DROP TABLE telegram_notification_gate;");
	db.exec(`BEGIN;\n${plan.sql}\nCOMMIT;`);
	assertTelegramRemoved(db);
	db.close();
});

test("站点品牌更名迁移只改默认站点名，自定义名不动", async () => {
	const migration = D1_MIGRATIONS.find((item) => item.id === "2026-12-29-rename-site-to-skychat");
	const plan = await buildD1MigrationPlan({
		migrations: [migration],
		appliedMigrations: new Map(),
		artifacts: new Set(),
		readSql: readMigration,
	});
	assert.deepEqual(plan.decisions, [
		{ id: "2026-12-29-rename-site-to-skychat", action: "apply" },
	]);

	const db = new SQL.Database();
	db.exec(`
		CREATE TABLE site_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL);
		INSERT INTO site_settings (setting_key, setting_value) VALUES ('site_name', 'Edgechat');
	`);
	db.exec(`BEGIN;\n${plan.sql}\nCOMMIT;`);
	assert.equal(
		db.exec("SELECT setting_value FROM site_settings WHERE setting_key = 'site_name'")[0].values[0][0],
		"SkyChat",
	);
	// 自定义站点名不受影响；已是 SkyChat 的库再次执行也是空操作。
	db.exec("UPDATE site_settings SET setting_value = 'My Site' WHERE setting_key = 'site_name'");
	db.exec(readMigration(migration.file));
	assert.equal(
		db.exec("SELECT setting_value FROM site_settings WHERE setting_key = 'site_name'")[0].values[0][0],
		"My Site",
	);
	db.close();
});

test("个人 Telegram 通道迁移重建 user_notification_channels 并放宽 CHECK", async () => {
	const migration = D1_MIGRATIONS.find((item) => item.id === "2026-12-29-user-notification-telegram-channel");
	const plan = await buildD1MigrationPlan({
		migrations: [migration],
		repairs: D1_REPAIRS,
		appliedMigrations: new Map(),
		artifacts: new Set(),
		readSql: readMigration,
	});
	assert.deepEqual(plan.decisions, [
		{ id: "2026-12-29-user-notification-telegram-channel", action: "apply" },
	]);

	const db = new SQL.Database();
	db.exec(`
		CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE);
		CREATE TABLE user_notification_channels (
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			channel TEXT NOT NULL CHECK (channel IN ('bark', 'notifyme', 'ntfy', 'webhook')),
			status INTEGER NOT NULL DEFAULT 1 CHECK (status IN (0, 1)),
			config TEXT NOT NULL DEFAULT '{}',
			last_notified_at TEXT NOT NULL DEFAULT '1970-01-01 00:00:00',
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (user_id, channel)
		);
		INSERT INTO users (id, username) VALUES (1, 'alice');
		INSERT INTO user_notification_channels (user_id, channel, status, config)
		VALUES (1, 'bark', 1, '{"key":"testkey123"}');
	`);
	// 旧 CHECK 拒绝 telegram 行。
	assert.throws(
		() => db.run("INSERT INTO user_notification_channels (user_id, channel, status, config) VALUES (1, 'telegram', 1, '{}')"),
		/CHECK constraint failed/,
	);
	db.exec(`BEGIN;\n${plan.sql}\nCOMMIT;`);
	// 重建后 telegram 行可写，旧 bark 行保留。
	db.run("INSERT INTO user_notification_channels (user_id, channel, status, config) VALUES (1, 'telegram', 1, '{\"botToken\":\"123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\",\"chatId\":\"123456789\"}')");
	assert.equal(count(db, "user_notification_channels", "channel = 'bark'"), 1);
	assert.equal(count(db, "user_notification_channels", "channel = 'telegram'"), 1);
	db.close();
});

test("移除 Webhook 通道迁移删 webhook 行并收窄 CHECK", async () => {
	const migration = D1_MIGRATIONS.find((item) => item.id === "2026-12-30-remove-webhook-channel");
	const plan = await buildD1MigrationPlan({
		migrations: [migration],
		repairs: D1_REPAIRS,
		appliedMigrations: new Map(),
		artifacts: new Set(),
		readSql: readMigration,
	});
	assert.deepEqual(plan.decisions, [
		{ id: "2026-12-30-remove-webhook-channel", action: "apply" },
	]);

	const db = new SQL.Database();
	db.exec(`
		CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE);
		CREATE TABLE user_notification_channels (
			user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			channel TEXT NOT NULL CHECK (channel IN ('bark', 'notifyme', 'ntfy', 'webhook', 'telegram')),
			status INTEGER NOT NULL DEFAULT 1 CHECK (status IN (0, 1)),
			config TEXT NOT NULL DEFAULT '{}',
			last_notified_at TEXT NOT NULL DEFAULT '1970-01-01 00:00:00',
			created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (user_id, channel)
		);
		INSERT INTO users (id, username) VALUES (1, 'alice');
		INSERT INTO user_notification_channels (user_id, channel, status, config)
		VALUES (1, 'bark', 1, '{"key":"testkey123"}'),
			(1, 'webhook', 1, '{"url":"https://hooks.example.test/x","retry":0}');
	`);
	assert.equal(count(db, "user_notification_channels", "channel = 'webhook'"), 1);
	db.exec(`BEGIN;\n${plan.sql}\nCOMMIT;`);
	// webhook 行被删掉，旧 bark 行保留；新 webhook 行写不进去，telegram 行仍可写。
	assert.equal(count(db, "user_notification_channels", "channel = 'webhook'"), 0);
	assert.equal(count(db, "user_notification_channels", "channel = 'bark'"), 1);
	assert.throws(
		() => db.run("INSERT INTO user_notification_channels (user_id, channel, status, config) VALUES (1, 'webhook', 1, '{}')"),
		/CHECK constraint failed/,
	);
	db.run("INSERT INTO user_notification_channels (user_id, channel, status, config) VALUES (1, 'telegram', 1, '{\"botToken\":\"123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\",\"chatId\":\"123456789\"}')");
	assert.equal(count(db, "user_notification_channels", "channel = 'telegram'"), 1);
	db.close();
});

test("旧数据库只执行缺失的邀请次数迁移", async () => {
	const inviteMigrationIndex = D1_MIGRATIONS.findIndex(
		(migration) => migration.id === "2026-07-29-registration-invite-usage",
	);
	const plan = await buildD1MigrationPlan({
		migrations: D1_MIGRATIONS.slice(0, inviteMigrationIndex + 1),
		appliedMigrations: new Map(),
		artifacts: artifactsThrough(inviteMigrationIndex - 1),
		readSql: readMigration,
	});

	assert.equal(plan.decisions.at(-1).action, "apply");
	assert.match(plan.sql, /ADD COLUMN max_uses/);
	assert.match(plan.sql, /CREATE TABLE IF NOT EXISTS registration_invite_uses/);
	assert.doesNotMatch(plan.sql, /DROP TABLE channels/);
});

test("旧数据库会新增用户临时封禁截止时间字段", async () => {
	const migrationIndex = D1_MIGRATIONS.findIndex(
		(migration) => migration.id === "2026-08-20-user-ban-expiry",
	);
	const plan = await buildD1MigrationPlan({
		migrations: D1_MIGRATIONS,
		appliedMigrations: new Map(),
		artifacts: artifactsThrough(migrationIndex - 1),
		readSql: readMigration,
	});

	assert.equal(plan.decisions.at(-1).action, "apply");
	assert.match(plan.sql, /ALTER TABLE users ADD COLUMN disabled_until TEXT/);
});

test("Telegram 迁移前会修复旧 channel_reads 外键并保留已读进度", async () => {
	const telegramMigration = D1_MIGRATIONS.find(
		(migration) => migration.id === "2026-08-12-telegram-bridge",
	);
	const migrationSql = readMigration(telegramMigration.file);
	const brokenDb = createLegacyReadDatabase();

	assert.throws(
		() => brokenDb.exec(`BEGIN;\n${migrationSql}\nCOMMIT;`),
		/FOREIGN KEY constraint failed/,
	);
	brokenDb.close();

	const plan = await buildD1MigrationPlan({
		migrations: [telegramMigration],
		repairs: D1_REPAIRS,
		appliedMigrations: new Map(),
		artifacts: new Set(["table:channel_reads"]),
		readSql: readMigration,
	});
	const repairIndex = plan.sql.indexOf("DROP TABLE channel_reads");
	const messageRebuildIndex = plan.sql.indexOf("DROP TABLE messages");
	assert.ok(repairIndex > 0);
	assert.ok(messageRebuildIndex > repairIndex);
	assert.deepEqual(plan.decisions.slice(0, 2), [
		{ id: "2026-08-16-legacy-channel-reads", action: "repair" },
		{ id: "2026-08-12-telegram-bridge", action: "apply" },
	]);

	const repairedDb = createLegacyReadDatabase();
	repairedDb.exec(`BEGIN;\n${plan.sql}\nCOMMIT;`);
	const readProgress = repairedDb.exec(
		"SELECT last_read_message_id, updated_at FROM message_reads WHERE channel_id = 1 AND user_id = 1",
	)[0].values[0];
	assert.deepEqual(readProgress, [3, "2026-08-12 10:00:00"]);
	assert.equal(
		repairedDb.exec("SELECT name FROM sqlite_master WHERE name = 'channel_reads'").length,
		0,
	);
	assert.equal(repairedDb.exec("PRAGMA foreign_key_check").length, 0);
	repairedDb.close();
});

test("部分迁移状态会阻断部署，避免继续发布不兼容代码", async () => {
	const inviteMigrationIndex = D1_MIGRATIONS.findIndex(
		(migration) => migration.id === "2026-07-29-registration-invite-usage",
	);
	const artifacts = artifactsThrough(inviteMigrationIndex - 1);
	artifacts.add("column:registration_invites.max_uses");

	await assert.rejects(
		() =>
			buildD1MigrationPlan({
					migrations: D1_MIGRATIONS.slice(0, inviteMigrationIndex + 1),
				appliedMigrations: new Map(),
				artifacts,
				readSql: readMigration,
			}),
		/数据库结构只完成了一部分/,
	);
});

test("Windows CRLF 迁移校验值会在 Linux Actions 中自动归一化", async () => {
	const sql = "CREATE TABLE example (id INTEGER);\n";
	const legacyChecksum = createHash("sha256")
		.update(sql.replaceAll("\n", "\r\n"))
		.digest("hex");
	const plan = await buildD1MigrationPlan({
		migrations: [
			{
				id: "cross-platform",
				file: "cross-platform.sql",
				artifacts: ["table:example"],
			},
		],
		appliedMigrations: new Map([["cross-platform", legacyChecksum]]),
		artifacts: new Set(["table:example"]),
		readSql() {
			return sql;
		},
	});

	assert.deepEqual(plan.decisions, [{ id: "cross-platform", action: "normalize" }]);
	assert.match(plan.sql, /统一 cross-platform 的跨平台换行符校验值/);
	assert.match(plan.sql, /UPDATE edgechat_schema_migrations/);
});

test("已修正的迁移接受登记的旧校验值并更新 ledger", async () => {
	const migrationIndex = D1_MIGRATIONS.findIndex(
		(migration) => migration.id === "2026-12-29-remove-general-channel",
	);
	const migration = D1_MIGRATIONS[migrationIndex];
	// 2026-12-29 修正前的校验值（SQL 里加了 telegram_notification_outbox 的
	// CREATE TABLE IF NOT EXISTS 兜底）；线上库登记的是这个旧值。
	const legacyChecksum = "13f0e99a76c883e4662a4c8ba00975555c697e12e168caa012d6ec385560e7d4";
	assert.ok(migration.compatibleChecksums?.includes(legacyChecksum));
	const plan = await buildD1MigrationPlan({
		migrations: [migration],
		appliedMigrations: new Map([["2026-12-29-remove-general-channel", legacyChecksum]]),
		artifacts: artifactsThrough(migrationIndex - 1),
		readSql: readMigration,
	});

	assert.deepEqual(plan.decisions, [
		{ id: "2026-12-29-remove-general-channel", action: "normalize" },
	]);
	assert.match(plan.sql, /SQL 已修正，接受登记的旧校验值/);
	assert.match(plan.sql, /UPDATE edgechat_schema_migrations/);
});

test("R2 引用迁移会替换已发布触发器，升级库与新装库使用相同不变量", async () => {
	const migrationIndex = D1_MIGRATIONS.findIndex(
		(migration) => migration.id === "2026-09-12-r2-reference-invariants",
	);
	const migration = D1_MIGRATIONS[migrationIndex];
	const plan = await buildD1MigrationPlan({
		migrations: [migration],
		appliedMigrations: new Map(),
		artifacts: artifactsThrough(migrationIndex - 1),
		readSql: readMigration,
	});
	assert.deepEqual(plan.decisions, [
		{ id: "2026-09-12-r2-reference-invariants", action: "apply" },
	]);
	assert.match(plan.sql, /DROP TRIGGER IF EXISTS prevent_pending_message_attachment_insert/);

	const upgraded = new SQL.Database();
	upgraded.exec(schemaSql);
	for (const name of [
		"prevent_pending_message_attachment_insert",
		"prevent_pending_message_attachment_update",
		"prevent_pending_user_avatar_insert",
		"prevent_pending_user_avatar_update",
		"prevent_pending_channel_avatar_insert",
		"prevent_pending_channel_avatar_update",
		"prevent_pending_site_icon_insert",
		"prevent_pending_site_icon_update",
	]) {
		upgraded.exec(`DROP TRIGGER IF EXISTS ${name}`);
	}
	upgraded.exec(readMigration("worker/migrations/2026-09-11-r2-cleanup-guards.sql"));
	upgraded.exec(
		`INSERT INTO users (id, username, display_name, password_hash, password_salt)
		 VALUES (1, 'legacy', 'Legacy', 'hash', 'salt')`,
	);
	// schema 不再种子化 general：消息外键需要一个已存在的群。
	upgraded.exec("INSERT INTO channels (id, name, kind) VALUES (1, 'legacy-room', 'public')");
	upgraded.exec(
		"INSERT INTO messages (channel_id, sender_id, content, attachment_key) VALUES (1, 1, 'old guard', 'missing-before-upgrade')",
	);
	upgraded.exec(readMigration(migration.file));
	// 真实升级按清单顺序执行全部后续迁移；本测试的底库已是完整 schema，
	// 其余后续迁移会重复加列，因此只应用替换站点图标触发器的 2026-12-29 迁移。
	const loginBgMigration = D1_MIGRATIONS.find(
		(later) => later.id === "2026-12-29-login-background",
	);
	upgraded.exec(readMigration(loginBgMigration.file));
	assert.throws(
		() => upgraded.exec(
			"INSERT INTO messages (channel_id, sender_id, content, attachment_key) VALUES (1, 1, 'new guard', 'missing-after-upgrade')",
		),
		/r2_local_object_unavailable/,
	);
	const triggerSql = upgraded.exec(
		"SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'prevent_pending_message_attachment_insert'",
	)[0].values[0][0];
	assert.match(triggerSql, /FROM uploaded_files/);
	assert.equal(
		upgraded.exec(
			"SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name IN ('prevent_pending_site_icon_insert', 'prevent_pending_site_icon_update')",
		)[0].values[0][0],
		2,
	);

	const fresh = new SQL.Database();
	fresh.exec(schemaSql);
	const normalizedTriggerSql = (db, name) =>
		String(
			db.exec("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?", [name])[0]
				.values[0][0],
		)
			.replace(/CREATE TRIGGER IF NOT EXISTS/i, "CREATE TRIGGER")
			.replace(/\s+/g, " ")
			.trim();
	for (const name of [
		"prevent_pending_message_attachment_insert",
		"prevent_pending_message_attachment_update",
		"prevent_pending_user_avatar_insert",
		"prevent_pending_user_avatar_update",
		"prevent_pending_channel_avatar_insert",
		"prevent_pending_channel_avatar_update",
		"prevent_pending_site_icon_insert",
		"prevent_pending_site_icon_update",
	]) {
		assert.equal(normalizedTriggerSql(upgraded, name), normalizedTriggerSql(fresh, name));
	}
	upgraded.close();
	fresh.close();
});

test("部署工作流每次发布都在 Worker 之前准备并执行 D1 迁移", () => {
	const workflow = readFileSync(
		new URL("../.github/workflows/deploy-worker.yml", import.meta.url),
		"utf8",
	).replaceAll("\r\n", "\n");
	const prepareIndex = workflow.indexOf("      - name: Prepare D1 migrations\n");
	const applyIndex = workflow.indexOf("      - name: Apply D1 migrations\n");
	const deployIndex = workflow.indexOf("      - name: Deploy worker\n");

	assert.ok(prepareIndex > 0);
	assert.ok(applyIndex > prepareIndex);
	assert.ok(deployIndex > applyIndex);
	assert.doesNotMatch(
		workflow.slice(prepareIndex, workflow.indexOf("      - name: ", prepareIndex + 20)),
		/d1_created == 'true'/,
	);
	assert.match(workflow, /prepare-d1-migrations\.mjs/);
	assert.match(workflow, /\.tmp\/edgechat-d1-migrations\.sql/);
});

test("CI Wrangler 配置保留收件箱 Durable Object 与管理员变量", () => {
	const config = readFileSync(new URL("../wrangler.example.toml", import.meta.url), "utf8");

	assert.match(config, /ADMIN_USERNAMES = "admin"/);
	assert.match(config, /name = "USER_INBOX"\s+class_name = "UserInbox"/);
	assert.match(config, /tag = "v2"\s+new_sqlite_classes = \["UserInbox"\]/);
});

test("DO migration 链只能追加：已退役的 v5 必须保留，类必须保持 active", () => {
	const config = readFileSync(new URL("../wrangler.example.toml", import.meta.url), "utf8");
	const indexJs = readFileSync(new URL("../worker/src/index.js", import.meta.url), "utf8");

	// Cloudflare 只在已部署脚本上记录最后应用的 tag；删掉已应用的 tag 会让
	// wrangler 从头重放整个链，v1 的 ChannelRoom 以 10074 失败（#43）。
	const tags = [...config.matchAll(/^tag = "(v\d+)"$/gm)].map((match) => match[1]);
	assert.deepEqual(tags, ["v1", "v2", "v3", "v4", "v5"]);
	assert.match(config, /tag = "v5"\s+new_sqlite_classes = \["TelegramNotifications"\]/);
	// TelegramNotifications 已退役但命名空间与数据保留：binding 与代码导出必须留着，
	// 否则新版本不再导出该类，Versions API 以 10064 拒绝部署（#44）。只恢复其中一处不够。
	assert.match(config, /name = "TELEGRAM_NOTIFICATIONS"\s+class_name = "TelegramNotifications"/);
	assert.match(indexJs, /export \{[^}]*TelegramNotifications[^}]*\}/);
});
