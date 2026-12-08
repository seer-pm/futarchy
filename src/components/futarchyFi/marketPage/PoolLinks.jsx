import { Icon, cn } from '@seer-pm/ui-kit';

/**
 * Rows that open a pool or position on the DEX in a new tab. A row without
 * href cannot be opened yet, and says why in `status`.
 * @param items  [{ key, label, note?, href?, status? }]
 */
export default function PoolLinks({ items, className }) {
    return (
        <ul className={cn('grid gap-1', className)}>
            {items.map((item) => (
                <li key={item.key}>
                    {item.href ? (
                        <a
                            href={item.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex min-h-12 items-center justify-between gap-3 rounded-row bg-surface-2 px-4 py-2 text-ui text-fg no-underline transition-colors hover:bg-surface-3"
                        >
                            <Label item={item} />
                            <Icon name="external-link" size={16} className="shrink-0 text-fg-2" />
                        </a>
                    ) : (
                        <div className="flex min-h-12 items-center justify-between gap-3 rounded-row border border-dashed border-line px-4 py-2 text-ui text-fg-2">
                            <Label item={item} />
                            {item.status && <span className="shrink-0 text-caption">{item.status}</span>}
                        </div>
                    )}
                </li>
            ))}
        </ul>
    );
}

function Label({ item }) {
    return (
        <span className="min-w-0">
            <span className="block font-medium [overflow-wrap:anywhere]">{item.label}</span>
            {item.note && <span className="block text-caption text-fg-2">{item.note}</span>}
        </span>
    );
}
