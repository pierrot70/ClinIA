import { SPECIALTIES } from "../data/specialties";
import { UI_LOCALES } from "../i18n/uiLocales";
import { appointmentSpecialtyLabel } from "../i18n/appointmentSpecialtyLabels";
import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { HomeI18nContext } from "../contexts/HomeI18nContext";
import { HOME_STRINGS_FR } from "../i18n/homeStrings";
import { UI_LABELS_FR as labels } from "../i18n/uiLabels.fr";
import { getLocalUiTranslation } from "../i18n/localUiTranslations";
import { AppointmentsListPage } from "./AppointmentsList";
import { installNativeDialogTestSupport } from "../testUtils/nativeDialog";

const api = vi.hoisted(() => ({ list: vi.fn(), late: vi.fn(), update: vi.fn(), clinics: vi.fn(), specialists: vi.fn() }));
vi.mock("../hooks/useAuth", () => ({ useAuth: () => ({ user: { role: "MEDECIN" } }) }));
vi.mock("../services/appointmentsApi", () => ({
    recordLateArrival: api.late, fetchAppointmentsPaginated: api.list, updateAppointmentStatus: api.update,
    fetchAvailableSlots: vi.fn(), fetchRescheduleRecommendation: vi.fn(), rescheduleAppointment: vi.fn(),
    requestSpecialistAvailability: vi.fn(), fetchSpecialistAvailabilityRequests: vi.fn(),
    resolveSpecialistAvailabilityRequest: vi.fn(), updateAppointmentSchedule: vi.fn(),
}));
vi.mock("../services/cliniqueApi", () => ({ fetchCliniquesPaginated: api.clinics }));
vi.mock("../services/specialistsApi", () => ({ fetchSpecialistsPaginated: api.specialists }));

