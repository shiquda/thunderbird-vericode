/**
 * Vericode - Verification code detection plugin
 * Listens for new emails, detects verification codes, and adds copy functionality to system notifications
 */

const defaultSettings = {
	notificationTimeout: 15000, // Notification display time (milliseconds)
	enabled: true,
	autoCopy: false,
	postCopyAction: "none",
	regexItems: [],
	keywords: "",
	excludedEmails: "",
	excludeRegex: "",
};

let settings;
const verificationExtractor = new VerificationCodeExtractor();

// Only notifications created for copying have an entry here.
const pendingCopies = new Map();
let nextNotificationId = 0;
let latestSettingsLoad;

function loadSettings() {
	const pending = browser.storage.local.get(defaultSettings).then(result => {
		// A superseded reader must wait for the newer settings, not use the old cache.
		if (pending !== latestSettingsLoad) return latestSettingsLoad;
		settings = result;
		verificationExtractor.updateConfig(settings);
		return settings;
	});
	latestSettingsLoad = pending;
	return pending;
}

// Empty text is valid. An unavailable body must not clear a content exclusion.
async function readMessageBody(message) {
	if (message.headersOnly) return null;
	const full = await browser.messages.getFull(message.id);
	if (full.decryptionStatus === "fail" || full.decryptionStatus === "skipped") return null;

	let parts;
	try {
		parts = await browser.messages.listInlineTextParts(message.id);
	} catch {
		// Older versions may only expose the MIME tree via getFull.
		parts = [];
	}

	if (!parts.length) {
		// Only the outer message/rfc822 is the current mail. Attachments and
		// embedded messages can be anonymous.
		function collect(part) {
			for (const child of part.parts || []) {
				if (child.name || child.contentType === "message/rfc822" ||
					child.headers?.["content-disposition"]?.some(value => /^\s*attachment\b/i.test(value))) continue;
				if (typeof child.body === "string") {
					parts.push({ contentType: child.contentType, content: child.body });
				}
				collect(child);
			}
		}
		collect(full);
	}

	const text = [];
	for (const { contentType, content } of parts) {
		if (contentType && contentType !== "text/plain" && contentType !== "text/html") continue;
		if (typeof content !== "string") return null;
		const plain = contentType === "text/html"
			? await browser.messengerUtilities.convertToPlainText(content)
			: content;
		if (typeof plain !== "string") return null;
		text.push(plain);
	}
	return text.length ? text.join(" ") : null;
}

async function checkMessageForVerificationCode(header) {
	try {
		// New-mail headers can be incomplete while IMAP is still syncing.
		const message = header.author && header.subject
			? header
			: await browser.messages.get(header.id);
		// The sender parse is asynchronous too, so settings saved while it runs
		// must be applied before any rule is checked, not only after the body.
		if (!(await loadSettings()).enabled) return null;
		const result = await verificationExtractor.inspectMessage(message, async () => {
			const body = await readMessageBody(message);
			// A storage change notification may still be pending when IMAP finishes.
			await loadSettings();
			return body;
		});
		if (!(await loadSettings()).enabled) return null;
		return { author: message.author, code: result.code };
	} catch {
		console.error("Vericode: could not check a message.");
		return null;
	}
}

async function getName(message, verificationCode) {
	return browser.messengerUtilities
		.parseMailboxString(message.author)
		.then((parsedAddresses) => {
			if (parsedAddresses.length > 0) {
				return (
					parsedAddresses[0].name ||
					parsedAddresses[0].email ||
					verificationCode
				);
			}
			return verificationCode;
		});
}

async function createCodeNotification(message, text, verificationCode = null) {
	const notificationId = `vericode-${Date.now()}-${nextNotificationId++}`;
	if (verificationCode !== null) {
		pendingCopies.set(notificationId, { message, verificationCode, processing: false });
	}
	try {
		await browser.notifications.create(notificationId, {
			type: "basic",
			title: await getName(message, verificationCode || "Vericode"),
			message: text,
			iconUrl: browser.runtime.getURL("icons/icon-64.svg"),
		});
	} catch (error) {
		pendingCopies.delete(notificationId);
		throw error;
	}
	if (settings.notificationTimeout > 0) {
		setTimeout(() => {
			pendingCopies.delete(notificationId);
			browser.notifications.clear(notificationId).catch(() => {
				console.error("Vericode: could not clear a notification.");
			});
		}, settings.notificationTimeout);
	}
	return notificationId;
}

