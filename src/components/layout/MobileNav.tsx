"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { MAIN, RESEARCH, SETTINGS, isNavActive } from "./nav-links";

const iconProps = {
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const NAV_MOBILE_MORE = [...RESEARCH, SETTINGS];
const ITEMS = MAIN;
export function MobileNav({ alertCount = 0 }: { alertCount?: number }) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreActive = NAV_MOBILE_MORE.some((i) => pathname.startsWith(i.href));

  return (
    <>
      {moreOpen && (
        <div
          className="fixed inset-0 z-30 bg-bg/60 backdrop-blur-sm lg:hidden"
          onClick={() => setMoreOpen(false)}
        >
          <div
            className="absolute max-h-[75dvh] overflow-y-auto bottom-16 left-3 right-3 rounded-xl border border-edge bg-surface p-2 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {NAV_MOBILE_MORE.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMoreOpen(false)}
                className={`block rounded-lg px-4 py-3 text-sm ${
                  pathname.startsWith(item.href)
                    ? "bg-accent/10 font-medium text-accent"
                    : "text-ink-soft"
                }`}
              >
                {item.label}
              </Link>
            ))}
          </div>
        </div>
      )}

      <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-edge bg-surface/95 backdrop-blur lg:hidden">
        <div className="flex flex-1 overflow-x-auto">
          {ITEMS.map((item) => {
            const active = isNavActive(item.href, pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                onClick={() => setMoreOpen(false)}
                className={`relative flex min-h-14 shrink-0 grow items-center justify-center px-3 text-xs ${
                  active ? "text-accent" : "text-ink-mute"
                }`}
              >
                {item.label}
                {item.href === "/alertes" && alertCount > 0 && (
                  <span className="ml-1 rounded-full bg-accent px-1 font-mono text-[9px] font-bold text-bg">
                    {alertCount}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
        <button
          aria-expanded={moreOpen}
          type="button"
          onClick={() => setMoreOpen(!moreOpen)}
          className={`flex w-14 shrink-0 cursor-pointer flex-col items-center gap-0.5 py-2 text-[10px] ${
            moreActive || moreOpen ? "text-accent" : "text-ink-mute"
          }`}
        >
          <svg {...iconProps}>
            <circle cx="5" cy="12" r="1.5" />
            <circle cx="12" cy="12" r="1.5" />
            <circle cx="19" cy="12" r="1.5" />
          </svg>
          Plus
        </button>
      </nav>
    </>
  );
}
