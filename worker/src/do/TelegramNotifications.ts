// TelegramNotifications 已退役：Telegram 互通功能已删除，不再有任何代码调用它。
// 但它的命名空间与存量数据保留（wang 2026-12-30 决定先留着、不删），所以这个类必须
// 继续存在、继续被 index.js 导出、binding 也必须保留：新版本一旦不再导出该类，
// Versions API 会因“新版本不再导出已有 Durable Object 所依赖的类”以 10064 拒绝部署（#44）。
// 彻底删除该类与数据需要显式的 deleted_classes 迁移（不可逆），不要随手删这里。
export class TelegramNotifications {
	state;
	env;
	constructor(state, env) {
		this.state = state;
		this.env = env;
	}

	async fetch() {
		return Response.json({ error: "Gone" }, { status: 410 });
	}

	async alarm() {}
}
