// app.js - DrawMap Names2 in the browser: draws the Shape file layers named in DrawMap_Names2.cfg
// (LAYER1 on top), each with its own symbol, with the same tools as DrawMapPC_Names2, the simplified
// Windows DrawMap for first names.  Made from DrawMapWeb_Names.
//
// The map is a simple equirectangular view: longitude is scaled by cos(middle latitude) so one
// degree east and one degree north have about the same length on screen.  Zoom 1 shows the whole
// search box; each Zoom In doubles the scale.  The view center (centerLon, centerLat) is drawn at
// the center of the map.  All map drawing is in device pixels (CSS pixels x devicePixelRatio).
// The map image is drawn by a Web Worker (worker.js), OVERSCAN of the map size larger on every
// side, so dragging shows real map at the edges; the old image is shown moved/scaled meanwhile.

import { parseConfig, CONFIG_FILE_NAME, cssColor, inScaleRange } from './config.js?v=16';
import { pickFolder, folderFromFileList, storedFolder, canPickFolder, readText, findShapeFile, sampleFolder } from './sources.js?v=16';
import { geodeticDistance } from './geo.js?v=16';

const MARGIN_MM = 6;
const MAX_ZOOM = 2 ** 20;
const MIN_ZOOM = 2 ** -10;
const PAN_FRACTION = 0.25;          // Each pan click moves the view by this part of the map size.
const HIGHLIGHT_MS = 2000;
const OVERSCAN = 0.5;
const SCALEBAR_MAX_MM = 40;
const NORTH_ARROW_MM = 14;
const FEET_PER_MILE = 5280;
const ZOOM_PROMPT_1 = 'Window: left-click one corner of the window.  Esc or another tool ends Window.';
const ZOOM_PROMPT_2 = 'Window: right-click the opposite corner.  Esc or another tool ends Window.';
const DRAG_PROMPT = 'Drag: hold the left mouse button down and move the mouse to move the map.  Esc or another tool ends Drag.';
const ID_PROMPT = 'Click near a symbol, or inside a polygon (Esc or another tool ends ID)';

const $ = (id) => document.getElementById(id);
// The release number: the ?v=N this file was loaded with (tools/set-version.ps1 raises it); only for loading new files.  The V key shows PUBLISHED.
const APP_VERSION = new URL(import.meta.url).searchParams.get('v') || '?';
// When this release was published, YYYYMMDD:HH (written by tools/set-version.ps1): the version people see.
const PUBLISHED = '20261224:06';
const canvas = $('map');
const ctx = canvas.getContext('2d');
const ui = {
  full: $('btnFull'), zoomIn: $('btnZoomIn'), zoomOut: $('btnZoomOut'), zoomWindow: $('btnZoomWindow'), drag: $('btnDrag'),
  prev: $('btnPrev'), next: $('btnNext'),
  shortcuts: $('btnShortcuts'),
  id: $('btnId'), open: $('btnOpen'), zoomLabel: $('zoomLabel'),
  bookmarks: $('btnBookmarks'),
  tools: $('btnTools'), toolsMenu: $('toolsMenu'),
  pans: [...document.querySelectorAll('[data-pan]')],
  prompt: $('prompt'), start: $('startPanel'),
  firstName: $('btnName'), least: $('btnLeast'), most: $('btnMost'), moves: $('btnMoves'), top: $('btnTop'), compare: $('btnCompare'), birth: $('btnBirth'), part: $('btnPart'), news: $('btnNews'),
  status: $('statusText'), progress: $('progress'), coords: $('coordText'),
  rotate: $('btnRotate'), rotateDeg: $('rotateDeg'), rotateBox: $('rotateBox'),
};

// ---- Worker requests ----
const worker = new Worker(new URL('./worker.js?v=16', import.meta.url), { type: 'module' });
const pending = new Map();
let nextId = 1;
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'progress') { ui.progress.value = m.percent; return; }
  if (m.type === 'loaded') { settle('load', m, true); return; }
  if (m.type === 'layerLoaded') { laterLayerLoaded(m); return; }
  if (m.type === 'loadError') { settle('load', m, false); return; }
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.type.endsWith('Error')) p.reject(new Error(m.message));
  else p.resolve(m);
};
worker.onerror = (e) => console.error('Worker error', e.message);
function settle(key, m, ok) {
  const p = pending.get(key);
  if (!p) return;
  pending.delete(key);
  if (ok) p.resolve(m); else p.reject(new Error(m.message));
}
function request(type, payload, key) {
  const id = key || nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...payload, type, id });
  });
}

// ---- State ----
let cfg = null;             // Parsed configuration (with the files found for each layer).
let data = null;            // {searchBox, layers: [{isLine, featureCount, ...}], elapsedMs} once loaded.
let background = [255, 255, 255];
let zoomFactor = 1;
let centerLon = 0, centerLat = 0;
// <Prev / Next>: every view shown (zoom, window, wheel, pan, drag, Full Extent, Find) is kept;
// <Prev steps back through them and Next> forward again.  A new view after <Prev drops the
// views ahead of it, as a browser's Back/Forward do.
const MAX_VIEWS = 100;
let viewHistory = [], viewIndex = -1, navigating = false;
let cosLat = 1, mapScale = 0, offsetX = 0, offsetY = 0;     // screenX = offsetX + (lon - box.minX) * cosLat * mapScale
let dpr = 1, W = 0, H = 0;                                // Device pixel ratio and map size (device pixels).
// Rotate: the map is turned this many degrees clockwise about the middle of the map (0 = north up).
// Everything on the map is drawn north up (the "map frame") and then turned; clicks are turned back.
let rotation = 0;
let rotateMode = false;                // Rotate is on: a drag on the map turns it.
let rotating = null;                  // A rotate drag: {a0 (pointer angle at the start), r0 (rotation then)}.
let northArrowBox = null;             // The north arrow's box on the screen: a click puts north back up.

let mapImage = null, mapImageView = null;                 // ImageBitmap and the view it was drawn for.
let renderBusy = false, renderingView = null, failedView = null;

let idMode = false, idBusy = false;
let dragMode = false;
let shapesVersion = 0;                                    // Raised when a layer read after the map was shown arrives.
let labelsVersion = 0;                                    // Raised when a layer's label texts arrive.
let nameVersion = 0;                                      // Raised when First Name shades the states again (or stops).
let loadStatus = '';                                      // Status bar text after loading.
let zoomWindowMode = false, zoomCornerSet = false, zoomCorner = null, zoomMouse = { x: 0, y: 0 };
let bookmarkKey = '';                 // localStorage key of the open data folder's bookmarks (see Bookmarks).
// Layers on and off: a check box in front of each legend row.  A click on the row turns its layer
// off (not drawn, not found by ID) or on again.  The choice is kept in this browser, like the
// bookmarks, for each data folder (by Shape file name), so it lasts from one visit to the next.
let layersKey = '';                   // localStorage key of the open data folder's layer settings.
// Last view: the map area on the screen is kept in this browser for each data folder (saved a
// moment after each change, and when the page is closed or hidden) and shown again at the next
// visit, if it overlaps the map frame.  Full Extent shows the whole frame.
let lastViewKey = '';
let lastViewSaved = '', lastViewTimer = 0;
let layerVisible = [];                // One per layer, LAYER1 first.
let legendRows = [];                  // Per layer, LAYER1 first: its legend rows on the canvas {x, y, w, h} (null: not shown; for clicks).
let legendFolded = (() => { try { return localStorage.getItem('drawmap.legendFolded') === '1'; } catch { return false; } })();   // Hide the legend: only its title row shows.
let legendFoldRects = [];              // Per layer: where its fold arrow is pressed {x, y, w, h}, or null (see foldLegendLayer).
let foldedLayers = {};                 // Layers folded to their name in the legend: {shape file name: true}.
let foldedKey = '';                    // localStorage key of the open data folder's folded layers.
let legendTitleRect = null;            // The legend's title row {x, y, w, h}: a click folds or opens the legend.
let legendClick = false;              // The mouse button went down on the legend.
let layerOrder = null;          // Drawing order, bottom first: cfg.drawOrder, or as dragged in the legend.
let layerOrderKey = '';         // localStorage key of the open data folder's layer order.
let legendDrag = null;          // While a legend row is held: { k, y0, active, slot }.
let highlight = null, highlightTimer = 0;
let dragging = false, dragStart = { x: 0, y: 0 }, dragOffset = { x: 0, y: 0 }, dragMoved = false, lastDragMoved = false;
let wheelDelta = 0;

// ======================================================================================
// Opening a folder and loading the layers
async function openFolder(folder) {
  let entries;
  try {
    entries = await folder.entries();
  } catch (err) {
    showMessage('DrawMap', 'The folder cannot be read: ' + err.message);
    return;
  }
  // The configuration file: any .cfg file, or a .txt file whose name starts with "DrawMap" (some
  // browsers do not show .cfg files to web pages).  DrawMap_Names2.cfg/.txt come first.
  const cfgs = entries.filter((e) => e.kind === 'file' && (/\.cfg$/i.test(e.name) || /^drawmap.*\.txt$/i.test(e.name)))
    .map((e) => e.name);
  const stem = CONFIG_FILE_NAME.replace(/\.cfg$/i, '').toLowerCase();
  let name = cfgs.find((n) => n.toLowerCase() === stem + '.cfg') || cfgs.find((n) => n.toLowerCase() === stem + '.txt');
  if (!name && cfgs.length === 1) name = cfgs[0];
  if (!name && cfgs.length > 1) name = await chooseConfig(cfgs);
  if (!name) {
    if (cfgs.length === 0) {
      // Say what the browser listed (counts and file types only), to tell a browser that hides
      // files apart from a wrong folder.
      const files = entries.filter((e) => e.kind === 'file');
      const types = new Map();
      for (const f of files) {
        const dot = f.name.lastIndexOf('.');
        const ext = dot > 0 ? f.name.substring(dot).toLowerCase() : '(none)';
        types.set(ext, (types.get(ext) || 0) + 1);
      }
      const typeList = [...types].sort((a, b) => a[0].localeCompare(b[0])).map(([e, n]) => `${e} ${n}`).join(', ');
      showMessage('DrawMap - configuration',
        `${CONFIG_FILE_NAME} was not found in the folder "${folder.name}".\n\n` +
        'Put the configuration file in the folder that holds the Shape files (or in a folder above them) and open that folder.  ' +
        'If it is there, rename it DrawMap_Names2.txt: some browsers do not show .cfg files to web pages.\n\n' +
        `The browser listed ${files.length} files and ${entries.length - files.length} folders there` +
        (typeList ? ` (file types: ${typeList})` : '') + `; read with: ${folder.mode || 'unknown'}; ` +
        `browser: ${browserName()}.`);
    }
    return;
  }

  setStatus(`Reading ${name}...`);
  const c = parseConfig(await readText(await folder.file(name)));
  const cache = new Map();
  for (const lc of c.layers) {
    const fileName = lc.shapePath.split(/[\\/]/).pop();
    lc.displayName = `${lc.name} (${fileName})`;
    if (!/\.shp$/i.test(lc.shapePath)) continue;
    const found = await findShapeFile(folder, lc.shapePath, cache);
    if (!found) {
      c.errors.push(`${lc.name} file not found: ${lc.shapePath} (looked for ${fileName} in the folder "${folder.name}" and its subfolders).`);
    } else {
      lc.files = found;
    }
  }
  // LAYERn_NAMES_FILE (First Name): found by name, like the layers.
  for (const lc of c.layers) {
    if (!lc.namesFile) continue;
    const s = await findShapeFile(folder, lc.namesFile, cache);
    if (!s) c.errors.push(`${lc.name}_NAMES_FILE was not found: ${lc.namesFile} (looked for ${lc.namesFile.split(/[\\/]/).pop()} in the folder "${folder.name}" and its subfolders).`);
    else lc.namesDesc = { ...s.shp, pack: s.namesz };        // pack: its compact copy, read instead when it is there.
  }
  if (c.errors.length > 0) {
    setStatus('Configuration problems - see message.');
    showMessage('DrawMap - configuration', `Problems in ${folder.name}/${name}:\n` + c.errors.map((s) => '  - ' + s).join('\n'));
    return;
  }
  document.title = 'DrawMap Names2';
  bookmarkKey = 'drawmap.bookmarks:' + folder.name;   // Each data folder keeps its own bookmarks.
  loadMarks();
  layersKey = 'drawmap.layers:' + folder.name;
  foldedKey = 'drawmap.legendLayers:' + folder.name;
  foldedLayers = readFoldedLayers();
  layerOrderKey = 'drawmap.layerOrder:' + folder.name;
  layerOrder = null;
  mapTipsKey = 'drawmap.maptips:' + folder.name;
  lastViewKey = 'drawmap.lastview:' + folder.name;
  await loadLayers(c);
}

async function loadLayers(c) {
  resetMap();
  cfg = c;
  background = c.background;
  ui.start.hidden = true;
  setStatus('Loading...');
  ui.progress.value = 0;
  ui.progress.hidden = false;
  invalidate();
  let res;
  try {
    res = await request('load', {
      searchBox: c.useWholeFiles ? null : c.searchBox,
      layers: c.layers.map((lc, k) => ({
        later: isLaterLayer(c, k),
        name: lc.name, displayName: lc.displayName, files: lc.files,
        symbolType: lc.symbolType, symbolTypeGiven: lc.symbolTypeGiven, fill: lc.fill,
        colorField: lc.colorField, colorRanges: lc.colorRanges, colorByValue: lc.colorByValue, indexEvery: lc.indexEvery, colorFieldKey: lc.colorFieldKey, highlight: lc.highlight,
      })),
    }, 'load');
  } catch (err) {
    ui.progress.hidden = true;
    setStatus('Error - see message.');
    showMessage('DrawMap', err.message);
    return;
  }
  ui.progress.hidden = true;
  // data.searchBox (used for the view from here on) is the map frame: the extent plus 10%.
  data = { ...res, extent: res.searchBox, searchBox: res.frameBox };
  data.layers.forEach((l, k) => { l.pending = isLaterLayer(c, k); });
  showLoadStatus();
  loadLayerVisibility();
  setupMapTips();                   // MapTips: the switches and Tools > MapTips.
  setupNames();                     // First Name (LAYERn_NAMES_FILE).
  showFullExtent();
  restoreLastView();
  loadLabels();
  askLaterLayers();
}

/** Ask for the next layer not read yet: those the map now shows first (checked, and zoomed in far enough), then the others, the smallest first.
 *  One at a time, so the map keeps answering, and none while the names file is being read: someone is waiting for that. */
function askLaterLayers() {
  if (!data || nameReading || data.layers.some((l) => l.pending && l.asked)) return;
  const size = (k) => { const f = cfg.layers[k].files.shpz || cfg.layers[k].files.shp; return f.file ? f.file.size : f.size; };
  const hidden = (k) => (isLayerVisible(k) && isLayerInScale(k) ? 0 : 1);
  const next = data.layers.map((_, k) => k).filter((k) => data.layers[k].pending).sort((a, b) => hidden(a) - hidden(b) || size(a) - size(b))[0];
  if (next === undefined) return;
  data.layers[next].asked = true;
  worker.postMessage({ type: 'readLater', layerIndex: next });
}

/** Layers read after the map is on the screen, so it comes up sooner: those drawn only when zoomed in (LAYERn_MAX_SCALE) and, when there is a
 *  names file, all but the states it shades: the names buttons need no more. */
function isLaterLayer(c, k) {
  const lc = c.layers[k], states = c.layers.find((x) => x.namesFile && x.namesDesc);
  if (c.useWholeFiles || lc.labelFields.length || lc.namesFile) return false;
  return lc.maxScale > 0 || (!!states && lc.shapePath.toLowerCase() !== states.shapePath.toLowerCase());
}

/** The layers' counts in the status bar. */
function showLoadStatus() {
  const box = data.extent;
  const counts = data.layers.map((l, k) =>
    `${cfg.layers[k].name}: ${l.failed ? 'not read' : l.pending ? 'loading...' : `${l.featureCount.toLocaleString()} ${l.isLine ? 'lines' : 'points'}`}`).join(';  ');
  loadStatus = `${counts}   Lat ${box.minY.toFixed(6)} to ${box.maxY.toFixed(6)}, Lon ${box.minX.toFixed(6)} to ${box.maxX.toFixed(6)}  ` +
    `(${(data.elapsedMs / 1000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s)` +
    (cfg.useWholeFiles ? '  - whole Shape files' : '');
  setStatus(loadStatus);
}

/** A layer read after the map was shown has arrived (or could not be read). */
function laterLayerLoaded(m) {
  if (!data) return;
  const shown = ui.status.textContent === loadStatus;     // Do not replace another message.
  if (m.message) {
    Object.assign(data.layers[m.layerIndex], { pending: false, failed: true });
    showMessage('DrawMap', m.message);
  } else {
    data.layers[m.layerIndex] = m.layer;
    shapesVersion++;
    invalidate();
  }
  const other = ui.status.textContent;
  showLoadStatus();
  if (!shown) setStatus(other);
  askLaterLayers();                     // The next one.
}

function resetMap() {
  resetNames();
  closeToolsMenu();
  closeToolWin();
  setIdMode(false);
  setZoomWindowMode(false);
  setDragMode(false);
  setRotateMode(false);
  rotation = 0;
  data = null;
  highlight = null;
  if (mapImage) mapImage.close();
  mapImage = null;
  mapImageView = null;
  failedView = null;
  viewHistory = [];
  viewIndex = -1;
  setZoom(1);
}

function browserName() {
  const ua = navigator.userAgent;
  const m = ua.match(/Edg\/[\d.]+/) || ua.match(/Firefox\/[\d.]+/) || ua.match(/Chrome\/[\d.]+/) || ua.match(/Version\/[\d.]+.*Safari/);
  return m ? m[0].replace('Edg/', 'Edge/') : 'unknown';
}

function chooseConfig(names) {
  const dlg = $('cfgDlg'), sel = $('cfgSelect');
  sel.innerHTML = '';
  for (const n of names) sel.add(new Option(n, n));
  sel.selectedIndex = 0;
  return new Promise((resolve) => {
    dlg.onclose = () => resolve(dlg.returnValue === 'ok' ? sel.value : null);
    sel.ondblclick = () => dlg.close('ok');
    dlg.returnValue = '';
    dlg.showModal();
  });
}

// ======================================================================================
// View
function showFullExtent() {
  if (!data) return;
  const box = data.searchBox;
  centerLon = (box.minX + box.maxX) / 2;
  centerLat = (box.minY + box.maxY) / 2;
  setZoom(1);
}

function pan(dx, dy) {
  if (!data || mapScale <= 0) return;
  const f = unturn(dx * PAN_FRACTION * W, -dy * PAN_FRACTION * H);   // The screen direction, in the map frame.
  centerLon += f.x / (cosLat * mapScale);
  centerLat -= f.y / mapScale;
  recordView();
  invalidate();
}

/** Add the current view to the <Prev/Next> list (unless it is the view already there). */
function recordView() {
  if (!data || navigating) return;
  const cur = viewHistory[viewIndex];
  if (cur && cur.zoom === zoomFactor && cur.lon === centerLon && cur.lat === centerLat) return;
  viewHistory.splice(viewIndex + 1);
  viewHistory.push({ zoom: zoomFactor, lon: centerLon, lat: centerLat });
  if (viewHistory.length > MAX_VIEWS) viewHistory.shift();
  viewIndex = viewHistory.length - 1;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  ui.prev.disabled = !(data && viewIndex > 0);
  ui.next.disabled = !(data && viewIndex < viewHistory.length - 1);
}

/** <Prev (step -1) or Next> (step +1). */
function stepView(step) {
  const i = viewIndex + step;
  if (!data || i < 0 || i >= viewHistory.length) return;
  viewIndex = i;
  const v = viewHistory[i];
  centerLon = v.lon;
  centerLat = v.lat;
  navigating = true;
  setZoom(v.zoom);
  navigating = false;
}

function setZoom(z) {
  zoomFactor = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
  const loaded = !!data;
  ui.zoomIn.disabled = !(loaded && zoomFactor < MAX_ZOOM);
  ui.zoomOut.disabled = !(loaded && zoomFactor > MIN_ZOOM);
  for (const b of [ui.shortcuts, ui.full, ui.zoomWindow, ui.drag, ui.id, ui.tools, ui.bookmarks, ...ui.pans]) b.disabled = !loaded;
  for (const b of [ui.firstName, ui.least, ui.most, ui.moves, ui.top, ui.compare, ui.birth, ui.part, ui.news]) b.disabled = !loaded || nameLayer < 0;   // They need LAYERn_NAMES_FILE.
  recordView();
  updateHistoryButtons();
  if (loaded) computeTransform(W, H);
  ui.zoomLabel.textContent = loaded ? zoomText() : '';
  invalidate();
}

/** The scale box text, for example 1" = 50 ft, or 1" = 2.5 mi above 5,280 ft: the ground distance to one inch of screen,
 *  measured like LABEL_SCALE, MIN_SCALE and MAX_SCALE. Needs mapScale for the current view. */
function zoomText() {
  const fpi = currentFeetPerInch();
  if (!isFinite(fpi)) return '';
  if (fpi > 5280) return `1" = ${(fpi / 5280).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mi`;
  return `1" = ${scaleFeetText(fpi)} ft`;
}

/** Feet rounded for the zoom box: 3 significant digits from 100 ft up, whole feet from 10, one decimal below. */
function scaleFeetText(feet) {
  if (feet >= 100) {
    const p = 10 ** (Math.floor(Math.log10(feet)) - 2);
    return (Math.round(feet / p) * p).toLocaleString('en-US');
  }
  return feet >= 10 ? String(Math.round(feet)) : feet.toFixed(1);
}

function marginPx() { return MARGIN_MM * 96 * dpr / 25.4; }

function computeTransform(width, height) {
  const box = data.searchBox;
  cosLat = Math.cos((box.minY + box.maxY) / 2 * Math.PI / 180);
  if (cosLat < 0.01) cosLat = 0.01;
  const m = marginPx();
  const w = Math.max(1, width - 2 * m), h = Math.max(1, height - 2 * m);
  mapScale = Math.min(w / ((box.maxX - box.minX) * cosLat), h / (box.maxY - box.minY)) * zoomFactor;
  offsetX = width / 2 - (centerLon - box.minX) * cosLat * mapScale;
  offsetY = height / 2 - (box.maxY - centerLat) * mapScale;
}

/** The current transform as a view, extended by margin pixels on every side and moved by shift. */
function currentView(margin, shift) {
  const box = data.searchBox;
  const kx = cosLat * mapScale;
  return {
    kx, ky: mapScale,
    ox: offsetX - box.minX * kx + margin + shift.x,
    oy: offsetY + box.maxY * mapScale + margin + shift.y,
    width: W + 2 * margin, height: H + 2 * margin, dpr, vis: layerVisible.map((v) => (v ? 1 : 0)).join(''), labels: labelsVersion, shapes: shapesVersion, names: nameVersion,
    rot: rotation,                       // Street labels are kept upright on the turned map.
  };
}

function sameView(a, b) {
  return a && b && a.ox === b.ox && a.oy === b.oy && a.kx === b.kx && a.ky === b.ky &&
    a.width === b.width && a.height === b.height && a.dpr === b.dpr && a.vis === b.vis && a.labels === b.labels && a.shapes === b.shapes && a.names === b.names && a.rot === b.rot;
}

function targetView() {
  computeTransform(W, H);
  return currentView(Math.round(Math.max(W, H) * OVERSCAN), { x: 0, y: 0 });
}

function toScreen(lon, lat) {
  const box = data.searchBox;
  return { x: offsetX + (lon - box.minX) * cosLat * mapScale, y: offsetY + (box.maxY - lat) * mapScale };
}

function screenToLatLon(p) {
  const box = data.searchBox;
  return { lon: box.minX + (p.x - offsetX) / (cosLat * mapScale), lat: box.maxY - (p.y - offsetY) / mapScale };
}

/** Symbol size (or line width for LINE layers) in device pixels. */
function dotPixels(k) {
  const lc = cfg.layers[k];
  const isLine = data ? data.layers[k].isLine : lc.symbolType === 'LINE';
  return Math.max(isLine ? 1 : 2, lc.symbolSizeMm * 96 * dpr / 25.4);
}

/** Width in pixels of a LAYERn_HIGHLIGHT band (HIGHLIGHT_SIZE_MM; 0 = no highlight). */
function highlightPixels(lc) {
  return lc.highlight && lc.highlight.length ? Math.max(2, lc.highlightSizeMm * 96 * dpr / 25.4) : 0;
}

/** The layers in legend order, top row first: LAYER_ORDER_BOTTOM_TO_TOP the other way round (default LAYER1 first). */
function legendOrder() {
  return [...currentDrawOrder()].reverse();
}

function symbolsForWorker() {
  // rank: the layer's place in LAYER_ORDER_BOTTOM_TO_TOP (0 is drawn first, at the bottom).
  return cfg.layers.map((lc, k) => ({ featFill: (namesOn || topOn) && k === nameLayer ? nameFill : null, rank: currentDrawOrder().indexOf(k), sizePx: dotPixels(k), hlPx: highlightPixels(lc), hlOpacity: lc.highlightOpacity, classPx: lc.colorRanges.map((g) => (g.sizeMm > 0 ? Math.max(1, g.sizeMm * 96 * dpr / 25.4) : 0)), color: lc.color, fill: lc.fill, fillOpacity: lc.fillOpacity, hidden: !isLayerDrawn(k),
    label: lc.labelFields.length ? { scale: lc.labelScale, dpi: 96 * dpr, onLine: !!lc.labelOnLine, indexOnly: !!lc.labelIndexOnly } : null }));
}

