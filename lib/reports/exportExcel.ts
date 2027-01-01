/**
 * Reports Excel export — workbook builder (Phase E1).
 *
 * Pure presentation over the ReportModel from lib/reports/buildReport.ts:
 *  - sheets: Summary, Categories, Category x Month, Transactions, Accounts;
 *  - amounts as NUMBERS in rupees (minor / MINOR_PER_RUPEE);
 *  - dates as REAL date cells (local-midnight Dates + dateNF 'yyyy-mm-dd';
 *    month headers get z 'yyyy-mm');
 *  - sensible column widths via !cols.
 *
 * The xlsx package (package.json, SheetJS 0.20.3) is imported dynamically —
 * same pattern as components/investments/HoldingsUpload.tsx — so SheetJS stays
 * out of the Reports chunk until the owner clicks Export. No new packages.
 */

import { MINOR_PER_RUPEE } from '@/lib/money';
import type { ReportModel } from './buildReport';

type XlsxModule = typeof import('xlsx');
type Row = (string | number | Date | undefined)[];

/** minor paise → rupees as a number (never parseFloat upstream — lib/money.ts). */
function rupees(minor: number): number {
  return minor / MINOR_PER_RUPEE;
}

/** 'YYYY-MM-DD' → local-midnight Date (house parseIso pattern, lib/creditCard.ts). */
function isoToDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** File name (owner decision 6): money-report_<from>_<to>.xlsx. */
export function reportFileName(model: ReportModel): string {
  return model.span
    ? `money-report_${model.span.from}_${model.span.to}.xlsx`
    : 'money-report_all.xlsx';
}

function makeSheet(XLSX: XlsxModule, aoa: Row[], widths: number[]) {
  const ws = XLSX.utils.aoa_to_sheet(aoa, { dateNF: 'yyyy-mm-dd' });
  ws['!cols'] = widths.map(w => ({ wch: w }));
  return ws;
}

function summarySheet(XLSX: XlsxModule, model: ReportModel) {
  const income = model.summary.income_minor;
  const expense = model.summary.expense_minor;
  const net = income - expense;
  // Owner decision 5: no previous data (or a failed call) = BLANK cells, never zero.
  const prev = model.prevSummary;
  const hasPrev = prev != null && (prev.income_minor !== 0 || prev.expense_minor !== 0);
  const prevNet = prev ? prev.income_minor - prev.expense_minor : null;
  // Savings rates as REAL ratios (Excel number format '0.0%' — same 47.5%
  // rendering as the PDF). Blank when income/denominator is 0 or no prev period.
  const rate = income > 0 ? net / income : null;
  const prevRate = hasPrev && prev!.income_minor > 0 && prevNet != null
    ? prevNet / prev!.income_minor
    : null;
  const aoa: Row[] = [
    ['My Finance — Money Report'],
    ['Period', model.periodText],
    ...(model.prevSpan
      ? [['Compared with', `${model.prevSpan.from} to ${model.prevSpan.to}`] as Row]
      : []),
    ['Accounts', model.accountFilterNames.length ? model.accountFilterNames.join(', ') : 'All accounts'],
    ['Categories', model.categoryFilterNames.length ? model.categoryFilterNames.join(', ') : 'All categories'],
    ['Generated', isoToDate(model.today)],
    [],
    ['Metric', 'Amount (₹)', 'Previous period (₹)'],
    ['Income', rupees(income), hasPrev ? rupees(prev!.income_minor) : ''],
    ['Expenses', rupees(expense), hasPrev ? rupees(prev!.expense_minor) : ''],
    ['Net cash flow', rupees(net), hasPrev ? rupees(prevNet ?? 0) : ''],
    ['Savings rate', '', ''],
    [],
    ['Transactions listed', model.transactions.length],
    ['Transfers (listed, never counted as income or expense)', model.transferCount],
  ];
  const ws = makeSheet(XLSX, aoa, [46, 16, 22]);
  // Overwrite the Savings-rate placeholders with numeric ratio cells so Excel
  // formats them as 47.5% (text '%'-strings would not be numbers).
  const rateRow = aoa.findIndex(row => row[0] === 'Savings rate');
  if (rateRow >= 0) {
    for (const [c, v] of [[1, rate], [2, prevRate]] as const) {
      if (v != null) ws[XLSX.utils.encode_cell({ r: rateRow, c })] = { t: 'n', v, z: '0.0%' };
    }
  }
  return ws;
}

function categoriesSheet(XLSX: XlsxModule, model: ReportModel) {
  const a = model.analytics;
  // Owner decision 3: with a category filter the analytics call is already
  // pruned to the selected categories, so these rows reconcile with the cards.
  const aoa: Row[] = [
    ['Spending by category (expenses)'],
    [],
    ['Category', 'Amount (₹)'],
    ...a.expenses_by_category.map(c => [c.name, rupees(c.amount_minor)] as Row),
    ['Total', rupees(a.expense_minor)],
    [],
    ['Income by category'],
    [],
    ['Category', 'Amount (₹)'],
    ...a.income_by_category.map(c => [c.name, rupees(c.amount_minor)] as Row),
    ['Total', rupees(a.income_minor)],
    [],
    ['Top payees (expenses)'],
    [],
    ['Payee', 'Amount (₹)', 'Transactions'],
    ...a.top_payees.map(p => [p.payee, rupees(p.amount_minor), p.txn_count] as Row),
  ];
  return makeSheet(XLSX, aoa, [32, 16, 14]);
}

