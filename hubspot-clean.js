/**
 * HubSpot メール HTML → Ebisumart 貼り付け向けに整形（ブラウザの DOMParser 前提）
 * @param {string} html
 * @returns {{ html: string, warnings: string[] }}
 */
export function cleanHubSpotEmailHtml(html) {
  const warnings = [];
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  const baseHref = getBaseHref(doc);
  resolveRelativeUrls(doc, baseHref, warnings);

  removeHubSpotBrandSection(doc, warnings);
  removeUnsubscribeBlock(doc, warnings);
  normalizeFooterAddress(doc, warnings);

  stripForEbisumart(doc, warnings);
  canonicalizeRootHtmlAttributes(doc);

  return {
    html: serializeHtmlDocument(doc),
    warnings,
  };
}

/** outerHTML の属性順を BeautifulSoup 由来ゴールデンと揃える（名前昇順） */
function canonicalizeRootHtmlAttributes(doc) {
  const el = doc.documentElement;
  if (!el || el.tagName !== 'HTML') return;
  const snapshot = {};
  for (const a of [...el.attributes]) {
    snapshot[a.name] = a.value;
  }
  for (let i = el.attributes.length - 1; i >= 0; i--) {
    el.removeAttribute(el.attributes[i].name);
  }
  for (const name of Object.keys(snapshot).sort()) {
    el.setAttribute(name, snapshot[name]);
  }
}

/**
 * @param {string} raw
 * @returns {string | null} innerHTML 用（<br> 含む）。想定外なら null
 */
