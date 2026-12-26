import React from "react";
import { within, render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeI18nContext } from "../contexts/HomeI18nContext";
import { HOME_STRINGS_FR } from "../i18n/homeStrings";
import { CONSULTATION_LABELS, consultationLabels } from "../i18n/consultationLabels";
import { ConsultationsPage } from "./ConsultationsPage";

const api = vi.hoisted(() => vi.fn());
vi.mock("../services/consultationApi", () => ({ consultationRequest: api }));
const detail = {
    aiTools: ["ChatGPT Skydive", "ChatGPT", "Claude"],
    patient: { _id: "patient", prenom: "Test", nom: "Patient" },
    appointment: { _id: "appointment", date: "2030-01-01", time: "11:30", status: "scheduled" },
    notes: [{ _id: "note", note: "Previous doctor's clinical note.", authorUserId: "leroux", author: "Dr-Leroux", createdAt: "2030-01-01" }],
    legacyNote: "Previous clinical history.", fullHistory: true, canAddNote: true, canAcceptCare: true, inCare: false,
};
function Page({ locale }: { locale: string }) {
    return <HomeI18nContext.Provider value={{ locale, strings: HOME_STRINGS_FR, isTranslating: false, setLocaleFromDropdown: vi.fn(), setLocaleFromVoice: vi.fn() }}>
        <ConsultationsPage />
    </HomeI18nContext.Provider>;
}
beforeEach(() => {
    api.mockReset();
    api.mockImplementation(async path => !path ? [detail.appointment] : detail);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("consultation UI", () => {
    it.each(Object.keys(CONSULTATION_LABELS))("changes labels to %s without translating clinical contents", async locale => {
        const { rerender } = render(<Page locale="fr-CA" />);
        fireEvent.click(await screen.findByRole("button", { name: consultationLabels("fr-CA").open }));
        await screen.findByText("Previous doctor's clinical note.");
        rerender(<Page locale={locale} />);
        const t = consultationLabels(locale);
        expect(Object.keys(t).sort()).toEqual(Object.keys(CONSULTATION_LABELS["fr-CA"]).sort());
        expect(Object.values(t).every(value => value.trim())).toBe(true);
        expect(screen.getByRole("heading", { name: t.title })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: t.accept })).toBeInTheDocument();
        expect(screen.getByRole("textbox", { name: t.add })).toHaveAttribute("lang", "en");
        expect(screen.getByText("Previous doctor's clinical note.")).toHaveAttribute("translate", "no");
        expect(screen.getByText("Previous clinical history.")).toHaveAttribute("dir", "ltr");
        expect(api).toHaveBeenCalledTimes(2);
    });
    it("shows both French hints without inserting text and clears the empty history after saving", async () => {
        const t = consultationLabels("fr-CA");
        api.mockResolvedValueOnce([detail.appointment])
            .mockResolvedValueOnce({ ...detail, legacyNote: null, notes: [] })
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce({ ...detail, legacyNote: null });
        render(<Page locale="fr-CA" />);
        fireEvent.click(await screen.findByText(t.open));
        const input = await screen.findByPlaceholderText("Saisissez ici votre nouvelle note de consultation…");
        expect(input).toHaveValue("");
        expect(screen.getByText("Aucune note enregistrée pour cette consultation.")).toBeVisible();
        expect(screen.getByText(t.save)).toBeDisabled();
        fireEvent.change(input, { target: { value: detail.notes[0].note } });
        fireEvent.click(screen.getByText(t.save));
        await screen.findByText(detail.notes[0].note);
        expect(screen.queryByText(t.emptyHistory)).toBeNull();
    });
    it.each([{ legacyNote: "Previous note" }, { fullHistory: false }, { sharedNotesTruncated: true }])(
        "avoids claiming an empty history for %o", async overrides => {
            const t = consultationLabels("fr-CA");
            api.mockResolvedValueOnce([detail.appointment])
                .mockResolvedValueOnce({ ...detail, legacyNote: null, notes: [], ...overrides });
            render(<Page locale="fr-CA" />);
            fireEvent.click(await screen.findByText(t.open));
            await screen.findByRole("textbox");
            expect(screen.queryByText(t.emptyHistory)).toBeNull();
        });
    it("requires fresh approval after edits or changes in declared assistance", async () => {
        const t = consultationLabels("fr-CA");
        api.mockResolvedValueOnce([detail.appointment]).mockResolvedValueOnce({ ...detail, reviewRequired: true });
        render(<Page locale="fr-CA" />);
        fireEvent.click(await screen.findByText(t.open));
        const input = await screen.findByRole("textbox");
        const approve = screen.getByLabelText(t.attest);
        const save = screen.getByText(t.validateAndSave);
        expect(save).toBeDisabled();
        fireEvent.change(input, { target: { value: "Draft" } });
        fireEvent.click(screen.getByLabelText(t.manual));
        fireEvent.click(approve);
        expect(save).toBeEnabled();
        fireEvent.change(input, { target: { value: "Edited" } });
        expect(approve).not.toBeChecked();
        fireEvent.click(approve);
        fireEvent.click(screen.getByLabelText(t.assisted));
        expect(save).toBeDisabled();
        expect(approve).toBeDisabled();
        const menu = screen.getByRole("combobox", {name: t.aiTool});
        expect(menu).toHaveValue("");
        expect(within(menu).getByRole("option", {name: "ChatGPT Skydive"})).toBeInTheDocument();
        expect(screen.queryByLabelText(t.customTool)).toBeNull();
        fireEvent.change(menu, { target: { value: "other" } });
        expect(screen.getByLabelText(t.customTool)).toBeRequired();
        fireEvent.change(screen.getByLabelText(t.customTool), { target: { value: "Test Assistant" } });
        expect(approve).toBeDisabled();
        fireEvent.change(screen.getByLabelText(t.aiModel), { target: { value: "Test 1" } });
        fireEvent.click(approve);
        expect(save).toBeEnabled();
        fireEvent.change(screen.getByLabelText(t.aiModel), { target: { value: "Test 2" } });
        expect(approve).not.toBeChecked();
        fireEvent.click(approve);
        fireEvent.click(save);
        await screen.findByText(t.saved);
        expect(api).toHaveBeenCalledWith("/appointment/notes", { note: "Edited", review: { method: "assisted", confirmed: true, ai: { tool: "Test Assistant", modelVersion: "Test 2" } } });
    });
    it("validates an existing note separately and keeps a pending draft", async () => {
        const t = consultationLabels("fr-CA");
        const old = { ...detail.notes[0], source: "CONSULTATION", canValidate: true };
        const review = { method: "assisted", validator: "urgent1", validatedAt: "2026-12-26T16:00:00Z" };
        api.mockResolvedValueOnce([detail.appointment]).mockResolvedValueOnce({ ...detail, reviewRequired: true, notes: [old] })
            .mockResolvedValueOnce({}).mockResolvedValueOnce({ ...detail, reviewRequired: true, notes: [{ ...old, review }] });
        render(<Page locale="fr-CA" />);
        fireEvent.click(await screen.findByText(t.open));
        fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Draft" } });
        const toggle = screen.getByText(t.validateNote, {selector:"summary"});
        fireEvent.click(toggle);
        const form = toggle.parentElement!;
        fireEvent.click(form.querySelector("input[type=radio]")!);
        fireEvent.change(within(form).getByLabelText(t.aiTool), {target:{value:"ChatGPT Skydive"}});
        fireEvent.click(within(form).getByLabelText(t.unknownVersion));
        fireEvent.click(within(form).getByLabelText(t.attest));
        fireEvent.click(form.querySelector("button")!);
        expect(await screen.findByText("urgent1")).toBeVisible();
        expect(screen.getByText(t.assisted, {selector:"strong"})).toBeVisible();
        expect(screen.getByRole("textbox")).toHaveValue("Draft");
        expect(api).toHaveBeenCalledWith("/appointment/notes/note/validation", { method: "assisted", confirmed: true, ai:{tool:"ChatGPT Skydive",modelVersion:null} });
        expect(api.mock.calls.some(([path]) => path === "/appointment/notes")).toBe(false);
    });
    it("confirms a separate addendum, resets approval after edits and preserves both the note and draft", async () => {
        const t = consultationLabels("fr-CA");
        const review = { method: "manual", validator: "urgent1", validatedAt: "2026-12-26T15:57:15Z" };
        const entry = { ...detail.notes[0], source: "CONSULTATION", canAppend: true, review };
        const addition = { ...review, number: 1, method: "assisted", reason: "Clarification", text: "Synthetic text" };
        const data = { ...detail, reviewRequired: true, notes: [entry] };
        api.mockResolvedValueOnce([detail.appointment]).mockResolvedValueOnce(data)
            .mockResolvedValueOnce({number:1}).mockResolvedValueOnce({...data, notes:[{...entry,addenda:[addition]}]});

        render(<Page locale="fr-CA" />);
        fireEvent.click(await screen.findByText(t.open));
        fireEvent.change(await screen.findByRole("textbox"), {target:{value:"Unsaved draft"}});
        const dialog = screen.getByRole("dialog", { hidden: true }) as HTMLDialogElement;
        const show = dialog.showModal = vi.fn(() => { dialog.open = true; });
        fireEvent.click(screen.getByText(t.appendNote));
        expect(show).toHaveBeenCalledOnce();
        const popup = within(screen.getByRole("dialog"));
        const save = popup.getByText(t.saveAddition);
        expect(save).toBeDisabled();
        fireEvent.change(popup.getByLabelText(t.additionReason), {target:{value:addition.reason}});
        fireEvent.change(popup.getByLabelText(t.additionText), {target:{value:"First"}});
        fireEvent.click(popup.getByLabelText(t.assisted));
        const menu = popup.getByRole("combobox", { name: t.aiTool });
        fireEvent.change(menu, {target:{value:"other"}});
        fireEvent.change(popup.getByLabelText(t.customTool), {target:{value:"Test Assistant"}});
        fireEvent.click(popup.getByLabelText(t.unknownVersion));
        fireEvent.click(popup.getByLabelText(t.approveAddition));
        expect(save).toBeEnabled();
        fireEvent.change(menu, {target:{value:"Claude"}});
        expect(popup.queryByLabelText(t.customTool)).toBeNull();
        expect(popup.getByLabelText(t.unknownVersion)).not.toBeChecked();
        expect(popup.getByLabelText(t.approveAddition)).not.toBeChecked();
        expect(save).toBeDisabled();
        fireEvent.change(popup.getByLabelText(t.aiModel), {target:{value:"Test 3"}});
        fireEvent.click(popup.getByLabelText(t.approveAddition));
        expect(save).toBeEnabled();
        fireEvent.change(popup.getByLabelText(t.additionText), {target:{value:addition.text}});
        expect(save).toBeDisabled();
        expect(api).toHaveBeenCalledTimes(2);
        fireEvent.click(popup.getByLabelText(t.approveAddition));
        fireEvent.click(save);
        expect(await screen.findByText(addition.text, { selector: "p" })).toBeVisible();
        expect(screen.getByText(entry.note)).toBeVisible();
        expect(screen.getByRole("textbox", { name: t.add })).toHaveValue("Unsaved draft");
        expect(api).toHaveBeenCalledWith("/appointment/notes/note/addenda", {
            previous:0, reason:addition.reason, text:addition.text, review:{method:"assisted",confirmed:true,ai:{tool:"Claude",modelVersion:"Test 3"}},
        });
    });
    it.each([null, 1])("declares AI separately for a historical entry %s", async number => {
        const t = consultationLabels("fr-CA");
        const review = { method: "assisted", validator: "urgent1", validatedAt: "2026-12-26T15:57:15Z" };
        const row = { ...review, number: 1, text: "Clarification", reason: "Test" };
        const entry = { ...detail.notes[0], source: "CONSULTATION", canAppend: true, review, addenda: [row] };
        const data = { ...detail, reviewRequired: true, notes: [entry] };
        const ai = { tool: "ChatGPT Skydive", modelVersion: null };
        const recorded = { ai: { ...ai, declaredBy: "urgent1", declaredAt: "2026-12-26T16:15:00Z" } };
        const updated = number === null ? { ...entry, review: { ...review, ...recorded } }
            : { ...entry, addenda: [{ ...row, ...recorded }] };
        api.mockResolvedValueOnce([detail.appointment]).mockResolvedValueOnce(data)
            .mockResolvedValueOnce({recorded:true}).mockResolvedValueOnce({...data, notes:[updated]});
        render(<Page locale="fr-CA" />);
        fireEvent.click(await screen.findByText(t.open));
        const toggle = await screen.findByText(t.specifyAI+" · "+(number === null ? t.originalNote : t.addendum+" 1"));
        fireEvent.click(toggle);
        const box = within(toggle.parentElement!);
        expect(box.getByText(t.saveAI)).toBeDisabled();
        fireEvent.change(box.getByLabelText(t.aiTool), {target:{value:ai.tool}});
        fireEvent.click(box.getByLabelText(t.unknownVersion));
        fireEvent.click(box.getByLabelText(t.confirmAI));
        fireEvent.click(box.getByText(t.saveAI));
        expect(await screen.findByText(ai.tool, { selector: "bdi" })).toBeVisible();
        expect(screen.getByText(t.aiNotRecorded)).toBeVisible();
        expect(api).toHaveBeenCalledWith("/appointment/notes/note/ai-declaration", { number, ai, confirmed:true });
    });
    it("adds a separate note without accepting permanent care", async () => {
        const t = consultationLabels("en-CA");
        render(<Page locale="en-CA" />);
        fireEvent.click(await screen.findByRole("button", { name: t.open }));
        fireEvent.change(await screen.findByRole("textbox"), { target: { value: "My new note." } });
        fireEvent.click(screen.getByRole("button", { name: t.save }));
        await screen.findByText(t.saved);
        expect(api).toHaveBeenCalledWith("/appointment/notes", { note: "My new note." });
        expect(api.mock.calls.some(([path]) => path?.includes("accept-care"))).toBe(false);
        expect(screen.queryByRole("button", { name: /edit|delete/i })).not.toBeInTheDocument();
    });
    it("requires explicit confirmation before accepting care", async () => {
        const t = consultationLabels("en-CA");
        const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
        render(<Page locale="en-CA" />);
        fireEvent.click(await screen.findByRole("button", { name: t.open }));
        fireEvent.click(await screen.findByRole("button", { name: t.accept }));
        expect(confirm).toHaveBeenCalledWith(t.confirm);
        expect(api).toHaveBeenCalledTimes(2);
        confirm.mockReturnValue(true);
        fireEvent.click(screen.getByRole("button", { name: t.accept }));
        await waitFor(() => expect(api).toHaveBeenCalledWith("/appointment/accept-care", {}));
        await screen.findByText(t.saved);
    });
    it("removes clinical content when a refresh loses authorization", async () => {
        const t = consultationLabels("en-CA");
        render(<Page locale="en-CA" />);
        fireEvent.click(await screen.findByRole("button", { name: t.open }));
        await screen.findByText("Previous doctor's clinical note.");
        api.mockRejectedValue(new Error("FORBIDDEN"));
        fireEvent.click(screen.getByRole("button", { name: t.refresh }));
        await screen.findByRole("alert");
        expect(screen.queryByText("Previous doctor's clinical note.")).not.toBeInTheDocument();
    });
    it.each(Object.keys(CONSULTATION_LABELS))("explains the 500-note limit only when the server flags truncation in %s", async locale => {
        api.mockImplementation(async path => !path ? [detail.appointment] : {...detail, sharedNotesTruncated:true});
        render(<Page locale={locale}/>);
        const t=consultationLabels(locale);
        expect(screen.queryByText(t.sharedNotesTruncated)).not.toBeInTheDocument();
        fireEvent.click(await screen.findByRole("button",{name:t.open}));
        expect(await screen.findByText(t.sharedNotesTruncated)).toHaveAttribute("role","status");
        expect(screen.getByText("Previous doctor's clinical note.")).toHaveAttribute("translate","no");
        expect(screen.getByText("Dr-Leroux")).toBeVisible();
        expect(api).toHaveBeenCalledTimes(2);
    });
    it.each([false,undefined])("does not invent a truncation warning for legacy/complete response %s",async sharedNotesTruncated=>{
        api.mockImplementation(async path=>!path?[detail.appointment]:{...detail,sharedNotesTruncated});
        const t=consultationLabels("en-CA");render(<Page locale="en-CA"/>);
        fireEvent.click(await screen.findByRole("button",{name:t.open}));
        await screen.findByText("Previous doctor's clinical note.");
        expect(screen.queryByText(t.sharedNotesTruncated)).not.toBeInTheDocument();
        expect(api).toHaveBeenCalledTimes(2);
    });

});

