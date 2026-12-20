#!/usr/bin/env python3
"""Real-browser UI test for Popps's Garage Dyno.

Drives index.html in headless Chromium (Playwright) and proves the
plain-JavaScript app actually runs: presets load, the dyno renders
results and a chart, compare works, the catalog renders, run history
saves two runs and deletes one, and no page errors fire. The app's
only external request is the Google Fonts stylesheet (progressive
enhancement — every font stack falls back to system fonts); everything
else is localhost, so the test needs nothing but localhost plus a
tolerance for the font hosts (see main()).

Requires: playwright + chromium (one-time setup, NOT shipped with the
app — see TESTING.md):
    pip install playwright
    playwright install chromium

Run from the project root:
    python3 test_ui.py
"""
import http.server
import functools
import pathlib
import socketserver
import threading

def goto_tab(page, selector):
    """Click a nav tab, opening the More row first if it lives there."""
    el = page.locator(selector).first
    if not el.is_visible():
        page.click("#nav-more")
    el.click()

ROOT = pathlib.Path(__file__).parent


def serve():
    """Serve the project dir on an ephemeral localhost port."""
    handler = functools.partial(http.server.SimpleHTTPRequestHandler,
                                directory=str(ROOT))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, httpd.server_address[1]


def main():
    from playwright.sync_api import sync_playwright

    httpd, port = serve()
    url = "http://127.0.0.1:%d/" % port
    errors = []
    failed_requests = []
    # The app's only external request is the Google Fonts stylesheet —
    # a progressive enhancement (every font stack has a system
    # fallback). The test sandbox proxy cannot reach Google Fonts, so
    # font-host failures are tolerated; every same-origin asset stays
    # strict. A "Failed to load resource" console line is always
    # accompanied by a requestfailed event with the URL, so the URL
    # list below is the real coverage and the console copy is skipped.
    font_hosts = ("fonts.googleapis.com", "fonts.gstatic.com")

    def _is_font_url(u):
        return any(h in u for h in font_hosts)

    try:
        with sync_playwright() as p:
            # Plain JS, no CDN: nothing external is fetched, so no
            # proxy is needed — the page only ever hits localhost.
            browser = p.chromium.launch()
            page = browser.new_page(viewport={"width": 800, "height": 900})
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text)
                    if m.type == "error"
                    and not m.text.startswith("Failed to load resource") else None)
            page.on("requestfailed", lambda r: failed_requests.append(r.url)
                    if not _is_font_url(r.url) else None)
            page.on("response", lambda r: failed_requests.append(r.url)
                    if r.status >= 400 and not _is_font_url(r.url) else None)
            page.goto(url, wait_until="load")
            # The app renders synchronously on load (no runtime download).
            page.wait_for_selector("#results-a .big-number", timeout=30000)

            # 1. Default run rendered: Evo 1340 stock, ~69 hp.
            text = page.inner_text("#results-a")
            # CSS uppercases the labels, so compare case-insensitively.
            assert "peak horsepower" in text.lower(), "no HP block rendered"
            assert "69" in text, "default stock Evo should show ~69 hp: %r" % text[:200]
            assert page.query_selector("#results-a svg.chart"), "no chart SVG"

            # 2. Baseline info + source shown.
            info = page.inner_text("#a-baseline-info")
            assert "82 lb-ft" in info, "baseline info missing stock torque: %r" % info

            # 3. Preset: 1995 Fat Boy demo, stock 1340.
            page.click("text=1995 Fat Boy (demo, stock 1340)")
            page.wait_for_timeout(500)
            text = page.inner_text("#results-a")
            assert "69.1" in text, "Fat Boy demo preset should show 69.1 hp: %r" % text[:200]
            assert "stock baseline" in text.lower(), "demo preset is the stock baseline: %r" % text[:200]

            # 4. Phoenix summer SAE card.
            page.click("#sae-phx-summer")
            page.click("#run-a")
            page.wait_for_timeout(500)
            text = page.inner_text("#results-a")
            assert "110" in text and "1,100" in text, "SAE card missing PHX conditions"

            # 5. Compare tab: A vs B with a different carb.
            goto_tab(page, ".nav button[data-view='view-compare']")
            page.wait_for_selector("#compare-a-summary >> text=Combo A")
            page.select_option("#b-carb", "hsr48")
            page.select_option("#b-exhaust", "two-into-1")
            page.click("#run-compare")
            page.wait_for_selector("#results-compare table", timeout=10000)
            ctext = page.inner_text("#results-compare")
            # Table headers are uppercased by the stylesheet, so compare
            # case-insensitively (same as the HP label check in step 1).
            assert "difference" in ctext.lower(), "compare table missing"
            assert "+" in ctext, "B should beat A: %r" % ctext[:300]
            assert page.query_selector("#results-compare svg.chart"), "no compare chart"

            # 6. Catalog tab: all three tables render with real rows.
            goto_tab(page, ".nav button[data-view='view-catalog']")
            page.wait_for_selector("#catalog table", timeout=10000)
            ctext = page.inner_text("#catalog")
            assert "Knucklehead" in ctext and "Milwaukee-Eight" in ctext
            assert "Super E" in ctext and "HSR42" in ctext
            assert "EV27" in ctext and "SE-211" in ctext
            assert "NOT PUBLISHED" in ctext, "unsourced flags should show"
            rows = page.query_selector_all("#catalog table tr")
            assert len(rows) > 100, "catalog should have 100+ rows, got %d" % len(rows)

            # 7. About tab renders.
            goto_tab(page, ".nav button[data-view='view-about']")
            assert "SAE J1349" in page.inner_text("#view-about")

            # 8. Cam select follows the baseline family (Evo BT cams only).
            page.click(".nav button[data-view='view-dyno']")
            page.select_option("#a-baseline", "m8-107")
            page.wait_for_timeout(300)
            opts = page.query_selector_all("#a-cam option")
            labels = [o.inner_text() for o in opts]
            assert any("Mega 8" in l for l in labels), "M8 cam missing: %r" % labels
            assert not any("EV27" in l for l in labels), "Evo cam leaked into M8 list"

            # 9. History: save two runs, chart + rows render, delete works.
            # (Fresh browser profile, so history starts empty.)
            page.click(".nav button[data-view='view-history']")
            assert "No saved runs yet" in page.inner_text("#history-content"), \
                "history should start empty in a fresh profile"
            page.click(".nav button[data-view='view-dyno']")
            page.click("#run-a")
            page.wait_for_selector("#save-run", timeout=10000)
            page.click("#save-run")
            page.wait_for_selector("#save-run-note >> text=Saved", timeout=10000)
            page.select_option("#a-carb", "hsr48")
            page.click("#run-a")
            page.wait_for_selector("#save-run:not([disabled])", timeout=10000)
            page.click("#save-run")
            page.wait_for_selector("#save-run-note >> text=Saved", timeout=10000)
            page.click(".nav button[data-view='view-history']")
            page.wait_for_selector("#history-content svg.chart", timeout=10000)
            htext = page.inner_text("#history-content")
            assert "First saved run to latest" in htext, "gain line missing: %r" % htext[:300]
            assert "ESTIMATE" in htext, "history must stay labeled ESTIMATE"
            rows = page.query_selector_all("#history-table tr")
            assert len(rows) == 3, "history table should have 2 runs + header, got %d" % len(rows)
            # 9b. Saved-run comparison: overlay the two saved runs.
            # A defaults to the newest (HSR48) run, B to the stock one.
            page.click("#run-saved-compare")
            page.wait_for_selector("#results-saved-compare table", timeout=10000)
            stext = page.inner_text("#results-saved-compare")
            assert "difference" in stext.lower(), "saved-run compare table missing"
            assert "HSR48" in stext, "compare should name the hot run's carb: %r" % stext[:300]
            assert "ESTIMATE" in stext, "saved-run compare must stay labeled ESTIMATE"
            assert page.query_selector("#results-saved-compare svg.chart"), \
                "no saved-run compare chart"
            lines = page.query_selector_all("#results-saved-compare svg.chart polyline")
            assert len(lines) == 4, "overlay needs 4 curves (HP+TQ x 2 runs), got %d" % len(lines)
            # No weather anywhere on these two runs: both compare raw,
            # labeled UNCORRECTED, never silently corrected.
            assert "uncorrected" in stext.lower(), \
                "weather-less runs must be labeled uncorrected: %r" % stext[:300]
            # 9d. SAE J1349 corrected compare: enter the v16 worked-example
            # weather for both runs (85 F, 29.5223 inHg, 40% RH -> CF 1.017).
            page.fill("#saved-wx-a-temp", "85")
            page.fill("#saved-wx-a-pressure", "29.5223")
            page.fill("#saved-wx-a-rh", "40")
            page.fill("#saved-wx-b-temp", "85")
            page.fill("#saved-wx-b-pressure", "29.5223")
            page.fill("#saved-wx-b-rh", "40")
            page.click("#run-saved-compare")
            page.wait_for_timeout(500)
            stext = page.inner_text("#results-saved-compare")
            assert "1.017" in stext, "correction factor should be 1.017: %r" % stext[:300]
            assert "SAE J1349" in stext, "corrected compare must name the standard"
            assert "Corrected to SAE J1349 (CF 1.017)" in stext, \
                "status must show the correction: %r" % stext[:300]
            assert "Correction factor" in stext, "peaks table must show the factor"
            assert "UNCORRECTED" not in stext, \
                "both runs corrected, nothing uncorrected: %r" % stext[:300]
            assert "observed" in stext.lower(), \
                "status must show the uncorrected value too: %r" % stext[:300]
            # Mixed footing: clear run B's weather -> B compares raw,
            # labeled UNCORRECTED, with a mixed-footing warning.
            page.fill("#saved-wx-b-temp", "")
            page.fill("#saved-wx-b-pressure", "")
            page.fill("#saved-wx-b-rh", "")
            page.click("#run-saved-compare")
            page.wait_for_timeout(500)
            stext = page.inner_text("#results-saved-compare")
            assert "UNCORRECTED" in stext, "run B must be labeled uncorrected"
            assert "Mixed footing" in stext, "mixed footing must warn"
            assert "1.017" in stext, "run A should still show its factor"
            # Half-filled weather refuses, naming the missing field.
            page.fill("#saved-wx-b-temp", "85")
            page.fill("#saved-wx-b-pressure", "")
            page.click("#run-saved-compare")
            page.wait_for_selector("#results-saved-compare .warn", timeout=10000)
            assert "Barometric pressure, Relative humidity are missing" in page.inner_text("#results-saved-compare"), \
                "partial weather must refuse naming the fields"
            # 9c. Load: newest run (HSR48) back onto the Dyno tab.
            page.click("#history-content button[data-load-run]")
            page.wait_for_selector("#view-dyno.active", timeout=10000)
            assert page.input_value("#a-carb") == "hsr48", \
                "loaded run should restore its carb: %r" % page.input_value("#a-carb")
            assert page.input_value("#a-baseline") == "m8-107", \
                "loaded run should restore its baseline"
            assert "Loaded saved run" in page.inner_text("#results-a"), \
                "load note missing: %r" % page.inner_text("#results-a")[:200]
            assert "ESTIMATE" in page.inner_text("#results-a"), \
                "loaded run must stay labeled ESTIMATE"
            # Loading must not touch history: both runs still listed.
            page.click(".nav button[data-view='view-history']")
            page.wait_for_timeout(300)
            rows = page.query_selector_all("#history-table tr")
            assert len(rows) == 3, "load must not delete runs, got %d rows" % len(rows)

            page.on("dialog", lambda d: d.accept())
            page.click("#history-content button[data-delete-run]")
            page.wait_for_timeout(500)
            rows = page.query_selector_all("#history-table tr")
            assert len(rows) == 2, "one run should remain after delete, got %d" % len(rows)
            assert "No saved runs yet" not in page.inner_text("#history-content"), \
                "one run should still be listed"

            # 10. Weather correction (SAE J1349): published worked
            # example, then a missing input refuses, then use-run.
            page.click(".nav button[data-view='view-dyno']")
            page.wait_for_selector("#view-dyno.active", timeout=10000)
            page.wait_for_selector("#wx-card", timeout=10000)
            # GAINS worked example: 14.5 psi (29.5223 inHg), 85 F,
            # 40% RH -> CF 1.017; 100 observed hp -> 101.7 corrected.
            page.fill("#wx-hp", "100")
            page.fill("#wx-temp", "85")
            page.fill("#wx-pressure", "29.5223")
            page.fill("#wx-rh", "40")
            page.click("#wx-run")
            page.wait_for_selector("#wx-results table", timeout=10000)
            wxtext = page.inner_text("#wx-results")
            assert "101.7" in wxtext, "corrected HP should be 101.7: %r" % wxtext[:300]
            assert "1.017" in wxtext, "factor should be 1.017: %r" % wxtext[:300]
            assert "100.0" in wxtext, "observed HP should show: %r" % wxtext[:300]
            assert "SAE J1349" in wxtext, "result must name the standard"
            assert "Conditions used" in wxtext, "result must show the conditions"
            # Missing pressure refuses with a message naming it.
            page.fill("#wx-pressure", "")
            page.click("#wx-run")
            page.wait_for_selector("#wx-results .warn", timeout=10000)
            assert "Barometric pressure is missing" in page.inner_text("#wx-results"), \
                "refusal must name the missing field"
            # Use-this-run fills the HP box from the latest run.
            page.click("#wx-use-run")
            assert page.input_value("#wx-hp") != "", "use-run should fill HP"

            browser.close()
    finally:
        httpd.shutdown()

    assert not errors, "page/console errors: %r" % errors
    assert not failed_requests, "failed requests: %r" % failed_requests
    print("UI test passed: presets, run, SAE, compare, catalog, about, "
          "cam filtering, history (save two runs, chart, saved-run "
          "comparison overlay, load one back onto the Dyno tab, delete), "
          "SAE J1349 corrected saved-run compare (worked-example weather "
          "CF 1.017 on both runs, raw UNCORRECTED label with no weather, "
          "mixed-footing warning, half-filled weather refusal), "
          "weather correction (SAE J1349 worked example 101.7 hp at "
          "CF 1.017, missing-pressure refusal, use-this-run) — "
          "no page errors, no failed requests.")


if __name__ == "__main__":
    main()