function Page({ locale }: { locale: string }) {
    return <MemoryRouter><HomeI18nContext.Provider value={{ locale, strings: HOME_STRINGS_FR,
        isTranslating: false, setLocaleFromDropdown: vi.fn(), setLocaleFromVoice: vi.fn() }}>
        <AppointmentsListPage />
    </HomeI18nContext.Provider></MemoryRouter>;
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const meta = { page: 1, limit: 10, total: 1, totalPages: 1 };
    api.clinics.mockResolvedValue({ data: { data: [{ _id: "synthetic-clinic", nom: "Clinique synthétique" }], meta } });
    api.specialists.mockResolvedValue({ data: { data: [], meta } });
    api.list.mockResolvedValue({ data: { data: [{ _id: "synthetic-appointment", patientName: "Patient synthétique",
        specialist: "synthetic-specialist", clinique: "synthetic-clinic", date: "2026-10-10", time: "10:00", status: "scheduled" }], meta } });
    api.update.mockResolvedValue({ data: {}, meta: { writeVerification: { status: "CONFIRMED", verificationId: "SYNTHETIC-RECEIPT-123" } } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("appointment feedback follows the selected language", () => {
    it("unlocks absence at the clinic start minute without reloading the list", async () => {
        vi.useFakeTimers();
        try {
            // The fixture is scheduled in Toronto, where daylight saving time is active.
            vi.setSystemTime(new Date("2026-10-10T13:59:59.999Z"));
            await act(async () => { render(<Page locale="fr-CA" />); });
            const button = screen.getByRole("button", { name: "Patient absent" });
            expect(button).toBeDisabled();
            expect(button).toHaveAccessibleDescription("Absence possible à partir de l’heure du rendez-vous.");
            fireEvent.click(button);
            expect(window.confirm).not.toHaveBeenCalled();
            expect(api.update).not.toHaveBeenCalled();
            const reads = api.list.mock.calls.length;
            await act(async () => { await vi.advanceTimersByTimeAsync(1); });
            expect(button).toBeEnabled();
            expect(api.list.mock.calls).toHaveLength(reads);
        } finally { vi.useRealTimers(); }
    });

    it("updates the confirmation and receipt wording after saving while retaining identifiers", async () => {
        const { rerender } = render(<Page locale="fr-CA" />);
        const row = await screen.findByRole("row", { name: /Patient synthétique/ });
        fireEvent.click(within(row).getByRole("button", { name: labels.appointmentsList.actions.markCompleted }));
        const toast = await screen.findByRole("status");
        for (const locale of ["fr-CA", "en-CA", "es"]) {
            rerender(<Page locale={locale} />);
            expect(toast).toHaveTextContent(getLocalUiTranslation(labels.appointmentsList.feedback.completed, locale)!);
            expect(toast).toHaveTextContent(getLocalUiTranslation(labels.pageUi.verificationNumber, locale)!);
            expect(toast).toHaveTextContent("SYNTHETIC-RECEIPT-123");
            expect(screen.getByRole("cell", { name: "Patient synthétique" })).toBeInTheDocument();
            expect(screen.getByRole("cell", { name: "Clinique synthétique" })).toBeInTheDocument();
        }
        expect(api.update).toHaveBeenCalledExactlyOnceWith("synthetic-appointment", "completed");
    });

    it("localizes an unknown server error instead of displaying French prose", async () => {
        api.update.mockResolvedValue({ error: { code: "INTERNAL_ERROR", message: "Erreur serveur synthétique non répertoriée" } });
        render(<Page locale="en-CA" />);
        const row = await screen.findByRole("row", { name: /Patient synthétique/ });
        fireEvent.click(within(row).getByRole("button", { name: "Complete" }));
        const toast = await screen.findByRole("status");
        expect(toast).toHaveTextContent(getLocalUiTranslation(labels.generalUi.error, "en-CA")!);
        expect(screen.queryByText("Erreur serveur synthétique non répertoriée")).not.toBeInTheDocument();
    });
});

describe("in-app appointment cancellation", () => {
    it.each([
        ["patient", labels.appointmentsList.actions.cancelPatient, labels.appointmentsList.feedback.confirmCancelledPatient],
        ["clinic_emergency", labels.appointmentsList.actions.cancelClinicEmergency, labels.appointmentsList.feedback.confirmCancelledClinicEmergency],
    ] as const)("waits for explicit confirmation of a %s cancellation", async (reason, action, question) => {
        const restoreDialog = installNativeDialogTestSupport();
        try {
            render(<Page locale="fr-CA" />);
            const row = await screen.findByRole("row", { name: /Patient synth/ });
            const trigger = within(row).getByRole("button", { name: action });

            fireEvent.click(trigger);
            const dialog = screen.getByRole("dialog", { name: question });
            expect(dialog).toHaveTextContent("Clinique synthétique");
            expect(api.update).not.toHaveBeenCalled();

            fireEvent.click(within(dialog).getByRole("button", { name: labels.pageUi.annuler }));
            expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
            expect(trigger).toHaveFocus();
            expect(api.update).not.toHaveBeenCalled();

            fireEvent.click(trigger);
            fireEvent(screen.getByRole("dialog", { name: question }), new Event("cancel", { cancelable: true }));
            expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
            expect(api.update).not.toHaveBeenCalled();

            fireEvent.click(trigger);
            fireEvent.click(within(screen.getByRole("dialog", { name: question }))
                .getByRole("button", { name: labels.auth.sensitiveAction.confirm }));
            const toast = await screen.findByRole("status");
            expect(toast).toHaveTextContent("SYNTHETIC-RECEIPT-123");
            expect(api.update).toHaveBeenCalledExactlyOnceWith("synthetic-appointment", "cancelled", reason);
            expect(window.confirm).not.toHaveBeenCalled();
        } finally {
            cleanup();
            restoreDialog();
        }
    });
});

describe("appointment list specialty translations", () => {
    function mockSpecialties() {
        const meta = { page: 1, limit: 10, total: 9, totalPages: 1 };
        api.specialists.mockResolvedValue({ data: { data: SPECIALTIES.map((specialite, i) => ({ _id: `specialist-${i}`,
            prenom: `First${i}`, nom: `Last${i}`, numero_medecin: `SYNTHETIC-${i}`, specialite })), meta } });
        api.list.mockResolvedValue({ data: { data: SPECIALTIES.map((_, i) => ({ _id: `appointment-${i}`,
            patientName: `Synthetic patient ${i}`, specialist: `specialist-${i}`, clinique: "synthetic-clinic",
            date: "2026-10-17", time: "10:00", status: "scheduled" })), meta } });
    }
    it.each(UI_LOCALES)("translates specialties in rows and specialist filter options in %s", async locale => {
        mockSpecialties();
        render(<Page locale={locale} />);
        for (const [index, specialty] of SPECIALTIES.entries()) {
            const name = appointmentSpecialtyLabel(specialty, locale);
            const option = await screen.findByRole("option", { name: `First${index} Last${index} — ${name}` });
            expect(option).toHaveValue(`specialist-${index}`);
            const row = await screen.findByRole("row", { name: new RegExp(`Synthetic patient ${index}`) });
            expect(within(row).getByRole("cell", { name })).toBeVisible();
        }
        expect(api.update).not.toHaveBeenCalled();
    });
    it("preserves the specialist identifier when switching language and filtering appointments", async () => {
        mockSpecialties();
        const { rerender } = render(<Page locale="en-CA" />);
        const option = await screen.findByRole("option", { name: "First1 Last1 — Emergency Physician" });
        const select = option.closest("select")!;
        fireEvent.change(select, { target: { value: "specialist-1" } });
        rerender(<Page locale="ja" />);
        expect(select).toHaveValue("specialist-1");
        expect(screen.getByRole("option", { name: "First1 Last1 — 救急医" })).toHaveProperty("selected", true);
        await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ specialist: "specialist-1" })));
        expect(api.update).not.toHaveBeenCalled();
    });
});

it("only offers late arrival after the clinic minute and reloads the reordered appointment", async () => {
    vi.useFakeTimers();
    try {
        vi.setSystemTime(new Date("2026-10-10T14:00:00Z"));
        await act(async () => { render(<Page locale="fr-CA" />); });
        expect(screen.queryByRole("button", { name: "Arrivé en retard" })).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
        api.late.mockResolvedValue({ data: {}, meta: {} });
        const result = await api.list.mock.results[0].value;
        api.list.mockResolvedValue({ data: { ...result.data, data: [{ ...result.data.data[0], time: "16:15",
            lateArrival: { originalTime: "10:00", arrivedAt: new Date().toISOString(), state: "queued" } }] } });
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Arrivé en retard" })); });
        expect(api.late).toHaveBeenCalledWith("synthetic-appointment", "arrive");
        expect(screen.getByText(/Déplacé en fin de journée/)).toBeVisible();
        expect(screen.queryByRole("button", { name: "Patient absent" })).toBeNull();
        expect(api.update).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
});

it("presents the physician with two explicit choices for the last late patient", async () => {
    const result = await api.list();
    api.list.mockResolvedValue({ data: { ...result.data, data: [{ ...result.data.data[0],
        lateArrival: { originalTime: "10:00", arrivedAt: "2026-10-10T14:15:00Z", state: "decision" } }] } });
    api.late.mockResolvedValue({ data: {}, meta: {} });
    render(<Page locale="fr-CA" />);
    const button = await screen.findByRole("button", { name: "Recevoir le patient" });
    expect(screen.getByRole("button", { name: "Patient absent" })).toBeVisible();
    expect(api.update).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(api.late).toHaveBeenCalledWith("synthetic-appointment", "receive"));
});
