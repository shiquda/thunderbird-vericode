import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const core = readFileSync(new URL("../lib/verification-core.js", import.meta.url), "utf8");
const background = readFileSync(new URL("../background.js", import.meta.url), "utf8");

async function setup({ action = "none", writeClipboard, trash = true, failMove = false, settings = {} } = {}) {
	const inbox = { id: "a://Inbox", accountId: "a", path: "/Inbox" };
	const trashFolder = { id: "a://Trash", accountId: "a", path: "/Trash", specialUse: ["trash"] };
	const secondInbox = { id: "b://Inbox", accountId: "b", path: "/Inbox" };
	const trashFolders = new Map([
		["a", trashFolder],
		["b", { id: "b://Trash", accountId: "b", path: "/Trash", specialUse: ["trash"] }],
	]);
	const messages = new Map([
		[1, { id: 1, author: "First <first@example.invalid>", folder: inbox }],
		[2, { id: 2, author: "Second <second@example.invalid>", folder: secondInbox }],
	]);
	const state = { diagnostics: [], clipboard: null, operations: [], accounts: [], notifications: new Map() };
	const listeners = { clicked: [], closed: [], newMail: [] };
	const context = {
		module: { exports: {} },
		console: {
			log: (...args) => state.diagnostics.push(args),
			error: (...args) => state.diagnostics.push(args),
		},
		setTimeout() { throw new Error("Tests disable notification expiry"); },
		navigator: { clipboard: { async writeText(code) {
			if (writeClipboard) await writeClipboard(code);
			state.clipboard = code;
		} } },
		browser: {
			runtime: { getURL: path => path },
			storage: {
				local: {
					get: async defaults => ({ ...defaults, postCopyAction: action, notificationTimeout: 0, ...settings }),
					set: async values => { if ("postCopyAction" in values) action = values.postCopyAction; },
				},
				onChanged: { addListener() {} },
			},
			messengerUtilities: { parseMailboxString: async author => [{ name: author, email: author }] },
			accounts: { async get(accountId) {
				state.accounts.push(accountId);
				if (!trashFolders.has(accountId)) throw new Error("Unknown account");
				return { id: accountId, folders: trash ? [{ subFolders: [trashFolders.get(accountId)] }] : [] };
			} },
			messages: {
				onNewMailReceived: { addListener: fn => listeners.newMail.push(fn) },
				get: async id => messages.get(id),
				async archive(ids) {
					state.operations.push({ kind: "archive", ids: [...ids], clipboard: state.clipboard });
					for (const id of ids) messages.get(id).folder = { ...messages.get(id).folder, path: "/Archives" };
				},
				async move(ids, destination) {
					if (failMove) throw new Error("Folder is read-only");
					const destinationFolder = [...trashFolders.values()].find(folder => folder.id === destination);
					if (!destinationFolder) throw new Error("Unknown destination");
					state.operations.push({ kind: "trash", ids: [...ids], clipboard: state.clipboard });
					for (const id of ids) messages.get(id).folder = destinationFolder;
				},
				async delete() { throw new Error("Permanent/account-configured deletion must never be used"); },
			},
			notifications: {
				create: async (id, options) => { state.notifications.set(id, options); return id; },
				clear: async id => {
					const removed = state.notifications.delete(id);
					for (const fn of listeners.closed) fn(id);
					return removed;
				},
				onClicked: { addListener: fn => listeners.clicked.push(fn) },
				onClosed: { addListener: fn => listeners.closed.push(fn) },
			},
		},
	};
	runInNewContext(core, context);
	await runInNewContext(background, context);
	const evaluate = code => runInNewContext(code, context);
	return {
		state, messages, listeners, evaluate, browser: context.browser,
		create: (id, code) => evaluate(`createNotificationWithCopyButton(${JSON.stringify(messages.get(id))}, ${JSON.stringify(code)})`),
		click: id => evaluate(`handleNotificationClick(${JSON.stringify(id)})`),
	};
}

