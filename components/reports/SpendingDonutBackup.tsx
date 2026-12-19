'use client';

// Backup of the previous donut view of SpendingBreakdown. It is intentionally
// NOT imported anywhere yet — kept so the layout can be switched back later.

import { useState } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { formatINR } from '@/lib/money';

export interface DonutSlice {
  /** Stable React key (e.g. `${category_id}-${name}`). */
  key: string;
  /** Slice label shown in the tooltip and centre readout. */
  name: string;
  /** Slice value in minor units. */
  amount_minor: number;
  /** Segment fill colour. */
  color: string;
  /** Category id used for the selected-id dimming check (-1 for sentinel/Other). */
  category_id: number;
}

const tooltipStyle = { backgroundColor: '#0f172a', borderColor: '#475569', color: '#fff' };

export function SpendingDonutBackup({
  slices, total, categoryFilterIds,
}: {
  slices: DonutSlice[];
  /** Scope total used for the centre readout when nothing is hovered. */
  total: number;
  /** Selected category ids; non-selected slices render at reduced opacity. */
  categoryFilterIds: number[];
}) {
  const [hover, setHover] = useState<number | null>(null);
  const center = hover !== null && slices[hover] ? slices[hover] : null;

  return (
    <div className="relative h-56 min-w-0 flex-1">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={slices} dataKey="amount_minor" nameKey="name"
               cx="50%" cy="50%" innerRadius="58%" outerRadius="85%" paddingAngle={3}
               onMouseEnter={(_d, i) => setHover(i)} onMouseLeave={() => setHover(null)}>
            {slices.map(s => (
              <Cell key={s.key} fill={s.color}
                    fillOpacity={categoryFilterIds.length > 0 && !categoryFilterIds.includes(s.category_id)
                      ? 0.55 : 1} />
            ))}
          </Pie>
          <Tooltip contentStyle={tooltipStyle}
                   formatter={(v) => formatINR(Number(v ?? 0))} />
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-10 text-center">
        <span className="w-full truncate text-[11px] text-gray-400">
          {center ? center.name : 'Total'}
        </span>
        <span className="w-full truncate text-sm font-semibold tabular-nums text-white">
          {formatINR(center ? center.amount_minor : total)}
        </span>
      </div>
    </div>
  );
}