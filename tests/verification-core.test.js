import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Load the same classic script used by the Thunderbird background page.
const module = { exports: {} };
runInNewContext(readFileSync(new URL("../lib/verification-core.js", import.meta.url), "utf8"), {
	module,
	console: { log() {}, error: console.error },
});
const { VerificationCodeExtractor } = module.exports;

test("Razer: an account authentication instruction with a short expiry delivers a code", async () => {
	const extractor = new VerificationCodeExtractor();
	const text = "Razer ID: 2-Step Authentication\nPlease use the code below to authenticate your account:\n" +
		"123456\nThis code will expire in 3 minutes and can only be used once.\nSingapore 138538";
	assert.equal(extractor.extractVerificationCode(text), "123456");
	assert.equal((await extractor.testExtraction(text)).code, "123456");
});

test("Account identifiers stay excluded without both an instruction and a code lifetime", () => {
	const extractor = new VerificationCodeExtractor();
	for (const text of [
		"Login verification. Account number: 123456",
		"Login verification. Account: 123456 This code will expire in 3 minutes.",
		"Please use the code below to authenticate your account: 123456",
	]) {
		assert.equal(extractor.extractVerificationCode(text), null, text);
	}
});

test("Russian standalone subjects preserve leading zeros in detection and the test panel", async () => {
	const extractor = new VerificationCodeExtractor();
	for (const subject of ["Ваш код – 0482", "ВАШ\u00a0КОД\u202f—\u00a00482", "Ваш код: 0482."]) {
		assert.equal(extractor.extractVerificationCode(subject), "0482");
		assert.equal((await extractor.testExtraction(subject)).code, "0482");
	}
});

test("Russian amounts, promotions, dates and partial numbers are not standalone codes", () => {
	const extractor = new VerificationCodeExtractor({ keywords: "код, входа, подтверждения" });
	for (const subject of [
		"Ваш код – 0482 руб.", "Ваш промокод – 0482", "Ваш код – 0482-34",
		"Ваш код – 01.04.2026", "Ваш код – 123", "Ваш код – 123456789",
	]) {
		assert.equal(extractor.extractVerificationCode(subject), null, subject);
	}
});

test("Keyword proximity cannot turn a ruble amount or a discount into a code", async () => {
	const extractor = new VerificationCodeExtractor({ keywords: "код" });
	for (const suffix of ["руб.", "рублей", "₽", "на скидку"]) {
		const subject = "Ваш код – 0482 " + suffix;
		assert.equal(extractor.extractVerificationCode(subject), null);
		assert.equal((await new VerificationCodeExtractor().testExtraction(subject + "\nLogin verification")).success, false);
	}
	assert.equal(extractor.extractVerificationCode("Ваш код – 0482 руб. Verification code: 123456"), "123456");
});

test("A real code next to a ruble amount or a discount is still delivered", () => {
	const extractor = new VerificationCodeExtractor();
	for (const text of [
		"Ваш код – 0482 руб. Verification code: 123456",
		"Ваш код – 0482 на скидку. Your verification code is 123456.",
		"Ваш код – 0482 ₽. Your verification code is 123456.",
	]) {
		assert.equal(extractor.extractVerificationCode(text), "123456", text);
	}
});

test("An eight-digit subject code can immediately follow the separator", async () => {
	const extractor = new VerificationCodeExtractor();
	const subject = "Ваш код:01234567";
	assert.equal((await extractor.inspectMessage({ subject }, () => null)).code, "01234567");
	assert.equal((await extractor.testExtraction(subject)).code, "01234567");
});

test("The Russian subject phrase keeps its leading zeros and rejects fragments", () => {
	const extractor = new VerificationCodeExtractor();
	for (const subject of ["Ваш код – 0482", "ВАШ\u00a0КОД\u202f—\u00a00482", "Ваш код: 0482."]) {
		assert.equal(extractor.matchSubjectCode(subject)?.code, "0482", subject);
	}
	// A range, a price or a date is not the value the phrase announces.
	for (const subject of ["Ваш код – 0482-34", "Ваш код – 0482.34", "Ваш код – 0482/34", "Ваш код – 0482 руб.", "Ваш код – 01.04.2026"]) {
		assert.equal(extractor.matchSubjectCode(subject)?.code ?? null, null, subject);
	}
});

