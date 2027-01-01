"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Relit l'écran toutes les dix secondes : un avis rendu s'y voit sans recharger la page. */
export function Refresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) router.refresh();
    }, 10_000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