/** Labels (LAYERn_LABEL_FIELDS): the worker reads each layer's texts once; the map is then redrawn. */
async function loadLabels() {
  const loadedData = data;
  for (let k = 0; k < cfg.layers.length; k++) {
    const lc = cfg.layers[k];
    if (!lc.labelFields.length || !data.layers[k].isLine) continue;
    try {
      await request('labelBuild', { layerIndex: k, fields: lc.labelFields });
    } catch (err) {
      if (data === loadedData) showMessage('Labels', err.message);
      continue;
    }
    if (data !== loadedData) return;               // Another folder was opened meanwhile.
    labelsVersion++;
    invalidate();
  }
}

// ======================================================================================
// Painting
let paintQueued = false;
function invalidate() {
  if (!paintQueued) {
    paintQueued = true;
    requestAnimationFrame(paint);
  }
}

function fitCanvas() {
  const r = canvas.getBoundingClientRect();
  dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  if (w !== canvas.width || h !== canvas.height) {
    canvas.width = w;
    canvas.height = h;
  }
  W = w;
  H = h;
}

function paint() {
  paintQueued = false;
  fitCanvas();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = cssColor(background);
  ctx.fillRect(0, 0, W, H);
  if (!data || W < 2 || H < 2) return;

  // Start a new background drawing if the view has changed (not while dragging: the overscan
  // margin is shown meanwhile, and the map is redrawn when the button is released).
  const target = targetView();
  const zt = zoomText();             // The scale also changes when the window is resized.
  if (ui.zoomLabel.textContent !== zt) ui.zoomLabel.textContent = zt;
  if (!dragging && !rotating && (!mapImage || !sameView(mapImageView, target)) && !(renderBusy && sameView(renderingView, target)) &&
      !sameView(failedView, target)) {
    startRender(target);
  }
  ctx.save();
  turnContext();              // The map and everything on it turn with Rotate; the legend, scale bar and north arrow do not.
  if (mapImage) drawMapImage();
  if (highlight) drawHighlight();
  drawMarks();                // Bookmarks > Mark Here.
  drawNameStates();           // First Name: the states in the trend chart.
  drawZoomWindow();
  ctx.restore();
  drawTopLabels();            // Top name by state: each state's name, upright.
  if (!dragging) scheduleSaveLastView();
  if (nameChartFollows) followMapCenter();   // First Name: the trend chart shows the state at the center.
  const R = furnitureRect();
  const legendRight = drawLegend(R);
  drawScaleBar(scaleBarRect(R, legendRight), legendRight);
  drawNorthArrow(R);
  drawMapTip();               // MapTips: on top of everything, upright.
}

/**
 * Where the legend, scale bar and north arrow go: the map frame on the screen (moved with the map
 * while dragging), cut to the canvas so they stay visible when the frame is larger than the
 * window.  The whole canvas if the frame is off the screen.
 */
function furnitureRect() {
  if (rotation) return { left: 0, top: 0, right: W, bottom: H };   // The turned frame is not a rectangle on the screen.
  const box = data.searchBox;
  const a = toScreen(box.minX, box.maxY), b = toScreen(box.maxX, box.minY);
  const r = {
    left: Math.max(0, a.x + dragOffset.x), top: Math.max(0, a.y + dragOffset.y),
    right: Math.min(W, b.x + dragOffset.x), bottom: Math.min(H, b.y + dragOffset.y),
  };
  return r.right > r.left && r.bottom > r.top ? r : { left: 0, top: 0, right: W, bottom: H };
}

/** R made narrower so the scale bar stays left of the zoom box when they are at the same height;
 *  when that leaves too little room right of the legend (legendRight), R ends above the zoom box instead. */
function scaleBarRect(R, legendRight = 0) {
  const el = ui.zoomLabel;
  if (!el.textContent || !el.offsetWidth) return R;
  const left = el.offsetLeft * dpr, top = el.offsetTop * dpr, gap = 4 * dpr;
  if (R.bottom <= top - gap || R.right <= left) return R;
  const right = Math.max(R.left + 1, left - gap);
  if (right - Math.max(R.left, legendRight) < SCALEBAR_ROOM_MM * 96 * dpr / 25.4) return { ...R, bottom: Math.max(R.top + 1, top - gap) };
  return { ...R, right };
}
const SCALEBAR_ROOM_MM = 45;   // Room the scale bar needs beside the zoom box (its longest bar is SCALEBAR_MAX_MM).

function startRender(v) {
  if (renderBusy) return;
  renderBusy = true;
  renderingView = v;
  request('render', { view: v, symbols: symbolsForWorker(), background }).then((res) => {
    renderBusy = false;
    if (!data) { res.bitmap.close(); return; }
    if (mapImage) mapImage.close();
    mapImage = res.bitmap;
    mapImageView = v;
    invalidate();
  }, (err) => {
    renderBusy = false;
    failedView = v;
    ui.coords.textContent = 'Drawing error: ' + err.message;
  });
}

/** mapImage where it belongs in the current view (moved by the drag; scaled as a preview). */
function drawMapImage() {
  const img = mapImageView;
  const cur = currentView(0, dragOffset);
  const sx = cur.kx / img.kx, sy = cur.ky / img.ky;
  const dx = cur.ox - img.ox * sx, dy = cur.oy - img.oy * sy;
  if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6) {
    ctx.drawImage(mapImage, Math.round(dx), Math.round(dy));
  } else {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mapImage, dx, dy, img.width * sx, img.height * sy);
    ctx.imageSmoothingEnabled = true;
  }
}

function drawSymbol(c, shape, x, y, size) {
  const h = size / 2;
  c.beginPath();
  switch (shape) {
    case 'SQUARE': c.fillRect(x - h, y - h, size, size); return;
    case 'TRIANGLE': c.moveTo(x, y - h); c.lineTo(x + h, y + h); c.lineTo(x - h, y + h); c.closePath(); c.fill(); return;
    case 'DIAMOND': c.moveTo(x, y - h); c.lineTo(x + h, y); c.lineTo(x, y + h); c.lineTo(x - h, y); c.closePath(); c.fill(); return;
    case 'CROSS':
      c.lineWidth = Math.max(2, size / 5);
      c.moveTo(x - h, y); c.lineTo(x + h, y); c.moveTo(x, y - h); c.lineTo(x, y + h); c.stroke(); return;
    case 'STAR':                           // Five points, one straight up; the inner corners are at 0.4 of the radius.
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? h * 0.4 : h, a = (i * 36 - 90) * Math.PI / 180;
        c.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
      }
      c.closePath(); c.fill(); return;
    default: c.ellipse(x, y, h, h, 0, 0, 2 * Math.PI); c.fill();
  }
}

/** The selected feature in yellow: a point symbol with a dark ring, or the whole line, wider. */
function drawHighlight() {
  const size = dotPixels(highlight.layerIndex);
  if (highlight.parts) {
    const v = currentView(0, dragOffset);
    const w = Math.max(4, size + 3);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const [color, width] of [['rgb(105,105,105)', w + 2], ['rgb(255,255,0)', w]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const part of highlight.parts) {
        for (let i = 0; i < part.length; i += 2) {
          const x = v.ox + part[i] * v.kx, y = v.oy - part[i + 1] * v.ky;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  } else {
    const s = toScreen(highlight.lon, highlight.lat);
    s.x += dragOffset.x;
    s.y += dragOffset.y;
    ctx.fillStyle = 'rgb(255,255,0)';
    ctx.strokeStyle = 'rgb(255,255,0)';
    drawSymbol(ctx, data.layers[highlight.layerIndex].symbolType, s.x, s.y, size);
    const ring = size * 0.75 + 2;
    ctx.strokeStyle = 'rgb(105,105,105)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, ring, ring, 0, 0, 2 * Math.PI);
    ctx.stroke();
  }
}

function drawZoomWindow() {
  if (!zoomWindowMode || !zoomCornerSet) return;
  const a = toScreen(zoomCorner.lon, zoomCorner.lat);
  const x = Math.min(a.x, zoomMouse.x), y = Math.min(a.y, zoomMouse.y);
  const w = Math.abs(a.x - zoomMouse.x), h = Math.abs(a.y - zoomMouse.y);
  ctx.fillStyle = 'rgba(65,105,225,0.16)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgb(65,105,225)';
  ctx.lineWidth = dpr;
  ctx.setLineDash([3 * dpr, 1 * dpr]);
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));
  ctx.setLineDash([]);
}

function uiFont(scale = 1, bold = false) {
  return `${bold ? 'bold ' : ''}${12 * scale * dpr}px "Segoe UI", system-ui, sans-serif`;
}

/** Ground distance of one screen pixel, east-west along the view center latitude. */
function metersPerPixel() {
  if (mapScale <= 0) return 0;
  const degPerPixel = 1 / (cosLat * mapScale);
  const pixels = Math.max(1, Math.min(100, 1 / degPerPixel));       // Keep the test line <= 1 degree.
  const lat = Math.max(-89, Math.min(89, centerLat));
  return geodeticDistance(lat, centerLon, lat, centerLon + pixels * degPerPixel) / pixels;
}

function niceNumber(max) {
  if (max <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [5, 2, 1]) if (m * p <= max) return m * p;
  return p;
}

/**
 * Scale bar centered at the bottom of R: 4 black/white segments in feet (under 1 mile) or miles.
 * It moves right if it would overlap the legend (minLeft = the legend's right edge).
 */
function drawScaleBar(R, minLeft = 0) {
  const mpp = metersPerPixel();
  if (!(mpp > 0)) return;
  const pxPerMm = 96 * dpr / 25.4;
  const margin = 4 * pxPerMm;
  ctx.font = uiFont();
  const minX = minLeft > 0 ? minLeft + 3 * pxPerMm + ctx.measureText('0').width / 2 + 4 * dpr : 0;
  // Shorter than SCALEBAR_MAX_MM if R has less room (keeping space for the end label).
  const room = R.right - margin - 4 * dpr - ctx.measureText('000 miles').width / 2 - Math.max(minX, R.left + margin);
  const maxPx = Math.max(10 * dpr, Math.min(SCALEBAR_MAX_MM * pxPerMm, room));
  const maxFeet = maxPx * mpp / 0.3048;
  let length, unit, feet;
  if (maxFeet < FEET_PER_MILE) {
    length = niceNumber(maxFeet); unit = 'ft'; feet = length;
  } else {
    length = niceNumber(maxFeet / FEET_PER_MILE); unit = length === 1 ? 'mile' : 'miles'; feet = length * FEET_PER_MILE;
  }
  if (length <= 0) return;
  const barW = feet * 0.3048 / mpp, barH = 1.6 * pxPerMm;
  const label = `${length.toLocaleString(undefined, { maximumFractionDigits: 3 })} ${unit}`;
  ctx.textBaseline = 'top';
  const textH = 15 * dpr;
  const labelW = ctx.measureText(label).width;
  const maxLeft = R.right - margin - 4 * dpr - labelW / 2 - barW;
  const x = Math.round(Math.min(Math.max((R.left + R.right - barW) / 2, minX), Math.max(minX, maxLeft)));
  const y = Math.round(R.bottom - margin - barH);
  ctx.fillStyle = 'rgba(255,255,255,0.784)';
  ctx.fillRect(x - 4 * dpr, y - textH - 4 * dpr, barW + labelW / 2 + 8 * dpr, textH + barH + 8 * dpr);
  const segW = barW / 4;
  for (let k = 0; k < 4; k++) {
    ctx.fillStyle = k % 2 === 0 ? '#000' : '#fff';
    ctx.fillRect(x + k * segW, y, segW, barH);
  }
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, Math.round(barW), Math.round(barH));
  ctx.fillStyle = '#000';
  ctx.fillText('0', x - ctx.measureText('0').width / 2, y - textH);
  ctx.fillText(label, x + barW - labelW / 2, y - textH);
}

/** True north arrow at the upper right of R (meridians are vertical, so north is straight up). */
function drawNorthArrow(R) {
  const pxPerMm = 96 * dpr / 25.4;
  const h = NORTH_ARROW_MM * pxPerMm, w = h * 0.5, margin = 4 * pxPerMm;
  ctx.font = uiFont(1.3, true);
  ctx.textBaseline = 'top';
  const nW = ctx.measureText('N').width, nH = 20 * dpr;
  let cx = R.right - margin - Math.max(w, nW) / 2;
  const nTop = R.top + margin;
  const top = nTop + nH;
  let bw = Math.max(w, nW) + 8 * dpr, bh = nH + h + 8 * dpr, bx = cx - bw / 2, by = nTop - 4 * dpr;
  if (rotation) { cx -= (bh - bw) / 2; bx = cx - bh / 2; bw = bh; }   // Turned: a square box (same right edge), so the arrow fits at any angle.
  ctx.fillStyle = 'rgba(255,255,255,0.784)';
  ctx.fillRect(bx, by, bw, bh);
  northArrowBox = { left: bx, top: by, right: bx + bw, bottom: by + bh };
  placeRotateBox();
  ctx.save();
  if (rotation) {
    const mx = bx + bw / 2, my = by + bh / 2;
    ctx.translate(mx, my);
    ctx.rotate(rotation * Math.PI / 180);
    ctx.translate(-mx, -my);
  }
  const tip = [cx, top], notch = [cx, top + h * 0.75], left = [cx - w / 2, top + h], right = [cx + w / 2, top + h];
  const poly = (pts, fill) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  poly([tip, left, notch], '#000');
  poly([tip, notch, right], '#fff');
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  [tip, left, notch, right].forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
  ctx.closePath();
  ctx.stroke();
  ctx.fillStyle = '#000';
  ctx.fillText('N', cx - nW / 2, nTop);
  ctx.restore();
}

/**
 * Legend at the lower left of R: the title LEGEND, then one row per layer (LAYER1 first) with a check
 * box (checked = the layer is drawn; a click on the row turns it off or on), its symbol, in its color and size, and the Shape file name.  Point layers show their symbol, line
 * layers a line, polygon layers an outlined square.  A layer with COLOR_FIELD has its name and field, then
 * a row for each range or value.  Returns the legend's right edge (0 if none).
 */
/** The legend's fold arrow: pointing down while the legend is open, right while it is folded. */
function drawFoldArrow(x, cy, w, folded) {
  ctx.save();
  ctx.fillStyle = '#555';
  ctx.beginPath();
  if (folded) { ctx.moveTo(x + w * 0.2, cy - w / 2); ctx.lineTo(x + w, cy); ctx.lineTo(x + w * 0.2, cy + w / 2); }
  else { ctx.moveTo(x, cy - w * 0.35); ctx.lineTo(x + w, cy - w * 0.35); ctx.lineTo(x + w / 2, cy + w * 0.45); }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Whether canvas position p is on the legend's title row. */
function onLegendTitle(p) {
  const r = legendTitleRect;
  return !!r && p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
}

/** The folded layers of this data folder: {shape file name: true}. */
function readFoldedLayers() {
  try {
    const s = JSON.parse(localStorage.getItem(foldedKey) || '{}');
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};                          // Every list open.
  }
}

/** Whether only the name of layer k shows in the legend. */
function isLegendLayerFolded(k) {
  return foldedLayers[layerKey(cfg.layers[k])] === true;
}

/** Fold layer k's legend list to its name, or open it again (the layer stays on the map); remembered in this browser. */
function foldLegendLayer(k, folded) {
  const key = layerKey(cfg.layers[k]);
  if (folded) foldedLayers[key] = true; else delete foldedLayers[key];
  try { localStorage.setItem(foldedKey, JSON.stringify(foldedLayers)); } catch { /* Not saved: it still works now. */ }
  hideMapTip();
  setStatus(`${layerTitle(k)} ${folded ? 'folded in the legend; it is still on the map.' : 'opened in the legend.'}`);
  invalidate();
}

/** The layer whose legend fold arrow is at canvas position p, or -1. */
function legendFoldAt(p) {
  return legendFoldRects.findIndex((r) => r && p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h);
}

/** Fold the legend away to its title row, or open it again; remembered in this browser. */
function setLegendFolded(folded) {
  legendFolded = folded;
  try { localStorage.setItem('drawmap.legendFolded', folded ? '1' : '0'); } catch { /* Not saved: it still works now. */ }
  hideMapTip();
  setStatus(folded ? 'Legend folded: the arrow beside LEGEND opens it again.' : 'Legend open.');
  invalidate();
}

const LEGEND_TITLE = 'LEGEND';
const LEGEND_ROW_SCALE = 0.8;           // A legend row is this much of the text's line height (as DrawMapPC2's LegendRowScale).
const LEGEND_FONT_SCALE = 0.8;           // The legend's text is a little smaller than the rest (as DrawMapPC2), so its rows are closer.
function drawLegend(R) {
  legendRows = cfg ? cfg.layers.map(() => null) : [];
  legendTitleRect = null;
  legendTipRects = cfg ? cfg.layers.map(() => null) : [];
  legendFoldRects = cfg ? cfg.layers.map(() => null) : [];
  if (!cfg || !data) return 0;
  const pxPerMm = 96 * dpr / 25.4;
  const margin = 4 * pxPerMm, pad = 4 * dpr, gap = 6 * dpr;
  const sampleW = 8 * pxPerMm;
  ctx.font = uiFont(LEGEND_FONT_SCALE);
  ctx.textBaseline = 'middle';
  const textH = 15 * dpr * LEGEND_FONT_SCALE;
  const rows = legendOrder().flatMap((k) => {      // LAYER_ORDER_BOTTOM_TO_TOP, top layer first.
    const lc = cfg.layers[k];
    const size = dotPixels(k);
    const row = {
      k, first: true, hasSymbol: true,
      label: lc.shapePath.split(/[\\/]/).pop().replace(/\.shp$/i, ''),
      size, color: cssColor(lc.color), isLine: data.layers[k].isLine,
      polygon: /^POLYGON/.test(data.layers[k].shapeType), symbol: data.layers[k].symbolType,
      fill: lc.fill ? cssColor(lc.fill, lc.fillOpacity) : null,
      h: Math.max(textH * LEGEND_ROW_SCALE, Math.min(size, 3 * textH)) + 1 * dpr,
    };
    if ((namesOn || topOn) && k === nameLayer) {    // First Name: the name, then a line for each shade.  Top name by state: a line for each name.
      const list = [{ ...row, hasSymbol: false, h: textH * LEGEND_ROW_SCALE + 1 * dpr, canFold: isLayerVisible(k) }];
      if (!isLayerVisible(k) || isLegendLayerFolded(k)) return list;
      for (const nl of nameLegend) list.push({ ...row, first: false, label: nl.label, hasSymbol: !!nl.fill, fill: nl.fill });
      return list;
    }
    if (!lc.colorField) return [row];
    const list = [{ ...row, label: `${row.label} (${lc.colorField})`, hasSymbol: false, h: textH * LEGEND_ROW_SCALE + 1 * dpr }];
    if (!isLayerVisible(k)) return list;           // An unchecked layer's symbol list is collapsed.
    list[0].canFold = true;                        // The arrow beside its name folds the list; the layer stays on the map.
    if (isLegendLayerFolded(k)) return list;
    for (const g of lc.colorRanges) {
      list.push({ ...row, first: false, label: g.label, ...(row.polygon ? { fill: cssColor(g.color, lc.fillOpacity) } : { color: cssColor(g.color) }),
        ...(g.sizeMm > 0 ? { lineW: Math.max(1, g.sizeMm * 96 * dpr / 25.4) } : {}) });
    }
    if (data.layers[k].classCounts[0] > 0) list.push({ ...row, first: false, label: lc.otherLabel || 'other' });
    for (const g of lc.highlight || []) {            // LAYERn_HIGHLIGHT: a band under a line.
      const bandW = highlightPixels(lc);
      list.push({ ...row, first: false, label: g.label, band: cssColor(g.color, lc.highlightOpacity), bandW, h: Math.max(row.h, bandW + 2 * dpr) });
    }
    return list;
  });
  const textW = Math.max(...rows.map((r) => ctx.measureText(r.label).width));
  ctx.font = uiFont(LEGEND_FONT_SCALE, true);
  const titleW = ctx.measureText(LEGEND_TITLE).width, titleH = textH + 4 * dpr;
  ctx.font = uiFont(LEGEND_FONT_SCALE);
  const checkW = Math.max(9 * dpr, Math.round(textH * 0.75));
  const tipW = cfg.layers.some((_, k) => hasMapTip(k)) ? checkW + gap : 0;   // The column of MapTip bubbles.
  const sx = pad + checkW + gap + tipW;   // Symbol sample, right of the check box (and the MapTip bubble).
  const arrowW = Math.round(textH * 0.5), sideW = arrowW;   // The fold arrow at the upper left (as much room at the right, so LEGEND stays centered).
  const titleBoxW = titleW + 2 * (gap + sideW + pad);
  const shown = legendFolded ? [] : rows;   // Folded: the title row only.
  const boxW = legendFolded ? titleBoxW : Math.max(sx + sampleW + gap + textW + pad, pad + titleW + pad, titleBoxW);
  const boxH = pad + titleH + shown.reduce((s, r) => s + r.h, 0) + pad;
  const x0 = Math.round(R.left + margin), y0 = Math.round(R.bottom - margin - boxH);
  ctx.fillStyle = 'rgba(255,255,255,0.784)';
  ctx.fillRect(x0, y0, boxW, boxH);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x0 + 0.5, y0 + 0.5, Math.round(boxW) - 1, Math.round(boxH) - 1);
  ctx.font = uiFont(LEGEND_FONT_SCALE, true);
  ctx.fillStyle = '#000';
  ctx.fillText(LEGEND_TITLE, x0 + (boxW - titleW) / 2, y0 + pad + titleH / 2);
  legendTitleRect = { x: x0, y: y0, w: boxW, h: pad + titleH };
  drawFoldArrow(x0 + pad, y0 + pad + titleH / 2, arrowW, legendFolded);
  ctx.fillStyle = '#000';
  ctx.font = uiFont(LEGEND_FONT_SCALE);
  let y = y0 + pad + titleH;
  shown.forEach((r) => {
    const cx = x0 + sx + sampleW / 2, cy = y + r.h / 2;
    const visible = isLayerVisible(r.k);
    if (r.first) {
      legendRows[r.k] = { x: x0, y, w: boxW, h: r.h };
      drawCheckBox(Math.round(x0 + pad), Math.round(cy - checkW / 2), checkW, visible);
      if (hasMapTip(r.k)) {                                  // The MapTip bubble (on or off).
        const t = { x: Math.round(x0 + pad + checkW + gap), y: Math.round(cy - checkW / 2), w: checkW, h: checkW };
        legendTipRects[r.k] = t;
        drawMapTipToggle(t.x, t.y, t.w, isMapTipOn(r.k), visible);
      }
      if (r.canFold) {                                       // The fold arrow, just left of the name.
        const ax = x0 + sx + sampleW - arrowW;
        drawFoldArrow(ax, cy, arrowW, isLegendLayerFolded(r.k));
        legendFoldRects[r.k] = { x: ax - arrowW, y, w: arrowW * 2 + gap, h: r.h };
      }
    } else {
      legendRows[r.k].h += r.h;                             // A click on a range's row is a click on its layer.
    }
    ctx.fillStyle = r.color;
    ctx.strokeStyle = r.color;
    if (!r.hasSymbol) {
      // The first row of a layer with COLOR_FIELD: only its name.
    } else if (r.polygon) {
      const s = Math.min(sampleW, textH * LEGEND_ROW_SCALE) * 0.8;
      if (r.fill) {
        ctx.fillStyle = r.fill;
        ctx.fillRect(cx - s / 2, cy - s / 2, s, s);
      }
      ctx.lineWidth = r.size;
      ctx.strokeRect(cx - s / 2, cy - s / 2, s, s);
    } else if (r.isLine) {
      if (r.band) {                             // LAYERn_HIGHLIGHT: the band, then the line over it.
        ctx.save();
        ctx.strokeStyle = r.band;
        ctx.lineWidth = r.bandW;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x0 + sx + r.bandW / 2, cy);
        ctx.lineTo(x0 + sx + sampleW - r.bandW / 2, cy);
        ctx.stroke();
        ctx.restore();
      }
      ctx.lineWidth = r.lineW || r.size;   // lineW: INDEX_SIZE_MM.
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(x0 + sx, cy);
      ctx.lineTo(x0 + sx + sampleW, cy);
      ctx.stroke();
    } else {
      drawSymbol(ctx, r.symbol, cx, cy, Math.min(r.size, 3 * textH));
    }
    ctx.fillStyle = visible && isLayerInScale(r.k) ? '#000' : '#808080';   // Gray: off, or outside its scales.
    ctx.fillText(r.label, x0 + sx + sampleW + gap, cy);
    y += r.h;
  });
  drawLegendDropLine(x0, boxW);           // Dragging a row to reorder the layers.
  return x0 + boxW;
}

// ======================================================================================
// Modes: ID, Window and Drag exclude each other.
function setCursor() {
  canvas.classList.toggle('cross', idMode || zoomWindowMode);
  canvas.classList.toggle('grab', dragMode || rotateMode);
}

/** Drag: the left button held down on the map moves the map (same scale). */
function setDragMode(on) {
  if (on && idMode) setIdMode(false);
  if (on && zoomWindowMode) setZoomWindowMode(false);
  dragMode = on;
  ui.drag.setAttribute('aria-pressed', String(on));
  setCursor();
  showPrompt(on ? DRAG_PROMPT : '');
}

