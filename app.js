/* Pocket Garage Dyno — UI. Plain JavaScript, no frameworks, no network.
 * The engine lives in dyno.js (DATA + estimate/compare/SAE). This file
 * is the forms, the chart, the catalog tables, and the wiring.
 */
"use strict";

/* global DATA, estimate, compare, stockCombo, validateData, UnsupportedError,
   HISTORY_MAX_RUNS, historyValidRecord, historyAdd, historyDelete,
   historyLoadableRun, historySorted, historyChartSeries, makeRunRecord,
   compareSavedRuns, compareSavedRunsCorrected, recordedWeather,
   correctHorsepower, Dyno_Handoff */

function el(id) { return document.getElementById(id); }
function val(id) { return el(id).value.trim(); }
function num(id, def) {
  var v = val(id);
  if (!v) return def;
  var n = parseFloat(v);
  return isNaN(n) ? def : n;
}
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
/* Python %g-style short number: 40 stays "40", 39.6 stays "39.6". */
function g(x) { return String(Number(x.toPrecision(6))); }
function f1(x) { return x.toFixed(1); }

// ---------------- run history (on-device) ----------------

/* Saved runs live in localStorage only — no account, no cloud, no
 * upload. Same pattern as the other Pocket Garage tools: a plain JSON
 * array under one versioned key. */
var HISTORY_KEY = "pocket-garage-dyno-runs-v1";
var lastRun = null; /* {combo, result, tempF, altFt} from the latest run */
var sendRunId = null; /* id of the saved run the send panel is asking about */

function loadRuns() {
  try {
    var raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    var parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(historyValidRecord);
  } catch (e) { return []; }
}

function saveRuns(runs) {
  try { window.localStorage.setItem(HISTORY_KEY, JSON.stringify(runs)); } catch (e) {}
}

// ---------------- form fill ----------------

function fillSelect(id, items, selected) {
  var s = el(id);
  s.innerHTML = "";
  for (var i = 0; i < items.length; i++) {
    var opt = document.createElement("option");
    opt.value = items[i][0];
    opt.textContent = items[i][1];
    if (items[i][0] === selected) opt.selected = true;
    s.appendChild(opt);
  }
}

function baselineItems() {
  var fams = {};
  for (const [k, b] of Object.entries(DATA.BASELINES)) {
    (fams[b.family] = fams[b.family] || []).push([k, b]);
  }
  var out = [];
  for (const fam of Object.keys(fams).sort()) {
    var rows = fams[fam].sort(function (a, b) {
      return a[1].variant < b[1].variant ? -1 : 1;
    });
    for (const [k, b] of rows) out.push([k, fam + " — " + b.variant + " (" + b.years + ")"]);
  }
  return out;
}

function carbItems() {
  return Object.entries(DATA.CARBS)
    .sort(function (a, b) { return a[1].bore_mm - b[1].bore_mm; })
    .map(function (kv) {
      var k = kv[0], c = kv[1];
      return [k, c.name + " — " + g(c.bore_mm) + " mm" +
        (c.flow_cfm ? "" : " (flow not published)")];
    });
}

function camItems(baselineKey) {
  var fam = DATA.BASELINES[baselineKey].family;
  var out = [];
  var rows = Object.entries(DATA.CAMS).sort(function (a, b) {
    return a[1].name < b[1].name ? -1 : 1;
  });
  for (const [k, c] of rows) {
    if (c.families.indexOf(fam) === -1) continue;
    if (c.dur_i === null || c.dur_i === undefined) {
      out.push([k, c.name + " — specs not published"]);
    } else {
      out.push([k, c.name + " — " + g(c.dur_i) + " deg @" + c.dur_basis +
        ", " + c.lift_i.toFixed(3) + " in lift"]);
    }
  }
  return out;
}

function simpleItems(table) {
  return Object.entries(table)
    .sort(function (a, b) { return a[1].name < b[1].name ? -1 : 1; })
    .map(function (kv) { return [kv[0], kv[1].name]; });
}

function baselineInfoHtml(b) {
  return "Stock: " + g(b.stock_hp) + " hp @ " + b.stock_hp_rpm + " rpm, " +
    g(b.stock_tq) + " ft-lb @ " + b.stock_tq_rpm + " rpm, " +
    g(b.compression) + ":1 compression, redline " + b.redline + " rpm. " +
    "<span class='badge factory'>SOURCE</span> " + esc(b.source);
}

function fillComboForm(prefix, baselineKey) {
  var b = DATA.BASELINES[baselineKey];
  fillSelect(prefix + "-baseline", baselineItems(), baselineKey);
  fillSelect(prefix + "-carb", carbItems(), b.stock_carb);
  fillSelect(prefix + "-cam", camItems(baselineKey), b.stock_cam);
  fillSelect(prefix + "-exhaust", simpleItems(DATA.EXHAUSTS), "stock");
  fillSelect(prefix + "-heads", simpleItems(DATA.HEADS), "stock");
  fillSelect(prefix + "-air", simpleItems(DATA.AIR_CLEANERS), "stock");
  fillSelect(prefix + "-fuel", simpleItems(DATA.FUELS), "pump");
  el(prefix + "-baseline-info").innerHTML = baselineInfoHtml(b);
  el(prefix + "-disp").placeholder = "stock " + g(b.disp_ci);
  el(prefix + "-cr").placeholder = "stock " + b.compression.toFixed(1);
}

function onBaselineChange(prefix) {
  var key = val(prefix + "-baseline");
  var b = DATA.BASELINES[key];
  fillSelect(prefix + "-carb", carbItems(), b.stock_carb);
  fillSelect(prefix + "-cam", camItems(key), b.stock_cam);
  el(prefix + "-baseline-info").innerHTML = baselineInfoHtml(b);
  el(prefix + "-disp").placeholder = "stock " + g(b.disp_ci);
  el(prefix + "-cr").placeholder = "stock " + b.compression.toFixed(1);
  el(prefix + "-disp").value = "";
  el(prefix + "-cr").value = "";
}

function setCombo(prefix, combo) {
  fillComboForm(prefix, combo.baseline);
  /* Assign every field, blank included: a loaded run with stock
   * displacement must clear a big-bore value left in the box, not
   * silently keep it. */
  el(prefix + "-disp").value = combo.displacement_ci ? String(combo.displacement_ci) : "";
  el(prefix + "-cr").value = combo.compression ? String(combo.compression) : "";
  el(prefix + "-carb").value = combo.carb || "";
  el(prefix + "-cam").value = combo.cam || "";
  el(prefix + "-exhaust").value = combo.exhaust || "stock";
  el(prefix + "-heads").value = combo.heads || "stock";
  el(prefix + "-air").value = combo.air || "stock";
  el(prefix + "-fuel").value = combo.fuel || "pump";
  el(prefix + "-revlimit").value = combo.rev_limit ? String(combo.rev_limit) : "";
}

