'use client';

import { Suspense } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import TransactionsBrowser from '@/components/investments/TransactionsBrowser';
import { btn } from '@/components/ui';

/**
 * Dedicated read-only transactions page. useSearchParams() inside
 * TransactionsBrowser is wrapped in <Suspense> so Next 16 static prerendering
 * stays clean. Owner / asset initial selection comes from ?owner= / ?asset=.
 */
export default function InvestmentTransactionsPage() {
  return (
    <AppShell wide title="Investment Transactions" subtitle="Stored Value Research transactions by owner">
      <div className="mb-4">
        <Link
          href="/investments"
          className={btn('neutral', 'focus:outline-none focus:ring-2 focus:ring-blue-400/60')}
        >
          ← Back to Investments
        </Link>
      </div>
      <Suspense fallback={<p className="text-sm text-gray-400">Loading transactions…</p>}>
        <TransactionsBrowser />
      </Suspense>
    </AppShell>
  );
}