it("refreshes the staging summary after each confirmed decision without rewriting the original or earlier reasons", async () => {
    const statement = "J’ai mal à la tête et j’ai envie de vomir.";
    const history: { version: number; choice: string; reason: string; author: string; createdAt: string }[] = [];
    api.mockImplementation(async (path, body) => {
        if (!path) return [detail.appointment];
        if (body) {
            history.unshift({ ...body, version: history.length + 1, author: "urgent1", createdAt: "2026-12-26T15:00:00Z" });
            return { version: history.length };
        }
        return { ...detail, symptomReview: { statement, history: [...history] } };
    });
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    render(<Page locale="fr-CA" />);
    fireEvent.click(await screen.findByRole("button", { name: consultationLabels("fr-CA").open }));
    await screen.findByText("Résumé proposé · À vérifier");
    const scenarios: [RegExp, string][] = [
        [/jugée non pertinente/, "Mal de tête."],
        [/Conserver la nausée/, "Mal de tête et nausée."],
        [/À clarifier avec le patient/, "Mal de tête. Nausée signalée, à clarifier avec la patiente."],
    ];
    for (const [index, [label, summary]] of scenarios.entries()) {
        const area = () => screen.getByRole("region", { name: "Résumé de la consultation" });
        const before = area().textContent;
        fireEvent.click(screen.getByText(index ? "Réviser ma décision" : "Examiner la nausée déclarée"));
        fireEvent.click(screen.getByLabelText(label));
        fireEvent.change(screen.getByLabelText(/Pourquoi ce choix/), { target: { value: "Motif " + index } });
        fireEvent.click(screen.getByRole("checkbox"));
        expect(area().textContent).toBe(before);
        fireEvent.click(screen.getByText("Confirmer et enregistrer"));
        await screen.findByText("Résumé de la consultation · Décision " + (index + 1));
        expect(area().querySelector("p")?.textContent).toBe(summary);
        expect(screen.getByText("« " + statement + " »", { selector: "section > blockquote" })).toBeVisible();
        if (index) {
            fireEvent.click(screen.getByText(/Décisions précédentes/));
            expect(screen.getByText("Motif 0")).toBeVisible();
        }
    }
    expect(history).toHaveLength(3);
});