function showPrompt(text) {
  ui.prompt.textContent = text;
  ui.prompt.hidden = text.length === 0;
}

function setIdMode(on) {
  if (on && dragMode) setDragMode(false);
  if (on && zoomWindowMode) setZoomWindowMode(false);
  idMode = on;
  if (!on) closeRecord();
  ui.id.setAttribute('aria-pressed', String(on));
  setCursor();
  ui.coords.textContent = on ? ID_PROMPT : '';
}

function setZoomWindowMode(on) {
  if (on && dragMode) setDragMode(false);
  if (on && idMode) setIdMode(false);
  zoomWindowMode = on;
  zoomCornerSet = false;
  ui.zoomWindow.setAttribute('aria-pressed', String(on));
  setCursor();
  showPrompt(on ? ZOOM_PROMPT_1 : '');
  invalidate();
}

function zoomWindowClick(button, p) {
  if (mapScale <= 0) return;
  if (button === 0) {
    zoomCorner = screenToLatLon(p);
    zoomCornerSet = true;
    zoomMouse = p;
    showPrompt(ZOOM_PROMPT_2);
    invalidate();
  } else if (button === 2 && zoomCornerSet) {
    const a = toScreen(zoomCorner.lon, zoomCorner.lat);
    const rectW = Math.abs(p.x - a.x), rectH = Math.abs(p.y - a.y);
    if (rectW < 3 * dpr || rectH < 3 * dpr) return;        // Too small: wait for another right-click.
    const b = screenToLatLon(p);
    const m = marginPx();
    const ratio = Math.min(Math.max(1, W - 2 * m) / rectW, Math.max(1, H - 2 * m) / rectH);
    centerLon = (zoomCorner.lon + b.lon) / 2;
    centerLat = (zoomCorner.lat + b.lat) / 2;
    // Stay in Zoom Window mode, ready for the next window.
    zoomCornerSet = false;
    showPrompt(ZOOM_PROMPT_1);
    setZoom(zoomFactor * ratio);
  }
}

// ---- ID ----
const ID_PREFER_POINT_FEET = 25;   // A point (intersection) this close to the street found is shown instead.

// ID: a click inside a polygon counts as this many CSS pixels from it, so a point or line closer still wins.
const ID_INSIDE_PX = 5;

async function identify(p) {
  // ID mode stays on, so the user can identify one feature after another: the record window does
  // not block the map, and each new click closes it and opens it again with the new record.
  closeRecord();
  computeTransform(W, H);
  const v = currentView(0, { x: 0, y: 0 });
  const halves = cfg.layers.map((_, k) => dotPixels(k) / 2);
  const mpp = metersPerPixel();
  const preferPx = mpp > 0 ? ID_PREFER_POINT_FEET * 0.3048 / mpp : 0;
  const sel = (await request('nearest', { view: v, x: p.x, y: p.y, halves, preferPx, insidePx: ID_INSIDE_PX * dpr, hidden: cfg.layers.map((_, k) => !isLayerDrawn(k)) })).result;
  if (!sel) {
    showMessage('ID', 'There is no map feature in the map area.');
    return;
  }
  highlight = sel;
  clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => { highlight = null; invalidate(); }, HIGHLIGHT_MS);
  invalidate();

  idBusy = true;
  document.body.style.cursor = 'progress';
  let rec;
  try {
    rec = await request('record', { layerIndex: sel.layerIndex, record: sel.record });
  } catch (err) {
    showMessage('ID', err.message);
    return;
  } finally {
    idBusy = false;
    document.body.style.cursor = '';
  }
  showRecord(sel, rec);
}

function showRecord(sel, rec) {
  $('recordTitle').textContent = `DBF Record ${sel.record.toLocaleString()}`;
  $('recordInfo').textContent = `${cfg.layers[sel.layerIndex].displayName}\n` +
    `Record ${sel.record.toLocaleString()}   Lat ${sel.lat.toFixed(6)}   Lon ${sel.lon.toFixed(6)}` +
    (rec.deleted ? '\n(This record is marked as deleted in the .DBF file.)' : '');
  const body = $('recordTable').tBodies[0];
  body.innerHTML = '';
  for (const f of rec.fields) {
    const tr = body.insertRow();
    tr.insertCell().textContent = f.name;
    tr.insertCell().textContent = f.value;
  }
  $('recordCopy').onclick = () => {
    navigator.clipboard.writeText(rec.fields.map((f) => `${f.name}\t${f.value}`).join('\n')).catch(() => {});
  };
  // Close keeps ID on for the next click; Cancel (or Esc) ends ID.
  const dlg = $('recordDlg');
  dlg.oncancel = () => { dlg.returnValue = 'cancel'; };
  dlg.onclose = () => { if (dlg.returnValue === 'cancel' && idMode) setIdMode(false); };
  dlg.returnValue = '';
  dlg.classList.add('toolWin');      // Non-modal, at the top right of the map, so the map can still be clicked.
  dlg.show();
}

/** ID: close the record window, if open, without ending ID (a new click replaces it, or ID was ended). */
function closeRecord() {
  const dlg = $('recordDlg');
  if (dlg.open) dlg.close('replaced');
}

function showMessage(title, text) {
  $('msgTitle').textContent = title;
  $('msgText').textContent = text;
  const dlg = $('msgDlg');
  if (!dlg.open) dlg.showModal();
}

function setStatus(text) {
  ui.status.textContent = text;
  ui.status.title = text;
}

// ======================================================================================
// Mouse and keyboard
// ---- Rotate ----
/** A screen vector (device pixels) turned back into the map frame. */
function unturn(x, y) {
  if (!rotation) return { x, y };
  const a = -rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
}

/** The map-frame position (north up) under a screen position. */
function toFrame(p) {
  if (!rotation) return p;
  const v = unturn(p.x - W / 2, p.y - H / 2);
  return { x: W / 2 + v.x, y: H / 2 + v.y };
}

/** The map-frame position of a pointer event: what every map tool works with. */
function mapPos(e) { return toFrame(eventPos(e)); }

/** Turn the drawing context about the middle of the map (the map is drawn north up after this). */
function turnContext() {
  if (!rotation) return;
  ctx.translate(W / 2, H / 2);
  ctx.rotate(rotation * Math.PI / 180);
  ctx.translate(-W / 2, -H / 2);
}

/** Draw a text (draw()) turned back about (x, y), so it reads upright on the turned map. */
function uprightAt(x, y, draw) {
  if (!rotation) { draw(); return; }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-rotation * Math.PI / 180);
  ctx.translate(-x, -y);
  draw();
  ctx.restore();
}

function pointerAngle(p) { return Math.atan2(p.y - H / 2, p.x - W / 2); }

function onNorthArrow(p) {
  const b = northArrowBox;
  return !!b && p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom;
}

/** Set the rotation (degrees clockwise, kept from 0 to 360). */
function setRotation(deg) {
  if (!Number.isFinite(deg)) return;
  let r = ((deg % 360) + 360) % 360;
  if (Math.abs(r) < 1e-9 || Math.abs(r - 360) < 1e-9) r = 0;
  if (r === rotation) return;
  rotation = r;
  showRotation();
  invalidate();
}

/** The degrees box below Rotate: shown while Rotate is on or the map is turned. */
function showRotation() {
  const box = ui.rotateDeg;
  box.hidden = rotation === 0 && !rotateMode;
  if (document.activeElement !== box) box.value = `${Math.round(rotation * 10) / 10}°`;
}

/** The Rotate button and the degrees box go just below the north arrow. */
function placeRotateBox() {
  const b = northArrowBox, el = ui.rotateBox;
  el.hidden = !data || !b;
  if (el.hidden) return;
  el.style.left = `${(b.left + b.right) / 2 / dpr - el.offsetWidth / 2}px`;
  el.style.top = `${b.bottom / dpr + 6}px`;
}

function setRotateMode(on) {
  if (on === rotateMode) return;
  rotateMode = on;
  ui.rotate.setAttribute('aria-pressed', String(on));
  setCursor();
  showRotation();
  showPrompt(on ? 'Rotate: drag on the map to turn it about its middle, or type the degrees in the box below Rotate and press Enter.  ' +
    'Click the North arrow to put north back up.  Rotate again or Esc ends Rotate.' : '');
}

function endRotateDrag() {
  if (!rotating) return;
  rotating = null;
  canvas.classList.remove('move');
  invalidate();                        // The map is drawn again, with its street labels upright.
}

/** North arrow: north back up; the degrees box goes away. */
function northUp() {
  setRotateMode(false);
  setRotation(0);
  showRotation();
}

ui.rotate.onclick = () => {
  if (!data) return;
  if (!rotateMode) endOtherTools(ui.rotate);
  setRotateMode(!rotateMode);
};
ui.rotateDeg.onkeydown = (e) => {
  e.stopPropagation();                 // Typing here is not a map shortcut.
  if (e.key === 'Enter') {
    e.preventDefault();
    setRotation(parseFloat(ui.rotateDeg.value.replace(/[^\d.+-]/g, '')));
    ui.rotateDeg.blur();
    showRotation();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    ui.rotateDeg.blur();
    showRotation();
  }
};
ui.rotateDeg.onblur = () => showRotation();

function eventPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr };
}

canvas.addEventListener('pointerdown', (e) => {
  canvas.focus();
  lastDragMoved = false;
  // A left click on a legend row turns its layer off or on (whatever tool is active).
  legendClick = false;
  hideMapTip();
  if (e.button === 0 && data) {
    if (onLegendTitle(eventPos(e))) {             // The legend's title row: fold or open the legend.
      legendClick = true;
      setLegendFolded(!legendFolded);
      return;
    }
    const tipRow = legendTipAt(eventPos(e));      // The MapTip bubble in a legend row: that layer's MapTips on or off.
    if (tipRow >= 0) {
      legendClick = true;
      setMapTip(tipRow, !isMapTipOn(tipRow));
      legendTipHover = -1;
      return;
    }
    const foldRow = legendFoldAt(eventPos(e));    // The arrow beside a layer's name: hide or show its list.
    if (foldRow >= 0) {
      legendClick = true;
      foldLegendLayer(foldRow, !isLegendLayerFolded(foldRow));
      legendTipHover = -1;
      return;
    }
    const row = legendRowAt(eventPos(e));
    if (row >= 0) {
      legendClick = true;
      legendPress(row, eventPos(e));          // On release: a click turns it off or on, a drag moves it.
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (onNorthArrow(eventPos(e))) {               // The north arrow puts north back up.
      legendClick = true;
      northUp();
      return;
    }
    if (rotateMode && mapScale > 0) {               // Rotate: the drag turns the map about its middle.
      rotating = { a0: pointerAngle(eventPos(e)), r0: rotation };
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('move');
      return;
    }
  }
  // In ID mode the click selects a feature; in Zoom Window mode it sets a corner.
  if (e.button !== 0 || idMode || zoomWindowMode || !data || mapScale <= 0) return;
  dragging = true;
  dragMoved = false;
  dragStart = mapPos(e);
  dragOffset = { x: 0, y: 0 };
  canvas.setPointerCapture(e.pointerId);
});

canvas.addEventListener('pointerleave', () => {
  hideMapTip();
});

canvas.addEventListener('pointermove', (e) => {
  if (!data || mapScale <= 0) return;
  const sp = eventPos(e), p = toFrame(sp);
  if (legendDrag) { legendDragMove(sp, 3 * dpr); return; }   // Dragging a legend row.
  const tipRow = dragging || rotating ? -1 : legendTipAt(sp);
  canvas.classList.toggle('legendRow', !dragging && !rotating && (tipRow >= 0 || legendRowAt(sp) >= 0 || onLegendTitle(sp) || onNorthArrow(sp)));
  const foldRow = dragging || rotating || tipRow >= 0 ? -1 : legendFoldAt(sp);
  const hover = foldRow >= 0 ? FOLD_HOVER + foldRow : tipRow;
  if (hover !== legendTipHover) {                   // What a click on the legend bubble or fold arrow does.
    legendTipHover = hover;
    canvas.title = foldRow >= 0 ? (isLegendLayerFolded(foldRow) ? "Click to show this layer's list" : "Click to hide this layer's list (the layer stays on the map)") :
      tipRow < 0 ? '' : `MapTips ${isMapTipOn(tipRow) ? 'on' : 'off'}: click to turn them ${isMapTipOn(tipRow) ? 'off' : 'on'}`;
  }
  if (e.pointerType === 'mouse' && !dragging && !rotating) {   // MapTips: none on a phone or tablet (no mouse).
    if (tipRow >= 0 || legendRowAt(sp) >= 0 || onLegendTitle(sp)) hideMapTip();
    else if (namesOn || topOn) updateNameTip(p);    // First Name: the state's figures instead.  Top name by state: its first names.
    else updateMapTip(p);
  }
  if (rotating) {
    let d = (pointerAngle(sp) - rotating.a0) * 180 / Math.PI;
    setRotation(Math.round(rotating.r0 + d));
    return;
  }
  if (dragging) {
    const dx = p.x - dragStart.x, dy = p.y - dragStart.y;
    if (!dragMoved && (Math.abs(dx) > 3 * dpr || Math.abs(dy) > 3 * dpr)) {
      dragMoved = true;
      canvas.classList.add('move');
    }
    if (dragMoved) {
      dragOffset = { x: Math.round(dx), y: Math.round(dy) };
      invalidate();
    }
  }
  if (zoomWindowMode && zoomCornerSet) {
    zoomMouse = p;
    invalidate();
  }
  if (!idMode) {
    const ll = screenToLatLon({ x: p.x - dragOffset.x, y: p.y - dragOffset.y });
    ui.coords.textContent = `Lat ${ll.lat.toFixed(6)}  Lon ${ll.lon.toFixed(6)}`;
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (legendDrag) { const k = legendDrag.k; legendClick = false; if (!legendDragEnd()) toggleLayer(k); return; }   // A legend row: off or on, or moved.
  if (legendClick) { legendClick = false; return; }   // That click was on the legend.
  if (rotating) { endRotateDrag(); return; }
  const p = mapPos(e);
  if (zoomWindowMode) {
    zoomWindowClick(e.button, p);
  } else if (e.button === 0) {
    endDrag();
    if (idMode && !idBusy && data) identify(p);
    else if (namesOn && !lastDragMoved && data) nameClick(p);   // First Name: a state's trend chart.
  }
});
canvas.addEventListener('pointercancel', () => { endDrag(); endRotateDrag(); });
canvas.addEventListener('lostpointercapture', () => { endDrag(); endRotateDrag(); if (legendDrag) { legendDrag = null; canvas.classList.remove('move'); invalidate(); } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function endDrag() {
  if (!dragging) return;
  dragging = false;
  lastDragMoved = dragMoved;
  dragMoved = false;
  canvas.classList.remove('move');
  const d = dragOffset;
  dragOffset = { x: 0, y: 0 };
  if (d.x !== 0 || d.y !== 0) {
    centerLon -= d.x / (cosLat * mapScale);
    centerLat += d.y / mapScale;
    recordView();
  }
  invalidate();
}

// Each wheel notch forward zooms in (x2), back zooms out; the point under the mouse becomes the
// center of the zoomed map.  Touchpads send less than a notch at a time, so movement adds up.
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!data || mapScale <= 0) return;
  const unit = e.deltaMode === 1 ? 100 / 3 : e.deltaMode === 2 ? 300 : 1;
  wheelDelta -= e.deltaY * unit;
  const n = wheelDelta / 100;                       // A notch can arrive as 99.9999997 on scaled displays.
  const notches = Math.trunc(n + Math.sign(n) * 0.001);
  if (notches === 0) return;
  wheelDelta -= notches * 100;
  const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoomFactor * 2 ** notches));
  if (newZoom === zoomFactor) return;
  const ll = screenToLatLon(mapPos(e));
  centerLon = ll.lon;
  centerLat = ll.lat;
  setZoom(newZoom);
}, { passive: false });

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('dialog[open]:modal')) return;   // A modal box handles its own Esc.
  if (!ui.toolsMenu.hidden) closeToolsMenu();
  else if (rotateMode) setRotateMode(false);
  else if (toolWin || nameListOpen() || compareOpen() || birthOpen()) { closeToolWin(); closeNameList(); closeCompare(); closeBirth(); }   // First Name, Bookmarks; Least or Most popular; Compare names.
  else if (idMode) setIdMode(false);
  else if (zoomWindowMode) setZoomWindowMode(false);
  else if (dragMode) setDragMode(false);
  else return;
  e.preventDefault();
});

// ---- Keyboard shortcuts (as DrawMapPC2's MainForm.Keys.vb) ----
// Each key does what its button does (nothing while that button is grayed out).  Not taken
// while typing in a box, with Ctrl, Alt or Cmd held, or while a box (dialog) is open.
const SHORTCUT_HELP = [
  ['F', 'Full Extent'], ['+ or =', 'Zoom In'], ['-', 'Zoom Out'], ['Arrows', 'Pan left, right, up, down'],
  ['P / N', '<Prev / Next>'], ['W', 'Window'], ['D', 'Drag'], ['I', 'ID'], ['T', 'MapTips all on, or all off'],
  ['L', 'Hide or show the legend'], ['O', "Layers back in the configuration file's order"], ['B', 'Bookmarks...'], ['Esc', 'End the tool in use'], ['V', 'Show the version'], ['?', 'Show or close this list'],
];

// Tools > Shortcuts... (or the ? key): the keys in a panel that stays open while the map is used.
// It moves by its title bar (as the other panels) and opens again where it was
// left, also on the next visit (this browser's local storage).  Cancel or choosing it again closes it.
const SC_POS_KEY = 'drawmap.shortcutsPos';
function toggleShortcutsPanel() {
  const panel = $('scPanel');
  if (!panel.hidden) { closeShortcutsPanel(); return; }
  const table = $('scTable');
  if (!table.rows.length) {
    for (const [k, t] of SHORTCUT_HELP) {
      const tr = table.insertRow();
      tr.insertCell().textContent = k;
      tr.insertCell().textContent = t;
    }
  }
  panel.hidden = false;
  if (!panelPos.scPanel) {
    try { const p = JSON.parse(localStorage.getItem(SC_POS_KEY)); if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) panelPos.scPanel = p; } catch { /* None saved. */ }
  }
  if (!panelPos.scPanel) {                        // The first time: the lower right of the map, clear of the other panels.
    const m = $('mapArea').getBoundingClientRect(), r = panel.getBoundingClientRect();
    panelPos.scPanel = { x: m.right - r.width - 12, y: m.bottom - r.height - 44 };
  }
  placePanel(panel);
  ui.shortcuts.setAttribute('aria-pressed', 'true');
}
function closeShortcutsPanel() {
  const panel = $('scPanel');
  if (panel.hidden) return;
  panel.hidden = true;
  ui.shortcuts.setAttribute('aria-pressed', 'false');
  try { if (panelPos.scPanel) localStorage.setItem(SC_POS_KEY, JSON.stringify(panelPos.scPanel)); } catch { /* Not saved. */ }
}

function pressButton(b) {
  if (!b || b.disabled) return false;
  b.click();
  return true;
}

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || !data) return;
  if (document.querySelector('dialog[open]')) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  let done = false;
  switch (e.key) {
    case 'f': case 'F': done = pressButton(ui.full); break;
    case '+': case '=': done = pressButton(ui.zoomIn); break;
    case '-': case '_': done = pressButton(ui.zoomOut); break;
    case 'ArrowLeft': done = pressButton(ui.pans[0]); break;
    case 'ArrowRight': done = pressButton(ui.pans[1]); break;
    case 'ArrowUp': done = pressButton(ui.pans[2]); break;
    case 'ArrowDown': done = pressButton(ui.pans[3]); break;
    case 'p': case 'P': done = pressButton(ui.prev); break;
    case 'n': case 'N': done = pressButton(ui.next); break;
    case 'w': case 'W': done = pressButton(ui.zoomWindow); break;
    case 'd': case 'D': done = pressButton(ui.drag); break;
    case 'i': case 'I': done = pressButton(ui.id); break;
    case 'b': case 'B': if (!ui.toolsMenu.hidden) closeToolsMenu(); done = pressButton(ui.bookmarks); break;
    case 'l': case 'L': setLegendFolded(!legendFolded); done = true; break;
    case 'o': case 'O': resetLayerOrder(); done = true; break;
    case 't': case 'T':
      if (cfg.layers.some((_, k) => hasMapTip(k))) {
        setAllMapTips(!cfg.layers.some((_, k) => isMapTipOn(k)));
        done = true;
      }
      break;
    case 'v': case 'V': setStatus(`DrawMap Names2 version ${PUBLISHED}.`); done = true; break;
    case '?': if (!ui.toolsMenu.hidden) closeToolsMenu(); toggleShortcutsPanel(); done = true; break;
  }
  if (done) e.preventDefault();
});

/** The shortcut keys in the buttons' tooltips. */
function addKeyTips() {
  const add = (b, key) => { if (b && !b.title.includes('(key ')) b.title += ` (key ${key})`; };
  add(ui.full, 'F'); add(ui.zoomIn, '+'); add(ui.zoomOut, '-');
  ['Left arrow', 'Right arrow', 'Up arrow', 'Down arrow'].forEach((k, i) => add(ui.pans[i], k));
  add(ui.prev, 'P'); add(ui.next, 'N'); add(ui.zoomWindow, 'W'); add(ui.drag, 'D');
  add(ui.id, 'I'); add(ui.bookmarks, 'B');
  ui.shortcuts.onclick = () => { closeToolsMenu(); toggleShortcutsPanel(); };
  $('scCancel').onclick = closeShortcutsPanel;
  $('scClose').onclick = closeShortcutsPanel;
}
addKeyTips();

// ---- Buttons ----
ui.full.onclick = showFullExtent;
ui.zoomIn.onclick = () => setZoom(zoomFactor * 2);
ui.zoomOut.onclick = () => setZoom(zoomFactor / 2);
ui.zoomWindow.onclick = () => { if (data) setZoomWindowMode(!zoomWindowMode); };
ui.drag.onclick = () => { if (data) setDragMode(!dragMode); };
ui.prev.onclick = () => stepView(-1);
ui.next.onclick = () => stepView(1);
for (const b of ui.pans) {
  const [dx, dy] = b.dataset.pan.split(',').map(Number);
  b.onclick = () => pan(dx, dy);
}
ui.id.onclick = () => { closeToolsMenu(); if (data && !idBusy) setIdMode(!idMode); };
// Choosing a tool (Window, Drag, or a tool in the Tools list) ends the other tools; its own click
// (handled first) turned it on or off.  Zoom, pan and <Prev Next> do not.
$('toolbar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const isTool = b === ui.zoomWindow || b === ui.drag ||
    (b.closest('#toolsMenu') && !b.classList.contains('subHead') && !b.closest('#mapTipItems') && b !== ui.shortcuts);
  if (isTool) endOtherTools(b);
});

// ---- Last view (restored at the next visit) ----
/** The map area on the screen as [minLon, minLat, maxLon, maxLat], or null. */
function visibleArea() {
  if (!data || mapScale <= 0 || W < 2 || H < 2) return null;
  const a = screenToLatLon({ x: 0, y: 0 }), c = screenToLatLon({ x: W, y: H });
  return [Math.min(a.lon, c.lon), Math.min(a.lat, c.lat), Math.max(a.lon, c.lon), Math.max(a.lat, c.lat)];
}

function saveLastView() {
  clearTimeout(lastViewTimer);
  const v = visibleArea();
  if (!v || !lastViewKey) return;
  const text = JSON.stringify(v);
  if (text === lastViewSaved) return;
  try {
    localStorage.setItem(lastViewKey, text);
    lastViewSaved = text;
  } catch {
    // The next visit shows the whole map instead.
  }
}

/** Save the view a moment after it stops changing (called by each paint). */
function scheduleSaveLastView() {
  clearTimeout(lastViewTimer);
  lastViewTimer = setTimeout(saveLastView, 1000);
}
addEventListener('pagehide', saveLastView);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveLastView(); });

/** Show the area saved at the last visit, as large as it fits (like a bookmark), if it overlaps the frame. */
function restoreLastView() {
  let v;
  try {
    v = JSON.parse(localStorage.getItem(lastViewKey) || 'null');
  } catch {
    return;
  }
  lastViewSaved = '';
  if (!Array.isArray(v) || v.length !== 4 || !v.every(Number.isFinite)) return;
  const [minLon, minLat, maxLon, maxLat] = v, f = data.searchBox;
  if (maxLon <= minLon || maxLat <= minLat || minLon > f.maxX || maxLon < f.minX || minLat > f.maxY || maxLat < f.minY) return;
  fitCanvas();
  computeTransform(W, H);
  const w = (maxLon - minLon) * cosLat * mapScale, h = (maxLat - minLat) * mapScale;
  if (!(w > 0 && h > 0)) return;
  centerLon = (minLon + maxLon) / 2;
  centerLat = (minLat + maxLat) / 2;
  setZoom(zoomFactor * Math.min(W / w, H / h));
}

// ---- Layers on and off (legend check boxes) ----
/** The name a layer's settings are saved under: its Shape file name, and when an earlier layer draws the
 *  same file (the states as LAYER1 and LAYER6), " (layern)" after it, so each keeps its own (as LayerKey
 *  in DrawMapPC_Names2). */
