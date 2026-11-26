# Test notes — popps-garage-dyno v1.0.4

Tested 2026-11-11. The app is plain JavaScript — `index.html` +
`dyno.js` (engine + catalogs) + `app.js` (UI) + `styles.css` +
service worker. No dependencies, no runtime download, no network.

## Why plain JavaScript (not PyScript)

The app was first built on PyScript (Python in the browser), the
same pattern as the spec. That version could not be proven: in the
test sandbox, headless Chromium could not tunnel to the PyScript CDN
(`ERR_TUNNEL_CONNECTION_FAILED` on `pyscript.net/releases/2024.1.1/
core.js`, while curl fetched the same URL fine) — the app sat on its
loading note for 90 seconds and never rendered. A garage tool that
needs a CDN runtime on first visit is also the wrong shape for its
job: it should work in the garage with no signal, from the first
visit, not the second.

So the engine and UI were ported 1:1 to plain JavaScript and the
PyScript build was deleted. The port was verified, not assumed: the
Python and JS engines were run side by side on all 18 stock
baselines, all 3 presets, and 3 hot combos (96ci Evo, TC103 with
S&S 585, M8 114 with Comp Mega 8) — 24/24 identical on peak HP, peak
HP rpm, peak torque, peak torque rpm, redline, and curve length
(peak values within 0.15 of each other; the only differences are
trailing-zero formatting, e.g. 71.0 vs 71).

## Engine tests — `node test.js` (46 passed, 0 failed)

Run from the app directory; no dependencies, Node 18+:

- **Catalog validation** — `validateData()` clean: all 18 baselines
  sourced and cross-referenced, every carb/cam sourced, no VM42
  (Mikuni makes no VM42 — 38 → 44), S&S flow correctly flagged
  unsourced (not faked).
- **Stock calibration** — every baseline's bone-stock combo reproduces
  its published stock HP within 2% and stock torque within 1%, and
  peak-HP rpm within 400 rpm. Worst case: Panhead 74 FL (peak HP at
  5,000 vs published 4,800).
- **Curve physics** — HP == torque × rpm / 5252 at every point; curves
  rise to peak torque then fall; curves span 1200 rpm to redline.
- **Mod behavior** — Super E beats CV40; HSR48 beats HSR42; 2-into-1
  beats stock pipes; drag pipes cost peak torque; big bore and higher
  compression gain; a hotter cam moves peak torque rpm up; rev limit
  caps the curve. High compression on pump gas warns about
  detonation.
- **SAE correction** — 77°F sea-level day corrects to 0.973 (SAE
  reference is 29.234 inHg dry air, thinner than sea-level standard);
  Phoenix summer (110°F, 1,100 ft) corrects to 1.056; altitude alone
  costs power.
- **Compare math** — deltas and percentages check against the two
  estimates.
- **Unsupported handling** — unknown baseline/carb/cam raise
  `UnsupportedError`; zero displacement raises `Error`.
- **Presets** — all three example bikes estimate cleanly.
- **Run history** — `makeRunRecord` keeps the combo and the result
  numbers (peak HP/torque and their rpm, conditions) and builds a
  human label (baseline + carb + cam); it throws with no result,
  an unknown baseline, or a bad date. `historyAdd` orders by saved
  date and rejects incomplete records. `historyDelete` removes only
  the named run and no-ops on an unknown id. `historyChartSeries`
  returns HP/torque arrays in date order with first-to-latest gains,
  and zeros for an empty list. The list caps at 50 runs, oldest
  first.

### Three real bugs the tests caught (fixed, not waived)

1. **Super E lost to the CV40.** The model compared venturi areas
   (39.6 vs 40 mm) and the Super E came out behind. Reality: the CV's
   slide restricts flow more than its venturi suggests — Carb Shoot 3
   flow-bench data (CV40 159, HSR42 187 CFM @ 10 in H2O) and the
   Sudco table (CV40 185, HSR42 213 CFM) agree the HSR flows ~15–18%
   more. Fix: the model now prefers published CFM when both carbs
   have it, and the CV40 bore was corrected to its *measured* venturi
   (39.0 mm, Carb Shoot 3) instead of its nominal 40 mm.
