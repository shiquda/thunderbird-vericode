// Offline OTPBench benchmark for the local Vericode core.
//
// Usage: node benchmark/run.mjs [dev|test|train] [--flat]
//
// It scores the real lib/verification-core.js inspectMessage() against
// benchmark/data/<split>.jsonl and reports per language, trap and code format.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

export const SPLITS = ["dev", "test", "train"];
const LABELS = ["correct", "wrong", "miss", "fp", "tn"];
const DATASET_DIR = new URL("./data/", import.meta.url);
const CORE_PATH = new URL("../lib/verification-core.js", import.meta.url);

export function parseArgs(argv = []) {
	let split = "dev";
	let flat = false;
	let selected = false;
	for (const arg of argv) {
		if (arg === "--flat") {
			flat = true;
			continue;
		}
		if (arg.startsWith("-")) throw new Error(`unknown option: ${arg}`);
		if (!SPLITS.includes(arg)) {
			throw new Error(`unknown split: ${arg} (expected ${SPLITS.join("|")})`);
		}
		if (selected) throw new Error(`multiple splits given: ${split}, ${arg}`);
		split = arg;
		selected = true;
	}
	return { split, flat };
}

export function loadRows(file) {
	const text = readFileSync(file, "utf8");
	const rows = [];
	for (const [index, line] of text.split("\n").entries()) {
		if (!line.trim()) continue;
		try {
			rows.push(JSON.parse(line));
		} catch (error) {
			throw new Error(`${file}:${index + 1}: invalid JSON (${error.message})`);
		}
	}
	if (!rows.length) throw new Error(`${file}: no rows`);
	return rows;
}

export function loadExtractor() {
	const module = { exports: {} };
	runInNewContext(readFileSync(CORE_PATH, "utf8"), {
		module,
		console: { log() {}, error: console.error },
	});
	return new module.exports.VerificationCodeExtractor();
}

// The benchmark asks the core the same question the extension asks: inspect
// this subject/body pair and return a code or null.
export function createCoreInspector(extractor) {
	return ({ subject, body }) =>
		extractor.inspectMessage({ subject, author: "benchmark@example.invalid" }, async () => body);
}

// OTPBench gold codes may carry digit group separators; compare them without
// those separators, but keep the core output exactly as extracted.
export function normalizeGold(code) {
	return code == null ? null : String(code).replace(/(?<=\d)[ -](?=\d)/g, "");
}

function validateRow(row, index) {
	if (!row || typeof row !== "object" || Array.isArray(row)) {
		throw new Error(`row ${index}: expected an object`);
	}
	if (typeof row.id !== "string" || !row.id.trim()) throw new Error(`row ${index}: missing id`);
	if (typeof row.language !== "string" || !row.language.trim()) {
		throw new Error(`row ${index} (${row.id}): missing language`);
	}
	if (typeof row.subject !== "string") throw new Error(`row ${index} (${row.id}): missing subject`);
	if (typeof row.body !== "string") throw new Error(`row ${index} (${row.id}): missing body`);
	if (row.label !== undefined && row.label !== "positive" && row.label !== "negative") {
		throw new Error(`row ${index} (${row.id}): invalid label ${JSON.stringify(row.label)}`);
	}
	const gold = row.gold_code ?? null;
	if (gold !== null && (typeof gold !== "string" || !gold.trim())) {
		throw new Error(`row ${index} (${row.id}): invalid gold_code`);
	}
	if (row.label === "positive" && gold === null) {
		throw new Error(`row ${index} (${row.id}): positive row without gold_code`);
	}
	if (row.label === "negative" && gold !== null) {
		throw new Error(`row ${index} (${row.id}): negative row with gold_code`);
	}
}

function groupKeys(row) {
	return [
		"all",
		`language:${row.language}`,
		`trap:${row.trap_category ?? "none"}`,
		`format:${row.code_kind ?? "none"}`,
	];
}

export function classify(gold, code) {
	if (gold !== null) return code === gold ? "correct" : code ? "wrong" : "miss";
	return code ? "fp" : "tn";
}

export function summarize(counts) {
	const positives = counts.correct + counts.wrong + counts.miss;
	const negatives = counts.fp + counts.tn;
	const predicted = counts.correct + counts.wrong + counts.fp;
	return {
		n: positives + negatives,
		positives,
		negatives,
		...counts,
		recall: positives ? counts.correct / positives : null,
		precision: predicted ? counts.correct / predicted : null,
		fpr: negatives ? counts.fp / negatives : null,
	};
}

export async function evaluate(rows, inspect, { flat = false } = {}) {
	if (!Array.isArray(rows) || !rows.length) throw new Error("no rows to score");
	if (typeof inspect !== "function") throw new TypeError("inspect must be a function");
	const counts = {};
	const errors = [];
	for (const [index, row] of rows.entries()) {
		validateRow(row, index);
		const gold = normalizeGold(row.gold_code);
		const body = flat ? row.body.replace(/\s+/gu, " ") : row.body;
		const result = await inspect({ subject: row.subject, body, row });
		const code = result?.code ?? null;
		const label = classify(gold, code);
		for (const key of groupKeys(row)) {
			const bucket = (counts[key] ??= Object.fromEntries(LABELS.map(name => [name, 0])));
			bucket[label]++;
		}
		if (label !== "correct" && label !== "tn") {
			errors.push({
				id: row.id,
				language: row.language,
				trap: row.trap_category ?? "none",
				format: row.code_kind ?? "none",
				label,
				gold,
				code,
				reason: result?.reason ?? null,
			});
		}
	}
	const groups = {};
	for (const [key, groupCounts] of Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) {
		groups[key] = summarize(groupCounts);
	}
	return { counts, groups, errors };
}

function percent(value) {
	return value == null ? "n/a" : `${(value * 100).toFixed(2)}%`;
}

export function formatReport(evaluation, { split, flat } = {}) {
	const lines = [`split=${split ?? "?"} flat=${flat === true}`];
	for (const [key, s] of Object.entries(evaluation.groups)) {
		lines.push(
			`${key}: n=${s.n} positives=${s.positives} negatives=${s.negatives} ` +
				`correct=${s.correct} wrong=${s.wrong} miss=${s.miss} fp=${s.fp} tn=${s.tn} ` +
				`recall=${percent(s.recall)} precision=${percent(s.precision)} fpr=${percent(s.fpr)}`,
		);
	}
	lines.push(`errors=${evaluation.errors.length}`);
	for (const error of evaluation.errors) {
		lines.push(
			`error id=${error.id} label=${error.label} language=${error.language} ` +
				`trap=${error.trap} format=${error.format} gold=${error.gold ?? "-"} got=${error.code ?? "-"}`,
		);
	}
	return lines.join("\n");
}

async function main(argv) {
	const { split, flat } = parseArgs(argv);
	const file = fileURLToPath(new URL(`${split}.jsonl`, DATASET_DIR));
	const rows = loadRows(file);
	const extractor = loadExtractor();
	const evaluation = await evaluate(rows, createCoreInspector(extractor), { flat });
	console.log(formatReport(evaluation, { split, flat }));
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath && invokedPath === resolve(fileURLToPath(import.meta.url))) {
	try {
		await main(process.argv.slice(2));
	} catch (error) {
		console.error(`benchmark: ${error.message}`);
		process.exitCode = 1;
	}
}
