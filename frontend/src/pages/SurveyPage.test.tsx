import { render, screen, fireEvent, act } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { SurveyPage } from "./SurveyPage";

const auth = vi.hoisted(() => ({ user: { id: "a", role: "ADMIN" }, isAuthenticated: true, authFetch: vi.fn() }));
vi.mock("../hooks/useAuth", () => ({ useAuth: () => auth }));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it.each(["MEDECIN", "USER", "IPS", "RECEPTION"])("denies survey access to %s", role => {
    auth.user.role = role;
    const { container } = render(<SurveyPage />);
    expect(container.childElementCount).toBe(0);
    expect(auth.authFetch).not.toHaveBeenCalled();
});

it.each(["ADMIN", "SUPERADMIN"])("polls and filters trials for %s", async role => {
    vi.useFakeTimers();
    auth.user.role = role;
    const all = { total: 11, counts: [[5,2,1,1,1,1],[6,2,1,1,1],[6,2,1,1,1,1]] };
    const data = { readAt: Date.now(), all, live: { total: 0, counts: [] } };
    auth.authFetch.mockResolvedValue({ ok: true, json: async () => ({ data }) });
    const { unmount } = render(<SurveyPage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("0 réponse")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByText("11 réponses")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(3);
    expect(screen.getAllByText(/54,5\s*%/)).toHaveLength(4);
    fireEvent.click(screen.getByText("Nombre"));
    expect(screen.getAllByText("6")).toHaveLength(4);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByText("Aucune réponse hors essai.")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(auth.authFetch).toHaveBeenCalledTimes(2);
    unmount();
    await vi.advanceTimersByTimeAsync(60000);
    expect(auth.authFetch).toHaveBeenCalledTimes(2);
});

it("refreshes both language totals and preserves the trial filter", async () => {
    vi.useFakeTimers();
    auth.user.role = "ADMIN";
    const response = (n: number) => ({ ok: true, json: async () => ({ data: {
        readAt: Date.now(), byLanguage: [1,n],
        all: { total: 1+n, counts: [[1,n,0,0,0,0],[1,n,0,0,0],[1,n,0,0,0,0]] },
        live: { total: 0, counts: [] },
    } }) });
    auth.authFetch.mockResolvedValueOnce(response(0)).mockResolvedValue(response(1));
    render(<SurveyPage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("1 réponse")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(screen.getByText("2 réponses")).toBeTruthy();
    expect(screen.getByText("FR · 1 EN · 1")).toBeTruthy();
    expect(screen.getAllByText(/50\s*%/)).toHaveLength(9);
    fireEvent.click(screen.getByRole("checkbox"));
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(screen.getByText("0 réponse")).toBeTruthy();
});
