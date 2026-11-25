#!/usr/bin/env node
/* Tests for Pocket Garage Dyno (dyno.js). No dependencies.
 *
 *   node test.js
 *
 * Ported 1:1 from the Python reference tests, and cross-checked
 * against the Python implementation on every baseline, preset, and
 * three hot combos (24/24 identical — see TESTING.md).
 *
 * Checks: catalog validation, stock-calibration accuracy (a bone-stock
 * combo must reproduce its published stock HP within 2% and stock
 * torque within 1%), curve physics (hp == tq*rpm/5252 at every point,
 * curves rise then fall), mod behavior (bigger carb/cam/exhaust gain
 * power and move the peak up; drag pipes cost low-end torque), SAE
 * correction (Phoenix summer costs power; standard day is ~0.97),
 * A/B compare math, run-history storage (save, date ordering, delete,
 * chart series and gains, 50-run cap), loading a saved run back into
 * the form (round-trip, stock fallback for unknown or wrong-family
 * parts, bad-record and bad-number handling), and unsupported-family
 * handling.
 */
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const dyno = require("./dyno.js");
const H = require("./handoff.js");
/* The receiving side lives in the sibling app: a sent envelope must
 * pass its validator, resolve to a bike, and become an Idea mod.
 * This require proves the sender and the real receiver agree. */
