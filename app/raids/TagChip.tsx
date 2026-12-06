import { cn } from '@/lib/utils';
import { TAG_CHIP, type RaidTag } from '@/lib/raids-shared';

const base = 'font-mono text-[10px] uppercase tracking-widest px-1.5 py-0.5 inline-flex items-center gap-1';

/** A tag as a chip. With onClick it's a toggle button: `selected` fills it,
 *  and an unselected one is drawn as an outline in its colour. */
export function TagChip({
  tag,
  selected,
  onClick,
  className,
}: {
  tag: Pick<RaidTag, 'name' | 'color'>;
  selected?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  const filled = TAG_CHIP[tag.color ?? 'none'];
  if (!onClick) return <span className={cn(base, filled, className)}>{tag.name}</span>;
  return (
    <button
      type="button"
      aria-pressed={!!selected}
      onClick={onClick}
      className={cn(
        base,
        'transition-opacity',
        selected ? filled : 'border border-dashed border-ink/40 text-ink/60 hover:text-ink hover:border-ink',
        className,
      )}
    >
      {tag.name}
    </button>
  );
}
