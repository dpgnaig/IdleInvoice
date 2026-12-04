import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { endpoints } from '@/lib/endpoints';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SegmentedControl } from '@/components/ui/toolbar';

type Unit = 'day' | 'month';

interface StatsResponse {
  unit: Unit;
  total: number;
  data: Array<{ date: string; count: number }>;
}

/** 'YYYY-MM-DD' -> 'dd/MM', 'YYYY-MM' -> 'MM/YYYY'. */
function formatBucket(date: string, unit: Unit) {
  return unit === 'day' ? `${date.slice(8, 10)}/${date.slice(5, 7)}` : `${date.slice(5, 7)}/${date.slice(0, 4)}`;
}

export function ExportedInvoicesChart({ delay = 0 }: { delay?: number }) {
  const [unit, setUnit] = useState<Unit>('day');
  const stats = useQuery({
    queryKey: ['dash-invoice-stats', unit],
    queryFn: async () => (await api.get(endpoints.invoices.stats, { params: { unit } })).data as StatsResponse,
  });

  const data = stats.data?.data ?? [];
  const total = stats.data?.total ?? 0;
  const max = Math.max(1, ...data.map((d) => d.count));
  const labelEvery = unit === 'day' ? 5 : 2;
  const periodText = unit === 'day' ? '30 ngày gần nhất' : '12 tháng gần nhất';

  return (
    <Card className="animate__animated animate__fadeIn flex flex-col" style={{ animationDelay: `${delay}ms` }}>
      <CardHeader className="flex-col items-start gap-2 space-y-0 pb-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <CardTitle className="text-sm">Hóa đơn đã xuất</CardTitle>
          <p className="text-xs text-muted-foreground">
            {periodText}: <span className="font-medium tabular-nums text-foreground">{total}</span> hóa đơn
          </p>
        </div>
        <SegmentedControl
          ariaLabel="Chọn khoảng thống kê"
          value={unit}
          onChange={setUnit}
          options={[
            { value: 'day', label: 'Theo ngày' },
            { value: 'month', label: 'Theo tháng' },
          ]}
        />
      </CardHeader>
      <CardContent className="flex flex-1 flex-col">
        <div className="relative flex flex-1 flex-col">
          <span className="absolute right-0 top-0 text-[10px] tabular-nums text-muted-foreground">Cao nhất: {max === 1 && total === 0 ? 0 : max}</span>
          <div className="flex min-h-[11rem] flex-1 items-end gap-0.5 border-b pt-5 sm:gap-1" role="img" aria-label={`Biểu đồ số hóa đơn đã xuất, ${periodText}`}>
            {data.map((d) => (
              <div
                key={d.date}
                className="group flex h-full min-w-0 flex-1 flex-col justify-end"
                title={`${formatBucket(d.date, unit)}: ${d.count} hóa đơn`}
              >
                <div
                  className="w-full rounded-t-sm bg-primary/70 transition-colors group-hover:bg-primary"
                  style={{ height: d.count > 0 ? `${Math.max(4, (d.count / max) * 100)}%` : '2px', opacity: d.count > 0 ? 1 : 0.35 }}
                />
              </div>
            ))}
          </div>
          <div className="mt-1 flex gap-0.5 sm:gap-1">
            {data.map((d, i) => (
              <div key={d.date} className="flex min-w-0 flex-1 justify-center">
                {(data.length - 1 - i) % labelEvery === 0 && (
                  <span className="whitespace-nowrap text-[10px] tabular-nums text-muted-foreground">{formatBucket(d.date, unit)}</span>
                )}
              </div>
            ))}
          </div>
          {!stats.isLoading && total === 0 && (
            <p className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-sm text-muted-foreground">
              Chưa xuất hóa đơn nào trong khoảng này.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
