// namesworker.js - the first names of LAYERn_NAMES_FILE for the Name, Least popular and Most popular buttons (the same
// rules as NameIndex.vb in DrawMapPC_Names2).
//
//   The file is text (or that text packed with gzip, .gz) with one record per line:  STATE,SEX,YEAR,NAME,COUNT  (for example the Social
//   Security "baby names by state" files put together): a 2-letter state, M or F, a 4-digit year,
//   the name, and the number of babies.  Lines laid out any other way (a header, a blank line) are
//   skipped and counted.  The order of the lines does not matter.
//
//   The file is read once, at the first use of First Name in a visit, and kept in this worker: the
//   records are grouped by state, sex and year.  A search goes through the groups it needs.
//
//   Social Security leaves out a name given to fewer than 5 babies in a state and year.  Such a name
//   is therefore "fewer than 5", never 0, and the totals (and so the shares) are of the babies whose
//   names are in the file.

const ALL_STATES = -2;       // For stat: all the states added together (as in app.js).
const BOYS = 0, GIRLS = 1;
const CHUNK = 8 * 1024 * 1024;

let idx = null;      // {firstYear, lastYear, states, names, nameIds, groupStart, groupTotal, recName, recCount, linesSkipped}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'load') self.postMessage({ type: 'loaded', id: m.id, ...(await load(m.desc)) });
    else if (m.type === 'lookup') self.postMessage({ type: 'lookedUp', id: m.id, ...lookup(m.names) });
    else if (m.type === 'stats') self.postMessage({ type: 'stats', id: m.id, stats: allStates(m.ids, m.sex, m.y0, m.y1), otherSex: m.withOther ? anyState(m.ids, 1 - m.sex, m.y0, m.y1) : false });
    else if (m.type === 'totals') self.postMessage({ type: 'totals', id: m.id, ...nameTotals(m.state, m.sex, m.y0, m.y1, m.most, m.sort || 0) });
    else if (m.type === 'years') self.postMessage({ type: 'years', id: m.id, years: byYear(m.ids, m.state, m.sex) });
  } catch (err) {
    self.postMessage({ type: m.type + 'Error', id: m.id, message: String((err && err.message) || err) });
  }
};

/** A file (from the folder) or an address (the test server), read in pieces. */
function openSource(desc) {
  if (desc.kind === 'file') return { size: desc.file.size, read: (s, e) => desc.file.slice(s, e).arrayBuffer() };
  return {
    size: desc.size,
    read: async (s, e) => {
      if (e <= s) return new ArrayBuffer(0);
      const r = await fetch(desc.url, { cache: 'no-cache', headers: { Range: `bytes=${s}-${e - 1}` } });
      if (!r.ok) throw new Error('Cannot read ' + desc.url + ' (' + r.status + ')');
      const b = await r.arrayBuffer();
      return r.status === 206 ? b : b.slice(s, e);
    },
  };
}

/**
 * The bytes of the names file's text, in pieces.  A gzip file (it starts with the bytes 1F 8B, for
 * example COMBINED-Sorted.txt.gz, about a fifth of the size: small enough for GitHub) is unpacked
 * on the way, with the browser's own DecompressionStream; any other file is read as it is.
 * progress(percent) is told how much of the file has been read.
 */
async function* textBytes(src, progress) {
  const head = new Uint8Array(await src.read(0, Math.min(2, src.size)));
  const gz = head.length === 2 && head[0] === 0x1f && head[1] === 0x8b;
  if (!gz) {
    for (let at = 0; at < src.size; at += CHUNK) {
      const end = Math.min(src.size, at + CHUNK);
      yield new Uint8Array(await src.read(at, end));
      progress(Math.round(100 * end / Math.max(1, src.size)));
    }
    return;
  }
  if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot unpack a .gz names file; use the .txt file, or a newer browser.');
  let at = 0;
  const packed = new ReadableStream({
    async pull(ctrl) {
      if (at >= src.size) { ctrl.close(); return; }
      const end = Math.min(src.size, at + CHUNK);
      ctrl.enqueue(new Uint8Array(await src.read(at, end)));
      at = end;
      progress(Math.round(100 * at / Math.max(1, src.size)));
    },
  });
  const reader = packed.pipeThrough(new DecompressionStream('gzip')).getReader();
  for (;;) {
    let r;
    try { r = await reader.read(); } catch (err) { throw new Error('The names file is not a whole gzip file: ' + err.message); }
    if (r.done) return;
    yield r.value;
  }
}