const layerKey = (lc) => {
  const fileOf = (l) => l.shapePath.split(/[\\/]/).pop().toLowerCase();
  const name = fileOf(lc), k = cfg.layers.indexOf(lc);
  return cfg.layers.slice(0, Math.max(0, k)).some((l) => fileOf(l) === name) ? `${name} (layer${k + 1})` : name;
};

/** The saved settings of this data folder: {shape file name: true (on) / false (off)}. */
function readLayerSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(layersKey) || '{}');
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};                          // Every layer on rather than no map.
  }
}

/** Every layer on, except those saved as off. */
function loadLayerVisibility() {
  const saved = readLayerSettings();
  layerVisible = cfg.layers.map((lc) => saved[layerKey(lc)] !== false);
}

/** Save this configuration's layers; settings of Shape files not in it are kept. */
function saveLayerVisibility() {
  const saved = readLayerSettings();
  cfg.layers.forEach((lc, k) => { saved[layerKey(lc)] = layerVisible[k]; });
  try {
    localStorage.setItem(layersKey, JSON.stringify(saved));
  } catch (err) {
    showMessage('Legend', 'The layer settings could not be saved in this browser: ' + err.message);
  }
}

function isLayerVisible(k) {
  return k >= layerVisible.length || layerVisible[k];
}

/** Ground feet shown by one inch of screen at the current scale (as feetPerInch in worker.js). */
function currentFeetPerInch() {
  return mapScale > 0 ? (111320 / mapScale / 0.3048) * 96 * dpr : Infinity;
}

/** Whether layer k is within its LAYERn_MIN_SCALE and _MAX_SCALE at the current scale. */
function isLayerInScale(k) {
  return !cfg || k >= cfg.layers.length || inScaleRange(cfg.layers[k], currentFeetPerInch());
}

/** Whether layer k is drawn now: checked in the legend and within its scales (also for ID and MapTips). */
function isLayerDrawn(k) {
  return isLayerVisible(k) && isLayerInScale(k);
}

/** The layer whose legend row is at canvas position p, or -1. */
function legendRowAt(p) {
  return legendRows.findIndex((r) => r && p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h);
}

/** Turn layer k off or on, save the choice, and redraw the map. */
function toggleLayer(k) {
  if (k < 0 || k >= layerVisible.length) return;
  layerVisible[k] = !layerVisible[k];
  if (!layerVisible[k] && highlight && highlight.layerIndex === k) highlight = null;
  saveLayerVisibility();
  hideMapTip();
  const lc = cfg.layers[k];
  setStatus(`${lc.name} (${lc.shapePath.split(/[\\/]/).pop().replace(/\.shp$/i, '')}) ${layerVisible[k] ? 'shown' : 'hidden'}.`);
  invalidate();
}

const LAYER_ORDER_UNDO = "Press O to go back to the configuration file's order.";

// ---- Reorder the layers by dragging in the legend ----
// Hold a layer's legend row and move it up or down: a black line shows where it will go, and on
// release the layer moves there (the top row is drawn on top).  A click or tap without moving still
// turns the layer off or on.  The order is kept in this browser for this data folder, with the
// configuration file's order of that time: when the file's LAYER_ORDER_BOTTOM_TO_TOP (or its layers)
// change, the file's order is used again.  The O key (Web) puts the layers back in the file's order.

/** The drawing order in use, bottom first. */
function currentDrawOrder() {
  if (!layerOrder || layerOrder.length !== cfg.layers.length) layerOrder = loadLayerOrder();
  return layerOrder;
}

function loadLayerOrder() {
  const fromCfg = [...cfg.drawOrder];
  try {
    const s = JSON.parse(localStorage.getItem(layerOrderKey) || 'null');
    const o = s && s.cfg === fromCfg.join(',') && Array.isArray(s.order) ? s.order : null;
    if (o && o.length === fromCfg.length && new Set(o).size === o.length && o.every((k) => Number.isInteger(k) && k >= 0 && k < fromCfg.length)) return o;
  } catch { /* None saved, or not readable: the file's order. */ }
  return fromCfg;
}

function saveLayerOrder() {
  try {
    if (layerOrder.join(',') === cfg.drawOrder.join(',')) localStorage.removeItem(layerOrderKey);
    else localStorage.setItem(layerOrderKey, JSON.stringify({ cfg: cfg.drawOrder.join(','), order: layerOrder }));
  } catch { /* Not saved: the order still holds until the page is closed. */ }
}

/** The legend slot (0 = above the top row) nearest canvas height y. */
function legendSlotAt(y) {
  const order = legendOrder();
  for (let j = 0; j < order.length; j++) {
    const r = legendRows[order[j]];
    if (r && y < r.y + r.h / 2) return j;
  }
  return order.length;
}

/** The pointer went down on layer k's legend row: a click or the start of a drag. */
function legendPress(k, sp) {
  legendDrag = { k, y0: sp.y, active: false, slot: 0 };
}

/** The pointer moved while a legend row is held (slop: how far before it counts as a drag). */
function legendDragMove(sp, slop) {
  if (!legendDrag.active && Math.abs(sp.y - legendDrag.y0) > slop) {
    legendDrag.active = true;
    hideMapTip();
  }
  if (!legendDrag.active) return;
  const slot = legendSlotAt(sp.y);
  if (slot !== legendDrag.slot) { legendDrag.slot = slot; invalidate(); }
  canvas.classList.add('move');
  setStatus(`Let go to move ${layerTitle(legendDrag.k)} here in the legend (the top row is drawn on top).`);
}

/** The pointer came up after legendPress: true if the row was dragged (and the layer moved). */
function legendDragEnd() {
  const d = legendDrag;
  legendDrag = null;
  if (!d || !d.active) return false;
  canvas.classList.remove('move');
  moveLayer(d.k, d.slot);
  return true;
}

/** Move layer k to legend slot (before that row; the row count = the bottom). */
function moveLayer(k, slot) {
  const order = legendOrder();                 // Top first.
  const from = order.indexOf(k);
  if (from < 0) return;
  if (slot > from) slot--;
  slot = Math.max(0, Math.min(order.length - 1, slot));
  if (slot === from) { setStatus(`${layerTitle(k)} was not moved.`); invalidate(); return; }
  order.splice(from, 1);
  order.splice(slot, 0, k);
  layerOrder = order.reverse();                // Bottom first.
  saveLayerOrder();
  setStatus(`${layerTitle(k)} moved${slot === 0 ? ' to the top' : slot === order.length - 1 ? ' to the bottom' : ''}.  ${LAYER_ORDER_UNDO}`);
  invalidate();
}

/** The layers back in the configuration file's order. */
function resetLayerOrder() {
  if (currentDrawOrder().join(',') === cfg.drawOrder.join(',')) { setStatus("The layers are already in the configuration file's order."); return; }
  layerOrder = [...cfg.drawOrder];
  saveLayerOrder();
  setStatus("The layers are back in the configuration file's order.");
  invalidate();
}

/** While a legend row is dragged: the row shaded and a black line where it will go. */
function drawLegendDropLine(x0, boxW) {
  if (!legendDrag || !legendDrag.active || !legendRows[legendDrag.k]) return;
  const order = legendOrder();
  const last = legendRows[order[order.length - 1]];
  const y = legendDrag.slot < order.length ? legendRows[order[legendDrag.slot]].y : last.y + last.h;
  const r = legendRows[legendDrag.k];
  ctx.fillStyle = 'rgba(0,0,0,0.24)';
  ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.fillStyle = '#000';
  const w = Math.max(2, Math.round(2 * dpr));
  ctx.fillRect(x0 + 2, Math.round(y - w / 2), boxW - 4, w);
}

/** A check box at (x, y): white square, dark border, and a check mark if checked. */
function drawCheckBox(x, y, size, checked) {
  ctx.fillStyle = '#fff';
  ctx.fillRect(x, y, size, size);
  ctx.strokeStyle = 'rgb(80,80,80)';
  ctx.lineWidth = Math.max(1, Math.round(dpr));
  ctx.strokeRect(x + ctx.lineWidth / 2, y + ctx.lineWidth / 2, size - ctx.lineWidth, size - ctx.lineWidth);
  if (!checked) return;
  ctx.strokeStyle = '#000';
  ctx.lineWidth = Math.max(1.5 * dpr, size / 7);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x + size * 0.22, y + size * 0.52);
  ctx.lineTo(x + size * 0.42, y + size * 0.72);
  ctx.lineTo(x + size * 0.78, y + size * 0.28);
  ctx.stroke();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
}

// ---- MapTips (LAYERn_MAPTIP) ----
// While the mouse is within MAPTIP_FEET of a feature of a layer with MAPTIP (shown, and its
// MapTips switched on), a small box above the feature shows its MAPTIP fields side by side on one
// line, in the layer's MAPTIP_COLOR at MAPTIP_OPACITY (default the LEGEND box's white at 78%), with
// the LEGEND box's thin border.  It goes when the mouse moves away, the map moves or the mouse
// leaves the map; near another feature it shows that one.  Only the record under the mouse is read
// from the .DBF (see mapTip in worker.js).  As MainForm.MapTips.vb in DrawMapPC2.
// Each MAPTIP layer's MapTips are switched on or off with the speech bubble in its legend row or
// with Tools > MapTips (one entry per layer, All On, All Off); the switches are kept in this
// browser for each data folder, like the layers' own on/off.  Every MAPTIP layer starts on.
const MAPTIP_SIZE = 1.5;          // The box and its text are this many times as big as in Windows (as the parcels' box in DrawMapWeb2).
const MAPTIP_FONT_SCALE = 0.72 * MAPTIP_SIZE;   // Windows: smaller text than the rest, with little room above and below.
const MAPTIP_FEET = 10;
const MAPTIP_MIN_PX = 4;          // A MapTip reaches at least this many pixels from a point or line.
let mapTip = null;              // {text, x, y (screen, upright), back, lift, key}
let mapTipBusy = false;         // A request is out ...
let mapTipNext = null;          // ... and the latest mouse position waits for it.
let mapTipGen = 0;              // Raised when the box is hidden, so an answer still on its way is dropped.
let mapTipError = false;        // A MapTip problem was shown (once per folder).
let mapTipOn = [];
let mapTipsKey = '';            // localStorage key of the open data folder's MapTip switches.
let legendTipRects = [];        // Per layer: its legend bubble {x, y, w, h}, or null.
let legendTipHover = -1;        // The layer whose bubble the mouse is on, FOLD_HOVER + the layer for its fold arrow, or -1.
const FOLD_HOVER = 1000000;

function hasMapTip(k) { return !!cfg && k >= 0 && k < cfg.layers.length && cfg.layers[k].mapTipFields.length > 0; }
function isMapTipOn(k) { return hasMapTip(k) && (k >= mapTipOn.length || mapTipOn[k]); }
function layerTitle(k) {
  const lc = cfg.layers[k];
  return `${lc.name} (${lc.shapePath.split(/[\\/]/).pop().replace(/\.shp$/i, '')})`;
}

function readMapTipSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(mapTipsKey) || '{}');
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};                          // All on rather than none.
  }
}

function saveMapTipSwitches() {
  const saved = readMapTipSettings();
  cfg.layers.forEach((lc, k) => { if (hasMapTip(k)) saved[layerKey(lc)] = mapTipOn[k]; });
  try {
    localStorage.setItem(mapTipsKey, JSON.stringify(saved));
  } catch (err) {
    showMessage('MapTips', 'The MapTip settings could not be saved in this browser: ' + err.message);
  }
}

/** After loading: the switches, and Tools > MapTips (left out when no layer has MAPTIP). */
function setupMapTips() {
  hideMapTip();
  mapTipError = false;
  const saved = readMapTipSettings();
  mapTipOn = cfg.layers.map((lc) => saved[layerKey(lc)] !== false);
  const items = $('mapTipItems');
  items.replaceChildren();
  const tipLayers = cfg.layers.map((_, k) => k).filter(hasMapTip);
  $('mapTipWrap').hidden = tipLayers.length === 0;
  const item = (text, title, onclick) => {
    const b = Object.assign(document.createElement('button'), { className: 'menuItem', type: 'button', textContent: text, title });
    b.onclick = () => { closeToolsMenu(); onclick(); };
    items.append(b);
    return b;
  };
  for (const k of tipLayers) {
    const b = item(layerTitle(k), `MapTips of ${layerTitle(k)} on or off`, () => setMapTip(k, !isMapTipOn(k)));
    b.classList.add('toggle');
    b.setAttribute('role', 'menuitemcheckbox');
    b.dataset.layer = String(k);
  }
  items.append(Object.assign(document.createElement('hr'), { className: 'menuSep' }));
  item('All On', 'MapTips on for every layer that has them', () => setAllMapTips(true));
  item('All Off', 'MapTips off for every layer that has them', () => setAllMapTips(false));
  updateMapTipItems();
}

function updateMapTipItems() {
  for (const b of $('mapTipItems').querySelectorAll('button[data-layer]')) b.setAttribute('aria-pressed', String(isMapTipOn(+b.dataset.layer)));
}

/** Switch the MapTips of layer k (a MAPTIP layer) on or off, save it, and redraw the legend. */
function setMapTip(k, on) {
  if (!hasMapTip(k)) return;
  mapTipOn[k] = on;
  saveMapTipSwitches();
  hideMapTip();
  updateMapTipItems();
  setStatus(`MapTips ${on ? 'on' : 'off'} for ${layerTitle(k)}.`);
  invalidate();
}

function setAllMapTips(on) {
  if (!data) return;
  cfg.layers.forEach((_, k) => { if (hasMapTip(k)) mapTipOn[k] = on; });
  saveMapTipSwitches();
  hideMapTip();
  updateMapTipItems();
  setStatus(`MapTips ${on ? 'on' : 'off'} for every layer that has them.`);
  invalidate();
}

function hideMapTip() {
  mapTipGen++;
  mapTipNext = null;
  if (mapTip) { mapTip = null; invalidate(); }
}

/** The view a MapTip box belongs to: it goes when the map moves, zooms, turns or is resized. */
function mapTipViewKey() { return `${offsetX},${offsetY},${mapScale},${rotation},${W},${H}`; }

/** The mouse is at map-frame position p: ask the worker for the MapTip there (one request at a time). */
function updateMapTip(p) {
  if (!data || !cfg || mapScale <= 0) return;
  const tips = cfg.layers.map((lc, k) => isMapTipOn(k) && isLayerDrawn(k)
    ? { fields: lc.mapTipFields, fieldNames: lc.mapTipFieldNames, comma: lc.mapTipComma, format: lc.mapTipFormat } : null);
  if (!tips.some((t) => t)) { hideMapTip(); return; }
  if (mapTipBusy) { mapTipNext = p; return; }
  mapTipBusy = true;
  computeTransform(W, H);
  const v = currentView(0, { x: 0, y: 0 });
  const key = mapTipViewKey(), gen = mapTipGen, loaded = data;
  const mpp = metersPerPixel();
  const tolPx = Math.max(mpp > 0 ? MAPTIP_FEET * 0.3048 / mpp : 0, MAPTIP_MIN_PX * dpr);   // At least 4 pixels (as DrawMapPC_Names2).
  const halves = cfg.layers.map((_, k) => dotPixels(k) / 2);
  request('mapTip', { view: v, x: p.x, y: p.y, halves, tolPx, tips }).then((m) => {
    if (data !== loaded || gen !== mapTipGen) return;
    const r = m.result;
    if (!r || key !== mapTipViewKey() || dragging || rotating) {
      if (mapTip) { mapTip = null; invalidate(); }
      return;
    }
    const lc = cfg.layers[r.layerIndex];
    const s = fromFrame({ x: r.x, y: r.y });
    if (mapTip && mapTip.text === r.text && mapTip.x === s.x && mapTip.y === s.y) return;
    mapTip = { text: r.text, x: s.x, y: s.y, key, lift: r.inside ? 12 * dpr : dotPixels(r.layerIndex) / 2,
      back: `rgba(${lc.mapTipColor[0]},${lc.mapTipColor[1]},${lc.mapTipColor[2]},${(lc.mapTipAlpha / 255).toFixed(3)})` };
    invalidate();
  }).catch((err) => {
    if (!mapTipError && data === loaded) { mapTipError = true; showMessage('MapTips', err.message); }
  }).finally(() => {
    mapTipBusy = false;
    if (mapTipNext) { const q = mapTipNext; mapTipNext = null; updateMapTip(q); }
  });
}

/** The screen position (upright) of a map-frame position: the inverse of toFrame. */
function fromFrame(p) {
  if (!rotation) return { x: p.x, y: p.y };
  const a = rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const x = p.x - W / 2, y = p.y - H / 2;
  return { x: W / 2 + x * c - y * s, y: H / 2 + x * s + y * c };
}

/** The MapTip box: centered above the feature, below it if there is no room, kept inside the map. */
function drawMapTip() {
  if (!mapTip) return;
  if (mapTip.key !== mapTipViewKey() || dragging || rotating) { mapTip = null; return; }
  ctx.font = uiFont(MAPTIP_FONT_SCALE);
  ctx.textBaseline = 'middle';
  const pad = 4 * dpr * MAPTIP_SIZE, padY = 2 * dpr * MAPTIP_SIZE, textH = 15 * dpr * MAPTIP_FONT_SCALE;
  const lines = mapTip.text.split('\n');             // First Name's box has three lines.
  const w = Math.ceil(Math.max(...lines.map((t) => ctx.measureText(t).width)) + 2 * pad), h = Math.ceil(textH * lines.length + 2 * padY);
  const lift = mapTip.lift + 4 * dpr;
  let x = Math.round(mapTip.x - w / 2), y = Math.round(mapTip.y - lift - h);
  if (y < 0) y = Math.round(mapTip.y + lift);
  x = Math.max(0, Math.min(W - w, x));
  y = Math.max(0, Math.min(H - h, y));
  ctx.fillStyle = mapTip.back;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.fillStyle = '#000';
  lines.forEach((t, i) => ctx.fillText(t, x + pad, y + padY + textH * (i + 0.5)));
}

/** The layer whose legend MapTip bubble is at canvas position p, or -1. */
function legendTipAt(p) {
  const m = 2 * dpr;
  return legendTipRects.findIndex((r) => r && p.x >= r.x - m && p.x < r.x + r.w + m && p.y >= r.y - m && p.y < r.y + r.h + m);
}

/** The legend bubble: yellow with three dots when on, white with a red slash when off; faded while the layer is hidden. */
function drawMapTipToggle(x, y, size, on, shown) {
  const h = size * 0.72, tail = size * 0.28, rad = size * 0.18;
  ctx.save();
  ctx.globalAlpha = shown ? 1 : 110 / 255;
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + size, y, x + size, y + h, rad);
  ctx.arcTo(x + size, y + h, x, y + h, rad);
  ctx.lineTo(x + size * 0.45, y + h);
  ctx.lineTo(x + size * 0.22, y + h + tail);            // The tail, lower left.
  ctx.lineTo(x + size * 0.25, y + h);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + size, y, rad);
  ctx.closePath();
  ctx.fillStyle = on ? 'gold' : '#fff';
  ctx.fill();
  ctx.strokeStyle = on ? 'rgb(60,60,60)' : 'gray';
  ctx.lineWidth = Math.max(1, dpr);
  ctx.stroke();
  if (on) {
    ctx.fillStyle = 'rgb(60,60,60)';
    const d = Math.max(1.5 * dpr, size * 0.12);
    for (let i = 1; i <= 3; i++) {
      ctx.beginPath();
      ctx.arc(x + size * i / 4, y + h / 2, d / 2, 0, 2 * Math.PI);
      ctx.fill();
    }
  } else {
    ctx.strokeStyle = 'firebrick';
    ctx.lineWidth = Math.max(1.5 * dpr, size / 8);
    ctx.beginPath();
    ctx.moveTo(x + size * 0.1, y + h + tail * 0.5);
    ctx.lineTo(x + size * 0.9, y);
    ctx.stroke();
  }
  ctx.restore();
}

// ---- Bookmarks ----
// Map views the user chose to save under a name.  Each is the visible map area in Lat/Lon, kept in
// this browser's local storage (one list per data folder) so they last from one visit to the next.

function loadBookmarks() {
  try {
    const list = JSON.parse(localStorage.getItem(bookmarkKey) || '[]');
    return Array.isArray(list) ? list.filter((b) => b && typeof b.name === 'string' &&
      [b.minLon, b.minLat, b.maxLon, b.maxLat].every(Number.isFinite) && b.maxLon > b.minLon && b.maxLat > b.minLat) : [];
  } catch {
    return [];
  }
}

function saveBookmarks(list) {
  try {
    localStorage.setItem(bookmarkKey, JSON.stringify(list));
    return true;
  } catch (err) {
    showMessage('Bookmarks', 'The bookmarks could not be saved in this browser: ' + err.message);
    return false;
  }
}

/**
 * Manage Bookmarks: a panel beside the map with the saved views A-Z (click one to zoom to it),
 * New..., Delete and Cancel.  It stays open until Cancel, Esc, choosing it again, or another tool.
 */
let bookmarkSelected = null;            // The name of the bookmark last clicked.
function openBookmarksPanel() {
  closeToolsMenu();
  if (!data) return;
  if (toolWin && toolWin.button === ui.bookmarks) { closeToolWin(); return; }   // Choosing it again ends it.
  const panel = $('bmPanel');
  panel.hidden = false;
  fillBookmarksPanel();
  placePanel(panel);
  openToolWin(panel, ui.bookmarks, () => { panel.hidden = true; });
}

function fillBookmarksPanel() {
  const box = $('bmList');
  box.textContent = '';
  // Named bookmarks A-Z, then the numbered marks in number order.
  const list = loadBookmarks().sort((a, b) => (markNumber(a.name) - markNumber(b.name)) ||
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  if (list.length === 0) box.appendChild(Object.assign(document.createElement('div'), { className: 'mkEmpty', textContent: '(no bookmarks yet: New… saves this view)' }));
  if (!list.some((b) => b.name === bookmarkSelected)) bookmarkSelected = null;
  for (const bm of list) {
    box.appendChild(Object.assign(document.createElement('button'), {
      type: 'button', className: 'mkRow' + (bm.name === bookmarkSelected ? ' selected' : ''), textContent: bm.name,
      title: 'Zoom to this view', onclick: () => { bookmarkSelected = bm.name; fillBookmarksPanel(); zoomToBookmark(bm); } }));
  }
  $('bmPanelDelete').disabled = !bookmarkSelected;
}

function deleteBookmark() {
  const name = bookmarkSelected;
  if (!name || !confirm(`Delete the bookmark "${name}"?`)) return;
  if (saveBookmarks(loadBookmarks().filter((b) => b.name !== name))) setStatus(`Bookmark "${name}" deleted.`);
  removeMark(name);
  bookmarkSelected = null;
  fillBookmarksPanel();
}

function newBookmark() {
  if (!data || mapScale <= 0) return;
  const dlg = $('bmDlg'), input = $('bmName'), note = $('bmNote'), save = $('bmSave');
  input.value = '';
  note.textContent = '';
  save.textContent = 'Save';
  let replaceName = null;               // Set once the user has been told the name is taken.
  input.oninput = () => { replaceName = null; note.textContent = ''; save.textContent = 'Save'; };
  save.onclick = (e) => {
    const name = input.value.trim();
    if (!name) { e.preventDefault(); note.textContent = 'Type a name.'; return; }
    const taken = loadBookmarks().find((b) => b.name.toUpperCase() === name.toUpperCase());
    if (taken && replaceName !== taken.name) {
      e.preventDefault();
      replaceName = taken.name;
      note.textContent = `There is already a bookmark "${taken.name}". Click Replace to save this view in its place.`;
      save.textContent = 'Replace';
    }
  };
  dlg.onclose = () => {
    if (dlg.returnValue !== 'ok') return;
    const name = input.value.trim();
    if (!name) return;
    computeTransform(W, H);
    const a = screenToLatLon({ x: 0, y: 0 }), c = screenToLatLon({ x: W, y: H });
    const list = loadBookmarks().filter((b) => b.name.toUpperCase() !== name.toUpperCase());
    removeMark(name);
    list.push({ name, minLon: Math.min(a.lon, c.lon), minLat: Math.min(a.lat, c.lat), maxLon: Math.max(a.lon, c.lon), maxLat: Math.max(a.lat, c.lat) });
    if (saveBookmarks(list)) setStatus(`Bookmark "${name}" saved.`);
    bookmarkSelected = name;
    if (!$('bmPanel').hidden) fillBookmarksPanel();
  };
  $('bmCancel').onclick = () => dlg.close('cancel');   // Not a submit button, so Enter saves.
  dlg.returnValue = '';
  dlg.showModal();
  input.focus();
}


// ---- Mark Here (as DrawMapPC2): the Bookmarks panel's Mark Here saves the view under the next
// number and marks the center of the map with that number in a red circle.  The numbers go up
// from one visit to the next: the next number is kept with the marks in this browser.
let marks = { next: 1, points: {} };    // points: {name: [lon, lat]}.
function marksKey() { return bookmarkKey.replace(/^drawmap\.bookmarks:/, 'drawmap.marks:'); }
function markNumber(name) { return /^\d+$/.test(name) ? Number(name) : 0; }
function loadMarks() {
  let m = {};
  try { m = JSON.parse(localStorage.getItem(marksKey()) || '{}') || {}; } catch { m = {}; }
  const points = {};
  if (m.points && typeof m.points === 'object') {
    for (const [name, p] of Object.entries(m.points)) if (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) points[name] = p;
  }
  let next = Number.isInteger(m.next) && m.next > 0 ? m.next : 1;
  for (const name of Object.keys(points)) next = Math.max(next, markNumber(name) + 1);   // Never below a number used.
  marks = { next, points };
}
function saveMarks() {
  try { localStorage.setItem(marksKey(), JSON.stringify(marks)); } catch { /* The bookmark is saved; only its dot is lost. */ }
}
/** A bookmark deleted or replaced: its mark goes too. */
function removeMark(name) {
  const key = Object.keys(marks.points).find((k) => k.toUpperCase() === name.toUpperCase());
  if (key === undefined) return;
  delete marks.points[key];
  saveMarks();
  invalidate();
}
function markHere() {
  if (!data || mapScale <= 0) return;
  const list = loadBookmarks();
  let n = marks.next;
  while (list.some((b) => b.name === String(n))) n++;
  const name = String(n);
  computeTransform(W, H);
  const a = screenToLatLon({ x: 0, y: 0 }), c = screenToLatLon({ x: W, y: H }), mid = screenToLatLon({ x: W / 2, y: H / 2 });
  list.push({ name, minLon: Math.min(a.lon, c.lon), minLat: Math.min(a.lat, c.lat), maxLon: Math.max(a.lon, c.lon), maxLat: Math.max(a.lat, c.lat) });
  if (!saveBookmarks(list)) return;
  marks.points[name] = [mid.lon, mid.lat];
  marks.next = n + 1;
  saveMarks();
  bookmarkSelected = name;
  if (!$('bmPanel').hidden) fillBookmarksPanel();
  setStatus(`Mark ${name} saved at the center of the map.`);
  invalidate();
}
/** Each mark: its number in white on a red circle with a white edge. */
function drawMarks() {
  const names = Object.keys(marks.points);
  if (names.length === 0 || mapScale <= 0) return;
  ctx.save();
  ctx.font = uiFont(1.1, true);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textH = 16 * dpr;
  for (const name of names) {
    const [lon, lat] = marks.points[name];
    const s = toScreen(lon, lat), x = s.x + dragOffset.x, y = s.y + dragOffset.y;
    const r = Math.max(ctx.measureText(name).width, textH) / 2 + 3 * dpr;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r, 0, 0, 2 * Math.PI);
    ctx.fillStyle = '#ff0000';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    uprightAt(x, y, () => ctx.fillText(name, x, y + dpr));
  }
  ctx.restore();
}

