import { keyFingerprint } from "@mdsig/core";
import type { KdsEnv } from "./env";

// --- confirmation mail

export interface Confirmation {
	action: "register" | "remove";
	email: string;
	type: string | null;
	key: string | null;
	link: string;
}

export type MailSender = (message: { to: string; subject: string; text: string; html: string }) => Promise<void>;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// security: nothing the requester typed (such as the key label) goes into the mail, so it cannot carry a phishing text
export async function confirmationMail(c: Confirmation): Promise<{ subject: string; text: string; html: string }> {
	const fp = c.type && c.key ? await keyFingerprint(`${c.type}:${c.key}`) : null;
	const register = c.action === "register";
	const subject = register ? "鍵の登録の確認 / Confirm your md-signature key" : "鍵の削除の確認 / Confirm the removal of your md-signature key";
	const ja = register
		? [`${c.email} に md-signature の署名用の鍵を登録する申請がありました。`, `鍵：${c.type}（フィンガープリント ${fp}）`, "申請した覚えがある場合は、次のリンクを開いて登録を確定してください。", "心当たりがない場合は、このメールを無視してください。鍵は登録されません。"]
		: [`${c.email} に登録された md-signature の鍵を削除する申請がありました。`, fp ? `対象：${c.type}（フィンガープリント ${fp}）` : "対象：このアドレスのすべての鍵", "申請した覚えがある場合は、次のリンクを開いて削除を確定してください。", "心当たりがない場合は、このメールを無視してください。鍵は削除されません。"];
	const en = register
		? [`Someone asked to register an md-signature signing key for ${c.email}.`, `Key: ${c.type} (fingerprint ${fp})`, "If this was you, open the link below to confirm.", "If not, ignore this email. The key will not be registered."]
		: [`Someone asked to remove the md-signature keys registered for ${c.email}.`, fp ? `Key: ${c.type} (fingerprint ${fp})` : "Keys: every key for this address", "If this was you, open the link below to confirm.", "If not, ignore this email. Nothing will be removed."];
	const note = ["このリンクの有効期限は24時間です。/ The link expires in 24 hours.", `${new URL(c.link).host} (md-signature key directory)`];
	const text = [...ja, "", c.link, "", ...en, "", c.link, "", ...note].join("\n");
	const p = (l: string[]) => l.map((s) => `<p>${esc(s)}</p>`).join("");
	const button = `<p><a href="${esc(c.link)}">${esc(c.link)}</a></p>`;
	const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.6">${p(ja)}${button}<hr>${p(en)}${button}<hr><p style="color:#666;font-size:90%">${note.map(esc).join("<br>")}</p></body></html>`;
	return { subject, text, html };
}

export function emailSender(env: KdsEnv): MailSender {
	return async (m) => {
		await env.EMAIL.send({ from: { email: env.MAIL_FROM, name: "md-signature key directory" }, to: m.to, subject: m.subject, text: m.text, html: m.html });
	};
}