for (const path of ["subject", "body"]) {
	for (const [name, patch] of [
		["detection disabled", { enabled: false }],
		["sender excluded", { excludedEmails: "sender@example.invalid" }],
		["six-digit patterns only", { regexItems: [{ pattern: "\\b[0-9]{6}\\b", priority: 1 }] }],
		["content excluded", { excludeRegex: "Private" }],
		["automatic copy disabled", { autoCopy: false }],
	]) {
		test(`Settings saved during ${path} sender check: ${name}`, async () => {
			const settings = {
				autoCopy: true, postCopyAction: "archive", excludedEmails: "other@example.invalid",
				excludeRegex: path === "body" ? "ignore" : "",
			};
			const app = await setup({ settings });
			const message = { id: 1, subject: "Ваш код – 0482", author: "sender@example.invalid" };
			let bodyRead = false;
			app.browser.messages.getFull = async () => {
				bodyRead = true;
				return { parts: [{ contentType: "text/plain", body: "Private" }] };
			};
			app.browser.messages.listInlineTextParts = async () => [];
			let saved = false;
			app.browser.messengerUtilities.parseMailboxString = async email => {
				if (!saved && bodyRead === (path === "body")) {
					// The write is persisted, but storage.onChanged hasn't fired yet.
					Object.assign(settings, patch);
					saved = true;
				}
				return [{ email }];
			};
			await app.listeners.newMail[0]({}, { messages: [message] });
			assert.equal(saved, true);
			assert.equal(app.state.clipboard, null);
			assert.deepEqual(app.state.operations, []);
			assert.deepEqual([...app.state.notifications.values()].map(item => item.message),
				patch.autoCopy === false ? ["Verification code: 0482."] : []);
		});
	}
}

test("A sender excluded while incomplete headers load cannot trigger an automatic copy", async () => {
	const settings = { autoCopy: true, postCopyAction: "archive" };
	const app = await setup({ settings });
	app.browser.messages.get = async id => {
		settings.excludedEmails = "sender@example.invalid";
		return { id, author: settings.excludedEmails, subject: "Ваш код – 0482" };
	};
	await app.listeners.newMail[0]({}, { messages: [{ id: 1 }] });
	assert.equal(app.state.clipboard, null);
	assert.deepEqual(app.state.operations, []);
	assert.equal(app.state.notifications.size, 0);
});

test("An unreadable message does not suppress a later code in the batch", async () => {
	const app = await setup();
	app.browser.messages.getFull = async () => { throw new Error("Not ready"); };
	await app.listeners.newMail[0]({}, { messages: [
		{ id: 1, subject: "Sign in", author: "first@example.invalid" },
		{ id: 2, subject: "Ваш код – 0482", author: "second@example.invalid" },
	] });
	assert.deepEqual([...app.state.notifications.values()].map(item => item.message), ["Verification code: 0482."]);
	await app.click([...app.state.notifications.keys()][0]);
	assert.equal(app.state.clipboard, "0482");
});

async function receive({
	subject = "Ваш код – 0482", body, settings = {}, author = "sender@example.invalid",
	parse, full, inline, headersOnly = false,
} = {}) {
	const app = await setup({ settings });
	const message = app.messages.get(1);
	Object.assign(message, { subject, author, headersOnly });
	if (parse) app.browser.messengerUtilities.parseMailboxString = parse;
	app.browser.messengerUtilities.convertToPlainText = async html => html.replace(/<[^>]+>/g, "");
	let bodyReads = 0;
	app.browser.messages.getFull = async () => {
		bodyReads++;
		if (full) return full;
		if (body === undefined) throw new Error("IMAP body not ready");
		return { body };
	};
	app.browser.messages.listInlineTextParts = inline || (async () => [{ contentType: "text/plain", content: body }]);
	await app.listeners.newMail[0](message.folder, { messages: [message] });
	return { ...app.state, bodyReads, notices: [...app.state.notifications.values()].map(item => item.message) };
}

test("An exact Russian subject can notify before IMAP delivers the body", async () => {
	const result = await receive();
	assert.equal(result.bodyReads, 0);
	assert.deepEqual(result.notices, ["Verification code: 0482."]);
});

