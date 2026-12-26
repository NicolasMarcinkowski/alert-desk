import Link from "next/link";

/** Onglets d'une page, portés par l'URL (server components). */
export function Tabs({
  tabs,
  active,
}: {
  tabs: readonly { key: string; label: string; href: string }[];
  active: string;
}) {
  return (
    <div className="mb-5 flex gap-1 border-b border-edge">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={active === t.key ? "page" : undefined}
          className={
            active === t.key
              ? "border-b-2 border-accent px-3 py-2 text-sm font-medium text-accent"
              : "px-3 py-2 text-sm text-ink-soft hover:text-ink"
          }
        >
          {t.label}
        </Link>
      ))}
    </div>
  );
}