function catMonthSheet(XLSX: XlsxModule, model: ReportModel) {
  const { months, rows } = model.catMonth;
  const aoa: Row[] = [
    ['Expense by category × month (₹)'],
    [],
    ['Category', ...months.map(m => isoToDate(`${m}-01`)), 'Total (₹)'],
    ...rows.map(r => [
      r.name,
      ...months.map(m => (r.byMonth[m] != null ? rupees(r.byMonth[m]) : undefined)),
      rupees(r.totalMinor),
    ] as Row),
    [
      'Total',
      ...months.map(m => rupees(rows.reduce((s, r) => s + (r.byMonth[m] ?? 0), 0))),
      rupees(rows.reduce((s, r) => s + r.totalMinor, 0)),
    ],
  ];
  const ws = makeSheet(XLSX, aoa, [28, ...months.map(() => 12), 14]);
  // Month headers are real dates but should read as 'yyyy-mm', not 'yyyy-mm-dd'.
  months.forEach((_, i) => {
    const cell = ws[XLSX.utils.encode_col(1 + i) + '3'];
    if (cell) cell.z = 'yyyy-mm';
  });
  return ws;
}

function transactionsSheet(XLSX: XlsxModule, model: ReportModel) {
  // Owner decision 2 columns. Income/Expense carry dashboard_summary's pruning
  // rule and sign (refunds stay negative); blank for transfers and zeros.
  const aoa: Row[] = [
    ['Date', 'Payee', 'Narration', 'Category', 'Type', 'From account', 'To account',
      'Amount (₹)', 'Income (₹)', 'Expense (₹)', 'Notes'],
    ...model.transactions.map(t => [
      isoToDate(t.txnDate),
      t.payee,
      t.narration,
      t.category,
      t.kind,
      t.fromAccount ?? '',
      t.toAccount ?? '',
      t.amountMinor != null ? rupees(t.amountMinor) : undefined,
      t.incomeMinor != null ? rupees(t.incomeMinor) : undefined,
      t.expenseMinor != null ? rupees(t.expenseMinor) : undefined,
      t.notes,
    ] as Row),
  ];
  return makeSheet(XLSX, aoa, [12, 26, 34, 18, 10, 22, 22, 14, 14, 14, 30]);
}

function accountsSheet(XLSX: XlsxModule, model: ReportModel) {
  const notes: Row[] = [
    ['Account balances (₹)'],
    [model.span
      ? `Opening = non-voided postings before ${model.span.from} (+ opening entries within the period); Closing = all postings up to ${model.span.to}.`
      : 'All time: Opening = opening entries; Closing = current balance (all non-voided postings).'],
  ];
  // Owner decision 1: say so in the sheet header.
  if (model.nonContiguous) {
    notes.push(['Note: the selection is not contiguous — balances span the first start to the last end of the selection.']);
  }
  if (model.categoryFilterActive) {
    notes.push(['Note: the category filter does not apply to balances.']);
  }
  notes.push(['Note: liability accounts are stored negative (credit-card debt shows as a negative balance).']);
  const aoa: Row[] = [
    ...notes,
    [],
    ['Account', 'Subtype', 'Opening (₹)', 'Change (₹)', 'Closing (₹)'],
    ...model.accountBalances.map(b => [
      b.name, b.subtype, rupees(b.openingMinor), rupees(b.changeMinor), rupees(b.closingMinor),
    ] as Row),
    [
      'Total', '',
      rupees(model.accountBalances.reduce((s, b) => s + b.openingMinor, 0)),
      rupees(model.accountBalances.reduce((s, b) => s + b.changeMinor, 0)),
      rupees(model.accountBalances.reduce((s, b) => s + b.closingMinor, 0)),
    ],
  ];
  return makeSheet(XLSX, aoa, [30, 14, 16, 16, 16]);
}

/**
 * Build the workbook and trigger the browser download. Returns the file name.
 * Throws on any xlsx failure — the caller shows the error and saves nothing
 * (the model build in buildReport.ts has already thrown by then if a fetch or
 * safety cap failed).
 */
export async function exportReportExcel(model: ReportModel): Promise<string> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, summarySheet(XLSX, model), 'Summary');
  XLSX.utils.book_append_sheet(wb, categoriesSheet(XLSX, model), 'Categories');
  XLSX.utils.book_append_sheet(wb, catMonthSheet(XLSX, model), 'Category x Month');
  XLSX.utils.book_append_sheet(wb, transactionsSheet(XLSX, model), 'Transactions');
  XLSX.utils.book_append_sheet(wb, accountsSheet(XLSX, model), 'Accounts');
  const filename = reportFileName(model);
  XLSX.writeFile(wb, filename);
  return filename;
}