/** Show the bookmark's area, as large as it fits in the map. */
function zoomToBookmark(bm) {
  if (!data) return;
  computeTransform(W, H);
  const w = (bm.maxLon - bm.minLon) * cosLat * mapScale, h = (bm.maxLat - bm.minLat) * mapScale;   // Its size now, in pixels.
  if (!(w > 0 && h > 0)) return;
  centerLon = (bm.minLon + bm.maxLon) / 2;
  centerLat = (bm.minLat + bm.maxLat) / 2;
  setZoom(zoomFactor * Math.min(W / w, H / h));
  setStatus(`Bookmark "${bm.name}"`);
}

// A panel opens the first time at the top right of the map; the user can move it by its title bar (mouse or finger), and it
// opens again where it was left.
const panelPos = {};
function placePanel(panel) {
  const r = panel.getBoundingClientRect(), pos = panelPos[panel.id];
  let x, y;
  if (pos) ({ x, y } = pos);
  else { const m = $('mapArea').getBoundingClientRect(); x = m.right - r.width - 12; y = m.top + 48; }
  panel.style.left = Math.round(Math.max(0, Math.min(x, innerWidth - r.width))) + 'px';
  panel.style.top = Math.round(Math.max(0, Math.min(y, innerHeight - r.height))) + 'px';
}
for (const panel of document.querySelectorAll('.toolPanel')) {
  const head = panel.querySelector('.mkHead');
  let grab = null;
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = panel.getBoundingClientRect();
    grab = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    head.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  head.addEventListener('pointermove', (e) => {
    if (!grab) return;
    panelPos[panel.id] = { x: e.clientX - grab.dx, y: e.clientY - grab.dy };
    placePanel(panel);
  });
  const end = () => { grab = null; };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
}
// ---- Tools: the drop-down list of Shortcuts, ID, MapTips and Bookmarks ----
function openToolsMenu() {
  ui.toolsMenu.hidden = false;
  ui.tools.setAttribute('aria-expanded', 'true');
}
function closeToolsMenu() {
  ui.toolsMenu.hidden = true;
  for (const w of ui.toolsMenu.querySelectorAll('.subWrap.open')) w.classList.remove('open');
  ui.tools.setAttribute('aria-expanded', 'false');
}
// MapTips opens its list to the right:
// when the mouse is over them, or a click or tap.  The lists it is inside stay open.
for (const w of ui.toolsMenu.querySelectorAll('.subWrap')) {
  const openThis = () => {
    for (const o of ui.toolsMenu.querySelectorAll('.subWrap.open')) if (o !== w && !o.contains(w)) o.classList.remove('open');
    w.classList.add('open');
    // No room on the right (Tools is near the right edge): the list opens to the left instead.
    const list = w.querySelector(':scope > .subMenu');
    list.classList.remove('toLeft');
    if (list.getBoundingClientRect().right > innerWidth - 2) list.classList.add('toLeft');
  };
  w.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') openThis(); });
  w.querySelector('.subHead').addEventListener('click', openThis);
}
// The mouse over a plain item closes the list open beside it.
for (const b of ui.toolsMenu.querySelectorAll(':scope > button, .subMenu > button')) {
  const list = b.parentElement;
  b.addEventListener('pointerenter', () => { for (const o of list.querySelectorAll('.subWrap.open')) o.classList.remove('open'); });
}
ui.tools.onclick = () => {
  if (!data) return;
  if (ui.toolsMenu.hidden) openToolsMenu();
  else closeToolsMenu();
};
ui.bookmarks.onclick = openBookmarksPanel;
$('bmPanelNew').onclick = newBookmark;
$('bmPanelMark').onclick = markHere;
$('bmPanelDelete').onclick = deleteBookmark;
$('bmPanelCancel').onclick = closeToolWin;
$('bmPanelClose').onclick = closeToolWin;

// ======================================================================================
// Tools stay on until Esc, their Cancel button, choosing them again, or choosing another tool.
// Map tools (Window, Drag, ID) stay on after each use.  Window tools (Name, Bookmarks) stay open
// beside the map after each pick, ready for the next one.  Only one tool is on at a time.  Zoom, pan,
// <Prev and Next> leave the tool on, and so do the Least and Most popular lists.
let toolWin = null;                     // The open window tool: {el, button, close}, or null.

/** Note el as the open window tool of button (choosing button again or another tool closes it). */
function openToolWin(el, button, close) {
  closeToolWin();
  toolWin = { el, button, close };
  button.setAttribute('aria-pressed', 'true');
}

/** Close the open window tool (First Name, Bookmarks); true if one was open. */
function closeToolWin() {
  if (!toolWin) return false;
  const w = toolWin;
  toolWin = null;
  w.button.setAttribute('aria-pressed', 'false');
  w.close();
  return true;
}

/** End every tool except keep's (the toolbar button or Tools item just chosen; its own click turned it on or off). */
function endOtherTools(keep) {
  if (idMode && keep !== ui.id) setIdMode(false);
  if (dragMode && keep !== ui.drag) setDragMode(false);
  if (zoomWindowMode && keep !== ui.zoomWindow) setZoomWindowMode(false);
  if (toolWin && toolWin.button !== keep) closeToolWin();
  if (rotateMode && keep !== ui.rotate) setRotateMode(false);
}

/** A round step (1, 2 or 5 times a power of 10) of about range / count. */
function niceStep(range, count) {
  if (range <= 0) return 1;
  const raw = range / count, p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (raw <= m * p) return m * p;
  return 10 * p;
}

document.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#toolsWrap')) return;
  if (!ui.toolsMenu.hidden) closeToolsMenu();
});

async function chooseFolder() {
  if (canPickFolder) {
    let folder;
    try {
      folder = await pickFolder();
    } catch (err) {
      if (err.name !== 'AbortError') showMessage('DrawMap', 'The folder cannot be opened: ' + err.message);
      return;
    }
    await openFolder(folder);
  } else {
    $('folderInput').click();
  }
}
ui.open.onclick = chooseFolder;
$('btnStartOpen').onclick = chooseFolder;
$('folderInput').onchange = (e) => {
  if (e.target.files.length > 0) openFolder(folderFromFileList(e.target.files));
  e.target.value = '';
};

/** Open a sample data set published with the page (data/<name>/). */
async function openSample(name) {
  let folder;
  try {
    folder = sampleFolder(name);
    await folder.list();
  } catch (err) {
    showMessage('DrawMap', `The sample data "${name}" cannot be opened: ${err.message}`);
    return;
  }
  await openFolder(folder);
}
$('btnSample').onclick = () => openSample('us');


new ResizeObserver(invalidate).observe($('mapArea'));
window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener?.('change', invalidate);

// ---- Start: reopen the folder of the last visit if the browser allows it. ----
async function start() {
  setZoom(1);
  $('browserNote').hidden = canPickFolder;
  const params = new URLSearchParams(location.search);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (local && params.has('testdata')) {
    const m = await import('./testhooks.js?v=16');
    m.install({ openFolder, request, namesRequest, getState, setView, invalidate });
    return;
  }
  // ?data=<name> opens a sample data set published with the page (e.g. ?data=maine).
  if (params.get('data')) {
    await openSample(params.get('data'));
    return;
  }
  const stored = await storedFolder();
  if (!stored) return;
  if (await stored.granted()) {
    try { await openFolder(await stored.open()); return; } catch { /* Ask with the button below. */ }
  }
  const btn = $('btnReopen');
  btn.textContent = `Open "${stored.name}" again`;
  $('reopenRow').hidden = false;
  btn.onclick = async () => {
    try {
      await openFolder(await stored.open());
    } catch (err) {
      showMessage('DrawMap', err.message);
    }
  };
}


// ======================================================================================
// The Name button on the map (First Name): how popular a first name is, state by state (as MainForm.Names.vb
// and MainForm.NamesChart.vb in DrawMapPC_Names2).
//
//   It works on the polygon layer with LAYERn_NAMES_FILE (namesworker.js reads that file, at the
//   first use in a visit).  The window asks for a name, girls or boys, and a year or a range of years,
//   and stays open:
//
//   1 Map:     the states are shaded light to dark in up to five groups with about the same number
//              of states each; the legend gives each group's range.  The shade is the babies per
//              10,000 of that sex (so big and small states compare fairly), the name's rank in the
//              state, or the number of babies.  A gray state had fewer than 5 such babies in each
//              year: the Social Security file leaves those out, so the number is not known (not 0).
//   2 Details: with the mouse over a state a box shows its babies, rank and share.
//   3 Trend:   Show opens a chart of every year in the file with the state at the center of the map, and
//              while that is its only state the chart follows the map: move the map and it changes to
//              the state now at the center.  A click on a state adds its line and ends the
//              following; clicks on more states add theirs (up to six), a click on one of them takes
//              it off.  The key gives each state's babies in the years shown on the map.  Each state
//              keeps its color while it is in the chart and is outlined in that color on the map.
//              Save CSV downloads the figures; Cancel closes the chart (the shading stays) until the
//              next Show.
//
//   Names joined with + are added together as if they were one name (Catherine + Katherine).
//   Changing any setting redraws the map at once.  Cancel, Esc or another tool ends First Name and
//   gives the map its own colors back.
const NAME_BOYS = 0, NAME_GIRLS = 1;
const NAME_SHARE = 0, NAME_RANK = 1, NAME_COUNT = 2;
// One hue, light to dark (a lighter shade = less popular); gray = too few to be in the file.
const NAME_SHADES = ['#CCE3FD', '#84B9F3', '#338CED', '#1B64BE', '#0E3D7E'];
const NAME_TOO_FEW = '#D0D0D0';
const NAME_MAX_SERIES = 6;
// The chart lines' colors, in this order: neighbors in the list can be told apart by color-blind readers too.
const NAME_SERIES_COLORS = ['#257DE0', '#F47230', '#00B894', '#F2A600', '#EE7FAC', '#008A17'];
const NAME_INK = 'rgb(25,25,25)';
// Top name by state: a color for each of the names that are first in the most states, light enough for the name written on it; then gray, the others.
const TOP_FILLS = ['#7CB1EC', '#F8AA83', '#66D4BF', '#F7CA66', '#F5B2CD', '#66B974', '#AF95DF', '#C2A68C', '#D0D0D0'];
let topOn = false;                  // The map shows the top name of each state.
let topYear = 0, topSex = NAME_GIRLS;
let topTables = {};                 // Per sex, from namesworker.js: {names, top, color}, for every year.
let topSpots = null;                // Per state on the map: where its name goes: {lon, lat, wide (degrees of longitude), area}.
let topSeq = 0;                     // Raised with each change (and on closing), so an older answer is dropped.
let topTip = { key: '', text: '' }; // The last box under the mouse.
let topLabels = [];                 // The names written on the map at the last drawing: [{state, name}].

let nameLayer = -1;                 // The layer with NAMES_FILE (and the file found), or -1.
let nameIdx = null;                 // From namesworker.js: {firstYear, lastYear, states, numNames, ...}.
let nameReading = null;             // The names file being read (a Promise), or null.
let nameStateOf = [];               // Per feature of the layer: its state in nameIdx.states, or -1.
let namesOn = false;                // A name is shown on the map.
let nameFill = null;                // Per feature: its shade (null = not filled).
let nameLegend = [];                // The legend lines under the layer: {label, fill} (fill null = text only).
let nameStats = [];                 // Per state of nameIdx: {count, total, rank}.
let nameIds = [], nameTitle = '', nameSex = NAME_GIRLS, nameYear0 = 0, nameYear1 = 0, nameShow = NAME_COUNT;
const NAME_START_FROM = 2000, NAME_START_TO = 2025;    // The years the window opens with the first time (kept within the names file's years).
let nameLastText = '', nameLastFrom = NAME_START_FROM, nameLastTo = NAME_START_TO, nameFilling = false;
let nameSeq = 0;                    // Raised with each search, so an older answer is dropped.
const NAME_ALL_STATES = -2;          // In the chart: all the states added together (as in namesworker.js).
let nameChart = [];                 // The states in the trend chart: {state, slot, years, parts}.
let nameChartFollows = false;       // The chart shows the state at the center of the map (no state was clicked yet).
let nameChartListed = false;        // It shows the state (or All) of a name clicked in the Least or Most popular list: Show replaces it.
let nameFollowing = false, nameFollowedAt = '';    // Looking up the state at the center; the center last looked up.
let nameTipBusy = false, nameTipNext = null;

// ---- The names worker ----
let namesWorker = null;
const namesPending = new Map();
let namesNextId = 1;
function namesRequest(type, payload) {
  if (!namesWorker) {
    namesWorker = new Worker(new URL('./namesworker.js?v=16', import.meta.url), { type: 'module' });
    namesWorker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') { ui.progress.value = m.percent; return; }
      const p = namesPending.get(m.id);
      if (!p) return;
      namesPending.delete(m.id);
      if (m.type.endsWith('Error')) p.reject(new Error(m.message)); else p.resolve(m);
    };
    namesWorker.onerror = (e) => console.error('Names worker error', e.message);
  }
  const id = namesNextId++;
  return new Promise((resolve, reject) => {
    namesPending.set(id, { resolve, reject });
    namesWorker.postMessage({ ...payload, type, id });
  });
}

/** After loading: First Name... is available when a polygon layer has LAYERn_NAMES_FILE and the file was found. */
function setupNames() {
  nameLayer = cfg.layers.findIndex((lc, k) => lc.namesFile && lc.namesDesc && /^POLYGON/.test(data.layers[k].shapeType));
  const why = nameLayer >= 0 ? ''
    : cfg.layers.some((lc) => lc.namesFile) ? 'The layer with NAMES_FILE must be a polygon layer of states' : 'Not set up in the config file (LAYERn_NAMES_FILE)';
  ui.firstName.title = why || 'Shade the states by how popular a first name is; point at a state for its figures, click it for its trend';
  ui.least.title = why || 'List the names and their number of babies, the fewest first';
  ui.most.title = why || 'List the names and their number of babies, the most first';
  ui.moves.title = why || 'List the names that rose or fell the most from the first year to the last';
  ui.top.title = why || "Color the states by their most popular girls' or boys' name, year by year";
  ui.compare.title = why || "Compare two girls' or two boys' names, year by year";
  ui.birth.title = why || 'When the people with a name were born, and so about how old they are';
  ui.part.title = why || 'List or map the names that start or end with some letters';
  ui.news.title = why || 'List the names that are in the file for the first time, or the last time, in the years you choose';
}

/** A new folder: First Name starts again (the names file is read again if it is another one). */
function resetNames() {
  if (toolWin && (toolWin.button === ui.firstName || toolWin.button === ui.top)) closeToolWin();
  closeCompare();
  closeBirth();
  closeNameList();
  clearNames();
  nameIdx = null;
  nameReading = null;
  nameStateOf = [];
  nameLayer = -1;
  topTables = {};
  topSpots = null;
}

/** Read the names file and the layer's state field, at the first use.  False if it failed (the message was shown). */
async function readNames() {
  if (nameIdx) return true;
  if (!nameReading) {
    const loaded = data;
    nameReading = (async () => {
      const lc = cfg.layers[nameLayer];
      ui.progress.value = 0;
      ui.progress.hidden = false;
      setStatus(`Reading the names file ${lc.namesFile.split(/[\\/]/).pop()}...`);
      try {
        const idx = await namesRequest('load', { desc: lc.namesDesc });
        const texts = (await request('featureTexts', { k: nameLayer, field: lc.namesField })).texts;
        if (data !== loaded) return false;
        const at = new Map(idx.states.map((s, i) => [s, i]));
        const stateOf = texts.map((t) => (t === null ? -1 : at.has(t.trim().toUpperCase()) ? at.get(t.trim().toUpperCase()) : -1));
        if (!stateOf.some((s) => s >= 0)) throw new Error(`${lc.name}: no value of the field ${lc.namesField} is a state of the names file.`);
        nameIdx = idx;
        nameStateOf = stateOf;
        setStatus(`${idx.numNames.toLocaleString()} names, ${idx.firstYear} to ${idx.lastYear}, read in ${(Math.max(0.1, idx.ms / 1000)).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s.`);
        return true;
      } catch (err) {
        if (data === loaded) { setStatus(loadStatus); showMessage('First Name', err.message); }
        return false;
      } finally {
        ui.progress.hidden = true;
        nameReading = null;
        askLaterLayers();               // Those that waited.
      }
    })();
  }
  return nameReading;
}

/** The Name button: open the window (choosing it again closes it and ends First Name). */
async function openFirstName() {
  if (!data || nameLayer < 0) return;
  if (toolWin && toolWin.button === ui.firstName) { closeToolWin(); return; }
  endOtherTools(ui.firstName);
  const panel = $('fnPanel'), input = $('fnText');
  input.value = nameLastText;
  $(nameSex === NAME_GIRLS ? 'fnGirls' : 'fnBoys').checked = true;
  $('fnShow').selectedIndex = nameShow;
  for (const id of ['fnFrom', 'fnTo', 'fnGo']) $(id).disabled = true;
  $('fnFrom').value = nameLastFrom;
  $('fnTo').value = nameLastTo;
  $('fnInfo').textContent = 'Reading the names file...';
  panel.hidden = false;
  placePanel(panel);
  openToolWin(panel, ui.firstName, () => {
    panel.hidden = true;
    nameLastText = input.value;
    clearNames();
    canvas.focus();
  });
  input.focus();
  input.select();
  if (!(await readNames())) { if (toolWin && toolWin.el === panel) closeToolWin(); return; }
  if (!toolWin || toolWin.el !== panel) return;              // Closed meanwhile.
  setNameYearRange('fn');
  $('fnInfo').textContent = `${nameIdx.numNames.toLocaleString()} names, ${nameIdx.firstYear} to ${nameIdx.lastYear}.`;
  $('fnGo').disabled = false;
}

/** The year in a box, kept within the file's years (other when it is not a number). */
function nameYearIn(box, other) {
  const v = Math.round(Number(box.value));
  return Math.max(nameIdx.firstYear, Math.min(nameIdx.lastYear, box.value.trim() && Number.isFinite(v) ? v : other));
}

/** A year is being typed: it counts once it is a whole year of the file (the arrow keys always give one). */
function nameYearTyped(win, first) {
  const v = $(win + (first ? 'From' : 'To')).value;
  if (/^\d{4}$/.test(v) && Number(v) >= nameIdx.firstYear && Number(v) <= nameIdx.lastYear) nameYearChanged(win, first);
}

/** A year was changed in the First Name window (win 'fn'), in the Least or Most popular list ('nl') or in Compare names ('cp'): the years are
 *  kept in order, and the same in all of them.  While both are the same year, the first year takes the second along. */
function nameYearChanged(win, first) {
  if (nameFilling) return;
  let from = nameYearIn($(win + 'From'), nameLastFrom), to = nameYearIn($(win + 'To'), nameLastTo);
  if (first && (nameLastFrom === nameLastTo || from > to)) to = from;
  if (!first && to < from) from = to;
  putNameYears(from, to);
  if (from === nameLastFrom && to === nameLastTo) return;    // Already shown.
  nameLastFrom = from;
  nameLastTo = to;
  findName(false);
  updateNameList();
  showCompared();
}

/** Put the years in the First Name window and in the list. */
function putNameYears(from, to) {
  for (const win of ['fn', 'nl', 'cp']) {
    for (const [id, year] of [[win + 'From', from], [win + 'To', to]]) if ($(id).value !== String(year)) $(id).value = year;
  }
}

/** The names file has been read: let a window's boxes take its years. */
function setNameYearRange(win) {
  [nameLastFrom, nameLastTo] = currentNameYears();
  for (const id of [win + 'From', win + 'To']) {
    const n = $(id);
    n.min = nameIdx.firstYear;
    n.max = nameIdx.lastYear;
    n.disabled = false;
  }
  putNameYears(nameLastFrom, nameLastTo);
}

/** Show the name in the window on the map.  asked: the Show button (listPlace: a name chosen in the Least or Most popular
 *  list, which keeps the keyboard, and the state the list is for or NAME_ALL_STATES); otherwise a setting changed, which only matters once a name is shown. */
async function findName(asked, listPlace = null) {
  if (nameFilling || !nameIdx || (!asked && !namesOn)) return;
  const problem = await setName(asked ? $('fnText').value : nameTitle, $('fnGirls').checked ? NAME_GIRLS : NAME_BOYS,
    nameYearIn($('fnFrom'), nameLastFrom), nameYearIn($('fnTo'), nameLastTo), $('fnShow').selectedIndex);
  if (problem === null) return;                              // A newer search came meanwhile.
  if (asked && listPlace === null) $('fnText').select();
  $('fnInfo').textContent = problem || await nameSummary();
  if (!problem && asked) { if (listPlace === null) startNameChart(); else startListedChart(listPlace); }
  if (!problem) showPrompt('First Name: point at a state for its figures; click it for its trend chart.  Esc ends it.');
}

/** Look up the name(s) and shade the map.  Returns '' or why nothing changed (null: dropped for a newer search). */
async function setName(text, sex, y0, y1, show) {
  const asked = text.split(/[+,]/).map((t) => t.trim()).filter((t) => t.length > 0);
  if (asked.length === 0) return 'Type a first name.';
  const seq = ++nameSeq;
  const look = await namesRequest('lookup', { names: asked });
  if (seq !== nameSeq) return null;
  if (look.unknown.length) return `Not in the names file: ${look.unknown.join(', ')}.  It has only names given to 5 or more babies in a state in one year.`;
  const res = await namesRequest('stats', { ids: look.ids, sex, y0, y1 });
  if (seq !== nameSeq || !toolWin || toolWin.button !== ui.firstName) return null;
  nameIds = look.ids;
  nameTitle = look.spelled.join(' + ');
  nameSex = sex; nameYear0 = y0; nameYear1 = y1; nameShow = show;
  nameStats = res.stats;
  shadeStates();
  namesOn = true;
  if (!isLayerVisible(nameLayer)) toggleLayer(nameLayer);     // Turned off in the legend: on again, or nothing would show.
  hideMapTip();
  invalidate();
  for (const s of nameChart.slice()) {                        // The chart follows the name.
    const years = (await namesRequest('years', { ids: nameIds, sex: nameSex, state: s.state })).years;
    if (nameIds !== look.ids) return null;                  // A newer search takes over.
    s.years = years;
  }
  updateNameChart();
  invalidate();
  return '';
}

function nameValue(st, show = nameShow) { return show === NAME_RANK ? st.rank : show === NAME_COUNT ? st.count : (st.total > 0 ? st.count * 10000 / st.total : 0); }
function nameSexWord() { return nameSex === NAME_GIRLS ? 'girls' : 'boys'; }
function nameYearsText() { return String(nameYear0) + (nameYear1 > nameYear0 ? '-' + nameYear1 : ''); }
function nameMeasureText() { return nameShow === NAME_RANK ? 'Rank among ' + nameSexWord() : nameShow === NAME_COUNT ? 'Number of babies' : 'Babies per 10,000 ' + nameSexWord(); }
/** A number with N decimals, with commas. */
function nameNum(v, decimals) { return v.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }); }
/** A share with as many decimals as its size needs. */
function nameShareText(v) { return nameNum(v, v >= 10 ? 1 : 2); }
function namePer10000(st) { return st.total > 0 ? st.count * 10000 / st.total : 0; }

