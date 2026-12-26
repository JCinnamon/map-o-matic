/* Browser checks for Map-O-Matic: see README.md in this folder.
   node run.js [chromium] [firefox] [webkit]     (all three when none is named)
   The app is served from memory with a test hook added; index.html is never changed. */
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const vm = require('vm'), playwright = require('playwright');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const END = SRC.lastIndexOf('})();\n</script>');
const TEST = SRC.slice(0, END) + 'window.__ev=c=>eval(c);\n' + SRC.slice(END);
const pages = { '/': TEST };                    /* exported files are added here to be opened on their own */

const checks = [];
const check = (name, fn) => checks.push({ name, fn });

/* ---------- helpers that run inside the page ---------- */
function pageHelpers() {
  window.W = ms => new Promise(r => setTimeout(r, ms));
  window.pt = (x, y, q) => ({ type: 'Feature', properties: q, geometry: { type: 'Point', coordinates: [x, y] } });
  window.sq = (x, y, w, q) => ({ type: 'Feature', properties: q, geometry: { type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]]] } });
  window.clr = () => __ev('mkLayers.slice().forEach(l=>{ if(l.leaflet) mkMap.removeLayer(l.leaflet); }); mkLayers.length=0');
  window.mk = (feats, name) => { window.__a = { type: 'FeatureCollection', features: feats }; __ev('addMakerLayer(window.__a,' + JSON.stringify(name) + ',{derived:true})'); return __ev('mkLayers[0]'); };
  window.report = () => { const e = document.querySelector('#mkLoadReport span'); return e ? e.textContent : ''; };
  window.put = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); };
  window.calc = async (name, expr) => { __ev('mkSelectedId=mkLayers[0].id; openAttrTable()'); await W(200); if (!document.getElementById('calcFieldName')) { document.getElementById('tblFieldsBtn').click(); await W(200); } document.getElementById('calcFieldName').value = name; document.getElementById('calcExpr').value = expr; __ev('calcApply()'); await W(150); __ev('closeAttrTable()'); };
}

/* ---------- imports ---------- */
const drop = async (t, name, text) => { await t.p.evaluate(() => { clr(); const r = document.getElementById('mkLoadReport'); if (r) r.remove(); });
  await t.p.setInputFiles('#fileMakerData', { name, mimeType: 'text/plain', buffer: Buffer.from(text) }); await t.p.waitForTimeout(700);
  return t.p.evaluate(() => { const l = __ev('mkLayers[0]'); return { n: l ? l.geojson.features.length : 0, f: l ? l.geojson.features.map(f => [f.geometry.coordinates, f.properties]) : [], report: report(), toast: document.getElementById('toast').textContent }; }); };

check('CSV with blank coordinates', async t => { const r = await drop(t, 'a.csv', 'name,lat,lng,v\na,49,-123,1\nb,,,2\nc,50,-120,3\n'); assert.equal(r.n, 2); assert.match(r.report, /blank/); });
check('CSV with decimal commas', async t => { const r = await drop(t, 'a.csv', 'name;lat;lng;v\na;45,508;-73,561;1,5\nb;46,1;-72,2;2\n'); assert.equal(r.n, 2); assert.deepEqual(r.f[0][0], [-73.561, 45.508]); assert.equal(r.f[0][1].v, 1.5); assert.match(r.report, /decimal comma/); });
check('CSV with degrees and minutes', async t => { const r = await drop(t, 'a.csv', 'name,lat,lng\na,"49°15\'30""N","123°6\'0""W"\nb,"50°0\'0""N","120°30\'0""W"\n'); assert.equal(r.n, 2); assert.ok(Math.abs(r.f[0][0][0] + 123.1) < 1e-6 && Math.abs(r.f[0][0][1] - 49.258333) < 1e-5); });
check('CSV with $ and % columns', async t => { const r = await drop(t, 'a.csv', 'name,lat,lng,cost,share\na,49,-123,"$1,200",12%\nb,50,-120,$90,7.5%\n'); assert.equal(r.f[0][1].cost, 1200); assert.equal(r.f[1][1].share, 7.5); assert.ok(t.dialogs.some(d => /cost, share/.test(d))); });
check('GeoJSON with missing shapes', async t => { const r = await drop(t, 'a.geojson', JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { a: 1 }, geometry: { type: 'Point', coordinates: [1, 2] } }, { type: 'Feature', properties: { a: 2 }, geometry: null }] })); assert.equal(r.n, 1); assert.match(r.report, /Left out 1 of 2/); });
check('GeoJSON shape on its own', async t => { const r = await drop(t, 'a.geojson', '{"type":"Point","coordinates":[1,2]}'); assert.equal(r.n, 1); });
check('TopoJSON is named', async t => { const r = await drop(t, 'a.json', '{"type":"Topology","objects":{},"arcs":[]}'); assert.equal(r.n, 0); assert.match(r.toast, /TopoJSON/); });
check('KML numbers', async t => { const r = await drop(t, 'a.kml', '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' + [5, 7].map(v => '<Placemark><name>p' + v + '</name><ExtendedData><Data name="v"><value>' + v + '</value></Data></ExtendedData><Point><coordinates>' + v + ',2</coordinates></Point></Placemark>').join('') + '</Document></kml>'); assert.equal(r.n, 2); assert.strictEqual(r.f[0][1].v, 5); });