class GrowI32 {
  constructor(n) { this.a = new Int32Array(Math.max(16, n)); this.n = 0; }
  push(v) { if (this.n === this.a.length) { const b = new Int32Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
}

/** Read the names file and group its records by state, sex and year. */
async function load(desc) {
  if (idx && idx.source === `${desc.name}|${desc.size}|${desc.lastModified || ''}`) return summary();
  idx = null;
  const t0 = performance.now();
  const src = openSource(desc);
  const decoder = new TextDecoder('utf-8');
  const stateIds = new Map(), stateList = [];
  const ids = new Map(), nameList = [];
  const guess = Math.max(1024, Math.round(src.size / 20));
  const rState = new GrowI32(guess), rYear = new GrowI32(guess), rName = new GrowI32(guess), rCount = new GrowI32(guess);
  let minYear = Infinity, maxYear = -Infinity, skipped = 0, rest = '', lastPct = -1;
  const take = (line) => {
    const f = line.split(',');
    if (f.length !== 5) { skipped++; return; }
    const st = f[0].trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(st)) { skipped++; return; }
    const sx = f[1].trim().toUpperCase();
    const sex = sx === 'M' ? BOYS : sx === 'F' ? GIRLS : -1;
    const ys = f[2].trim(), cs = f[4].trim(), nm = f[3].trim();
    if (sex < 0 || !/^\d+$/.test(ys) || !/^\d+$/.test(cs) || !nm) { skipped++; return; }
    const year = Number(ys), count = Number(cs);
    if (year < 1800 || year > 2200 || count <= 0 || count > 2147483647) { skipped++; return; }
    let s = stateIds.get(st);
    if (s === undefined) { s = stateList.length; stateIds.set(st, s); stateList.push(st); }
    const key = nm.toUpperCase();
    let n = ids.get(key);
    if (n === undefined) { n = nameList.length; ids.set(key, n); nameList.push(nm); }
    rState.push(s * 2 + sex); rYear.push(year); rName.push(n); rCount.push(count);
    if (year < minYear) minYear = year;
    if (year > maxYear) maxYear = year;
  };
  for await (const bytes of textBytes(src, (pct) => {
    if (pct !== lastPct) { lastPct = pct; self.postMessage({ type: 'progress', percent: pct }); }
  })) {
    const text = rest + decoder.decode(bytes, { stream: true });
    let start = 0;
    for (;;) {
      const nl = text.indexOf('\n', start);
      if (nl < 0) break;
      take(text.charCodeAt(nl - 1) === 13 ? text.slice(start, nl - 1) : text.slice(start, nl));
      start = nl + 1;
    }
    rest = text.slice(start);
  }
  rest += decoder.decode();
  if (rest.length) take(rest.replace(/\r$/, ''));
  if (rName.n === 0) throw new Error(`The names file has no records laid out STATE,SEX,YEAR,NAME,COUNT: ${desc.name}`);

  // States A-Z.
  const order = stateList.map((_, i) => i).sort((a, b) => (stateList[a] < stateList[b] ? -1 : stateList[a] > stateList[b] ? 1 : 0));
  const newState = new Int32Array(stateList.length);
  order.forEach((old, i) => { newState[old] = i; });
  const states = order.map((i) => stateList[i]);
  const numYears = maxYear - minYear + 1;
  const groupOf = (state, sex, year) => (state * 2 + sex) * numYears + (year - minYear);
  // Count each group, then put each record in its group.
  const groups = states.length * 2 * numYears, n = rName.n;
  const start = new Int32Array(groups + 1), g = new Int32Array(n);
  for (let r = 0; r < n; r++) {
    const sv = rState.a[r];
    g[r] = groupOf(newState[sv >> 1], sv & 1, rYear.a[r]);
    start[g[r] + 1]++;
  }
  for (let i = 1; i <= groups; i++) start[i] += start[i - 1];
  const nextAt = start.slice(), recName = new Int32Array(n), recCount = new Int32Array(n);
  for (let r = 0; r < n; r++) {
    const at = nextAt[g[r]]++;
    recName[at] = rName.a[r];
    recCount[at] = rCount.a[r];
  }
  const groupTotal = new Float64Array(groups);
  for (let k = 0; k < groups; k++) {
    let t = 0;
    for (let r = start[k]; r < start[k + 1]; r++) t += recCount[r];
    groupTotal[k] = t;
  }
  idx = {
    source: `${desc.name}|${desc.size}|${desc.lastModified || ''}`, firstYear: minYear, lastYear: maxYear, numYears, states, names: nameList,
    nameIds: ids, groupStart: start, groupTotal, recName, recCount, linesSkipped: skipped, ms: Math.round(performance.now() - t0),
  };
  return summary();
}

function summary() {
  return { firstYear: idx.firstYear, lastYear: idx.lastYear, states: idx.states, numNames: idx.names.length, numRecords: idx.recName.length, linesSkipped: idx.linesSkipped, ms: idx.ms };
}

/** The names typed (case ignored): their numbers and spellings in the file, and those not in it. */
function lookup(names) {
  const ids = [], unknown = [];
  for (const t of names) {
    const id = idx.nameIds.get(t.trim().toUpperCase());
    if (id === undefined) unknown.push(t);
    else if (!ids.includes(id)) ids.push(id);
  }
  return { ids, spelled: ids.map((i) => idx.names[i]), unknown };
}

function groupOf(state, sex, year) { return (state * 2 + sex) * idx.numYears + (year - idx.firstYear); }

/**
 * The names (added together as if they were one name) in a state (or ALL_STATES), for a sex and the years y0 to y1:
 * {count, total, rank}.  The rank is among all the names of that sex there, by their babies over
 * those years (1 = the most popular; equal counts share a rank; 0 when count is 0).
 */
function stat(ids, state, sex, y0, y1, sums) {
  const result = { count: 0, total: 0, rank: 0 };
  if (state < 0 && state !== ALL_STATES) return result;
  const a = Math.max(y0, idx.firstYear), b = Math.min(y1, idx.lastYear);
  if (a > b) return result;
  const { groupStart: gs, recName: rn, recCount: rc } = idx;
  if (a === b && state >= 0) {                                          // One year: the group's own counts.
    const g = groupOf(state, sex, a);
    result.total = idx.groupTotal[g];
    for (let r = gs[g]; r < gs[g + 1]; r++) if (ids.includes(rn[r])) result.count += rc[r];
    if (result.count === 0) return result;
    result.rank = 1;
    for (let r = gs[g]; r < gs[g + 1]; r++) if (rc[r] > result.count && !ids.includes(rn[r])) result.rank++;
    return result;
  }
  sums.fill(0);                                           // Several years or states: add up every name first.
  for (let s = Math.max(0, state); s <= (state < 0 ? idx.states.length - 1 : state); s++) {
    for (let y = a; y <= b; y++) {
      const g = groupOf(s, sex, y);
      result.total += idx.groupTotal[g];
      for (let r = gs[g]; r < gs[g + 1]; r++) sums[rn[r]] += rc[r];
    }
  }
  for (const id of ids) { result.count += sums[id]; sums[id] = 0; }
  if (result.count === 0) return result;
  result.rank = 1;
  for (let i = 0; i < sums.length; i++) if (sums[i] > result.count) result.rank++;
  return result;
}

function allStates(ids, sex, y0, y1) {
  const sums = new Float64Array(idx.names.length);
  return idx.states.map((_, s) => stat(ids, s, sex, y0, y1, sums));
}

function anyState(ids, sex, y0, y1) {
  const sums = new Float64Array(idx.names.length);
  return idx.states.some((_, s) => stat(ids, s, sex, y0, y1, sums).count > 0);
}

/** One figure for each year of the file, for the trend chart. */
function byYear(ids, state, sex) {
  const out = [], sums = state < 0 ? new Float64Array(idx.names.length) : null;
  for (let y = idx.firstYear; y <= idx.lastYear; y++) out.push(stat(ids, state, sex, y, y, sums));
  return out;
}

/** The Least and Most popular lists: every name with its babies in a state (-1: all of them) over the years
 *  y0 to y1, the most (or the fewest) first and equal counts A-Z; or by name
 *  (sort 1: A-Z, -1: Z-A): {names, counts}. */
function nameTotals(state, sex, y0, y1, most, sort) {
  const sums = new Float64Array(idx.names.length);
  for (let s = state < 0 ? 0 : state; s <= (state < 0 ? idx.states.length - 1 : state); s++) {
    for (let y = Math.max(y0, idx.firstYear); y <= Math.min(y1, idx.lastYear); y++) {
      const g = groupOf(s, sex, y);
      for (let r = idx.groupStart[g]; r < idx.groupStart[g + 1]; r++) sums[idx.recName[r]] += idx.recCount[r];
    }
  }
  if (!idx.keys) idx.keys = idx.names.map((t) => t.toUpperCase());        // For the A-Z order.
  const keys = idx.keys, found = [];
  for (let i = 0; i < sums.length; i++) if (sums[i] > 0) found.push(i);
  const byName = (a, b) => (keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : 0);
  if (sort) found.sort((a, b) => sort * byName(a, b));
  else found.sort((a, b) => (most ? sums[b] - sums[a] : sums[a] - sums[b]) || byName(a, b));
  return { names: found.map((i) => idx.names[i]), counts: found.map((i) => sums[i]) };
}
