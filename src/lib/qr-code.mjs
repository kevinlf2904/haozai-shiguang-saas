/**
 * Minimal QR Code encoder (ISO/IEC 18004), so the store's ordering address never
 * has to be sent to a third-party image service and no extra package is needed.
 * Scope: byte mode, error correction level Q (about 25% of the code can be dirty
 * or worn, which suits a card on a restaurant table), versions 1–20.
 * Plain .mjs so node --test can exercise it without a build step; the tests compare
 * whole codes against ones made by an independent encoder.
 */

// Level Q, indexed by version (index 0 unused).
const ECC_PER_BLOCK = [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30];
const BLOCK_COUNT = [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20];
const ALIGNMENT_CENTERS = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62],
  [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
];
const MAX_VERSION = 20;
const LEVEL_Q_FORMAT_BITS = 3;

const MASKS = [
  (row, col) => (row + col) % 2 === 0,
  (row) => row % 2 === 0,
  (row, col) => col % 3 === 0,
  (row, col) => (row + col) % 3 === 0,
  (row, col) => (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0,
  (row, col) => (row * col) % 2 + (row * col) % 3 === 0,
  (row, col) => ((row * col) % 2 + (row * col) % 3) % 2 === 0,
  (row, col) => ((row + col) % 2 + (row * col) % 3) % 2 === 0,
];

function totalCodewords(version) {
  let modules = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const alignments = Math.floor(version / 7) + 2;
    modules -= (25 * alignments - 10) * alignments - 55;
    if (version >= 7) modules -= 36;
  }
  return Math.floor(modules / 8);
}

const dataCodewords = version => totalCodewords(version) - ECC_PER_BLOCK[version] * BLOCK_COUNT[version];
const lengthBits = version => version < 10 ? 8 : 16;

// Multiplication in GF(2^8) modulo x^8 + x^4 + x^3 + x^2 + 1.
function multiply(a, b) {
  let product = 0;
  for (let bit = 7; bit >= 0; bit--) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((b >>> bit) & 1) * a;
  }
  return product;
}

function generatorPolynomial(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = multiply(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = multiply(root, 2);
  }
  return result;
}

function errorCorrection(data, generator) {
  const remainder = new Array(generator.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift();
    remainder.push(0);
    generator.forEach((coefficient, index) => { remainder[index] ^= multiply(coefficient, factor); });
  }
  return remainder;
}

function encodeData(bytes, version) {
  const capacity = dataCodewords(version) * 8;
  const bits = [];
  const push = (value, count) => { for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4);
  push(bytes.length, lengthBits(version));
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) codewords.push(bits.slice(i, i + 8).reduce((value, bit) => value << 1 | bit, 0));
  return codewords;
}

function interleave(data, version) {
  const blockCount = BLOCK_COUNT[version];
  const eccLength = ECC_PER_BLOCK[version];
  const total = totalCodewords(version);
  const shortBlocks = blockCount - total % blockCount;
  const shortDataLength = Math.floor(total / blockCount) - eccLength;
  const generator = generatorPolynomial(eccLength);
  const blocks = [];
  for (let index = 0, offset = 0; index < blockCount; index++) {
    const length = shortDataLength + (index < shortBlocks ? 0 : 1);
    const blockData = data.slice(offset, offset + length);
    offset += length;
    blocks.push({ data: blockData, ecc: errorCorrection(blockData, generator) });
  }
  const result = [];
  for (let i = 0; i <= shortDataLength; i++) for (const block of blocks) if (i < block.data.length) result.push(block.data[i]);
  for (let i = 0; i < eccLength; i++) for (const block of blocks) result.push(block.ecc[i]);
  return result;
}