test("The phrase is not a claim when it sits inside ordinary text", () => {
	const extractor = new VerificationCodeExtractor();
	// A sentence that merely ends in the phrase must not deliver the number.
	assert.equal(extractor.extractVerificationCode("Notice Ваш код – 0482"), null);
});

test("Standalone subjects respect custom patterns in their original context", async () => {
	const extractor = new VerificationCodeExtractor({
		regexItems: [{ pattern: "(?<=: )[0-9]{6}(?![0-9])", priority: 1 }],
	});
	assert.equal(extractor.extractVerificationCode("Ваш код: 0482"), null);
	assert.equal(extractor.extractVerificationCode("Ваш код – 012345"), null);
	assert.equal(extractor.extractVerificationCode("Ваш код: 012345"), "012345");
	const result = await extractor.testExtraction("Ваш код: 012345\nWelcome");
	assert.equal(result.code, "012345");
	assert.equal(result.matchedPattern, "(?<=: )[0-9]{6}(?![0-9])");
	assert.equal((await extractor.testExtraction("Verification code: 012345")).matchedPattern, result.matchedPattern);
});

test("The panel keeps standalone subjects separate from body-only and split labels", async () => {
	const extractor = new VerificationCodeExtractor();
	assert.equal((await extractor.testExtraction("Ваш код – 0482\r\nСпасибо")).code, "0482");
	for (const text of ["\nВаш код – 0482", "Ваш код\n– 0482", "Notice\nВаш код – 0482"]) {
		assert.equal((await extractor.testExtraction(text)).success, false, text);
	}
});

test("A sender excluded during a pending body read is still skipped", async () => {
	const extractor = new VerificationCodeExtractor();
	const message = { author: "sender@example.invalid", subject: "Sign in" };
	const result = await extractor.inspectMessage(message, async () => {
		extractor.updateConfig({ excludedEmails: message.author });
		return "Your verification code is 492308.";
	});
	assert.equal(result.reason, "excluded");
	assert.equal(result.code, null);
});

test("The test panel applies exclusions even when the sample has no sender", async () => {
	const subject = "Ваш код – 0482";
	for (const excludeRegex of ["Ваш код", "blocked"]) {
		const extractor = new VerificationCodeExtractor({ excludeRegex });
		assert.equal((await extractor.testExtraction(subject + "\nBlocked")).reason, "excluded");
	}
	const extractor = new VerificationCodeExtractor({ excludedEmails: "skip@example.invalid" });
	assert.equal((await extractor.testExtraction(subject)).reason, "excluded");
	assert.equal((await extractor.testExtraction(subject, { author: "SKIP@example.invalid" })).reason, "excluded");
	assert.equal((await extractor.testExtraction(subject, { author: "ok@example.invalid" })).code, "0482");
});

test("Sample regression: Brim Financial alphanumeric code 3CWTRQ is detected, street number 4101 ignored", () => {
	const extractor = new VerificationCodeExtractor();
	const subject = "Verification code";
	const content = `Hi John,
Please enter the following code to proceed with accessing the credit card portal.
3CWTRQ
The Brim Team
brimfinancial.com @brimfinancial
FOLLOW US
Brim Financial Inc.
Brim is a trademark of Brim Financial Inc.
4101 Yonge Street, Suite 506 Toronto, Ontario M2P 1N6`;
	const combined = `${subject} ${content}`;

	const code = extractor.extractVerificationCode(combined);
	assert.equal(code, "3CWTRQ", "Should extract 3CWTRQ preserving exact uppercase capitalization");
});

