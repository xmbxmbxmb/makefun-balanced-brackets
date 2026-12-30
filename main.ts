const { closeSync, mkdirSync, openSync, readSync, readdirSync, writeSync } = require('node:fs');

const BLOCK = 1 << 20;
const TILE = 1 << 14;
const input = Buffer.allocUnsafe(BLOCK + 2);
const output = Buffer.allocUnsafe(5 * BLOCK + 12);
const view = new DataView(input.buffer, input.byteOffset, input.length);
const out = new DataView(output.buffer, output.byteOffset, output.length);
let used = 0;

const kind = new Uint8Array(256);
kind[40] = 1; kind[91] = 2; kind[123] = 3;
kind[41] = 5; kind[93] = 6; kind[125] = 7;
kind[10] = 8;

function findSpecial(start, end) {
  let i = start;
  for (; i + 3 < end; i += 4) {
    if (kind[input[i]]) return i;
    if (kind[input[i + 1]]) return i + 1;
    if (kind[input[i + 2]]) return i + 2;
    if (kind[input[i + 3]]) return i + 3;
  }
  for (; i < end; ++i) if (kind[input[i]]) return i;
  return end;
}

const PUSH2 = 16, POP = 32, POP2 = 48, REPLACE = 64;
const FAIL = 80, END = 96, FIRST_LF = 104;
function encode(a, b) {
  if (a === 8) return FIRST_LF;
  if (b === 8) return END | (!a ? 0 : a < 4 ? 4 : a & 3);
  if (!a || !b) {
    const k = a || b;
    return k < 4 ? k : POP | (k & 3);
  }
  if (a < 4) {
    if (b < 4) return PUSH2 | (a << 2) | b;
    return b === a + 4 ? 0 : FAIL;
  }
  return (b < 4 ? REPLACE : POP2) | ((b & 3) << 2) | (a & 3);
}

const pair = new Uint8Array(65536);
for (const x of [10, 40, 41, 91, 93, 123, 125]) {
  const a = kind[x], row = x << 8;
  pair.fill(encode(a, 0), row, row + 256);
  for (let y = 0; y < 256; ++y) {
    if (kind[y]) pair[row | y] = encode(a, kind[y]);
    else pair[(y << 8) | x] = encode(0, a);
  }
}

let top = 0, words = 0, failed = false;
let repeatMisses = 0, repeatDisabled = false;
const pages = [], runs = [];
function save(word) {
  const page = (pages[Math.floor(words / 16384)] ??= new Uint32Array(16384));
  page[words++ & 16383] = word;
}

function runCode(data, index) {
  return (data[index >>> 2] >>> ((index & 3) << 1)) & 3;
}

function trimRun(r) {
  if (!r.left) runs.pop();
  else if (r.left * 4 <= r.period) {
    r.data = r.data.slice(0, (r.left + 3) >>> 2);
    r.period = r.left;
  }
}

function loadTop() {
  const r = runs.length ? runs[runs.length - 1] : null;
  if (r && r.base === words) {
    const take = Math.min(r.left, 16);
    let v = 0, j = (r.left - take) % r.period;
    for (let i = 0; i < take; ++i) {
      v = (v << 2) | runCode(r.data, j);
      if (++j === r.period) j = 0;
    }
    r.left -= take;
    trimRun(r);
    return v;
  }
  if (!words) return 0;
  --words;
  return pages[Math.floor(words / 16384)][words & 16383];
}

function emit(ok) {
  if (ok) {
    out.setUint32(used, 0x74727565);
    output[used + 4] = 10;
    used += 5;
  } else {
    out.setUint32(used, 0x66616c73);
    out.setUint16(used + 4, 0x650a);
    used += 6;
  }
}

