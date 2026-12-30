import { redirect } from 'next/navigation';

/**
 * /investments/tax was promoted to the top-level /tax route. This page is a
 * permanent server-side redirect that preserves the ENTIRE incoming query
 * string (?owner=, ?fy=, anything else) so old bookmarks and links keep
 * working exactly as before.
 */
export default async function InvestmentsTaxRedirectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) qs.append(key, v);
    } else {
      qs.set(key, value);
    }
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  redirect(`/tax${suffix}`);
}