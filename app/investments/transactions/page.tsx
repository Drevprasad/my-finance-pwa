'use client';

import { Suspense } from 'react';
import AppShell from '@/components/AppShell';
import TransactionsBrowser from '@/components/investments/TransactionsBrowser';

/**
 * Dedicated read-only transactions page. useSearchParams() inside
 * TransactionsBrowser is wrapped in <Suspense> so Next 16 static prerendering
 * stays clean. Owner / asset initial selection comes from ?owner= / ?asset=.
 * Section navigation lives in TransactionsBrowser (InvestmentsSubNav), which
 * replaces the old "← Back to Investments" link.
 */
export default function InvestmentTransactionsPage() {
  return (
    <AppShell wide title="Investment Transactions" subtitle="Stored Value Research transactions by owner">
      <Suspense fallback={<p className="text-sm text-gray-400">Loading transactions…</p>}>
        <TransactionsBrowser />
      </Suspense>
    </AppShell>
  );
}