function readCombo(prefix) {
  return {
    baseline: val(prefix + "-baseline"),
    displacement_ci: num(prefix + "-disp", null),
    compression: num(prefix + "-cr", null),
    carb: val(prefix + "-carb"),
    cam: val(prefix + "-cam"),
    exhaust: val(prefix + "-exhaust"),
    heads: val(prefix + "-heads"),
    air: val(prefix + "-air"),
    fuel: val(prefix + "-fuel"),
    rev_limit: num(prefix + "-revlimit", null)
  };
}

function applyPreset(name) {
  var p = DATA.PRESETS[name];
  setCombo("a", p.combo);
  el("results-a").innerHTML = "";
  runDyno();
}

// ---------------- chart ----------------

function chartSvg(series) {
  var W = 560, H = 360, PL = 62, PR = 62, PT = 26, PB = 48;
  var maxRpm = 0, maxHp = 0, maxTq = 0;
  for (var s = 0; s < series.length; s++) {
    maxRpm = Math.max(maxRpm, series[s][1].redline);
    maxHp = Math.max(maxHp, series[s][1].peak_hp);
    maxTq = Math.max(maxTq, series[s][1].peak_tq);
  }
  maxHp *= 1.12;
  maxTq *= 1.12;
  var minRpm = 1200;
  function X(rpm) { return PL + (rpm - minRpm) / (maxRpm - minRpm) * (W - PL - PR); }
  function Yhp(hp) { return PT + (1 - hp / maxHp) * (H - PT - PB); }
  function Ytq(tq) { return PT + (1 - tq / maxTq) * (H - PT - PB); }

  var parts = ['<svg class="chart" viewBox="0 0 ' + W + " " + H +
    '" role="img" aria-label="Horsepower and torque curves">'];
  for (var i = 0; i < 5; i++) {
    var frac = i / 4.0;
    var y = Math.round(PT + frac * (H - PT - PB));
    var hpV = Math.round(maxHp * (1 - frac));
    var tqV = Math.round(maxTq * (1 - frac));
    parts.push('<line x1="' + PL + '" y1="' + y + '" x2="' + (W - PR) + '" y2="' + y +
      '" stroke="rgba(255,255,255,.055)" stroke-width="1"/>');
    parts.push('<text x="' + (PL - 6) + '" y="' + (y + 6) +
      '" font-size="17" fill="#9a9aa6" text-anchor="end">' + hpV + "</text>");
    parts.push('<text x="' + (W - PR + 6) + '" y="' + (y + 6) +
      '" font-size="17" fill="#9a9aa6" text-anchor="start">' + tqV + "</text>");
  }
  parts.push('<text x="' + (PL - 6) + '" y="' + (PT - 6) +
    '" font-size="17" font-weight="bold" fill="#c4a6ff">HP</text>');
  parts.push('<text x="' + (W - PR + 6) + '" y="' + (PT - 6) +
    '" font-size="17" font-weight="bold" fill="#ededf2">TQ</text>');
  for (var rpm = 2000; rpm <= maxRpm; rpm += 1000) {
    parts.push('<text x="' + Math.round(X(rpm)) + '" y="' + (H - 14) +
      '" font-size="16" fill="#9a9aa6" text-anchor="middle">' + rpm + "</text>");
  }
  parts.push('<text x="' + Math.round((PL + W - PR) / 2) + '" y="' + (H - 32) +
    '" font-size="16" fill="#9a9aa6" text-anchor="middle">rpm</text>');
  for (var k = 0; k < series.length; k++) {
    var r = series[k][1], hpC = series[k][2], tqC = series[k][3];
    var dashed = series[k][4];
    var dash = dashed ? ' stroke-dasharray="7 5"' : "";
    var hpPts = r.curve.map(function (p) { return Math.round(X(p[0])) + "," + Math.round(Yhp(p[2])); }).join(" ");
    var tqPts = r.curve.map(function (p) { return Math.round(X(p[0])) + "," + Math.round(Ytq(p[1])); }).join(" ");
    parts.push('<polyline points="' + hpPts + '" fill="none" stroke="' + hpC + '" stroke-width="3"' + dash + "/>");
    parts.push('<polyline points="' + tqPts + '" fill="none" stroke="' + tqC + '" stroke-width="2.5"' + dash + "/>");
    parts.push('<circle cx="' + Math.round(X(r.peak_hp_rpm)) + '" cy="' + Math.round(Yhp(r.peak_hp)) +
      '" r="6" fill="' + hpC + '"/>');
    parts.push('<circle cx="' + Math.round(X(r.peak_tq_rpm)) + '" cy="' + Math.round(Ytq(r.peak_tq)) +
      '" r="6" fill="' + tqC + '"/>');
  }
  parts.push("</svg>");
  return parts.join("");
}

// ---------------- history chart ----------------

/* Peak HP and torque across saved runs — the build's power curve over
 * time. Dual axes like the run chart (HP left, TQ right); x is run
 * order, labeled with the saved date. Same 1990 Treatment palette:
 * HP purple-bright, TQ chrome. */
function historyChartSvg(runs) {
  var s = historyChartSeries(runs);
  var n = s.count;
  var W = 560, H = 320, PL = 62, PR = 62, PT = 26, PB = 56;
  var maxHp = Math.max.apply(null, s.hp.concat([1])) * 1.12;
  var maxTq = Math.max.apply(null, s.tq.concat([1])) * 1.12;
  function X(i) {
    if (n <= 1) return (PL + W - PR) / 2;
    return PL + i / (n - 1) * (W - PL - PR);
  }
  function Yhp(hp) { return PT + (1 - hp / maxHp) * (H - PT - PB); }
  function Ytq(tq) { return PT + (1 - tq / maxTq) * (H - PT - PB); }

  var parts = ['<svg class="chart" viewBox="0 0 ' + W + " " + H +
    '" role="img" aria-label="Saved-run history: peak horsepower and torque over time">'];
  for (var i = 0; i < 5; i++) {
    var frac = i / 4.0;
    var y = Math.round(PT + frac * (H - PT - PB));
    var hpV = Math.round(maxHp * (1 - frac));
    var tqV = Math.round(maxTq * (1 - frac));
    parts.push('<line x1="' + PL + '" y1="' + y + '" x2="' + (W - PR) + '" y2="' + y +
      '" stroke="rgba(255,255,255,.055)" stroke-width="1"/>');
    parts.push('<text x="' + (PL - 6) + '" y="' + (y + 6) +
      '" font-size="17" fill="#9a9aa6" text-anchor="end">' + hpV + "</text>");
    parts.push('<text x="' + (W - PR + 6) + '" y="' + (y + 6) +
      '" font-size="17" fill="#9a9aa6" text-anchor="start">' + tqV + "</text>");
  }
  parts.push('<text x="' + (PL - 6) + '" y="' + (PT - 6) +
    '" font-size="17" font-weight="bold" fill="#c4a6ff">HP</text>');
  parts.push('<text x="' + (W - PR + 6) + '" y="' + (PT - 6) +
    '" font-size="17" font-weight="bold" fill="#ededf2">TQ</text>');
  /* Date labels under each point, thinned when there are many runs. */
  var step = Math.max(1, Math.ceil(n / 6));
  for (var j = 0; j < n; j++) {
    if (j % step !== 0 && j !== n - 1) continue;
    parts.push('<text x="' + Math.round(X(j)) + '" y="' + (H - 14) +
      '" font-size="15" fill="#9a9aa6" text-anchor="middle">' + esc(s.labels[j]) + "</text>");
  }
  parts.push('<text x="' + Math.round((PL + W - PR) / 2) + '" y="' + (H - 34) +
    '" font-size="16" fill="#9a9aa6" text-anchor="middle">saved runs</text>');
  var hpPts = s.hp.map(function (v, k) { return Math.round(X(k)) + "," + Math.round(Yhp(v)); }).join(" ");
  var tqPts = s.tq.map(function (v, k) { return Math.round(X(k)) + "," + Math.round(Ytq(v)); }).join(" ");
  if (n > 1) {
    parts.push('<polyline points="' + hpPts + '" fill="none" stroke="#c4a6ff" stroke-width="3.5"/>');
    parts.push('<polyline points="' + tqPts + '" fill="none" stroke="#ededf2" stroke-width="3.5"/>');
  }
  for (var m = 0; m < n; m++) {
    parts.push('<circle cx="' + Math.round(X(m)) + '" cy="' + Math.round(Yhp(s.hp[m])) +
      '" r="6" fill="#c4a6ff"/>');
    parts.push('<circle cx="' + Math.round(X(m)) + '" cy="' + Math.round(Ytq(s.tq[m])) +
      '" r="6" fill="#ededf2"/>');
  }
  parts.push("</svg>");
  return parts.join("");
}

