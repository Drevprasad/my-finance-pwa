'use client';

import type { ReactNode } from 'react';

import { daysUntil, dueText, fmtDate, type CardSummary } from '@/lib/creditCard';
import { formatINR } from '@/lib/money';
import { matchesOwnerBroker } from '@/lib/investments/owners';
import type { AccountRow, AccountSubtype, BalanceRow } from '@/lib/types';

type Group = 'bank' | 'card' | 'invest' | 'fd' | 'loan';

const META: Record<Group, { title: string; label: string; border: string; chip: string; tile: string }> = {
  bank:   { title: 'Cash and bank',  label: 'Bank',        border: 'border-l-sky-500',     chip: 'bg-sky-500/15 text-sky-300',         tile: 'bg-gray-800/60' },
  card:   { title: 'Credit cards',   label: 'Credit card', border: 'border-l-amber-500',   chip: 'bg-amber-500/15 text-amber-300',     tile: 'bg-gradient-to-br from-amber-950/70 via-gray-800/70 to-gray-800/60' },
  invest: { title: 'Investments',    label: 'Investment',  border: 'border-l-emerald-500', chip: 'bg-emerald-500/15 text-emerald-300', tile: 'bg-gradient-to-br from-emerald-950/60 to-gray-800/60' },
  fd:     { title: 'FD / RD',        label: 'FD / RD',     border: 'border-l-teal-500',    chip: 'bg-teal-500/15 text-teal-300',       tile: 'bg-gradient-to-br from-teal-950/60 to-gray-800/60' },
  loan:   { title: 'Loans',          label: 'Loan',        border: 'border-l-rose-500',    chip: 'bg-rose-500/15 text-rose-300',       tile: 'bg-gradient-to-br from-rose-950/60 to-gray-800/60' },
};
/* Desktop columns: the 5 groups sit side by side in one balanced 3-col row
   (FD / RD joins Cash and bank, Loans joins Credit cards). Same totals, same
   handlers — only the visual grouping changed. */
const COLUMNS: { title: string; groups: Group[]; note?: string }[] = [
  { title: 'Cash and bank', groups: ['bank', 'fd'] },
  { title: 'Investments',   groups: ['invest'], note: 'cost basis, not market value' },
  { title: 'Credit cards',  groups: ['card', 'loan'] },
];

const ICON_PATHS: Record<Group, ReactNode> = {
  bank: <path d="M3 10l9-6 9 6M5 10v8M9 10v8M15 10v8M19 10v8M3 20h18" />,
  card: <><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M3 10h18M7 15h3" /></>,
  invest: <path d="M3 17l6-6 4 4 8-8M15 7h6v6" />,
  fd: <><rect x="4" y="10" width="16" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
  loan: <path d="M4 7h16M4 12h16M4 17h10" />,
};

/* Subtype-specific icons / labels. A missing entry falls back to the group's. */
const SUBTYPE_ICON: Partial<Record<AccountSubtype, ReactNode>> = {
  cash:   <><rect x="2" y="7" width="20" height="11" rx="2" /><circle cx="12" cy="12.5" r="2.5" /><path d="M6 10v6M18 10v6" /></>,
  wallet: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M3 11h18" /><rect x="15" y="12.5" width="6" height="4" rx="1" /></>,
};

const SUBTYPE_LABEL: Partial<Record<AccountSubtype, string>> = {
  bank: 'Bank', cash: 'Cash', wallet: 'Wallet', investment: 'Investment',
  fd: 'FD / RD', credit_card: 'Credit card', loan: 'Loan', other: 'Other',
};

function subtypeLabel(b: BalanceRow, g: Group): string {
  return SUBTYPE_LABEL[b.subtype] ?? META[g].label;
}

function GroupIcon({ g, subtype }: { g: Group; subtype?: AccountSubtype }) {
  const icon = (subtype && SUBTYPE_ICON[subtype]) || ICON_PATHS[g];
  return (
    <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${META[g].chip}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
           strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
        {icon}
      </svg>
    </span>
  );
}

function groupOf(b: BalanceRow): Group {
  if (b.subtype === 'credit_card') return 'card';
  if (b.type === 'liability') return 'loan';
  if (b.subtype === 'fd') return 'fd';
  if (b.subtype === 'investment') return 'invest';
  return 'bank';
}

