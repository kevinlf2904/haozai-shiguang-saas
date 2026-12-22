import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { encodeQrCode } from "../../src/lib/qr-code.mjs";
import {
  buildQrCardSvg, isTemporaryOrigin, parseTableLabels, qrCardFileName, storeOrderUrl, tableLabelFromSearch,
} from "../../src/lib/store-qr.mjs";

const SITE = "https://haozai-shiguang.netlify.app";
const rowsOf = modules => modules.map(row => row.map(Number).join(""));

// Expected codes were produced by an independent encoder (python-qrcode), not by this one.
const LAOZHANG_TABLE_3 = [
  "1111111011100110010110111000101111111",
  "1000001001111110111000000101001000001",
  "1011101001100100110011000010101011101",
  "1011101000001011001010111110001011101",
  "1011101010110100010001011010001011101",
  "1000001011101001011101100001101000001",
  "1111111010101010101010101010101111111",
  "0000000000010100101111000010100000000",
  "0111111100111011100110100110000110001",
  "0000100010110011001100010100100101110",
  "0001111101010000100110100111001011111",
  "0010000000010000100111100011101110000",
  "1000111111101110000010100111111111111",
  "0000010110000101000011010000110101110",
  "1000111111011100110010000111111101011",
  "0010100011111110000111110010110000011",
  "1111111101100011000011010100011010110",
  "0100000110101010010101011000110101000",
  "1110011110011010101001000011101100111",
  "0000110000001000010001100001001010000",
  "1011001110001011110110101111011111100",
  "1011000101010010111110010000010101110",
  "1110011011011010011011101101011000011",
  "0011100111100001011011011000010101010",
  "1111111010101101100010101110101011110",
  "1101010101010100111010010100110101100",
  "1000011101111000101111101001101101011",
  "1011110001001001111011010000110000011",
  "1011001101010010111010111110111111100",
  "0000000010011010100110010101100010000",
  "1111111010110010010100100110101011001",
  "1000001011110110010000001001100010011",
  "1011101011111000001111101111111110100",
  "1011101010111011100001010101001011110",
  "1011101010100110000011001111010101001",
  "1000001010011110001001100011111010001",
  "1111111000100110101000110110011111111",
];
// [text length, mask, modules per side, sha256 of the rows]: the last length each size
// from version 1 to 20 can hold, plus one very short text.
const REFERENCE = [
  [1, 1, 21, "0a1c65bfdf6ced0d"],
  [11, 3, 21, "cf37a3b030bf8b0d"],
  [20, 4, 25, "0fe0d1013c331e58"],
  [32, 0, 29, "0db3b642c13b8a36"],
  [46, 6, 33, "05ed83e487983948"],
  [60, 4, 37, "395cdfd0f6a24be0"],
  [74, 2, 41, "1661d98d223249e9"],
  [86, 6, 45, "5a576ae080ce2617"],
  [108, 4, 49, "41fe66eb79e3da7a"],
  [130, 2, 53, "93ee8368eb4d0975"],
  [151, 7, 57, "c87e9e224813b992"],
  [177, 1, 61, "3b0cdc8c5c406c76"],
  [203, 3, 65, "b155b24839c7f434"],
  [241, 1, 69, "5acc3b3db9a2dd51"],
  [258, 2, 73, "39cb486d8eb95c37"],
  [292, 4, 77, "3e3bc581799fa9cd"],
  [322, 2, 81, "1318464c55f4c0fe"],
  [364, 4, 85, "7eac9de9819d7617"],
  [394, 2, 89, "edce0e869381f68d"],
  [442, 2, 93, "6132c8c3ed7e6a48"],
  [482, 2, 97, "7ff0998daca213b8"],
];

test("the encoder matches an independent encoder module by module", () => {
  assert.deepEqual(rowsOf(encodeQrCode(SITE + "/store/laozhang?table=3", 2)), LAOZHANG_TABLE_3);
  const text = ("https://example.test/store/" + "abc-019?table=%E5&".repeat(40));
  for (const [length, mask, size, digest] of REFERENCE) {
    const rows = rowsOf(encodeQrCode(text.slice(0, length), mask));
    assert.equal(rows.length, size, `size for ${length} characters`);
    assert.equal(createHash("sha256").update(rows.join("\n")).digest("hex").slice(0, 16), digest, `modules for ${length} characters`);
  }
  assert.throws(() => encodeQrCode("a".repeat(483)), RangeError);
});

test("without a mask one of the eight standard masks is used", () => {
  const text = SITE + "/store/laozhang";
  const chosen = rowsOf(encodeQrCode(text)).join();
  assert.ok([0, 1, 2, 3, 4, 5, 6, 7].some(mask => rowsOf(encodeQrCode(text, mask)).join() === chosen));
});

