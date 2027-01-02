import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { useChatSidebar } from "../frontend/src/composables/useChatSidebar.js";
import { CHINESE_LOCALE, setLocale } from "../frontend/src/i18n.js";

beforeEach(async () => {
	await setLocale(CHINESE_LOCALE);
});

test("会话列表按最后消息时间排序，不再置顶 general", () => {
	const sidebar = useChatSidebar({
		applyActiveChannel() {},
		selectDm() {},
	});
	const newer = "2026-07-28T12:00:00.000Z";
	const older = "2026-07-01T12:00:00.000Z";

	sidebar.channels.value = [
		{
			id: 1,
			name: "general",
			kind: "public",
			isMember: true,
			lastMessageAt: older,
		},
		{
			id: 2,
			name: "Team",
			kind: "private",
			isMember: true,
			lastMessageAt: newer,
		},
		{
			id: 4,
			name: "公开讨论",
			kind: "public",
			isMember: false,
			memberCount: 3,
			lastMessageAt: newer,
		},
	];
	sidebar.dms.value = [
		{
			id: 3,
			kind: "dm",
			otherUser: { username: "alice", displayName: "Alice", avatarUrl: "" },
			lastMessageAt: newer,
		},
	];

	assert.deepEqual(
		sidebar.conversationItems.value.map((item) => item.key),
		["dm:3", "private:2", "public:1"],
	);
	// general 如今只是普通群，副标题与其它群一样显示群主，不再显示“全员群组”。
	assert.equal(sidebar.conversationItems.value[2].subtitle, "群主 未知");
	assert.deepEqual(
		sidebar.publicGroupItems.value.map((item) => item.key),
		["public:4"],
	);
	assert.equal(sidebar.publicGroupItems.value[0].subtitle, "3 位成员");
	sidebar.channels.value[1].unreadCount = 4;
	sidebar.channels.value[1].mentionUnreadCount = 2;
	assert.equal(sidebar.conversationItems.value.find((item) => item.id === 2).mentionUnreadCount, 2);
	sidebar.markConversationRead("private", 2);
	assert.equal(sidebar.channels.value[1].unreadCount, 0);
	assert.equal(sidebar.channels.value[1].mentionUnreadCount, 0);
});

test("未加入公开群确认加入后才进入普通会话列表", async () => {
	const calls = [];
	const sidebar = useChatSidebar({
		applyActiveChannel() {},
		selectDm() {},
		sidebarApi: {
			async joinChannel(channelId) {
				calls.push(["joinChannel", channelId]);
			},
			async markRoomRead() {},
			async bootstrap() {
				return { channels: [], dms: [], users: [] };
			},
		},
	});
	const channel = {
		id: 8,
		name: "开发交流",
		kind: "public",
		isGeneral: false,
		isMember: false,
		memberCount: 5,
	};
	sidebar.channels.value = [channel];

	assert.equal(sidebar.conversationItems.value.length, 0);
	assert.equal(sidebar.publicGroupItems.value.length, 1);
	await sidebar.joinPublicChannel(channel);

	assert.deepEqual(calls, [["joinChannel", 8]]);
	assert.equal(channel.isMember, true);
	assert.equal(channel.myRole, "member");
	assert.equal(channel.memberCount, 6);
	assert.equal(sidebar.publicGroupItems.value.length, 0);
	assert.deepEqual(
		sidebar.conversationItems.value.map((item) => item.key),
		["public:8"],
	);
});

test("会话列表显示最近消息文本，没有消息时回退固定文案", () => {
	const sidebar = useChatSidebar({
		applyActiveChannel() {},
		selectDm() {},
	});
	sidebar.dms.value = [
		{
			id: 3,
			kind: "dm",
			otherUser: { username: "alice", displayName: "Alice", avatarUrl: "" },
			lastMessageAt: "2026-07-28T12:00:00.000Z",
			lastMessageText: "晚上一起开黑吗",
			lastMessageKind: null,
		},
		{
			id: 4,
			kind: "dm",
			otherUser: { username: "bob", displayName: "Bob", avatarUrl: "" },
			lastMessageAt: "2026-07-28T11:00:00.000Z",
			lastMessageText: "",
			lastMessageKind: "image",
		},
		{
			id: 5,
			kind: "dm",
			otherUser: { username: "carol", displayName: "Carol", avatarUrl: "" },
			lastMessageAt: "2026-07-28T10:00:00.000Z",
		},
	];
	sidebar.channels.value = [
		{
			id: 1,
			name: "Team",
			kind: "private",
			isMember: true,
			ownerDisplayName: "Alice",
			lastMessageAt: "2026-07-28T09:00:00.000Z",
			lastMessageText: "",
			lastMessageKind: "voice",
		},
	];

	const items = sidebar.conversationItems.value;
	assert.equal(items.find((item) => item.key === "dm:3").subtitle, "晚上一起开黑吗");
	assert.equal(items.find((item) => item.key === "dm:4").subtitle, "图片");
	assert.equal(items.find((item) => item.key === "dm:5").subtitle, "联系人 @carol");
	assert.equal(items.find((item) => item.key === "private:1").subtitle, "语音消息");
});

test("收到新消息更新列表预览，旧消息不覆盖新预览", () => {
	const sidebar = useChatSidebar({
		applyActiveChannel() {},
		selectDm() {},
	});
	sidebar.dms.value = [
		{
			id: 3,
			kind: "dm",
			otherUser: { username: "alice", displayName: "Alice", avatarUrl: "" },
			lastMessageAt: "2026-07-28T12:00:00.000Z",
			lastMessageText: "旧的",
			lastMessageKind: null,
		},
	];
	const subtitle = () =>
		sidebar.conversationItems.value.find((item) => item.key === "dm:3").subtitle;

	sidebar.applyConversationActivity({
		kind: "dm",
		roomId: 3,
		lastMessageAt: "2026-07-28T12:01:00.000Z",
		lastMessageText: "新的",
		lastMessageKind: null,
		unreadCount: 1,
	});
	assert.equal(subtitle(), "新的");

	// 乱序到达的旧消息只更新未读数，不顶掉新预览。
	sidebar.applyConversationActivity({
		kind: "dm",
		roomId: 3,
		lastMessageAt: "2026-07-28T11:00:00.000Z",
		lastMessageText: "更旧的",
		lastMessageKind: null,
		unreadCount: 2,
	});
	assert.equal(subtitle(), "新的");
	assert.equal(sidebar.dms.value[0].unreadCount, 2);

	// 只有附件的新消息：正文为空，按类型显示代称。
	sidebar.applyConversationActivity({
		kind: "dm",
		roomId: 3,
		lastMessageAt: "2026-07-28T12:02:00.000Z",
		lastMessageText: "",
		lastMessageKind: "image",
	});
	assert.equal(subtitle(), "图片");
});