test("Sample regression: Japan eVisa 6-digit numeric code 074037 is detected with multi-factor authentication", () => {
	const extractor = new VerificationCodeExtractor();
	const subject = "JAPAN eVISA [Notification of multi-factor authentication One-time password]";
	const content = `Thank you for using JAPAN eVISA.

This is to inform you that a one-time password for authentication has been issued.
Please enter the one-time password below to log-in to JAPAN eVISA.

074037

The One-time password will expire in 15 minutes for security reasons.
If you fail to enter the One-time password in time, you will need to log-in to JAPAN eVISA again.`;
	const combined = `${subject} ${content}`;

	const code = extractor.extractVerificationCode(combined);
	assert.equal(code, "074037");
});

test("Normal numeric cases: 6-digit, 4-digit, 8-digit, and year-like OTP", () => {
	const extractor = new VerificationCodeExtractor();

	// 6-digit standard
	assert.equal(
		extractor.extractVerificationCode("Your verification code is 849201. Please enter it to login."),
		"849201"
	);

	// 4-digit standard
	assert.equal(
		extractor.extractVerificationCode("Your login verification code is 5821."),
		"5821"
	);

	// 8-digit standard
	assert.equal(
		extractor.extractVerificationCode("Two-factor authentication code: 91827364"),
		"91827364"
	);

	// Valid 4-digit OTP that happens to be in 19xx/20xx range must NOT be blanket rejected
	assert.equal(
		extractor.extractVerificationCode("Your verification code is 2026. Do not share this login code."),
		"2026"
	);
});

test("Contextual alphanumeric codes: mixed letters and digits", () => {
	const extractor = new VerificationCodeExtractor();

	// Uppercase mixed code near code keyword
	assert.equal(
		extractor.extractVerificationCode("Please enter the following code to proceed: 9X3K21. Verification required."),
		"9X3K21"
	);

	// Preserves lowercase casing if code is lowercase
	assert.equal(
		extractor.extractVerificationCode("Your authentication code is 4a9b2k."),
		"4a9b2k"
	);

	// Rejects CSS hex color codes
	const htmlWithHex = "Verification code email. Background: #00c1d5. Your code: 7B9X2M.";
	assert.equal(
		extractor.extractVerificationCode(htmlWithHex),
		"7B9X2M"
	);
});

test("Single contextual authentication keyword triggers detection", () => {
	const extractor = new VerificationCodeExtractor();

	// An explicit field does not need two overlapping keyword matches.
	assert.equal(
		extractor.extractVerificationCode("Authentication: 849201"),
		"849201"
	);

	assert.equal(
		extractor.extractVerificationCode("Authentication: 3CWTRQ"),
		"3CWTRQ"
	);
});

test("Street address false positives are rejected", () => {
	const extractor = new VerificationCodeExtractor();

	// Street number alone without real code should return null
	const text1 = "Verification of your account. Office address: 4101 Yonge Street, Toronto. Please login.";
	assert.equal(extractor.extractVerificationCode(text1), null);

	// Preceded by Suite / Apt
	const text2 = "Verification notice for your login. Location: Suite 1506, Market Plaza.";
	assert.equal(extractor.extractVerificationCode(text2), null);

	// Street number present alongside real code: real code is extracted, street number rejected
	const text3 = "Your verification code is 654321. Our office is located at 1234 Main Street.";
	assert.equal(extractor.extractVerificationCode(text3), "654321");
});

test("Postal code false positives are rejected", () => {
	const extractor = new VerificationCodeExtractor();

	// Canadian postal code
	const text1 = "Verification notice for login. Postal code: M2P 1N6.";
	assert.equal(extractor.extractVerificationCode(text1), null);

	// US ZIP code preceded by state
	const text2 = "Account login verification. Beverly Hills, CA 90210.";
	assert.equal(extractor.extractVerificationCode(text2), null);

	// US ZIP code preceded by label
	const text3 = "Login verification details. Zip code: 90210.";
	assert.equal(extractor.extractVerificationCode(text3), null);

	// Postal code alongside real code
	const text4 = "Your verification code is 192837. Billing zip code: 90210.";
	assert.equal(extractor.extractVerificationCode(text4), "192837");
});