// Move explicitly to Trash instead of using delete(), whose behavior depends
// on the account's deletion settings and may permanently delete a message.
async function processCopiedMessage(messageId, action) {
	if (action === "none") return;
	if (action === "archive") {
		await browser.messages.archive([messageId]);
		return;
	}
	if (action !== "trash") throw new Error("Unknown post-copy action");

	const message = await browser.messages.get(messageId);
	const accountId = message.folder?.accountId;
	if (!accountId) throw new Error("The message does not belong to a mail account");
	const account = await browser.accounts.get(accountId, true);
	const folders = [...(account.folders || account.rootFolder?.subFolders || [])];
	const trashFolders = [];
	while (folders.length) {
		const folder = folders.pop();
		if (folder.type === "trash" || folder.specialUse?.includes("trash")) {
			trashFolders.push(folder);
		}
		folders.push(...(folder.subFolders || []));
	}
	if (trashFolders.length !== 1) {
		throw new Error("The account does not have a unique Trash folder");
	}
	const trash = trashFolders[0];
	if (trash.path === message.folder.path) return;
	await browser.messages.move([messageId], trash.id || trash);
}

// Snapshot the chosen action before copying; settings changes during the
// clipboard operation must not turn an in-flight copy into a different action.
async function copyCodeAndProcessMessage(message, verificationCode, action) {
	let copied = false;
	try {
		// A click may be much later than delivery. Automatic copies already
		// have the action from the settings used to approve this code.
		if (action === undefined) {
			action = (await browser.storage.local.get({ postCopyAction: "none" })).postCopyAction;
		}
		await navigator.clipboard.writeText(verificationCode);
		copied = true;
		await processCopiedMessage(message.id, action);
		return true;
	} catch {
		console.error(copied ? "Vericode: could not process the copied message." : "Vericode: could not copy the code.");
		const text = copied
			? "Code copied, but the email could not be processed. Check the email and your account settings."
			: "Could not copy the code. The email was not moved. Open the email to copy it manually.";
		await createCodeNotification(message, text);
		return false;
	}
}

async function handleNotificationClick(notificationId) {
	const pending = pendingCopies.get(notificationId);
	if (!pending || pending.processing) return;
	pending.processing = true;
	try {
		await copyCodeAndProcessMessage(pending.message, pending.verificationCode);
	} finally {
		pendingCopies.delete(notificationId);
		await browser.notifications.clear(notificationId);
	}
}

async function createNotificationWithCopyButton(message, verificationCode) {
	return createCodeNotification(message, `Verification code: ${verificationCode}.`, verificationCode);
}

async function autoCopyToClipboard(message, verificationCode) {
	if (await copyCodeAndProcessMessage(message, verificationCode, settings.postCopyAction)) {
		await createCodeNotification(message, `Wrote verification code to clipboard: ${verificationCode}`);
	}
}

// Handle new mail
async function handleNewMail(folder, messageList) {
	if (!(await loadSettings()).enabled) return;

	// Check each new email
	for (const message of messageList.messages) {
		const { author, code } = await checkMessageForVerificationCode(message);
		// A code accepted under the rules in force while it was parsed must not be
		// acted on after the user changed them.
		const applied = await loadSettings();
		if (!applied.enabled || author !== message.author) return;

		if (code) {
			if (applied.autoCopy) {
				await autoCopyToClipboard(message, code);
			} else {
				await createNotificationWithCopyButton(message, code);
			}

			// Only process the first verification code found
			break;
		}
	}
}

// Initialize
async function init() {
	// Load settings
	await loadSettings();

	// Listen for new mail events
	browser.messages.onNewMailReceived.addListener((folder, list) =>
		handleNewMail(folder, list).catch(() => console.error("Vericode: could not process new mail."))
	);
	browser.notifications.onClicked.addListener((notificationId) => {
		handleNotificationClick(notificationId).catch(() => {
			console.error("Vericode: could not handle a notification click.");
		});
	});
	browser.notifications.onClosed.addListener((notificationId) => {
		pendingCopies.delete(notificationId);
	});
	browser.storage.onChanged.addListener(() => {
		loadSettings().catch(() => console.error("Vericode: could not reload settings."));
	});
}

// Start plugin
init().catch(() => {
	console.error("Vericode: initialization failed.");
});