/** The highest value of each group: values (in order) split in up to groups parts of about the same size. */
function nameGroups(values, groups) {
  const tops = [];
  if (!values.length) return tops;
  for (let k = 1; k <= groups; k++) {
    const v = values[Math.max(0, Math.ceil(values.length * k / groups) - 1)];
    if (!tops.length || v > tops[tops.length - 1]) tops.push(v);
  }
  return tops;
}

/** nameFill and nameLegend from nameStats: the states on the map that have the name, in up to five groups of about the same size. */
function shadeStates() {
  const onMap = [...new Set(nameStateOf.filter((s) => s >= 0))];
  const values = onMap.filter((s) => nameStats[s].count > 0).map((s) => nameValue(nameStats[s])).sort((a, b) => a - b);
  const tops = nameGroups(values, NAME_SHADES.length), n = tops.length;
  const shadeOf = (group) => {
    // Spread over the shades; a rank is the other way round (1 is the darkest).
    const shade = n === 1 ? 2 : Math.round(group * (NAME_SHADES.length - 1) / (n - 1));
    return NAME_SHADES[nameShow === NAME_RANK ? NAME_SHADES.length - 1 - shade : shade];
  };
  nameFill = nameStateOf.map((s) => {
    if (s < 0 || nameStats[s].total === 0) return null;      // No data for this place.
    if (nameStats[s].count === 0) return NAME_TOO_FEW;
    const v = nameValue(nameStats[s]);
    return shadeOf(tops.findIndex((t) => v <= t));
  });
  nameVersion++;                                             // The map is drawn again with the new shades.
  const title = nameTitle.length > 40 ? nameTitle.slice(0, 39) + '...' : nameTitle;
  nameLegend = [{ label: `${title}, ${nameSexWord()}, ${nameYearsText()}`, fill: null }, { label: nameMeasureText(), fill: null }];
  const dec = nameShow !== NAME_SHARE ? 0 : values.length && values[values.length - 1] < 10 ? 2 : 1;
  const rows = [];
  for (let k = 0; k < n; k++) {
    const under = k === 0 ? -Infinity : tops[k - 1];
    const lo = nameNum(values.find((v) => v > under), dec), hi = nameNum(tops[k], dec);
    rows.push({ fill: shadeOf(k), label: lo === hi ? lo : `${lo} - ${hi}` });
  }
  if (nameShow !== NAME_RANK) rows.reverse();                 // The most popular first.
  nameLegend.push(...rows);
  if (onMap.some((s) => nameStats[s].total > 0 && nameStats[s].count === 0)) {
    nameLegend.push({ fill: NAME_TOO_FEW, label: 'Fewer than 5' + (nameYear1 > nameYear0 ? ' in every year' : '') });
  }
}

/** The window's text about the name shown: the whole country (every state in the file), and the top state. */
async function nameSummary() {
  const shown = nameStats.map((_, s) => s).filter((s) => nameStats[s].count > 0);
  if (!shown.length) {
    const other = (await namesRequest('stats', { ids: nameIds, sex: 1 - nameSex, y0: nameYear0, y1: nameYear1 })).stats.some((st) => st.count > 0);
    return `No state has 5 or more ${nameSexWord()} named ${nameTitle} in ${nameYear1 > nameYear0 ? 'any year of ' : ''}${nameYearsText()}.` +
      (other ? `  There are ${nameSex === NAME_GIRLS ? 'boys' : 'girls'} with the name.` : '  Try other years.');
  }
  let top, topText;
  if (nameShow === NAME_RANK) {
    top = shown.slice().sort((a, b) => nameStats[a].rank - nameStats[b].rank || namePer10000(nameStats[b]) - namePer10000(nameStats[a]))[0];
    topText = 'rank ' + nameNum(nameStats[top].rank, 0);
  } else if (nameShow === NAME_COUNT) {
    top = shown.slice().sort((a, b) => nameStats[b].count - nameStats[a].count)[0];
    topText = nameNum(nameStats[top].count, 0) + ' babies';
  } else {
    top = shown.slice().sort((a, b) => namePer10000(nameStats[b]) - namePer10000(nameStats[a]))[0];
    topText = nameShareText(namePer10000(nameStats[top])) + ' per 10,000';
  }
  let t = `${nameTitle}, ${nameSexWord()}, ${nameYearsText()}: ${nameNum(shown.reduce((s, i) => s + nameStats[i].count, 0), 0)} babies in ${shown.length} of the ` +
    `${nameStats.filter((st) => st.total > 0).length} states in the file. Highest: ${nameIdx.states[top]} (${topText}).`;
  const onMap = new Set(nameStateOf);
  const offMap = shown.filter((s) => !onMap.has(s)).map((s) => nameIdx.states[s]);
  if (offMap.length > 0 && offMap.length <= 6) t += `  Not on this map: ${offMap.join(', ')}.`;
  if (!isLayerVisible(nameLayer)) t += '  Check the states layer in the legend to see them.';
  return t;
}

/** First Name ends: the map gets its own colors back and the chart closes. */
function clearNames() {
  closeNameChart();
  nameSeq++;
  if (!namesOn) return;
  namesOn = false;
  nameFill = null;
  nameVersion++;
  nameLegend = [];
  hideMapTip();
  showPrompt('');
  invalidate();
}

/** The figures of a state, for the box under the mouse (lines joined with \n). */
function nameTipText(state) {
  if (state < 0 || nameStats[state].total === 0) return 'No name data here';
  const st = nameStats[state];
  const what = `\n${nameTitle}, ${nameSexWord()}, ${nameYearsText()}`;
  if (st.count === 0) return `${nameIdx.states[state]}: fewer than 5 babies${nameYear1 > nameYear0 ? ' in every year' : ''}${what}`;
  return `${nameIdx.states[state]}: ${nameNum(st.count, 0)} babies, rank ${nameNum(st.rank, 0)}\n${nameShareText(namePer10000(st))} per 10,000 ${nameSexWord()}${what}`;
}

/** The state feature of the names layer at a Lat/Lon, or -1 (a state not in the names file counts as none). */
async function stateFeatureAt(lon, lat) {
  const f = (await request('polygonAt', { k: nameLayer, view: { kx: 1, ky: 1, ox: 0, oy: 0 }, x: lon, y: -lat })).feature;
  return f >= 0 && nameStateOf[f] >= 0 ? f : -1;
}

/** The feature of the names layer under map-frame position p, or -1. */
async function nameFeatureAt(p) {
  if (!isLayerDrawn(nameLayer)) return -1;
  computeTransform(W, H);
  return (await request('polygonAt', { k: nameLayer, view: currentView(0, { x: 0, y: 0 }), x: p.x, y: p.y })).feature;
}

/** The mouse over the map while a name is shown: the box with the state's figures. */
function updateNameTip(p) {
  if (nameTipBusy) { nameTipNext = p; return; }
  nameTipBusy = true;
  const key = mapTipViewKey(), gen = mapTipGen;
  nameFeatureAt(p).then(async (f) => {
    const text = f < 0 ? '' : topOn ? await topTipText(nameStateOf[f]) : namesOn ? nameTipText(nameStateOf[f]) : '';
    if (!(namesOn || topOn) || gen !== mapTipGen || key !== mapTipViewKey() || dragging || rotating) return;
    if (f < 0) { if (mapTip) { mapTip = null; invalidate(); } return; }
    const s = fromFrame(p);
    if (mapTip && mapTip.text === text && mapTip.x === s.x && mapTip.y === s.y) return;
    mapTip = { text, x: s.x, y: s.y, key, lift: 12 * dpr, back: 'rgba(255,255,255,0.92)' };
    invalidate();
  }).catch(() => {}).finally(() => {
    nameTipBusy = false;
    if (nameTipNext) { const q = nameTipNext; nameTipNext = null; if (namesOn || topOn) updateNameTip(q); }
  });
}

/** The line of a state for the chart, in the first color not in use; null if the name changed or First Name ended meanwhile. */
async function nameSeriesOf(state) {
  const ids = nameIds;                                       // A new list with each search.
  const features = nameStateOf.map((s, i) => (s === state ? i : -1)).filter((i) => i >= 0);
  const [years, parts] = await Promise.all([
    namesRequest('years', { ids: nameIds, sex: nameSex, state }).then((r) => r.years),
    request('featureParts', { k: nameLayer, features }).then((r) => r.parts),
  ]);
  return ids === nameIds && namesOn ? { state, slot: 0, years, parts } : null;
}

/** Show was pressed: the chart opens with the state at the center of the map (unless states were already clicked). */
function startNameChart() {
  if (nameChart.length > 0 && !nameChartFollows && !nameChartListed) return;
  nameChartFollows = true;
  nameChartListed = false;
  nameFollowedAt = '';
  followMapCenter();
}

/** A name was clicked in the Least or Most popular list: the chart shows the list's state (or NAME_ALL_STATES), so its count
 *  is the one in the list.  With that in the chart already, the chart stays as it is (the name changed in it). */
async function startListedChart(state) {
  if (nameChart.some((s) => s.state === state)) return;
  nameChartFollows = false;
  const ids = nameIds, f = await stateFeatureAt(centerLon, centerLat);
  if (ids !== nameIds || !namesOn) return;                   // Another name was chosen meanwhile.
  if (f >= 0 && nameStateOf[f] === state) {                  // The state at the center: as after Show.
    nameChart = [];
    startNameChart();
    return;
  }
  const s = await nameSeriesOf(state);
  if (!s) return;
  nameChart = [s];
  nameChartListed = true;
  openNameChart();
  updateNameChart();
}

function nameStateText(state) { return state === NAME_ALL_STATES ? 'All' : nameIdx.states[state]; }

/** The map moved, or a name was shown: the chart changes to the state now at the center of the map.
 *  Where there is no state (the sea, Canada) it keeps the last one. */
async function followMapCenter() {
  if (nameFollowing) return;                                 // It looks again at the center when it is done.
  nameFollowing = true;
  try {
    for (;;) {
      const at = `${centerLon},${centerLat},${nameSeq}`;
      if (!nameChartFollows || !namesOn || !data || at === nameFollowedAt || !isLayerDrawn(nameLayer)) return;
      const f = await stateFeatureAt(centerLon, centerLat);
      if (!nameChartFollows || !namesOn) return;
      if (f >= 0 && !(nameChart.length === 1 && nameChart[0].state === nameStateOf[f])) {
        const s = await nameSeriesOf(nameStateOf[f]);
        if (!s) continue;                                    // The name changed: again.
        if (!nameChartFollows) return;
        nameChart = [s];
        openNameChart();
        updateNameChart();
      }
      nameFollowedAt = at;
    }
  } finally {
    nameFollowing = false;
  }
}

/** A click on the map while a name is shown: the state there goes in the trend chart, or out of it. */
async function nameClick(p) {
  const f = await nameFeatureAt(p);
  if (f < 0 || nameStateOf[f] < 0 || !namesOn) return;
  const state = nameStateOf[f];
  const at = nameChart.findIndex((s) => s.state === state);
  const keepIt = nameChartFollows && nameChart.length === 1 && at === 0;
  nameChartFollows = nameChartListed = false;                // The states in the chart are now the ones clicked.
  let problem = '';
  if (keepIt) {
    // The state the chart opened with: a click keeps it there.
  } else if (at >= 0) {
    nameChart.splice(at, 1);
  } else if (nameChart.length >= NAME_MAX_SERIES) {
    problem = `The chart holds ${NAME_MAX_SERIES} states.  Click one of them on the map to take it off, or press Clear.`;
  } else {
    const s = await nameSeriesOf(state);
    if (!s || nameChart.length >= NAME_MAX_SERIES || nameChart.some((o) => o.state === state)) return;
    while (nameChart.some((o) => o.slot === s.slot)) s.slot++;
    nameChart.push(s);
  }
  if (nameChart.length > 0) openNameChart();
  updateNameChart();
  if (problem) $('fnChartInfo').textContent = problem;
}

function nameChartText() {
  const what = nameMeasureText();
  return `${nameTitle}, ${nameSexWord()}: ${what[0].toLowerCase()}${what.slice(1)}, by year\n` +
    (nameChartFollows ? "Follows the state at the map's center.  Click states to compare them."
      : (nameChart.some((s) => s.state === NAME_ALL_STATES) ? 'All: the states added together.  ' : '') + 'Click a state to add it, or again to take it off.  A gap: fewer than 5 babies.');
}

function openNameChart() {
  const panel = $('fnChartPanel');
  if (!panel.hidden) return;
  panel.hidden = false;
  const m = $('mapArea').getBoundingClientRect(), r = panel.getBoundingClientRect();
  if (!panelPos.fnChartPanel) panelPos.fnChartPanel = { x: m.right - r.width - 8, y: m.bottom - r.height - 8 };
  placePanel(panel);
}

function closeNameChart() {
  $('fnChartPanel').hidden = true;
  nameChartFollows = false;           // Closed: it stays closed until the next Show.
  if (!nameChart.length && trendView.hover < 0) return;
  nameChart = [];                     // The outlines on the map go too.
  trendView.hover = -1;
  invalidate();
}

function updateNameChart() {
  if (!$('fnChartPanel').hidden) {
    $('fnChartInfo').textContent = nameChartText();
    drawNameChart();
  }
  invalidate();
}

/** The states in the chart, outlined in their colors on the map (with a white edge). */
function drawNameStates() {
  if (!namesOn || !nameChart.length || !isLayerDrawn(nameLayer)) return;
  ctx.save();
  ctx.lineJoin = 'round';
  for (const s of nameChart) {
    ctx.beginPath();
    for (const part of s.parts) {
      for (let i = 0; i < part.length; i += 2) {
        const q = toScreen(part[i], part[i + 1]);
        if (i === 0) ctx.moveTo(q.x + dragOffset.x, q.y + dragOffset.y); else ctx.lineTo(q.x + dragOffset.x, q.y + dragOffset.y);
      }
    }
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 6 * dpr;
    ctx.stroke();
    ctx.strokeStyle = NAME_SERIES_COLORS[s.slot];
    ctx.lineWidth = 3 * dpr;
    ctx.stroke();
  }
  ctx.restore();
}

/** The charts on the screen: what the drawing below needs to know of each.  series: {state, slot, years, title (Compare names: the line's
 *  name)}; y0, y1: the years in the pale band, and of the counts in the key; hover: the year under the mouse, or -1. */
const trendView = {
  canvas: $('fnChartCanvas'), emptyText: 'Click a state on the map.', hover: -1,
  get open() { return !$('fnChartPanel').hidden; }, get series() { return nameChart; }, get show() { return nameShow; }, get y0() { return nameYear0; }, get y1() { return nameYear1; },
};
function seriesText(s) { return s.title ?? nameStateText(s.state); }
/** The same, short enough for the right edge of the chart. */
function seriesShortText(s) { const t = seriesText(s); return t.length > 14 ? t.slice(0, 13) + '…' : t; }
function seriesCount(s, y0, y1) { return s.years.slice(y0 - nameIdx.firstYear, y1 - nameIdx.firstYear + 1).reduce((sum, y) => sum + y.count, 0); }

/** The babies of a line in the chart's years ("<5": too few in every year to be in the file). */
function nameKeyCount(s, view = trendView) {
  const n = view.keyAll ? seriesCount(s, nameIdx.firstYear, nameIdx.lastYear) : seriesCount(s, view.y0, view.y1);      // keyAll: of every year (Birth year).
  return n > 0 ? nameNum(n, 0) : '<5';
}

/** The chart's frame: plot area (device pixels), scales and number format. */
function nameChartFrame(view, c, g, textH) {
  const y0 = nameIdx.firstYear, y1 = nameIdx.lastYear, u = dpr;
  const values = view.series.flatMap((s) => s.years.filter((st) => st.count > 0).map((st) => nameValue(st, view.show)));
  const isRank = view.show === NAME_RANK;
  const most = values.length ? Math.max(...values) : 1;
  // The key: each state with its babies in the years shown on the map, on a second line where they do not fit on one.
  const keys = [];
  let keyX = 0, keyLine = 0;
  for (const s of view.series) {
    const text = `${seriesText(s)} (${nameKeyCount(s, view)})`, w = 21 * u + g.measureText(text).width;
    if (keyX > 0 && keyX + w > c.width - 66 * u) { keyX = 0; keyLine++; }
    keys.push({ s, text, x: keyX, line: keyLine });
    keyX += w + 16 * u;
  }
  const keyH = (keyLine + 1) * textH;
  const rows = Math.max(2, Math.min(5, Math.floor((c.height - keyH - textH - 28 * u) / (textH * 1.5))));   // Fewer grid lines in a low window, so their numbers do not touch.
  let stepV = niceStep(most, rows);
  if (view.show !== NAME_SHARE) stepV = Math.max(1, stepV);
  const topV = Math.max(stepV, Math.ceil(most / stepV - 1e-9) * stepV);
  const dec = view.show !== NAME_SHARE || stepV >= 1 ? 0 : stepV >= 0.1 ? 1 : stepV >= 0.01 ? 2 : 3;
  const left = g.measureText(nameNum(topV, dec)).width + 14 * u;
  const top = keyH + 16 * u, right = Math.max(...['WW', ...view.series.map(seriesShortText)].map((s) => g.measureText(s).width)) + 18 * u, bottom = textH + 12 * u;
  const plot = { left, top, width: Math.max(10, c.width - left - right), height: Math.max(10, c.height - top - bottom) };
  plot.right = plot.left + plot.width; plot.bottom = plot.top + plot.height;
  return {
    plot, keys, y0, y1, topV, stepV, dec, isRank,
    px: (year) => plot.left + (year - y0) / Math.max(1, y1 - y0) * plot.width,
    py: (v) => (isRank ? plot.top + (v - 1) / Math.max(1, topV - 1) * plot.height : plot.bottom - v / topV * plot.height),
  };
}

function nameChartContext(c) {
  const g = c.getContext('2d');
  const fontPx = parseFloat(getComputedStyle(c).fontSize) || 13;
  g.font = `${fontPx * dpr}px ${getComputedStyle(c).fontFamily}`;
  g.textBaseline = 'top';
  return { g, textH: fontPx * 1.25 * dpr };
}

function drawNameChart(view = trendView) {
  const c = view.canvas;
  if (!view.open || !nameIdx) return;
  const d = window.devicePixelRatio || 1;
  c.width = Math.max(1, Math.round(c.clientWidth * d));
  c.height = Math.max(1, Math.round(c.clientHeight * d));
  const { g, textH } = nameChartContext(c), u = dpr;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  if (!view.series.length) {
    g.fillStyle = 'dimgray';
    g.fillText(view.emptyText, 10 * u, 10 * u);
    return;
  }
  const fr = nameChartFrame(view, c, g, textH), P = fr.plot;
  const line = (x0, y0, x1, y1) => { g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
  // The key: a short line and the state, across the top.
  for (const k of fr.keys) {
    const kx = P.left + k.x, ky = 6 * u + k.line * textH;
    g.strokeStyle = NAME_SERIES_COLORS[k.s.slot];
    g.lineWidth = 3 * u;
    line(kx, ky + textH / 2, kx + 16 * u, ky + textH / 2);
    g.fillStyle = NAME_INK;
    g.fillText(k.text, kx + 21 * u, ky);
  }
  // The years searched (a band), the value lines and their labels, the year axis.
  const b0 = Math.max(P.left, fr.px(view.y0 - 0.5)), b1 = Math.min(P.right, fr.px(view.y1 + 0.5));
  if (view.y0 > fr.y0 || view.y1 < fr.y1) { g.fillStyle = '#F0F0F0'; g.fillRect(b0, P.top, Math.max(2 * u, b1 - b0), P.height); }
  g.lineWidth = 1;
  for (let k = 0; k <= Math.round(fr.topV / fr.stepV); k++) {
    const v = fr.isRank && k === 0 ? 1 : k * fr.stepV;
    if (fr.isRank && k > 0 && v <= 1) continue;
    const y = Math.round(fr.py(v)) + 0.5;
    g.strokeStyle = '#E7E7E7';
    line(P.left, y, P.right, y);
    const t = nameNum(v, fr.dec);
    g.fillStyle = '#666';
    g.fillText(t, P.left - 6 * u - g.measureText(t).width, y - textH / 2);
  }
  g.strokeStyle = '#C2C2C2';
  line(P.left, Math.round(P.bottom) + 0.5, P.right, Math.round(P.bottom) + 0.5);
  const yearStep = Math.max(1, niceStep(fr.y1 - fr.y0, Math.max(2, Math.floor(P.width / (g.measureText('0000').width * 2.5)))));
  for (let y = Math.ceil(fr.y0 / yearStep) * yearStep; y <= fr.y1; y += yearStep) {
    const x = Math.round(fr.px(y)) + 0.5;
    line(x, P.bottom, x, P.bottom + 4 * u);
    const t = String(y);
    g.fillStyle = '#666';
    g.fillText(t, x - g.measureText(t).width / 2, P.bottom + 6 * u);
  }
  // The lines, with a gap where the name has no figure (fewer than 5 that year).
  g.lineJoin = 'round';
  g.lineCap = 'round';
  for (const s of view.series) {
    g.strokeStyle = g.fillStyle = NAME_SERIES_COLORS[s.slot];
    g.lineWidth = 2 * u;
    let run = [];
    for (let i = 0; i <= s.years.length; i++) {
      if (i < s.years.length && s.years[i].count > 0) { run.push([fr.px(fr.y0 + i), fr.py(nameValue(s.years[i], view.show))]); continue; }
      if (run.length > 1) { g.beginPath(); g.moveTo(run[0][0], run[0][1]); for (const q of run.slice(1)) g.lineTo(q[0], q[1]); g.stroke(); }
      if (run.length === 1) { g.beginPath(); g.arc(run[0][0], run[0][1], 2.5 * u, 0, 2 * Math.PI); g.fill(); }
      run = [];
    }
  }
  drawNameChartEnds(view, g, fr, textH);
  if (view.hover >= fr.y0 && view.hover <= fr.y1) drawNameChartYear(view, g, fr, c.width, textH);
}

/** The state at the right end of each line that reaches the last years, moved apart so they do not overlap. */
function drawNameChartEnds(view, g, fr, textH) {
  const u = dpr, P = fr.plot, ends = [];
  for (const s of view.series) {
    let last = -1;
    for (let i = s.years.length - 1; i >= 0; i--) if (s.years[i].count > 0) { last = i; break; }
    if (last >= 0 && last >= s.years.length - 3) ends.push({ s, y: fr.py(nameValue(s.years[last], view.show)) - textH / 2 });
  }
  if (!ends.length) return;
  ends.sort((a, b) => a.y - b.y);
  const gap = textH * 0.9, ys = ends.map((e) => e.y);
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + gap);
  ys[ys.length - 1] = Math.min(ys[ys.length - 1], P.bottom - textH * 0.6);
  for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.min(ys[i], ys[i + 1] - gap);
  ends.forEach((e, i) => {
    g.fillStyle = NAME_SERIES_COLORS[e.s.slot];
    g.beginPath(); g.arc(P.right + 6.5 * u, ys[i] + textH / 2, 2.5 * u, 0, 2 * Math.PI); g.fill();
    g.fillStyle = NAME_INK;
    g.fillText(seriesShortText(e.s), P.right + 11 * u, ys[i]);
  });
}

/** The mouse on the chart: a line at its year, a dot on each line, and the year's figures in a box. */
function drawNameChartYear(view, g, fr, width, textH) {
  const u = dpr, P = fr.plot, hx = Math.round(fr.px(view.hover)) + 0.5;
  g.strokeStyle = 'rgb(120,120,120)';
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(hx, P.top); g.lineTo(hx, P.bottom); g.stroke();
  const rows = [{ text: String(view.hover), slot: -1 }];
  for (const s of view.series) {
    const st = s.years[view.hover - nameIdx.firstYear];
    let t = seriesText(s) + '  ';
    if (st.total === 0) t += 'no data';
    else if (st.count === 0) t += 'fewer than 5';
    else {
      t += view.show === NAME_SHARE ? nameShareText(namePer10000(st)) : nameNum(nameValue(st, view.show), 0);
      const cy = fr.py(nameValue(st, view.show));
      g.fillStyle = '#fff'; g.beginPath(); g.arc(hx, cy, 6 * u, 0, 2 * Math.PI); g.fill();
      g.fillStyle = NAME_SERIES_COLORS[s.slot]; g.beginPath(); g.arc(hx, cy, 4 * u, 0, 2 * Math.PI); g.fill();
    }
    rows.push({ text: t, slot: s.slot });
  }
  const w = Math.max(...rows.map((r) => g.measureText(r.text).width)) + 26 * u, h = rows.length * textH * 1.1 + 8 * u;
  const bx = hx + 10 * u + w <= width ? hx + 10 * u : Math.max(0, hx - 10 * u - w), by = P.top + 2 * u;
  g.fillStyle = 'rgba(255,255,255,0.94)';
  g.fillRect(bx, by, w, h);
  g.strokeStyle = 'rgb(150,150,150)';
  g.strokeRect(Math.round(bx) + 0.5, Math.round(by) + 0.5, Math.round(w), Math.round(h));
  rows.forEach((r, i) => {
    const ry = by + 4 * u + i * textH * 1.1;
    if (r.slot >= 0) {
      g.strokeStyle = NAME_SERIES_COLORS[r.slot];
      g.lineWidth = 3 * u;
      g.beginPath(); g.moveTo(bx + 6 * u, ry + textH / 2); g.lineTo(bx + 16 * u, ry + textH / 2); g.stroke();
      g.lineWidth = 1;
    }
    g.fillStyle = NAME_INK;
    g.fillText(r.text, bx + (r.slot >= 0 ? 20 : 6) * u, ry);
  });
}