test("Year false positives are rejected only in date/copyright contexts", () => {
	const extractor = new VerificationCodeExtractor();

	// Copyright notice
	const text1 = "Please verify your login. Copyright © 2025 Brim Financial Inc.";
	assert.equal(extractor.extractVerificationCode(text1), null);

	// Month date
	const text2 = "Verification notice for your login on August 18, 2025.";
	assert.equal(extractor.extractVerificationCode(text2), null);

	// ISO date
	const text3 = "Verification notice. Login at 2025-08-18.";
	assert.equal(extractor.extractVerificationCode(text3), null);

	// Year in copyright alongside real code
	const text4 = "Your login verification code is 987654. © 2025 Example Corp.";
	assert.equal(extractor.extractVerificationCode(text4), "987654");
});

test("Phone number false positives are rejected", () => {
	const extractor = new VerificationCodeExtractor();

	// Phone number alone
	const text1 = "Customer login verification. Call our hotline at 1-800-555-0199.";
	assert.equal(extractor.extractVerificationCode(text1), null);

	// Phone number alongside real code
	const text2 = "Your verification code is 384920. Support: 1-800-123-4567.";
	assert.equal(extractor.extractVerificationCode(text2), "384920");
});

test("Non-verification 'code' prefixes do not create false keyword triggers", () => {
	const extractor = new VerificationCodeExtractor();

	// 'postal code' alone should not satisfy 2-keyword threshold
	const text1 = "Your postal code is 90210. Thank you.";
	assert.equal(extractor.extractVerificationCode(text1), null);

	// 'promo code' alone
	const text2 = "Use promo code 50OFF for your discount.";
	assert.equal(extractor.extractVerificationCode(text2), null);
});

test("Custom configuration: custom keyword 'voucher' and 3-digit pattern", () => {
	const customExtractor = new VerificationCodeExtractor({
		keywords: "voucher",
		regexItems: [{ pattern: "\\b[0-9]{3}\\b", priority: 1 }]
	});

	// Should extract 3-digit code when single custom keyword 'voucher' is present
	const result = customExtractor.extractVerificationCode("Redeem your voucher with 789");
	assert.equal(result, "789");

	// Alphanumeric code should NOT be extracted when custom regexItems is numeric-only
	const resultAlpha = customExtractor.extractVerificationCode("Your voucher code is 3CWTRQ");
	assert.equal(resultAlpha, null);
});

test("testExtraction diagnostics alignment", async () => {
	const extractor = new VerificationCodeExtractor();

	// Success case
	const resSuccess = await extractor.testExtraction("Your verification code is 3CWTRQ");
	assert.equal(resSuccess.success, true);
	assert.equal(resSuccess.code, "3CWTRQ");
	assert.ok(resSuccess.matchedPattern);
	assert.ok(resSuccess.foundKeywords.length >= 2);

	// Insufficient keywords
	const resInsufficient = await extractor.testExtraction("Here is some text with only code: 123456");
	assert.equal(resInsufficient.success, false);
	assert.equal(resInsufficient.reason, "insufficient_keywords");

	// Keywords present but candidates are false positives
	const resFalsePos = await extractor.testExtraction("Verification login address: 4101 Yonge Street");
	assert.equal(resFalsePos.success, false);
	assert.equal(resFalsePos.reason, "no_code_found");
});

test("Explicit verification labels preserve codes resembling postal codes and colors", () => {
	const extractor = new VerificationCodeExtractor();
	assert.equal(extractor.extractVerificationCode("Your verification code is A1B2C3."), "A1B2C3");
	assert.equal(extractor.extractVerificationCode("Your verification code: #3CWTRQ"), "3CWTRQ");
	assert.equal(extractor.extractVerificationCode("Your verification code: 123456\n1 Main Street"), "123456");
});

test("Separator-only keyword settings do not bypass verification context", async () => {
	const extractor = new VerificationCodeExtractor({ keywords: ", ," });
	assert.equal(extractor.extractVerificationCode("Order 123456"), null);
	const result = await extractor.testExtraction("Order 123456");
	assert.equal(result.success, false);
	assert.equal(result.reason, "insufficient_keywords");
});

test("An explicit delivery label outranks a nearer unrelated number", () => {
	const extractor = new VerificationCodeExtractor();
	const text = "Your login code was requested. Order 123456 shipped today.\nYour verification code is 908172.";
	assert.equal(extractor.extractVerificationCode(text), "908172");
});

