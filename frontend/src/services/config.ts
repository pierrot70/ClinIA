const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function resolveApiBase(configured: string, page?: URL): string {
  if (!configured || configured === "/") return "";

  // An older local launcher used the frontend's absolute URL to reach its proxy.
  // Keep that proxy on the tab's origin when the same port is opened by its IP.
  if (page && loopbackHosts.has(page.hostname) && URL.canParse(configured)) {
    const target = new URL(configured);
    if (loopbackHosts.has(target.hostname) && target.protocol === page.protocol &&
        target.port === page.port && target.pathname === "/" && !target.search && !target.hash &&
        !target.username && !target.password) return "";
  }
  return configured.replace(/\/$/, "");
}

export const API_URL = resolveApiBase(import.meta.env.VITE_API_URL || "",
  typeof window === "undefined" ? undefined : new URL(window.location.href));