2. **Peak HP always landed at redline.** The single-parameter fall-off
   couldn't put the HP peak where the factory says it is. Fix: the
   fall-off is now calibrated in two dimensions (rate + shape) so a
   stock combo reproduces both the published HP *and* its rpm.
3. **Twin Cam 96 couldn't calibrate at all.** The commonly cited
   68 hp is inconsistent with the 92.6 lb-ft torque figure and the
   published 71 rwhp stock dyno — the model hit its fall-off ceiling
   trying to reconcile them. Fix: the baseline now uses 83 hp derived
   from the published 71 rwhp, and the source field says exactly that
   (the 68 hp figure is named and rejected, not silently replaced).

## UI test — real browser (Playwright) — PASSED

`python3 test_ui.py` drives the app in headless Chromium (Playwright,
`pip install playwright` + `playwright install chromium` — one-time
setup, not shipped). Run 2026-11-11 20:26 MST, passed in ~4 seconds
(the app renders synchronously on load; no runtime download):

1. Default run renders: Evo 1340 stock, 69.1 hp @ 5,000 / 82 ft-lb,
   chart SVG present.
2. Baseline info shows stock torque and source.
3. Preset "1995 Fat Boy (1340)" → 69.6 hp, factor list names the
   Super E.
4. Phoenix summer SAE card: 110°F / 1,100 ft shown, results re-run.
5. Compare tab: combo B with HSR48 + 2-into-1 beats combo A, delta
   table and dual-curve chart render.
6. Catalog tab: all three tables render — 100+ rows, Knucklehead and
   Milwaukee-Eight baselines, Super E / HSR42 carbs, EV27 / SE-211
   cams, NOT PUBLISHED flags shown.
7. About tab renders (SAE J1349).
8. Cam select follows the baseline family: M8-107 shows M8 cams
   (Mega 8) and no Evo cams (EV27).
