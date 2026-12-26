export const MAIN = [
  { href: "/", label: "Accueil" },
  { href: "/setups", label: "Recommandations" },
  { href: "/classement", label: "Classement" },
  { href: "/positions", label: "Positions" },
  { href: "/journal", label: "Journal" },
  { href: "/alertes", label: "Alertes" },
] as const;
export const MORE = [
  { href: "/opportunites", label: "Opportunités" },
  { href: "/radar", label: "Radar" },
  { href: "/labo", label: "Laboratoire" },
  { href: "/options", label: "Options" },
  { href: "/watchlist", label: "Watchlist" },
  { href: "/analytics", label: "Analytics" },
] as const;
export const SETTINGS = { href: "/reglages", label: "Réglages" } as const;

export function isNavActive(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}