function renderHistory() {
  var host = el("history-content");
  if (!host) return;
  var runs = loadRuns();
  var html = [];
  html.push('<div class="estimate-banner">ESTIMATE — every saved run is an ' +
    "estimate, not a dyno sheet. Peak figures are corrected " +
    "(standard-day) numbers, the same ones the Dyno tab shows big.</div>");
  if (!runs.length) {
    html.push('<div class="card"><p>No saved runs yet. Run the dyno, ' +
      "then tap <strong>Save this run</strong> under the results — " +
      "each saved run lands here with its combo and its numbers, and " +
      "the chart shows the power climbing as the build progresses. " +
      "Tap <strong>Load</strong> on any saved run to put its combo " +
      "back on the Dyno tab, tweak it, and run it again. Once two " +
      "runs are saved, you can also overlay any two of them on one " +
      "chart below.</p></div>");
    host.innerHTML = html.join("");
    return;
  }
  var s = historyChartSeries(runs);
  html.push(historyChartSvg(runs));
  html.push('<p class="chart-legend"><span><span class="swatch" style="background:#c4a6ff"></span>' +
    'Peak horsepower</span><span><span class="swatch" style="background:#ededf2"></span>' +
    "Peak torque</span></p>");
  if (s.count > 1) {
    var hpSign = s.hpGain >= 0 ? "+" : "";
    var tqSign = s.tqGain >= 0 ? "+" : "";
    html.push("<p><strong>First saved run to latest: " + hpSign + f1(s.hpGain) + " hp (" +
      hpSign + f1(s.hpGainPct) + "%) / " + tqSign + f1(s.tqGain) + " ft-lb (" +
      tqSign + f1(s.tqGainPct) + "%)</strong> — estimates, not a dyno sheet.</p>");
  }
  html.push('<table id="history-table"><tr><th>Date</th><th>Combo</th>' +
    '<th class="num">Peak HP</th><th class="num">Peak TQ</th><th></th></tr>');
  var sorted = historySorted(runs).slice().reverse(); /* newest first */
  for (var i = 0; i < sorted.length; i++) {
    var r = sorted[i];
    var d = new Date(r.savedAt);
    var date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    html.push("<tr><td>" + esc(date) + "</td><td>" + esc(r.label) + "</td>" +
      '<td class="num">' + f1(r.peak_hp) + " @ " + r.peak_hp_rpm + " rpm</td>" +
      '<td class="num">' + f1(r.peak_tq) + " @ " + r.peak_tq_rpm + " rpm</td>" +
      '<td class="num actions"><button type="button" class="secondary" data-load-run="' + esc(r.id) + '">Load</button> ' +
      '<button type="button" class="secondary" data-send-run="' + esc(r.id) + '">Send to Build Sheets</button> ' +
      '<button type="button" class="danger" data-delete-run="' + esc(r.id) + '">Delete</button></td></tr>');
  }
  html.push("</table>");
  html.push('<p class="muted">Runs stay on this device only — nothing is ' +
    "uploaded anywhere. The list holds the " + HISTORY_MAX_RUNS +
    " most recent runs; older ones drop off as new ones are saved. " +
    "Tap <strong>Send to Build Sheets</strong> on any run to add it as an " +
    "Idea mod on that bike's build sheet — you pick the bike first, " +
    "and Build Sheets asks you to confirm before it writes anything.</p>");
  /* ---- compare two saved runs ---- */
  html.push('<div class="card" id="saved-compare-card"><h3 style="margin-top:0">Compare two saved runs</h3>');
  if (sorted.length < 2) {
    html.push('<p class="muted">Save at least two runs to compare them — ' +
      "pick any two and the dyno overlays their horsepower and torque " +
      "curves on one chart, with each run's peaks.</p>");
  } else {
    html.push('<p class="muted">Pick any two saved runs — the dyno ' +
      "re-runs their combos and overlays both horsepower and torque " +
      "curves on one chart, with each run's peaks. Before overlaying, " +
      "each run is corrected to SAE J1349 using the weather recorded " +
      "with it, or weather you enter below; a run with no weather " +
      "anywhere compares raw and says so. Same as the A / B tab, " +
      "but from runs you already saved.</p>");
    /* Newest first; A defaults to the newest run, B to the next. */
    function runOption(r, selected) {
      var d = new Date(r.savedAt);
      var date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
      return '<option value="' + esc(r.id) + '"' + (selected ? " selected" : "") + ">" +
        esc(date) + " — " + esc(r.label) +
        " — " + f1(r.peak_hp) + " hp / " + f1(r.peak_tq) + " ft-lb</option>";
    }
    var optsA = "", optsB = "";
    for (var o = 0; o < sorted.length; o++) {
      optsA += runOption(sorted[o], o === 0);
      optsB += runOption(sorted[o], o === 1);
    }
    html.push('<div class="grid2">');
    html.push('<label>Run A<select id="saved-compare-a">' + optsA + "</select></label>");
    html.push('<label>Run B<select id="saved-compare-b">' + optsB + "</select></label>");
    html.push("</div>");
    /* Weather for the SAE J1349 correction, per run. Blank means
     * "use the weather recorded with that run" (the note under
     * each set says what was recorded); all three fields correct
     * with different weather. A half-filled set refuses, naming
     * the missing field — same rule as the weather card. */
    html.push('<p class="muted">Weather (SAE J1349) — leave a run\'s ' +
      "weather blank to use what was recorded with it; enter all " +
      "three fields to correct with different weather. Use station " +
      "(absolute) pressure from the dyno-room barometer, not the " +
      "sea-level-adjusted weather-report figure.</p>");
    html.push('<div class="grid2">');
    html.push('<fieldset><legend>Run A weather</legend>' +
      '<p class="muted" id="saved-wx-a-note"></p>' +
      '<label>Temperature (°F)<input type="number" id="saved-wx-a-temp" min="-20" max="130" step="1" inputmode="numeric"></label>' +
      '<label>Station pressure (inHg)<input type="number" id="saved-wx-a-pressure" min="20" max="32" step="0.01" inputmode="decimal"></label>' +
      '<label>Relative humidity (%)<input type="number" id="saved-wx-a-rh" min="0" max="100" step="1" inputmode="numeric"></label>' +
      "</fieldset>");
    html.push('<fieldset><legend>Run B weather</legend>' +
      '<p class="muted" id="saved-wx-b-note"></p>' +
      '<label>Temperature (°F)<input type="number" id="saved-wx-b-temp" min="-20" max="130" step="1" inputmode="numeric"></label>' +
      '<label>Station pressure (inHg)<input type="number" id="saved-wx-b-pressure" min="20" max="32" step="0.01" inputmode="decimal"></label>' +
      '<label>Relative humidity (%)<input type="number" id="saved-wx-b-rh" min="0" max="100" step="1" inputmode="numeric"></label>' +
      "</fieldset>");
    html.push("</div>");
    html.push('<button type="button" class="big" id="run-saved-compare">Compare these runs</button>');
    html.push('<div id="results-saved-compare"></div>');
  }
  html.push("</div>");
  host.innerHTML = html.join("");
  var cmpBtn = el("run-saved-compare");
  if (cmpBtn) cmpBtn.addEventListener("click", runSavedCompare);
  /* Weather notes follow the picked runs: each note shows the
   * weather recorded with that run, or that none was recorded. */
  function updateSavedWxNotes() {
    var runs = loadRuns();
    [["saved-compare-a", "saved-wx-a-note"],
     ["saved-compare-b", "saved-wx-b-note"]].forEach(function (spec) {
      var note = el(spec[1]);
      if (!note) return;
      var picked = val(spec[0]), rec = null;
      for (var i = 0; i < runs.length; i++) {
        if (runs[i].id === picked) { rec = runs[i]; break; }
      }
      var wx = rec && recordedWeather(rec);
      note.textContent = wx
        ? "Recorded with this run: " + wx.tempF + " °F, " + wx.pressureInHg +
          " inHg station pressure, " + wx.relHumidityPct + "% RH — leave blank to use it."
        : "No weather recorded with this run — enter all three here, or leave blank to compare raw (uncorrected).";
    });
  }
  var selA = el("saved-compare-a"), selB = el("saved-compare-b");
  if (selA) selA.addEventListener("change", updateSavedWxNotes);
  if (selB) selB.addEventListener("change", updateSavedWxNotes);
  updateSavedWxNotes();
}

