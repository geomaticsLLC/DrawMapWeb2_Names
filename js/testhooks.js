// testhooks.js - test mode, used only when the page is opened from this computer's own test
// server (http://localhost:<port>/?testdata, see tools/devserver.ps1).  It opens the test server's
// data folder and offers window.drawmapTest for automated checks; every check reports counts
// and timings only, never the contents of the files.

import { HttpFolder, folderFromFileList } from './sources.js?v=11';
import { utmToLatLon, latLonToUtm, geodeticDistance } from './geo.js?v=11';

export function install(app) {
  const t = {
    status: 'opening',
    error: '',
    /** Load summary: per-layer counts and the extent (numbers only). */
    summary() {
      const s = app.getState();
      if (!s.data) return { status: t.status, error: t.error, statusText: document.getElementById('statusText').textContent.length };
      return {
        status: t.status,
        elapsedMs: Math.round(s.data.elapsedMs),
        searchBox: s.data.searchBox,
        layers: s.data.layers.map((l, k) => ({
          layer: s.cfg.layers[k].name, isLine: l.isLine, shapeType: l.shapeType, recordsRead: l.recordsRead,
          features: l.featureCount, vertices: l.vertexCount, symbol: l.symbolType, utmZone: l.utmZone, hasDbf: l.hasDbf,
        })),
        canvas: [s.W, s.H, s.dpr], zoom: s.zoomFactor, imageReady: !!s.mapImageView, renderBusy: s.renderBusy,
      };
    },
    /** The desktop /rendertest: a 1600 x 1000 map at zoom 1, 4, 16 and 64 (best of 3). */
    async renderTest() {
      const s = app.getState();
      const box = s.data.searchBox, width = 1600, height = 1000;
      const cosLat = Math.max(0.01, Math.cos((box.minY + box.maxY) / 2 * Math.PI / 180));
      const margin = 6 * 96 / 25.4;
      const views = [1, 4, 16, 64].map((zoom) => {
        const scale = Math.min((width - 2 * margin) / ((box.maxX - box.minX) * cosLat), (height - 2 * margin) / (box.maxY - box.minY)) * zoom;
        const cLon = (box.minX + box.maxX) / 2, cLat = (box.minY + box.maxY) / 2;
        const offX = width / 2 - (cLon - box.minX) * cosLat * scale, offY = height / 2 - (box.maxY - cLat) * scale;
        const kx = cosLat * scale;
        return { zoom, view: { kx, ky: scale, ox: offX - box.minX * kx, oy: offY + box.maxY * scale, width, height, dpr: 1 } };
      });
      const symbols = s.cfg.layers.map((lc, k) => ({
        sizePx: Math.max(s.data.layers[k].isLine ? 1 : 2, lc.symbolSizeMm * 96 / 25.4), color: lc.color,
      }));
      return (await app.request('renderTest', { views, symbols, background: s.cfg.background })).results;
    },
    /** Which layer's MapTip wins on an nx x ny grid over the map image drawn last (see mapTipGrid in worker.js):
     *  {won: per layer, none, ms}, counts only.  Only drawn layers with MAPTIP take part; the reach is 4 pixels. */
    async mapTipGrid(nx = 40, ny = 25) {
      const s = app.getState();
      const halves = s.cfg.layers.map((lc, k) => Math.max(s.data.layers[k].isLine ? 1 : 2, lc.symbolSizeMm * 96 / 25.4) / 2);
      const hidden = s.cfg.layers.map((lc, k) => lc.mapTipFields.length === 0 || s.symbols[k].hidden);
      const r = await app.request('mapTipGrid', { nx, ny, halves, hidden, tolPx: 4 * s.dpr });
      return { won: Object.fromEntries(s.cfg.layers.map((lc, k) => [lc.name, r.won[k]])), none: r.none, ms: r.ms };
    },
    /** ID lookups for features spread through every layer (see idTest in worker.js). */
    async idTest(samples = 200) {
      const s = app.getState();
      const halves = s.cfg.layers.map((lc, k) => Math.max(s.data.layers[k].isLine ? 1 : 2, lc.symbolSizeMm * 96 / 25.4) / 2);
      return (await app.request('idTest', { samples, halves })).results;
    },
    /**
     * ID with layers turned off in the legend: the same 'nearest' request the ID click sends, at a
     * grid of screen points on a 1600 x 1000 map at the given zoom, once with every layer on, once
     * with each layer off in turn, with only one layer on, and with all off.  Counts only.
     */
    async idHiddenTest(zoom = 8, onlyLayer = 0) {
      const s = app.getState();
      const n = s.cfg.layers.length, box = s.data.searchBox, width = 1600, height = 1000;
      const cosLat = Math.max(0.01, Math.cos((box.minY + box.maxY) / 2 * Math.PI / 180));
      const scale = Math.min(width / ((box.maxX - box.minX) * cosLat), height / (box.maxY - box.minY)) * zoom;
      const cLon = (box.minX + box.maxX) / 2, cLat = (box.minY + box.maxY) / 2, kx = cosLat * scale;
      const view = { kx, ky: scale, ox: width / 2 - cLon * kx, oy: height / 2 + cLat * scale, width, height, dpr: 1 };
      const halves = s.cfg.layers.map((lc, k) => Math.max(s.data.layers[k].isLine ? 1 : 2, lc.symbolSizeMm * 96 / 25.4) / 2);
      const preferPx = 25 * 0.3048 / (111320 * cosLat / kx);       // As the ID click: a point within 25 ft wins.
      const pts = [];
      for (let gy = 0; gy < 30; gy++) for (let gx = 0; gx < 50; gx++) pts.push([16 + gx * 32, 16 + gy * 33]);
      const run = async (hidden) => {
        const c = new Array(n + 1).fill(0);
        for (const [x, y] of pts) {
          const r = (await app.request('nearest', { view, x, y, halves, preferPx, hidden })).result;
          c[r ? r.layerIndex : n]++;
        }
        return c;
      };
      const out = { clicks: pts.length, allOn: await run(new Array(n).fill(false)), eachOff: [] };
      let pass = true;
      for (let k = 0; k < n; k++) {
        const hidden = new Array(n).fill(false); hidden[k] = true;
        const c = await run(hidden);
        out.eachOff.push({ layer: k + 1, foundFromHiddenLayer: c[k], counts: c });
        if (c[k] !== 0) pass = false;
      }
      const only = await run(s.cfg.layers.map((_, k) => k !== onlyLayer));
      out.onlyOneOn = { layer: onlyLayer + 1, counts: only };
      if (only.some((v, k) => k < n && k !== onlyLayer && v > 0)) pass = false;
      const none = await run(new Array(n).fill(true));
      out.allOff = none;
      if (none[n] !== pts.length) pass = false;
      out.pass = pass;
      return out;
    },
    /** Compare geo.js with reference values: lines "U,zone,E,N,lat,lon" and "D,lat1,lon1,lat2,lon2,meters". */
    geoCheck(refText) {
      let maxLatLonDiff = 0, maxRoundTripM = 0, maxDistDiffM = 0, n = 0, d = 0;
      for (const line of refText.trim().split(/\r?\n/)) {
        const f = line.split(',');
        if (f[0] === 'U') {
          const [zone, e, nn, lat, lon] = f.slice(1).map(Number);
          const [lon2, lat2] = utmToLatLon(e, nn, zone);
          maxLatLonDiff = Math.max(maxLatLonDiff, Math.abs(lat2 - lat), Math.abs(lon2 - lon));
          const [e3, n3] = latLonToUtm(lat2, lon2, zone);
          maxRoundTripM = Math.max(maxRoundTripM, Math.hypot(e3 - e, n3 - nn));
          n++;
        } else if (f[0] === 'D') {
          const [a, b, c, e, m] = f.slice(1).map(Number);
          maxDistDiffM = Math.max(maxDistDiffM, Math.abs(geodeticDistance(a, b, c, e) - m));
          d++;
        }
      }
      return { utmPoints: n, maxLatLonDiffDeg: maxLatLonDiff, maxLatLonDiffMeters: maxLatLonDiff * 111320,
        maxRoundTripMeters: maxRoundTripM, distances: d, maxDistDiffMeters: maxDistDiffM };
    },
    /** Labels: placed in n views at the layer's LABEL_SCALE (counts only; see labelTest in worker.js). */
    async labelTest(n = 300) {
      const s = app.getState();
      const layerIndex = s.cfg.layers.findIndex((lc) => lc.labelFields.length > 0);
      if (layerIndex < 0) return { error: 'No layer has LABEL_FIELDS.' };
      const fields = s.cfg.layers[layerIndex].labelFields;
      // The same texts from the .DBF file and from the names file (hashes only).
      const fromDbf = await app.request('labelBuild', { layerIndex, fields, ignoreFile: true });
      const hashDbf = await app.request('labelHash', { layerIndex });
      const built = await app.request('labelBuild', { layerIndex, fields });
      const hashUsed = await app.request('labelHash', { layerIndex });
      const r = (await app.request('labelTest', { layerIndex, n, scale: s.cfg.layers[layerIndex].labelScale })).result;
      const sameTexts = hashDbf.hash === hashUsed.hash && hashDbf.withText === hashUsed.withText;
      return { features: built.features, withText: built.withText, source: built.source, bytes: built.bytes, readMs: Math.round(built.ms),
        dbfReadMs: Math.round(fromDbf.ms), sameTextsAsDbf: sameTexts, ...r, pass: r.pass && sameTexts };
    },
    /**
     * Labels: the worker draws a 1600 x 1000 view centered on lon, lat at ftPerInch, and the
     * pixels are counted: black, blue-tinted and orange-tinted (color fringes on the letters).
     * Counts only.
     */
    async labelColors(lon, lat, ftPerInch = 400) {
      const s = app.getState(), W = 1600, H = 1000, dpi = 96 * s.dpr;
      const ky = 111320 / ((ftPerInch * 0.3048) / dpi), kx = ky * Math.cos((lat * Math.PI) / 180);
      const view = { kx, ky, ox: W / 2 - lon * kx, oy: H / 2 + lat * ky, width: W, height: H, dpr: s.dpr, vis: 'test', labels: -1 };
      const bg = [255, 255, 220];
      // Only the labeled layer, so other layers' colors are not counted.
      const k = s.cfg.layers.findIndex((lc) => lc.labelFields.length > 0);
      const symbols = s.symbols.map((sym, j) => (j === k ? sym : { ...sym, hidden: true }));
      const res = await app.request('render', { view, symbols, background: bg });
      const c = new OffscreenCanvas(W, H), ctx = c.getContext('2d');
      ctx.drawImage(res.bitmap, 0, 0);
      res.bitmap.close();
      const d = ctx.getImageData(0, 0, W, H).data;
      let black = 0, blue = 0, orange = 0;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        if (r < 20 && g < 20 && b < 20) black++;
        if (b > r + 60 && b > g + 60 && r + g + b < 400) blue++;
        if (r > b + 80 && g > b + 20 && r - g < 90) orange++;
      }
      return { black, blue, orange };
    },
    /** Screen position (CSS pixels on the canvas) of a {lat, lon} point, for test clicks. */
    screenPoint(p) {
      const s = app.getState(), q = s.toScreen(p.lon, p.lat);
      return { x: q.x / s.dpr, y: q.y / s.dpr };
    },
    utmToLatLon(e, n, zone) { const [lon, lat] = utmToLatLon(e, n, zone); return { lat, lon }; },
    setView: app.setView,
    getState: app.getState,
    namesRequest: app.namesRequest,
    /** Open File objects the way a folder chosen in the browser is opened (tests that path). */
    async openFiles(names) {
      const files = [];
      for (const n of names) files.push(new File([await (await fetch('/testdata/' + n)).blob()], n));
      t.status = 'opening';
      await app.openFolder(folderFromFileList(files));
      t.status = 'done';
    },
  };
  window.drawmapTest = t;
  const params = new URLSearchParams(location.search);
  const sub = params.get('testdata');
  const base = '/testdata/' + (sub ? sub.replace(/^\/+|\/+$/g, '') + '/' : '');
  app.openFolder(new HttpFolder(base, sub || 'testdata')).then(
    () => { t.status = 'done'; },
    (err) => { t.status = 'error'; t.error = String(err && err.message || err); });
}
