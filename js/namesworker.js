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

import { keptFetch } from './keep.js?v=17';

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
    else if (m.type === 'totals') self.postMessage({ type: 'totals', id: m.id, ...nameTotals(m.state, m.sex, m.y0, m.y1, m.most, m.sort || 0, m.part) });
    else if (m.type === 'moves') self.postMessage({ type: 'moves', id: m.id, ...nameMoves(m.state, m.sex, m.y0, m.y1, m.rising, m.sort || 0) });
    else if (m.type === 'news') self.postMessage({ type: 'news', id: m.id, ...nameNews(m.state, m.sex, m.y0, m.y1, m.isNew, m.sort || 0) });
    else if (m.type === 'tops') self.postMessage({ type: 'tops', id: m.id, ...topNames(m.sex) });
    else if (m.type === 'yearTops') self.postMessage({ type: 'yearTops', id: m.id, names: yearTops(m.state, m.sex) });
    else if (m.type === 'leaders') self.postMessage({ type: 'leaders', id: m.id, leaders: leaders(m.state, m.sex, m.year, m.most) });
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

/**
 * The index from the compact copy of the names file, <names file>.namesz (DrawMapWeb_Names2\tools\make-names-packed.ps1
 * writes it and says how it is laid out).  null when it cannot be used (made from another names file, or damaged): the names file is read then.
 */