for (const [name, patch] of [
	["six-digit patterns only", { regexItems: [{ pattern: "\\b[0-9]{6}\\b", priority: 1 }] }],
	["detection disabled", { enabled: false }],
	["sender excluded", { excludedEmails: "sender@example.invalid" }],
	["content excluded", { excludeRegex: "Hello" }],
]) {
	test(`Settings saved during the body read: ${name}`, async () => {
		const settings = { excludeRegex: "ignore", autoCopy: true, postCopyAction: "archive" };
		const app = await setup({ settings });
		const message = Object.assign(app.messages.get(1), { subject: "Ваш код – 0482", author: "sender@example.invalid" });
		// Change persisted settings inside the read, before storage.onChanged fires.
		app.browser.messages.getFull = async () => {
			Object.assign(settings, patch);
			return { body: "Hello" };
		};
		app.browser.messages.listInlineTextParts = async () => [{ contentType: "text/plain", content: "Hello" }];
		await app.listeners.newMail[0](message.folder, { messages: [message] });
		assert.equal(app.state.clipboard, null);
		assert.deepEqual(app.state.operations, []);
		assert.deepEqual([...app.state.notifications.values()].map(item => item.message), []);
	});
}

// Turning automatic copying off must keep the code, then act on what is saved.
test("A settings change during the body read keeps the code but drops the copy", async () => {
	const settings = { excludeRegex: "ignore", autoCopy: true, postCopyAction: "archive" };
	const app = await setup({ settings });
	const message = Object.assign(app.messages.get(1), { subject: "Ваш код – 0482", author: "sender@example.invalid" });
	app.browser.messages.getFull = async () => {
		settings.autoCopy = false;
		return { body: "Hello" };
	};
	app.browser.messages.listInlineTextParts = async () => [{ contentType: "text/plain", content: "Hello" }];
	await app.listeners.newMail[0](message.folder, { messages: [message] });
	assert.equal(app.state.clipboard, null);
	assert.deepEqual(app.state.operations, []);
	assert.deepEqual([...app.state.notifications.values()].map(item => item.message), ["Verification code: 0482."]);
});

test("New mail waits for a newer settings read that is still pending", async () => {
	const app = await setup({ settings: { autoCopy: true, postCopyAction: "archive" } });
	const message = { id: 1, subject: "Ваш код – 0482", author: "sender@example.invalid" };
	const reads = [];
	app.browser.storage.local.get = defaults => new Promise(resolve => {
		reads.push(enabled => resolve({ ...defaults, enabled, autoCopy: true, postCopyAction: "archive", notificationTimeout: 0 }));
	});
	const delivery = app.listeners.newMail[0]({}, { messages: [message] });
	const newer = app.evaluate("loadSettings()");
	reads[0](true);
	// Let the earlier read finish while the new preference is still loading.
	await new Promise(resolve => setImmediate(resolve));
	reads[1](false);
	await Promise.all([newer, delivery]);
	assert.equal(app.state.clipboard, null);
	assert.deepEqual(app.state.operations, []);
	assert.equal(app.state.notifications.size, 0);
});

test("The body still delivers a code when the subject phrase is rejected", async () => {
	// "Ваш код – 0482" there is a price-like line, but the body carries a real code.
	const result = await receive({
		subject: "Ваш код – 0482 руб.",
		body: "Your verification code is 123456.",
	});
	assert.deepEqual(result.notices, ["Verification code: 123456."]);
});

test("The fallback reads a body below the message/rfc822 envelope and skips nested mail", async () => {
	const parts = [
		{ contentType: "message/rfc822", parts: [{ contentType: "text/plain", body: "Verification code: 111111" }] },
		{ contentType: "text/plain", headers: { "content-disposition": ["attachment"] }, body: "Verification code: 222222" },
		{ contentType: "text/plain", name: "note.txt", body: "Verification code: 333333" },
	];
	const full = { contentType: "message/rfc822", partName: "", parts: [{ contentType: "multipart/mixed", parts }] };
	for (const inline of [async () => { throw new Error("Unsupported"); }, async () => []]) {
		const sample = { subject: "Sign in", full, inline };
		assert.deepEqual((await receive(sample)).notices, []);
		parts.push({ contentType: "text/plain", body: "Your verification code is 492308." });
		assert.deepEqual((await receive(sample)).notices, ["Verification code: 492308."]);
		parts.pop();
	}
});