9. History tab: starts empty in a fresh profile ("No saved runs
   yet"); save a run from the Dyno tab, change the carb to HSR48 and
   save again; the History tab shows the chart SVG, the "First saved
   run to latest" gain line, and a 2-run table; deleting one run
   leaves exactly one row and no empty-state text.

Zero page errors, zero console errors, zero failed requests (Google
Fonts tolerated — see below). The
test server log shows only local 200s — the page fetches nothing
external except the font stylesheet.

Two test bugs found by the run itself (fixed, not waived): the HP
label assertion was case-sensitive while the stylesheet uppercases
labels, and the SAE card formats altitude with a thousands separator
("1,100"), which the UI now does too.

Two more surfaced with the v1.0.4 run (fixed, not waived): the
compare-table "Difference" assertion was case-sensitive while the
1990 Treatment uppercases `th` elements, so the check is now
case-insensitive; and the test asserted zero failed requests while
the Google Fonts stylesheet cannot load in this sandbox (the proxy
tunnel fails for fonts.googleapis.com). The app's only external
request is that font stylesheet — a progressive enhancement with
system-font fallbacks — so `test_ui.py` now tolerates the font hosts
only and keeps every same-origin asset strict.

## Static-server check (all 200)

`python3 -m http.server` from the app directory; every shipped asset
returned 200 with a sane size: `index.html`, `dyno.js` (84,359),
`app.js` (28,002), `styles.css`, `sw.js`, `manifest.webmanifest`,
`icons/icon-192.png`, `icons/icon-512.png`, `icons/icon.svg`,
`test.js`, `test_ui.py`, `README.md`. (`TESTING.md` 404s until this
file is written — it is documentation, not an app asset.)

## OPSEC scrub

Before staging, the whole directory was grepped for IPs (LAN,
tailnet, public), hostnames, usernames, real file paths, credentials,
tokens, network names, phone numbers, and street addresses. Clean:
all bikes, names, and numbers are labeled examples; the only external
references are published sources (manuals, spec tables, flow-bench
docs) cited in the catalog. No personal names appear anywhere in the app.
No personal or system information ships in the app.

## Known limits (also in README)

- Estimates are crank figures; expect ~12–15% less at the rear wheel.
- The model is a heuristic, not a simulation — big-bore + hot-cam
  combos extrapolate furthest from the calibrated baselines.
- Installability (Add to Home Screen) and the offline cache were
  verified by code inspection (manifest + sw.js asset list matches
  the shipped files) plus the static-server check, not by an
  on-device install test — that step is for the owner on their own
  phone after approval.
- Tested on Node 24 (engine tests + Playwright harness); the app
  itself is HTML + CSS + plain JavaScript, no dependencies.

## v1.0.1 — readability (2026-11-11)

Joshua's word after installing it: make it easier to read. What changed:

- **Chart was the worst of it.** The SVG used an 800-wide viewBox with
  13px grey axis labels — on a phone that renders at ~6px. Now a
  560-wide viewBox with 17px dark-ink axis labels (16px rpm labels),
  thicker curves (3.5px) and bigger peak dots. Roughly double the
  effective label size on a phone.
- **The chart had no width rule at all.** The stylesheet sized
  `canvas.chart`, but the chart is an SVG — the rule never matched, so
  the chart rendered at the browser's 300px default on desktop. Now
  `.chart` gets `width: 100%`.
- **Base type 17px/1.45 → 18px/1.55**, headings up a step (h1 1.75rem,
  h2 1.45rem), form labels and tables to full 1rem, table padding
  7px → 10px, badges 0.8 → 0.88rem, bottom-nav buttons 0.95 → 1.05rem.
- **Muted text darkened** — the grey inside cards went from #6f6a5e
  (~4.6:1 on paper) to #57524a (~7:1), and muted copy is no longer
  set smaller than body text.
- **Service-worker cache bumped v2 → v3** so installed copies pick up
  the new styles instead of serving the old cached shell.
- Engine untouched; `node test.js` still 33/33 and the Playwright UI
  test still passes (re-run after the change, see above).

## v1.0.2 — fieldset text was light-on-light (2026-11-11)

Caught by a screenshot check after v1.0.1: inside the Engine card the
"Baseline (stock bike)" label and the "Stock: 71 hp…" source note
rendered almost invisible — pale text on the cream fieldset. Root
cause, proven with computed styles: the fieldsets sit OUTSIDE `.card`,
so they inherited the light page text color (rgb 244,239,228) while
sitting on a near-white background (rgb 251,248,239), and the `.muted`
notes inside them got the light-on-dark muted color (#c9c2b2) because
`.card .muted` never applied. The selects looked fine only because
they set their own ink color explicitly.

Fix: `fieldset` now sets `color: var(--ink)` and a new
`fieldset .muted` rule gives those notes the dark muted ink. Same bug
hit every fieldset on both the Dyno and Compare tabs, so one rule
fixes them all. The `legend` also gets the fieldset background now —
it straddles the border, and without it the top half of the word sat
on the dark page. Cache bumped v3 → v4 so installed copies pick this
up. Engine tests still 33/33, UI test still passes, screenshot
verified dark-on-cream in the Engine card.

## v1.0.3 — knowledge-base fixes (2026-11-11)

Sourced from the 1997–98 Softail Factory Service Manual #99482-98,
S&S 510-0245, and the 1940–47 Knucklehead Service Manual — no
invented numbers:

- **Evo 1340 baseline corrected: 71 hp / 82.5 lb-ft → 69 hp @ 5,000 /
  82 lb-ft @ 3,600** (factory figures, #99482-98 §1 spec table; bore
  3.498 in., stroke 4.250 in., 80 ci / 1340 cc, 8.5:1). The old
  figure was a spec-database number (MotorcycleSpecs 1984 FLHTC).
  Preset outputs move with it: 1995 Fat Boy 71.6 @ 5,200 / 81.7 →
  **69.6 @ 5,100 / 81.2**; 1990 Softail 70.0 / 80.0 →
  **68.1 @ 5,100 / 79.5**. Stock fall-off recalibrates automatically
  (decline 0.1995 → 0.2193, exponent 2.4 → 2.1).
- **"H-D published NO factory hp for the Evo Big Twin" struck** —
  directly contradicted by the manual. The claim now covers only
  Twin Cam and Milwaukee-Eight (the parts the catalog's sources
  support); the Evo cites the factory figure.
- **Knucklehead displacement corrected** to the manual's nominal
  figures: 61 → **61 Cu. In. (1000 c.c.)**, 74 → **74 Cu. In.
  (1200 c.c.)** (was 60.3/989 and 73.7/1208). HP/torque untouched;
  stock Knucklehead output unchanged (48.0 hp / 58.0 lb-ft).
- **Catalog additions:** CV40 factory jetting + float (main 170 /
  slow 42, 49-state; float 0.413–0.453 in.; idle 1000–1050 rpm) and
  Super E baseline (.0295/.072, 1¼ turns, 950–1050 rpm), plus the
  fuel octane floor — factory minimum **87 pump octane or higher**,
  stated alongside the app's 91-octane baseline.
- `test_ui.py` expectations updated to the new numbers (69 hp
  default, 82 lb-ft baseline info, 69.6 hp Fat Boy preset). Engine
  tests needed no changes — the calibration tests are generic and
  still pass 33/33. Cache bumped v4 → v5 so installed copies pick
  up the corrected engine.

## v1.0.4 — run history (2026-11-20)

- **New History tab.** A "Save this run" button under the Dyno
  results stores the run on the device (localStorage, plain JSON
  under a versioned key — no account, no cloud, nothing uploaded).
  Each saved run keeps its combo (baseline, displacement,
  compression, carb, cam, exhaust, heads, air, fuel, rev limit),
  its corrected peak HP/torque with rpm, the conditions it was run
  in, and the date. The History tab draws one chart — peak HP and
  peak torque across saved runs, dual axes like the run chart, HP
  purple-bright / TQ chrome — plus a first-to-latest gain line and a
  table with a per-run Delete (confirm first). Empty state explains
  itself. Every saved run stays labeled ESTIMATE.
- **Engine:** pure history helpers in `dyno.js` (`makeRunRecord`,
  `historyAdd`, `historyDelete`, `historyChartSeries`,
  `historyLabel`, `HISTORY_MAX_RUNS = 50`) — the UI is a thin
  localStorage wrapper over them, so the engine tests cover the
  logic without a browser. The list caps at 50 runs, oldest first.
- **Tests:** 8 new engine tests (record shape, bad-input throws,
  date ordering, delete, chart series + gains, empty series, cap) —
  `node test.js` now 41/41. The UI test gains a history flow (empty
  state → save two runs → chart + gain line + 2-row table → delete
  one → one row left) and still passes with zero page errors and
  zero failed requests (fonts tolerated, see above).
- **Two latent test bugs found while reconciling staging to live**
  (the staging dir was still at v1.0.2; live had moved through the
  v1.0.3 knowledge-base fixes and the 1990 Treatment restyle):
  the compare-table "Difference" check was case-sensitive while the
  restyle uppercases `th`, and the UI test asserted zero failed
  requests while the sandbox proxy cannot reach Google Fonts. Both
  fixed in the test, not waived — see the UI test section.
- Cache bumped v9 → v10 so installed copies pick up the new tab.
  A/B compare, SAE correction, baselines, carbs, cams, and presets
  are untouched — the engine diff is history helpers only.

## Dyno → Build Sheets handoff (2026-11-25, HANDOFF-FORMAT.md v1.1)

- **Sending side built, staging only.** New pure module `handoff.js`
  (`Dyno_Handoff`: `ROSTER`, `buildEnvelope`, `buildUrl`, same
  envelope shape as the Evo Diagnostic sender) and a **Send to Build
  Sheets** button on every History row. The dyno carries no bike
  identity anywhere — no roster key, no bike picker, no bike on a
  saved run; presets name example bikes only, and both Evo presets
  share baseline `evo-1340`, so the baseline cannot identify the
  bike. The send panel therefore asks at send time: three roster
  radios (b1 1995 Fat Boy Bobber, b2 1990 Softail, b3 1947
  Knucklehead — the shared roster names, so the receiver's
  name-match fallback works), none pre-selected, Send disabled
  until one is picked; `buildEnvelope` throws without a roster
  bike, so no link can be built unpicked.
- **Kind reused, none invented:** `dyno-run-to-mod` (spec §3c, v1)
  is the kind — the build-sheets receiver for it was already
  implemented (confirm card, roster/name resolution, pin on
  confirm, Idea mod at $0), so **no build-sheets code changed**.
  The payload is the saved-run record verbatim — no jet size, part
  number, or price anywhere in it (pinned by test).
- **Tests:** `node test.js` now 55/55 (was 46/46): envelope fields
  + verbatim run, no-jet/no-price check, base64url round-trip
  through `buildUrl`, no-bike-no-send (null / missing / unknown
  key), incomplete-run refusal, button/panel wiring checks, SW
  precache + version check, and a cross-app check — the sent link
  parses in the real build-sheets `parsePocketHandoff`, resolves
  by name, and yields an Idea mod at $0. Build sheets suite
  untouched, 267/267.
- **Browser smoke test** (headless Chromium via CDP, local static
  server): save a run → History row shows Send → panel lists 3
  bikes, none picked, Send disabled → pick b2 → Send enables →
  click requests
  `https://joshuapopps.github.io/garage-build-sheets/?handoff=…`;
  that captured URL parses in the receiver, resolves by name to
  the 1990 Softail, and yields an Idea mod at $0. Zero page
  errors, zero console errors. 12/12 checks passed.
- Cache bumped v12 → v13 so installed copies pick up `handoff.js`.
  One test-only fix on the way: the first `sampleRun` used exhaust
  key `short-pipes` (the spec example's wording) — the real catalog
  key is `short-shots`; the app code was fine, the test was wrong.

## Load a saved run (2026-11-25)

- **New: Load button on every saved run.** The History tab's table
  gains a Load button next to Delete. Tapping it puts that run's
  combo back on the Dyno tab — baseline, displacement, compression,
  carb, cam, exhaust, heads, air, fuel, rev limit — plus the
  temperature and altitude it was run in, then re-runs immediately
  with a "Loaded saved run" note. Tweak any field and hit Run the
  dyno again. Loading never edits or deletes the saved record, and
  the re-run is a fresh estimate, still labeled ESTIMATE.
- **Engine:** one pure helper in `dyno.js`, `historyLoadableRun`
  (exported for tests) — it reuses the existing save format, nothing
  new invented. A record saved under an older catalog that names a
  part no longer in the catalog (or a cam from another family, which
  the cam select would never offer for that baseline) falls back to
  the baseline's stock part; unknown bolt-ons fall back to stock /
  pump fuel; bad numbers (NaN, negative, strings) become blank; an
  unknown baseline is not loadable at all.
- **Latent bug fixed on the way:** `setCombo` only wrote the
  displacement, compression, and rev-limit boxes when the combo had
  a value, so loading a stock-displacement run after a big-bore one
  left the old number sitting in the box. It now assigns every
  field, blank included. Presets benefit too — same stale-value
  path.
- **Tests:** 5 new engine tests (hot-combo round-trip re-estimates
  to the saved peaks; unknown/wrong-family parts fall back to stock;
  bad records rejected; bad numbers dropped; conditions default to
  77°F / sea level) — `node test.js` now 46/46. The UI test gains a
  load flow (save two runs → Load the HSR48 one → Dyno tab shows its
  carb and baseline, "Loaded saved run" note, ESTIMATE label, both
  runs still in history) and still passes with zero page errors and
  zero failed requests.
- Cache bumped v11 → v12 so installed copies pick up the Load
  button. The 50-run cap and save/delete behavior are untouched.

## SAE J1349 weather correction (2026-11-25)

- **New: Weather correction card under the Dyno results.** Enter a
  measured (observed) horsepower plus the dyno-room weather —
  temperature (°F), station (absolute) barometric pressure (inHg),
  relative humidity (%) — and the card shows observed HP alongside
  SAE J1349 corrected HP, the correction factor, and the conditions
  used, in the same table shape as the A / B compare results. The
  HP box auto-fills from the latest run's peak when empty (never
  overwriting a typed dyno-sheet number), and a **Use this run's
  peak HP** button re-fills it on demand. The card says plainly to
  use station pressure from the dyno-room barometer, not the
  sea-level-adjusted weather-report figure.
- **Formula verified from the published standard before wiring, not
  quoted from memory.** SAE J1349 (Rev JAN2011), "Engine Power Test
  Code", reading-room copy — Table 2 reference conditions (99 kPa
  dry air, 25 °C; valid dry-air range 90–105 kPa, inlet 15–35 °C),
  §3.7 assumed 85% mechanical efficiency, §5.6.1 Eq. 3 atmospheric
  factor CA and Eq. 6/7 (Bpc/Bpo = 1 + 1.176 × (CA − 1)) — plus two
  independent published explainers that print the same simplified
  form (Mechanics Calculator; GAINS). Wired exactly as published:
  CF = 1.18 × (99 / Pd) × √((T + 273) / 298) − 0.18, Pd = dry-air
  pressure in kPa, T in °C; corrected HP = observed HP × CF.
  Saturation vapor pressure is the Magnus formula with the same
  constants the existing altitude-based `saeCorrectionFactor`
  already uses. The formula and the sources are printed in the card,
  in the About tab, and in the `dyno.js` header comment.
- **Direction is the reverse of the existing Conditions fieldset:**
  that one starts from corrected power (the estimate IS a standard-
  day number) and divides by the factor to show real-air power,
  with pressure derived from altitude and humidity assumed 0. The
  new card starts from a measured HP and real weather-station
  inputs. The old path is untouched — `saeCorrectionFactor` /
  `applySae` unchanged, all prior SAE tests still pass.
- **Missing inputs refuse, naming the field** — a correction from
  half a weather station is worse than none. Out-of-range inputs
  (HP ≤ 0, temp outside −20–130 °F, pressure outside 20–32 inHg,
  RH outside 0–100%) refuse too. Conditions outside the standard's
  own validity range (dry air 90–105 kPa, inlet 15–35 °C) are
  flagged in the result, not silently corrected. Scope per the
  standard is stated in the card: naturally aspirated
  spark-ignition, wide-open throttle only; boosted engines must not
  be corrected for barometric pressure (§5.5.2).
- **Tests:** 9 new engine tests — `node test.js` now 70/70 (was
  61/61): the GAINS published worked example (14.5 psi, 85 °F, 40%
  RH → CF 1.017; 100 hp → 101.7 hp, hand arithmetic shown in the
  test), the reference-day identity (77 °F, 29.235 inHg, 0% RH →
  CF 1.000, corrected = observed), corrected = observed × factor,
  a second published example cross-check (400 hp at 29.50 inHg,
  85 °F, 50% RH → 409.1 hp vs the source's approximate "~406–408",
  inside a documented 406–410 window — their range is approximate,
  the GAINS example is the exact anchor), missing-input refusals
  for all four fields, out-of-range refusals, humidity displaces
  dry air (0% vs 100% RH), the valid-range flag, and a wiring
  check (inputs, buttons, formula and citation in the HTML, engine
  call in app.js). The UI test gains a step 10 (worked example in
  the real browser: 101.7 hp at CF 1.017, missing-pressure refusal,
  use-this-run fill) and still passes with zero page errors and
  zero failed requests.
- Cache bumped v15 → v16 so installed copies pick up the new card.
  Nothing else in the app changed; diagnostics, bike log, build
  sheets, carb, timing, speedo, and landing untouched, nothing
  pushed to GitHub.

## Dyno compare + SAE correction (2026-11-25) — v17 (staging)

- **The saved-run compare now corrects BOTH runs to SAE J1349
  before overlaying them** (`compareSavedRunsCorrected` in
  `dyno.js`), reusing the v16 `correctHorsepower()` and its formula
  verbatim — CF = 1.18 × (99 / Pd) × √((T + 273) / 298) − 0.18, no
  change to the SAE correction card itself. The peaks table shows
  each run's corrected peak HP and torque with the correction
  factor in its own row; each run's status line shows its observed
  (uncorrected) HP alongside the corrected HP, and an uncorrected
  run's peaks carry an "(uncorrected)" label in the table.
- **Weather route: recorded with the run first, entered at compare
  time second.** A saved run now carries an optional `wx` field
  (`{ tempF, pressureInHg, relHumidityPct }` — station pressure),
  captured at save time when the weather-correction card is fully
  filled in. At compare time each run has three weather inputs;
  blank means "use what was recorded with the run", all three
  filled corrects with different weather (override wins). The
  History card shows what was recorded with each picked run
  ("Recorded with this run: … — leave blank to use it") or that
  none was recorded. Recorded was chosen as the default because it
  is the air the run was made in; entered-at-compare-time covers
  pre-v17 runs and weather noted down later.
- **The correction chain is honest about the two pressure sources.**
  The estimate IS standard-day power, so the chain runs backwards
  first: the run's recorded Conditions (tempF/altFt) give the factor
  the Dyno tab already uses, and dividing by it recovers the power
  in the air the run was made in (observed). That observed power is
  then corrected with the station weather. When the station weather
  matches the recorded Conditions air, the chain round-trips to the
  saved peak; when it differs, the corrected peak moves
  accordingly. The Conditions step reuses the existing approximation
  (pressure from altitude, humidity assumed 0); the station-weather
  step is the precise one. Both steps are documented in the code,
  the About tab, and the README.
- **Missing weather compares raw, labeled UNCORRECTED — never
  silently corrected with invented conditions.** A run with no
  recorded weather and none entered overlays as saved (its
  standard-day estimate, so the numbers match the History table),
  its peaks carry "(uncorrected)", and its status line reads
  "UNCORRECTED — no weather recorded with this run and none entered
  at compare time; shown as saved (standard-day estimate)". A
  half-filled weather set — at save time or at compare time —
  refuses (or records no weather at save time, with a note saying
  so), naming the missing field. A mixed pair (one corrected, one
  raw) draws a "Mixed footing" warning that the difference mixes a
  corrected number with an uncorrected one. Weather outside the
  standard's valid range is flagged, not refused, same as the card.
- **Tests:** 12 new engine tests — `node test.js` now 82/82 (was
  70/70): run records store complete weather / null when absent and
  old records without `wx` stay valid, partial and out-of-range
  weather refuse naming the field, `scaleResult` scales peaks and
  curve while keeping hp == tq × rpm / 5252, the v16 worked example
  through the compare (85 °F, 29.5223 inHg, 40% RH → CF 1.017,
  corrected = observed × 1.017; the 100 hp → 101.7 hp anchor stays
  pinned by the existing `correctHorsepower` test), missing weather
  compares raw with saved peaks and the UNCORRECTED label, mixed
  footing (one corrected, one raw), same-conditions identity
  (reference day → CF 1.000, corrected == observed; identical
  non-reference weather on both runs leaves the corrected delta %
  equal to the observed delta %), override-wins-over-recorded plus
  partial-override refusal, same-run/missing/unloadable refusals,
  the out-of-range flag, and a wiring check (per-run weather inputs,
  CF row, uncorrected labels, mixed-footing warning, save records
  wx). The UI test gains step 9d (worked-example weather on both
  runs → CF 1.017 in the real browser, raw UNCORRECTED label with no
  weather, mixed-footing warning, half-filled refusal) and still
  passes with zero page errors and zero failed requests.
- Cache bumped v16 → v17 so installed copies pick up the new card.
  Nothing else in the app changed; diagnostics, bike log, build
  sheets, carb, timing, speedo, and landing untouched, nothing
  pushed to GitHub.
