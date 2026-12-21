// Zero-dependency CSV export for the tax report (/investments/tax).
// Pure string building lives in buildTaxReportCsv; downloadTextFile is the
// only DOM-touching piece (Blob + temporary <a download>). No new packages.

import type { TaxReport } from '@/lib/investments/taxEngine';

/** Minor paise → rupee string with 2 decimals (never use parseFloat upstream). */
function rupees(minor: number): string {
  return (minor / 100).toFixed(2);
}

/** RFC-4180-style cell quoting: wrap in quotes when needed, double inner quotes. */
function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function row(cells: (string | number)[]): string {
  return cells.map(csvCell).join(',');
}

/**
 * Build the full CSV for one TaxReport (already FY- and owner-scoped by the
 * caller): Per-Owner Summary + Family Total, Harvest Plan lots, and Realized
 * Gains including the advanceTaxBucket column.
 */
export function buildTaxReportCsv(report: TaxReport): string {
  const lines: string[] = [];

  lines.push(row([`Tax report ${report.fyLabel}`, `ref date ${report.refDate}`]));
  lines.push('');

  // Section 1: per-owner summary + family total.
  lines.push(row(['Per-Owner Summary']));
  lines.push(
    row([
      'Owner',
      'Realized LTCG (INR)',
      'Realized STCG (INR)',
      'Non-Equity gains (INR)',
      'LTCG exemption used (INR)',
      'LTCG headroom left (INR)',
      'Est. tax base (INR)',
      'Est. tax incl cess (INR)',
      'Carry-forward STCL (INR)',
      'Carry-forward LTCL (INR)',
    ]),
  );
  for (const o of report.owners) {
    lines.push(
      row([
        o.portfolio_owner,
        rupees(o.realizedEquityLtcgMinor),
        rupees(o.realizedEquityStcgMinor),
        rupees(o.realizedNonEquityMinor),
        rupees(o.ltcgExemptionUsedMinor),
        rupees(o.ltcgHeadroomMinor),
        rupees(o.estimatedTaxBaseMinor),
        rupees(o.estimatedTaxWithCessMinor),
        rupees(o.carryForwardStclMinor),
        rupees(o.carryForwardLtclMinor),
      ]),
    );
  }
  const f = report.familyTotals;
  lines.push(
    row([
      'Family Total',
      rupees(f.realizedEquityLtcgMinor),
      rupees(f.realizedEquityStcgMinor),
      rupees(f.realizedNonEquityMinor),
      '',
      rupees(f.totalLtcgHeadroomMinor),
      rupees(f.estimatedTaxBaseMinor),
      rupees(f.estimatedTaxWithCessMinor),
      rupees(f.carryForwardStclMinor),
      rupees(f.carryForwardLtclMinor),
    ]),
  );
  lines.push('');

  // Section 2: harvest plan lots.
  lines.push(row(['Harvest Plan Lots']));
  lines.push(
    row([
      'Owner',
      'Security',
      'Buy date',
      'Eligible units',
      'Suggested sell qty',
      'Est. sale value (INR)',
      'Est. booked LTCG (INR)',
      'Est. friction (INR)',
      'Est. tax saved incl cess (INR)',
      'Net benefit (INR)',
      'Exit load warning',
    ]),
  );
  for (const h of report.harvestCandidates) {
    lines.push(
      row([
        h.portfolio_owner,
        h.name,
        h.buyDate,
        h.eligibleUnits,
        h.suggestedSellUnits,
        rupees(h.estProceedsMinor),
        rupees(h.estBookedGainMinor),
        rupees(h.estFrictionMinor),
        rupees(h.estTaxSavedWithCessMinor),
        rupees(h.netBenefitMinor),
        h.exitLoadWarning ?? '',
      ]),
    );
  }
  lines.push('');

  // Section 3: realized gains with advanceTaxBucket.
  lines.push(row(['Realized Gains']));
  lines.push(
    row([
      'Owner',
      'Security',
      'Sell date',
      'Buy date',
      'Qty',
      'Buy cost (INR)',
      'Sale value (INR)',
      'Gain / loss (INR)',
      'Bucket',
      'Advance tax bucket',
    ]),
  );
  for (const r of report.realizedRows) {
    lines.push(
      row([
        r.portfolio_owner,
        r.name,
        r.sellDate,
        r.buyDate,
        r.units,
        rupees(r.buyCostMinor),
        rupees(r.sellValueMinor),
        rupees(r.gainMinor),
        r.bucket,
        r.advanceTaxBucket,
      ]),
    );
  }

  return lines.join('\r\n');
}

/** Blob download via a temporary <a download> — client-only, no dependencies. */
export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([`\uFEFF${content}`], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}