test("Local delivery binding reports which rule accepted the code", () => {
	const extractor = new VerificationCodeExtractor();

	const prefixed = extractor.extractWithEvidence("Your verification code is 908172.");
	assert.deepEqual({ code: prefixed.code, tier: prefixed.tier }, { code: "908172", tier: 1 });

	const suffixed = extractor.extractWithEvidence("Login verification. 908172 is your verification code.");
	assert.deepEqual({ code: suffixed.code, tier: suffixed.tier }, { code: "908172", tier: 2 });

	const unbound = extractor.extractWithEvidence("Verification login notice. Reference 908172.");
	assert.equal(unbound.code, null);
});

test("A contradicting local label rejects that occurrence, not the whole message", () => {
	const extractor = new VerificationCodeExtractor();
	const text = "Your verification code is 908172. Order number: 771234.";
	assert.equal(extractor.extractVerificationCode(text), "908172");

	const onlyOrder = "Login verification notice. Order number: 771234.";
	assert.equal(extractor.extractVerificationCode(onlyOrder), null);
});

test("A code duplicated inside a URL is still found at its body occurrence", () => {
	const extractor = new VerificationCodeExtractor();
	const text = "Login verification code: 908172. Confirm at https://example.invalid/verify?token=908172";
	assert.equal(extractor.extractVerificationCode(text), "908172");
});

test("Grouped digits are only accepted under an explicit delivery label", () => {
	const extractor = new VerificationCodeExtractor();
	assert.equal(
		extractor.extractVerificationCode("Your verification code is 908-172."),
		"908172"
	);
	assert.equal(
		extractor.extractVerificationCode("Verification login notice. Invoice 908-172 attached."),
		null
	);
});

test("Pure-letter codes need explicit binding and never beat numeric codes", () => {
	const extractor = new VerificationCodeExtractor();
	assert.equal(
		extractor.extractVerificationCode("Your verification code is ZKFDLE."),
		"ZKFDLE"
	);
	// Ordinary words around a generic keyword must not become a code.
	assert.equal(
		extractor.extractVerificationCode("Verification login notice. YOUR account is ready."),
		null
	);
	// A bound alphabetic word must not displace a bound numeric code.
	assert.equal(
		extractor.extractVerificationCode("Your verification code is 908172. Thank you."),
		"908172"
	);
});

test("Localized delivery labels work in both the panel and incoming mail", async () => {
	const saved = new VerificationCodeExtractor({
		regexItems: module.exports.DEFAULT_CODE_PATTERNS,
		keywords: module.exports.DEFAULT_VERIFICATION_KEYWORDS.join(", "),
	});
	const defaults = new VerificationCodeExtractor();
	for (const [body, code] of [
		["認証コードは 017492 です。", "017492"],
		["인증 코드는 308441입니다.", "308441"],
		["Dein Sicherheitscode lautet: 873-159.", "873159"],
		["074923 est votre code de sécurité.", "074923"],
		["رمز التحقق: ١٢٣٤٥٦", "123456"],
		["رمز التحقق: ۰۱۲۳۴۵", "012345"],
		["Seu código de segurança é 397051.", "397051"],
		["Код для входа: 9457.", "9457"],
		["验证码：０３０８１７", "030817"],
		["請輸入以下驗證碼：\n029 315\n客服編號：812677", "029315"],
		["आपका ओटीपी २३४५६७ है।", "234567"],
		["Güvenlik kodunuz: 095468", "095468"],
		["Desafio de dois fatores\n4649 1092\nEste código expira em 10 minutos.", "46491092"],
		["身份验证质询\n6143\n此验证码将在 10 分钟后失效。", "6143"],
		["Identité\nbXrLpZ\nCe code expire dans 5 minutes.", "bXrLpZ"],
		["Your verification code is 732010.\n> Previous verification code: 879200", "732010"],
	]) {
		assert.equal((await defaults.inspectMessage({ subject: "Notice" }, () => body)).code, code, body);
		assert.equal((await saved.testExtraction("Notice\n" + body)).code, code, body);
	}
});