function nameChartPointer(view, e) {
  if (!view.series.length || !nameIdx) return;
  const c = view.canvas, r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  const { g, textH } = nameChartContext(c);
  const fr = nameChartFrame(view, c, g, textH), x = (e.clientX - r.left) * d, span = fr.y1 - fr.y0;
  const year = x < fr.plot.left - 4 * dpr || x > fr.plot.right + 4 * dpr ? -1
    : fr.y0 + Math.max(0, Math.min(span, Math.round((x - fr.plot.left) / fr.plot.width * span)));
  if (year === view.hover) return;
  view.hover = year;
  drawNameChart(view);
}

/** Save CSV: every year of each state in the chart, as a download. */
function saveNameCsv() {
  if (!nameChart.length) return;
  let s = 'Name,Sex,State,Year,Babies,Per_10000,Rank\r\n';
  const q = (t) => (/[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
  for (const ser of nameChart) {
    ser.years.forEach((st, i) => {
      s += `${q(nameTitle)},${nameSex === NAME_GIRLS ? 'F' : 'M'},${nameStateText(ser.state)},${nameIdx.firstYear + i}`;
      s += st.count === 0 ? ',,,\r\n' : `,${st.count},${namePer10000(st).toFixed(4)},${st.rank}\r\n`;
    });
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([s], { type: 'text/csv' }));
  a.download = 'DrawMap_FirstName.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

ui.firstName.onclick = openFirstName;
$('fnGo').onclick = (e) => { e.preventDefault(); findName(true); };
$('fnPanel').addEventListener('keydown', (e) => {            // Not map shortcuts; Enter anywhere in the window is Show (on a button it presses that button).
  e.stopPropagation();
  if (e.key === 'Escape') { e.preventDefault(); closeToolWin(); }
  else if (e.key === 'Enter' && !e.target.closest('button') && !$('fnGo').disabled) {
    e.preventDefault();
    if (e.target.type === 'number') nameYearChanged('fn', e.target.id === 'fnFrom');      // A year just typed counts.
    findName(true);
  }
});
$('fnGirls').onchange = $('fnBoys').onchange = () => findName(false);
$('fnShow').onchange = () => findName(false);
for (const win of ['fn', 'nl', 'cp']) {
  $(win + 'From').oninput = () => nameYearTyped(win, true);
  $(win + 'To').oninput = () => nameYearTyped(win, false);
  $(win + 'From').onchange = () => nameYearChanged(win, true);
  $(win + 'To').onchange = () => nameYearChanged(win, false);
}
$('fnCancel').onclick = closeToolWin;
$('fnClose').onclick = closeToolWin;
$('fnChartCanvas').addEventListener('pointermove', (e) => nameChartPointer(trendView, e));
$('fnChartCanvas').addEventListener('pointerdown', (e) => nameChartPointer(trendView, e));
$('fnChartCanvas').addEventListener('pointerleave', () => { if (trendView.hover >= 0) { trendView.hover = -1; drawNameChart(); } });
$('fnChartClear').onclick = () => { nameChartFollows = false; nameChart = []; trendView.hover = -1; updateNameChart(); };
$('fnChartSave').onclick = saveNameCsv;
$('fnChartCancel').onclick = $('fnChartClose').onclick = () => { closeNameChart(); canvas.focus(); };
new ResizeObserver(() => drawNameChart()).observe($('fnChartCanvas'));

// ======================================================================================
// The three buttons on the map, at its upper left corner (as MainForm.NameButtons.vb in DrawMapPC_Names2):
//
//   Name            The First Name window (above).
//   Least popular   A list of every name with its number of babies, the fewest first.
//   Most popular    The same list, the most first.
//
//   The lists use the years of the First Name window (2000 to 2025 until they are changed) and change
//   with them.  They start with the state at the center of the map (All, the states added together,
//   where there is none); the box at the top picks another.  Name above the list sorts it by name, A-Z,
//   and Z-A when clicked again; Count sorts it by the counts, and the other way round when
//   clicked again.  Opening the list again, or changing between Least and Most popular, starts with that list's own order.  Equal counts are in A-Z order.  A name is
//   in the file only for the states and years in which 5 or more babies got it, so the counts leave
//   out the smaller ones.  A click on a name (or the arrow keys) shows it on the map with its trend
//   chart, through the First Name window.  Choosing the same button again, Cancel or Esc closes the
//   list; First Name stays as it is.  Only the rows in sight are in the page: a list can have
//   tens of thousands.
//
//   Rising / Falling is the same list of the names that went up, or down, the most from the first of the years to the last:
//   each name's babies in the two years, and the change in babies per 10,000 of that sex, by which the list is sorted (big and
//   small states, and years with more or fewer births, compare fairly).  <5: too few to be in the file, counted as none.
//
//   Starts / Ends with is the same list of only the names that start with some letters, end with some, or both.  Show puts all of them
//   on the map, added together as if they were one name, as Mar* or *lyn; those can be typed in the other windows too.
//
//   New / Vanished is the same list of the names whose first year in the file (New), or last (Vanished), is one of the years chosen, with that
//   year and their babies in all the years.  Names there in the file's first year are not new; those there in its last have not vanished.
const LIST_ROW_PX = 21;
let nameListMost = false;           // The open list shows the most popular first (Rising / Falling: the names that rose).
let nameListMoves = false;          // The open list is Rising / Falling.
let nameListPart = false;           // The open list is Starts / Ends with.
let nameListNews = false;           // The open list is New / Vanished (nameListMost: New).
let nameListRows = [];              // [{name, count}], in the order shown; Rising / Falling: {name, from, to, change}; New / Vanished: {name, year, count}.
let nameListSort = 0;               // 0 = by count, 2 = by count the other way round, 1 = by name A-Z, -1 = Z-A.
let nameListAt = -1;                // The row chosen, or -1.
let nameListSeq = 0;                // Raised with each filling (and on closing), so an older answer is dropped.
let nameListTyped = '', nameListTypedAt = 0;

function nameListOpen() { return !$('nlPanel').hidden; }

/** The years to list, within the names file's. */
function currentNameYears() {
  return [nameLastFrom, nameLastTo].map((y) => Math.max(nameIdx.firstYear, Math.min(nameIdx.lastYear, y)));
}

async function showNameList(most, moves = false, part = false, news = false) {
  if (!data || nameLayer < 0) return;
  if (nameListOpen()) {
    if (nameListMoves === moves && nameListPart === part && nameListNews === news && (moves || part || news || nameListMost === most)) { closeNameList(); return; }  // The same button again closes the list.
    nameListMost = most;
    nameListMoves = moves;
    nameListPart = part;
    nameListNews = news;
    nameListSort = 0;
    showNameListTitle();
    if (part) $('nlStart').focus();
    await updateNameList();
    return;
  }
  nameListMost = most;
  nameListMoves = moves;
  nameListPart = part;
  nameListNews = news;
  nameListSort = 0;
  showNameListTitle();
  nameListRows = [];
  nameListAt = -1;
  const panel = $('nlPanel'), place = $('nlPlace'), seq = ++nameListSeq;
  $(nameSex === NAME_GIRLS ? 'nlGirls' : 'nlBoys').checked = true;
  place.replaceChildren();
  place.disabled = $('nlFrom').disabled = $('nlTo').disabled = true;
  $('nlFrom').value = nameLastFrom;
  $('nlTo').value = nameLastTo;
  $('nlInfo').textContent = 'Reading the names file...';
  panel.hidden = false;
  showListButtons();
  if (!panelPos.nlPanel) {                                   // The first time: beside the buttons.
    const r = $('nameButtons').getBoundingClientRect();
    panelPos.nlPanel = { x: r.right + 8, y: r.top };
  }
  placePanel(panel);
  drawNameList();
  $(part ? 'nlStart' : 'nlList').focus();
  if (!(await readNames())) { if (seq === nameListSeq) closeNameList(); return; }
  if (seq !== nameListSeq) return;                           // Closed meanwhile.
  const f = await stateFeatureAt(centerLon, centerLat);
  if (seq !== nameListSeq) return;
  place.append(...['All', ...nameIdx.states].map((t) => new Option(t, t)));
  place.selectedIndex = f >= 0 ? nameStateOf[f] + 1 : 0;     // The state at the center of the map, or All where there is none.
  place.disabled = false;
  setNameYearRange('nl');
  await updateNameList();
}

function showNameListTitle() {
  $('nlTitle').textContent = nameListPart ? 'Starts / Ends with' : nameListNews ? (nameListMost ? 'New names' : 'Vanished names') : nameListMoves ? (nameListMost ? 'Rising names' : 'Falling names') : nameListMost ? 'Most popular names' : 'Least popular names';
  showListButtons();
  $('nlPanel').classList.toggle('moves', nameListMoves || nameListNews);     // Wider, with more columns.
  $('nlPanel').classList.toggle('part', nameListPart);
  $('nlPart').hidden = $('nlGo').hidden = !nameListPart;
  $('nlDirs').hidden = $('nlYear1').hidden = !nameListMoves && !nameListNews;
  $('nlYear0').hidden = !nameListMoves;
  $('nlRisingText').textContent = nameListNews ? 'New' : 'Rising';
  $('nlFallingText').textContent = nameListNews ? 'Vanished' : 'Falling';
  $(nameListMost ? 'nlRising' : 'nlFalling').checked = true;
  $('nlByCount').title = nameListNews ? 'Sort by the babies in all the years of the file; again to reverse' : nameListMoves ? 'Sort by the change in babies per 10,000 of that sex; again to reverse' : 'Sort by the number of babies; again to reverse';
  showNameListSort();
}

/** The button of the open list is down. */
function showListButtons() {
  const open = nameListOpen();
  ui.least.setAttribute('aria-pressed', String(open && !nameListMoves && !nameListPart && !nameListNews && !nameListMost));
  ui.most.setAttribute('aria-pressed', String(open && !nameListMoves && !nameListPart && !nameListNews && nameListMost));
  ui.moves.setAttribute('aria-pressed', String(open && nameListMoves));
  ui.part.setAttribute('aria-pressed', String(open && nameListPart));
  ui.news.setAttribute('aria-pressed', String(open && nameListNews));
}

/** Rising or Falling (New or Vanished) was chosen. */
function chooseMoves(rising) {
  nameListMost = rising;
  nameListSort = 0;
  showNameListTitle();
  return updateNameList();
}

/** The arrow is on the button the list is sorted by: up = A-Z or the fewest first, down = Z-A or the most first. */
function showNameListSort() {
  $('nlByName').textContent = 'Name' + (nameListSort === 1 ? ' ▲' : nameListSort === -1 ? ' ▼' : '');
  const biggestFirst = nameListMoves || nameListNews ? nameListSort === 0 : nameListMostFirst();
  $('nlByCount').textContent = (nameListMoves ? 'Change' : nameListNews ? 'Babies' : 'Count') + (Math.abs(nameListSort) === 1 ? '' : biggestFirst ? ' ▼' : ' ▲');
}

/** By count: the most first? */
function nameListMostFirst() { return nameListMost !== (nameListSort === 2); }

/** Name or Count was clicked: the new nameListSort. */
function sortNameList(sort) {
  nameListSort = sort;
  showNameListSort();
  return updateNameList();
}

function closeNameList() {
  if (!nameListOpen()) return false;
  nameListSeq++;
  $('nlPanel').hidden = true;
  showListButtons();
  canvas.focus();
  return true;
}

/** Fill the list for its state, girls or boys, and the current years (nothing if it is not open). */
async function updateNameList() {
  const place = $('nlPlace');
  if (!nameListOpen() || !nameIdx || place.disabled) return;
  const [y0, y1] = currentNameYears(), seq = ++nameListSeq;
  if (nameListMoves) { await updateMoves(place.selectedIndex - 1, y0, y1, seq); return; }
  if (nameListNews) { await updateNews(place.selectedIndex - 1, y0, y1, seq); return; }
  const part = nameListPart ? { start: partText('nlStart'), end: partText('nlEnd') } : undefined, none = nameListPart && !part.start && !part.end;
  $('nlGo').disabled = true;                                 // Until the list is there.
  const r = none ? { names: [] } : await namesRequest('totals', { state: place.selectedIndex - 1, sex: $('nlGirls').checked ? NAME_GIRLS : NAME_BOYS, y0, y1, most: nameListMostFirst(), sort: nameListSort === 2 ? 0 : nameListSort, part });
  if (seq !== nameListSeq) return;
  nameListRows = r.names.map((name, i) => ({ name, count: r.counts[i] }));
  nameListAt = -1;
  $('nlList').scrollTop = 0;
  drawNameList();
  $('nlGo').disabled = !nameListRows.length;
  $('nlInfo').textContent = none ? 'Type the first or the last letters.' : `${y0 === y1 ? y0 : `${y0} to ${y1}`}: ${nameNum(nameListRows.length, 0)} ${part && nameListRows.length === 1 ? 'name' : 'names'}`
    + (part ? partBabies(r) : '');
}

/** The letters typed in a box of Starts / Ends with. */
function partText(id) { return $(id).value.replace(/[^\p{L}]/gu, ''); }

/** The babies with the names listed, and their share of that sex. */
function partBabies(r) {
  const n = r.counts.reduce((sum, c) => sum + c, 0), share = r.total > 0 ? n * 100 / r.total : 0;
  return n === 0 ? '' : `\n${nameNum(n, 0)} babies, ${share < 0.01 ? 'under 0.01' : nameShareText(share)}% of the ${$('nlGirls').checked ? 'girls' : 'boys'}`;
}

/** Show: all the names listed on the map, added together as if they were one name. */
function showListedPart() {
  if (!nameListPart || $('nlGo').disabled) return;
  nameListAt = -1;
  drawNameList();
  return showListedName(partTitle());
}
function partTitle() {
  const s = partText('nlStart');
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() + '*' + partText('nlEnd').toLowerCase();
}

/** Fill the Rising / Falling list. */
async function updateMoves(state, y0, y1, seq) {
  const sex = $('nlGirls').checked ? NAME_GIRLS : NAME_BOYS;
  const r = y0 < y1 ? await namesRequest('moves', { state, sex, y0, y1, rising: nameListMost, sort: nameListSort }) : { names: [] };
  if (seq !== nameListSeq) return;
  nameListRows = r.names.map((name, i) => ({ name, from: r.from[i], to: r.to[i], change: r.changes[i] }));
  nameListAt = -1;
  $('nlList').scrollTop = 0;
  $('nlYear0').textContent = y0;
  $('nlYear1').textContent = y1;
  drawNameList();
  $('nlInfo').textContent = y0 < y1 ? `${nameNum(nameListRows.length, 0)} names ${nameListMost ? 'rose' : 'fell'}, per 10,000 ${sex === NAME_GIRLS ? 'girls' : 'boys'}` : 'Choose two different years.';
}

/** Fill the New / Vanished list. */
async function updateNews(state, y0, y1, seq) {
  const r = await namesRequest('news', { state, sex: $('nlGirls').checked ? NAME_GIRLS : NAME_BOYS, y0, y1, isNew: nameListMost, sort: nameListSort });
  if (seq !== nameListSeq) return;
  nameListRows = r.names.map((name, i) => ({ name, year: r.years[i], count: r.counts[i] }));
  nameListAt = -1;
  $('nlList').scrollTop = 0;
  $('nlYear1').textContent = nameListMost ? 'First' : 'Last';
  drawNameList();
  $('nlInfo').textContent = `${y0 === y1 ? y0 : `${y0} to ${y1}`}: ${nameNum(nameListRows.length, 0)} ${nameListMost ? 'new' : 'vanished'} ${nameListRows.length === 1 ? 'name' : 'names'}\n` +
    'Babies: all years.  Under 5 in a state: not in the file.';
}

/** The figures of a row of the list, from left to right. */
function listFigures(r) {
  if (r.year !== undefined) return [String(r.year), nameNum(r.count, 0)];
  if (r.change === undefined) return [nameNum(r.count, 0)];
  const few = (n) => (n > 0 ? nameNum(n, 0) : '<5');
  return [few(r.from), few(r.to), (r.change < 0 ? '−' : '+') + nameShareText(Math.abs(r.change))];
}

/** Put the rows in sight in the page. */
function drawNameList() {
  const box = $('nlList'), rows = $('nlRows');
  rows.style.height = nameListRows.length * LIST_ROW_PX + 'px';
  const first = Math.max(0, Math.floor(box.scrollTop / LIST_ROW_PX) - 2);
  const last = Math.min(nameListRows.length, first + Math.ceil(box.clientHeight / LIST_ROW_PX) + 4);
  const out = [];
  for (let i = first; i < last; i++) {
    const row = document.createElement('div');
    row.className = 'nlRow' + (i === nameListAt ? ' selected' : '');
    row.id = 'nlRow' + i;
    row.dataset.i = i;
    row.style.top = i * LIST_ROW_PX + 'px';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(i === nameListAt));
    row.setAttribute('aria-posinset', i + 1);
    row.setAttribute('aria-setsize', nameListRows.length);
    row.append(Object.assign(document.createElement('span'), { textContent: nameListRows[i].name }),
      ...listFigures(nameListRows[i]).map((t) => Object.assign(document.createElement('span'), { textContent: t })));
    out.push(row);
  }
  rows.replaceChildren(...out);
  if (nameListAt >= first && nameListAt < last) box.setAttribute('aria-activedescendant', 'nlRow' + nameListAt);
  else box.removeAttribute('aria-activedescendant');
}

/** Choose row i: scroll to it and show its name on the map. */
function chooseListedName(i) {
  if (!nameListRows.length) return;
  nameListAt = Math.max(0, Math.min(nameListRows.length - 1, i));
  const box = $('nlList'), top = nameListAt * LIST_ROW_PX;
  if (top < box.scrollTop) box.scrollTop = top;
  else if (top + LIST_ROW_PX > box.scrollTop + box.clientHeight) box.scrollTop = top + LIST_ROW_PX - box.clientHeight;
  drawNameList();
  showListedName(nameListRows[nameListAt].name);
}

/** Put the name in the First Name window (opened if need be) and show it.  The list keeps the keyboard. */
async function showListedName(name) {
  if (!toolWin || toolWin.button !== ui.firstName) {
    await openFirstName();                                   // At once: the names were read for the list.
    if (!toolWin || toolWin.button !== ui.firstName) return;
    if (nameListAt < 0 ? name !== partTitle() : nameListRows[nameListAt].name !== name) return;    // Another row was chosen meanwhile.
  }
  $('fnText').value = name;
  $($('nlGirls').checked ? 'fnGirls' : 'fnBoys').checked = true;
  if (nameListOpen()) (nameListAt < 0 ? $('nlStart').value ? $('nlStart') : $('nlEnd') : $('nlList')).focus();
  await findName(true, $('nlPlace').selectedIndex > 0 ? $('nlPlace').selectedIndex - 1 : NAME_ALL_STATES);
}

/** The arrow keys, Page Up/Down, Home and End choose a row; letters go to the next name that starts with them. */
function nameListKey(e) {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const page = Math.max(1, Math.floor($('nlList').clientHeight / LIST_ROW_PX) - 1), at = nameListAt;
  const to = { ArrowDown: at + 1, ArrowUp: Math.max(0, at - 1), PageDown: Math.max(0, at) + page, PageUp: at - page, Home: 0, End: nameListRows.length - 1 }[e.key];
  if (to !== undefined) {
    e.preventDefault();
    chooseListedName(to);
  } else if (/^\p{L}$/u.test(e.key)) {
    e.preventDefault();
    const now = performance.now(), more = now - nameListTypedAt < 1000;
    nameListTyped = (more ? nameListTyped : '') + e.key.toUpperCase();
    nameListTypedAt = now;
    const n = nameListRows.length, from = more ? Math.max(0, at) : at + 1;
    for (let k = 0; k < n; k++) {
      const i = (from + k) % n;
      if (nameListRows[i].name.toUpperCase().startsWith(nameListTyped)) { chooseListedName(i); break; }
    }
  }
}

ui.least.onclick = () => showNameList(false);
ui.most.onclick = () => showNameList(true);
$('nlRising').onchange = $('nlFalling').onchange = () => chooseMoves($('nlRising').checked);
$('nlPlace').onchange = updateNameList;
$('nlGirls').onchange = $('nlBoys').onchange = updateNameList;
ui.moves.onclick = () => showNameList(true, true);
ui.part.onclick = () => showNameList(true, false, true);
ui.news.onclick = () => showNameList(true, false, false, true);
$('nlStart').oninput = $('nlEnd').oninput = updateNameList;
$('nlGo').onclick = showListedPart;
$('nlPanel').addEventListener('keydown', (e) => {            // Enter is Show in Starts / Ends with (on a button or in an open list it is theirs).
  if (e.key === 'Enter' && nameListPart && !e.target.closest('button, select, #nlFind')) { e.preventDefault(); showListedPart(); }
});
$('nlByName').onclick = () => sortNameList(nameListSort === 1 ? -1 : 1);
$('nlByCount').onclick = () => sortNameList(nameListSort === 0 ? 2 : 0);
$('nlCancel').onclick = $('nlClose').onclick = closeNameList;
// Typing in the list window is not a map shortcut; Esc there closes only the list.
/** A key pressed in an open state or year list: Esc closes only the list, not the window. */
function inOpenList(e) { return e.target.matches('option'); }
$('nlPanel').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape' && !inOpenList(e)) { e.preventDefault(); closeNameList(); } });
$('nlList').addEventListener('keydown', nameListKey);
$('nlList').addEventListener('scroll', drawNameList);
$('nlRows').addEventListener('click', (e) => { const row = e.target.closest('.nlRow'); if (row) { $('nlList').focus(); chooseListedName(Number(row.dataset.i)); } });
new ResizeObserver(() => { if (nameListOpen()) drawNameList(); }).observe($('nlList'));

// ======================================================================================
// Compare names: two girls' or two boys' names in one chart (as MainForm.NamesCompare.vb).
//   Type two names (spellings joined with + are added together) and press Compare: the chart has a line for each, and
//   the key each name's babies in the years chosen.  The state is the one at the center of the map at first (All where there
//   is none).  Girls or Boys and the state change the chart at once; so do the years, which are the same as in the First
//   Name window and in the lists.  The map does not change.  The same button again, Cancel or Esc closes the window.
let compareAsked = null;            // The names Compare was pressed for: [text, text].
let compareSeq = 0;                 // Raised with each search and on closing, so an older answer is dropped.
const compareView = {
  canvas: $('cpCanvas'), emptyText: 'Type two names and press Compare.', hover: -1, series: [], show: NAME_COUNT,
  get open() { return compareOpen(); }, get y0() { return currentNameYears()[0]; }, get y1() { return currentNameYears()[1]; },
};

function compareOpen() { return !$('cpPanel').hidden; }

async function toggleCompare() {
  if (!data || nameLayer < 0) return;
  if (compareOpen()) { closeCompare(); return; }             // The same button again closes it.
  const panel = $('cpPanel'), place = $('cpPlace'), seq = ++compareSeq;
  $(nameSex === NAME_GIRLS ? 'cpGirls' : 'cpBoys').checked = true;
  if (!$('cpA').value && namesOn) $('cpA').value = nameTitle;       // The name on the map now.
  place.replaceChildren();
  place.disabled = $('cpFrom').disabled = $('cpTo').disabled = $('cpGo').disabled = true;
  $('cpFrom').value = nameLastFrom;
  $('cpTo').value = nameLastTo;
  $('cpInfo').textContent = 'Reading the names file...';
  panel.hidden = false;
  ui.compare.setAttribute('aria-pressed', 'true');
  if (!panelPos.cpPanel) {                                   // The first time: beside the buttons, or beside the open list.
    const r = (nameListOpen() ? $('nlPanel') : $('nameButtons')).getBoundingClientRect();
    panelPos.cpPanel = { x: r.right + 8, y: r.top };
  }
  placePanel(panel);
  $($('cpA').value && !$('cpB').value ? 'cpB' : 'cpA').focus();
  if (!(await readNames())) { if (seq === compareSeq) closeCompare(); return; }
  if (seq !== compareSeq) return;                            // Closed meanwhile.
  const f = await stateFeatureAt(centerLon, centerLat);
  if (seq !== compareSeq) return;
  place.append(...['All', ...nameIdx.states].map((t) => new Option(t, t)));
  place.selectedIndex = f >= 0 ? nameStateOf[f] + 1 : 0;
  place.disabled = $('cpGo').disabled = false;
  setNameYearRange('cp');
  $('cpInfo').textContent = 'Join spellings with + to add them together.  Mar* is every name that starts with Mar, *lyn every one that ends with lyn.';
  drawNameChart(compareView);
}

function closeCompare() {
  compareSeq++;
  compareAsked = null;
  compareView.series = [];
  compareView.hover = -1;
  if (!compareOpen()) return;
  $('cpPanel').hidden = true;
  ui.compare.setAttribute('aria-pressed', 'false');
  canvas.focus();
}

/** Put the two names in the chart.  asked: the Compare button; otherwise a setting changed, which only matters once names are compared. */
async function compareNames(asked) {
  if (!compareOpen() || !nameIdx || $('cpPlace').disabled) return;
  if (asked) compareAsked = [$('cpA').value, $('cpB').value];
  if (!compareAsked) return;
  const seq = ++compareSeq, state = $('cpPlace').selectedIndex > 0 ? $('cpPlace').selectedIndex - 1 : NAME_ALL_STATES;
  const sex = $('cpGirls').checked ? NAME_GIRLS : NAME_BOYS;
  const looks = await Promise.all(compareAsked.map((t) => namesRequest('lookup', { names: t.split(/[+,]/).map((s) => s.trim()).filter(Boolean) })));
  if (seq !== compareSeq) return;
  const unknown = looks.flatMap((l) => l.unknown), same = (a, b) => a.length === b.length && a.every((i) => b.includes(i));
  const problem = unknown.length ? `Not in the names file: ${unknown.join(', ')}.  It has only names given to 5 or more babies in a state in one year.`
    : looks.some((l) => !l.ids.length) ? 'Type two names.' : same(looks[0].ids, looks[1].ids) ? 'Type two different names.' : '';
  if (problem) {
    compareAsked = null;
    compareView.series = [];
    $('cpInfo').textContent = problem;
    drawNameChart(compareView);
    return;
  }
  const years = await Promise.all(looks.map((l) => namesRequest('years', { ids: l.ids, state, sex })));
  if (seq !== compareSeq) return;
  compareView.series = looks.map((l, k) => ({ state, sex, slot: k, title: l.spelled.join(' + '), years: years[k].years }));
  showCompared();
}

/** The text and the chart for the current years (nothing if no names are compared). */
function showCompared() {
  if (!compareOpen() || !nameIdx) return;
  if (compareView.series.length === 2) $('cpInfo').textContent = compareText();
  drawNameChart(compareView);
}

function compareText() {
  const [y0, y1] = currentNameYears(), every = y1 > y0 ? ' in every year.' : '.';
  const [a, b] = compareView.series.map((s) => ({ ...s, n: seriesCount(s, y0, y1) })).sort((p, q) => q.n - p.n);
  const t = `${a.sex === NAME_GIRLS ? 'Girls' : 'Boys'} in ${a.state === NAME_ALL_STATES ? 'all the states' : nameStateText(a.state)}: babies each year.  A gap: fewer than 5.\n` +
    `${y1 > y0 ? `${y0} to ${y1}` : y0}: `;
  if (a.n === 0) return `${t}fewer than 5 babies with either name${every}`;
  if (b.n === 0) return `${t}${a.title} only; ${b.title} has fewer than 5 babies${every}`;
  if (a.n === b.n) return `${t}the same number of babies with each name.`;
  const ratio = a.n / b.n;
  if (ratio < 1.1) return `${t}${a.title} has ${nameNum(a.n - b.n, 0)} more than ${b.title}.`;
  return `${t}${a.title} has ${nameNum(ratio, ratio < 10 ? 1 : 0)} times as many as ${b.title}.`;
}

ui.compare.onclick = toggleCompare;
$('cpGo').onclick = () => compareNames(true);
$('cpGirls').onchange = $('cpBoys').onchange = $('cpPlace').onchange = () => compareNames(false);
$('cpCancel').onclick = $('cpClose').onclick = closeCompare;
$('cpPanel').addEventListener('keydown', (e) => {            // Not map shortcuts; Esc closes only this window.
  e.stopPropagation();
  if (e.key === 'Escape' && !inOpenList(e)) { e.preventDefault(); closeCompare(); }
  else if (e.key === 'Enter' && e.target.matches('input[type=text]') && !$('cpGo').disabled) { e.preventDefault(); compareNames(true); }
});
for (const type of ['pointermove', 'pointerdown']) $('cpCanvas').addEventListener(type, (e) => nameChartPointer(compareView, e));
$('cpCanvas').addEventListener('pointerleave', () => { if (compareView.hover >= 0) { compareView.hover = -1; drawNameChart(compareView); } });
new ResizeObserver(() => drawNameChart(compareView)).observe($('cpCanvas'));

// ======================================================================================
// Birth year: when the people with a name were born (as MainForm.NamesBirth.vb in DrawMapPC_Names2).
//   Type a name (spellings joined with + are added together) and press Show: the chart has the babies of every year of the
//   names file, with the years in which the middle half of them were born in a pale band, and the text gives those years, the
//   middle one and the year with the most.  It starts with All, the states added together, as people move; Girls or Boys and the
//   state change it at once.  The years of the other windows do not matter here.  The file has births, so people who have
//   died count too.  The map does not change.  The same button again, Cancel or Esc closes the window.
let birthAsked = null;              // The name Show was pressed for.
let birthSeq = 0;                   // Raised with each search and on closing, so an older answer is dropped.
const birthView = {
  canvas: $('byCanvas'), emptyText: 'Type a name and press Show.', hover: -1, series: [], show: NAME_COUNT, y0: 0, y1: 0, keyAll: true,
  get open() { return birthOpen(); },
};

function birthOpen() { return !$('byPanel').hidden; }

async function toggleBirth() {
  if (!data || nameLayer < 0) return;
  if (birthOpen()) { closeBirth(); return; }                 // The same button again closes it.
  const panel = $('byPanel'), place = $('byPlace'), seq = ++birthSeq;
  $(nameSex === NAME_GIRLS ? 'byGirls' : 'byBoys').checked = true;
  if (!$('byName').value && namesOn) $('byName').value = nameTitle;       // The name on the map now.
  place.replaceChildren();
  place.disabled = $('byGo').disabled = true;
  $('byInfo').textContent = 'Reading the names file...';
  panel.hidden = false;
  ui.birth.setAttribute('aria-pressed', 'true');
  if (!panelPos.byPanel) {                                   // The first time: beside the buttons, or beside the open list; lower when Compare names is there.
    const r = (nameListOpen() ? $('nlPanel') : $('nameButtons')).getBoundingClientRect();
    panelPos.byPanel = { x: r.right + 8 + (compareOpen() ? 30 : 0), y: r.top + (compareOpen() ? 40 : 0) };
  }
  placePanel(panel);
  $('byName').focus();
  $('byName').select();
  if (!(await readNames())) { if (seq === birthSeq) closeBirth(); return; }
  if (seq !== birthSeq) return;                              // Closed meanwhile.
  place.append(...['All', ...nameIdx.states].map((t) => new Option(t, t)));
  place.selectedIndex = 0;
  place.disabled = $('byGo').disabled = false;
  $('byInfo').textContent = 'Join spellings with + to add them together.  Mar* is every name that starts with Mar, *lyn every one that ends with lyn.';
  drawNameChart(birthView);
}

function closeBirth() {
  birthSeq++;
  birthAsked = null;
  birthView.series = [];
  birthView.hover = -1;
  if (!birthOpen()) return;
  $('byPanel').hidden = true;
  ui.birth.setAttribute('aria-pressed', 'false');
  canvas.focus();
}

/** When the babies of a line were born: {total, from, mid, to (the years by which a quarter, half and three quarters of them
 *  were born), peak (the first year with the most), most}; null when there are none. */
function birthFigures(years) {
  const total = years.reduce((n, y) => n + y.count, 0);
  if (!total) return null;
  const yearOf = (quarters) => {
    let sum = 0, i = 0;
    while ((sum += years[i].count) * 4 < total * quarters) i++;
    return nameIdx.firstYear + i;
  };
  const most = Math.max(...years.map((y) => y.count));
  return { total, from: yearOf(1), mid: yearOf(2), to: yearOf(3), peak: nameIdx.firstYear + years.findIndex((y) => y.count === most), most };
}

/** Put the name in the chart.  asked: the Show button; otherwise a setting changed, which only matters once a name is shown. */
async function showBirth(asked) {
  if (!birthOpen() || !nameIdx || $('byPlace').disabled) return;
  if (asked) birthAsked = $('byName').value;
  if (birthAsked === null) return;
  const seq = ++birthSeq, state = $('byPlace').selectedIndex > 0 ? $('byPlace').selectedIndex - 1 : NAME_ALL_STATES;
  const sex = $('byGirls').checked ? NAME_GIRLS : NAME_BOYS;
  const look = await namesRequest('lookup', { names: birthAsked.split(/[+,]/).map((s) => s.trim()).filter(Boolean) });
  if (seq !== birthSeq) return;
  const problem = look.unknown.length ? `Not in the names file: ${look.unknown.join(', ')}.  It has only names given to 5 or more babies in a state in one year.`
    : !look.ids.length ? 'Type a first name.' : '';
  birthView.series = [];
  if (problem) {
    birthAsked = null;
    $('byInfo').textContent = problem;
    drawNameChart(birthView);
    return;
  }
  const { years } = await namesRequest('years', { ids: look.ids, state, sex });
  if (seq !== birthSeq) return;
  const title = look.spelled.join(' + '), f = birthFigures(years);
  $('byInfo').textContent = birthText(title, state, sex, f);
  if (f) {
    birthView.series = [{ state, sex, slot: 0, title, years }];
    birthView.y0 = f.from;
    birthView.y1 = f.to;
  }
  drawNameChart(birthView);
}

function birthText(title, state, sex, f) {
  const who = `${title}, ${sex === NAME_GIRLS ? 'girls' : 'boys'} born in ${state === NAME_ALL_STATES ? 'all the states' : nameStateText(state)}`;
  if (!f) return `${who}: fewer than 5 babies in every year.`;
  const now = new Date().getFullYear(), age = (y) => Math.max(0, now - y);
  const half = f.from === f.to ? `At least half were born in ${f.from}: age ${age(f.from)} in ${now}.`
    : `The middle half were born from ${f.from} to ${f.to}: age ${age(f.to)} to ${age(f.from)} in ${now}.`;
  return `${who}: ${nameNum(f.total, 0)} babies, ${nameIdx.firstYear} to ${nameIdx.lastYear}.\n${half}\n` +
    `Middle year: ${f.mid} (age ${age(f.mid)}).  Most in one year: ${f.peak} (${nameNum(f.most, 0)}).  People who have died count too.`;
}

ui.birth.onclick = toggleBirth;
$('byGo').onclick = () => showBirth(true);
$('byGirls').onchange = $('byBoys').onchange = $('byPlace').onchange = () => showBirth(false);
$('byCancel').onclick = $('byClose').onclick = closeBirth;
$('byPanel').addEventListener('keydown', (e) => {            // Enter anywhere in the window is Show (on a button or in an open list it is theirs).
  e.stopPropagation();
  if (e.key === 'Escape' && !inOpenList(e)) { e.preventDefault(); closeBirth(); }
  if (e.key === 'Enter' && !e.target.closest('button, select') && !$('byGo').disabled) { e.preventDefault(); showBirth(true); }
});
for (const type of ['pointermove', 'pointerdown']) $('byCanvas').addEventListener(type, (e) => nameChartPointer(birthView, e));
$('byCanvas').addEventListener('pointerleave', (e) => { if (birthView.hover >= 0) { birthView.hover = -1; drawNameChart(birthView); } });
new ResizeObserver(() => drawNameChart(birthView)).observe($('byCanvas'));

// ======================================================================================
// Top name by state (as MainForm.NamesTop.vb in DrawMapPC_Names2): the map shows each state's most popular girls' or boys'
// name in one year.
//   The slider picks the year, so names can be seen spreading over the country.  The names that are first in the most
//   states have a color each (up to eight), which a name keeps from year to year; the others are gray.  The name is written
//   on every state it fits in, so zooming in shows more of them.  The box of a state has its first five names with their
//   babies.  The names of a tie are in A-Z order, and the map shows the first.  First Name, or another tool, ends it (and
//   the other way round), as they all color the map.
const TOP_BOX_NAMES = 5;

function topPlace(state) { return (topYear - nameIdx.firstYear) * nameIdx.states.length + state; }
/** The list of the years with their top names, newest first, for the state and the sex chosen; the year shown stays.  Choosing a line shows that year. */
let topListSeq = 0;
async function fillTopList() {
  const seq = ++topListSeq, list = $('tnList');
  const { names } = await namesRequest('yearTops', { state: $('tnPlace').selectedIndex - 1, sex: $('tnGirls').checked ? NAME_GIRLS : NAME_BOYS });
  if (seq !== topListSeq) return;
  list.replaceChildren(...names.map((n, i) => new Option(`${nameIdx.firstYear + i}  ${n || '(no names)'}`, nameIdx.firstYear + i)).reverse());
  list.value = $('tnYear').value;
  list.disabled = false;
}

function topSexWord() { return topSex === NAME_GIRLS ? "girls'" : "boys'"; }

/** The names of the file were read, or the sex or the year changed: color the map. */
async function showTopNames() {
  const seq = ++topSeq, sex = $('tnGirls').checked ? NAME_GIRLS : NAME_BOYS, year = Number($('tnYear').value);
  if (!topTables[sex]) {
    const t = await namesRequest('tops', { sex });
    if (seq !== topSeq) return;
    topTables[sex] = t;
  }
  if (!topSpots) {
    const spots = await findTopSpots();
    if (seq !== topSeq) return;
    topSpots = spots;
  }
  topSex = sex;
  topYear = year;
  const t = topTables[sex], first = topPlace(0);
  nameFill = nameStateOf.map((s) => (s < 0 || t.color[first + s] < 0 ? null : TOP_FILLS[t.color[first + s]]));
  const wins = new Map();                                    // Name -> {color, states}, of all the states in the file.
  for (let s = 0; s < nameIdx.states.length; s++) {
    const n = t.top[first + s];
    if (n < 0) continue;
    if (!wins.has(n)) wins.set(n, { name: t.names[n], color: t.color[first + s], states: 0 });
    wins.get(n).states++;
  }
  const rows = [...wins.values()].sort((a, b) => b.states - a.states || (a.name.toUpperCase() < b.name.toUpperCase() ? -1 : 1));
  const others = rows.filter((r) => r.color === TOP_FILLS.length - 1);
  nameLegend = [{ label: `Top ${topSexWord()} name, ${year}`, fill: null }, { label: 'Number of states', fill: null },
    ...rows.filter((r) => !others.includes(r)).map((r) => ({ label: `${r.name} (${r.states})`, fill: TOP_FILLS[r.color] }))];
  if (others.length) nameLegend.push({ label: `Other names (${others.reduce((n, r) => n + r.states, 0)})`, fill: TOP_FILLS[TOP_FILLS.length - 1] });
  $('tnYearPick').value = year;
  $('tnList').value = year;
  $('tnInfo').textContent = !rows.length ? `No names in ${year}.`
    : `${rows[0].name} is first in ${rows[0].states} of ${rows.reduce((n, r) => n + r.states, 0)} states.  ${rows.length === 1 ? 'No other name is first.' : `${rows.length} names are first somewhere.`}`;
  nameVersion++;
  if (!topOn) {
    topOn = true;
    if (!isLayerVisible(nameLayer)) toggleLayer(nameLayer);
  }
  hideMapTip();
  invalidate();
}

/** The window closed: the map gets its own colors back. */
function clearTopNames() {
  topSeq++;
  if (!topOn) return;
  topOn = false;
  nameFill = null;
  nameLegend = [];
  topLabels = [];
  nameVersion++;
  hideMapTip();
  showPrompt('');
  invalidate();
}

/** The best place for a name on each state of the map: in its largest part, where it is wide and not too low. */
async function findTopSpots() {
  const states = [...new Set(nameStateOf.filter((s) => s >= 0))], spots = [];
  await Promise.all(states.map(async (state) => {
    const features = nameStateOf.map((s, i) => (s === state ? i : -1)).filter((i) => i >= 0);
    const { parts } = await request('featureParts', { k: nameLayer, features });
    let big = null, bigArea = 0;
    for (const p of parts) {
      let a = 0;
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) a += (p[j] - p[i]) * (p[j + 1] + p[i + 1]) / 2;
      if (Math.abs(a) > bigArea) { big = p; bigArea = Math.abs(a); }
    }
    if (big) spots[state] = { ...labelSpot(big), area: bigArea };
  }));
  return spots;
}

function labelSpot(part) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 1; i < part.length; i += 2) { lo = Math.min(lo, part[i]); hi = Math.max(hi, part[i]); }
  // Where a line at v crosses the outline: along = 0 a line of latitude (gives longitudes), 1 a line of longitude.
  const crossings = (v, along) => {
    const out = [];
    for (let i = 0, j = part.length - 2; i < part.length; j = i, i += 2) {
      const a = part[j + 1 - along], b = part[i + 1 - along];
      if ((a > v) !== (b > v)) out.push(part[j + along] + (v - a) / (b - a) * (part[i + along] - part[j + along]));
    }
    return out.sort((a, b) => a - b);
  };
  const LINES = 24, k = Math.cos((lo + hi) / 2 * Math.PI / 180);
  let best = null, bestScore = -1;
  for (let n = 0; n < LINES; n++) {
    const lat = lo + (n + 0.5) * (hi - lo) / LINES, xs = crossings(lat, 0);
    let lon = 0, wide = 0;
    for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > wide) { wide = xs[i + 1] - xs[i]; lon = (xs[i] + xs[i + 1]) / 2; }
    if (!(wide > 0)) continue;
    const ys = crossings(lon, 1);
    let room = 0;
    for (let i = 0; i + 1 < ys.length; i += 2) if (ys[i] <= lat && lat <= ys[i + 1]) room = Math.min(lat - ys[i], ys[i + 1] - lat);
    const score = Math.min(wide * k / 2, 3 * room);          // A name is a few times as wide as it is high.
    if (score > bestScore) { bestScore = score; best = { lon, lat, wide }; }
  }
  return best || { lon: part[0], lat: part[1], wide: 0 };
}