/* ---------- map buttons ---------- */
/* drag a box over the middle-right of the map, then say how far its centre ended up from the map's centre and how much closer the view is */
const boxDrag = async (t, btn, view) => { const at = await t.p.evaluate(v => { __ev('selToolSet(false)'); const r = document.getElementById('mk-map').getBoundingClientRect(), q = document.getElementById('mk-proj').getBoundingClientRect(); return v === 'proj' ? [q.left, q.top, q.width, q.height] : [r.left, r.top, r.width, r.height]; }, view);
  const [L, T, W, H] = at, x0 = W * .5, y0 = H * .3, x1 = W * .7, y1 = H * .5;
  const geo = `(p=>${view === 'globe' ? "(c=>[c.lng,c.lat])(mkGlobe.unproject(p))" : view === 'proj' ? 'projLastProjection.invert(p)' : "(c=>[c.lng,c.lat])(mkMap.containerPointToLatLng(p))"})`;
  const scr = `(c=>${view === 'globe' ? "(p=>[p.x,p.y])(mkGlobe.project(c))" : view === 'proj' ? 'projLastProjection(c)' : "(p=>[p.x,p.y])(mkMap.latLngToContainerPoint([c[1],c[0]]))"})`;
  const c = await t.p.evaluate(s => __ev(s), `[${geo}([${(x0 + x1) / 2},${(y0 + y1) / 2}]),${geo}([${x0},${y0}]),${geo}([${x1},${y1}])]`);
  await t.p.click(btn); const on = await t.p.evaluate(b => document.querySelector(b).classList.contains('on'), btn);
  await t.p.mouse.move(L + x0, T + y0); await t.p.mouse.down(); await t.p.mouse.move(L + x1 - 20, T + y1 - 20); await t.p.mouse.move(L + x1, T + y1); await t.p.mouse.up(); await t.p.waitForTimeout(1300);
  const q = await t.p.evaluate(s => __ev(s), `${JSON.stringify(c)}.map(${scr})`), off = await t.p.evaluate(() => __ev('selTool===false'));
  return { on, off, dx: Math.abs(q[0][0] - W / 2) / W, dy: Math.abs(q[0][1] - H / 2) / H, fill: Math.max(Math.abs(q[2][0] - q[1][0]) / W, Math.abs(q[2][1] - q[1][1]) / H) }; };
const boxOk = r => { assert.ok(r.on && r.off, JSON.stringify(r)); assert.ok(r.dx < .06 && r.dy < .06 && r.fill > .45 && r.fill < 1.1, JSON.stringify(r)); };
check('Zoom to a box: flat map', async t => { await t.p.evaluate(() => { clr(); __ev('switchModule("maker")'); __ev('mkMap').setView([20, 0], 3, { animate: false }); }); await t.p.waitForTimeout(500); boxOk(await boxDrag(t, '#mkZoomBoxBtn', 'flat')); });
check('Zoom to a box: projected map', async t => { await t.p.evaluate(async () => { mk([sq(0, 0, 9, {}), sq(-60, 30, 9, {})], 'p'); __ev('setProjectionMode(Object.keys(PROJ_DEFS).find(k=>PROJ_DEFS[k].kind==="world"))'); await W(900); });
  try { boxOk(await boxDrag(t, '#projZoomBox', 'proj')); } finally { await t.p.evaluate(async () => { __ev('setProjectionMode("mercator-edit")'); await W(400); }); } });
