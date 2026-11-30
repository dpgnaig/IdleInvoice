import * as React from 'react';
import { createPortal } from 'react-dom';
import { Check, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { filterOptions, type ComboOption } from '@/components/ui/combobox';

/** Số gợi ý tối đa hiển thị — gõ thêm để thu hẹp. */
const MAX_SHOWN = 50;

/**
 * Ô nhập có gợi ý (autocomplete): gõ trực tiếp để lọc, ↑ ↓ Enter Esc.
 * Khi giá trị đang gõ chưa trùng mã nào và có `onCreate`, cuối danh sách có mục "Tạo mới".
 */
export function Autocomplete({
  options,
  value,
  onSelect,
  onCreate,
  placeholder = 'Nhập để tìm…',
  loading,
  emptyText = 'Không có kết quả',
  id,
  disabled,
  className,
}: {
  options: ComboOption[];
  value: string | null;
  onSelect: (option: ComboOption) => void;
  /** Có truyền thì hiện mục tạo mới với chuỗi đang gõ. */
  onCreate?: (query: string) => void;
  placeholder?: string;
  loading?: boolean;
  emptyText?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  // null = không đang gõ -> hiện nhãn của mục đã chọn
  const [query, setQuery] = React.useState<string | null>(null);
  const [active, setActive] = React.useState(0);
  const [rect, setRect] = React.useState<DOMRect | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLUListElement>(null);

  const selected = options.find((o) => o.value === value);
  const text = query ?? selected?.label ?? '';
  const q = (query ?? '').trim();

  const matches = React.useMemo(() => filterOptions(options, q).slice(0, MAX_SHOWN), [options, q]);
  const canCreate =
    Boolean(onCreate) && q !== '' && !options.some((o) => (o.code ?? '').trim().toLowerCase() === q.toLowerCase());
  const total = matches.length + (canCreate ? 1 : 0);

  React.useEffect(() => {
    if (!open) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = inputRef.current?.getBoundingClientRect();
        if (!r) return;
        if (r.bottom < 0 || r.top > window.innerHeight) setOpen(false);
        else setRect(r);
      });
    };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const close = () => {
    setOpen(false);
    setQuery(null);
  };

  const choose = (i: number) => {
    if (i < matches.length) onSelect(matches[i]);
    else if (canCreate) onCreate?.(q);
    close();
    inputRef.current?.blur();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) setOpen(true);
      else setActive((a) => Math.min(a + 1, Math.max(total - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      if (!open || total === 0) return;
      e.preventDefault();
      choose(Math.min(active, total - 1));
    } else if (e.key === 'Escape') {
      close();
    }
  };

  const GAP = 4;
  const spaceBelow = rect ? window.innerHeight - rect.bottom - GAP - 8 : 0;
  const spaceAbove = rect ? rect.top - GAP - 8 : 0;
  const placeTop = spaceBelow < 200 && spaceAbove > spaceBelow;
  const listMax = Math.max(120, Math.min(256, (placeTop ? spaceAbove : spaceBelow) - 2));

  return (
    <>
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        disabled={disabled}
        value={text}
        placeholder={placeholder}
        onFocus={(e) => {
          setOpen(true);
          setActive(0);
          e.target.select();
        }}
        onBlur={close}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        className={cn(
          'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
      />

      {open && rect &&
        createPortal(
          <div
            className="fixed z-[60] overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md"
            style={{
              ...(placeTop ? { bottom: window.innerHeight - rect.top + GAP } : { top: rect.bottom + GAP }),
              left: rect.left,
              width: rect.width,
              maxWidth: '92vw',
            }}
            // giữ focus ở ô nhập khi bấm vào danh sách
            onMouseDown={(e) => e.preventDefault()}
          >
            <ul ref={listRef} role="listbox" className="overflow-y-auto overscroll-contain p-1" style={{ maxHeight: listMax }}>
              {loading && <li className="px-2 py-1.5 text-sm text-muted-foreground">Đang tải…</li>}
              {!loading && total === 0 && (
                <li className="px-2 py-4 text-center text-sm text-muted-foreground">{emptyText}</li>
              )}
              {!loading &&
                matches.map((o, i) => (
                  <li key={o.value} role="option" aria-selected={o.value === value} data-index={i} className="h-11">
                    <button
                      type="button"
                      tabIndex={-1}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => choose(i)}
                      className={cn(
                        'flex h-full w-full items-center justify-between gap-3 rounded-sm px-2 text-left text-sm',
                        i === active && 'bg-accent text-accent-foreground',
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block truncate leading-5">{o.label}</span>
                        {o.hint && <span className="block truncate text-xs leading-4 text-muted-foreground">{o.hint}</span>}
                      </span>
                      {o.value === value && <Check className="h-4 w-4 shrink-0 text-primary" />}
                    </button>
                  </li>
                ))}
              {!loading && canCreate && (
                <li role="option" aria-selected={false} data-index={matches.length} className="h-11">
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseEnter={() => setActive(matches.length)}
                    onClick={() => choose(matches.length)}
                    className={cn(
                      'flex h-full w-full items-center gap-2 rounded-sm px-2 text-left text-sm font-medium text-primary',
                      active === matches.length && 'bg-accent',
                    )}
                  >
                    <Plus className="h-4 w-4 shrink-0" />
                    <span className="truncate">Tạo mới “{q}”</span>
                  </button>
                </li>
              )}
            </ul>
          </div>,
          document.body,
        )}
    </>
  );
}