/* Load a saved run back onto the Dyno tab: its combo — and the air
 * it was run in — fills the form, then it re-runs so the numbers on
 * screen match the loaded combo. The saved record itself is never
 * touched: loading neither edits nor deletes history, and the
 * re-run is a fresh estimate, still labeled ESTIMATE. */
function loadSavedRun(id) {
  var runs = loadRuns();
  var rec = null;
  for (var i = 0; i < runs.length; i++) {
    if (runs[i].id === id) { rec = runs[i]; break; }
  }
  var loaded = rec && historyLoadableRun(rec);
  if (!loaded) return;
  setCombo("a", loaded.combo);
  el("a-temp").value = String(loaded.tempF);
  el("a-alt").value = String(loaded.altFt);
  var c = DATA.CAMS[loaded.combo.cam];
  el("a-cam-info").innerHTML = c ? camInfo(c) : "";
  document.querySelector('.nav button[data-view="view-dyno"]').click();
  runDyno();
  var d = new Date(rec.savedAt);
  var date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  var note = document.createElement("div");
  note.className = "card";
  note.innerHTML = "Loaded saved run — <strong>" + esc(rec.label) + "</strong> (" + esc(date) +
    "). Tweak any field and hit <strong>Run the dyno</strong>; the numbers are still estimates.";
  el("results-a").insertBefore(note, el("results-a").firstChild);
}

/* Send a saved run to Garage Build Sheets (HANDOFF-FORMAT.md v1.1,
 * kind "dyno-run-to-mod"). The dyno stores no bike on a run, so the
 * panel asks which bike — three radios, none pre-selected, and the
 * Send button stays disabled until one is picked. No bike, no send:
 * Dyno_Handoff.buildUrl throws without a roster bike, and the panel
 * never offers a default. On send the link opens Build Sheets,
 * which shows its own confirm card before writing anything. */
function clearSendPanel() {
  sendRunId = null;
  var host = el("send-panel");
  if (host) host.innerHTML = "";
}
function renderSendPanel(id) {
  var host = el("send-panel");
  if (!host) return;
  var runs = loadRuns();
  var rec = null;
  for (var i = 0; i < runs.length; i++) {
    if (runs[i].id === id) { rec = runs[i]; break; }
  }
  if (!rec) { clearSendPanel(); return; }
  sendRunId = id;
  var d = new Date(rec.savedAt);
  var date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  var html = [];
  html.push('<div class="card"><h3 style="margin-top:0">Send this run to Build Sheets?</h3>');
  html.push("<p><strong>" + esc(rec.label) + "</strong> (" + esc(date) + ") — " +
    f1(rec.peak_hp) + " hp @ " + rec.peak_hp_rpm + " rpm / " + f1(rec.peak_tq) +
    " ft-lb @ " + rec.peak_tq_rpm + " rpm (estimate).</p>");
  html.push("<p>Which bike is this run for? The dyno does not know — " +
    "a run carries no bike, and the baseline alone cannot tell " +
    "(the Evo 1340 could be either the Fat Boy or the Softail).</p>");
  var roster = Dyno_Handoff.profileRoster();
  for (var k = 0; k < roster.length; k++) {
    var b = roster[k];
    html.push('<label><input type="radio" name="send-bike" value="' + esc(b.rosterKey) + '"> ' +
      esc(b.name) + ' <span class="muted">(' + esc(b.carb) + ")</span></label>");
  }
  html.push('<p class="muted">Build Sheets adds it as one mod — stage ' +
    "Idea, category Engine, cost $0 — and asks you to confirm there " +
    "before it writes anything. Nothing is sent until you pick a bike.</p>");
  html.push('<button type="button" id="send-to-buildsheets" disabled>Send to Build Sheets</button> ' +
    '<button type="button" class="secondary" id="send-cancel">Cancel</button> ' +
    '<span class="muted" id="send-note"></span></div>');
  host.innerHTML = html.join("");
  var radios = host.querySelectorAll('input[name="send-bike"]');
  for (var r = 0; r < radios.length; r++) {
    radios[r].addEventListener("change", function () {
      el("send-to-buildsheets").disabled = false;
    });
  }
  el("send-cancel").addEventListener("click", clearSendPanel);
  el("send-to-buildsheets").addEventListener("click", function () {
    var picked = host.querySelector('input[name="send-bike"]:checked');
    if (!picked) {
      el("send-note").textContent = "Pick a bike first.";
      return;
    }
    var bike = Dyno_Handoff.bikeForKey(picked.value, Dyno_Handoff.profileRoster());
    try {
      window.location.href = Dyno_Handoff.buildUrl(rec, bike, Dyno_Handoff.profileRoster());
    } catch (e) {
      el("send-note").textContent = "Could not send: " + e.message;
    }
  });
  host.scrollIntoView();
}