check('Zoom to a box and select do not clash', async t => { const r = await t.p.evaluate(() => { const z = document.getElementById('mkZoomBoxBtn'), s = document.getElementById('mkSelBtn'), o = []; const st = () => o.push([z.classList.contains('on'), s.classList.contains('on')].map(Number).join('')); z.click(); st(); s.click(); st(); z.click(); st(); z.click(); st(); return o; }); assert.deepEqual(r, ['10', '01', '10', '00']); });

/* ---------- styling and legends ---------- */
check('Classes: repeated and single values', async t => { const r = await t.p.evaluate(() => { const o = {}; const run = (k, vals) => { clr(); const l = mk(vals.map((v, i) => sq(i * 2 % 100, 0, 1, { v })), k); Object.assign(l.style, { mode: 'grad', field: 'v', method: 'quantile', classes: 5 }); __ev('renderLayer(mkLayers[0]);computeClassification(mkLayers[0])'); o[k] = { b: l._breaks, note: l._classNote, leg: __ev('legendSpecForLayer(mkLayers[0])').items.map(i => i.label) }; };
  run('zeros', [...Array(50)].map((_, i) => i < 40 ? 0 : i)); run('single', [5, 5, 5]); run('even', [...Array(50)].map((_, i) => i)); return o; });
  assert.match(r.zeros.note, /same value/); assert.deepEqual(r.single.leg, ['5']); assert.equal(r.even.note, ''); assert.equal(r.even.leg.length, 5); });
check('Two-variable colours use the shared breaks', async t => { const r = await t.p.evaluate(() => { clr(); const l = mk([1, 2, 3, 4, 100].map((v, i) => pt(i, 0, { v, s: 1 + i })), 'b'); Object.assign(l.style, { mode: 'bivariate', field: 's', colorField: 'v', classes: 3, colorMethod: 'equal' }); __ev('renderLayer(mkLayers[0]);computeColorClassification(mkLayers[0])'); return { b: l._cBreaks, leg: __ev('legendSpecForLayer(mkLayers[0])').items.length }; }); assert.deepEqual(r.b, [1, 34, 67, 100]); assert.equal(r.leg, 3); });
check('Legend title and rounded limits', async t => { const r = await t.p.evaluate(() => { clr(); const l = mk([1234, 38476270, 90111222, 207353391, 1379302771].map((v, i) => sq(i * 2, 0, 1, { POP_EST: v })), 'NE Countries'); Object.assign(l.style, { mode: 'grad', field: 'POP_EST', method: 'equal', classes: 4, legendRound: true }); __ev('renderLayer(mkLayers[0])'); const s = __ev('legendSpecForLayer(mkLayers[0])'); l.style.legendTitle = 'Mine'; return { title: s.title, items: s.items.map(i => i.label), own: __ev('legendSpecForLayer(mkLayers[0])').title }; });
  assert.equal(r.title, 'POP EST'); assert.equal(r.own, 'Mine'); r.items.forEach(l => assert.match(l, /^[\d,]+ – [\d,]+$/)); assert.ok(+r.items[0].split(' – ')[1].replace(/,/g, '') >= 1379302771); });
check('Dot density limit and redraw', async t => { const r = await t.p.evaluate(async () => { clr(); const l = mk([sq(0, 0, 1, { v: 50000 }), sq(2, 0, 1, { v: 100 })], 'd'); Object.assign(l.style, { mode: 'dot', field: 'v', dotValue: 10 }); __ev('mkSelectedId=mkLayers[0].id;renderLayer(mkLayers[0]);renderMakerPanels()'); const a = [l._dots.length, l._dotCut]; await calc('v', '100'); return { a, b: l._dots.length }; }); assert.deepEqual(r.a, [4010, 1]); assert.equal(r.b, 20); });
check('Labels on 7,000 points stay quick', async t => { const ms = await t.p.evaluate(async () => { clr(); const l = mk([...Array(7000)].map((_, i) => pt((i * 7) % 340 - 170, (i * 13) % 140 - 70, { n: 'Place ' + i })), 'pts'); l.labels.enabled = true; l.labels.field = 'n'; l.labels.noOverlap = true; const s = performance.now(); __ev('renderLayer(mkLayers[0])'); await W(0); return performance.now() - s; }); assert.ok(ms < 4000, ms + ' ms'); });