test("Content rules distinguish unavailable mail from an available empty body", async () => {
	const settings = { excludeRegex: "ignore me" };
	for (const subject of ["Ваш код – 0482", "Your verification code is 492308"]) {
		for (const sample of [
			{}, { body: "Ignore me" }, { headersOnly: true, body: "" },
			{ full: { parts: [] }, inline: async () => [] },
			{ full: { decryptionStatus: "fail" }, body: "" },
		]) {
			assert.deepEqual((await receive({ settings, subject, ...sample })).notices, []);
		}
		for (const body of ["", "  ", "Allowed"]) {
			const result = await receive({ settings, subject, body });
			assert.equal(result.bodyReads, 1);
			assert.equal(result.notices.length, 1);
		}
	}
});

test("Empty inline lists and older clients fall back to the full MIME body", async () => {
	const settings = { excludeRegex: "blocked" };
	for (const inline of [async () => [], async () => { throw new Error("Unsupported"); }]) {
		for (const body of ["Allowed", "Blocked"]) {
			const full = { parts: [{ parts: [{ contentType: "text/plain", body }] }] };
			const result = await receive({ settings, full, inline });
			assert.equal(result.notices.length, body === "Allowed" ? 1 : 0);
		}
	}
});

test("HTML content is checked as text, including when falling back to MIME parts", async () => {
	const settings = { excludeRegex: "private" };
	const full = { parts: [{ contentType: "text/html", body: "<b>Pri</b>vate" }] };
	for (const parts of [[], [{ contentType: "text/html", content: "<b>Pri</b>vate" }]]) {
		const result = await receive({ settings, full, inline: async () => parts });
		assert.deepEqual(result.notices, []);
	}
	const allowed = await receive({
		settings, full, inline: async () => [{ contentType: "text/html", content: "<b>Allowed</b>" }],
	});
	assert.deepEqual(allowed.notices, ["Verification code: 0482."]);
});

test("A missing, invalid or excluded sender cannot trigger copying or archiving", async () => {
	const settings = { excludedEmails: "sender@example.invalid", autoCopy: true, postCopyAction: "archive" };
	for (const sample of [
		{}, { author: "" }, { parse: async () => [] }, { parse: async () => [{}] },
		{ parse: async () => [{ email: "unknown" }] },
		{ parse: async () => { throw new Error("Parse failed"); } },
		{ parse: async () => [{ email: "ok@example.invalid" }, { email: "Sender@example.invalid" }] },
	]) {
		for (const mail of [{}, { subject: "Sign in", body: "Your verification code is 492308." }]) {
			const result = await receive({ settings, ...mail, ...sample });
			assert.equal(result.bodyReads, 0);
			assert.equal(result.clipboard, null);
			assert.deepEqual(result.operations, []);
			assert.deepEqual(result.notices, []);
		}
	}
	const allowed = await receive({ settings, author: "ok@example.invalid" });
	assert.equal(allowed.clipboard, "0482");
	assert.equal(allowed.operations[0].kind, "archive");
});

test("Sender exclusions take precedence over content checks on a code subject", async () => {
	const settings = { excludedEmails: "Sender@example.invalid", excludeRegex: "private" };
	const skipped = await receive({ settings, body: "Allowed" });
	assert.equal(skipped.bodyReads, 0);
	assert.deepEqual(skipped.notices, []);

	const author = "ok@example.invalid";
	const blocked = await receive({ settings, author, body: "Private" });
	assert.equal(blocked.bodyReads, 1);
	assert.deepEqual(blocked.notices, []);
	const allowed = await receive({ settings, author, body: "Allowed" });
	assert.deepEqual(allowed.notices, ["Verification code: 0482."]);
});

test("Only the allowed message in a batch needs a body lookup", async () => {
	const app = await setup({ settings: { excludedEmails: "first@example.invalid" } });
	const first = { id: 1, subject: "Sign in", author: "first@example.invalid" };
	const second = { id: 2, subject: "Sign in", author: "second@example.invalid" };
	const reads = [];
	app.browser.messages.getFull = async id => {
		reads.push(["full", id]);
		return {};
	};
	app.browser.messages.listInlineTextParts = async id => {
		reads.push(["inline", id]);
		return [{ contentType: "text/plain", content: "Your verification code is 492308." }];
	};
	await app.listeners.newMail[0](app.messages.get(1).folder, { messages: [first, second] });
	assert.deepEqual(reads, [["full", 2], ["inline", 2]]);
	assert.deepEqual([...app.state.notifications.values()].map(item => item.message), ["Verification code: 492308."]);
});