// ---------------- results ----------------

function resultHtml(r, tempF, altFt, title) {
  var sae = applySae(r, tempF, altFt);
  var obsHp = sae[0], obsTq = sae[1], cf = sae[2];
  var stock = estimate(stockCombo(r.baseline));
  var hpGain = r.peak_hp - stock.peak_hp;
  var tqGain = r.peak_tq - stock.peak_tq;
  function signed(x) { return (x >= 0 ? "+" : "") + f1(x); }
  var html = [];
  html.push('<div class="estimate-banner">ESTIMATE — crank figures, ' +
    "not a dyno sheet. Stock baseline: " + esc(r.variant) + ". Source: " + esc(r.source) + "</div>");
  html.push("<h3>" + esc(title) + "</h3>");
  html.push('<div class="big-numbers">');
  html.push('<div class="big-number"><div class="value chrome-text">' + f1(r.peak_hp) + " <small>hp</small></div>" +
    '<div class="label">Peak horsepower</div>' +
    '<div class="sub">@ ' + r.peak_hp_rpm + " rpm (stock " + f1(stock.peak_hp) + ", " + signed(hpGain) + ")</div></div>");
  html.push('<div class="big-number"><div class="value chrome-text">' + f1(r.peak_tq) + " <small>ft-lb</small></div>" +
    '<div class="label">Peak torque</div>' +
    '<div class="sub">@ ' + r.peak_tq_rpm + " rpm (stock " + f1(stock.peak_tq) + ", " + signed(tqGain) + ")</div></div>");
  html.push("</div>");
  html.push(chartSvg([["A", r, "#c4a6ff", "#ededf2", false]]));
  html.push('<p class="chart-legend"><span><span class="swatch" style="background:#c4a6ff"></span>' +
    'Horsepower</span><span><span class="swatch" style="background:#ededf2"></span>' +
    "Torque</span></p>");
  html.push('<div class="card"><h4>At ' + g(tempF) + " F / " +
    altFt.toLocaleString("en-US") +
    " ft (SAE correction " + cf.toFixed(3) + ")</h4>" +
    "<p>Same motor in that air: <strong>" + f1(obsHp) + " hp / " + f1(obsTq) +
    " ft-lb</strong> (observed, uncorrected). Phoenix summer heat costs real power.</p></div>");
  if (r.factors.length) {
    html.push('<div class="card"><h4>What moved the number</h4><ul class="factor-list">');
    for (const [label, f] of r.factors) {
      html.push("<li><span>" + esc(label) + "</span><span>× " + f.toFixed(3) + "</span></li>");
    }
    html.push("</ul><p class='muted'>Factors multiply peak torque; " +
      "horsepower follows from the curve (hp = tq × rpm / 5252). " +
      "See About for the method.</p></div>");
  }
  for (const w of r.warnings) html.push('<div class="warn">' + esc(w) + "</div>");
  html.push("<details><summary>Full curve (every 100 rpm)</summary>" +
    '<table><tr><th class="num">rpm</th><th class="num">Torque (ft-lb)</th>' +
    '<th class="num">HP</th></tr>');
  for (const [rpm, tq, hp] of r.curve) {
    html.push('<tr><td class="num">' + rpm + '</td><td class="num">' + f1(tq) +
      '</td><td class="num">' + f1(hp) + "</td></tr>");
  }
  html.push("</table></details>");
  return html.join("");
}

function runDyno() {
  var r;
  try {
    r = estimate(readCombo("a"));
  } catch (e) {
    el("results-a").innerHTML = '<div class="warn">' + esc(e.message) + "</div>";
    return;
  }
  var tempF = num("a-temp", 77);
  var altFt = num("a-alt", 0);
  el("results-a").innerHTML = resultHtml(r, tempF, altFt, r.family + " — " + r.variant);
  lastRun = { combo: readCombo("a"), result: r, tempF: tempF, altFt: altFt };
  /* The weather-correction card takes this run's peak HP as its
   * observed HP — but only when the box is empty, never overwriting
   * a real dyno-sheet number the user typed in. */
  if (!val("wx-hp")) el("wx-hp").value = String(r.peak_hp);
  var row = document.createElement("div");
  row.innerHTML = '<button type="button" class="secondary" id="save-run">Save this run to history</button> ' +
    '<span class="muted" id="save-run-note"></span>';
  el("results-a").appendChild(row);
  el("save-run").addEventListener("click", function () {
    /* Dyno-room weather rides along when the weather-correction
     * card is fully filled in (station pressure present): the
     * corrected compare uses it. A half-filled card records no
     * weather — the note says so — rather than guessing the
     * missing fields. */
    var wx = null, wxNote = "";
    if (val("wx-pressure")) {
      if (val("wx-temp") && val("wx-rh")) {
        wx = { tempF: num("wx-temp", null), pressureInHg: num("wx-pressure", null),
          relHumidityPct: num("wx-rh", null) };
        wxNote = " Weather recorded with this run.";
      } else {
        wxNote = " No weather recorded — the weather card was half-filled.";
      }
    }
    try {
      var runs = historyAdd(loadRuns(), makeRunRecord(lastRun.combo, lastRun.result,
        new Date().toISOString(), lastRun.tempF, lastRun.altFt, wx));
      saveRuns(runs);
      el("save-run-note").textContent = "Saved — " + runs.length + " run" +
        (runs.length === 1 ? "" : "s") + " in history." + wxNote;
      el("save-run").disabled = true;
      renderHistory();
    } catch (e) {
      el("save-run-note").textContent = "Could not save: " + e.message;
    }
  });
  el("compare-a-summary").innerHTML =
    '<h4 style="margin-top:0">Combo A — ' + esc(r.family) + " " + esc(r.variant) + "</h4>" +
    "<p><strong>" + f1(r.peak_hp) + " hp @ " + r.peak_hp_rpm + " rpm / " + f1(r.peak_tq) +
    " ft-lb @ " + r.peak_tq_rpm + " rpm</strong> (estimate)</p>" +
    '<p class="muted">' + esc(r.factors.map(function (f) { return f[0]; }).join(", ") || "Bone stock.") + "</p>";
}

