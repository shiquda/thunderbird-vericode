# /// script
# requires-python = "==3.12.*"
# dependencies = [
#     "beautifulsoup4==4.15.0",
#     "soupsieve==4.1.6",
# ]
# ///
"""Rebuild the OTPBench visible-text dataset from a pinned otpx archive."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
from pathlib import Path, PurePosixPath

OTPX_COMMIT = "c657d13528e19b6af40830bcadd02e62d3ecd723"
OTPX_SHA256 = "dad862c96e54c5d1f84ccb22702f47555f95438cdcb0c1f35d959842d4634a95"
OTPX_URL = f"https://codeload.github.com/samzong/otpx/tar.gz/{OTPX_COMMIT}"
SEED = 2026

SPLITS = ("train", "dev", "test")
EXPECTED_COUNTS = {"train": 14400, "dev": 3600, "test": 6000}
EXPECTED_PROJECTS = {
    "train": frozenset({
        "appwrite/appwrite",
        "foundation/foundation-emails",
        "go-gitea/gitea",
        "keycloak/keycloak",
        "laravel/framework",
        "leemunroe/responsive-html-email-template",
        "ory/kratos",
        "pocketbase/pocketbase",
        "sendgrid/email-templates",
        "wildbit/postmark-templates",
    }),
    "dev": frozenset({
        "casdoor/casdoor",
        "mailgun/transactional-email-templates",
        "supabase/auth",
    }),
    "test": frozenset({
        "FusionAuth/fusionauth-localization",
        "TedGoas/Cerberus",
        "authelia/authelia",
        "saleor/saleor",
    }),
}

ROOT_NAME = f"otpx-{OTPX_COMMIT}"
BENCH_PREFIX = f"{ROOT_NAME}/bench/"


def download_archive(dest: Path) -> None:
    request = urllib.request.Request(
        OTPX_URL, headers={"User-Agent": "otpbench-download/1.0"}
    )
    digest = hashlib.sha256()
    try:
        with urllib.request.urlopen(request, timeout=60) as response, dest.open("wb") as out:
            while chunk := response.read(1024 * 1024):
                digest.update(chunk)
                out.write(chunk)
    except urllib.error.URLError as exc:
        raise SystemExit(f"download failed: {OTPX_URL}: {exc}") from exc
    actual = digest.hexdigest()
    if actual != OTPX_SHA256:
        raise SystemExit(
            f"archive digest mismatch for {OTPX_URL}\n"
            f"expected {OTPX_SHA256}\nactual   {actual}"
        )


def _wanted(member: tarfile.TarInfo) -> bool:
    path = PurePosixPath(member.name)
    if path.is_absolute() or ".." in path.parts:
        raise SystemExit(f"unsafe archive member: {member.name}")
    if path.parts[:2] != (ROOT_NAME, "bench"):
        return False
    if member.name == f"{BENCH_PREFIX}data/PROVENANCE.json":
        return True
    if len(path.parts) < 3 or path.parts[2] not in ("scripts", "templates"):
        return False
    if not (member.isfile() or member.isdir()):
        raise SystemExit(f"unsupported archive member type: {member.name}")
    return True


def extract_bench(archive: Path, dest: Path) -> Path:
    with tarfile.open(archive, "r:gz") as tar:
        members = [member for member in tar.getmembers() if _wanted(member)]
        if not members:
            raise SystemExit("archive contains no bench scripts, templates, or provenance")
        tar.extractall(dest, members=members, filter="data")
    bench = dest / ROOT_NAME / "bench"
    required = (
        bench / "scripts/build_dataset.py",
        bench / "scripts/visibility.py",
        bench / "data/PROVENANCE.json",
        bench / "templates",
    )
    missing = [str(path) for path in required if not path.exists()]
    if missing:
        raise SystemExit(f"archive is missing required paths: {', '.join(missing)}")
    return bench


def run_generator(bench: Path) -> None:
    subprocess.run(
        [
            sys.executable,
            str(bench / "scripts/build_dataset.py"),
            "--root",
            str(bench),
            "--seed",
            str(SEED),
        ],
        cwd=bench,
        check=True,
    )


def load_visibility(bench: Path):
    spec = importlib.util.spec_from_file_location(
        "_otpx_visibility", bench / "scripts/visibility.py"
    )
    if spec is None or spec.loader is None:
        raise SystemExit("cannot load upstream visibility module")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.visible_strings


def prepare(bench: Path, stage: Path) -> None:
    from bs4 import BeautifulSoup

    visible_strings = load_visibility(bench)
    record_no = 0
    projects: dict[str, set[str]] = {}

    for split in SPLITS:
        source = bench / "data" / f"{split}.jsonl"
        count = 0
        with source.open(encoding="utf-8") as rows, (stage / f"{split}.jsonl").open(
            "w", encoding="utf-8"
        ) as out:
            for line_no, line in enumerate(rows, 1):
                row = json.loads(line)
                record_no += 1
                count += 1
                expected_id = f"otpbench-{record_no:06d}"
                if row.get("id") != expected_id:
                    raise SystemExit(
                        f"{source}:{line_no}: expected id {expected_id}, got {row.get('id')!r}"
                    )
                if row.get("split") != split:
                    raise SystemExit(
                        f"{source}:{line_no}: expected split {split!r}, got {row.get('split')!r}"
                    )
                project = row.get("source_project")
                if not isinstance(project, str) or not project:
                    raise SystemExit(f"{source}:{line_no}: missing source_project")
                if project not in EXPECTED_PROJECTS[split]:
                    raise SystemExit(
                        f"{source}:{line_no}: {project} does not belong to split {split}"
                    )
                projects.setdefault(project, set()).add(split)
                if row.get("is_html"):
                    row["body"] = "\n".join(
                        visible_strings(BeautifulSoup(row["body"], "html.parser"), 16)
                    )
                out.write(json.dumps(row, ensure_ascii=False) + "\n")
        if count != EXPECTED_COUNTS[split]:
            raise SystemExit(
                f"{source}: expected {EXPECTED_COUNTS[split]} rows, got {count}"
            )

    crossed = {project: sorted(splits) for project, splits in projects.items() if len(splits) > 1}
    if crossed:
        raise SystemExit(f"projects cross splits: {crossed}")

    missing = {
        split: sorted(EXPECTED_PROJECTS[split] - {p for p, s in projects.items() if split in s})
        for split in SPLITS
    }
    missing = {split: names for split, names in missing.items() if names}
    if missing:
        raise SystemExit(f"missing projects: {missing}")
    if sum(EXPECTED_COUNTS.values()) != record_no:
        raise SystemExit(f"expected {sum(EXPECTED_COUNTS.values())} rows, got {record_no}")


def main() -> None:
    output_dir = Path(__file__).resolve().parent / "data"
    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="otpbench-download-") as scratch:
        scratch_path = Path(scratch)
        archive = scratch_path / "otpx.tar.gz"
        download_archive(archive)
        bench = extract_bench(archive, scratch_path / "src")
        run_generator(bench)
        with tempfile.TemporaryDirectory(prefix=".stage-", dir=output_dir) as stage:
            prepare(bench, Path(stage))
            for split in SPLITS:
                os.replace(Path(stage) / f"{split}.jsonl", output_dir / f"{split}.jsonl")

    total = sum(EXPECTED_COUNTS.values())
    counts = ", ".join(f"{split}={EXPECTED_COUNTS[split]}" for split in SPLITS)
    print(f"wrote {output_dir} ({total} rows: {counts})")


if __name__ == "__main__":
    main()
