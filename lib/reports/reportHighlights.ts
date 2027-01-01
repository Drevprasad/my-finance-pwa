/**
 * Plain-language print highlights for the PDF report (Phase E2).
 *
 * Pure — derives at most 3 concise INR bullets from an already-built
 * ReportModel. No fetching, no SQL. Mirrors the Excel workbook's rules:
 * transfers never count as income or expense; a missing previous period
 * (or a failed prev call) means NO comparison is mentioned, never zero.
 */

import type { ReportModel } from '@/lib/reports/buildReport';
import { formatINRWhole } from '@/lib/money';

/** Share of `whole` in percent, 1dp; null when the denominator is not positive. */
function sharePct(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

/** Signed whole-rupee text: `+₹1,234` / `−₹1,234` (U+2212, house style). */
function signedWhole(minor: number): string {
  if (minor === 0) return formatINRWhole(0);
  return `${minor > 0 ? '+' : '−'}${formatINRWhole(Math.abs(minor))}`;
}

export function buildReportHighlights(model: ReportModel): string[] {
  const out: string[] = [];
  const { summary, prevSummary, analytics, transactions } = model;

  // 1. Net cash flow & savings rate (with prev-period comparison, or deficit note).
  const income = summary.income_minor;
  const expense = summary.expense_minor;
  const net = income - expense;
  const rate = sharePct(net, income);
  const hasPrev = prevSummary != null && (prevSummary.income_minor !== 0 || prevSummary.expense_minor !== 0);

  if (net < 0) {
    const deficit = formatINRWhole(-net);
    const prevNet = hasPrev ? prevSummary!.income_minor - prevSummary!.expense_minor : null;
    out.push(prevNet != null && prevNet < 0
      ? `Spending exceeded income by ${deficit} (previous period deficit: ${formatINRWhole(-prevNet)}).`
      : `Spending exceeded income by ${deficit} this period.`);
  } else if (hasPrev) {
    const prevNet = prevSummary!.income_minor - prevSummary!.expense_minor;
    const prevRate = sharePct(prevNet, prevSummary!.income_minor);
    const rateTxt = rate != null ? `savings rate ${rate}%` : 'no income to measure a savings rate';
    if (prevRate != null && rate != null) {
      const delta = Math.round((rate - prevRate) * 10) / 10;
      out.push(`Net cash flow ${formatINRWhole(net)} — ${rateTxt}, ${delta >= 0 ? 'up' : 'down'} ${Math.abs(delta)} pts vs the previous period.`);
    } else {
      out.push(`Net cash flow ${formatINRWhole(net)} — ${rateTxt} (previous period net ${signedWhole(prevNet)}).`);
    }
  } else {
    out.push(`Net cash flow ${formatINRWhole(net)}${rate != null ? ` — savings rate ${rate}%` : ''}.`);
  }

  // 2. Top spending category + uncategorised note.
  const cats = analytics.expenses_by_category ?? [];
  const top = cats[0];
  if (top && top.amount_minor > 0) {
    const pct = sharePct(top.amount_minor, expense);
    const uncat = cats.find(c => c.category_id === -1 || c.name === 'Uncategorised');
    out.push(`Top spending: ${top.name} at ${formatINRWhole(top.amount_minor)}${pct != null ? `, ${pct}% of expenses` : ''}${uncat && uncat.amount_minor > 0 ? ` — note ${formatINRWhole(uncat.amount_minor)} is uncategorised.` : '.'}`);
  }

  // 3. Largest single non-transfer expense (transfers never count).
  let biggest: { date: string; payee: string; category: string; minor: number } | null = null;
  for (const t of transactions) {
    if (t.isTransfer || t.expenseMinor == null || t.expenseMinor <= 0) continue;
    if (!biggest || t.expenseMinor > biggest.minor) {
      biggest = {
        date: t.txnDate,
        payee: t.payee || t.narration || 'Unknown payee',
        category: t.category,
        minor: t.expenseMinor,
      };
    }
  }
  if (biggest) {
    out.push(`Largest single expense: ${formatINRWhole(biggest.minor)} to ${biggest.payee} on ${biggest.date} (${biggest.category}).`);
  }

  return out.slice(0, 3);
}