function runCompare() {
  var ra, rb, d;
  try {
    var res = compare(readCombo("a"), readCombo("b"));
    ra = res[0]; rb = res[1]; d = res[2];
  } catch (e) {
    el("results-compare").innerHTML = '<div class="warn">' + esc(e.message) + "</div>";
    return;
  }
  var html = [];
  html.push('<div class="estimate-banner">ESTIMATE — crank figures, not a dyno sheet.</div>');
  html.push(chartSvg([
    ["A", ra, "#c4a6ff", "#ededf2", false],
    ["B", rb, "#9d6bff", "#9a9aa6", true]
  ]));
  html.push('<p class="chart-legend"><span><span class="swatch" style="background:#c4a6ff"></span>' +
    'A — horsepower</span><span><span class="swatch" style="background:#ededf2"></span>' +
    'A — torque</span><span><span class="swatch" style="background:#9d6bff"></span>' +
    'B — horsepower</span><span><span class="swatch" style="background:#9a9aa6"></span>' +
    "B — torque</span></p>");
  html.push('<table><tr><th></th><th class="num">Combo A</th><th class="num">Combo B</th>' +
    '<th class="num">Difference</th></tr>');
  function fmtDiff(v, pct) {
    return (v >= 0 ? "+" : "") + f1(v) + " (" + (pct >= 0 ? "+" : "") + f1(pct) + "%)";
  }
  var rows = [
    ["Peak HP", f1(ra.peak_hp) + " @ " + ra.peak_hp_rpm + " rpm",
      f1(rb.peak_hp) + " @ " + rb.peak_hp_rpm + " rpm", fmtDiff(d.hp, d.hp_pct)],
    ["Peak torque", f1(ra.peak_tq) + " @ " + ra.peak_tq_rpm + " rpm",
      f1(rb.peak_tq) + " @ " + rb.peak_tq_rpm + " rpm", fmtDiff(d.tq, d.tq_pct)],
    ["Redline", ra.redline + " rpm", rb.redline + " rpm",
      (rb.redline - ra.redline >= 0 ? "+" : "") + (rb.redline - ra.redline)]
  ];
  for (const [label, a, b, diff] of rows) {
    var cls = diff.charAt(0) === "+" ? "delta-pos" : (diff.charAt(0) === "-" ? "delta-neg" : "");
    html.push('<tr class="' + cls + '"><td>' + label + '</td><td class="num">' + a +
      '</td><td class="num">' + b + '</td><td class="num">' + diff + "</td></tr>");
  }
  html.push("</table>");
  html.push('<p class="muted">A: ' + esc(ra.family) + " — " + esc(ra.variant) +
    ". B: " + esc(rb.family) + " — " + esc(rb.variant) + ".</p>");
  el("results-compare").innerHTML = html.join("");
}

/* Compare two saved runs: correct BOTH to SAE J1349 first (each
 * with its own weather — recorded with the run, or entered at
 * compare time), then overlay their HP and torque curves on one
 * chart, same drawing code as the A / B tab (solid purple/chrome
 * for A, dashed for B). The table shows each run's corrected
 * peaks with the correction factor visible; a run with no weather
 * anywhere overlays as saved and is labeled UNCORRECTED, with its
 * uncorrected values shown, never silently corrected. Picking the
 * same run twice is refused by compareSavedRunsCorrected, as is
 * a half-filled weather set (naming the missing field). */
function runSavedCompare() {
  var host = el("results-saved-compare");
  if (!host) return;
  var runs = loadRuns();
  var aId = val("saved-compare-a"), bId = val("saved-compare-b");
  var recA = null, recB = null;
  for (var i = 0; i < runs.length; i++) {
    if (runs[i].id === aId) recA = runs[i];
    if (runs[i].id === bId) recB = runs[i];
  }
  /* Weather entered at compare time: all three fields per run, or
   * all three blank to use what was recorded with the run. */
  function readSavedWx(prefix) {
    var t = val(prefix + "-temp"), p = val(prefix + "-pressure"), r = val(prefix + "-rh");
    if (!t && !p && !r) return null;
    return { tempF: num(prefix + "-temp", null),
      pressureInHg: num(prefix + "-pressure", null),
      relHumidityPct: num(prefix + "-rh", null) };
  }
  var res;
  try {
    res = compareSavedRunsCorrected(recA, readSavedWx("saved-wx-a"),
      recB, readSavedWx("saved-wx-b"));
  } catch (e) {
    host.innerHTML = '<div class="warn">' + esc(e.message) + "</div>";
    return;
  }
  var ra = res.a.overlay, rb = res.b.overlay, d = res.diff;
  function runDate(r) {
    return new Date(r.savedAt).toLocaleDateString("en-US",
      { month: "short", day: "numeric", year: "numeric" });
  }
  function uncorrSuffix(corrected) { return corrected ? "" : " (uncorrected)"; }
  /* Row labels must not call an uncorrected run "SAE J1349 corrected":
   * the label follows what BOTH runs actually are; a mixed pair says
   * so and each cell keeps its own (uncorrected) suffix. */
  function peakLabel(what) {
    if (res.a.corrected && res.b.corrected) return what + " (SAE J1349 corrected)";
    if (!res.a.corrected && !res.b.corrected) return what + " (uncorrected — as saved)";
    return what + " (mixed — see each run)";
  }
  var html = [];
  html.push('<div class="estimate-banner">ESTIMATE — crank figures, not a dyno sheet.</div>');
  html.push(chartSvg([
    ["A", ra, "#c4a6ff", "#ededf2", false],
    ["B", rb, "#9d6bff", "#9a9aa6", true]
  ]));
  html.push('<p class="chart-legend"><span><span class="swatch" style="background:#c4a6ff"></span>' +
    'A — horsepower</span><span><span class="swatch" style="background:#ededf2"></span>' +
    'A — torque</span><span><span class="swatch" style="background:#9d6bff"></span>' +
    'B — horsepower</span><span><span class="swatch" style="background:#9a9aa6"></span>' +
    "B — torque</span></p>");
  html.push("<p><strong>A:</strong> " + esc(recA.label) + " (" + esc(runDate(recA)) + ")<br>" +
    "<strong>B:</strong> " + esc(recB.label) + " (" + esc(runDate(recB)) + ")</p>");
  html.push('<table><tr><th></th><th class="num">Run A' + uncorrSuffix(res.a.corrected) +
    '</th><th class="num">Run B' + uncorrSuffix(res.b.corrected) + '</th>' +
    '<th class="num">Difference</th></tr>');
  function fmtDiff(v, pct) {
    return (v >= 0 ? "+" : "") + f1(v) + " (" + (pct >= 0 ? "+" : "") + f1(pct) + "%)";
  }
  var rows = [
    [peakLabel("Peak HP"),
      f1(ra.peak_hp) + " @ " + ra.peak_hp_rpm + " rpm" + uncorrSuffix(res.a.corrected),
      f1(rb.peak_hp) + " @ " + rb.peak_hp_rpm + " rpm" + uncorrSuffix(res.b.corrected),
      fmtDiff(d.hp, d.hp_pct)],
    [peakLabel("Peak torque"),
      f1(ra.peak_tq) + " @ " + ra.peak_tq_rpm + " rpm" + uncorrSuffix(res.a.corrected),
      f1(rb.peak_tq) + " @ " + rb.peak_tq_rpm + " rpm" + uncorrSuffix(res.b.corrected),
      fmtDiff(d.tq, d.tq_pct)],
    ["Correction factor (SAE J1349)",
      res.a.corrected ? res.a.factor.toFixed(3) : "— (no weather)",
      res.b.corrected ? res.b.factor.toFixed(3) : "— (no weather)", ""],
    ["Redline", ra.redline + " rpm", rb.redline + " rpm",
      (rb.redline - ra.redline >= 0 ? "+" : "") + (rb.redline - ra.redline)]
  ];
  for (const [label, a, b, diff] of rows) {
    var cls = diff.charAt(0) === "+" ? "delta-pos" : (diff.charAt(0) === "-" ? "delta-neg" : "");
    html.push('<tr class="' + cls + '"><td>' + label + '</td><td class="num">' + a +
      '</td><td class="num">' + b + '</td><td class="num">' + diff + "</td></tr>");
  }
  html.push("</table>");
  html.push("<p><strong>Run A — SAE J1349:</strong> " + esc(res.a.status) + "</p>");
  html.push("<p><strong>Run B — SAE J1349:</strong> " + esc(res.b.status) + "</p>");
  if (res.a.corrected !== res.b.corrected) {
    html.push('<div class="warn">Mixed footing — one run is SAE J1349 ' +
      "corrected and the other is shown as saved (uncorrected), so " +
      "the difference above mixes a corrected number with an " +
      "uncorrected one. Enter the missing run's weather to compare " +
      "them on the same footing.</div>");
  }
  if (res.a.outsideValidRange || res.b.outsideValidRange) {
    html.push('<div class="warn">One run\'s weather is outside the range ' +
      "SAE J1349 Table 2 says the correction is valid for (dry-air " +
      "pressure 90–105 kPa, inlet temperature 15–35°C) — treat that " +
      "run's corrected number as approximate, not a rating.</div>");
  }
  html.push('<p class="muted">Curves are re-estimated from the saved ' +
    "combos, so they match the saved peaks — the runs themselves are " +
    "never edited. Both are estimates, not dyno sheets. CF = 1.18 × " +
    "(99 / Pd) × √((T + 273) / 298) − 0.18, SAE J1349 (Rev JAN2011) " +
    "§5.6.1. Observed power (what the motor made in the air it was " +
    "run in) is recovered from each run's recorded Conditions " +
    "first, then corrected with the dyno-room weather — see About " +
    "for the full chain.</p>");
  host.innerHTML = html.join("");
}

