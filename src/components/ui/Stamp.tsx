/**
 * Tampon d'état : un mot ou deux en capitales, cerclé. Accent / ambre /
 * neutre — vert et rouge restent réservés au P&L (invariant DA).
 */
export function Stamp({
  tone = "mute",
  children,
}: {
  tone?: "accent" | "warn" | "mute";
  children: React.ReactNode;
}) {
  const toneClass = {
    accent: "border-accent text-accent",
    warn: "border-warn text-warn",
    mute: "border-ink-soft text-ink-soft",
  }[tone];
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-[3px] border px-2 py-px font-mono text-[10px] font-semibold uppercase tracking-[0.12em] ${toneClass}`}
    >
      {children}
    </span>
  );
}