test("a table address survives the round trip to the storefront", () => {
  assert.equal(storeOrderUrl(SITE, "laozhang"), SITE + "/store/laozhang");
  assert.equal(storeOrderUrl(SITE + "/", "laozhang", "3"), SITE + "/store/laozhang?table=3");
  for (const label of ["3", "吧台1", "A&B", "50%", "A+1", "二樓 5"]) {
    assert.equal(tableLabelFromSearch(new URL(storeOrderUrl(SITE, "laozhang", label)).search), label);
  }
});

test("a table number checkout would refuse is ignored", () => {
  assert.equal(tableLabelFromSearch(""), "");
  assert.equal(tableLabelFromSearch("?table="), "");
  assert.equal(tableLabelFromSearch("?table=%20%20"), "");
  assert.equal(tableLabelFromSearch("?table=" + "9".repeat(20)), "9".repeat(20));
  assert.equal(tableLabelFromSearch("?table=" + "9".repeat(21)), "");
  assert.equal(tableLabelFromSearch("?table=%003%0A"), "3");
  assert.equal(tableLabelFromSearch("?table=%E0%A4"), "\ufffd");
});

test("table input accepts ranges, names and full-width typing", () => {
  assert.deepEqual(parseTableLabels("1-4"), { labels: ["1", "2", "3", "4"], error: "" });
  assert.deepEqual(parseTableLabels("１～３，吧台1、吧台2").labels, ["1", "2", "3", "吧台1", "吧台2"]);
  assert.deepEqual(parseTableLabels("A1-A3 B1-2").labels, ["A1", "A2", "A3", "B1", "B2"]);
  assert.deepEqual(parseTableLabels("01-03").labels, ["01", "02", "03"]);
  assert.deepEqual(parseTableLabels("3, 3, 1-3").labels, ["3", "1", "2"]);
  for (const typed of ["1 - 3", "1 ~ 3", "1——3", "1〜3", "1−3", "1-3桌", "1號-3號", "1至3號", "1到3",
    "1 到 3", "1-3 號桌", "1号-3号", "第1-3桌", "第1到3桌", "第 1 至第 3 桌", "1-3号桌"]) {
    assert.deepEqual(parseTableLabels(typed).labels, ["1", "2", "3"], typed);
  }
  assert.deepEqual(parseTableLabels("3 號、第4桌、5號桌、吧台2桌、二樓、A-1、2樓-3").labels,
    ["3", "4", "5", "吧台2", "二樓", "A-1", "2樓-3"]);
  assert.deepEqual(parseTableLabels("- 、 ！").labels, []);
  assert.deepEqual(parseTableLabels("8-1").labels, ["8-1"]);
  assert.deepEqual(parseTableLabels(" 、 "), { labels: [], error: "" });
  assert.equal(parseTableLabels("1-60").labels.length, 60);
  assert.match(parseTableLabels("1-61").error, /一次最多 60 張/);
  assert.match(parseTableLabels("1-60 吧台").error, /一次最多 60 張/);
  assert.match(parseTableLabels("大".repeat(21)).error, /太長/);
});

test("printing from a preview or local address is flagged", () => {
  assert.equal(isTemporaryOrigin(SITE), false);
  assert.equal(isTemporaryOrigin("https://order.example.tw"), false);
  assert.equal(isTemporaryOrigin("https://xn--fct60z8zk.tw"), false);
  assert.equal(isTemporaryOrigin("https://deploy-preview-37--haozai-shiguang.netlify.app"), true);
  assert.equal(isTemporaryOrigin("http://localhost:3000"), true);
  assert.equal(isTemporaryOrigin("http://127.0.0.1:3000"), true);
});

test("the card escapes store text and holds the whole code with its margin", () => {
  const url = storeOrderUrl(SITE, "laozhang", "A<1>");
  const svg = buildQrCardSvg({ storeName: `老張 "A&B" <script>\u0000\ud800`, url, tableLabel: "A<1>" });
  assert.doesNotMatch(svg, /<script|\u0000|&(?!#\d+;)/);
  assert.match(svg, /桌號 A&#60;1&#62;/);
  assert.doesNotThrow(() => encodeURIComponent(svg));
  const modules = encodeQrCode(url);
  assert.ok(svg.includes(`viewBox="0 0 ${modules.length + 8} ${modules.length + 8}"`));
  assert.equal(svg.match(/h1v1h-1z/g).length, modules.flat().filter(Boolean).length);
  assert.ok(svg.includes("M4 4h1"));
  assert.match(buildQrCardSvg({ storeName: "", url: SITE + "/store/laozhang" }), /內用、外帶都可以/);
  // The longest allowed store name is still printed in full.
  const long = buildQrCardSvg({ storeName: "好".repeat(80), url: SITE + "/store/laozhang" });
  assert.equal([...long.matchAll(/>(好+)</g)].reduce((sum, match) => sum + match[1].length, 0), 80);
});

test("picture file names are safe on phones and computers", () => {
  assert.equal(qrCardFileName("老張麵店"), "老張麵店-櫃台-點餐QRCode.jpg");
  assert.equal(qrCardFileName("A/B 店", "吧台:1"), "A_B_店-桌號吧台_1-點餐QRCode.jpg");
});
