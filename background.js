/**
 * Vericode - Verification code detection plugin
 * Listens for new emails, detects verification codes, and adds copy functionality to system notifications
 */

// Store settings
let settings = {
	notificationTimeout: 15000, // Notification display time (milliseconds)
	enabled: true,
	autoCopy: false,
	postCopyAction: "none",
	regexItems: [],
	keywords: "",
	excludedEmails: "",
	excludeRegex: "",
};

// Create verification code extractor instance
let verificationExtractor = new VerificationCodeExtractor();

// Only notifications created for copying have an entry here.
const pendingCopies = new Map();
let nextNotificationId = 0;
let settingsLoadVersion = 0;

// Load settings
function loadSettings() {
	const version = ++settingsLoadVersion;
	return browser.storage.local
		.get({
			notificationTimeout: 15000,
			enabled: true,
			autoCopy: false,
			postCopyAction: "none",
			regexItems: [],
			keywords: "",
			excludedEmails: "",
			excludeRegex: "",
		})
		.then((result) => {
			if (version !== settingsLoadVersion) return settings;
			settings = result;

			// Update verification extractor configuration
			verificationExtractor.updateConfig(settings);

			return settings;
		});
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
		// The mail being read is itself typed message/rfc822, with its readable
		// parts below that envelope. Attachments and forwarded messages carry a
		// name and are skipped; the body does not.
		function collect(part) {
			for (const child of part.parts || []) {
				if (child.name) continue;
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
		// Read the current settings before checking: a change made while an
		// earlier message was being read must apply, not the cached copy.
		await loadSettings();
		// New-mail headers can be incomplete while IMAP is still syncing.
		const message = header.author && header.subject
			? header
			: await browser.messages.get(header.id);
		// Settings can change while the body is fetched, so the reader refreshes
		// them first: the final decision must not use the copy from before.
		const result = await verificationExtractor.inspectMessage(message, async () => {
			await loadSettings();
			return readMessageBody(message);
		});
		return result.code;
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
async function copyCodeAndProcessMessage(message, verificationCode) {
	let copied = false;
	try {
		// Read persisted settings rather than a possibly stale background cache.
		const { postCopyAction: action } = await browser.storage.local.get({ postCopyAction: "none" });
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
	if (await copyCodeAndProcessMessage(message, verificationCode)) {
		await createCodeNotification(message, `Wrote verification code to clipboard: ${verificationCode}`);
	}
}

// Handle new mail
async function handleNewMail(folder, messageList) {
	if (!settings.enabled) return;

	// Check each new email
	for (const message of messageList.messages) {
		const verificationCode = await checkMessageForVerificationCode(message);

		if (verificationCode) {
			if (settings.autoCopy) {
				await autoCopyToClipboard(message, verificationCode);
			} else {
				await createNotificationWithCopyButton(message, verificationCode);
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