function scan(i, end) {
  let s = top;
  if (!s && (words || runs.length)) s = loadTop();
  const after = input[end], next = input[end + 1];
  input[end] = 0;
  input[end + 1] = 10;
  while (i < end) {
    const op = pair[view.getUint16(i)];
    i += 2;
    if (!op) continue;
    if (op < POP) {
      if (s >>> 28) { save(s); s = 0; }
      s = op < PUSH2 ? (s << 2) | op : (s << 4) | (op & 15);
      continue;
    }
    if (op < REPLACE) {
      if (op < POP2) {
        if ((s & 3) === (op & 3)) {
          s >>>= 2;
          if (!s && (words || runs.length)) s = loadTop();
          continue;
        }
      } else if ((s & 15) === (op & 15)) {
        s >>>= 4;
        if (!s && (words || runs.length)) s = loadTop();
        continue;
      } else if (s === (op & 3)) {
        s = loadTop();
        if ((s & 3) === ((op >>> 2) & 3)) {
          s >>>= 2;
          if (!s && (words || runs.length)) s = loadTop();
          continue;
        }
      }
    } else if (op >= END) {
      if (op === FIRST_LF) --i;
      emit(s === (op & 7) && !words && !runs.length);
      repeatMisses = 0;
      repeatDisabled = false;
      s = words = 0;
      if (runs.length) runs.length = 0;
      continue;
    } else if (op !== FAIL && (s & 3) === (op & 3)) {
      s = (s & ~3) | ((op >>> 2) & 3);
      continue;
    }
    s = words = 0;
    if (runs.length) runs.length = 0;
    const lf = input[i] === 10 ? i : input.indexOf(10, i);
    if (lf < 0 || lf >= end) { failed = true; break; }
    emit(false);
    repeatMisses = 0;
    repeatDisabled = false;
    i = lf + 1;
  }
  input[end] = after;
  input[end + 1] = next;
  top = s;
}

function consume(a, size, copies) {
  let count = size * copies, j = 0;
  while (count) {
    if (top) {
      if ((top & 3) !== a[j]) return false;
      top >>>= 2;
      if (++j === size) j = 0;
      --count;
      continue;
    }
    const r = runs.length ? runs[runs.length - 1] : null;
    if (!r || r.base !== words) {
      if (!words) return false;
      top = loadTop();
      continue;
    }
    const period = r.period;
    const take = Math.min(r.left, count);
    const check = Math.min(take, size + period);
    let k = (r.left - 1) % period;
    for (let i = 0; i < check; ++i) {
      if (a[j] !== runCode(r.data, k)) return false;
      if (++j === size) j = 0;
      if (--k < 0) k = period - 1;
    }
    j = (j + take - check) % size;
    count -= take;
    r.left -= take;
    trimRun(r);
  }
  return true;
}

const opens = new Uint8Array(BLOCK >>> 1), needs = new Uint8Array(BLOCK >>> 1);
function pushRun(size, copies, offset = 0) {
  if (top) { save(top); top = 0; }
  const prev = runs.length ? runs[runs.length - 1] : null;
  if (prev && prev.base === words && prev.period === size && prev.left % size === 0) {
    let same = true;
    for (let j = 0; j < prev.data.length; ++j) {
      const k = j << 2;
      let value = opens[offset + k];
      if (k + 1 < size) value |= opens[offset + k + 1] << 2;
      if (k + 2 < size) value |= opens[offset + k + 2] << 4;
      if (k + 3 < size) value |= opens[offset + k + 3] << 6;
      if (prev.data[j] !== value) { same = false; break; }
    }
    if (same) {
      prev.left += size * copies;
      return;
    }
  }
  const data = new Uint8Array((size + 3) >>> 2);
  for (let j = 0; j < size; ++j) {
    data[j >>> 2] |= opens[offset + j] << ((j & 3) << 1);
  }
  runs.push({ base: words, data, period: size, left: size * copies });
}

function repeatBody(start, width, copies) {
  let o = 0, c = 0;
  for (let i = start; i < start + width; ++i) {
    const k = kind[input[i]];
    if (!k) continue;
    if (k < 4) opens[o++] = k;
    else if (!o) needs[c++] = k & 3;
    else if (opens[--o] !== (k & 3)) return false;
  }
  for (let i = 0; i < Math.min(c, o); ++i) {
    if (opens[o - 1 - i] !== needs[i]) return false;
  }
  if (c && !consume(needs, c, 1)) return false;
  if (c > o && !consume(needs.subarray(o), c - o, copies - 1)) return false;
  if (o > c) pushRun(o - c, copies);
  const tail = Math.min(o, c);
  if (tail) pushRun(tail, 1, o - tail);
  return true;
}

function countCopies(i, width, n) {
  const max = Math.floor((n - i) / width);
  const end = i + max * width;
  const next = i + width + 256;
  if (next >= end) return max;
  if (input[next] !== input[next - width]) return Math.floor((next - i) / width);
  if (width >= 64) {
    const tail = i + width * 2 - 64;
    if (input.compare(input, tail - width, tail + 64 - width, tail, tail + 64)) return 1;
  }
  const start = next + 1;
  if (start === end || !input.compare(input, start - width, end - width, start, end)) return max;
  let lo = Math.floor((start - i) / width), hi = max;
  let step = Math.max(1, Math.floor(1024 / width));
  while (lo + 1 < hi) {
    const mid = Math.min(lo + step, (lo + hi) >>> 1);
    const a = Math.max(start, i + lo * width), b = i + mid * width;
    if (input.compare(input, a - width, b - width, a, b)) hi = mid;
    else { lo = mid; step *= 2; }
  }
  return lo;
}

