import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	classify,
	createCoreInspector,
	evaluate,
	formatReport,
	loadExtractor,
	loadRows,
	normalizeGold,
	parseArgs,
	summarize,
} from "../benchmark/run.mjs";

function row(overrides) {
	return {
		id: "otpbench-test",
		language: "en",
		subject: "Your verification code",
		body: "Your verification code is 123456",
		label: "positive",
		gold_code: "123456",
		trap_category: null,
		code_kind: "digits_6",
		...overrides,
	};
}

function byId(codes) {
	return async ({ row: item }) => ({ code: codes[item.id] ?? null, reason: "test" });
}

test("parseArgs defaults to dev, accepts a split and --flat, rejects unknown input", () => {
	assert.deepEqual(parseArgs([]), { split: "dev", flat: false });
	assert.deepEqual(parseArgs(["test"]), { split: "test", flat: false });
	assert.deepEqual(parseArgs(["train", "--flat"]), { split: "train", flat: true });
	assert.deepEqual(parseArgs(["--flat", "dev"]), { split: "dev", flat: true });
	assert.throws(() => parseArgs(["challenge"]), /unknown split/);
	assert.throws(() => parseArgs(["--bogus"]), /unknown option/);
	assert.throws(() => parseArgs(["dev", "test"]), /multiple splits/);
});

test("counts correct, wrong, miss, false positive and true negative exactly", async () => {
	const rows = [
		row({ id: "correct" }),
		row({ id: "wrong" }),
		row({ id: "miss" }),
		row({ id: "fp", label: "negative", gold_code: null, trap_category: "magic_link_only", code_kind: null }),
		row({ id: "tn", label: "negative", gold_code: null, trap_category: "magic_link_only", code_kind: null }),
	];
	const evaluation = await evaluate(
		rows,
		byId({ correct: "123456", wrong: "999999", miss: null, fp: "4444", tn: null }),
	);

	assert.deepEqual(evaluation.counts.all, { correct: 1, wrong: 1, miss: 1, fp: 1, tn: 1 });
	assert.deepEqual(evaluation.counts["language:en"], { correct: 1, wrong: 1, miss: 1, fp: 1, tn: 1 });
	assert.deepEqual(evaluation.counts["trap:none"], { correct: 1, wrong: 1, miss: 1, fp: 0, tn: 0 });
	assert.deepEqual(evaluation.counts["trap:magic_link_only"], { correct: 0, wrong: 0, miss: 0, fp: 1, tn: 1 });
	assert.deepEqual(evaluation.counts["format:digits_6"], { correct: 1, wrong: 1, miss: 1, fp: 0, tn: 0 });
	assert.deepEqual(evaluation.counts["format:none"], { correct: 0, wrong: 0, miss: 0, fp: 1, tn: 1 });

	const all = evaluation.groups.all;
	assert.equal(all.n, 5);
	assert.equal(all.positives, 3);
	assert.equal(all.negatives, 2);
	assert.ok(Math.abs(all.recall - 1 / 3) < 1e-12);
	assert.ok(Math.abs(all.precision - 1 / 3) < 1e-12);
	assert.ok(Math.abs(all.fpr - 1 / 2) < 1e-12);
	assert.deepEqual(
		evaluation.errors.map(error => error.id),
		["wrong", "miss", "fp"],
	);
});

test("metrics are n/a when their denominator is empty", async () => {
	const negatives = await evaluate(
		[row({ id: "tn", label: "negative", gold_code: null, code_kind: null })],
		byId({}),
	);
	assert.equal(negatives.groups.all.recall, null);
	assert.equal(negatives.groups.all.precision, null);
	assert.equal(negatives.groups.all.fpr, 0);

	const positives = await evaluate(
		[row({ id: "correct" })],
		byId({ correct: "123456" }),
	);
	assert.equal(positives.groups.all.fpr, null);
	assert.equal(positives.groups.all.recall, 1);
	assert.equal(positives.groups.all.precision, 1);

	const summary = summarize({ correct: 0, wrong: 0, miss: 1, fp: 0, tn: 0 });
	assert.equal(summary.precision, null);
	assert.equal(summary.fpr, null);
	assert.equal(summary.recall, 0);
});

