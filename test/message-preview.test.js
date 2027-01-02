import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { CHINESE_LOCALE, setLocale } from "../frontend/src/i18n.js";
import {
	messageAttachmentKind,
	messagePreviewParts,
	messagePreviewText,
} from "../frontend/src/message-preview.js";

beforeEach(async () => {
	await setLocale(CHINESE_LOCALE);
});

test("最近消息预览：正文去 markdown、附件按类型显示代称", () => {
	assert.equal(messagePreviewText({ content: "hello **world**", kind: null }), "hello world");
	assert.equal(messagePreviewText({ content: "晚上一起开黑吗", kind: null }), "晚上一起开黑吗");
	assert.equal(messagePreviewText({ content: "", kind: "image" }), "图片");
	assert.equal(messagePreviewText({ content: "", kind: "video" }), "视频");
	assert.equal(messagePreviewText({ content: "", kind: "audio" }), "音频");
	assert.equal(messagePreviewText({ content: "", kind: "voice" }), "语音消息");
	assert.equal(messagePreviewText({ content: "", kind: "file" }), "附件");
	assert.equal(messagePreviewText({}), "");
	assert.equal(messagePreviewText({ content: "   ", kind: null }), "");
});

test("最近消息预览原始字段：正文优先，文件类附件用文件名", () => {
	assert.deepEqual(
		messagePreviewParts({ content: "", attachment: { kind: null, type: "application/pdf", name: "报告.pdf" } }),
		{ text: "报告.pdf", kind: "file" },
	);
	assert.deepEqual(
		messagePreviewParts({ content: "带图", attachment: { kind: null, type: "image/png", name: "pic.png" } }),
		{ text: "带图", kind: "image" },
	);
	assert.deepEqual(
		messagePreviewParts({ content: "", attachment: { kind: "voice", type: "audio/ogg", name: "voice.ogg" } }),
		{ text: "", kind: "voice" },
	);
	assert.deepEqual(messagePreviewParts({ content: "你好", attachment: null }), { text: "你好", kind: null });
	assert.deepEqual(messagePreviewParts(null), { text: "", kind: null });
});

test("附件类型推导与后端规则一致", () => {
	assert.equal(messageAttachmentKind({ kind: "voice", type: "audio/ogg" }), "voice");
	assert.equal(messageAttachmentKind({ kind: null, type: "image/png" }), "image");
	assert.equal(messageAttachmentKind({ kind: null, type: "video/mp4" }), "video");
	assert.equal(messageAttachmentKind({ kind: "audio", type: "audio/mpeg" }), "audio");
	assert.equal(messageAttachmentKind({ kind: null, type: "application/pdf", name: "a.pdf" }), "file");
	assert.equal(messageAttachmentKind(null), null);
	assert.equal(messageAttachmentKind(undefined), null);
});