function drawFunctionPatterns(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (row, col, dark) => { modules[row][col] = dark; reserved[row][col] = true; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [centerRow, centerCol] of [[3, 3], [3, size - 4], [size - 4, 3]]) {
    for (let dr = -4; dr <= 4; dr++) for (let dc = -4; dc <= 4; dc++) {
      const row = centerRow + dr, col = centerCol + dc;
      if (row < 0 || row >= size || col < 0 || col >= size) continue;
      const distance = Math.max(Math.abs(dr), Math.abs(dc));
      set(row, col, distance !== 2 && distance !== 4);
    }
  }
  const centers = ALIGNMENT_CENTERS[version];
  const last = centers.length - 1;
  centers.forEach((row, i) => centers.forEach((col, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
      set(row + dr, col + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  }));
  // Reserve the format area now; its real bits depend on the mask.
  drawFormatBits(set, size, 0);
  if (version >= 7) {
    let remainder = version;
    for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    const bits = version << 12 | remainder;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const near = Math.floor(i / 3), far = size - 11 + i % 3;
      set(near, far, dark); set(far, near, dark);
    }
  }
  return { size, modules, reserved };
}

function drawFormatBits(set, size, mask) {
  const data = LEVEL_Q_FORMAT_BITS << 3 | mask;
  let remainder = data;
  for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  const bits = (data << 10 | remainder) ^ 0x5412;
  const bit = index => ((bits >>> index) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(i, 8, bit(i));
  set(7, 8, bit(6)); set(8, 8, bit(7)); set(8, 7, bit(8));
  for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, bit(i));
  for (let i = 8; i < 15; i++) set(size - 15 + i, 8, bit(i));
  set(size - 8, 8, true);
}

function placeCodewords({ size, modules, reserved }, codewords) {
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      for (let offset = 0; offset < 2; offset++) {
        const col = right - offset;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - step : step;
        if (reserved[row][col] || index >= codewords.length * 8) continue;
        modules[row][col] = ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) === 1;
        index++;
      }
    }
  }
}

const FINDER_LIKE = [[true, false, true, true, true, false, true, false, false, false, false],
  [false, false, false, false, true, false, true, true, true, false, true]];

// The standard's four penalty rules; the mask with the lowest score scans best.
function penalty(modules) {
  const size = modules.length;
  let score = 0, dark = 0;
  const columns = modules.map((_, col) => modules.map(row => row[col]));
  for (const line of [...modules, ...columns]) {
    for (let start = 0, i = 1; i <= size; i++) {
      if (i < size && line[i] === line[start]) continue;
      if (i - start >= 5) score += i - start - 2;
      start = i;
    }
    for (let i = 0; i + 11 <= size; i++) {
      for (const pattern of FINDER_LIKE) if (pattern.every((value, k) => line[i + k] === value)) score += 40;
    }
  }
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    if (modules[row][col]) dark++;
    if (row + 1 < size && col + 1 < size && modules[row][col] === modules[row][col + 1] &&
        modules[row][col] === modules[row + 1][col] && modules[row][col] === modules[row + 1][col + 1]) score += 3;
  }
  return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}

function applyMask({ size, modules, reserved }, mask) {
  const masked = modules.map((line, row) => line.map((dark, col) => !reserved[row][col] && MASKS[mask](row, col) ? !dark : dark));
  drawFormatBits((row, col, dark) => { masked[row][col] = dark; }, size, mask);
  return masked;
}

/**
 * Encode text as a QR Code. Returns rows of booleans (true = dark), without the
 * blank margin; whoever draws it must leave at least 4 light modules on every side.
 * `mask` is only for tests: normally the best of the eight masks is chosen.
 */
export function encodeQrCode(text, mask) {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= MAX_VERSION && 4 + lengthBits(version) + bytes.length * 8 > dataCodewords(version) * 8) version++;
  if (version > MAX_VERSION) throw new RangeError("Text is too long for a QR Code.");
  const code = drawFunctionPatterns(version);
  placeCodewords(code, interleave(encodeData(bytes, version), version));
  if (mask !== undefined) return applyMask(code, mask);
  let best = null, bestScore = Infinity;
  for (let candidate = 0; candidate < MASKS.length; candidate++) {
    const modules = applyMask(code, candidate);
    const score = penalty(modules);
    if (score < bestScore) { best = modules; bestScore = score; }
  }
  return best;
}