/* ---------- analysis ---------- */
check('Blanks stay blank', async t => { const r = await t.p.evaluate(async () => { clr(); const l = mk([sq(0, 0, 1, { a: 5 }), sq(2, 0, 1, { a: null }), sq(4, 0, 1, { a: 7 })], 'c'); await calc('b', 'a*2'); await calc('z', '(a||0)*2'); const q = e => __ev('selExprMatches(mkLayers[0],' + JSON.stringify(e) + ')').idx; return { b: l.geojson.features.map(f => f.properties.b), z: l.geojson.features.map(f => f.properties.z), lt: q('a < 6'), not: q('NOT a < 6'), nul: q('a IS NULL'), isin: q('a IN (5,7)'), btw: q('a BETWEEN 5 AND 6') }; });
  assert.deepEqual(r, { b: [10, null, 14], z: [10, 0, 14], lt: [0], not: [2], nul: [1], isin: [0, 2], btw: [0] }); });
check('Clip counts land once', async t => { const r = await t.p.evaluate(() => { const out = __ev('keepInside')(sq(0, 0, 4, {}), [sq(0, 0, 2, {}), sq(1, 0, 2, {})], true); return out.reduce((a, f) => a + turf.area(f), 0) / turf.area(turf.union(sq(0, 0, 2, {}), sq(1, 0, 2, {}))); }); assert.ok(Math.abs(r - 1) < 1e-3, String(r)); });
check('Spatial tools say what they skipped', async t => { const r = await t.p.evaluate(async () => { clr(); mk([sq(1, 1, 2, { b: 1 })], 'B'); mk([sq(0, 0, 2, { a: 1 }), sq(1, 0, 2, { a: 2 })], 'A'); const [A, B] = __ev('mkLayers'); const old = turf.intersect; let k = 0; turf.intersect = (a, b) => { if (k++ === 0) throw new Error('bad shape'); return old(a, b); };
  put('spOp', 'intersect'); __ev('openModal("modal-spatial");renderSpatialForm()'); put('spA', A.id); put('spB', B.id); document.getElementById('spRunBtn').click(); await W(500); turf.intersect = old; return { n: __ev('mkLayers[0].geojson.features.length'), report: report() }; }); assert.equal(r.n, 1); assert.match(r.report, /1 overlap could not/); });
check('Geocoder carries on with the next rows', async t => { await t.ctx.route('**/nominatim.openstreetmap.org/**', r => r.fulfill({ json: [{ lat: '1', lon: '2', display_name: 'X' }], headers: { 'access-control-allow-origin': '*' } }));
  const r = await t.p.evaluate(async () => { clr(); __ev('switchModule("maker")'); __geocodeLoad('place\n' + [...Array(300)].map((_, i) => 'same').join('\n'), 'g.csv'); await __ev('runGeocode()'); const a = __ev('mkLayers[0].geojson.features.length'), txt = document.getElementById('gcRun').textContent; await __ev('runGeocode()'); return { a, txt, b: __ev('mkLayers[0].geojson.features.length'), layers: __ev('mkLayers.length'), done: document.getElementById('gcRun').disabled }; });
  assert.deepEqual(r, { a: 250, txt: 'Geocode the next 50 rows', b: 300, layers: 1, done: true }); });

/* ---------- field data ---------- */
check('Phone CSV comes back with its shapes', async t => { const r = await t.p.evaluate(async () => { const poly = sq(0, 0, 1, { point_id: 'p1', n: 1 }); const wkt = __ev('fcWkt')(poly.geometry); const csv = 'lat,lng,geometry,wkt,point_id,n\n0.5,0.5,area,"' + wkt + '",p1,1\n,,,,p2,2\n3,4,,,p3,3\n'; const k = __ev('fcData.length'); __ev('fcReadFile')(new File([csv], 'field.csv')); await W(600); const d = __ev('fcData'); const fc = (d.length > k ? (d.find(x => x.name === 'field') || {}) : {}).fc; return { types: fc && fc.features.map(f => f.geometry.type), toast: document.getElementById('toast').textContent }; }); assert.deepEqual(r.types, ['Polygon', 'Point']); assert.match(r.toast, /Left out 1/); });

