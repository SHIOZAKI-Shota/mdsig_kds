// --- confirmation page: the link in the email is /confirm#<token>

const ja = (navigator.language || "").toLowerCase().startsWith("ja");
const T = ja
	? {
			title: "申請の確定",
			checking: "確認しています…",
			missing: "リンクが不完全です。メールのリンクをそのまま開いてください。",
			register: "{email} に次の鍵を登録します：{key}",
			removeOne: "{email} から次の鍵を削除します：{key}",
			removeAll: "{email} のすべての鍵を削除します。",
			submit: "確定する",
			registered: "登録しました。{email} の鍵は検証者から参照できます。",
			removed: "削除しました。",
			failed: "確定できませんでした：{error}",
		}
	: {
			title: "Confirm your request",
			checking: "Checking…",
			missing: "The link is incomplete. Open the link from the email as it is.",
			register: "Register this key for {email}: {key}",
			removeOne: "Remove this key from {email}: {key}",
			removeAll: "Remove every key for {email}.",
			submit: "Confirm",
			registered: "Registered. Verifiers can now find the key for {email}.",
			removed: "Removed.",
			failed: "Could not confirm: {error}",
		};
const fill = (s, vars = {}) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));

const $ = (id) => document.getElementById(id);
const message = $("message");
const button = $("submit");
document.documentElement.lang = ja ? "ja" : "en";
document.title = `${T.title} · md-signature key directory`;
$("title").textContent = T.title;
button.textContent = T.submit;
const show = (text, kind) => {
	message.textContent = text;
	message.className = kind ?? "";
};

// security: the token travels in the fragment, so it reaches neither server logs nor link scanners; it is dropped from the address bar here
const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname + location.search);

async function post(path, body) {
	const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
	const j = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
	return j;
}

const describe = (p) => {
	const key = `${p.type ?? ""} ${p.fingerprint ?? ""}`.trim();
	if (p.action === "register") return fill(T.register, { email: p.email, key });
	return p.fingerprint ? fill(T.removeOne, { email: p.email, key }) : fill(T.removeAll, { email: p.email });
};

if (!token) show(T.missing, "error");
else {
	show(T.checking);
	try {
		const p = await post("/v1/confirm/preview", { token });
		show(describe(p));
		button.hidden = false;
		if (p.action === "remove") button.className = "danger";
	} catch (e) {
		show(fill(T.failed, { error: e.message }), "error");
	}
}

button.addEventListener("click", async () => {
	button.disabled = true;
	try {
		const r = await post("/v1/confirm", { token });
		show(r.status === "registered" ? fill(T.registered, { email: r.email }) : T.removed, "ok");
		button.hidden = true;
	} catch (e) {
		show(fill(T.failed, { error: e.message }), "error");
		button.disabled = false;
	}
});
