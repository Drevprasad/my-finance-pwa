import { getSupabase } from '@/lib/supabase';

export type AccountDeleteImpact = {
  active_txn_count: number;
  voided_txn_count: number;
  active_linked_transfer_count: number;
  balance_minor: number;
};

export type RemoveAccountMode = 'archive' | 'delete_unused' | 'delete_all';

export async function getAccountDeleteImpact(
  accountId: number,
): Promise<AccountDeleteImpact> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .rpc('get_account_delete_impact', { p_account_id: accountId })
    .single();

  if (error) throw new Error([error.message, error.details, error.hint].filter(Boolean).join(' — '));
  return data as AccountDeleteImpact;
}

export async function removeAccount(
  accountId: number,
  mode: RemoveAccountMode,
): Promise<void> {
  const supabase = getSupabase();
  const { error } = await supabase.rpc('remove_account', {
    p_account_id: accountId,
    p_mode: mode,
  });

  if (error) {
    if (error.message.includes('ACCOUNT_HAS_ACTIVE_TRANSACTIONS')) {
      throw new Error(
        'Active transactions exist on this account. Archive it instead to keep history intact.',
      );
    }
    throw new Error([error.message, error.details, error.hint].filter(Boolean).join(' — '));
  }
}