/* ---------- projects ---------- */
check('Shared data asks before it changes', async t => { t.dialogs.length = 0; const r = await t.p.evaluate(async () => { clr(); mk([sq(0, 0, 1, { v: 1 })], 'shared'); await __ev('saveCurrentProject(true)'); const ds = __ev('mkLayers[0].datasetId'); __ev('projectsCache').push({ id: 'other', name: 'Other project', datasetIds: [ds], dsIds: [ds], layers: [{ datasetId: ds }], makerLayers: [{ datasetId: ds }] }); const used = __ev('datasetUsedBy')(ds); await calc('v', '9'); const l = __ev('mkLayers[0]'); const o = { used: used.length, copied: l.datasetId !== ds, orig: __ev('datasetById')(ds).geojson.features[0].properties.v, now: l.geojson.features[0].properties.v }; const pc = __ev('projectsCache'); pc.splice(pc.findIndex(p => p.id === 'other'), 1); return o; }); assert.deepEqual(r, { used: 2, copied: true, orig: 1, now: 9 }); assert.ok(t.dialogs.some(d => /Other project/.test(d))); });
check('A duplicate has its own data', async t => { const r = await t.p.evaluate(async () => { clr(); mk([sq(0, 0, 1, { v: 1 })], 'own'); await __ev('saveCurrentProject(true)'); const a = __ev('currentProjectId'), ds = __ev('mkLayers[0].datasetId'); await __ev('duplicateProject(currentProjectId)'); await W(400); const copy = __ev('projectsCache').find(p => p.id !== a && /copy/i.test(p.name)); await __ev('openProject(' + JSON.stringify(copy.id) + ')'); await W(700); const mine = __ev('mkLayers[0].datasetId'); await __ev('openProject(' + JSON.stringify(a) + ')'); await W(700); return { separate: mine !== ds, back: __ev('mkLayers[0].datasetId') === ds }; }); assert.deepEqual(r, { separate: true, back: true }); });

/* ---------- composer, exports, atlas ---------- */
check('Libraries load only when used', async t => { assert.deepEqual(t.early, []); });
check('Send to Composer, page shape, PDF', async t => { const r = await t.p.evaluate(async () => { clr(); const l = mk([1, 2, 3, 4].map((v, i) => sq(i * 8, 0, 7, { v, n: 'A' + i })), 'send'); Object.assign(l.style, { mode: 'grad', field: 'v' }); __ev('renderLayer(mkLayers[0]);switchModule("maker");mkMap.setView([3,14],4)'); await W(900); const before = __ev('pageState.orientation'); __ev('openModal("modal-send")'); document.getElementById('sendGoBtn').click(); for (let i = 0; i < 80 && !__ev('canvas.getObjects().length'); i++) await W(250); await W(900);
    const types = __ev('canvas.getObjects()').map(o => (o.data || {}).type); await __ev('loadLib("jspdf")'); const pdf = await __ev('layoutPdfBlob(150)'); return { before, after: __ev('pageState.orientation'), types, head: await pdf.slice(0, 5).text() }; });
  assert.equal(r.before, 'portrait'); assert.equal(r.after, 'landscape'); assert.ok(r.types.includes('mapFrame') && r.types.includes('legend')); assert.equal(r.head, '%PDF-'); });
check('A layout in use keeps its page', async t => { const r = await t.p.evaluate(async () => { const s = __ev('pageState'); s.orientation = 'portrait'; __ev('applyPageSize()'); const c = document.createElement('canvas'); c.width = 400; c.height = 200; __ev('receiveFromMaker')(c.toDataURL(), 100, [], false); await W(500); return s.orientation; }); assert.equal(r, 'portrait'); });
check('Cartogram labels sent are the ones shown', async t => { const r = await t.p.evaluate(async () => { clr(); __ev('switchModule("maker")'); const l = mk([...Array(60)].map((_, i) => sq((i % 10), Math.floor(i / 10), 0.9, { v: 1 + i, n: 'A long label ' + i })), 'carto'); Object.assign(l.style, { mode: 'carto', cartoField: 'v', cartoKind: 'noncontig' }); l.labels.enabled = true; l.labels.field = 'n'; l.labels.noOverlap = true; __ev('mkMap.setView([3,5],5);renderLayer(mkLayers[0])'); await W(700); return { sent: __ev('collectLabelPlacements()').length, shown: document.querySelectorAll('.mk-label-' + l.id + '.leaflet-zoom-animated').length }; }); assert.ok(r.shown > 0 && r.shown < 60, JSON.stringify(r)); assert.ok(r.sent > 0 && r.sent <= r.shown, JSON.stringify(r)); });
check('Atlas: both styles open on their own', async t => { const h = await t.p.evaluate(async () => { clr(); __ev('switchModule("maker")'); const l = mk([1, 2, 3].map((v, i) => sq(i * 2, 0, 1, { v })), 'atlas'); Object.assign(l.style, { mode: 'grad', field: 'v' }); __ev('renderLayer(mkLayers[0]);mkMap.setView([0,3],5)'); await W(500); await __ev('atSendFromMaker()'); await __ev('atSendFromMaker()'); const o = {}; for (const m of ['book', 'scroll']) { __ev('atlas.mode="' + m + '"'); o[m] = __ev('buildAtlasHtml(atlas,true)'); } const e = await __ev('encodeShare(atSharePayload())'); window.__d = await __ev('decodeShare')(e); o.share = __ev('atSanitize(window.__d.atlas)').pages.length; o.pages = __ev('atlas.pages.length'); return o; });
  assert.equal(h.share, h.pages); for (const m of ['book', 'scroll']) { pages['/' + m] = h[m]; const q = await t.ctx.newPage(), er = []; q.on('pageerror', e => er.push(e.message)); await q.goto(t.base + '/' + m); await q.waitForTimeout(1500); assert.deepEqual(er, []); assert.ok((await q.evaluate(() => document.body.innerText.trim().length)) > 0); await q.setViewportSize({ width: 375, height: 740 }); await q.waitForTimeout(400); assert.ok(await q.evaluate(() => document.documentElement.scrollWidth) <= 376, m + ' is wider than a phone'); await q.close(); } });

