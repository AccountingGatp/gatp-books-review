# End-to-end browser run against scripts/mock-server.js (must be running on :3000).
import json, os, sys, urllib.request
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, expect

BASE = "http://localhost:3000"
OUT = sys.argv[1] if len(sys.argv) > 1 else "test-output"
errors = []

with sync_playwright() as p:
    b = p.chromium.launch(**({'executable_path': os.environ['PLAYWRIGHT_CHROMIUM_EXECUTABLE']} if os.environ.get('PLAYWRIGHT_CHROMIUM_EXECUTABLE') else {}))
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
    assert "Inventory Valuation Summary" in qmsg and "Inventory Valuation Detail" in qmsg, qmsg
    assert "Inventory not loaded" not in qmsg, qmsg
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

    # 4. title-only reconciliation must not reset previously pulled reports or review notes.
    page.click("a[data-v=findings]")
    page.select_option("#fSt", "all")
    finding = page.locator("#findings select[data-id]").first
    fid = finding.get_attribute("data-id")
    finding.select_option("client")
    note = page.locator(f'#findings input.note[data-id="{fid}"]')
    note.fill("Keep this review note")
    page.click("a[data-v=recon]")
    page.locator("#file").set_input_files({
        "name": "reconciliation-summary.csv", "mimeType": "text/csv",
        "buffer": b"Reconciliation Summary\nAs of March 31, 2026\nAccount,Type,Statement ending date,Reconciled on\nChecking,Bank,2026-02-28,2026-03-05\nAmex,Credit Card,2026-03-15,2026-03-18\n",
    })
    expect(page.locator("#msg")).to_contain_text("Existing reports kept")
    expect(page.locator("#recon")).to_contain_text("Behind 31 days")
    assert page.input_value("#client") == "Lakeside Design LLC"
    assert page.input_value("#pe") == "2026-03-31"
    assert page.locator("#kinds li.ok").count() == kinds + 1
    page.click("a[data-v=financials]")
    expect(page.locator("#financials")).to_contain_text("Profit and Loss")
    page.click("a[data-v=aging]")
    expect(page.locator("#aging")).to_contain_text("Bright Dental:Downtown")
    page.click("a[data-v=class]")
    expect(page.locator("#classv")).to_contain_text("Admin")
    page.click("a[data-v=findings]")
    expect(page.locator(f'#findings select[data-id="{fid}"]')).to_have_value("client")
    expect(note).to_have_value("Keep this review note")
    page.once("dialog", lambda d: d.dismiss())
    page.locator("#file").set_input_files({
        "name": "wrong-client.csv", "mimeType": "text/csv",
        "buffer": b"Reconciliation Summary\nOther Company\nAccount,Type,Statement ending date,Reconciled on\nWrong Account,Bank,2026-01-31,2026-02-01\n",
    })
    expect(page.locator("#msg")).to_contain_text("Existing review data was kept")
    assert page.locator("#kinds li.ok").count() == kinds + 1
    page.click("#qPull")
    expect(page.locator("#qMsg")).to_contain_text("Reconciliation summary kept", timeout=30000)
    page.click("a[data-v=recon]")
    expect(page.locator("#recon")).to_contain_text("Behind 31 days")
    assert page.locator("#kinds li.ok").count() == kinds + 1
    page.click("a[data-v=findings]")
    expect(note).to_have_value("Keep this review note")
    page.fill("#reviewer", "Rutik")
    page.click("#saveBtn")
    expect(page.locator("#msg")).to_contain_text("Review saved for Lakeside Design LLC", timeout=10000)
    page.click("a[data-v=recon]")
    expect(page.locator("#recon")).to_contain_text("Saved for this client and period")
    realm = page.input_value("#qCo")
    saved = page.evaluate("""async realm => (await fetch('/api/db',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'get',path:'reconciliations/qbo-'+realm+'/periods/2026-03-31'})})).json()""", realm)
    assert saved["exists"] and saved["data"]["period"] == "2026-03-31", saved
    assert saved["data"]["realm"] == realm
    assert saved["data"]["report"]["rows"][0]["stmt"] == "2026-02-28", saved
    page.reload()
    expect(page.locator("#gate")).to_be_hidden(timeout=8000)
    expect(page.locator("#qCo")).to_contain_text("Lakeside Design LLC")
    page.fill("#qPe", "2026-03-31")
    page.locator("#qbo details.opts").evaluate("(el) => el.open = true")
    page.select_option("#qMonths", "3")
    page.select_option("#qGl", "3")
    # Open the full saved working without fetching any QuickBooks reports.
    opened_requests = []
    page.on("request", lambda req: opened_requests.append(req.url) if "/api/qbo/report?" in req.url else None)
    page.click("#qOpen")
    expect(page.locator("#qMsg")).to_contain_text("Saved review opened", timeout=30000)
    assert not opened_requests, opened_requests
    page.select_option("#fSt", "all")
    expect(page.locator(f'#findings select[data-id="{fid}"]')).to_have_value("client")
    expect(page.locator(f'#findings input.note[data-id="{fid}"]')).to_have_value("Keep this review note")
    page.locator(f'#findings input.note[data-id="{fid}"]').fill("Automatically saved note")
    expect(page.locator("#saveStatus")).to_have_text("Saved to Neon", timeout=15000)
    page.reload()
    expect(page.locator("#qCo")).to_contain_text("Lakeside Design LLC")
    page.fill("#qPe", "2026-03-31")
    page.click("#qOpen")
    expect(page.locator("#qMsg")).to_contain_text("Saved review opened", timeout=30000)
    page.select_option("#fSt", "all")
    expect(page.locator(f'#findings input.note[data-id="{fid}"]')).to_have_value("Automatically saved note")
    # Inject one API failure; old reports and notes must stay available.
    def fail_bs(route):
        if parse_qs(urlparse(route.request.url).query).get("kind") == ["bs"]:
            route.fulfill(status=500, content_type="application/json", body='{"error":"Simulated balance sheet failure","code":"test_failure"}')
        else:
            route.continue_()
    page.route("**/api/qbo/report?*", fail_bs)
    page.click("#qRefresh")
    expect(page.locator("#qMsg")).to_contain_text("Previous working kept", timeout=30000)
    expect(page.locator(f'#findings input.note[data-id="{fid}"]')).to_have_value("Automatically saved note")
    page.unroute("**/api/qbo/report?*", fail_bs)
    page.click("#qRefresh")
    expect(page.locator("#qMsg")).to_contain_text("Reconciliation summary kept", timeout=30000)
    expect(page.locator("#workspaceInfo")).to_contain_text("Last successful QuickBooks refresh")
    expect(page.locator(f'#findings input.note[data-id="{fid}"]')).to_have_value("Automatically saved note")
    page.click("a[data-v=recon]")
    expect(page.locator("#recon")).to_contain_text("Behind 31 days")
    expect(page.locator("#recon")).to_contain_text("Saved for this client and period")
    assert page.locator("#kinds li.ok").count() == kinds + 1
    page.click("a[data-v=history]")
    expect(page.locator("#history")).to_contain_text("2026-03-31", timeout=8000)
    expect(page.locator("#history")).to_contain_text("Rutik")
    expect(page.locator("#history")).to_contain_text("Recon")
    page.screenshot(path=f"{OUT}/3-history.png")
    print("4 upload isolation, wrong company rejection, repull, save, DB persistence, reload and history ok")

    # 5. excel download from the Download menu
    page.click(".review-a .menu-b")
    expect(page.locator(".review-a .menu-l")).to_be_visible()
    with page.expect_download(timeout=30000) as di:
        page.click(".review-a [data-xl]")
    d = di.value
    d.save_as(f"{OUT}/{d.suggested_filename}")
    expect(page.locator(".review-a .menu-l")).to_be_hidden()
    import openpyxl
    inv_names = ["Inventory Valuation Summary", "Inventory Valuation Detail"]
    review_wb = openpyxl.load_workbook(f"{OUT}/{d.suggested_filename}")
    assert all(n in review_wb.sheetnames for n in inv_names)
    page.click(".review-a .menu-b")
    with page.expect_download(timeout=30000) as di:
        page.click(".review-a [data-inventory]")
    inv = f"{OUT}/{di.value.suggested_filename}"
    di.value.save_as(inv)
    inv_wb = openpyxl.load_workbook(inv)
    assert inv_wb.sheetnames == inv_names
    assert inv_wb[inv_names[0]]["B5"].value == "000123"
    assert inv_wb[inv_names[0]]["C5"].value == 12.345
    assert inv_wb[inv_names[0]]["D6"].value == 123.45
    assert inv_wb[inv_names[1]]["C6"].value == "000001"
    assert "2026-03-31" in inv_wb[inv_names[0]]["A2"].value
    print("5 review and standalone inventory Excel downloads ok:", d.suggested_filename)

    # 5b. financials as PDF and as Excel, both with variance against the previous months
    page.click("a[data-v=financials]")
    expect(page.locator("#finRuleSum")).to_contain_text("change of")
    page.click("#v-financials .menu-b")
    with page.expect_download(timeout=60000) as di:
        page.click("#v-financials [data-pdf]")
    pdf = f"{OUT}/{di.value.suggested_filename}"
    di.value.save_as(pdf)
    assert pdf.endswith("-financials-2026-03-31.pdf"), pdf
    from pypdf import PdfReader
    text = "\n".join(pg.extract_text() for pg in PdfReader(pdf).pages)
    for want in ["Lakeside Design LLC", "Financial statements", "Contents", "Profit and Loss", "Balance Sheet", "Change vs Feb", "Variance analysis", "Key metrics", "Page 1 of"]:
        assert want in text, want
    variance=next(pg.extract_text() for pg in PdfReader(pdf).pages if pg.extract_text().startswith("Variance analysis"))
    for want in ["Compared period", "Jan 2026", "Feb 2026", "2,520.00", "+663%", "23,706.00"]:
        assert want in variance, (want,variance)
    page.click("#v-financials .menu-b")
    with page.expect_download(timeout=60000) as di:
        page.click("#v-financials [data-fin]")
    fx = f"{OUT}/{di.value.suggested_filename}"
    di.value.save_as(fx)
    import openpyxl
    wb = openpyxl.load_workbook(fx)
    assert "Variance" in wb.sheetnames, wb.sheetnames
    assert all(n in wb.sheetnames for n in inv_names)
    heads = [c.value for c in wb["Profit and Loss"][5]]
    assert "Change vs Feb 2026" in heads and "Change vs Jan 2026" in heads and "Total" in heads, heads
    print("5b financials PDF and Excel with variance ok:", wb.sheetnames)

    # 5c. statement balances on the Reconciliation tab become a finding and are saved per period
    page.click("a[data-v=recon]")
    inp = page.locator("#recon input[data-f=bal]").first
    inp.fill("1,000.00")
    inp.press("Tab")
    expect(page.locator("#recon input[data-f=unc]").first).to_be_focused()
    page.locator("#recon input[data-f=unc]").first.fill("-25.00")
    page.locator("#recon input[data-f=unc]").first.press("Tab")
    expect(page.locator("#recon")).to_contain_text("statement difference")
    expect(page.locator("#tc-recon")).to_be_visible()
    page.click("a[data-v=findings]")
    page.select_option("#fCat", "recon")
    expect(page.locator("#findings")).to_contain_text("Statement balance does not match the books")
    page.select_option("#fCat", "all")
    page.click("#saveBtn")
    expect(page.locator("#msg")).to_contain_text("Review saved", timeout=10000)
    sb = page.evaluate("""async () => (await fetch('/api/db',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'get',path:'clients/lakeside-design-llc/stmtbal/2026-03-31'})})).json()""")
    assert sb["exists"] and any(v.get("bal") == 1000 for v in sb["data"]["items"].values()), sb
    page.screenshot(path=f"{OUT}/5-recon.png", full_page=True)
    page.click("a[data-v=financials]")
    page.click("#v-financials .menu-b")
    with page.expect_download(timeout=30000) as di:
        page.click("#v-financials [data-pdf]")
    pdf_rec=f"{OUT}/reconciliation-{di.value.suggested_filename}"
    di.value.save_as(pdf_rec)
    texts=[pg.extract_text() for pg in PdfReader(pdf_rec).pages]
    recontext=next(t for t in texts if "Adjusted statement" in t.replace("\n"," "))
    for wanted in ["975.00","1,000.00","(25.00)","13,663.00","Difference","Bank and credit card reconciliation"]:
        assert wanted in recontext, (wanted,recontext)
    print("5c statement balance, finding, save and PDF adjusted amount ok")

    # 6. custom ranges: invalid ranges make no calls; valid ones reach every API exactly.
    requests = []
    page.on("request", lambda req: requests.append(parse_qs(urlparse(req.url).query)) if "/api/qbo/report?" in req.url else None)
    page.fill("#qPe", "2026-03-20")
    page.locator("#qbo details.opts").evaluate("(el) => el.open = true")
    page.select_option("#qMonths", "custom")
    page.select_option("#qGl", "custom")
    expect(page.locator("#qFinFrom")).to_be_visible()
    expect(page.locator("#qGlFrom")).to_be_visible()
    page.fill("#qFinFrom", "2026-03-25")
    page.fill("#qGlFrom", "2026-02-10")
    page.click("#qPull")
    expect(page.locator("#qMsg")).to_contain_text("cannot be after")
    assert not requests
    page.fill("#qFinFrom", "2026-03-10")
    expect(page.locator("#qRangeHint")).to_contain_text("2026-03-10 to 2026-03-20")
    page.click("#qPull")
    expect(page.locator("#qMsg")).to_contain_text("Pulled from QuickBooks", timeout=30000)
    assert "Problems" not in page.locator("#qMsg").inner_text()
    for kind in ["pl", "bs", "cf"]:
        r = next(r for r in requests if r.get("kind") == [kind])
        assert r["start"] == ["2026-03-10"] and r["end"] == ["2026-03-20"], r
    for kind in ["ar_aging", "ap_aging"]:
        assert next(r for r in requests if r.get("kind") == [kind])["asof"] == ["2026-03-20"]
    assert next(r for r in requests if r.get("kind") == ["inventory_summary"])["asof"] == ["2026-03-20"]
    ir = next(r for r in requests if r.get("kind") == ["inventory_detail"])
    assert ir["start"] == ["2026-03-01"] and ir["end"] == ["2026-03-20"]
    gl = [(r["start"][0], r["end"][0]) for r in requests if r.get("kind") == ["gl"]]
    assert gl == [("2026-02-10", "2026-02-28"), ("2026-03-01", "2026-03-20")], gl
    assert page.input_value("#pe") == "2026-03-20"
    expect(page.locator("#meta")).to_contain_text("02/15/2026 to 03/15/2026")
    page.click("a[data-v=financials]")
    expect(page.locator("#financials")).to_contain_text("Mar 2026 (10–20)")
    expect(page.locator("#financials")).to_contain_text("Rent Expense")
    expect(page.locator("#finRule")).to_contain_text("Only one month")
    page.click("#v-financials .menu-b")
    with page.expect_download(timeout=30000) as di:
        page.click("#v-financials [data-fin]")
    di.value.save_as(f"{OUT}/{di.value.suggested_filename}")
    page.click("#v-financials .menu-b")
    with page.expect_download(timeout=30000) as di:
        page.click("#v-financials [data-pdf]")
    di.value.save_as(f"{OUT}/single-month-{di.value.suggested_filename}")
    page.click("a[data-v=recon]")
    expect(page.locator("#recon")).to_contain_text("does not share reconciliation dates")
    # The fallback remains a real reconciliation summary upload, not inferred from GL.
    page.locator("#file").set_input_files({
        "name": "reconciliation-summary.csv", "mimeType": "text/csv",
        "buffer": b"Reconciliation Summary\nLakeside Design LLC\nAccount,Type,Statement ending date,Reconciled on\nChecking,Bank,2026-02-28,2026-03-05\nAmex,Credit Card,2026-03-15,2026-03-18\n",
    })
    expect(page.locator("#recon")).to_contain_text("Behind 20 days")
    expect(page.locator("#recon")).to_contain_text("Current")
    assert page.locator("#kinds li.ok").count() == kinds + 1
    expect(page.locator("#meta")).to_contain_text("02/15/2026 to 03/15/2026")
    page.screenshot(path=f"{OUT}/4-custom-reconciliation.png")
    page.locator("#qbo").screenshot(path=f"{OUT}/4-custom-range.png")
    page.select_option("#qMonths", "3")
    page.select_option("#qGl", "month")
    expect(page.locator("#qFinFrom")).to_be_hidden()
    expect(page.locator("#qGlFrom")).to_be_hidden()
    print("6 custom range, validation, exact API requests, one-month financials and download ok")

    # 7. Independent file-based periods, including report range upload guard.
    page.click("#newReview")
    expect(page.locator("#newReviewDialog")).to_be_visible()
    page.fill("#newName","Fictional Test Client")
    page.fill("#newPeriod","2026-03-31")
    page.click("#confirmNewReview")
    expect(page.locator("#uploadContext")).to_contain_text("Fictional Test Client · 2026-03-31")
    march={"name":"march.csv","mimeType":"text/csv","buffer":b"Fictional Test Client\nGeneral Ledger\nMarch 1 - March 31, 2026\nDate,Account,Amount,Name\n03/15/2026,Uncategorized Expense,345,March vendor\n"}
    april={"name":"april.csv","mimeType":"text/csv","buffer":b"Fictional Test Client\nGeneral Ledger\nApril 1 - April 30, 2026\nDate,Account,Amount,Name\n04/15/2026,Uncategorized Expense,678,April vendor\n"}
    page.locator("#file").set_input_files(march)
    expect(page.locator("#msg")).to_contain_text("Loaded General ledger")
    expect(page.locator("#meta")).to_contain_text("03/15/2026")
    expect(page.locator("#client")).to_be_disabled()
    expect(page.locator("#pe")).to_be_disabled()
    page.select_option("#fCat","all")
    page.select_option("#fSt","all")
    note=page.locator("#findings input.note").first
    note.fill("March working must remain")
    note.press("Tab")
    expect(page.locator("#saveStatus")).to_have_text("Saved to Neon",timeout=30000)
    def manual_head(period):
        return page.evaluate("""async period => {
          const name='fictional test client';let h=5381;for(const c of name)h=(h*33+c.charCodeAt(0))|0;
          const scope='manual-fictional-test-client-f'+(h>>>0).toString(36);
          const x=await (await fetch('/api/db',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'get',path:'review-workspaces/'+scope+'/periods/'+period})})).json();
          return x.data?.revision || null;
        }""",period)
    rev=manual_head("2026-03-31")
    assert rev
    page.locator("#file").set_input_files(april)
    expect(page.locator("#msg")).to_contain_text("after the current review period 2026-03-31")
    assert manual_head("2026-03-31")==rev
    expect(page.locator("#meta")).to_contain_text("1 transactions")
    assert page.input_value("#pe")=="2026-03-31"
    expect(note).to_have_value("March working must remain")
    page.screenshot(path=f"{OUT}/manual-period-rejected.png")
    page.click("#newReviewHeader")
    expect(page.locator("#newName")).to_have_value("Fictional Test Client")
    expect(page.locator("#newPeriod")).to_have_value("2026-04-30")
    page.click("#confirmNewReview")
    expect(page.locator("#uploadContext")).to_contain_text("2026-04-30")
    rev=manual_head("2026-03-31")
    page.locator("#file").set_input_files(april)
    expect(page.locator("#msg")).to_contain_text("Loaded General ledger")
    expect(page.locator("#meta")).to_contain_text("04/15/2026")
    expect(page.locator("#meta")).to_contain_text("1 transactions")
    expect(page.locator("#findings input.note").first).not_to_have_value("March working must remain")
    expect(page.locator("#saveStatus")).to_have_text("Saved to Neon",timeout=30000)
    page.click("#newReview")
    page.fill("#newPeriod","2026-03-31")
    page.click("#confirmNewReview")
    expect(page.locator("#newReviewError")).to_contain_text("A saved review exists")
    page.click("#cancelNewReview")
    page.fill("#manualName","Fictional Test Client")
    page.fill("#manualPeriod","2026-03-31")
    page.click("#manualOpen")
    expect(page.locator("#msg")).to_contain_text("Saved review opened")
    expect(page.locator("#findings input.note").first).to_have_value("March working must remain")
    assert manual_head("2026-03-31")==rev
    expect(page.locator("#meta")).to_contain_text("1 transactions")
    expect(page.locator("#meta")).to_contain_text("03/15/2026")
    print("7 March and April isolation, duplicate target rejection and saved notes verified")

    # 8. sign out locks the API
    page.click("#qLogout")
    expect(page.locator("#gate")).to_be_visible()
    r = page.evaluate("fetch('/api/qbo/companies').then(r=>r.status)")
    assert r == 401, r
    print("7 sign-out ok")

    stats = json.loads(urllib.request.urlopen(BASE + "/__stats").read())
    print("mock intuit stats:", stats)
    real_errors = [e for e in errors if "fonts.g" not in e and "cdnjs" not in e and "ERR_" not in e and "401" not in e]
    print("console errors:", real_errors)
    b.close()