test("Non-deliveries and competing codes do not trigger a copy", () => {
	const extractor = new VerificationCodeExtractor();
	for (const text of [
		"Authentication completed. Ticket reference: 881200",
		"本次登录无需输入验证码，设备序列号末六位：271188。",
		"Meeting ID: 244 7677 2090. Passcode: 617389.",
		"Aucun code de vérification requis.\nOrder #\n0000224",
		"Verification code: 1234-5678 USD",
		"Your verification code is 187342. Your verification code is 703916.",
		"Re: Your verification code\n> Your verification code is 857132",
		"The following\none-time code\nshould only be used once.",
		"验证码使用说明\n这是示例，切勿输入。\n验证码：123456",
		"Verification code expired.\nReference\n029135",
		"Order # 840129\nThis code expires in 5 minutes.",
	]) assert.equal(extractor.extractVerificationCode(text), null, text);
	assert.equal(extractor.extractVerificationCode("OTP: 012345. OTP: 012345."), "012345");
});

test("A subject must not label a template heading or unrelated field in the body", async () => {
	const extractor = new VerificationCodeExtractor();
	for (const body of [
		"HERO\nWelcome to your account",
		"Checkout voucher code: SAVE25.",
		"Reference code: 868349.",
		"會議密碼：618959。",
		"取貨碼：647042。",
		"User: 5907-0135\nThis code expires in 10 minutes.",
	]) {
		assert.equal((await extractor.testExtraction("Your verification code\n" + body)).success, false, body);
	}
	assert.equal((await extractor.testExtraction("Your verification code\n013568")).code, "013568");
	const result = await extractor.testExtraction("Your verification code\nHERO\nWelcome\n013568\nThis code expires in 5 minutes.");
	assert.equal(result.code, "013568");
});

test("Localized matching honors exclusions and does not extend custom regexes", async () => {
	const sample = "Notice\n認証コード：０１２３４５";
	const blocked = new VerificationCodeExtractor({ excludeRegex: "０１２３４５" });
	assert.equal((await blocked.testExtraction(sample)).reason, "excluded");
	const custom = new VerificationCodeExtractor({ regexItems: [{ pattern: "\\b[0-9]{4}\\b", priority: 1 }] });
	assert.equal((await custom.testExtraction(sample)).success, false);
	assert.equal(custom.extractVerificationCode("認証コード：123-456"), null);
});

test("Traditional Chinese verification mail is detected", () => {
	const extractor = new VerificationCodeExtractor();
	assert.equal(extractor.extractVerificationCode("您的登入驗證碼為：723951"), "723951");
	assert.equal(extractor.extractVerificationCode("請輸入以下驗證碼：554812"), "554812");
});

test("Eight-digit date tokens in URLs are not delivered codes", () => {
	const extractor = new VerificationCodeExtractor();
	const tracking = "登入驗證通知 authenticator migration https://example.invalid/p?utm=mail-20240512&id=12";
	assert.equal(extractor.extractVerificationCode(tracking), null);
});

test("A safety disclaimer does not delete a code delivered above it", () => {
	const extractor = new VerificationCodeExtractor();
	const text = "Your verification code is 908172.\n\nNever share this code. If you did not request it, contact support.";
	assert.equal(extractor.extractVerificationCode(text), "908172");
});

test("The test panel reports the same decision as detection", async () => {
	const extractor = new VerificationCodeExtractor();

	// A delivery label satisfies the keyword requirement in both paths.
	const labelled = await extractor.testExtraction("您的验证码：123456");
	assert.equal(labelled.success, true);
	assert.equal(labelled.code, extractor.extractVerificationCode("您的验证码：123456"));

	// Too few keywords is reported as such, not as a pattern failure.
	const thin = await extractor.testExtraction("Here is some text with only code: 123456");
	assert.equal(thin.reason, "insufficient_keywords");

	// Rejected shapes report a detection failure instead.
	const rejected = await extractor.testExtraction("Verification login notice 4101 Yonge Street");
	assert.equal(rejected.reason, "no_code_found");
});
