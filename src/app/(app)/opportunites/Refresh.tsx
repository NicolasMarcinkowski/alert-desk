"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function Refresh() {
  const router = useRouter();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function refresh() {
      if (document.hidden || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        router.refresh();
      }, 250);
    }
    const fallback = setInterval(refresh, 30_000);
    window.addEventListener("opportunity", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      clearInterval(fallback);
      window.removeEventListener("opportunity", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [router]);
  return null;
}