export function transformFooterAddressText(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  let t = String(raw).replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ');
  t = t.replace(/\bJapan\b/gi, '').replace(/日本/g, '');
  t = t.replace(/[ \t\u3000]+/g, ' ').trim();

  const phoneMarker = 'フリーコール：';
  const phoneIdx = t.indexOf(phoneMarker);
  if (phoneIdx === -1) return null;

  const head = t.slice(0, phoneIdx).trim();
  const tail = t.slice(phoneIdx).trim();
  const zipIdx = head.indexOf('〒');
  if (zipIdx === -1) return null;

  const storeName = head.slice(0, zipIdx).trim();
  const addressLine = head.slice(zipIdx).trim();
  if (!storeName || !addressLine) return null;

  return (
    escapeHtml(storeName) +
    '<br>' +
    escapeHtml(addressLine) +
    '<br>' +
    escapeHtml(tail)
  );
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getBaseHref(doc) {
  const base = doc.querySelector('base[href]');
  if (!base) return null;
  try {
    return new URL(base.getAttribute('href'), 'https://example.invalid/').href;
  } catch {
    return null;
  }
}

function resolveRelativeUrls(doc, baseHref, warnings) {
  if (!baseHref) {
    const hasRelative =
      doc.querySelector('a[href^="/"], img[src^="/"], [src^="./"], [href^="./"]');
    if (hasRelative) warnings.push('相対 URL がありますが <base> が無いため絶対化できませんでした。');
    return;
  }

  const attrs = [
    ['a', 'href'],
    ['area', 'href'],
    ['img', 'src'],
    ['img', 'longdesc'],
    ['source', 'src'],
    ['video', 'poster'],
  ];

  for (const [sel, attr] of attrs) {
    for (const el of doc.querySelectorAll(`${sel}[${attr}]`)) {
      const v = el.getAttribute(attr);
      if (!v || v.startsWith('#') || v.startsWith('mailto:') || v.startsWith('tel:') || v.startsWith('javascript:')) {
        continue;
      }
      try {
        const abs = new URL(v, baseHref).href;
        el.setAttribute(attr, abs);
      } catch {
        warnings.push(`URL の絶対化に失敗: ${attr}=${v}`);
      }
    }
  }
}

function stripPreviewishQueryParams(href) {
  try {
    const u = new URL(href);
    if (!/hubspotpreview|hs_preview|_preview/i.test(u.hostname + u.search)) return href;
    ['_preview', 'preview_key', 'cacheBust', 'hsPreviewerApp', 'hs_preview', 'portalId'].forEach((k) =>
      u.searchParams.delete(k),
    );
    return u.href;
  } catch {
    return href;
  }
}

function sanitizeExternalUrls(doc, warnings) {
  for (const el of doc.querySelectorAll('[href],[src]')) {
    if (el.tagName === 'BASE') continue;
    for (const attr of ['href', 'src']) {
      if (!el.hasAttribute(attr)) continue;
      const v = el.getAttribute(attr);
      if (!v || v.startsWith('#') || v.startsWith('mailto:') || v.startsWith('tel:')) continue;
      let next = v;
      if (/hubspotpreview|_hcms\/preview|hs_preview=/i.test(v)) {
        next = stripPreviewishQueryParams(v);
        if (/hubspotpreview|_hcms\/preview/i.test(next)) {
          warnings.push(`プレビュー系 URL が残っています（要確認）: ${attr}`);
        }
      }
      el.setAttribute(attr, next);
    }
  }
}

function stripForEbisumart(doc, warnings) {
  removeElements(doc, 'script');
  removeElements(doc, 'noscript');

  sanitizeExternalUrls(doc, warnings);

  for (const base of [...doc.querySelectorAll('base')]) {
    base.remove();
  }

  removeMetaTags(doc);
  stripDataHsAttributes(doc);
  simplifyHubSpotClasses(doc);
  scrubIds(doc);
  removeAllStyleAndLinkStylesheets(doc);
  stripOutlookCommentBlocksWithHubSpotCss(doc);
  injectMinimalEmailStyles(doc);
  bumpInlineFontSizes(doc);
}

/** <!--[if mso]>...<style>...hse-/hs-... 等（コメント内に残る HubSpot CSS）を除去 */
function stripOutlookCommentBlocksWithHubSpotCss(doc) {
  const root = doc.documentElement;
  if (!root) return;
  const SHOW_COMMENT = doc.defaultView?.NodeFilter?.SHOW_COMMENT ?? 128;
  const itr = doc.createNodeIterator(root, SHOW_COMMENT);
  const rm = [];
  let n;
  while ((n = itr.nextNode())) {
    const t = n.nodeValue || '';
    if (!/<style/i.test(t)) continue;
    if (!/hse-|\.hse|\.hs-|hs_cos|#hs_/i.test(t)) continue;
    rm.push(n);
  }
  for (const c of rm) {
    c.parentNode.removeChild(c);
  }
}

function removeElements(doc, tag) {
  for (const el of [...doc.querySelectorAll(tag)]) {
    el.remove();
  }
}

const REMOVE_META_NAMES = new Set([
  'generator',
  'robots',
  'twitter:title',
  'twitter:description',
  'twitter:image',
  'twitter:card',
  'referrer',
]);
const REMOVE_META_PROPERTIES = new Set([
  'og:title',
  'og:description',
  'og:image',
  'og:url',
  'og:type',
  'og:site_name',
]);

function removeMetaTags(doc) {
  for (const m of [...doc.head ? doc.head.querySelectorAll('meta') : []]) {
    const name = (m.getAttribute('name') || '').toLowerCase();
    const prop = (m.getAttribute('property') || '').toLowerCase();
    const http = (m.getAttribute('http-equiv') || '').toLowerCase();
    if (REMOVE_META_NAMES.has(name) || REMOVE_META_PROPERTIES.has(prop)) {
      m.remove();
      continue;
    }
    if (name.startsWith('twitter:') || prop.startsWith('og:')) {
      m.remove();
      continue;
    }
    if (http === 'content-security-policy') {
      m.remove();
    }
  }
}

function stripDataHsAttributes(doc) {
  const all = doc.querySelectorAll('*');
  for (const el of all) {
    const toRemove = [];
    for (const { name } of el.attributes) {
      if (name.startsWith('data-hs-') || name === 'data-unsubscribe') {
        toRemove.push(name);
      }
    }
    for (const name of toRemove) {
      el.removeAttribute(name);
    }
  }
}

const HS_CLASS_RE =
  /^(hs_cos_wrapper|hs_cos_wrapper_widget|hs_cos_wrapper_type_\w+|hs_\w+.*|hse-[a-zA-Z0-9_-]+|hs-[a-zA-Z0-9_-]+)$/;

function simplifyHubSpotClasses(doc) {
  const footerTable = doc.querySelector('table.hse-footer.hse-secondary');
  if (footerTable) {
    footerTable.setAttribute('class', 'email-footer');
  }

  for (const el of doc.querySelectorAll('[class]')) {
    const raw = el.getAttribute('class');
    if (!raw) continue;
    const tokens = raw.split(/\s+/).filter(Boolean);
    const kept = tokens.filter((t) => !HS_CLASS_RE.test(t) && !/^hs_cos/.test(t));
    if (kept.length) {
      el.setAttribute('class', kept.join(' '));
    } else {
      el.removeAttribute('class');
    }
  }
}

function scrubIds(doc) {
  for (const el of doc.querySelectorAll('[id]')) {
    const id = el.getAttribute('id');
    if (id && (id.startsWith('hs_') || id.startsWith('hs_cos') || id.startsWith('column_'))) {
      el.removeAttribute('id');
    }
  }
}

/** HubSpot の .hs- / .hse- 依存 stylesheet を削除（インライン style と table 構成は維持） */
function removeAllStyleAndLinkStylesheets(doc) {
  for (const el of [...doc.querySelectorAll('style, link[rel="stylesheet"]')]) {
    el.remove();
  }
}

function injectMinimalEmailStyles(doc) {
  const head = doc.head;
  if (!head) return;

  const minimal = doc.createElement('style');
  minimal.setAttribute('type', 'text/css');
  minimal.textContent = [
    'body{margin:0!important;padding:0!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;font-size:16px!important;font-family:Arial,Helvetica,sans-serif;}',
    'table{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;}',
    'img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic;}',
    'a{text-decoration:underline;}',
    'p{margin:0;}',
  ].join('');

  const firstMeta = head.querySelector('meta[charset], meta[http-equiv="Content-Type"]');
  if (firstMeta && firstMeta.nextSibling) {
    head.insertBefore(minimal, firstMeta.nextSibling);
  } else {
    head.insertBefore(minimal, head.firstChild);
  }
}

function bumpInlineFontSizes(doc) {
  for (const el of doc.querySelectorAll('[style]')) {
    const s = el.getAttribute('style');
    if (!s) continue;
    const next = s.replace(/\bfont-size\s*:\s*(14|15)px\b/gi, 'font-size:16px');
    if (next !== s) el.setAttribute('style', next);
  }
}

function removeHubSpotBrandSection(doc, warnings) {
  let el =
    doc.getElementById('section_hubspot_brand') ||
    doc.querySelector('div#section_hubspot_brand') ||
    doc.querySelector('div.hse-section.branding-box-design');
  if (el) {
    el.remove();
    return;
  }
  warnings.push('HubSpot ブランドブロック（section_hubspot_brand 等）が見つかりませんでした。');
}

function removeUnsubscribeBlock(doc, warnings) {
  const link = doc.querySelector('a[data-unsubscribe="true"]');
  if (!link) {
    warnings.push('配信停止リンク（data-unsubscribe）が見つかりませんでした。');
    return;
  }
  const p = link.closest('p');
  if (p) p.remove();
  else link.remove();
}

function normalizeFooterAddress(doc, warnings) {
  const footerTable = doc.querySelector('table.hse-footer.hse-secondary');
  if (!footerTable) {
    warnings.push('フッター（table.hse-footer.hse-secondary）が見つかりませんでした。');
    return;
  }

  const candidates = footerTable.querySelectorAll('td p');
  let target = null;
  for (const p of candidates) {
    if (!p.querySelector('a[data-unsubscribe="true"]')) {
      target = p;
      break;
    }
  }
  if (!target) {
    warnings.push('住所用の段落（配信停止以外の p）が見つかりませんでした。');
    return;
  }

  const inner = transformFooterAddressText(target.textContent);
  if (inner) {
    target.innerHTML = inner;
  } else {
    warnings.push('住所の自動整形をスキップしました（形式が想定外です）。');
  }
}

function serializeHtmlDocument(doc) {
  /** メール貼り付け・検証ゴールデンと揃えるため HTML5 宣言に統一 */
  return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
}