let cached = null;
function processBlock(n, continued, eof) {
  used = 0;
  if (cached) {
    const w = cached.bytes.length;
    const copies = Math.min(cached.copies, Math.floor(n / w));
    const end = copies * w;
    if (copies && !input.compare(cached.bytes, 0, w, 0, w) &&
        (copies === 1 || !input.compare(input, 0, end - w, w, end))) {
      used = copies * cached.stride;
      return end;
    }
    cached = null;
  }
  let i = 0, wideAt = 0, step = TILE, searchBudget = BLOCK >>> 1;
  while (i < n) {
    if (failed) {
      const lf = input.indexOf(10, i);
      if (lf < 0 || lf >= n) return n;
      emit(false);
      failed = false;
      repeatMisses = 0;
      repeatDisabled = false;
      i = lf + 1;
      continue;
    }
    const plainEnd = Math.min(n, i + TILE);
    if (plainEnd - i >= 1024) {
      const special = findSpecial(i, plainEnd);
      if (special === plainEnd) {
        searchBudget = Math.min(BLOCK >>> 1, searchBudget + plainEnd - i);
        i = plainEnd;
        step = TILE;
        continue;
      }
      searchBudget = Math.min(BLOCK >>> 1, searchBudget + special - i);
      i = special;
    }
    let width = 0, copies = 0, probes = 0;
    if (n - i >= 512 && searchBudget && !repeatDisabled) {
      let limit = (n - i) >>> 1;
      if (i < wideAt) limit = Math.min(limit, TILE);
      else wideAt = i + limit;
      limit = Math.min(limit, searchBudget);
      searchBudget -= limit;
      const area = input.subarray(i, i + limit + 256);
      const prefix = area.subarray(0, 256);
      for (let from = 1; probes < 4 && from <= limit;) {
        ++probes;
        width = area.indexOf(prefix, from);
        if (width < 0) break;
        copies = countCopies(i, width, n);
        if (copies >= 2) break;
        from = width + 1;
      }
    }
    if (copies < 2) {
      if (probes && ++repeatMisses >= 4) repeatDisabled = true;
      const end = Math.min(n, i + step * Math.max(1, probes));
      step = TILE;
      if (end - i >= 1024 && findSpecial(i, end) === end) {
        i = end;
        continue;
      }
      scan(i, end);
      i = end;
      continue;
    }
    repeatMisses = 0;
    const lf = input.subarray(i, i + width).indexOf(10);
    if (lf < 0) {
      if (!repeatBody(i, width, copies)) {
        top = words = runs.length = 0;
        failed = true;
      }
      const span = width * copies;
      i += span;
      step = span < TILE ? TILE : 16;
      continue;
    }
    if ((i ? input[i - 1] !== 10 : continued) || input[i + width - 1] !== 10) {
      scan(i, i + lf + 1);
      i += lf + 1;
      --copies;
    }
    const start = used;
    scan(i, i + width);
    const stride = used - start;
    const end = i + copies * width;
    if (copies > 1) {
      output.fill(output.subarray(start, used), used, start + copies * stride);
      used = start + copies * stride;
    }
    if (!eof && n - end < width && end >= BLOCK / 2) {
      if (!i) cached = { bytes: Buffer.from(input.subarray(0, width)), stride, copies };
      return end;
    }
    i = end;
  }
  return n;
}

function solve(src, dst) {
  let n = 0, eof = false, continued = false;
  cached = null;
  top = words = runs.length = 0;
  failed = false;
  repeatMisses = 0;
  repeatDisabled = false;
  for (;;) {
    while (!eof && n < BLOCK) {
      const got = readSync(src, input, n, BLOCK - n, null);
      if (!got) {
        eof = true;
        if (n ? input[n - 1] !== 10 : continued) input[n++] = 10;
      } else n += got;
    }
    if (!n) break;
    input[n] = 10;
    const done = processBlock(n, continued, eof);
    for (let off = 0; off < used;) off += writeSync(dst, output, off, used - off);
    continued = input[done - 1] !== 10;
    if (done < n) input.copyWithin(0, done, n);
    n -= done;
  }
  pages.length = 0;
}

mkdirSync('/output', { recursive: true });
for (const file of readdirSync('/input', { withFileTypes: true })) {
  if (!file.name.endsWith('.in') || file.isDirectory()) continue;
  const src = openSync('/input/' + file.name, 'r');
  try {
    const dst = openSync('/output/' + file.name.slice(0, -3) + '.out', 'w');
    try { solve(src, dst); } finally { closeSync(dst); }
  } finally { closeSync(src); }
}
