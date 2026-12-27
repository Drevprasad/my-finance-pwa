export const MINOR_PER_RUPEE = 100;

/**
 * String-based money parser. NEVER use parseFloat: "1,234.56" -> 1.
 * Handles ₹ / commas / nbsp / "(1,234.00)" / "-1234" / "1234.00 Dr".
 */
export function parseMoneyToMinor(input: unknown): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error(`invalid amount: ${input}`);
    return Math.round(input * MINOR_PER_RUPEE);
  }
  let s = String(input ?? '').trim();
  if (!s) throw new Error('missing amount');

  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (/^-/.test(s))       { negative = true; s = s.slice(1); }
  if (/\bdr\.?$/i.test(s)) { negative = true; s = s.replace(/\bdr\.?$/i, ''); }
  s = s.replace(/\bcr\.?$/i, '').replace(/[₹,\s\u00a0]/g, '');

  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`invalid amount: "${input}"`);

  const [intPart, fracPart = ''] = s.split('.');
  const frac = (fracPart + '00').slice(0, 2);          // exact, no float rounding
  const minor = Number(intPart || '0') * MINOR_PER_RUPEE + Number(frac);
  if (!Number.isSafeInteger(minor)) throw new Error(`amount out of range: "${input}"`);
  return negative ? -minor : minor;
}

const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatINR(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  return `${sign}₹${inr.format(Math.abs(minor) / MINOR_PER_RUPEE)}`;
}

export function formatINRSigned(minor: number): string {
  return `${minor > 0 ? '+' : ''}${formatINR(minor)}`;
}

const inrWhole = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });

/** Tile-scale money: whole rupees, no paise ("₹12,34,567"). */
export function formatINRWhole(minor: number): string {
  return inrWhole.format(Math.round(minor / MINOR_PER_RUPEE));
}

/**
 * Indian fintech compact: >= 1 Cr -> ₹1.24Cr (2dp), >= 1 L -> ₹37.45L (2dp),
 * >= 1k -> ₹19.2K (1dp), else ₹850 (0dp). Negatives keep the ASCII '-' prefix.
 */
export function formatINRCompact(minor: number): string {
  const r = Math.abs(minor) / MINOR_PER_RUPEE;
  const s = minor < 0 ? '-' : '';
  if (r >= 1e7) return `${s}₹${(r / 1e7).toFixed(2)}Cr`;
  if (r >= 1e5) return `${s}₹${(r / 1e5).toFixed(2)}L`;
  if (r >= 1e3) return `${s}₹${(r / 1e3).toFixed(1)}K`;
  return `${s}₹${Math.round(r)}`;
}

/** Signed compact (Unrealised P&L style): `+₹13.07L` / `−₹1.20L` (U+2212 minus);
 *  zero renders unsignalled, matching formatINRSigned's zero rule. */
export function formatINRCompactSigned(minor: number): string {
  if (minor === 0) return formatINRCompact(0);
  return `${minor > 0 ? '+' : '−'}${formatINRCompact(Math.abs(minor))}`;
}