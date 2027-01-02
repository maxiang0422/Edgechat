import { t } from "./i18n.js";
import { messageMarkdownToPlainText } from "./message-markdown.ts";

// 附件推导出的最近消息类型，与后端 messages.js 的
// lastMessagePreviewKind 保持一致。
export function messageAttachmentKind(attachment) {
	if (!attachment) return null;
	if (attachment.kind === "voice") return "voice";
	if (typeof attachment.type === "string" && attachment.type.startsWith("image/")) return "image";
	if (typeof attachment.type === "string" && attachment.type.startsWith("video/")) return "video";
	if (typeof attachment.type === "string" && attachment.type.startsWith("audio/")) return "audio";
	return "file";
}

// 从一条消息对象（{ content, attachment }）里取出列表预览用的原始字段：
// 正文优先；正文为空时只有文件类附件才用文件名当文本，图片 / 视频 /
// 语音 / 音频走类型代称，由 messagePreviewText 按 i18n 显示。
export function messagePreviewParts(message) {
	const kind = messageAttachmentKind(message?.attachment);
	const content = String(message?.content || "");
	const text =
		content || (kind === "file" ? String(message?.attachment?.name || "") : "");
	return { text, kind };
}

// 列表里显示的那一行：有正文显示正文（去掉 markdown 标记），没正文按
// 类型显示代称；什么都没有返回 ""，调用方再回退到固定文案。
export function messagePreviewText({ content = "", kind = null } = {}) {
	const plain = messageMarkdownToPlainText(String(content || ""));
	if (plain) return plain;
	if (kind === "voice") return t("voice.fallback");
	if (kind === "image") return t("messages.photo");
	if (kind === "video") return t("messages.video");
	if (kind === "audio") return t("messages.audio");
	if (kind === "file") return t("messages.attachment");
	return "";
}
