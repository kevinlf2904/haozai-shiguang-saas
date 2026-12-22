/**
 * Everything the "點餐 QR Code" back-office page prints, and how the storefront
 * reads a table number back from a scanned address. Plain .mjs so node --test can
 * exercise it without a build step.
 */
import { encodeQrCode } from "./qr-code.mjs";

// Same limit as checkout (`p_table_label` in create_public_order).
export const TABLE_LABEL_MAX = 20;
export const TABLE_COUNT_MAX = 60;
export const QR_CARD_WIDTH = 1050;
export const QR_CARD_HEIGHT = 1480;

// Control characters and lone surrogates can be neither printed nor put in an address.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff\ufffe\uffff]/gu;
const cleanText = value => value.replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim();

/** Address a customer lands on after scanning. A table number makes it a dine-in order. */
export function storeOrderUrl(origin, slug, tableLabel = "") {
  const base = origin.replace(/\/+$/, "") + "/store/" + encodeURIComponent(slug);
  return tableLabel ? base + "?table=" + encodeURIComponent(tableLabel) : base;
}

/** Table number carried by a scanned address, or "" when there is none that checkout would accept. */
export function tableLabelFromSearch(search) {
  const label = cleanText(new URLSearchParams(search).get("table") || "");
  return label.length <= TABLE_LABEL_MAX ? label : "";
}

// Every dash and tilde people type for a range, with any spaces around it.
const RANGE_MARK = /\s*[-~\u2010-\u2015\u2212\u301c]+\s*/g;
// The card already says 桌號, so "3號", "3 號桌" and "第3桌" are simply table 3.
const ORDINAL = /第\s*(?=\d+\s*[桌號号至到-])/g;
const TABLE_WORD = /(\d+(?:-\d+)?)\s*(?:[號号]桌|桌號|[桌號号])(?=[\s,、;。至到-]|$)/g;
const RANGE_WORD = /(\d)\s*[至到]\s*(?=[^\s\d,、;。]*\d)/g;

/**
 * Turn "1-8、吧台1" into one label per table. Ranges count upwards ("1-8", "A1-A8",
 * "1至8號"); anything else is taken as the label itself.
 */
export function parseTableLabels(input) {
  const labels = new Set();
  const tooMany = { labels: [], error: `一次最多 ${TABLE_COUNT_MAX} 張，請分批列印。` };
  for (const raw of input.normalize("NFKC").replace(RANGE_MARK, "-").replace(ORDINAL, "").replace(TABLE_WORD, "$1").replace(RANGE_WORD, "$1-").split(/[\s,、;。]+/)) {
    const part = cleanText(raw);
    if (!/[\p{L}\p{N}]/u.test(part)) continue;
    const range = /^(\D*)(\d{1,4})-(\D*)(\d{1,4})$/u.exec(part);
    if (range && (range[3] === "" || range[3] === range[1]) && Number(range[2]) < Number(range[4])) {
      const [, prefix, first, , last] = range;
      if (Number(last) - Number(first) >= TABLE_COUNT_MAX) return tooMany;
      for (let number = Number(first); number <= Number(last); number++) {
        labels.add(prefix + String(number).padStart(first.startsWith("0") ? first.length : 0, "0"));
      }
    } else {
      labels.add(part);
    }
    if (labels.size > TABLE_COUNT_MAX) return tooMany;
  }
  const tooLong = [...labels].find(label => label.length > TABLE_LABEL_MAX);
  if (tooLong) return { labels: [], error: `桌號「${tooLong}」太長，最多 ${TABLE_LABEL_MAX} 個字。` };
  return { labels: [...labels], error: "" };
}

/**
 * A code printed from a deploy preview ("…--site.netlify.app") or a local machine
 * would stop working, or never work, for customers.
 */
export function isTemporaryOrigin(origin) {
  const { protocol, hostname } = new URL(origin);
  return protocol !== "https:" || (hostname.endsWith(".netlify.app") && hostname.includes("--")) || !hostname.includes(".") || /^[\d.]+$/.test(hostname);
}

const escapeXml = value => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

// Rough printed width in em, on the wide side: CJK and full-width characters are square.
const charWidth = char => /[\u2014\u2026\u2100-\u2bff\u2e80-\u{10ffff}]/u.test(char) ? 1 : /[MW@%]/.test(char) ? 0.98 : /[A-Zmw&]/.test(char) ? 0.8 : 0.62;
const textWidth = text => [...text].reduce((sum, char) => sum + charWidth(char), 0);

