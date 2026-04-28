#!/usr/bin/env python3
"""
検証フロー:
1. PATH に node があれば node verify.mjs を実行（ゴールデンは hubspot-clean.js 基準）。
2. 無い場合のみ hubspot_clean_bs4 で整形し、構造チェック＋ゴールデンとの緩い比較。
"""
from __future__ import annotations

import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def normalize_for_compare(s: str) -> str:
    t = s.replace("\r\n", "\n")
    t = re.sub(r">\s+<", "><", t)
    t = re.sub(r"<meta([^>]*?)\s*/>", r"<meta\1>", t)
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def structural_checks(html: str) -> list[str]:
    err: list[str] = []
    if "section_hubspot_brand" in html:
        err.append("HubSpot ブランドブロックが残っています")
    if "data-unsubscribe" in html:
        err.append("配信停止リンクが残っています")
    if "<base" in html.lower():
        err.append("<base> が残っています")
    if "hubspotpreview" in html.lower():
        err.append("hubspotpreview URL が残っています")
    return err


def main() -> int:
    node = shutil.which("node")
    if node:
        r = subprocess.run([node, str(ROOT / "verify.mjs")], cwd=ROOT)
        return int(r.returncode)

    print("verify: note: node が無いため hubspot_clean_bs4 のみ検証します", file=sys.stderr)

    try:
        from hubspot_clean_bs4 import clean_hubspot_email_html
    except ImportError as e:
        print(
            "verify: FAILED (beautifulsoup4 が無いか、node を PATH に入れて npm install 後に node verify.mjs を実行してください)",
            file=sys.stderr,
        )
        print(str(e), file=sys.stderr)
        return 1

    before = (ROOT / "編集前.txt").read_text(encoding="utf-8")
    expected = (ROOT / "編集後.txt").read_text(encoding="utf-8")
    got, warnings = clean_hubspot_email_html(before)

    errs = structural_checks(got)
    if errs:
        print("verify: FAILED (構造チェック)", file=sys.stderr)
        for e in errs:
            print(" -", e, file=sys.stderr)
        print("warnings:", warnings, file=sys.stderr)
        return 1

    n_got = normalize_for_compare(got)
    n_exp = normalize_for_compare(expected)
    if n_got == n_exp:
        print("verify: OK (Python, normalized match vs 編集後.txt)")
        if warnings:
            print("warnings:", warnings)
        return 0

    print("verify: FAILED (ゴールデン不一致。完全一致は hubspot-clean.js と node verify.mjs を利用してください)", file=sys.stderr)
    print("warnings:", warnings, file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
