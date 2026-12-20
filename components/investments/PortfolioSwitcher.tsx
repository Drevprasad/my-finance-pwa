'use client';

import { ownerLabel } from '@/lib/investments/owners';

interface Props {
  owners: string[];
  value: string;
  onChange: (owner: string) => void;
}

/**
 * Segmented portfolio-owner control: "Family" (the 'all' scope, labelled via
 * lib/investments/owners.ownerLabel) + dynamically discovered owners.
 *
 * Hidden entirely while only one owner exists (`owners.length <= 1`), so the
 * switcher reappears automatically once a second family member is saved.
 */
export default function PortfolioSwitcher({ owners, value, onChange }: Props) {
  if (owners.length <= 1) return null;
  const options = ['all', ...owners];
  return (
    <div role="group" aria-label="Portfolio owner" className="flex flex-wrap gap-2">
      {options.map((o) => {
        const active = value === o;
        return (
          <button
            key={o}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o)}
            className={`min-h-10 rounded-lg px-3 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400/60 ${
              active
                ? 'bg-blue-600 text-white'
                : 'bg-gray-800 text-gray-300 hover:text-white'
            }`}
          >
            {ownerLabel(o)}
          </button>
        );
      })}
    </div>
  );
}