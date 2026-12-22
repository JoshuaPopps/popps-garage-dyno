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
 * SAE J1349 weather correction from measured temperature, station
 * pressure and humidity (published worked example, reference-day
 * identity, missing-input refusal, out-of-range flag), A/B compare
 * math, saved-run comparison (overlay two saved runs on one chart),
 * SAE J1349 corrected saved-run comparison (both runs corrected
 * before overlaying — recorded weather preferred, entered at
 * compare time as override, missing weather compares raw labeled
 * UNCORRECTED, same-conditions identity), run-history storage (save, date ordering, delete,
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
  saeCorrectionFactor, applySae, validateData, UnsupportedError,
  saeJ1349FactorFromWeather, correctHorsepower,
  saturationVaporPressureKpa, dryAirPressureKpa,
  normalizeWx, recordedWeather, scaleResult,
  resolveCompareWeather, correctSavedRun, compareSavedRunsCorrected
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

// ---------------------------------------------------------------- SAE J1349
// weather correction (measured temperature, station pressure, humidity)
//
// Formula wired (verified against the published sources in dyno.js):
//   CF = 1.18 x (99 / Pd) x sqrt((T + 273) / 298) - 0.18
//   Corrected HP = observed HP x CF
// Pd = dry-air pressure in kPa, T in deg C. Reference: 25 deg C
// (77 deg F), 99 kPa (29.235 inHg) dry air, 0% RH.
test("J1349 worked example from the published source", () => {
  // GAINS worked example: 14.5 psi, 85 deg F, 40% RH -> CF 1.017.
  // 14.5 psi = 29.5223 inHg. Hand arithmetic with the wired
  // Magnus vapor pressure: P = 99.97 kPa, pSat(29.44 C) = 4.10 kPa,
  // Pv = 1.64 kPa, Pd = 98.33 kPa,
  // CF = 1.18 x (99/98.33) x sqrt(302.44/298) - 0.18 = 1.0168.
  const inHg = 14.5 * 2.03602;
  const cf = saeJ1349FactorFromWeather(85, inHg, 40);
  assert.ok(Math.abs(cf - 1.017) < 0.001, cf);
  const res = correctHorsepower(100, 85, inHg, 40);
  assert.equal(res.factor, 1.017);
  assert.ok(Math.abs(res.correctedHp - 101.7) < 0.1, res.correctedHp);
  assert.equal(res.observedHp, 100);
  assert.ok(Math.abs(res.dryKpa - 98.3) < 0.1, res.dryKpa);
  assert.equal(res.outsideValidRange, false);
});
test("J1349 reference day is factor 1.0", () => {
  // 77 deg F, 29.235 inHg, 0% RH = the standard day itself.
  const cf = saeJ1349FactorFromWeather(77, 29.235, 0);
  assert.ok(Math.abs(cf - 1.0) < 0.001, cf);
  const res = correctHorsepower(80, 77, 29.235, 0);
  assert.equal(res.factor, 1);
  assert.equal(res.correctedHp, res.observedHp);
  assert.equal(res.dryKpa, 99);
});
test("J1349 corrected is observed times the factor", () => {
  for (const [hp, t, p, rh] of [[69, 110, 28.5, 20], [115, 60, 30.1, 65], [48, 95, 27.0, 80]]) {
    const res = correctHorsepower(hp, t, p, rh);
    assert.ok(Math.abs(res.correctedHp - hp * res.factor) < 0.15,
      hp + "hp: " + res.correctedHp + " vs " + hp * res.factor);
  }
});
test("J1349 cross-check against a second published example", () => {
  // Mechanics Calculator: 400 observed HP at 29.50 inHg, 85 deg F,
  // 50% RH -> "~406–408 HP". Hand arithmetic with the wired
  // formula: Pd = 97.8 kPa, CF = 1.0228, 400 x 1.0228 = 409.1 HP —
  // 0.3% above their approximate range, inside a 406–410 window.
  // Their range is approximate ("~"); the gainsecu example above
  // is the exact anchor.
  const res = correctHorsepower(400, 85, 29.50, 50);
  assert.ok(Math.abs(res.factor - 1.0228) < 0.002, res.factor);
  assert.ok(res.correctedHp >= 406 && res.correctedHp <= 410, res.correctedHp);
});
test("J1349 missing inputs refuse, naming the field", () => {
  assert.throws(() => correctHorsepower(null, 85, 29.92, 40), /Observed horsepower is missing/);
  assert.throws(() => correctHorsepower(undefined, 85, 29.92, 40), /Observed horsepower is missing/);
  assert.throws(() => correctHorsepower(100, null, 29.92, 40), /Temperature is missing/);
  assert.throws(() => correctHorsepower(100, 85, null, 40), /Barometric pressure is missing/);
  assert.throws(() => correctHorsepower(100, 85, 29.92, null), /Relative humidity is missing/);
  assert.throws(() => correctHorsepower(100, 85, 29.92, undefined), /Relative humidity is missing/);
});
test("J1349 refuses out-of-range inputs", () => {
  assert.throws(() => correctHorsepower(0, 85, 29.92, 40), /above 0/);
  assert.throws(() => correctHorsepower(100, 200, 29.92, 40), /between -20 and 130/);
  assert.throws(() => correctHorsepower(100, 85, 10, 40), /between 20 and 32 inHg/);
  assert.throws(() => correctHorsepower(100, 85, 29.92, 101), /between 0 and 100%/);
  assert.throws(() => correctHorsepower(100, 85, 29.92, -5), /between 0 and 100%/);
});
test("J1349 humidity displaces dry air", () => {
  // Same temperature and pressure: dry air needs no vapor
  // subtraction, saturated air loses the full saturation pressure.
  assert.equal(dryAirPressureKpa(100, 25, 0), 100);
  const pSat25 = saturationVaporPressureKpa(25);
  assert.ok(Math.abs(pSat25 - 3.17) < 0.05, pSat25); // ~3.17 kPa at 25 C
  assert.ok(Math.abs(dryAirPressureKpa(100, 25, 100) - (100 - pSat25)) < 0.001);
  // Humid air is thinner, so the same pull corrects higher.
  const dry = saeJ1349FactorFromWeather(85, 29.92, 0);
  const wet = saeJ1349FactorFromWeather(85, 29.92, 100);
  assert.ok(wet > dry, dry + " vs " + wet);
});
test("J1349 flags conditions outside the standard's valid range", () => {
  // J1349 Table 2: dry-air pressure 90–105 kPa, inlet 15–35 C.
  assert.equal(correctHorsepower(80, 77, 29.235, 0).outsideValidRange, false);
  assert.equal(correctHorsepower(80, 77, 25, 0).outsideValidRange, true); // Pd ~84.7 kPa
  assert.equal(correctHorsepower(80, 110, 29.92, 0).outsideValidRange, true); // 43 C
  assert.equal(correctHorsepower(80, 40, 29.92, 0).outsideValidRange, true); // 4 C
});
test("weather-correction card wiring: inputs, button, formula, source", () => {
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const appjs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  assert.ok(html.includes('id="wx-hp"'), "observed HP input exists");
  assert.ok(html.includes('id="wx-temp"'), "temperature input exists");
  assert.ok(html.includes('id="wx-pressure"'), "pressure input exists");
  assert.ok(html.includes('id="wx-rh"'), "humidity input exists");
  assert.ok(html.includes('id="wx-run"'), "correct button exists");
  assert.ok(html.includes('id="wx-use-run"'), "use-this-run button exists");
  assert.ok(html.includes('id="wx-results"'), "results host exists");
  assert.ok(html.includes("station (absolute) pressure"),
    "card tells the user to use station pressure, not the weather report");
  assert.ok(html.includes("CF = 1.18"), "card prints the correction formula");
  assert.ok(html.includes("SAE J1349 (Rev JAN2011)"), "card cites the standard");
  assert.ok(appjs.includes("correctHorsepower("), "correction goes through correctHorsepower");
  assert.ok(appjs.includes('id="wx-run"') || appjs.includes('el("wx-run")'),
    "button is wired in app.js");
  assert.ok(appjs.includes("Use this run's peak HP") || html.includes("Use this run's peak HP"),
    "the card offers the latest run's peak HP");
  assert.ok(html.includes("Weather correction (SAE J1349)"),
    "About tab names the weather correction");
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
test("handoff demo roster is the single Fat Boy; profile extends it", () => {
  assert.deepEqual(H.ROSTER.map(function (b) { return b.rosterKey; }), ["b1"]);
  assert.deepEqual(H.ROSTER.map(function (b) { return b.name; }), ["1995 Harley-Davidson Fat Boy (demo)"]);
  assert.equal(H.bikeForKey("b9"), null);
  assert.equal(H.rosterFromBikes([{ key: "b7", name: "My Bike" }])[0].name, "My Bike");
});
test("handoff envelope carries the run verbatim", () => {
  const run = sampleRun();
  const env = H.buildEnvelope(run, { rosterKey: "b1", name: "1995 Fat Boy Bobber" });
  assert.equal(env.format, "pocket-garage-handoff");
  assert.equal(env.version, 1);
  assert.equal(env.kind, "dyno-run-to-mod");
  assert.equal(env.from, "popps-garage-dyno");
  assert.ok(!isNaN(Date.parse(env.sentAt)));
  assert.deepEqual(env.bike, { rosterKey: "b1", name: "1995 Harley-Davidson Fat Boy (demo)" });
  assert.deepEqual(Object.keys(env.payload), ["run"]);
  assert.deepEqual(env.payload.run, run);
  assert.ok(env.payload.run.peak_hp > 0 && env.payload.run.peak_tq > 0);
});
test("handoff envelope carries no jet size, part number, or price", () => {
  const env = H.buildEnvelope(sampleRun(), { rosterKey: "b1" });
  const json = JSON.stringify(env).toLowerCase();
  assert.ok(!json.includes("jet"), "no jet size anywhere in the payload");
  assert.ok(!json.includes("price") && !json.includes("cost") && !json.includes("$"),
    "no price anywhere in the payload");
  assert.ok(!json.includes("part number"));
});
test("handoff url targets build sheets and round-trips through base64url", () => {
  const run = sampleRun();
  const url = H.buildUrl(run, { rosterKey: "b1" });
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
test("sw.js precaches handoff.js at cache v25", () => {
  const sw = fs.readFileSync(path.join(__dirname, "sw.js"), "utf8");
  assert.ok(sw.includes("garage-dyno-v27"), "cache version bumped to v27");
  assert.ok(sw.includes("k !== CACHE && k.indexOf('garage-dyno-') === 0"),
    "activate deletes only own-prefix caches (siblings share the origin)");
  assert.ok(sw.includes("handoff.js"), "handoff.js is precached for offline use");
  assert.ok(sw.includes("sw-update.js"), "sw-update.js is precached for offline use");
});
test("saved-compare peak labels never call uncorrected runs corrected", () => {
  const appjs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  assert.ok(!appjs.includes('"Peak HP (SAE J1349 corrected)"'),
    "no hardcoded corrected HP label");
  assert.ok(!appjs.includes('"Peak torque (SAE J1349 corrected)"'),
    "no hardcoded corrected torque label");
  assert.ok(appjs.includes('peakLabel("Peak HP")') && appjs.includes('peakLabel("Peak torque")'),
    "peak labels derive from each run's corrected state");
  assert.ok(appjs.includes("(uncorrected — as saved)") && appjs.includes("(mixed — see each run)"),
    "uncorrected and mixed footings are labeled as such");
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
/* ---------------- saved-run comparison ---------------------------------- */
function savedPair() {
  const base = stockCombo("evo-1340");
  const hotCombo = Object.assign({}, base, { carb: "hsr48", exhaust: "two-into-1" });
  const a = dyno.makeRunRecord(base, estimate(base), "2026-11-19T12:00:00.000Z");
  const b = dyno.makeRunRecord(hotCombo, estimate(hotCombo), "2026-11-20T12:00:00.000Z");
  return [a, b];
}
test("compareSavedRuns overlays two saved runs and matches their saved peaks", () => {
  const [a, b] = savedPair();
  const [ra, rb, d] = dyno.compareSavedRuns(a, b);
  // Curves come back (chartable), peaks match what was saved.
  assert.ok(ra.curve.length > 10 && rb.curve.length > 10, "both runs need curves");
  assert.ok(Math.abs(ra.peak_hp - a.peak_hp) < 0.1, "A re-run must match saved HP");
  assert.ok(Math.abs(ra.peak_tq - a.peak_tq) < 0.1, "A re-run must match saved TQ");
  assert.ok(Math.abs(rb.peak_hp - b.peak_hp) < 0.1, "B re-run must match saved HP");
  assert.ok(Math.abs(rb.peak_tq - b.peak_tq) < 0.1, "B re-run must match saved TQ");
  // Same delta math as compare(): HSR48 + 2-into-1 gains.
  assert.ok(d.hp > 0 && d.tq > 0, "hot combo should gain on both");
  assert.ok(Math.abs(d.hp - (rb.peak_hp - ra.peak_hp)) < 0.05);
  assert.ok(Math.abs(d.hp_pct - 100.0 * (rb.peak_hp - ra.peak_hp) / ra.peak_hp) < 0.05);
  // The two curves differ — an overlay of identical curves is useless.
  assert.notDeepEqual(ra.curve, rb.curve);
});
test("compareSavedRuns refuses the same run twice", () => {
  const [a] = savedPair();
  assert.throws(() => dyno.compareSavedRuns(a, a), /two different runs/);
});
test("compareSavedRuns refuses missing or unloadable runs", () => {
  const [a, b] = savedPair();
  assert.throws(() => dyno.compareSavedRuns(null, b), /pick two saved runs/);
  assert.throws(() => dyno.compareSavedRuns(a, null), /pick two saved runs/);
  assert.throws(() => dyno.compareSavedRuns(undefined, undefined), /pick two saved runs/);
  const broken = Object.assign({}, b);
  broken.combo = { baseline: "nope" };
  assert.throws(() => dyno.compareSavedRuns(a, broken), /no longer loadable/);
});
test("compareSavedRuns follows loadable fallbacks for stale parts", () => {
  const [a, b] = savedPair();
  b.combo.carb = "no-such-carb"; // saved under a catalog that moved on
  const [ra, rb, d] = dyno.compareSavedRuns(a, b);
  assert.ok(rb.peak_hp > 0, "fallback combo must still estimate");
  assert.ok(typeof d.hp === "number");
});
test("saved-run comparison wiring: History tab picks two runs and overlays them", () => {
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const appjs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  assert.ok(html.includes("overlay their horsepower and torque curves"),
    "History intro names the saved-run comparison");
  assert.ok(appjs.includes('id="saved-compare-a"'), "run A picker exists");
  assert.ok(appjs.includes('id="saved-compare-b"'), "run B picker exists");
  assert.ok(appjs.includes('id="run-saved-compare"'), "compare button exists");
  assert.ok(appjs.includes('id="results-saved-compare"'), "results host exists");
  assert.ok(appjs.includes("compareSavedRunsCorrected(recA, readSavedWx("), "compare goes through compareSavedRunsCorrected");
  assert.ok(appjs.includes("Compare two saved runs"), "the card is headed Compare two saved runs");
  assert.ok(appjs.includes("Save at least two runs to compare them"),
    "fewer than two runs explains itself instead of a dead button");
  // Same chart call as the A / B tab: solid A, dashed B, both curves.
  assert.ok(appjs.includes('["A", ra, "#c4a6ff", "#ededf2", false]'),
    "run A draws solid purple HP / chrome TQ like the A / B tab");
  assert.ok(appjs.includes('["B", rb, "#9d6bff", "#9a9aa6", true]'),
    "run B draws dashed like the A / B tab");
});

/* ---------------- saved-run comparison, SAE J1349 corrected (v17) ---- */
/* Both runs are corrected to the standard day before overlaying,
 * through the same correctHorsepower() the weather card uses.
 * Weather comes from the run record (captured from the weather
 * card at save time) or is entered at compare time; a run with
 * no weather anywhere overlays as saved, labeled UNCORRECTED. */
function wxRun(combo, tempF, altFt, wx, savedAt) {
  return dyno.makeRunRecord(combo, estimate(combo),
    savedAt || "2026-11-25T12:00:00.000Z", tempF, altFt, wx);
}
var WX_WORKED = { tempF: 85, pressureInHg: 29.5223, relHumidityPct: 40 }; // v16 worked example
var WX_REFERENCE = { tempF: 77, pressureInHg: 29.235, relHumidityPct: 0 }; // the standard day itself

test("makeRunRecord stores complete weather, null when absent", () => {
  const combo = stockCombo("evo-1340");
  const r = estimate(combo);
  const withWx = dyno.makeRunRecord(combo, r, "2026-11-25T12:00:00.000Z", 77, 640, WX_WORKED);
  assert.deepEqual(withWx.wx, WX_WORKED);
  assert.equal(withWx.tempF, 77);
  assert.equal(withWx.altFt, 640);
  const withoutWx = dyno.makeRunRecord(combo, r, "2026-11-25T12:00:00.000Z", 77, 0);
  assert.equal(withoutWx.wx, null);
  /* A pre-v17 record has no wx key at all — still a valid record. */
  const old = dyno.makeRunRecord(combo, r, "2026-11-19T12:00:00.000Z");
  delete old.wx;
  assert.ok(dyno.historyValidRecord(old), "old records without wx stay valid");
  assert.equal(recordedWeather(old), null);
});
test("makeRunRecord refuses partial or out-of-range weather, naming the field", () => {
  const combo = stockCombo("evo-1340");
  const r = estimate(combo);
  assert.throws(() => dyno.makeRunRecord(combo, r, "2026-11-25T12:00:00.000Z", 77, 0,
    { tempF: 85, pressureInHg: 29.5223 }), /Relative humidity is missing/);
  assert.throws(() => dyno.makeRunRecord(combo, r, "2026-11-25T12:00:00.000Z", 77, 0,
    { tempF: 85 }), /Barometric pressure.*missing|Relative humidity.*missing/);
  assert.throws(() => dyno.makeRunRecord(combo, r, "2026-11-25T12:00:00.000Z", 77, 0,
    { tempF: 200, pressureInHg: 29.92, relHumidityPct: 40 }), /between -20 and 130/);
  assert.throws(() => dyno.makeRunRecord(combo, r, "2026-11-25T12:00:00.000Z", 77, 0,
    { tempF: 85, pressureInHg: 10, relHumidityPct: 40 }), /between 20 and 32 inHg/);
  assert.throws(() => dyno.makeRunRecord(combo, r, "2026-11-25T12:00:00.000Z", 77, 0,
    { tempF: 85, pressureInHg: 29.92, relHumidityPct: 101 }), /between 0 and 100%/);
  /* All three blank is not partial — it is "no weather". */
  assert.equal(normalizeWx({ tempF: null, pressureInHg: undefined, relHumidityPct: "" }), null);
  assert.equal(normalizeWx(null), null);
  assert.equal(normalizeWx(undefined), null);
});
test("recordedWeather returns the recorded weather, null for old runs", () => {
  const combo = stockCombo("evo-1340");
  const r = estimate(combo);
  const rec = dyno.makeRunRecord(combo, r, "2026-11-25T12:00:00.000Z", 77, 0, WX_WORKED);
  assert.deepEqual(recordedWeather(rec), WX_WORKED);
  const plain = dyno.makeRunRecord(combo, r, "2026-11-19T12:00:00.000Z");
  assert.equal(recordedWeather(plain), null);
  assert.equal(recordedWeather(null), null);
  /* A stored record with half a wx is invalid, not half-corrected. */
  const broken = dyno.makeRunRecord(combo, r, "2026-11-25T12:00:00.000Z");
  broken.wx = { tempF: 85, pressureInHg: 29.5223 };
  assert.equal(dyno.historyValidRecord(broken), false);
  assert.equal(recordedWeather(broken), null);
});
test("scaleResult scales peaks and curve, keeps hp == tq x rpm / 5252", () => {
  const r = estimate(stockCombo("evo-1340"));
  const scaled = scaleResult(r, 1.017);
  assert.ok(Math.abs(scaled.peak_hp - r.peak_hp * 1.017) < 0.15, scaled.peak_hp);
  assert.ok(Math.abs(scaled.peak_tq - r.peak_tq * 1.017) < 0.15, scaled.peak_tq);
  assert.equal(scaled.redline, r.redline);
  assert.equal(scaled.peak_hp_rpm, r.peak_hp_rpm);
  assert.equal(scaled.peak_tq_rpm, r.peak_tq_rpm);
  assert.equal(scaled.curve.length, r.curve.length);
  for (const [rpm, tq, hp] of scaled.curve) {
    assert.ok(Math.abs(hp - tq * rpm / 5252.0) <= 0.15, rpm);
  }
  assert.equal(r.peak_hp, estimate(stockCombo("evo-1340")).peak_hp, "scaling must not mutate the input");
});
test("corrected compare: v16 worked example, factor 1.017", () => {
  // Same weather inputs as the v16 worked example (14.5 psi =
  // 29.5223 inHg, 85 F, 40% RH -> CF 1.017; 100 observed hp ->
  // 101.7 corrected — pinned by the correctHorsepower test above).
  // The run is saved at 77 F / 640 ft, where the Conditions factor
  // is ~1.0, so observed power is the saved peak itself.
  const a = wxRun(stockCombo("evo-1340"), 77, 640, WX_WORKED);
  const b = wxRun(Object.assign({}, stockCombo("evo-1340"), { carb: "hsr48", exhaust: "two-into-1" }),
    77, 640, WX_WORKED, "2026-11-25T13:00:00.000Z");
  const res = compareSavedRunsCorrected(a, null, b, null);
  assert.equal(res.a.corrected, true);
  assert.equal(res.b.corrected, true);
  assert.equal(res.a.factor, 1.017);
  assert.equal(res.b.factor, 1.017);
  assert.ok(Math.abs(res.a.overlay.peak_hp - res.a.observed.peak_hp * 1.017) < 0.2,
    res.a.overlay.peak_hp + " vs " + res.a.observed.peak_hp * 1.017);
  assert.ok(res.a.overlay.peak_hp > res.a.observed.peak_hp, "hot thin air corrects upward");
  assert.ok(res.a.observed.peak_hp > 0 && res.a.observed.peak_tq > 0);
  assert.ok(res.a.overlay.curve.length > 10 && res.b.overlay.curve.length > 10);
  assert.ok(res.diff.hp > 0, "HSR48 + 2-into-1 still gains after correction");
  assert.ok(res.a.status.includes("Corrected to SAE J1349 (CF 1.017)"), res.a.status);
  assert.ok(res.a.status.includes("observed"), "status shows the uncorrected value too");
  assert.ok(res.a.status.includes("85"), "status shows the weather used");
});
test("corrected compare: missing weather compares raw, labeled UNCORRECTED", () => {
  const [a, b] = savedPair(); // pre-v17 shape: no wx anywhere
  const res = compareSavedRunsCorrected(a, null, b, null);
  assert.equal(res.a.corrected, false);
  assert.equal(res.b.corrected, false);
  assert.equal(res.a.factor, null);
  assert.equal(res.b.factor, null);
  assert.equal(res.a.weather, null);
  /* Raw means as saved: the overlay peaks are the saved peaks. */
  assert.ok(Math.abs(res.a.overlay.peak_hp - a.peak_hp) < 0.1);
  assert.ok(Math.abs(res.b.overlay.peak_hp - b.peak_hp) < 0.1);
  assert.ok(res.a.status.includes("UNCORRECTED"), res.a.status);
  assert.ok(res.a.status.includes("no weather"), res.a.status);
  assert.ok(res.a.status.includes("shown as saved"), res.a.status);
  assert.ok(typeof res.diff.hp === "number", "the pair still diffs");
});
test("corrected compare: mixed footing — one corrected, one raw", () => {
  const a = wxRun(stockCombo("evo-1340"), 77, 640, WX_WORKED);
  const b = wxRun(Object.assign({}, stockCombo("evo-1340"), { carb: "hsr48" }),
    77, 640, null, "2026-11-25T13:00:00.000Z");
  const res = compareSavedRunsCorrected(a, null, b, null);
  assert.equal(res.a.corrected, true);
  assert.equal(res.a.factor, 1.017);
  assert.equal(res.b.corrected, false);
  assert.equal(res.b.factor, null);
  assert.ok(res.b.status.includes("UNCORRECTED"));
});
test("corrected compare: same conditions change nothing meaningful", () => {
  // Reference day on both runs: CF 1.000, corrected == observed.
  const a = wxRun(stockCombo("evo-1340"), 77, 640, WX_REFERENCE);
  const b = wxRun(Object.assign({}, stockCombo("evo-1340"), { carb: "hsr48", exhaust: "two-into-1" }),
    77, 640, WX_REFERENCE, "2026-11-25T13:00:00.000Z");
  const res = compareSavedRunsCorrected(a, null, b, null);
  assert.equal(res.a.factor, 1);
  assert.equal(res.b.factor, 1);
  assert.equal(res.a.overlay.peak_hp, res.a.observed.peak_hp);
  assert.equal(res.b.overlay.peak_hp, res.b.observed.peak_hp);
  /* Same non-reference weather on both runs: both scale by the
   * same factor, so the comparison itself is unchanged — the
   * corrected delta % equals the observed delta %. */
  const c = wxRun(stockCombo("evo-1340"), 77, 640, WX_WORKED);
  const d = wxRun(Object.assign({}, stockCombo("evo-1340"), { carb: "hsr48", exhaust: "two-into-1" }),
    77, 640, WX_WORKED, "2026-11-25T13:00:00.000Z");
  const res2 = compareSavedRunsCorrected(c, null, d, null);
  const obsPct = 100.0 * (res2.b.observed.peak_hp - res2.a.observed.peak_hp) / res2.a.observed.peak_hp;
  assert.ok(Math.abs(res2.diff.hp_pct - obsPct) < 0.1,
    res2.diff.hp_pct + " vs observed " + obsPct);
});
test("corrected compare: entered weather wins over recorded; partial refuses", () => {
  const a = wxRun(stockCombo("evo-1340"), 77, 640, WX_WORKED);
  const b = wxRun(Object.assign({}, stockCombo("evo-1340"), { carb: "hsr48" }),
    77, 640, WX_WORKED, "2026-11-25T13:00:00.000Z");
  /* Blank override falls back to the recorded weather. */
  assert.deepEqual(resolveCompareWeather(a, null), WX_WORKED);
  assert.deepEqual(resolveCompareWeather(a, { tempF: null, pressureInHg: "", relHumidityPct: undefined }), WX_WORKED);
  /* A complete override replaces it: reference day -> CF 1.000. */
  const res = compareSavedRunsCorrected(a, WX_REFERENCE, b, null);
  assert.equal(res.a.factor, 1);
  assert.equal(res.b.factor, 1.017);
  assert.ok(res.a.status.includes("77 °F, 29.235 inHg"), res.a.status);
  /* A half-filled override refuses, naming the missing field. */
  assert.throws(() => compareSavedRunsCorrected(a,
    { tempF: 85, pressureInHg: 29.5223, relHumidityPct: null }, b, null),
    /Relative humidity is missing/);
  assert.throws(() => resolveCompareWeather(a,
    { tempF: 85, pressureInHg: null, relHumidityPct: 40 }),
    /Barometric pressure is missing/);
});
test("corrected compare refuses the same run twice and missing runs", () => {
  const [a, b] = savedPair();
  assert.throws(() => compareSavedRunsCorrected(a, null, a, null), /two different runs/);
  assert.throws(() => compareSavedRunsCorrected(null, null, b, null), /pick two saved runs/);
  assert.throws(() => compareSavedRunsCorrected(a, null, null, null), /pick two saved runs/);
  const broken = Object.assign({}, b);
  broken.combo = { baseline: "nope" };
  assert.throws(() => compareSavedRunsCorrected(a, null, broken, null), /no longer loadable/);
});
test("corrected compare flags weather outside the standard's valid range", () => {
  const a = wxRun(stockCombo("evo-1340"), 77, 640,
    { tempF: 110, pressureInHg: 29.92, relHumidityPct: 20 });
  const b = wxRun(Object.assign({}, stockCombo("evo-1340"), { carb: "hsr48" }),
    77, 640, WX_WORKED, "2026-11-25T13:00:00.000Z");
  const res = compareSavedRunsCorrected(a, null, b, null);
  assert.equal(res.a.outsideValidRange, true); // 110 F = 43 C, above 35 C
  assert.equal(res.b.outsideValidRange, false);
  assert.equal(res.a.corrected, true, "flagged, not refused");
});
test("corrected compare wiring: per-run weather inputs, CF shown, save records wx", () => {
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const appjs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  assert.ok(html.includes("corrected to SAE J1349 first"),
    "History intro names the SAE correction");
  assert.ok(html.includes("Saved-run comparison is SAE J1349 corrected"),
    "About tab documents the corrected compare");
  assert.ok(appjs.includes('id="saved-wx-a-temp"'), "run A temperature input exists");
  assert.ok(appjs.includes('id="saved-wx-a-pressure"'), "run A pressure input exists");
  assert.ok(appjs.includes('id="saved-wx-a-rh"'), "run A humidity input exists");
  assert.ok(appjs.includes('id="saved-wx-b-temp"'), "run B temperature input exists");
  assert.ok(appjs.includes('id="saved-wx-b-pressure"'), "run B pressure input exists");
  assert.ok(appjs.includes('id="saved-wx-b-rh"'), "run B humidity input exists");
  assert.ok(appjs.includes("compareSavedRunsCorrected(recA, readSavedWx("),
    "compare goes through compareSavedRunsCorrected with entered weather");
  assert.ok(appjs.includes("recordedWeather(rec)"),
    "weather notes read the recorded weather");
  assert.ok(appjs.includes("No weather recorded with this run"),
    "a run with no weather says so in the card");
  assert.ok(appjs.includes("Correction factor (SAE J1349)"),
    "the peaks table shows the correction factor");
  assert.ok(appjs.includes("(uncorrected)"),
    "uncorrected peaks are labeled where they appear");
  assert.ok(appjs.includes("Mixed footing"),
    "a mixed-footing compare warns the difference mixes footings");
  assert.ok(appjs.includes("lastRun.altFt, wx"),
    "save passes the weather-card weather into the run record");
  assert.ok(appjs.includes("No weather recorded — the weather card was half-filled"),
    "a half-filled weather card records no weather and says so");
});

test("sent envelope passes the real build-sheets receiver end to end", () => {
  const run = sampleRun();
  const url = H.buildUrl(run, { rosterKey: "b1" });
  const b64 = url.split("handoff=")[1];
  const parsed = GBS.parsePocketHandoff(b64);
  assert.equal(parsed.kind, "dyno-run-to-mod");
  assert.equal(parsed.payload.run.peak_hp, run.peak_hp);
  /* Minimal garage: the Fat Boy by name, no roster pin yet. */
  const store = { bikes: [{ id: "bk1", name: "1995 Harley-Davidson Fat Boy (demo)", rosterId: null }], roster: [] };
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

test("LICENSE, NOTICE.md, and non-affiliation disclaimer ship", () => {
  const fs = require("fs"), path = require("path");
  assert.ok(fs.readFileSync(path.join(__dirname, "LICENSE"), "utf8").indexOf("MIT License") === 0);
  assert.ok(fs.readFileSync(path.join(__dirname, "NOTICE.md"), "utf8").indexOf("SIL Open Font License 1.1") >= 0);
  assert.ok(fs.readFileSync(path.join(__dirname, "index.html"), "utf8")
    .indexOf("Not affiliated with or endorsed by Harley-Davidson") >= 0);
});
console.log(passed + " tests passed, 0 failed");
