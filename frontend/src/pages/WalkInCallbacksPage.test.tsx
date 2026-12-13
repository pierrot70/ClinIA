import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WalkInCallbacksPage } from "./WalkInCallbacksPage";

const context = vi.hoisted(() => ({ clinicId: "clinic_A", load: vi.fn(), change: vi.fn() }));
vi.mock("../contexts/ReceptionClinicContext", () => ({
    useReceptionClinic: () => ({ activeClinic: { _id: context.clinicId, nom: context.clinicId }, error: "" }),
}));
vi.mock("../services/receptionWaitlistApi", () => ({ fetchWalkInCallbacks: context.load, changeCallback: context.change }));

const slot = { date: "2026-12-03", time: "09:15" };
const waiting = { data: { availableSlot: null, patients: [] } };
const sms = { entryId: "A", prenom: "Camille", nom: "Fictif", channel: "sms", contact: "514-555-0101" };
const rows = [sms,
    { entryId: "B", prenom: "Bao", nom: "Fictif", channel: "phone", contact: "514-555-0102" },
    { entryId: "C", prenom: "Chloé", nom: "Fictif", channel: "email", contact: "patient-c@example.invalid" },
];
beforeEach(() => { context.clinicId = "clinic_A"; });
afterEach(() => { cleanup(); context.load.mockReset(); context.change.mockReset(); vi.useRealTimers(); });

it("annonce la disponibilité et affiche uniquement la coordonnée préférée de chaque patient", async () => {
    vi.useFakeTimers();
    context.load.mockResolvedValueOnce(waiting).mockResolvedValueOnce({ data: { availableSlot: slot, patients: rows } });
    await act(async () => { render(<WalkInCallbacksPage />); });
    expect(screen.getByText(/Aucun créneau/)).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText(/09:15/)).toBeVisible();
    const contacts = screen.getAllByRole("row").slice(1);
    expect(contacts.map(row => within(row).getAllByRole("cell").slice(0, 2).map(cell => cell.textContent))).toEqual([
        ["SMS", "514-555-0101"], ["Appel téléphonique", "514-555-0102"], ["Courriel", "patient-c@example.invalid"],
    ]);
    context.load.mockResolvedValue(waiting);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Actualiser" })); });
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

it("retire les données de A dès le passage à B et ignore une réponse tardive de A", async () => {
    context.load.mockResolvedValueOnce({ data: { availableSlot: slot, patients: [sms] } });
    const { rerender } = render(<WalkInCallbacksPage />);
    await screen.findByText(sms.contact);
    let resolveA!: (value: unknown) => void;
    context.load.mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));

    context.clinicId = "clinic_B";
    context.load.mockResolvedValueOnce({ data: { availableSlot: slot, patients: [] } });
    rerender(<WalkInCallbacksPage />);
    expect(screen.queryByText(sms.contact)).not.toBeInTheDocument();
    await screen.findByText(/Aucun patient à rappeler/);
    expect(context.load).toHaveBeenLastCalledWith("clinic_B", expect.any(AbortSignal));
    await act(async () => { resolveA({ data: { availableSlot: slot, patients: [sms] } }); });
    expect(screen.queryByText(sms.contact)).not.toBeInTheDocument();
});

it("indique une coordonnée absente et efface les données après un refus de lecture", async () => {
    context.load.mockResolvedValueOnce({ data: { availableSlot: slot, patients: [{ ...sms, contact: null }] } });
    render(<WalkInCallbacksPage />);
    await screen.findByText("Coordonnée manquante");
    context.load.mockResolvedValueOnce({ error: { code: "FORBIDDEN" } });
    fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de charger");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

it("indique le rappel en cours et masque la coordonnée même si la ligne vient d’être prise ailleurs", async () => {
    context.load.mockResolvedValueOnce({ data: { availableSlot: slot, patients: [sms] } })
        .mockResolvedValue({ data: { availableSlot: slot, patients: [{ ...sms, callback: "busy" }] } });
    context.change.mockResolvedValueOnce({ error: { code: "CALLBACK_IN_PROGRESS" } });
    render(<WalkInCallbacksPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Commencer le rappel" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Rappel déjà en cours");
    expect(context.change).toHaveBeenCalledWith("clinic_A", "A", "start");
    expect(await screen.findByRole("cell", { name: "Rappel déjà en cours" })).toBeVisible();
    expect(screen.queryByText(sms.contact)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /le rappel/ })).not.toBeInTheDocument();
});

it("permet à la réception qui a commencé le rappel de le libérer", async () => {
    const free = { data: { availableSlot: slot, patients: [sms] } };
    context.load.mockResolvedValueOnce(free)
        .mockResolvedValueOnce({ data: { availableSlot: slot, patients: [{ ...sms, callback: "mine" }] } })
        .mockResolvedValueOnce(free);
    context.change.mockResolvedValue({ data: { entryId: "A" } });
    render(<WalkInCallbacksPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Commencer le rappel" }));
    expect(await screen.findByText("Vous effectuez ce rappel")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Libérer le rappel" }));
    expect(await screen.findByRole("button", { name: "Commencer le rappel" })).toBeVisible();
    expect(context.change).toHaveBeenLastCalledWith("clinic_A", "A", "release");
});