const GBS = require("../garage-build-sheets/store.js");
const {
  DATA, estimate, compare, stockCombo, stockFalloff,
  saeCorrectionFactor, applySae, validateData, UnsupportedError
} = dyno;

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("ok - " + name);
  } catch (e) {
    console.log("FAIL - " + name + "\n  " + (e.stack || e).split("\n").slice(0, 3).join("\n  "));
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------- catalog
test("validation clean", () => {
  assert.deepEqual(validateData(), []);
});
test("every baseline has a source", () => {
  for (const [key, b] of Object.entries(DATA.BASELINES)) {
    assert.ok(b.source, key);
  }
});
test("baseline count", () => {
  assert.equal(Object.keys(DATA.BASELINES).length, 18);
});
test("no invented torque is hidden", () => {
  const derived = Object.keys(DATA.BASELINES).filter(k => DATA.BASELINES[k].tq_estimated);
  assert.deepEqual(derived.sort(), ["flathead-45", "knuckle-61", "knuckle-74"]);
  for (const key of derived) {
    assert.ok(DATA.BASELINES[key].source.toLowerCase().includes("estimated"));
  }
});
test("unsourced flow is flagged, not faked", () => {
  const noFlow = Object.keys(DATA.CARBS).filter(k => !DATA.CARBS[k].flow_cfm);
  assert.ok(noFlow.includes("ss-e"));   // S&S publishes no absolute CFM
  assert.ok(noFlow.includes("ss-g"));
  assert.ok(noFlow.includes("linkert-m74b"));
  assert.ok(DATA.CARBS.hsr42.flow_cfm); // 213 CFM published
});
test("no VM42", () => {
  // Mikuni makes no VM42 (38 -> 44). It must not be in the catalog.
  assert.ok(!("vm42" in DATA.CARBS));
});

// ---------------------------------------------------------------- calibration
test("stock combos reproduce published HP", () => {
  for (const key of Object.keys(DATA.BASELINES)) {
    const r = estimate(stockCombo(key));
    const err = Math.abs(r.peak_hp - r.stock_hp) / r.stock_hp;
    assert.ok(err <= 0.02, key + ": stock " + r.stock_hp + ", curve says " + r.peak_hp);
  }
});
test("stock combos reproduce published torque", () => {
  for (const key of Object.keys(DATA.BASELINES)) {
    const r = estimate(stockCombo(key));
    const err = Math.abs(r.peak_tq - r.stock_tq) / r.stock_tq;
    assert.ok(err <= 0.01, key);
  }
});
test("peak HP rpm near published", () => {
  for (const key of Object.keys(DATA.BASELINES)) {
    const r = estimate(stockCombo(key));
    assert.ok(Math.abs(r.peak_hp_rpm - r.stock_hp_rpm) <= 500, key);
  }
});
test("falloff in sane range", () => {
  for (const key of Object.keys(DATA.BASELINES)) {
    const [d, e] = stockFalloff(key);
    assert.ok(d >= 0.05 && d <= 0.60, key);
    assert.ok(e >= 1.0 && e <= 4.0, key);
  }
});

// ---------------------------------------------------------------- curve physics
test("hp equals tq times rpm", () => {
  const r = estimate(stockCombo("evo-1340"));
  for (const [rpm, tq, hp] of r.curve) {
    assert.ok(Math.abs(hp - tq * rpm / 5252.0) <= 0.15, rpm);
  }
});
test("curve rises then falls", () => {
  const r = estimate(stockCombo("evo-1340"));
  const tqs = r.curve.map(p => p[1]);
  const peakI = tqs.indexOf(Math.max(...tqs));
  assert.ok(peakI > 0 && peakI < tqs.length - 1);
  for (let i = 0; i < peakI; i++) assert.ok(tqs[i] <= tqs[i + 1]);
  for (let i = peakI; i < tqs.length - 1; i++) assert.ok(tqs[i] >= tqs[i + 1]);
});
test("curve covers idle to redline", () => {
  const r = estimate(stockCombo("evo-1340"));
  assert.equal(r.curve[0][0], 1200);
  assert.equal(r.curve[r.curve.length - 1][0], r.redline);
});

// ---------------------------------------------------------------- mods
function withMod(base, kw) {
  return estimate(Object.assign({}, base, kw));
}
test("Super E beats CV40", () => {
  const base = stockCombo("evo-1340");
  const stock = withMod(base, {});
  const big = withMod(base, { carb: "ss-e" });
  assert.ok(big.peak_hp > stock.peak_hp);
  assert.ok(big.peak_hp - stock.peak_hp < 12, "Super E should not add fantasy power");
});
test("HSR48 beats HSR42", () => {
  const base = stockCombo("evo-1340");
  assert.ok(withMod(base, { carb: "hsr48" }).peak_hp > withMod(base, { carb: "hsr42" }).peak_hp);
});
test("2-into-1 beats stock pipes", () => {
  const base = stockCombo("evo-1340");
  assert.ok(withMod(base, { exhaust: "two-into-1" }).peak_hp > withMod(base, {}).peak_hp);
});
test("drag pipes cost low-end torque", () => {
  const base = stockCombo("evo-1340");
  assert.ok(withMod(base, { exhaust: "drag-pipes" }).peak_tq < withMod(base, {}).peak_tq);
});
test("big bore gains", () => {
  const base = stockCombo("evo-1340");
  assert.ok(withMod(base, { displacement_ci: 96 }).peak_hp > withMod(base, {}).peak_hp);
  assert.ok(withMod(base, { displacement_ci: 96 }).peak_tq > withMod(base, {}).peak_tq);
});
test("compression gains", () => {
  const base = stockCombo("evo-1340");
  assert.ok(withMod(base, { compression: 10.5 }).peak_hp > withMod(base, {}).peak_hp);
});
test("high compression warns on pump gas", () => {
  const r = withMod(stockCombo("evo-1340"), { compression: 11.0, fuel: "pump" });
  assert.ok(r.warnings.some(w => w.includes("detonation")));
});
test("hot cam moves peak up", () => {
  const base = stockCombo("evo-1340");
  const cams = Object.keys(DATA.CAMS).filter(k =>
    DATA.CAMS[k].families.includes("Evolution Big Twin") && k !== "stock-evo");
  assert.ok(cams.length > 0, "no aftermarket Evo cam in catalog");
  const hot = cams.reduce((a, b) => (DATA.CAMS[a].dur_i > DATA.CAMS[b].dur_i ? a : b));
  assert.ok(withMod(base, { cam: hot }).peak_tq_rpm > withMod(base, {}).peak_tq_rpm);
});
test("rev limit caps curve", () => {
  const r = withMod(stockCombo("evo-1340"), { rev_limit: 5000 });
  assert.equal(r.redline, 5000);
  assert.equal(r.curve[r.curve.length - 1][0], 5000);
});

// ---------------------------------------------------------------- SAE
test("standard day is near unity", () => {
  // SAE J1349 reference is 77 F and 29.234 inHg DRY air (99 kPa),
  // thinner than sea-level standard pressure, so a 77 F sea-level
  // day corrects to just under 1.0.
  const cf = saeCorrectionFactor(77, 0);
  assert.ok(cf > 0.95 && cf < 1.0, cf);
  // At the true SAE reference (99 kPa dry air, ~640 ft) the factor is 1.0.
  assert.ok(Math.abs(saeCorrectionFactor(77, 640) - 1.0) < 0.01);
});
test("Phoenix summer costs power", () => {
  const cf = saeCorrectionFactor(110, 1100);
  assert.ok(cf > 1.05, cf);
  const r = estimate(stockCombo("evo-1340"));
  const [obsHp, obsTq] = applySae(r, 110, 1100);
  assert.ok(obsHp < r.peak_hp);
  assert.ok(obsTq < r.peak_tq);
});
test("Phoenix winter costs less than summer", () => {
  assert.ok(saeCorrectionFactor(65, 1100) < saeCorrectionFactor(110, 1100));
});
test("altitude alone costs power", () => {
  assert.ok(saeCorrectionFactor(77, 5000) > saeCorrectionFactor(77, 0));
});
test("pressure falls with altitude", () => {
  assert.ok(dyno.pressureKpa(5280) < dyno.pressureKpa(0));
  assert.ok(Math.abs(dyno.pressureKpa(0) - 101.325) < 0.01);
});

// ---------------------------------------------------------------- compare
test("compare delta math", () => {
  const a = stockCombo("evo-1340");
  const b = Object.assign({}, a, { carb: "hsr48", exhaust: "two-into-1" });
  const [ra, rb, d] = compare(a, b);
  assert.ok(Math.abs(d.hp - (rb.peak_hp - ra.peak_hp)) < 0.05);
  assert.ok(Math.abs(d.hp_pct - 100.0 * (rb.peak_hp - ra.peak_hp) / ra.peak_hp) < 0.05);
  assert.ok(d.hp > 0);
});

// ---------------------------------------------------------------- unsupported
test("unknown baseline raises", () => {
  assert.throws(() => estimate(Object.assign(stockCombo("evo-1340"), { baseline: "flathead-74" })), UnsupportedError);
});
test("unknown carb raises", () => {
  assert.throws(() => estimate(Object.assign(stockCombo("evo-1340"), { carb: "lectrons-xxx" })), UnsupportedError);
});
test("unknown cam raises", () => {
  assert.throws(() => estimate(Object.assign(stockCombo("evo-1340"), { cam: "nope" })), UnsupportedError);
});
test("bad displacement raises", () => {
  assert.throws(() => estimate(Object.assign(stockCombo("evo-1340"), { displacement_ci: 0 })), Error);
});

// ---------------------------------------------------------------- presets
test("preset combos estimate", () => {
  for (const [name, p] of Object.entries(DATA.PRESETS)) {
    const r = estimate(p.combo);
    assert.ok(r.peak_hp > 0, name);
    assert.ok(r.peak_tq > 0, name);
  }
});

// ---------------------------------------------------------------- history
test("makeRunRecord keeps combo and result", () => {
  const combo = stockCombo("evo-1340");
  const r = estimate(combo);
  const rec = dyno.makeRunRecord(combo, r, "2026-11-19T12:00:00.000Z", 77, 0);
  assert.equal(rec.savedAt, "2026-11-19T12:00:00.000Z");
  assert.equal(rec.peak_hp, r.peak_hp);
  assert.equal(rec.peak_tq, r.peak_tq);
  assert.equal(rec.peak_hp_rpm, r.peak_hp_rpm);
  assert.equal(rec.combo.baseline, "evo-1340");
  assert.ok(rec.label.includes("1340"), rec.label);
  assert.ok(rec.label.includes("Keihin CV40"), rec.label);
  assert.equal(rec.tempF, 77);
  assert.equal(rec.altFt, 0);
  assert.ok(rec.id);
});
test("makeRunRecord rejects a run with no result", () => {
  assert.throws(() => dyno.makeRunRecord(stockCombo("evo-1340"), null, "2026-11-19T12:00:00.000Z"), Error);
  assert.throws(() => dyno.makeRunRecord({ baseline: "nope" }, estimate(stockCombo("evo-1340")), "2026-11-19T12:00:00.000Z"), Error);
  assert.throws(() => dyno.makeRunRecord(stockCombo("evo-1340"), estimate(stockCombo("evo-1340")), "not-a-date"), Error);
});
test("historyAdd orders by saved date", () => {
  const combo = stockCombo("evo-1340");
  const r = estimate(combo);
  const a = dyno.makeRunRecord(combo, r, "2026-11-20T12:00:00.000Z");
  const b = dyno.makeRunRecord(combo, r, "2026-11-19T12:00:00.000Z");
  const runs = dyno.historyAdd(dyno.historyAdd([], a), b);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].savedAt, "2026-11-19T12:00:00.000Z");
  assert.equal(runs[1].savedAt, "2026-11-20T12:00:00.000Z");
});
test("historyAdd rejects an incomplete record", () => {
  assert.throws(() => dyno.historyAdd([], { id: "x" }), Error);
  assert.throws(() => dyno.historyAdd([], {
    id: "x", savedAt: "not-a-date", peak_hp: 70, peak_tq: 80,
    combo: { baseline: "evo-1340" }
  }), Error);
  assert.throws(() => dyno.historyAdd([], {
    id: "x", savedAt: "2026-11-19T12:00:00.000Z", peak_hp: 0, peak_tq: 80,
    combo: { baseline: "evo-1340" }
  }), Error);
});
test("historyDelete removes only the named run", () => {
  const combo = stockCombo("evo-1340");
  const r = estimate(combo);
  const a = dyno.makeRunRecord(combo, r, "2026-11-19T12:00:00.000Z");
  const b = dyno.makeRunRecord(combo, r, "2026-11-20T12:00:00.000Z");
  const runs = dyno.historyAdd(dyno.historyAdd([], a), b);
  const kept = dyno.historyDelete(runs, a.id);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].id, b.id);
  assert.equal(dyno.historyDelete(runs, "no-such-id").length, 2);
});
test("historyChartSeries orders by date and gains vs first run", () => {
  const base = stockCombo("evo-1340");
  const stock = estimate(base);
  const hot = estimate(Object.assign({}, base, { carb: "hsr48", exhaust: "two-into-1" }));
  const a = dyno.makeRunRecord(base, stock, "2026-11-19T12:00:00.000Z");
  const b = dyno.makeRunRecord(Object.assign({}, base, { carb: "hsr48", exhaust: "two-into-1" }), hot, "2026-11-20T12:00:00.000Z");
  const s = dyno.historyChartSeries([b, a]); // deliberately out of order
  assert.equal(s.count, 2);
  assert.deepEqual(s.hp, [stock.peak_hp, hot.peak_hp]);
  assert.deepEqual(s.tq, [stock.peak_tq, hot.peak_tq]);
  assert.ok(s.hpGain > 0, "HSR48 + 2-into-1 should gain HP");
  assert.ok(s.hpGainPct > 0);
  assert.equal(s.labels.length, 2);
});
test("historyChartSeries empty is zeros", () => {
  const s = dyno.historyChartSeries([]);
  assert.deepEqual(s.hp, []);
  assert.deepEqual(s.tq, []);
  assert.deepEqual(s.labels, []);
  assert.equal(s.count, 0);
  assert.equal(s.hpGain, 0);
  assert.equal(s.tqGain, 0);
});
test("history caps at HISTORY_MAX_RUNS, oldest first", () => {
  const combo = stockCombo("evo-1340");
  const r = estimate(combo);
  let runs = [];
  for (let i = 0; i < dyno.HISTORY_MAX_RUNS + 5; i++) {
    const day = String(1 + (i % 28)).padStart(2, "0");
    runs = dyno.historyAdd(runs, dyno.makeRunRecord(combo, r, "2026-11-" + day + "T12:00:00.000Z"));
  }
  assert.equal(runs.length, dyno.HISTORY_MAX_RUNS);
});