/** The names on the states: the big states first, and no name over another.  A name that is much wider than its state is left out. */
function drawTopLabels() {
  topLabels = [];
  if (!topOn || !topSpots || !isLayerDrawn(nameLayer)) return;
  const t = topTables[topSex], first = topPlace(0), taken = [];
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const states = topSpots.map((_, s) => s).filter((s) => topSpots[s] && t.top[first + s] >= 0).sort((a, b) => topSpots[b].area - topSpots[a].area);
  for (const s of states) {
    const spot = topSpots[s], name = t.names[t.top[first + s]];
    const at = toScreen(spot.lon, spot.lat), room = Math.abs(toScreen(spot.lon + spot.wide, spot.lat).x - at.x);
    const p = fromFrame({ x: at.x + dragOffset.x, y: at.y + dragOffset.y });
    if (p.x < 0 || p.y < 0 || p.x > W || p.y > H) continue;
    let w = 0, h = 0;
    for (const [scale, over] of [[1, 1.05], [0.8, 1.5]]) {
      ctx.font = uiFont(scale, true);
      w = ctx.measureText(name).width;
      h = 15 * dpr * scale;
      if (w <= room * over) break;
      w = 0;
    }
    if (!w) continue;
    const box = { l: p.x - w / 2, r: p.x + w / 2, t: p.y - h / 2, b: p.y + h / 2 };
    if (taken.some((o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t)) continue;
    taken.push(box);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 3 * dpr;
    ctx.strokeText(name, p.x, p.y);
    ctx.fillStyle = NAME_INK;
    ctx.fillText(name, p.x, p.y);
    topLabels.push({ state: nameIdx.states[s], name });
  }
  ctx.restore();
}

/** The box of a state: its first names in that year. */
async function topTipText(state) {
  if (state < 0 || topTables[topSex].top[topPlace(state)] < 0) return 'No name data here';
  const key = `${topSex},${topYear},${state}`, title = `${nameIdx.states[state]}: top ${topSexWord()} names, ${topYear}`;
  if (topTip.key !== key) {
    const list = (await namesRequest('leaders', { state, sex: topSex, year: topYear, most: TOP_BOX_NAMES })).leaders;
    topTip = { key, text: [title, ...list.map((r) => `${r.rank}. ${r.name} (${nameNum(r.count, 0)})`)].join('\n') };
  }
  return topTip.text;
}

/** The names were read: give the slider the file's years, and start with the last year of the other windows. */
async function startTopNames() {
  const n = $('tnYear'), place = $('tnPlace'), f = await stateFeatureAt(centerLon, centerLat);
  if ($('tnPanel').hidden) return;                           // Closed meanwhile.
  place.replaceChildren(...['All', ...nameIdx.states].map((t) => new Option(t, t)));
  place.selectedIndex = f >= 0 ? nameStateOf[f] + 1 : 0;     // The state at the center of the map, as in the other lists.
  place.disabled = false;
  n.min = nameIdx.firstYear;
  n.max = nameIdx.lastYear;
  n.value = topYear || currentNameYears()[1];
  n.disabled = false;
  $('tnYearPick').replaceChildren(...Array.from({ length: nameIdx.lastYear - nameIdx.firstYear + 1 }, (_, i) => new Option(nameIdx.lastYear - i, nameIdx.lastYear - i)));      // The newest first.
  $('tnYearPick').disabled = false;
  await Promise.all([showTopNames(), fillTopList()]);
}

async function toggleTopNames() {
  if (!data || nameLayer < 0) return;
  if (toolWin && toolWin.button === ui.top) { closeToolWin(); return; }      // The same button again closes it.
  endOtherTools(ui.top);
  const panel = $('tnPanel');
  $(nameSex === NAME_GIRLS ? 'tnGirls' : 'tnBoys').checked = true;
  $('tnYear').disabled = $('tnYearPick').disabled = $('tnPlace').disabled = $('tnList').disabled = true;
  $('tnInfo').textContent = 'Reading the names file...';
  panel.hidden = false;
  placePanel(panel);
  openToolWin(panel, ui.top, () => {
    panel.hidden = true;
    clearTopNames();
    canvas.focus();
  });
  if (!(await readNames())) { if (toolWin && toolWin.el === panel) closeToolWin(); return; }
  if (!toolWin || toolWin.el !== panel) return;              // Closed meanwhile.
  await startTopNames();
  if (!topOn) return;
  $('tnYear').focus();                                       // The arrow keys step the years.
  showPrompt('Top name by state: move the slider, or choose from a list, to change the year; point at a state for its first five names.  Esc ends it.');
}

ui.top.onclick = toggleTopNames;
$('tnClose').onclick = closeToolWin;
$('tnPanel').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape' && !inOpenList(e)) { e.preventDefault(); closeToolWin(); } });
$('tnYear').oninput = showTopNames;
$('tnYearPick').onchange = () => { $('tnYear').value = $('tnYearPick').value; showTopNames(); };
$('tnPlace').onchange = fillTopList;
$('tnList').onchange = () => { $('tnYear').value = $('tnList').value; showTopNames(); };
$('tnGirls').onchange = $('tnBoys').onchange = () => { if (!$('tnYear').disabled) { showTopNames(); fillTopList(); } };
$('tnCancel').onclick = closeToolWin;

// ---- For the test page (testhooks.js) ----
function getState() {
  return { cfg, data, zoomFactor, centerLon, centerLat, W, H, dpr, mapImageView, renderBusy, symbols: cfg ? symbolsForWorker() : null,
    toScreen: (lon, lat) => toScreen(lon, lat),
    names: { on: namesOn, birth: birthView, birthFigures, birthText, partBabies, title: nameTitle, sex: nameSex, years: [nameYear0, nameYear1], chart: nameChart.map((s) => nameStateText(s.state)), keyCounts: nameChart.map((s) => nameKeyCount(s)), compare: compareView.series.map((s) => ({ title: s.title, state: nameStateText(s.state), key: nameKeyCount(s, compareView) })), follows: nameChartFollows, list: nameListRows, idx: nameIdx, top: { on: topOn, year: topYear, sex: topSex, legend: nameLegend, labels: topLabels, spots: topSpots, fill: nameFill, tip: mapTip && mapTip.text } } };
}
function setView(z, lon, lat) {
  if (lon !== undefined) { centerLon = lon; centerLat = lat; }
  setZoom(z);
}

start();

// ---- New version notice ----
// The page asks the site for index.html now and then (on load, every 30 minutes and when the
// page is shown again).  If it loads a newer app.js?v=N than this one, a bar at the top says so,
// with a Reload button.  Nothing is shown when this copy's version is unknown (no ?v=).
const VERSION_CHECK_MS = 30 * 60 * 1000;
let versionNoticeShown = false;

async function checkForNewVersion() {
  const mine = Number(APP_VERSION);
  if (versionNoticeShown || !Number.isFinite(mine) || !navigator.onLine) return;
  try {
    const r = await fetch(new URL('index.html', location.href), { cache: 'no-store' });
    if (!r.ok) return;
    const page = await r.text();
    const m = /js\/app\.js\?v=(\d+)/.exec(page);
    const date = /name="published" content="([^"]+)"/.exec(page);   // Its publish date, for the bar.
    if (m && Number(m[1]) > mine) showVersionNotice(date ? date[1] : '');
  } catch { /* Offline or blocked: try again later. */ }
}

function showVersionNotice(date) {
  versionNoticeShown = true;
  const bar = document.createElement('div');
  bar.id = 'versionNotice';
  bar.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = `A new version of DrawMap Names2${date ? ` (${date})` : ''} is ready.`;
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Reload';
  reload.title = 'Load the new version now (the map view is kept)';
  reload.onclick = () => { saveLastView(); location.reload(); };
  const later = document.createElement('button');
  later.type = 'button';
  later.textContent = 'Later';
  later.title = 'Hide this; the new version loads the next time DrawMap Names2 is opened';
  later.onclick = () => bar.remove();
  bar.append(text, reload, later);
  document.body.append(bar);
}

setTimeout(checkForNewVersion, 5000);
setInterval(checkForNewVersion, VERSION_CHECK_MS);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForNewVersion(); });
