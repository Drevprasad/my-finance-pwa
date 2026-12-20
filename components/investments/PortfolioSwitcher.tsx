'use client';

interface Props {
  owners: string[];
  value: string;
  onChange: (owner: string) => void;
}

const label = (o: string): string =>
  o === 'all' ? 'All' : (o.charAt(0).toUpperCase() + o.slice(1));

/** Segmented portfolio-owner control: "All" + dynamically discovered owners. */
export default function PortfolioSwitcher({ owners, value, onChange }: Props) {
  if (owners.length === 0) return null;
  const options = ['all', ...owners];
  return (
    <div
      role="group"
      aria-label="Portfolio owner"
      className="flex flex-wrap gap-2"
    >
      {options.map((o) => {
        const active = value === o;
        return (
          <button
            key={o}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o)}
            className={`min-h-10 rounded-lg px-3 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 ring-blue-400/60 ${
              active
                ? 'bg-blue-600 text-white'
                : 'bg-gray-800 text-gray-300 hover:text-white'
            }`}
          >
            {label(o)}
          </button>
        );
      })}
    </div>
  );
}