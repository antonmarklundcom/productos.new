"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * One same-origin beacon per public page view (workers/d1/visit-collect.mjs).
 * Sends the path (plus `?q=` on /buscar), the referrer host and the viewport
 * width — nothing else. No cookie, no storage, no third party. It runs after
 * the page has loaded, so crawlers that do not execute scripts are not counted.
 * Client-side navigations count too; after the first view the referrer is the
 * shop itself, so only the landing page carries the outside source.
 */
let firstView = true;

function send(path: string) {
  let referrer = "";
  if (firstView) {
    try { referrer = document.referrer ? new URL(document.referrer).hostname : ""; } catch { referrer = ""; }
  } else referrer = window.location.hostname;
  firstView = false;
  void fetch("/api/catalog/seen", {
    method: "POST",
    body: JSON.stringify({ p: path, r: referrer, w: window.innerWidth }),
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    keepalive: true,
  }).catch(() => {});
}

export function VisitBeacon() {
  const pathname = usePathname();
  const params = useSearchParams();
  const query = pathname === "/buscar" ? params.get("q") ?? "" : "";
  const route = pathname + (query ? "?q=" + encodeURIComponent(query) : "");
  const last = useRef<string | null>(null);

  useEffect(() => {
    if (pathname === "/admin" || pathname.startsWith("/admin/")) return;
    const once = () => { if (last.current === route) return; last.current = route; send(route); };
    if (document.readyState === "complete") { once(); return; }
    const onLoad = once;
    window.addEventListener("load", onLoad, { once: true });
    return () => window.removeEventListener("load", onLoad);
  }, [pathname, route]);

  return null;
}
