/**
 * HubSpot メールプレビュー用 HTML の整形（ブラウザの DOMParser 前提）
 * @param {string} html
 * @returns {{ html: string, warnings: string[] }}
 */
export function cleanHubSpotEmailHtml(html) {
  const warnings = [];
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  removeHubSpotBrandSection(doc, warnings);
  removeUnsubscribeBlock(doc, warnings);
  normalizeFooterAddress(doc, warnings);

  return {
    html: serializeHtmlDocument(doc),
    warnings,
  };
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
  const dt = doc.doctype;
  let out = '';
  if (dt) {
    const pub = dt.publicId || '';
    const sys = dt.systemId || '';
    if (pub) {
      out += `<!DOCTYPE html PUBLIC "${pub}" "${sys}">`;
    } else {
      out += `<!DOCTYPE ${dt.name}>`;
    }
  } else {
    out += '<!DOCTYPE html>';
  }
  out += '\n' + doc.documentElement.outerHTML;
  return out;
}
