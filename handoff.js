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
  /* Demo roster (Dec 20, 2026): ONE generic demo bike. The picker is
   * profile-driven — rosterFromBikes() turns the shared bike profile
   * (pocket-garage-bikes, same origin) into picker entries, so bikes
   * the rider adds later show up with no rework. With no profile on
   * this phone, the demo Fat Boy is the only entry. */
  var ROSTER = [
    { rosterKey: "b1", name: "1995 Harley-Davidson Fat Boy (demo)", carb: "Keihin CV40" }
  ];
  function rosterFromBikes(bikes) {
    if (!Array.isArray(bikes)) return ROSTER.slice();
    var out = [];
    bikes.forEach(function (b) {
      if (b && typeof b.key === "string" && b.key && typeof b.name === "string" && b.name) {
        out.push({ rosterKey: b.key, name: b.name, carb: (typeof b.carb === "string" ? b.carb : "") });
      }
    });
    return out.length ? out : ROSTER.slice();
  }
  function profileRoster() {
    try {
      var raw = (typeof localStorage !== "undefined") && localStorage.getItem("pocket-garage-bikes");
      return rosterFromBikes(raw ? JSON.parse(raw) : null);
    } catch (e) { return ROSTER.slice(); }
  }
  var BUILD_SHEETS_URL = "https://joshuapopps.github.io/garage-build-sheets/";
  function base64url(str) {
    var b64;
    if (typeof Buffer !== "undefined") b64 = Buffer.from(str, "utf8").toString("base64");
    else b64 = btoa(unescape(encodeURIComponent(str)));
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function bikeForKey(rosterKey, roster) {
    var list = (roster && roster.length) ? roster : ROSTER;
    for (var i = 0; i < list.length; i++) {
      if (list[i].rosterKey === rosterKey) return list[i];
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
  function buildEnvelope(run, bike, roster) {
    var problem = validRun(run);
    if (problem) throw new Error("cannot send this run: " + problem + ".");
    /* No bike, no send. The dyno stores no bike on a run and has no
     * default, no "most recent", and no baseline inference — the
     * caller must pass a roster bike the user just picked. */
    var rosterBike = bike && bike.rosterKey ? bikeForKey(bike.rosterKey, roster) : null;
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
  function buildUrl(run, bike, roster) {
    var env = buildEnvelope(run, bike, roster);
    var json = JSON.stringify(env);
    if (json.length > 8000) throw new Error("handoff payload over 8,000 characters");
    return BUILD_SHEETS_URL + "?handoff=" + base64url(json);
  }
  var api = { ROSTER: ROSTER, BUILD_SHEETS_URL: BUILD_SHEETS_URL, base64url: base64url, bikeForKey: bikeForKey, rosterFromBikes: rosterFromBikes, profileRoster: profileRoster, validRun: validRun, buildEnvelope: buildEnvelope, buildUrl: buildUrl };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Dyno_Handoff = api;
})(typeof window !== "undefined" ? window : globalThis);
