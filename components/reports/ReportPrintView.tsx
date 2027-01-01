/**
 * ReportPrintView (Phase E2) — dedicated light-mode, A4-friendly print
 * rendering of the Reports page, shown ONLY when printing (`hidden print:block`).
 *
 * The on-screen Reports UI and the app chrome carry `print:hidden`, so this
 * component is the only thing that reaches the PDF: no dark backgrounds, no
 * navigation. Every figure comes from the same ReportModel the Excel export
 * uses, so the PDF reconciles with the Excel workbook and the on-screen cards
 * by construction. Money renders as whole rupees (`formatINRWhole`, ₹1,38,302
 * style); a missing previous period renders blank, never zero (owner decision 5).
 */

import { buildReportHighlights } from '@/lib/reports/reportHighlights';
import type { ReportModel } from '@/lib/reports/buildReport';
import { formatINRWhole } from '@/lib/money';

/** Whole-rupee text with a house-style sign: `+₹1,234` / `−₹1,234`. */
function signedWhole(minor: number): string {
  if (minor === 0) return formatINRWhole(0);
  return `${minor > 0 ? '+' : '−'}${formatINRWhole(Math.abs(minor))}`;
}

/** Pretty account subtype labels for the print table (`credit_card` → `Credit card`). */
const SUBTYPE_LABELS: Record<string, string> = {
  bank: 'Bank', cash: 'Cash', wallet: 'Wallet', investment: 'Investment',
  fd: 'FD', system: 'System', credit_card: 'Credit card', loan: 'Loan', other: 'Other',
};
function subtypeLabel(subtype: string): string {
  return SUBTYPE_LABELS[subtype] ?? subtype;
}

/**
 * Share bar as an inline SVG (light track + filled progress rect) — NOT a CSS
 * background div — so bars ALWAYS print, even with Edge's "Background
 * graphics" option unchecked. Explicit hex fills (rose-400 #fb7185 on the
 * slate-100 #f1f5f9 track); no CSS variables involved.
 */
function ShareBar({ pct }: { pct: number }) {
  const w = Math.min(100, Math.max(0, pct));
  return (
    <svg width="100%" height="8" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true" className="block">
      <rect x="0" y="0" width="100" height="8" rx="1.5" fill="#f1f5f9" />
      <rect x="0" y="0" width={w} height="8" rx="1.5" fill="#fb7185" />
    </svg>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-1.5 text-[13px] font-bold uppercase tracking-wide text-slate-700">{children}</h2>
  );
}

const TH = 'border-b border-slate-400 py-1 text-left text-[10px] font-semibold uppercase tracking-wide text-slate-500';
const TD = 'border-b border-slate-200 py-1 align-top';
const NUM = 'border-b border-slate-200 py-1 text-right tabular-nums';