test("Disabled detection, a split label and a body alone do not trigger the subject shortcut", async () => {
	for (const sample of [
		{ settings: { enabled: false } }, { subject: "Ваш код", body: "– 0482" },
		{ subject: "", body: "Ваш код – 0482" },
		{ settings: { regexItems: [{ pattern: "[0-9]{6}", priority: 1 }] }, body: "Allowed" },
	]) {
		assert.deepEqual((await receive(sample)).notices, []);
	}
});

test("Successful detection and ordinary exclusions do not log codes or settings", async () => {
	for (const settings of [{}, { excludedEmails: "sender@example.invalid" }, { excludeRegex: "private" }]) {
		const result = await receive({ settings, body: "Private" });
		assert.deepEqual(result.diagnostics, []);
	}
	const generic = await receive({ subject: "Login", body: "Your verification code is 482913." });
	assert.equal(generic.notices.length, 1);
	assert.deepEqual(generic.diagnostics, []);
});

test("Diagnostic messages identify the failed operation without raw patterns or exceptions", async () => {
	const app = await setup({
		settings: { regexItems: [{ pattern: "[private" }], excludeRegex: "[secret" },
		writeClipboard: async () => { throw new Error("Untrusted clipboard details"); },
	});
	await app.click(await app.create(1, "123456"));
	assert.deepEqual(app.state.diagnostics, [
		["Vericode: invalid detection pattern."],
		["Vericode: invalid exclusion pattern."],
		["Vericode: could not copy the code."],
	]);
});

test("Rejected notification promises do not disclose the original error", async () => {
	const app = await setup();
	app.browser.notifications.create = async () => { throw new Error("Private notification details"); };
	const message = { ...app.messages.get(1), subject: "Ваш код – 0482" };
	await app.listeners.newMail[0](message.folder, { messages: [message] });
	assert.deepEqual(app.state.diagnostics, [["Vericode: could not process new mail."]]);
});

test("Clicking one of several notifications copies and archives only its email", async () => {
	const app = await setup({ action: "archive" });
	const first = await app.create(1, "111111");
	const second = await app.create(2, "222222");
	await app.click(first);
	assert.equal(app.state.clipboard, "111111");
	assert.equal(app.messages.get(1).folder.path, "/Archives");
	assert.equal(app.messages.get(2).folder.path, "/Inbox");
	assert.equal(app.state.notifications.has(second), true);
	await app.click(second);
	assert.equal(app.state.clipboard, "222222");
	assert.equal(app.messages.get(2).folder.path, "/Archives");
});

test("Default action copies the code without changing the email", async () => {
	const app = await setup();
	await app.click(await app.create(1, "123456"));
	assert.equal(app.state.clipboard, "123456");
	assert.equal(app.messages.get(1).folder.path, "/Inbox");
	assert.deepEqual(app.state.operations, []);
});

test("Trash action uses the copied email's own account and never delete", async () => {
	const app = await setup({ action: "trash" });
	await app.click(await app.create(2, "654321"));
	assert.equal(app.messages.get(2).folder.path, "/Trash");
	assert.equal(app.messages.get(2).folder.accountId, "b");
	assert.equal(app.messages.get(1).folder.path, "/Inbox");
	assert.deepEqual(app.state.accounts, ["b"]);
	assert.deepEqual(app.state.operations, [{ kind: "trash", ids: [2], clipboard: "654321" }]);
});

test("Clipboard failure prevents both archive and trash actions", async () => {
	for (const action of ["archive", "trash"]) {
		const app = await setup({ action, writeClipboard: async () => { throw new Error("Clipboard denied"); } });
		await app.click(await app.create(1, "123456"));
		assert.equal(app.state.clipboard, null);
		assert.equal(app.messages.get(1).folder.path, "/Inbox");
		assert.deepEqual(app.state.operations, []);
	}
});