test("gold codes accept digit grouping while core output stays exact", async () => {
	assert.equal(normalizeGold("123 456"), "123456");
	assert.equal(normalizeGold("1234-5678"), "12345678");
	assert.equal(normalizeGold("0482"), "0482");
	assert.equal(normalizeGold(null), null);
	assert.equal(classify("123456", "123456"), "correct");
	assert.equal(classify(null, "123456"), "fp");

	const evaluation = await evaluate(
		[row({ gold_code: "123 456" })],
		byId({ "otpbench-test": "123456" }),
	);
	assert.equal(evaluation.counts.all.correct, 1);
});

test("--flat collapses body whitespace and the default preserves it", async () => {
	const rows = [row({ id: "flat", body: "line one\n\n  line two" })];
	const seen = [];
	const inspect = async ({ body, row: item }) => {
		seen.push([item.id, body]);
		return { code: "123456" };
	};
	await evaluate(rows, inspect, { flat: true });
	assert.deepEqual(seen, [["flat", "line one line two"]]);

	seen.length = 0;
	await evaluate(rows, inspect);
	assert.deepEqual(seen, [["flat", "line one\n\n  line two"]]);
});

test("real core inspectMessage wiring extracts a delivered code", async () => {
	const inspector = createCoreInspector(loadExtractor());
	const found = await inspector({
		subject: "Your verification code",
		body: "Your verification code is 123456",
	});
	assert.equal(found.code, "123456");
});

test("empty data and malformed rows are rejected", async () => {
	await assert.rejects(() => evaluate([], byId({})), /no rows/);
	await assert.rejects(() => evaluate(null, byId({})), /no rows/);
	await assert.rejects(() => evaluate([null], byId({})), /row 0: expected an object/);
	await assert.rejects(() => evaluate([row({ id: "" })], byId({})), /missing id/);
	await assert.rejects(() => evaluate([row({ language: "" })], byId({})), /missing language/);
	await assert.rejects(() => evaluate([row({ body: undefined })], byId({})), /missing body/);
	await assert.rejects(
		() => evaluate([row({ label: "positive", gold_code: null })], byId({})),
		/positive row without gold_code/,
	);
	await assert.rejects(
		() => evaluate([row({ label: "negative", gold_code: "123456" })], byId({})),
		/negative row with gold_code/,
	);
	await assert.rejects(() => evaluate([row()], null), /inspect must be a function/);
});

test("loadRows rejects missing, empty and malformed files", () => {
	const directory = mkdtempSync(join(tmpdir(), "vericode-benchmark-"));
	try {
		const empty = join(directory, "empty.jsonl");
		writeFileSync(empty, "\n  \n");
		assert.throws(() => loadRows(empty), /no rows/);

		const bad = join(directory, "bad.jsonl");
		writeFileSync(bad, '{"id":"a"}\nnot json\n');
		assert.throws(() => loadRows(bad), /invalid JSON/);

		const good = join(directory, "good.jsonl");
		writeFileSync(good, '{"id":"a"}\n\n{"id":"b"}\n');
		assert.deepEqual(loadRows(good), [{ id: "a" }, { id: "b" }]);
		assert.throws(() => loadRows(join(directory, "missing.jsonl")), /ENOENT/);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("report shows exact counts, metrics and error IDs without message bodies", async () => {
	const secret = "SECRET BODY SENTINEL";
	const rows = [
		row({ id: "otpbench-correct" }),
		row({ id: "otpbench-wrong", body: secret }),
		row({ id: "otpbench-miss", body: secret, gold_code: "654321" }),
	];
	const evaluation = await evaluate(
		rows,
		byId({ "otpbench-correct": "123456", "otpbench-wrong": "000000" }),
	);
	const report = formatReport(evaluation, { split: "test", flat: true });

	assert.match(report, /split=test flat=true/);
	assert.match(
		report,
		/all: n=3 positives=3 negatives=0 correct=1 wrong=1 miss=1 fp=0 tn=0 recall=33\.33% precision=50\.00% fpr=n\/a/,
	);
	assert.match(report, /errors=2/);
	assert.match(report, /error id=otpbench-wrong label=wrong/);
	assert.match(report, /error id=otpbench-miss label=miss/);
	assert.doesNotMatch(report, /SECRET BODY SENTINEL/);
});
