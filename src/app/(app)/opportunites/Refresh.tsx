"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";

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

export function SavePreferences() {
  const { pending } = useFormStatus();
  return <button disabled={pending} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-bg">
    {pending ? "Enregistrement…" : "Enregistrer"}
  </button>;
}