function Stat({ label, minor, strong = false }: { label: string; minor: number; strong?: boolean }) {
  return (
    <div className={`min-w-0 ${
      strong
        ? 'rounded-xl border border-blue-700/60 bg-blue-500/10 px-3 py-1.5'
        : 'rounded-xl border border-slate-800/90 bg-slate-900/60 px-3.5 py-2.5'
    }`}>
      <div className="surface-label truncate">{label}</div>
      <div className={`tabular truncate font-bold text-white ${strong ? 'text-xl sm:text-2xl' : 'text-base sm:text-lg'}`}>
        {formatINR(minor)}
      </div>
    </div>
  );
}

function CardInfo({ owed, acc, card, today }: {
  owed: number; acc: AccountRow | undefined; card: CardSummary | undefined; today: string | null;
}) {
  if (!acc?.statement_day) {
    return <p className="mt-3 text-xs text-amber-300">Add a statement day in Settings to see due dates.</p>;
  }
  const limit = acc.credit_limit_minor;
  const pct = limit && limit > 0 ? Math.min(100, Math.max(0, Math.round((owed / limit) * 100))) : null;
  const barTone = pct === null ? '' : pct >= 70 ? 'bg-red-500' : pct >= 30 ? 'bg-amber-500' : 'bg-emerald-500';

  const payNow = !!card && card.amount_due_minor > 0 && !!card.last_due;
  const dueIso = payNow ? card!.last_due : null;
  const days = today && dueIso ? daysUntil(dueIso, today) : null;
  const tone = days === null ? 'text-gray-300' : days < 0 ? 'text-red-400' : days <= 5 ? 'text-amber-300' : 'text-emerald-300';

  return (
    <div className="mt-3 space-y-1.5 text-xs text-slate-400">
      {pct !== null && limit ? (
        <div>
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-600" role="progressbar"
               aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Credit limit used">
            <div className={`h-full ${barTone}`} style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-1">{pct}% of {formatINR(limit)} used</div>
        </div>
      ) : null}

      {card ? (
        <>
          {payNow && dueIso ? (
            <p className="text-gray-300">
              Pay <span className="font-semibold text-white">{formatINR(card.amount_due_minor)}</span> by {fmtDate(dueIso)}
              {days !== null ? <span className={`ml-1 font-medium ${tone}`}>({dueText(days)})</span> : null}
            </p>
          ) : (
            <p className="text-gray-300">Nothing due right now</p>
          )}
          <p>
            Next statement {fmtDate(card.next_statement)}
            {card.next_due ? `, payment due ${fmtDate(card.next_due)}` : ''}
          </p>
          <p>
            Last payment:{' '}
            {card.last_payment_date
              ? `${formatINR(card.last_payment_minor ?? 0)} on ${fmtDate(card.last_payment_date)}`
              : 'none recorded'}
          </p>
        </>
      ) : null}
    </div>
  );
}