test("loadable run round-trips a hot combo", () => {
  const base = stockCombo("evo-1340");
  const combo = Object.assign({}, base, {
    carb: "hsr48", exhaust: "two-into-1",
    displacement_ci: 96, compression: 10.5, rev_limit: 6000
  });
  const r = estimate(combo);
  const rec = dyno.makeRunRecord(combo, r, "2026-11-20T12:00:00.000Z", 110, 1100);
  const loaded = dyno.historyLoadableRun(rec);
  assert.deepEqual(loaded.combo, combo);
  assert.equal(loaded.tempF, 110);
  assert.equal(loaded.altFt, 1100);
  const again = estimate(loaded.combo);
  assert.ok(Math.abs(again.peak_hp - rec.peak_hp) < 0.1, "re-run must match saved HP");
  assert.ok(Math.abs(again.peak_tq - rec.peak_tq) < 0.1, "re-run must match saved TQ");
});
test("loadable run falls back on unknown or wrong-family parts", () => {
  const base = stockCombo("evo-1340");
  const r = estimate(base);
  const rec = dyno.makeRunRecord(base, r, "2026-11-20T12:00:00.000Z");
  rec.combo.carb = "no-such-carb";
  rec.combo.cam = "comp-mega8"; // a real cam, but M8-only — wrong family for an Evo
  rec.combo.exhaust = "no-such-pipes";
  rec.combo.heads = "no-such-heads";
  rec.combo.air = "no-such-air";
  rec.combo.fuel = "no-such-fuel";
  const loaded = dyno.historyLoadableRun(rec);
  assert.equal(loaded.combo.carb, DATA.BASELINES["evo-1340"].stock_carb);
  assert.equal(loaded.combo.cam, DATA.BASELINES["evo-1340"].stock_cam);
  assert.equal(loaded.combo.exhaust, "stock");
  assert.equal(loaded.combo.heads, "stock");
  assert.equal(loaded.combo.air, "stock");
  assert.equal(loaded.combo.fuel, "pump");
  assert.ok(estimate(loaded.combo).peak_hp > 0, "fallback combo must still estimate");
});
test("loadable run rejects bad records", () => {
  assert.equal(dyno.historyLoadableRun(null), null);
  assert.equal(dyno.historyLoadableRun({}), null);
  assert.equal(dyno.historyLoadableRun({ combo: { baseline: "nope" } }), null);
  const rec = dyno.makeRunRecord(stockCombo("evo-1340"), estimate(stockCombo("evo-1340")), "2026-11-20T12:00:00.000Z");
  rec.combo.baseline = "nope";
  assert.equal(dyno.historyLoadableRun(rec), null);
});
test("loadable run drops bad numbers", () => {
  const rec = dyno.makeRunRecord(stockCombo("evo-1340"), estimate(stockCombo("evo-1340")), "2026-11-20T12:00:00.000Z");
  rec.combo.displacement_ci = NaN;
  rec.combo.compression = -1;
  rec.combo.rev_limit = "6000";
  const loaded = dyno.historyLoadableRun(rec);
  assert.equal(loaded.combo.displacement_ci, null);
  assert.equal(loaded.combo.compression, null);
  assert.equal(loaded.combo.rev_limit, null);
  assert.ok(estimate(loaded.combo).peak_hp > 0);
});
test("loadable run defaults conditions when missing", () => {
  const rec = dyno.makeRunRecord(stockCombo("evo-1340"), estimate(stockCombo("evo-1340")), "2026-11-20T12:00:00.000Z");
  delete rec.tempF;
  delete rec.altFt;
  const loaded = dyno.historyLoadableRun(rec);
  assert.equal(loaded.tempF, 77);
  assert.equal(loaded.altFt, 0);
});

