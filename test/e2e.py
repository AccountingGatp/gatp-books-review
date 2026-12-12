# End-to-end browser run against scripts/mock-server.js (must be running on :3000).
import json, sys, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE = "http://localhost:3000"
OUT = sys.argv[1] if len(sys.argv) > 1 else "test-output"
errors = []

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1360, "height": 1000}, accept_downloads=True)
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.goto(BASE)

    # 1. sign-in gate
    expect(page.locator("#gate")).to_be_visible(timeout=8000)
    page.fill("#gatePw", "nope"); page.click("#gate button[type=submit]")
    expect(page.locator("#gateMsg")).to_have_text("Wrong password.")
    page.fill("#gatePw", "test-password"); page.click("#gate button[type=submit]")
    expect(page.locator("#gate")).to_be_hidden()
    expect(page.locator("#qbo")).to_be_visible()
    expect(page.locator("#qCo")).to_contain_text("No company connected yet")
    expect(page.locator("#qEnv")).to_have_text("Sandbox")
    print("1 sign-in ok")

    # 2. connect through the OAuth popup
    with page.expect_popup() as pi:
        page.click("#qConnect")
    pop = pi.value
    pop.wait_for_event("close", timeout=10000)
    expect(page.locator("#qCo")).to_contain_text("Lakeside Design LLC", timeout=8000)
    expect(page.locator("#qMsg")).to_contain_text("is connected")
    print("2 connect ok:", page.locator("#qMsg").inner_text())

    # 3. pull
    page.fill("#qPe", "2026-03-31")
    page.click("summary:has-text('Report ranges')")
    page.select_option("#qMonths", "3")
    page.select_option("#qGl", "3")
    page.click("#qPull")
    expect(page.locator("#qMsg")).to_contain_text("Pulled from QuickBooks", timeout=30000)
    qmsg = page.locator("#qMsg").inner_text()
    print("3 pull:", qmsg)
    assert "Profit and Loss by month" in qmsg and "Balance Sheet by month" in qmsg and "A/R Aging Summary" in qmsg and "Account list" in qmsg and "General ledger (3 months)" in qmsg, qmsg
    assert "No data for the period: Cash flow by month, A/P Aging Summary" in qmsg, qmsg
    assert "Problems" not in qmsg, qmsg
    assert page.input_value("#client") == "Lakeside Design LLC"
    assert page.input_value("#pe") == "2026-03-31"
    kinds = page.locator("#kinds li.ok").count()
    print("   loaded report kinds:", kinds)
    page.screenshot(path=f"{OUT}/1-after-pull.png", full_page=False)
    findings = page.locator("#findings").inner_text()
    assert "Uncategorized" in findings, findings[:500]
    print("   findings text ok")

    page.click("a[data-v=financials]")
    expect(page.locator("#financials")).to_contain_text("Profit and Loss")
    page.screenshot(path=f"{OUT}/2-financials.png")
    page.click("a[data-v=aging]")
    expect(page.locator("#aging")).to_contain_text("Bright Dental:Downtown")
    page.click("a[data-v=class]")
    expect(page.locator("#classv")).to_contain_text("Admin")
    print("   financials, aging, class ok")

    # 4. save review, reload, history
    page.fill("#reviewer", "Rutik")
    page.click("#saveBtn")
    expect(page.locator("#msg")).to_contain_text("Review saved for Lakeside Design LLC", timeout=10000)
    page.reload()
    expect(page.locator("#gate")).to_be_hidden(timeout=8000)
    expect(page.locator("#qCo")).to_contain_text("Lakeside Design LLC")
    page.click("#qPull")
    expect(page.locator("#qMsg")).to_contain_text("Pulled from QuickBooks", timeout=30000)
    page.click("a[data-v=history]")
    expect(page.locator("#history")).to_contain_text("2026-03-31", timeout=8000)
    expect(page.locator("#history")).to_contain_text("Rutik")
    page.screenshot(path=f"{OUT}/3-history.png")
    print("4 save + history ok")

    # 5. excel download
    with page.expect_download(timeout=30000) as di:
        page.locator("button[data-xl]").first.click()
    d = di.value
    d.save_as(f"{OUT}/{d.suggested_filename}")
    print("5 download ok:", d.suggested_filename)

    # 6. sign out locks the API
    page.click("#qLogout")
    expect(page.locator("#gate")).to_be_visible()
    r = page.evaluate("fetch('/api/qbo/companies').then(r=>r.status)")
    assert r == 401, r
    print("6 sign-out ok")

    stats = json.loads(urllib.request.urlopen(BASE + "/__stats").read())
    print("mock intuit stats:", stats)
    real_errors = [e for e in errors if "fonts.g" not in e and "cdnjs" not in e and "ERR_" not in e and "401" not in e]
    print("console errors:", real_errors)
    b.close()