/* ---------------- weather correction (SAE J1349) ---------------- */

/* The card under the Dyno results: a measured horsepower plus the
 * dyno-room weather (temperature, station barometric pressure,
 * relative humidity) -> observed HP alongside SAE J1349 corrected
 * HP, with the conditions used. Same table shape as the A / B
 * compare results. A missing field refuses with the engine's
 * message naming it — the card never guesses a weather input. */
function runWeatherCorrection() {
  var host = el("wx-results");
  var res;
  try {
    res = correctHorsepower(num("wx-hp", null), num("wx-temp", null),
      num("wx-pressure", null), num("wx-rh", null));
  } catch (e) {
    host.innerHTML = '<div class="warn">' + esc(e.message) + "</div>";
    return;
  }
  var html = [];
  html.push('<div class="estimate-banner">SAE J1349 CORRECTED — ' +
    "the corrected figure is what the motor would make on the " +
    "standard day, for comparing pulls from different days. The " +
    "observed figure is what the dyno actually measured.</div>");
  html.push("<table><tr><th></th><th class='num'>Horsepower</th></tr>");
  html.push("<tr><td>Observed (uncorrected) — as measured</td>" +
    '<td class="num">' + f1(res.observedHp) + " hp</td></tr>");
  html.push("<tr><td>Correction factor (SAE J1349)</td>" +
    '<td class="num">' + res.factor.toFixed(3) + "</td></tr>");
  html.push("<tr><td><strong>Corrected (SAE J1349)</strong></td>" +
    '<td class="num"><strong>' + f1(res.correctedHp) + " hp</strong></td></tr>");
  html.push("</table>");
  html.push("<p>Conditions used: " + g(res.tempF) + " °F (" + f1(res.tempC) +
    " °C), " + g(res.pressureInHg) + " inHg station pressure (" +
    f1(res.pressureKpa) + " kPa), " + g(res.relHumidityPct) +
    "% relative humidity — dry-air pressure " + f1(res.dryKpa) +
    " kPa. Reference: 77°F (25°C), 99 kPa (29.235 inHg) dry air, " +
    "0% humidity.</p>");
  if (res.outsideValidRange) {
    html.push('<div class="warn">Outside the range SAE J1349 Table 2 ' +
      "says the correction is valid for (dry-air pressure 90–105 kPa, " +
      "inlet temperature 15–35°C) — treat the corrected number as " +
      "approximate, not a rating.</div>");
  }
  html.push('<p class="muted">CF = 1.18 × (99 / Pd) × √((T + 273) / 298) ' +
    "− 0.18. Source: SAE J1349 (Rev JAN2011) §5.6.1, Table 2. " +
    "Naturally aspirated spark-ignition, wide-open throttle only.</p>");
  host.innerHTML = html.join("");
}

// ---------------- catalog ----------------