export default function ReportPrintView({ model }: { model: ReportModel }) {
  const { summary, prevSummary, analytics, transactions, accountBalances } = model;
  const income = summary.income_minor;
  const expense = summary.expense_minor;
  const net = income - expense;
  const rate = income > 0 ? Math.round((net / income) * 1000) / 10 : null;
  // Owner decision 5: no previous data (or a failed call) = BLANK cells, never zero.
  const hasPrev = prevSummary != null && (prevSummary.income_minor !== 0 || prevSummary.expense_minor !== 0);
  const prev = hasPrev ? prevSummary! : null;
  const prevNet = prev ? prev.income_minor - prev.expense_minor : null;
  const prevRate = prev && prev.income_minor > 0 ? Math.round(((prevNet ?? 0) / prev.income_minor) * 1000) / 10 : null;

  const highlights = buildReportHighlights(model);

  // Top 10 payees by expense, aggregated from the same transactions the Excel
  // export lists (transfers never count).
  const payeeAgg = new Map<string, { minor: number; count: number }>();
  for (const t of transactions) {
    if (t.isTransfer || t.expenseMinor == null || t.expenseMinor <= 0) continue;
    const key = t.payee || t.narration || 'Unknown payee';
    const rec = payeeAgg.get(key) ?? { minor: 0, count: 0 };
    rec.minor += t.expenseMinor;
    rec.count += 1;
    payeeAgg.set(key, rec);
  }
  const topPayees = [...payeeAgg.entries()]
    .map(([payee, v]) => ({ payee, ...v }))
    .sort((a, b) => b.minor - a.minor)
    .slice(0, 10);

  const topExpenses = transactions
    .filter(t => !t.isTransfer && t.expenseMinor != null && t.expenseMinor > 0)
    .sort((a, b) => (b.expenseMinor ?? 0) - (a.expenseMinor ?? 0))
    .slice(0, 10);

  const prevByCat = model.prevExpenseByCategory;
  const prevFor = (name: string): number | null => (prevByCat ? prevByCat[name] ?? null : null);

  const catName = (c: { category_id: number; name: string }) =>
    c.category_id === -1 ? 'Uncategorised' : c.name;

  // Vs-prev reconciliation: current categories PLUS any category that had
  // spend only in the previous period (current = 0), so the Vs-prev column
  // sums exactly to the total difference. prevExpenseByCategory comes from
  // the prev `dashboard_summary` call, which already applied the active
  // category filter (same RPC args) — filtered exports stay pruned. Both RPCs
  // name NULL-leg rows 'Uncategorised' (database_schema.sql cats/ecats CTEs),
  // so the name-keyed merge matches.
  type CatRow = { key: string; name: string; current: number; prev: number | null };
  const catRows: CatRow[] = (analytics.expenses_by_category ?? []).map(c => ({
    key: `c:${c.category_id}`,
    name: catName(c),
    current: c.amount_minor,
    prev: prevFor(catName(c)),
  }));
  if (prevByCat) {
    const currentNames = new Set(catRows.map(r => r.name));
    for (const [name, pv] of Object.entries(prevByCat)) {
      if (pv !== 0 && !currentNames.has(name)) {
        catRows.push({ key: `p:${name}`, name, current: 0, prev: pv });
      }
    }
  }

  const totals = accountBalances.reduce(
    (s, b) => ({
      opening: s.opening + b.openingMinor,
      change: s.change + b.changeMinor,
      closing: s.closing + b.closingMinor,
    }),
    { opening: 0, change: 0, closing: 0 },
  );

  return (
    <div className="hidden print:block bg-white text-[11px] leading-snug text-slate-900">
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="break-inside-avoid mb-4 border-b-2 border-slate-800 pb-2">
        <h1 className="text-xl font-bold">My Finance — Money Report</h1>
        <div className="mt-1 grid grid-cols-2 gap-x-6 text-[10px] text-slate-600">
          <p>Period: <span className="font-medium text-slate-800">{model.periodText}</span></p>
          <p>Generated: <span className="font-medium text-slate-800 tabular-nums">{model.today}</span></p>
          {model.prevSpan ? (
            <p>Compared with <span className="font-medium text-slate-800 tabular-nums">{model.prevSpan.from} to {model.prevSpan.to}</span></p>
          ) : null}
          <p>Accounts: <span className="font-medium text-slate-800">{model.accountFilterNames.length ? model.accountFilterNames.join(', ') : 'All accounts'}</span></p>
          <p>Categories: <span className="font-medium text-slate-800">{model.categoryFilterNames.length ? model.categoryFilterNames.join(', ') : 'All categories'}</span></p>
        </div>
      </div>

      {/* ── KPI strip ──────────────────────────────────────────────────── */}
      <div className="mb-4 grid break-inside-avoid grid-cols-4 gap-3">
        {([
          { label: 'Income', value: formatINRWhole(income), prev: prev ? signedWhole(income - prev.income_minor) : '' },
          { label: 'Expenses', value: formatINRWhole(expense), prev: prev ? signedWhole(expense - prev.expense_minor) : '' },
          { label: 'Net Cash Flow', value: formatINRWhole(net), prev: prevNet != null ? signedWhole(net - prevNet) : '' },
          {
            label: 'Savings Rate',
            value: rate != null ? `${rate}%` : '—',
            prev: prevRate != null && rate != null ? `${rate - prevRate >= 0 ? '+' : '−'}${Math.abs(Math.round((rate - prevRate) * 10) / 10)} pts` : '',
          },
        ]).map(k => (
          <div key={k.label} className="rounded-md border border-slate-300 bg-slate-50 px-3 py-2">
            <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-500">{k.label}</p>
            <p className="text-base font-bold tabular-nums">{k.value}</p>
            <p className="h-3 text-[9px] tabular-nums text-slate-500">{k.prev ? `vs prev: ${k.prev}` : ''}</p>
          </div>
        ))}
      </div>

      {/* ── Highlights ─────────────────────────────────────────────────── */}
      {highlights.length ? (
        <div className="mb-4 break-inside-avoid rounded-md border border-slate-300 bg-slate-50 px-3 py-2">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Highlights</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {highlights.map((h, i) => <li key={i}>{h}</li>)}
          </ul>
        </div>
      ) : null}

      {/* ── Spending by category ───────────────────────────────────────── */}
      <div className="mb-4 break-inside-avoid">
        <SectionTitle>Spending by Category</SectionTitle>
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={TH}>Category</th>
              <th className={`${TH} w-1/4`}>Share</th>
              <th className={`${TH} text-right`}>Amount (₹)</th>
              <th className={`${TH} text-right`}>%</th>
              <th className={`${TH} text-right`}>vs Prev Period (₹)</th>
            </tr>
          </thead>
          <tbody>
            {catRows.map(r => {
              const share = r.current > 0 && expense > 0 ? Math.round((r.current / expense) * 1000) / 10 : null;
              const isNew = (r.prev == null || r.prev === 0) && r.current > 0;
              return (
                <tr key={r.key} className="break-inside-avoid">
                  <td className={TD}>{r.name}</td>
                  <td className={`${TD} pr-3`}><ShareBar pct={share ?? 0} /></td>
                  <td className={NUM}>{formatINRWhole(r.current)}</td>
                  <td className={NUM}>{share != null ? `${share}%` : '—'}</td>
                  <td className={NUM}>{isNew ? 'new' : r.prev != null ? signedWhole(r.current - r.prev) : ''}</td>
                </tr>
              );
            })}
            <tr className="break-inside-avoid font-bold">
              <td className="border-t border-slate-400 py-1">Total</td>
              <td className="py-1" />
              <td className="border-t border-slate-400 py-1 text-right tabular-nums">{formatINRWhole(expense)}</td>
              <td className="border-t border-slate-400 py-1 text-right tabular-nums">100%</td>
              <td className="border-t border-slate-400 py-1 text-right tabular-nums">
                {prev ? signedWhole(expense - prev.expense_minor) : ''}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* ── Income by category ─────────────────────────────────────────── */}
      <div className="mb-4 break-inside-avoid">
        <SectionTitle>Income by Category</SectionTitle>
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={TH}>Category</th>
              <th className={`${TH} text-right`}>Amount (₹)</th>
              <th className={`${TH} text-right`}>%</th>
            </tr>
          </thead>
          <tbody>
            {(analytics.income_by_category ?? []).map(c => {
              const share = income > 0 ? Math.round((c.amount_minor / income) * 1000) / 10 : null;
              return (
                <tr key={c.category_id} className="break-inside-avoid">
                  <td className={TD}>{catName(c)}</td>
                  <td className={NUM}>{formatINRWhole(c.amount_minor)}</td>
                  <td className={NUM}>{share != null ? `${share}%` : '—'}</td>
                </tr>
              );
            })}
            <tr className="break-inside-avoid font-bold">
              <td className="border-t border-slate-400 py-1">Total</td>
              <td className="border-t border-slate-400 py-1 text-right tabular-nums">{formatINRWhole(income)}</td>
              <td className="border-t border-slate-400 py-1 text-right tabular-nums">100%</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* ── Top payees + largest expenses (two columns) ────────────────── */}
      <div className="mb-4 grid break-inside-avoid grid-cols-2 gap-5">
        <div>
          <SectionTitle>Top 10 Payees (Expenses)</SectionTitle>
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={TH}>Payee</th>
                <th className={`${TH} text-right`}>Txns</th>
                <th className={`${TH} text-right`}>Amount (₹)</th>
              </tr>
            </thead>
            <tbody>
              {topPayees.map(p => (
                <tr key={p.payee} className="break-inside-avoid">
                  <td className={TD}>{p.payee}</td>
                  <td className={NUM}>{p.count}</td>
                  <td className={NUM}>{formatINRWhole(p.minor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <SectionTitle>Top 10 Largest Expenses</SectionTitle>
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={TH}>Date</th>
                <th className={TH}>Payee</th>
                <th className={TH}>Category</th>
                <th className={`${TH} text-right`}>Amount (₹)</th>
              </tr>
            </thead>
            <tbody>
              {topExpenses.map(t => (
                <tr key={t.id} className="break-inside-avoid">
                  <td className={`${TD} whitespace-nowrap tabular-nums`}>{t.txnDate}</td>
                  <td className={TD}>{t.payee || t.narration || '—'}</td>
                  <td className={TD}>{t.category}</td>
                  <td className={NUM}>{formatINRWhole(t.expenseMinor ?? 0)}</td>
                </tr>
              ))}
            </tbody>
        </table>
        </div>
      </div>

      {/* ── Account balances ───────────────────────────────────────────── */}
      <div className="break-inside-avoid">
        <SectionTitle>Account Balances</SectionTitle>
        <div className="mb-1.5 text-[9px] text-slate-600">
          <p>
            {model.span
              ? `Opening = non-voided postings before ${model.span.from} (+ opening entries within the period); Closing = all postings up to ${model.span.to}.`
              : 'All time: Opening = opening entries; Closing = current balance (all non-voided postings).'}
          </p>
          {model.nonContiguous ? (
            <p>Note: the selection is not contiguous — balances span the first start to the last end of the selection.</p>
          ) : null}
          {model.categoryFilterActive ? (
            <p>Note: the category filter does not apply to balances.</p>
          ) : null}
          <p>Note: liability accounts are stored negative (credit-card debt shows as a negative balance).</p>
        </div>
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={TH}>Account</th>
              <th className={TH}>Subtype</th>
              <th className={`${TH} text-right`}>Opening (₹)</th>
              <th className={`${TH} text-right`}>Change (₹)</th>
              <th className={`${TH} text-right`}>Closing (₹)</th>
            </tr>
          </thead>
          <tbody>
            {accountBalances.map(b => (
              <tr key={b.accountId} className="break-inside-avoid">
                <td className={TD}>{b.name}</td>
                <td className={TD}>{subtypeLabel(b.subtype)}</td>
                <td className={NUM}>{formatINRWhole(b.openingMinor)}</td>
                <td className={NUM}>{signedWhole(b.changeMinor)}</td>
                <td className={NUM}>{formatINRWhole(b.closingMinor)}</td>
              </tr>
            ))}
            <tr className="break-inside-avoid font-bold">
              <td className="border-t border-slate-400 py-1">Total</td>
              <td className="py-1" />
              <td className="border-t border-slate-400 py-1 text-right tabular-nums">{formatINRWhole(totals.opening)}</td>
              <td className="border-t border-slate-400 py-1 text-right tabular-nums">{signedWhole(totals.change)}</td>
              <td className="border-t border-slate-400 py-1 text-right tabular-nums">{formatINRWhole(totals.closing)}</td>
            </tr>
          </tbody>
        </table>
        <p className="mt-2 text-[9px] text-slate-500">
          Transfers (listed, never counted as income or expense): {model.transferCount} · Transactions listed: {transactions.length}
        </p>
      </div>
    </div>
  );
}
