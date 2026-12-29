const USER_OBJECT_KEY_PATTERN = /^(\d+)\//;

export function storageOwnerFromObjectKey(key) {
	const normalizedKey = String(key || "");
	const userMatch = USER_OBJECT_KEY_PATTERN.exec(normalizedKey);
	if (userMatch) {
		const userId = Number(userMatch[1]);
		if (Number.isSafeInteger(userId) && userId > 0) {
			return { key: `user:${userId}`, type: "user", userId };
		}
	}

	// Telegram 互通已于 2026-12-29 移除：历史 telegram/ 前缀的旧附件
	// 归入 system:unknown（与其它未知前缀一致），不再单独统计。
	return { key: "system:unknown", type: "unknown", userId: null };
}

export function summarizeR2Objects(objects = []) {
	const summaries = new Map();

	for (const object of objects) {
		const owner = storageOwnerFromObjectKey(object?.key);
		const current = summaries.get(owner.key) || {
			ownerKey: owner.key,
			ownerType: owner.type,
			ownerId: owner.userId,
			objectCount: 0,
			bytes: 0,
			latestUploadedAt: null,
		};
		const uploadedAt = object?.uploaded ? new Date(object.uploaded) : null;

		current.objectCount += 1;
		current.bytes += Math.max(0, Number(object?.size) || 0);
		if (
			uploadedAt &&
			!Number.isNaN(uploadedAt.getTime()) &&
			(!current.latestUploadedAt || uploadedAt > new Date(current.latestUploadedAt))
		) {
			current.latestUploadedAt = uploadedAt.toISOString();
		}

		summaries.set(owner.key, current);
	}

	return [...summaries.values()];
}
