/** Routes et libellés de navigation — source unique pour Sidebar et MobileNav. */

export const NAV_SURVEILLANCE = [
  { href: "/", label: "Dashboard" },
  { href: "/positions", label: "Positions" },
  { href: "/alertes", label: "Alertes" },
] as const;

const LAB_LINK = { href: "/labo", label: "Laboratoire" } as const;

export const NAV_ANALYSE = [
  { href: "/journal", label: "Journal" },
  { href: "/watchlist", label: "Watchlist" },
  { href: "/analytics", label: "Analytics" },
  { href: "/options", label: "Options" },
  { href: "/setups", label: "Setups" },
  LAB_LINK,
] as const;

export const RADAR_LINK = { href: "/radar", label: "Radar" } as const;

export const NAV_MOBILE_MORE = [
  RADAR_LINK,
  { href: "/watchlist", label: "Watchlist" },
  { href: "/analytics", label: "Analytics" },
  { href: "/options", label: "Options" },
  { href: "/setups", label: "Setups" },
  LAB_LINK,
  { href: "/reglages", label: "Réglages" },
] as const;

export function isNavActive(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}