/* ---------- keyboard ---------- */
check('Colour buttons are named and ✕ returns focus', async t => { const r = await t.p.evaluate(async () => { __ev('switchModule("maker")'); clr(); mk([pt(0, 0, { v: 1 })], 'k'); __ev('mkSelectedId=mkLayers[0].id;renderMakerPanels()'); await W(300); const names = [...document.querySelectorAll('#stColor + .cs-sw, #stStrokeColor + .cs-sw')].map(b => b.getAttribute('aria-label')); const b = document.createElement('button'); document.body.appendChild(b); b.focus(); __ev('openModal("modal-spatial")'); await W(150); document.querySelector('#modal-spatial .modal-x').click(); const ok = document.activeElement === b; b.remove(); return { names, ok }; }); assert.equal(r.names.length, 2); assert.ok(!r.names.includes('Choose a colour')); assert.ok(r.ok); });

/* ---------- the parts that need no browser ---------- */
function staticChecks() {
  const big = [...SRC.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).sort((a, b) => b.length - a.length)[0];
  new vm.Script(big);
  assert.ok(!SRC.includes('window.__ev'), 'the test hook is in index.html');
  const v = /const MOM_VERSION='([\d.]+)/.exec(SRC)[1], f = fs.readFileSync(path.join(__dirname, '..', 'version.txt'), 'utf8');
  assert.ok(f.includes(v), 'version.txt says ' + f.trim() + ', the app says ' + v);
}

async function run(name) {
  const server = http.createServer((q, a) => { const h = pages[q.url.split('?')[0]]; a.writeHead(h ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }); a.end(h || ''); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const b = await playwright[name].launch({ args: name === 'chromium' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [] });
  const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } }), p = await ctx.newPage(), dialogs = [], errors = [];
  p.on('dialog', d => { dialogs.push(d.message()); d.accept(d.type() === 'prompt' ? 'X' : undefined).catch(() => {}); });
  p.on('pageerror', e => errors.push(e.message));
  let failed = 0;
  try {
    await p.goto(base + '/', { waitUntil: 'load' });
    await p.waitForFunction(() => window.__ev && document.querySelectorAll('.proj-card').length > 0, null, { timeout: 30000 });
    const early = await p.evaluate(() => ['shp', 'jspdf', 'html2canvas', 'XLSX', 'proj4'].filter(k => window[k]));
    await p.locator('.proj-card[data-id] .proj-thumb').first().click(); await p.waitForTimeout(700);
    await p.evaluate(pageHelpers);
    for (const c of checks) {
      const n = errors.length; let bad = '';
      try { await c.fn({ p, ctx, base, dialogs, early }); if (errors.length > n) bad = 'page error: ' + errors.slice(n).join(' | '); }
      catch (e) { bad = e.message.split('\n').slice(0, 14).join(' '); }
      if (bad) failed++;
      console.log((bad ? 'FAIL ' : 'ok   ') + name.padEnd(9) + c.name + (bad ? '\n       ' + bad.slice(0, 600) : ''));
    }
  } finally { await b.close(); server.close(); }
  return failed;
}

(async () => {
  let failed = 0;
  try { staticChecks(); console.log('ok   syntax, version and hook'); } catch (e) { failed++; console.log('FAIL ' + e.message); }
  const names = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
  for (const n of names) failed += await run(n);
  console.log(failed ? '\n' + failed + ' failed' : '\nAll passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
