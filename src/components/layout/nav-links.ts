// Principal = l'usage quotidien ; Recherche = signaux et outils d'étude.
// Le Laboratoire (/labo) n'a pas d'entrée : on y arrive depuis Signaux et Radar.
export const MAIN = [
  { href: "/", label: "Accueil" },
  { href: "/positions", label: "Positions" },
  { href: "/journal", label: "Journal" },
  { href: "/alertes", label: "Alertes" },
  { href: "/watchlist", label: "Watchlist" },
] as const;
export const RESEARCH = [
  { href: "/setups", label: "Signaux" },
  { href: "/opportunites", label: "Opportunités" },
  { href: "/radar", label: "Radar" },
  { href: "/options", label: "Options" },
] as const;
export const SETTINGS = { href: "/reglages", label: "Réglages" } as const;

export function isNavActive(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}
