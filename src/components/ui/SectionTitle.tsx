/** Titre de section numéroté (« 01 · PORTEFEUILLE »), avec ses actions à droite. */
export function SectionTitle({
  n,
  title,
  actions,
}: {
  n: string;
  title: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-mono text-xs font-medium uppercase tracking-[0.16em] text-ink-soft">
        <span className="text-accent">{n}</span> · {title}
      </h2>
      {actions}
    </div>
  );
}
