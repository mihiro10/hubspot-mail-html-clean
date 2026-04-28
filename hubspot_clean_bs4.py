"""
HubSpot メール HTML → Ebisumart 向け（hubspot-clean.js と同ロジック、BeautifulSoup 版）
Node が無い検証環境用。本番の index.html / hubspot-clean.js はブラウザで同じ結果を出す想定。
"""
from __future__ import annotations

import re
from typing import List, Optional, Set, Tuple
from urllib.parse import urljoin, urlencode, parse_qs, urlparse, urlunparse

from bs4 import BeautifulSoup, Comment, Tag

REMOVE_META_NAMES: Set[str] = {
    "generator",
    "robots",
    "twitter:title",
    "twitter:description",
    "twitter:image",
    "twitter:card",
    "referrer",
}
REMOVE_META_PROPERTIES: Set[str] = {
    "og:title",
    "og:description",
    "og:image",
    "og:url",
    "og:type",
    "og:site_name",
}

HS_CLASS_RE = re.compile(
    r"^(hs_cos_wrapper|hs_cos_wrapper_widget|hs_cos_wrapper_type_\w+|hs_\w+.*|hse-[a-zA-Z0-9_-]+|hs-[a-zA-Z0-9_-]+)$"
)


def escape_html(s: str) -> str:
    return (
        s.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def transform_footer_address_text(raw: Optional[str]) -> Optional[str]:
    if raw is None or not str(raw).strip():
        return None
    t = str(raw).replace("\r\n", "\n").replace("\u00a0", " ")
    t = re.sub(r"(?i)\bJapan\b", "", t)
    t = t.replace("日本", "")
    t = re.sub(r"[ \t\u3000]+", " ", t).strip()
    phone_marker = "フリーコール："
    phone_idx = t.find(phone_marker)
    if phone_idx == -1:
        return None
    head = t[:phone_idx].strip()
    tail = t[phone_idx:].strip()
    zip_idx = head.find("〒")
    if zip_idx == -1:
        return None
    store_name = head[:zip_idx].strip()
    address_line = head[zip_idx:].strip()
    if not store_name or not address_line:
        return None
    return (
        escape_html(store_name)
        + "<br>"
        + escape_html(address_line)
        + "<br>"
        + escape_html(tail)
    )


def get_base_href(soup: BeautifulSoup) -> Optional[str]:
    base = soup.select_one("base[href]")
    if not base or not base.get("href"):
        return None
    try:
        return urljoin("https://example.invalid/", base["href"])
    except Exception:
        return None


def resolve_relative_urls(soup: BeautifulSoup, base_href: Optional[str], warnings: List[str]) -> None:
    if not base_href:
        for sel in (
            'a[href^="/"]',
            'img[src^="/"]',
        ):
            if soup.select_one(sel):
                warnings.append("相対 URL がありますが <base> が無いため絶対化できませんでした。")
                return
        return

    pairs = [
        ("a", "href"),
        ("area", "href"),
        ("img", "src"),
    ]
    for tag, attr in pairs:
        for el in soup.select(f"{tag}[{attr}]"):
            v = el.get(attr)
            if not v or v.startswith(("#", "mailto:", "tel:", "javascript:")):
                continue
            try:
                el[attr] = urljoin(base_href, v)
            except Exception:
                warnings.append(f"URL の絶対化に失敗: {attr}={v}")


def strip_previewish_query_params(href: str) -> str:
    try:
        p = urlparse(href)
        if not re.search(r"hubspotpreview|hs_preview|_preview", p.netloc + p.query, re.I):
            return href
        q = parse_qs(p.query, keep_blank_values=True)
        for k in list(q.keys()):
            if k in (
                "_preview",
                "preview_key",
                "cacheBust",
                "hsPreviewerApp",
                "hs_preview",
                "portalId",
            ):
                del q[k]
        new_q = urlencode(q, doseq=True)
        return urlunparse(p._replace(query=new_q))
    except Exception:
        return href


def sanitize_external_urls(soup: BeautifulSoup, warnings: List[str]) -> None:
    for el in soup.select("[href], [src]"):
        if el.name == "base":
            continue
        for attr in ("href", "src"):
            v = el.get(attr)
            if not v or v.startswith(("#", "mailto:", "tel:")):
                continue
            nxt = v
            if re.search(r"hubspotpreview|_hcms/preview|hs_preview=", v, re.I):
                nxt = strip_previewish_query_params(v)
                if re.search(r"hubspotpreview|_hcms/preview", nxt, re.I):
                    warnings.append(f"プレビュー系 URL が残っています（要確認）: {attr}")
            el[attr] = nxt


def remove_elements(soup: BeautifulSoup, name: str) -> None:
    for el in soup.find_all(name):
        el.decompose()


def remove_meta_tags(soup: BeautifulSoup) -> None:
    head = soup.head
    if not head:
        return
    for m in list(head.find_all("meta")):
        name = (m.get("name") or "").lower()
        prop = (m.get("property") or "").lower()
        http = (m.get("http-equiv") or "").lower()
        if name in REMOVE_META_NAMES or prop in REMOVE_META_PROPERTIES:
            m.decompose()
            continue
        if name.startswith("twitter:") or prop.startswith("og:"):
            m.decompose()
            continue
        if http == "content-security-policy":
            m.decompose()


def strip_data_hs_attributes(soup: BeautifulSoup) -> None:
    for el in soup.find_all(True):
        if not isinstance(el, Tag):
            continue
        to_del = [
            k
            for k in list(el.attrs.keys())
            if k.startswith("data-hs-") or k == "data-unsubscribe"
        ]
        for k in to_del:
            del el.attrs[k]


def simplify_hubspot_classes(soup: BeautifulSoup) -> None:
    footer = soup.select_one("table.hse-footer.hse-secondary")
    if footer:
        footer["class"] = ["email-footer"]

    for el in soup.find_all(class_=True):
        if not isinstance(el, Tag):
            continue
        raw = el.get("class")
        if not raw:
            continue
        if isinstance(raw, str):
            tokens = raw.split()
        else:
            tokens = list(raw)
        kept = [t for t in tokens if not HS_CLASS_RE.match(t) and not t.startswith("hs_cos")]
        if kept:
            el["class"] = kept
        else:
            del el.attrs["class"]


def scrub_ids(soup: BeautifulSoup) -> None:
    for el in soup.find_all(id=True):
        if not isinstance(el, Tag):
            continue
        i = el.get("id") or ""
        if i.startswith(("hs_", "hs_cos", "column_")):
            del el.attrs["id"]


def remove_all_style_and_link_stylesheets(soup: BeautifulSoup) -> None:
    for el in soup.find_all(["style", "link"]):
        if not isinstance(el, Tag):
            continue
        rel = el.get("rel")
        if el.name == "style" or (el.name == "link" and rel and "stylesheet" in rel):
            el.decompose()


def strip_outlook_comment_blocks_with_hubspot_css(soup: BeautifulSoup) -> None:
    """<!--[if mso]> 内の <style>…hse-/hs-… は要素にならずコメントに残るため除去"""
    for c in list(soup.find_all(string=True)):
        if not isinstance(c, Comment):
            continue
        t = str(c)
        if "<style" not in t.lower():
            continue
        if not re.search(r"hse-|\.hse|\.hs-|hs_cos|#hs_", t, re.I):
            continue
        c.extract()


def inject_minimal_email_styles(soup: BeautifulSoup) -> None:
    head = soup.head
    if not head:
        return
    minimal = soup.new_tag("style", attrs={"type": "text/css"})
    minimal.string = (
        "body{margin:0!important;padding:0!important;-webkit-text-size-adjust:100%;"
        "-ms-text-size-adjust:100%;font-size:16px!important;font-family:Arial,Helvetica,sans-serif;}"
        "table{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;}"
        "img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic;}"
        "a{text-decoration:underline;}"
        "p{margin:0;}"
    )
    first = head.find(["meta"])
    if first is not None and first.next_sibling is not None:
        first.insert_after(minimal)
    else:
        head.insert(0, minimal)


def bump_inline_font_sizes(soup: BeautifulSoup) -> None:
    rx = re.compile(r"\bfont-size\s*:\s*(14|15)px\b", re.I)
    for el in soup.find_all(style=True):
        if not isinstance(el, Tag):
            continue
        s = el.get("style")
        if not s:
            continue
        nxt = rx.sub("font-size:16px", s)
        if nxt != s:
            el["style"] = nxt


def strip_for_ebisumart(soup: BeautifulSoup, warnings: List[str]) -> None:
    remove_elements(soup, "script")
    remove_elements(soup, "noscript")
    sanitize_external_urls(soup, warnings)
    for b in soup.find_all("base"):
        b.decompose()
    remove_meta_tags(soup)
    strip_data_hs_attributes(soup)
    simplify_hubspot_classes(soup)
    scrub_ids(soup)
    remove_all_style_and_link_stylesheets(soup)
    strip_outlook_comment_blocks_with_hubspot_css(soup)
    inject_minimal_email_styles(soup)
    bump_inline_font_sizes(soup)


def remove_hubspot_brand_section(soup: BeautifulSoup, warnings: List[str]) -> None:
    el = soup.find(id="section_hubspot_brand") or soup.select_one("div.hse-section.branding-box-design")
    if el:
        el.decompose()
        return
    warnings.append("HubSpot ブランドブロック（section_hubspot_brand 等）が見つかりませんでした。")


def remove_unsubscribe_block(soup: BeautifulSoup, warnings: List[str]) -> None:
    link = soup.select_one('a[data-unsubscribe="true"]')
    if not link:
        warnings.append("配信停止リンク（data-unsubscribe）が見つかりませんでした。")
        return
    p = link.find_parent("p")
    if p:
        p.decompose()
    else:
        link.decompose()


def normalize_footer_address(soup: BeautifulSoup, warnings: List[str]) -> None:
    footer = soup.select_one("table.hse-footer.hse-secondary")
    if not footer:
        warnings.append("フッター（table.hse-footer.hse-secondary）が見つかりませんでした。")
        return
    target = None
    for p in footer.select("td p"):
        if not p.select_one('a[data-unsubscribe="true"]'):
            target = p
            break
    if not target:
        warnings.append("住所用の段落（配信停止以外の p）が見つかりませんでした。")
        return
    inner = transform_footer_address_text(target.get_text())
    if inner:
        target.clear()
        frag = BeautifulSoup(f"<body>{inner}</body>", "html.parser").body
        for child in list(frag.children):
            target.append(child)
    else:
        warnings.append("住所の自動整形をスキップしました（形式が想定外です）。")


def clean_hubspot_email_html(html: str) -> Tuple[str, List[str]]:
    warnings: List[str] = []
    soup = BeautifulSoup(html, "html.parser")

    base_href = get_base_href(soup)
    resolve_relative_urls(soup, base_href, warnings)

    remove_hubspot_brand_section(soup, warnings)
    remove_unsubscribe_block(soup, warnings)
    normalize_footer_address(soup, warnings)

    strip_for_ebisumart(soup, warnings)

    out = _serialize(soup)
    return out, warnings


def _serialize(soup: BeautifulSoup) -> str:
    doctype_line = "<!DOCTYPE html>"
    if soup.contents and len(soup.contents) > 0:
        from bs4 import Doctype

        first = soup.contents[0]
        if isinstance(first, Doctype):
            if first.public_id:
                sysid = first.system_id or ""
                doctype_line = f'<!DOCTYPE html PUBLIC "{first.public_id}" "{sysid}">'
            else:
                doctype_line = f"<!DOCTYPE {first.name}>"

    html_el = soup.html
    if html_el is None:
        return doctype_line + "\n" + str(soup)
    return doctype_line + "\n" + html_el.decode()


if __name__ == "__main__":
    import sys
    from pathlib import Path

    p = Path(__file__).resolve().parent / "編集前.txt"
    raw = p.read_text(encoding="utf-8")
    out, w = clean_hubspot_email_html(raw)
    print(out[:2000])
    print("--- warnings:", w)