export default function AccountCards({
  accounts, balances, cards, today, selectedAccountId = null, onSelectAccountId,
}: {
  accounts: AccountRow[];
  balances: BalanceRow[];
  cards: CardSummary[];
  today: string | null;
  selectedAccountId?: number | null;
  /** Click-to-filter: called with the balance/account id when a card is activated. */
  onSelectAccountId?: (id: number) => void;
}) {
  if (balances.length === 0) return null;

  const accById = new Map(accounts.map(a => [a.id, a]));
  const cardById = new Map(cards.map(c => [c.account_id, c]));
  const groups: Record<Group, BalanceRow[]> = { bank: [], card: [], invest: [], fd: [], loan: [] };
  balances.forEach(b => groups[groupOf(b)].push(b));

  // Phase 5 — Home cash isolation (Option A): mapped broker transfer-sink
  // balances (owner decision 4: `subtype = 'investment'` names matching any
  // owner's brokerPattern via lib/investments/owners.ts, ignoring /bhishi/i)
  // are cash parked at the broker pending sync — never spendable liquid cash.
  // They stay OUT of the headline totals below; the per-account tiles and the
  // ledger reconciliation are untouched.
  const isSink = (b: BalanceRow) =>
    matchesOwnerBroker({ id: b.id, name: b.name, subtype: b.subtype }, 'all');
  const activeAssets = balances.filter(
    b => b.is_active && b.type === 'asset' && b.subtype !== 'system' && !isSink(b),
  );
  const sumBy = (pred: (b: BalanceRow) => boolean) =>
    activeAssets.filter(pred).reduce((s, b) => s + b.balance_minor, 0);
  const assets = sumBy(() => true);
  const cashBankTotal = sumBy(b => b.subtype === 'bank' || b.subtype === 'cash' || b.subtype === 'wallet');
  const fdTotal = sumBy(b => b.subtype === 'fd');
  const investmentTotal = sumBy(b => b.subtype === 'investment');
  const owed = balances.filter(b => b.is_active && b.type === 'liability').reduce((s, b) => s - b.balance_minor, 0);

  return (
    <div className="flex flex-col gap-5">
      <div className="surface-panel grid grid-cols-2 gap-3 p-4 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Net worth" minor={assets - owed} strong />
        <Stat label="Assets" minor={assets} />
        <Stat label="Owed (cards and loans)" minor={owed} />
        <Stat label="FD / RD" minor={fdTotal} />
        <Stat label="Investments (cost)" minor={investmentTotal} />
        <Stat label="Cash & Bank" minor={cashBankTotal} />
      </div>

      <p className="text-[11px] text-slate-400">
        Home shows cash &amp; cashflow only. Live market portfolios and wealth
        trajectories live on{' '}
        <a
          href="/investments"
          className="rounded font-medium text-blue-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/60"
        >
          Investments
        </a>
        .
      </p>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {COLUMNS.map(col => {
          const rows = col.groups.flatMap(g => groups[g].map(b => ({ b, g })));
          if (rows.length === 0) return null;
          return (
            <section key={col.title} aria-label={col.title} className="min-w-0">
              <h2 className="mb-2 text-sm font-semibold text-gray-300">
                {col.title}
                {col.note ? <span className="ml-2 text-xs font-normal text-slate-400">{col.note}</span> : null}
              </h2>
              {/* Grid rows stretch so tiles in a row share one height; the tile itself
                  is a justify-between flex column, so a shorter tile spreads its content
                  instead of leaving a blank gap in the middle. */}
              <div className="grid grid-cols-1 gap-3">
                {rows.map(({ b, g }) => {
                  const m = META[g];
                  const shown = b.type === 'liability' ? -b.balance_minor : b.balance_minor;
                  const isSelected = selectedAccountId === b.id;
                  const clickable = !!onSelectAccountId;
                  return (
                    <div
                      key={b.id}
                      role={clickable ? 'button' : undefined}
                      tabIndex={clickable ? 0 : undefined}
                      aria-pressed={clickable ? isSelected : undefined}
                      aria-label={clickable ? `Filter transactions by ${b.name}` : undefined}
                      onClick={clickable ? () => onSelectAccountId!(b.id) : undefined}
                      onKeyDown={clickable ? (e => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectAccountId!(b.id); }
                      }) : undefined}
                      className={`flex h-full min-w-0 flex-col justify-between rounded-xl border border-l-4 border-gray-800 text-left ${m.border} ${m.tile} ${
                        clickable
                          ? 'cursor-pointer transition hover:border-gray-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500'
                          : ''
                      } ${isSelected ? 'border-blue-600 ring-2 ring-blue-500/60' : ''} p-4`}
                    >
                      <div className="flex items-center gap-3">
                        <GroupIcon g={g} subtype={b.subtype} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-gray-100">{b.name}</div>
                          <div className="text-[11px] text-slate-400">
                            {subtypeLabel(b, g)}
                            {isSelected ? <span className="ml-2 font-semibold text-blue-300">· filtering</span> : null}
                          </div>
                        </div>
                      </div>
                      <div className="tabular mt-3 truncate text-xl font-bold text-white">
                        {formatINR(shown)}
                        {g === 'card' ? <span className="ml-2 text-xs font-normal text-slate-400">owed</span> : null}
                      </div>
                      {g === 'card' ? (
                        <CardInfo owed={shown} acc={accById.get(b.id)} card={cardById.get(b.id)} today={today} />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
