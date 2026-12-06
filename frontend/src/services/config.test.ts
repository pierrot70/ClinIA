import { describe, expect, it, vi } from "vitest";
import { resolveApiBase } from "./config";

describe("API base used for authenticated requests", () => {
  const aliases = ["localhost", "127.0.0.1", "[::1]"];
  it.each(aliases)("keeps login and refresh on the origin of the %s tab", host => {
    const page = new URL(`http://${host}:5174/login`);
    for (const base of ["", "/", ...aliases.map(alias => `http://${alias}:5174/`)]) {
      for (const path of ["/api/auth/login", "/api/auth/refresh"]) {
        expect(new URL(resolveApiBase(base, page) + path, page).href).toBe(page.origin + path);
      }
    }
  });

  it.each(["http://localhost:4002", "https://localhost:5174", "http://localhost:5174/backend",
    "https://api.clinique.example", "/backend"])("honors an explicit API at %s", base => {
    expect(resolveApiBase(base + "/", new URL("http://127.0.0.1:5174"))).toBe(base);
  });

  it("passes a same-origin URL including its query through authenticated fetch", async () => {
    const url = new URL("/api/appointments?day=2026-12-07", window.location.origin);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const { authFetch } = await import("./authService");
      await authFetch(url, { skipTokenRefresh: true });
      expect(fetchMock).toHaveBeenCalledWith(url, expect.objectContaining({ credentials: "include" }));
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("keeps the production default relative and preserves a configured remote API", () => {
    const page = new URL("https://clinique.example/login");
    expect(resolveApiBase("", page)).toBe("");
    expect(resolveApiBase("https://api.clinique.example/", page)).toBe("https://api.clinique.example");
  });
});
