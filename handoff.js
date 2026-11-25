/* Pocket Garage handoff — sending side (HANDOFF-FORMAT.md v1.1).
   Pure module: builds the envelope + URL for kind "dyno-run-to-mod"
   (a saved dyno run -> an Idea mod on a Garage Build Sheets build
   sheet). No DOM, no navigation — the app opens the URL.
   The dyno has no bike picker and a saved run carries no bike, so
   the sender asks which bike at send time: buildEnvelope throws
   unless the caller passes one of the three roster bikes, and the
   UI never pre-selects one. Never guess the bike from the baseline
   (evo-1340 could be either the Fat Boy or the Softail).
   Never sends a jet size, a part number, or a price: the payload is
   the saved-run record verbatim, and the receiver creates the mod
   at stage idea, cost 0. */
(function (root) {
  "use strict";
  /* Shared roster (HANDOFF-FORMAT.md section 5) — the same three
   * bikes as the Evo Diagnostic, same names, so the receiver's
   * name-match fallback sees the names it expects. */
  var ROSTER = [
    { rosterKey: "b1", name: "1995 Fat Boy Bobber", carb: "S&S Super E" },
    { rosterKey: "b2", name: "1990 Softail", carb: "Keihin CV40" },
    { rosterKey: "b3", name: "1947 Knucklehead", carb: "Linkert M74B" }
  ];
  var BUILD_SHEETS_URL = "https://joshuapopps.github.io/garage-build-sheets/";
  function base64url(str) {
    var b64;
    if (typeof Buffer !== "undefined") b64 = Buffer.from(str, "utf8").toString("base64");
    else b64 = btoa(unescape(encodeURIComponent(str)));
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function bikeForKey(rosterKey) {
    for (var i = 0; i < ROSTER.length; i++) {
      if (ROSTER[i].rosterKey === rosterKey) return ROSTER[i];
    }
    return null;
  }
  /* The run must be a complete saved-run record — the exact shape
   * makeRunRecord() in dyno.js produces. Anything short of that is
   * refused here, before a link is ever built, so a bad record can
   * never reach the receiver. */
  function validRun(run) {
    if (!run || typeof run !== "object" || Array.isArray(run)) return "that run has no record in it";
    if (typeof run.id !== "string" || !run.id) return "that run has no id";
    if (typeof run.savedAt !== "string" || isNaN(Date.parse(run.savedAt))) return "that run has no usable date";
    if (typeof run.label !== "string" || !run.label) return "that run has no label";
    if (!run.combo || typeof run.combo !== "object" || Array.isArray(run.combo)) return "that run has no combination in it";
    if (typeof run.combo.baseline !== "string" || !run.combo.baseline) return "that run names no baseline";
    if (typeof run.peak_hp !== "number" || !(run.peak_hp > 0)) return "that run has no peak horsepower";
    if (typeof run.peak_tq !== "number" || !(run.peak_tq > 0)) return "that run has no peak torque";
    return null;
  }
  function buildEnvelope(run, bike) {
    var problem = validRun(run);
    if (problem) throw new Error("cannot send this run: " + problem + ".");
    /* No bike, no send. The dyno stores no bike on a run and has no
     * default, no "most recent", and no baseline inference — the
     * caller must pass a roster bike the user just picked. */
    var rosterBike = bike && bike.rosterKey ? bikeForKey(bike.rosterKey) : null;
    if (!rosterBike) {
      throw new Error("Pick which bike this run is for first — the dyno does not know which bike a run belongs to.");
    }
    return {
      format: "pocket-garage-handoff", version: 1, kind: "dyno-run-to-mod",
      sentAt: new Date().toISOString(), from: "popps-garage-dyno",
      bike: { rosterKey: rosterBike.rosterKey, name: rosterBike.name },
      payload: { run: run }
    };
  }
  function buildUrl(run, bike) {
    var env = buildEnvelope(run, bike);
    var json = JSON.stringify(env);
    if (json.length > 8000) throw new Error("handoff payload over 8,000 characters");
    return BUILD_SHEETS_URL + "?handoff=" + base64url(json);
  }
  var api = { ROSTER: ROSTER, BUILD_SHEETS_URL: BUILD_SHEETS_URL, base64url: base64url, bikeForKey: bikeForKey, validRun: validRun, buildEnvelope: buildEnvelope, buildUrl: buildUrl };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Dyno_Handoff = api;
})(typeof window !== "undefined" ? window : globalThis);