test("Missing or read-only Trash does not fall back to deletion", async () => {
	for (const options of [{ trash: false }, { failMove: true }]) {
		const app = await setup({ action: "trash", ...options });
		await app.click(await app.create(1, "123456"));
		assert.equal(app.state.clipboard, "123456");
		assert.equal(app.messages.get(1).folder.path, "/Inbox");
		assert.deepEqual(app.state.operations, []);
	}
});

test("Repeated clicks while copying do not repeat the mail action", async () => {
	let finishCopy;
	const app = await setup({ action: "archive", writeClipboard: () => new Promise(resolve => { finishCopy = resolve; }) });
	const id = await app.create(1, "123456");
	const firstClick = app.click(id);
	await app.click(id);
	assert.equal(app.messages.get(1).folder.path, "/Inbox");
	finishCopy();
	await firstClick;
	await app.click(id);
	assert.deepEqual(app.state.operations, [{ kind: "archive", ids: [1], clipboard: "123456" }]);
});

test("Changing the action while copying cannot enable an unexpected move", async () => {
	let finishCopy;
	let startedCopy;
	const copying = new Promise(resolve => { startedCopy = resolve; });
	const app = await setup({ writeClipboard: () => new Promise(resolve => { finishCopy = resolve; startedCopy(); }) });
	const copy = app.click(await app.create(1, "123456"));
	await copying;
	await app.evaluate('browser.storage.local.set({postCopyAction: "trash"})');
	finishCopy();
	await copy;
	assert.equal(app.state.clipboard, "123456");
	assert.equal(app.messages.get(1).folder.path, "/Inbox");
	assert.deepEqual(app.state.operations, []);
});

test("Automatic copying applies the same archive action", async () => {
	const app = await setup({ action: "archive" });
	await app.evaluate('autoCopyToClipboard({id: 2, author: "Second"}, "654321")');
	assert.equal(app.state.clipboard, "654321");
	assert.equal(app.messages.get(2).folder.path, "/Archives");
	assert.equal(app.messages.get(1).folder.path, "/Inbox");
});

test("Closing a notification makes later clicks harmless", async () => {
	const app = await setup({ action: "trash" });
	const id = await app.create(1, "123456");
	for (const close of app.listeners.closed) close(id);
	await app.click(id);
	assert.equal(app.state.clipboard, null);
	assert.equal(app.messages.get(1).folder.path, "/Inbox");
	assert.deepEqual(app.state.operations, []);
});

test("An older settings read cannot re-enable Trash after the user selects no action", async () => {
	const app = await setup();
	await app.evaluate(`(async () => {
		const reads = [];
		const originalGet = browser.storage.local.get;
		browser.storage.local.get = () => new Promise(resolve => reads.push(resolve));
		const older = loadSettings();
		const newer = loadSettings();
		reads[1]({ ...settings, postCopyAction: "none" });
		await newer;
		reads[0]({ ...settings, postCopyAction: "trash" });
		await older;
		browser.storage.local.get = originalGet;
	})()`);
	await app.click(await app.create(1, "123456"));
	assert.equal(app.state.clipboard, "123456");
	assert.equal(app.messages.get(1).folder.path, "/Inbox");
	assert.deepEqual(app.state.operations, []);
});

test("Rapid settings changes cannot turn off the latest automatic-copy selection", async () => {
	const app = await setup();
	await app.evaluate(`(async () => {
		const reads = [];
		const originalGet = browser.storage.local.get;
		browser.storage.local.get = () => new Promise(resolve => reads.push(resolve));
		const older = loadSettings();
		const newer = loadSettings();
		reads[1]({ ...settings, autoCopy: true });
		await newer;
		reads[0]({ ...settings, autoCopy: false });
		await older;
		browser.storage.local.get = originalGet;
		// The stored settings are what automatic copying is decided on: the
		// superseded read only lost the race for the cache.
		browser.storage.local.get = async defaults => ({ ...defaults, ...settings });
		settings.autoCopy = false;
		const messages = [{ id: 2, author: "Second", subject: "Ваш код – 654321" }];
		await handleNewMail({}, { messages });
		settings.autoCopy = true;
		await handleNewMail({}, { messages });
	})()`);
	assert.equal(app.state.clipboard, "654321");
	assert.deepEqual(app.state.operations, []);
});
