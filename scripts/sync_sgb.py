"""Sync the SGB Jan-2029 IX (SGBJAN29IX) quote from NSE into investment_holdings.

Row targeted: id=78, symbol SGBJAN29IX, instrument_key 'IN0020200377'.

The NSE quote page blocks plain HTTP clients, so the script drives a real
Chrome over the DevTools protocol (CDP). Launch Chrome with a debug port
first (profile with any prior NSE visit works):

    google-chrome --remote-debugging-port=9222
    # macOS:
    # open -a "Google Chrome" --args --remote-debugging-port=9222

Credentials come from .env.local (loaded automatically):
    NEXT_PUBLIC_SUPABASE_URL=...
    SUPABASE_SERVICE_ROLE_KEY=...

Dry-run by default; pass --apply to write to Supabase:

    ~/projects/portfolio-rebalancer/backend/.venv/bin/python scripts/sync_sgb.py --apply
"""

import argparse
import os
import re
from datetime import datetime

import requests
from dotenv import load_dotenv
from playwright.sync_api import sync_playwright

load_dotenv(".env.local")
load_dotenv()

CDP_URL = os.getenv("CHROME_CDP_URL", "http://127.0.0.1:9222")
SUPABASE_URL = os.environ["NEXT_PUBLIC_SUPABASE_URL"].rstrip("/")
SUPABASE_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]

SGB_ROW = {"id": 78, "symbol": "SGBJAN29IX", "instrument_key": "IN0020200377"}


def sb_headers():
    return {
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
        "Content-Type": "application/json",
        "Prefer": "return=representation",
    }


def get_holding(row_id: int) -> dict:
    r = requests.get(
        f"{SUPABASE_URL}/rest/v1/investment_holdings",
        headers=sb_headers(),
        params={"id": f"eq.{row_id}", "select": "id,name,units,price_minor,prev_close_minor,price_as_of"},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()[0]


def patch_holding(row_id: int, payload: dict, apply: bool):
    if not apply:
        print(f"  [DRY-RUN] PATCH id={row_id} -> {payload}")
        return
    r = requests.patch(
        f"{SUPABASE_URL}/rest/v1/investment_holdings",
        headers=sb_headers(),
        params={"id": f"eq.{row_id}"},
        json=payload,
        timeout=15,
    )
    r.raise_for_status()
    print(f"  [UPDATED] id={row_id} -> {payload}")


def fetch_sgb_from_nse(browser) -> dict:
    context = browser.contexts[0]
    page = context.new_page()
    sym = SGB_ROW["symbol"]
    try:
        page.goto(
            f"https://www.nseindia.com/get-quotes/equity?symbol={sym}",
            wait_until="domcontentloaded",
            timeout=30000,
        )
        # Wait until the rendered LTP appears on the page
        page.wait_for_function(
            """() => {
                const el = document.querySelector('#quoteLtp, [id*="Ltp"], [class*="ltp"]');
                if (el && /[\\d,]+\\.\\d{2}/.test(el.innerText)) return true;
                return /Prev\\.\\s*Close/i.test(document.body.innerText) && /As on\\s+\\d{2}-[A-Za-z]{3}-\\d{4}/i.test(document.body.innerText);
            }""",
            timeout=25000,
        )
        page.wait_for_timeout(1000)

        text = page.evaluate("() => document.body.innerText")
        ltp_dom = page.evaluate("() => document.querySelector('#quoteLtp')?.innerText?.trim() || ''")

        def parse_num(s: str) -> float:
            return float(s.replace(",", "").strip())

        # 1. LTP: prefer #quoteLtp, fallback to regex near Prev. Close / Close
        if ltp_dom and re.search(r"\d", ltp_dom):
            last_price = parse_num(re.search(r"[\d,]+\.\d+", ltp_dom).group(0))
        else:
            m = re.search(r"(?:LTP|Last\s*Price|Close)[^\d]*([\d,]+\.\d{2})", text, re.I)
            if not m:
                raise RuntimeError("Could not find LTP in NSE page text")
            last_price = parse_num(m.group(1))

        # 2. Prev Close
        m_prev = re.search(r"Prev\.?\s*Close[^\d]*([\d,]+\.\d{2})", text, re.I)
        if not m_prev:
            raise RuntimeError("Could not find Prev. Close in NSE page text")
        prev_close = parse_num(m_prev.group(1))

        # 3. Date ("As on 24-Dec-2026 ...")
        m_dt = re.search(r"As on\s+(\d{2}-[A-Za-z]{3}-\d{4})", text, re.I)
        if not m_dt:
            raise RuntimeError("Could not find 'As on' date in NSE page text")
        as_of = datetime.strptime(m_dt.group(1), "%d-%b-%Y").strftime("%Y-%m-%d")

        return {
            "price_minor": round(last_price * 100),
            "prev_close_minor": round(prev_close * 100),
            "price_as_of": as_of,
            "price_source": "vr_snapshot",
        }
    finally:
        page.close()


def main():
    parser = argparse.ArgumentParser(description="Sync SGBJAN29IX quote from NSE into Supabase")
    parser.add_argument("--apply", action="store_true", help="Write updates to Supabase (default: dry-run)")
    args = parser.parse_args()

    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)

        print("Fetching SGBJAN29IX from NSE...")
        sgb_patch = fetch_sgb_from_nse(browser)
        current = get_holding(SGB_ROW["id"])
        print(f"Current SGB: price={current['price_minor']} prev={current['prev_close_minor']} date={current['price_as_of']}")
        patch_holding(SGB_ROW["id"], sgb_patch, args.apply)


if __name__ == "__main__":
    main()