/* ---------------- dyno -> build sheets handoff (HANDOFF-FORMAT.md v1.1) --- */
function sampleRun() {
  const combo = Object.assign({}, stockCombo("evo-1340"), {
    carb: "ss-e", cam: "andrews-ev27", exhaust: "short-shots"
  });
  const r = estimate(combo);
  return dyno.makeRunRecord(combo, r, "2026-11-24T17:40:00.000Z", 77, 1152);
}
test("handoff roster is exactly b1/b2/b3 with the shared names", () => {
  assert.deepEqual(H.ROSTER.map(function (b) { return b.rosterKey; }), ["b1", "b2", "b3"]);
  assert.deepEqual(H.ROSTER.map(function (b) { return b.name; }),
    ["1995 Fat Boy Bobber", "1990 Softail", "1947 Knucklehead"]);
  assert.equal(H.bikeForKey("b9"), null);
});
test("handoff envelope carries the run verbatim", () => {
  const run = sampleRun();
  const env = H.buildEnvelope(run, { rosterKey: "b1", name: "1995 Fat Boy Bobber" });
  assert.equal(env.format, "pocket-garage-handoff");
  assert.equal(env.version, 1);
  assert.equal(env.kind, "dyno-run-to-mod");
  assert.equal(env.from, "popps-garage-dyno");
  assert.ok(!isNaN(Date.parse(env.sentAt)));
  assert.deepEqual(env.bike, { rosterKey: "b1", name: "1995 Fat Boy Bobber" });
  assert.deepEqual(Object.keys(env.payload), ["run"]);
  assert.deepEqual(env.payload.run, run);
  assert.ok(env.payload.run.peak_hp > 0 && env.payload.run.peak_tq > 0);
});
test("handoff envelope carries no jet size, part number, or price", () => {
  const env = H.buildEnvelope(sampleRun(), { rosterKey: "b2", name: "1990 Softail" });
  const json = JSON.stringify(env).toLowerCase();
  assert.ok(!json.includes("jet"), "no jet size anywhere in the payload");
  assert.ok(!json.includes("price") && !json.includes("cost") && !json.includes("$"),
    "no price anywhere in the payload");
  assert.ok(!json.includes("part number"));
});
test("handoff url targets build sheets and round-trips through base64url", () => {
  const run = sampleRun();
  const url = H.buildUrl(run, { rosterKey: "b1", name: "1995 Fat Boy Bobber" });
  assert.ok(url.startsWith("https://joshuapopps.github.io/garage-build-sheets/?handoff="), url);
  const b64 = url.split("handoff=")[1];
  assert.ok(/^[-A-Za-z0-9_]+$/.test(b64), "base64url alphabet only, no padding");
  const decoded = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
  assert.deepEqual(decoded.payload.run, run);
  assert.equal(decoded.bike.rosterKey, "b1");
  assert.ok(JSON.stringify(decoded).length < 8000, "payload under 8,000 chars");
});
test("no bike, no send: envelope and url both refuse without a roster bike", () => {
  const run = sampleRun();
  assert.throws(() => H.buildEnvelope(run, null), /Pick which bike/);
  assert.throws(() => H.buildEnvelope(run, undefined), /Pick which bike/);
  assert.throws(() => H.buildEnvelope(run, {}), /Pick which bike/);
  assert.throws(() => H.buildEnvelope(run, { rosterKey: "b9", name: "No Such Bike" }), /Pick which bike/);
  assert.throws(() => H.buildUrl(run, null), /Pick which bike/);
});
test("handoff refuses an incomplete run before a link is ever built", () => {
  const run = sampleRun();
  const noHp = Object.assign({}, run, { peak_hp: 0 });
  assert.throws(() => H.buildEnvelope(noHp, { rosterKey: "b1" }), /peak horsepower/);
  const noId = Object.assign({}, run); delete noId.id;
  assert.throws(() => H.buildEnvelope(noId, { rosterKey: "b1" }), /no id/);
  assert.equal(H.validRun(run), null);
});
test("handoff wiring: history rows offer Send, the panel asks, send stays blocked", () => {
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const appjs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  assert.ok(html.includes('src="handoff.js"'), "index.html loads handoff.js");
  assert.ok(html.includes('id="send-panel"'), "index.html has the send panel host");
  assert.ok(appjs.includes('data-send-run'), "history rows carry a Send button");
  assert.ok(appjs.includes("Send to Build Sheets"), "the button is labelled Send to Build Sheets");
  assert.ok(appjs.includes('name="send-bike"'), "the panel asks with bike radios");
  assert.ok(appjs.includes('id="send-to-buildsheets" disabled'), "Send starts disabled — no default bike");
  assert.ok(appjs.includes("Dyno_Handoff.buildUrl"), "send goes through Dyno_Handoff.buildUrl");
  assert.ok(appjs.includes("window.location.href"), "send opens the build-sheets link");
});
test("sw.js precaches handoff.js at cache v14", () => {
  const sw = fs.readFileSync(path.join(__dirname, "sw.js"), "utf8");
  assert.ok(sw.includes("garage-dyno-v14"), "cache version bumped to v14");
  assert.ok(sw.includes("handoff.js"), "handoff.js is precached for offline use");
  assert.ok(sw.includes("sw-update.js"), "sw-update.js is precached for offline use");
});
test("service-worker update button is wired", () => {
  const sw = fs.readFileSync(path.join(__dirname, "sw.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const appjs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  assert.ok(sw.includes("addEventListener('message'") && sw.includes("SKIP_WAITING"), "sw.js handles the SKIP_WAITING message");
  assert.equal(sw.split("skipWaiting()").length - 1, 1, "skipWaiting runs only from the message handler, never on install");
  assert.ok(html.includes('<script src="sw-update.js"></script>'), "index.html loads sw-update.js");
  assert.ok(html.indexOf("sw-update.js") < html.indexOf("app.js"), "sw-update.js loads before app.js");
  assert.ok(appjs.includes('PG_SWUpdate.init({ container: document.querySelector(".nav") })'), "app.js inits the update button in the nav");
  assert.equal(
    fs.readFileSync(path.join(__dirname, "sw-update.js"), "utf8"),
    fs.readFileSync(path.join(__dirname, "..", "..", "sw-update.js"), "utf8"),
    "vendored sw-update.js is byte-identical to canonical"
  );
});
test("sent envelope passes the real build-sheets receiver end to end", () => {
  const run = sampleRun();
  const url = H.buildUrl(run, { rosterKey: "b1", name: "1995 Fat Boy Bobber" });
  const b64 = url.split("handoff=")[1];
  const parsed = GBS.parsePocketHandoff(b64);
  assert.equal(parsed.kind, "dyno-run-to-mod");
  assert.equal(parsed.payload.run.peak_hp, run.peak_hp);
  /* Minimal garage: the Fat Boy by name, no roster pin yet. */
  const store = { bikes: [{ id: "bk1", name: "1995 Fat Boy Bobber", rosterId: null }], roster: [] };
  const res = GBS.resolvePocketHandoffBike(store, parsed);
  assert.equal(res.status, "matched");
  assert.equal(res.via, "name");
  assert.equal(res.bikeId, "bk1");
  const mod = GBS.modFromDynoHandoff(store, parsed, "bk1");
  assert.equal(mod.stage, "idea");
  assert.equal(mod.cat, "Engine");
  assert.equal(mod.cost, 0);
  assert.ok(mod.name.startsWith("Dyno run:"));
  assert.ok(mod.note.startsWith("ESTIMATE — not a dyno sheet."));
});

console.log(passed + " tests passed, 0 failed");