function wrapText(text, size, width) {
  const lines = [""];
  for (const char of text) {
    if (textWidth(lines[lines.length - 1] + char) * size > width) lines.push("");
    lines[lines.length - 1] += char;
  }
  return lines.map(line => line.trim());
}

/** Break text into the fewest lines that fit, shrinking the type before adding a line. */
function fitText(text, { width, maxSize, minSize, maxLines }) {
  for (let lineCount = 1; lineCount <= maxLines; lineCount++) {
    // Only text that still does not fit on the last allowed line goes below minSize.
    for (let size = maxSize; size >= (lineCount === maxLines ? 8 : minSize); size -= 2) {
      const lines = wrapText(text, size, width);
      if (lines.length <= lineCount) return { size, lines };
    }
  }
  return { size: 8, lines: wrapText(text, 8, width).slice(0, maxLines) };
}

const FONT = `font-family="'Noto Sans TC','PingFang TC','Microsoft JhengHei','Heiti TC',sans-serif"`;

function textBlock(text, centerY, options) {
  const { size, lines } = fitText(text, options);
  const lineHeight = size * 1.25;
  return lines.map((line, index) => {
    const y = centerY + (index - (lines.length - 1) / 2) * lineHeight + size * 0.36;
    return `<text x="${QR_CARD_WIDTH / 2}" y="${y.toFixed(1)}" text-anchor="middle" font-size="${size}" font-weight="${options.weight ?? 700}" fill="${options.fill ?? "#194b3d"}" ${FONT}>${escapeXml(line)}</text>`;
  }).join("");
}

/**
 * One printable card (A6 proportions) as a standalone SVG. The same drawing is used
 * for the preview, the printout and the downloaded picture.
 */
export function buildQrCardSvg({ storeName, url, tableLabel = "" }) {
  const modules = encodeQrCode(url);
  // 4 light modules on every side are part of the code: scanners need them.
  const span = modules.length + 8;
  const path = modules.map((row, y) => row.map((dark, x) => dark ? `M${x + 4} ${y + 4}h1v1h-1z` : "").join("")).join("");
  const codeSize = 760;
  const address = url.replace(/^https?:\/\//, "").replace(/\?.*$/, "");
  const center = QR_CARD_WIDTH / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${QR_CARD_WIDTH}" height="${QR_CARD_HEIGHT}" viewBox="0 0 ${QR_CARD_WIDTH} ${QR_CARD_HEIGHT}">`
    + `<rect width="100%" height="100%" fill="#fff"/>`
    + `<rect x="12" y="12" width="${QR_CARD_WIDTH - 24}" height="${QR_CARD_HEIGHT - 24}" rx="36" fill="none" stroke="#194b3d" stroke-width="4"/>`
    + textBlock(cleanText(storeName) || "線上點餐", 130, { width: 900, maxSize: 84, minSize: 48, maxLines: 3 })
    + textBlock("掃碼點餐", 286, { width: 900, maxSize: 100, minSize: 100, maxLines: 1, fill: "#111" })
    + (tableLabel
      ? `<rect x="${center - 330}" y="368" width="660" height="104" rx="52" fill="#194b3d"/>`
        + textBlock(`桌號 ${tableLabel}`, 420, { width: 580, maxSize: 64, minSize: 26, maxLines: 1, fill: "#fff" })
      : textBlock("內用、外帶都可以", 420, { width: 900, maxSize: 52, minSize: 52, maxLines: 1, weight: 500, fill: "#4c5a51" }))
    + `<svg x="${center - codeSize / 2}" y="482" width="${codeSize}" height="${codeSize}" viewBox="0 0 ${span} ${span}"><path d="${path}" fill="#000" shape-rendering="crispEdges"/></svg>`
    + textBlock("用手機相機掃一下，選好餐點送出，現場付款", 1278, { width: 930, maxSize: 42, minSize: 30, maxLines: 1, weight: 500, fill: "#26342d" })
    + textBlock(address, 1352, { width: 930, maxSize: 32, minSize: 24, maxLines: 2, weight: 500, fill: "#4c5a51" })
    + textBlock("好在有食光", 1426, { width: 900, maxSize: 30, minSize: 30, maxLines: 1 })
    + `</svg>`;
}

export function qrCardFileName(storeName, tableLabel = "") {
  const name = [cleanText(storeName), tableLabel ? `桌號${tableLabel}` : "櫃台", "點餐QRCode"].filter(Boolean).join("-");
  return name.replace(/[\\/:*?"<>|\s]+/g, "_") + ".jpg";
}