function catalogHtml() {
  var html = [];
  html.push("<h3>Stock baselines</h3><table>" +
    "<tr><th>Family / variant</th><th class='num'>Disp.</th>" +
    '<th class="num">CR</th><th class="num">Stock HP</th>' +
    '<th class="num">Stock TQ</th><th>Source</th></tr>');
  var baselines = Object.entries(DATA.BASELINES).sort(function (a, b) {
    return (a[1].family + a[1].variant) < (b[1].family + b[1].variant) ? -1 : 1;
  });
  for (const [k, b] of baselines) {
    html.push("<tr><td>" + esc(b.family) + " — " + esc(b.variant) + " (" + esc(b.years) + ")</td>" +
      '<td class="num">' + g(b.disp_ci) + " ci</td>" +
      '<td class="num">' + b.compression.toFixed(1) + ":1</td>" +
      '<td class="num">' + g(b.stock_hp) + " @ " + b.stock_hp_rpm + "</td>" +
      '<td class="num">' + g(b.stock_tq) + " @ " + b.stock_tq_rpm + "</td>" +
      "<td>" + esc(b.source) + "</td></tr>");
  }
  html.push("</table>");
  html.push("<h3>Carburetors</h3><table><tr><th>Carb</th>" +
    '<th class="num">Bore</th><th class="num">Flow</th><th>Fits</th><th>Source</th></tr>');
  var carbs = Object.entries(DATA.CARBS).sort(function (a, b) { return a[1].bore_mm - b[1].bore_mm; });
  for (const [k, c] of carbs) {
    var flow = c.flow_cfm ? (g(c.flow_cfm) + " CFM")
      : '<span class="badge unsourced">NOT PUBLISHED</span>';
    html.push("<tr><td>" + esc(c.name) + '<br><span class="muted">' + esc(c.bore_note || "") + "</span></td>" +
      '<td class="num">' + g(c.bore_mm) + " mm</td>" +
      '<td class="num">' + flow + "</td>" +
      "<td>" + esc((c.fits || []).join(", ")) + "</td>" +
      "<td>" + esc(c.source) + "</td></tr>");
  }
  html.push("</table>");
  html.push("<h3>Camshafts</h3><p class='muted'>Durations are published " +
    "@ .053\" lift (the Harley Evo/Twin Cam convention) unless the row says " +
    'otherwise — M8 figures are @ .050". Never relabeled.</p>' +
    "<table><tr><th>Cam</th><th>Fits</th>" +
    '<th class="num">Duration int/exh</th><th class="num">Lift int/exh</th>' +
    '<th class="num">LSA</th><th class="num">Int. close</th><th>Source</th></tr>');
  var cams = Object.entries(DATA.CAMS).sort(function (a, b) {
    return a[1].name < b[1].name ? -1 : 1;
  });
  for (const [k, c] of cams) {
    var dur = (c.dur_i === null || c.dur_i === undefined)
      ? '<span class="badge unsourced">NOT PUBLISHED</span>'
      : g(c.dur_i) + "° / " + g(c.dur_e) + "° @" + c.dur_basis;
    var lift = (c.lift_i === null || c.lift_i === undefined) ? "—"
      : c.lift_i.toFixed(3) + " / " + c.lift_e.toFixed(3) + " in";
    var ic = (c.ic === null || c.ic === undefined)
      ? '<span class="badge unsourced">NOT PUBLISHED</span>'
      : g(c.ic) + "° ABDC";
    html.push("<tr><td>" + esc(c.name) + "</td><td>" + esc((c.families || []).join(", ")) + "</td>" +
      '<td class="num">' + dur + '</td><td class="num">' + lift + "</td>" +
      '<td class="num">' + (c.lsa ? g(c.lsa) + "°" : "—") + '</td><td class="num">' + ic + "</td>" +
      "<td>" + esc(c.source) + "</td></tr>");
  }
  html.push("</table>");
  html.push('<p class="muted">Exhaust, heads, air cleaner, and fuel ' +
    "factors are heuristics from published dyno lore — see the " +
    "About tab for the method and the exact numbers in dyno.js.</p>");
  return html.join("");
}

function camInfo(c) {
  var adv = "";
  if (c.adv_i) adv = "Advertised " + g(c.adv_i) + "° / " + g(c.adv_e) + "°. ";
  var lsa = c.lsa ? "LSA " + g(c.lsa) + "°. " : "";
  var ic = (c.ic !== null && c.ic !== undefined)
    ? "Intake closes " + g(c.ic) + "° ABDC." : "Intake closing not published.";
  return adv + lsa + ic + " Source: " + esc(c.source);
}

// ---------------- wire up ----------------

function init() {
  var problems = validateData();
  if (problems.length) {
    el("results-a").innerHTML = '<div class="warn">Catalog problem: ' +
      esc(problems.join("; ")) + "</div>";
    return;
  }
  var defaultKey = "evo-1340" in DATA.BASELINES ? "evo-1340" : Object.keys(DATA.BASELINES).sort()[0];
  fillComboForm("a", defaultKey);
  fillComboForm("b", defaultKey);
  var row = el("preset-row");
  for (const [name, p] of Object.entries(DATA.PRESETS)) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "secondary";
    btn.textContent = p.label;
    btn.setAttribute("data-preset", name);
    row.appendChild(btn);
  }
  el("catalog").innerHTML = catalogHtml();
  renderHistory();
  el("history-content").addEventListener("click", function (event) {
    var sendId = event.target.getAttribute && event.target.getAttribute("data-send-run");
    if (sendId) { renderSendPanel(sendId); return; }
    var loadId = event.target.getAttribute && event.target.getAttribute("data-load-run");
    if (loadId) { loadSavedRun(loadId); return; }
    var id = event.target.getAttribute && event.target.getAttribute("data-delete-run");
    if (!id) return;
    if (!window.confirm("Delete this saved run? It cannot be undone.")) return;
    saveRuns(historyDelete(loadRuns(), id));
    renderHistory();
  });
  runDyno();

  el("run-a").addEventListener("click", runDyno);
  el("run-compare").addEventListener("click", runCompare);
  el("wx-run").addEventListener("click", runWeatherCorrection);
  el("wx-use-run").addEventListener("click", function () {
    if (!lastRun) {
      el("wx-results").innerHTML = '<div class="warn">No run yet — hit ' +
        "<strong>Run the dyno</strong> first, or type the horsepower " +
        "from a real dyno sheet into the box.</div>";
      return;
    }
    el("wx-hp").value = String(lastRun.result.peak_hp);
    el("wx-results").innerHTML = "";
  });
  el("a-baseline").addEventListener("change", function () { onBaselineChange("a"); });
  el("b-baseline").addEventListener("change", function () { onBaselineChange("b"); });
  el("a-cam").addEventListener("change", function () {
    var c = DATA.CAMS[val("a-cam")];
    el("a-cam-info").innerHTML = c ? camInfo(c) : "";
  });
  el("sae-standard").addEventListener("click", function () {
    el("a-temp").value = "77"; el("a-alt").value = "0";
  });
  el("sae-phx-summer").addEventListener("click", function () {
    el("a-temp").value = "110"; el("a-alt").value = "1100";
  });
  el("sae-phx-winter").addEventListener("click", function () {
    el("a-temp").value = "65"; el("a-alt").value = "1100";
  });
  el("preset-row").addEventListener("click", function (event) {
    var name = event.target.getAttribute("data-preset");
    if (name && DATA.PRESETS[name]) applyPreset(name);
  });
}

/* Tab nav + service worker. Plain JS, runs before anything else. */
document.querySelectorAll(".nav button[data-view]").forEach(function (btn) {
  btn.addEventListener("click", function () {
    document.querySelectorAll(".nav button").forEach(function (b) { b.classList.remove("active"); });
    btn.classList.add("active");
    document.querySelectorAll(".view").forEach(function (v) { v.classList.remove("active"); });
    document.getElementById(btn.dataset.view).classList.add("active");
    window.scrollTo(0, 0);
  });
});
if ("serviceWorker" in navigator) {
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("./sw.js").catch(function () {});
  });
}
var swUpdate = PG_SWUpdate.init({ container: document.querySelector(".nav") });

init();