async function loadPacked(desc, t0) {
  if (typeof DecompressionStream !== 'function') return null;
  const pack = desc.pack, packSize = pack.kind === 'file' ? pack.file.size : pack.size;
  let b;
  try {
    const body = pack.kind === 'file' ? pack.file.stream() : (await keptFetch(pack)).body;
    let got = 0, reported = -1;
    const counted = new TransformStream({
      transform(chunk, ctrl) {
        got += chunk.length;
        const percent = Math.min(100, Math.floor(100 * got / Math.max(1, packSize)));
        if (percent > reported) { reported = percent; self.postMessage({ type: 'progress', percent }); }
        ctrl.enqueue(chunk);
      },
    });
    b = new Uint8Array(await new Response(body.pipeThrough(counted).pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  } catch (err) {
    console.warn(`The compact names file could not be read (${err.message}); reading the names file.`);
    return null;
  }
  const v = new DataView(b.buffer), size = desc.kind === 'file' ? desc.file.size : desc.size;
  if (b.length < 44 || String.fromCharCode(...b.subarray(0, 8)) !== 'DMNAMES1' || v.getFloat64(8, true) !== size) return null;
  const [firstYear, numYears, numStates, numNames, n, linesSkipped, nameBytes] = [16, 20, 24, 28, 32, 36, 40].map((p) => v.getInt32(p, true));
  const utf8 = new TextDecoder('utf-8'), groups = numStates * 2 * numYears;
  let at = 44 + numStates * 2;
  const states = Array.from({ length: numStates }, (_, i) => String.fromCharCode(b[44 + 2 * i], b[45 + 2 * i]));
  const names = utf8.decode(b.subarray(at, at + nameBytes)).split('\n');
  at += nameBytes;
  if (names.length !== numNames || n > b.length) return null;
  const next = () => {
    let x = b[at++];
    if (x < 128) return x;
    x &= 127;
    for (let shift = 7; ; shift += 7) {
      const c = b[at++];
      if (c === undefined) return 0;      // The end of the data: checked below.
      x |= (c & 127) << shift;
      if (c < 128) return x;
    }
  };
  const groupStart = new Int32Array(groups + 1), groupTotal = new Float64Array(groups), recName = new Int32Array(n), recCount = new Int32Array(n);
  for (let g = 0; g < groups; g++) groupStart[g + 1] = groupStart[g] + next();
  if (groupStart[groups] !== n) return null;
  for (let g = 0; g < groups; g++) {
    let id = 0;
    for (let r = groupStart[g]; r < groupStart[g + 1]; r++) { id += next(); recName[r] = id; }
    if (id >= numNames) return null;
  }
  for (let g = 0; g < groups; g++) {
    let total = 0;
    for (let r = groupStart[g]; r < groupStart[g + 1]; r++) { recCount[r] = next(); total += recCount[r]; }
    groupTotal[g] = total;
  }
  if (at !== b.length) return null;
  return {
    source: `${desc.name}|${desc.size}|${desc.lastModified || ''}`, firstYear, lastYear: firstYear + numYears - 1, numYears, states, names,
    nameIds: new Map(names.map((t, i) => [t.toUpperCase(), i])), groupStart, groupTotal, recName, recCount, linesSkipped, ms: Math.round(performance.now() - t0),
  };
}

/** Read the names file (or its compact copy) and group its records by state, sex and year. */
async function load(desc) {
  if (idx && idx.source === `${desc.name}|${desc.size}|${desc.lastModified || ''}`) return summary();
  idx = null;
  const t0 = performance.now();
  if (desc.pack) {
    idx = await loadPacked(desc, t0);
    if (idx) return summary();
  }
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

/** The names typed (case ignored): their numbers, how they are spelled in the file, and those not in it.  Mar* is every name that
 *  starts with Mar, *lyn every name that ends with lyn, and Mar*n one that does both; it is spelled as typed. */
function lookup(names) {
  const ids = new Set(), spelled = [], unknown = [];
  for (const t of names) {
    const part = t.split('*').map((s) => s.trim());
    if (part.length === 2 && part.join('')) {
      const start = part[0].toUpperCase(), end = part[1].toUpperCase();
      let any = false;
      for (let i = 0; i < idx.names.length; i++) if (hasParts(i, start, end)) { ids.add(i); any = true; }
      const title = capital(part[0]) + '*' + part[1].toLowerCase();
      if (!any) unknown.push(t);
      else if (!spelled.includes(title)) spelled.push(title);
      continue;
    }
    const id = idx.nameIds.get(t.trim().toUpperCase());
    if (id === undefined) { unknown.push(t); continue; }
    ids.add(id);
    if (!spelled.includes(idx.names[id])) spelled.push(idx.names[id]);
  }
  return { ids: [...ids], spelled, unknown };
}

function capital(s) { return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); }

/** The names in capital letters. */
function nameKeys() { return idx.keys || (idx.keys = idx.names.map((t) => t.toUpperCase())); }

/** Does name i start with start and end with end (capital letters; '': any)? */
function hasParts(i, start, end) { const k = nameKeys()[i]; return k.startsWith(start) && k.endsWith(end); }

/** For each name of the file, 1 if it is one of ids (kept for the next call with the same ids). */
let chosenIds = null, chosenFlags = null;
function flagsOf(ids) {
  if (chosenIds !== ids) {
    chosenFlags = new Uint8Array(idx.names.length);
    for (const i of ids) chosenFlags[i] = 1;
    chosenIds = ids;
  }
  return chosenFlags;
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
    const chosen = flagsOf(ids);
    const g = groupOf(state, sex, a);
    result.total = idx.groupTotal[g];
    for (let r = gs[g]; r < gs[g + 1]; r++) if (chosen[rn[r]]) result.count += rc[r];
    if (result.count === 0) return result;
    result.rank = 1;
    for (let r = gs[g]; r < gs[g + 1]; r++) if (rc[r] > result.count && !chosen[rn[r]]) result.rank++;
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
 *  (sort 1: A-Z, -1: Z-A): {names, counts, total}.  part {start, end}: only the names that start and end so (Starts / Ends with);
 *  total is the babies of every name. */
function nameTotals(state, sex, y0, y1, most, sort, part) {
  const sums = new Float64Array(idx.names.length);
  for (let s = state < 0 ? 0 : state; s <= (state < 0 ? idx.states.length - 1 : state); s++) {
    for (let y = Math.max(y0, idx.firstYear); y <= Math.min(y1, idx.lastYear); y++) {
      const g = groupOf(s, sex, y);
      for (let r = idx.groupStart[g]; r < idx.groupStart[g + 1]; r++) sums[idx.recName[r]] += idx.recCount[r];
    }
  }
  const found = [], start = part ? part.start.toUpperCase() : '', end = part ? part.end.toUpperCase() : '';
  let total = 0;
  for (let i = 0; i < sums.length; i++) {
    total += sums[i];
    if (sums[i] > 0 && (!part || hasParts(i, start, end))) found.push(i);
  }
  if (sort) found.sort((a, b) => sort * byName(a, b));
  else found.sort((a, b) => (most ? sums[b] - sums[a] : sums[a] - sums[b]) || byName(a, b));
  return { names: found.map((i) => idx.names[i]), counts: found.map((i) => sums[i]), total };
}

/** The New / Vanished list: the names that are in the file for a state (-1: any of them) and sex for the first time (isNew), or for the last time,
 *  in a year from y0 to y1.  Names already there in the file's first year are not new, and names still there in its last year have not
 *  vanished.  The most babies in all the years of the file first (sort 2: the fewest; 1: A-Z; -1: Z-A): {names, years, counts}. */
function nameNews(state, sex, y0, y1, isNew, sort) {
  const n = idx.names.length, year = new Int32Array(n), sums = new Float64Array(n);
  for (let s = state < 0 ? 0 : state; s <= (state < 0 ? idx.states.length - 1 : state); s++) {
    for (let y = idx.firstYear; y <= idx.lastYear; y++) {
      const g = groupOf(s, sex, y);
      for (let r = idx.groupStart[g]; r < idx.groupStart[g + 1]; r++) {
        const i = idx.recName[r];
        sums[i] += idx.recCount[r];
        if (year[i] === 0 || (isNew ? y < year[i] : y > year[i])) year[i] = y;
      }
    }
  }
  const found = [], notYear = isNew ? idx.firstYear : idx.lastYear;
  for (let i = 0; i < n; i++) if (sums[i] > 0 && year[i] >= y0 && year[i] <= y1 && year[i] !== notYear) found.push(i);
  if (Math.abs(sort) === 1) found.sort((a, b) => sort * byName(a, b));
  else found.sort((a, b) => (sort === 2 ? sums[a] - sums[b] : sums[b] - sums[a]) || byName(a, b));
  return { names: found.map((i) => idx.names[i]), years: found.map((i) => year[i]), counts: found.map((i) => sums[i]) };
}

/** The A-Z order of two names of the file (case ignored). */
function byName(a, b) {
  const keys = nameKeys(), p = keys[a], q = keys[b];
  return p < q ? -1 : p > q ? 1 : 0;
}

/** The Rising / Falling list: the names whose babies per 10,000 of that sex in a state (-1: all of them) went up
 *  (rising) or down from the year y0 to the year y1, the biggest change first (sort 2: the smallest; 1: A-Z; -1: Z-A):
 *  {names, from, to, changes}.  from and to are the babies in the two years (0: fewer than 5, not in the file, and counted as none). */
function nameMoves(state, sex, y0, y1, rising, sort) {
  const ofYear = (y) => {
    const sums = new Float64Array(idx.names.length);
    let total = 0;
    if (y < idx.firstYear || y > idx.lastYear) return { sums, total };
    for (let s = state < 0 ? 0 : state; s <= (state < 0 ? idx.states.length - 1 : state); s++) {
      const g = groupOf(s, sex, y);
      total += idx.groupTotal[g];
      for (let r = idx.groupStart[g]; r < idx.groupStart[g + 1]; r++) sums[idx.recName[r]] += idx.recCount[r];
    }
    return { sums, total };
  };
  const a = ofYear(y0), b = ofYear(y1), found = [], change = new Float64Array(idx.names.length);
  if (a.total > 0 && b.total > 0) {
    for (let i = 0; i < change.length; i++) {
      change[i] = b.sums[i] * 10000 / b.total - a.sums[i] * 10000 / a.total;
      if (rising ? change[i] > 0 : change[i] < 0) found.push(i);
    }
  }
  if (Math.abs(sort) === 1) found.sort((p, q) => sort * byName(p, q));
  else found.sort((p, q) => (sort === 2 ? 1 : -1) * (Math.abs(change[p]) - Math.abs(change[q])) || byName(p, q));
  return { names: found.map((i) => idx.names[i]), from: found.map((i) => a.sums[i]), to: found.map((i) => b.sums[i]), changes: found.map((i) => change[i]) };
}

const TOP_COLORS = 8;                // How many names have a color of their own on the Top name by state map.

/** Top name by state: per year and state (place year * states + state) the most popular name of a sex, as its place in names
 *  (-1: no data; equal counts: the first A-Z), and its color 0 to TOP_COLORS - 1 (TOP_COLORS: gray, a name that is
 *  first in fewer states than those with a color).  A name keeps its color from year to year; a new one takes the color
 *  not used for the longest time. */
function topNames(sex) {
  const { firstYear, numYears, groupStart: gs, recName: rn, recCount: rc } = idx, states = idx.states.length;
  const top = new Int32Array(numYears * states).fill(-1), color = new Int8Array(numYears * states).fill(-1);
  const names = [], placeOf = new Map(), nameOfColor = new Array(TOP_COLORS).fill(-1), lastUsed = new Array(TOP_COLORS).fill(-1);
  for (let y = 0; y < numYears; y++) {
    const wins = new Map();
    for (let s = 0; s < states; s++) {
      const g = groupOf(s, sex, firstYear + y);
      let best = -1, count = 0;
      for (let r = gs[g]; r < gs[g + 1]; r++) {
        if (rc[r] > count || (rc[r] === count && byName(rn[r], best) < 0)) { best = rn[r]; count = rc[r]; }
      }
      if (best < 0) continue;
      if (!placeOf.has(best)) { placeOf.set(best, names.length); names.push(idx.names[best]); }
      top[y * states + s] = best;
      wins.set(best, (wins.get(best) || 0) + 1);
    }
    const colored = [...wins.keys()].sort((a, b) => wins.get(b) - wins.get(a) || byName(a, b)).slice(0, TOP_COLORS), colorOf = new Map();
    for (const n of colored) { const c = nameOfColor.indexOf(n); if (c >= 0) { colorOf.set(n, c); lastUsed[c] = y; } }
    for (const n of colored) {
      if (colorOf.has(n)) continue;
      let c = -1;
      for (let i = 0; i < TOP_COLORS; i++) if (lastUsed[i] < y && (c < 0 || lastUsed[i] < lastUsed[c])) c = i;
      nameOfColor[c] = n;
      colorOf.set(n, c);
      lastUsed[c] = y;
    }
    for (let s = y * states; s < (y + 1) * states; s++) {
      if (top[s] < 0) continue;
      color[s] = colorOf.has(top[s]) ? colorOf.get(top[s]) : TOP_COLORS;
      top[s] = placeOf.get(top[s]);
    }
  }
  return { names, top, color };
}

/** The most popular names of a sex in a state in one year: [{name, count, rank}] (equal counts: A-Z, with the same rank). */
function leaders(state, sex, year, most) {
  const g = groupOf(state, sex, year), rows = [];
  for (let r = idx.groupStart[g]; r < idx.groupStart[g + 1]; r++) rows.push({ i: idx.recName[r], count: idx.recCount[r] });
  rows.sort((a, b) => b.count - a.count || byName(a.i, b.i));
  return rows.slice(0, most).map((r) => ({ name: idx.names[r.i], count: r.count, rank: 1 + rows.findIndex((o) => o.count === r.count) }));
}

/** For every year, the most popular name of a sex in a state, or in all the states added together (state -1).
 *  Equal counts: the first A-Z.  '' = no names that year. */
function yearTops(state, sex) {
  const { firstYear, numYears, groupStart: gs, recName: rn, recCount: rc } = idx, names = [];
  const sums = new Int32Array(idx.names.length), yearOfSum = new Int16Array(idx.names.length);
  for (let y = 0; y < numYears; y++) {
    let best = -1, count = 0;
    for (let s = Math.max(state, 0); s <= (state < 0 ? idx.states.length - 1 : state); s++) {
      const g = groupOf(s, sex, firstYear + y);
      for (let r = gs[g]; r < gs[g + 1]; r++) {
        const n = rn[r];
        if (yearOfSum[n] !== y + 1) { yearOfSum[n] = y + 1; sums[n] = 0; }
        sums[n] += rc[r];
        if (sums[n] > count || (sums[n] === count && byName(n, best) < 0)) { best = n; count = sums[n]; }
      }
    }
    names.push(best < 0 ? '' : idx.names[best]);
  }
  return names;
}
