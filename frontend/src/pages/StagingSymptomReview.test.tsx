import React from "react";
import { fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StagingSymptomReview } from "./StagingSymptomReview";
import { consultationRequest } from "../services/consultationApi";
vi.mock("../services/consultationApi", () => ({ consultationRequest: vi.fn() }));

const statement = "Mal de tête et envie de vomir.";
const reload = vi.fn(async () => {});
beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    render(<StagingSymptomReview editable id="visit" busy={false} reload={reload} review={{ statement, history: [] }} />);
    fireEvent.click(screen.getByText("Examiner la nausée déclarée"));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });
it("requires confirmation and keeps all three decisions separate from the rectification", async () => {
    cleanup();
    const stamp = { author: "urgent1", createdAt: "2026-12-26T15:00:00Z" };
    const history = [3,2,1].map(version => ({ ...stamp, version, choice: "clarify" as const, reason: "Motif " + version }));
    const proposedCorrection = "Case cochée par erreur.";
    const props = { editable: true, id: "visit", busy: false, reload };
    const view = render(<StagingSymptomReview {...props} review={{ statement, history, proposedCorrection }} />);
    expect(screen.queryByText(/Rapport d’audit technique/)).toBeNull();
    fireEvent.click(screen.getByText("Ajouter la correction de Clara"));
    const save = screen.getByText("Enregistrer la correction");
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(save);
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(consultationRequest).toHaveBeenCalledWith("/visit/patient-correction", {
        correction: proposedCorrection, version: 3, confirmed: true,
    });
    const correction = { ...stamp, version: 4, correction: proposedCorrection };
    view.rerender(<StagingSymptomReview {...props} review={{ statement, history, correction }} />);
    expect(screen.getByRole("status")).toHaveTextContent(proposedCorrection);
    expect(screen.getByText("Mal de tête seulement.")).toBeVisible();
    expect(screen.queryByText("Réviser ma décision")).toBeNull();
    expect(screen.getAllByText(/Mal de tête et envie de vomir/)[0]).toBeVisible();
    fireEvent.click(screen.getByText(/avant la correction \(3\)/));
    for (const row of history) expect(screen.getByText(row.reason)).toBeVisible();
});
it("opens the fictional trace locally without a write or change to the patient history", () => {
    cleanup();
    const correction = { author: "urgent1", createdAt: "2026-12-26T15:24:58Z", version: 4, correction: "Erreur de case." };
    render(<StagingSymptomReview editable id="visit" busy={false} reload={reload} review={{ statement, history: [], correction }} />);
    const toggle = screen.getByText("Rapport d’audit technique · Simulation");
    expect(screen.getByText(/La règle automatique/)).not.toBeVisible();
    fireEvent.click(toggle);
    expect(screen.getByText(/Document fictif/)).toBeVisible();
    expect(screen.getByText(/La règle automatique/)).toBeVisible();
    expect(screen.getByText(/Quand elle est désactivée/)).toBeVisible();
    fireEvent.click(toggle);
    expect(screen.getByText("Mal de tête seulement.")).toBeVisible();
    expect(consultationRequest).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
});
function choose() {
    fireEvent.click(screen.getByLabelText(/jugée non pertinente/));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Motif fictif  " } });
    fireEvent.click(screen.getByRole("checkbox"));
}
it("requires a reason and a fresh confirmation, without submitting the source or identity", async () => {
    const save = screen.getByText("Confirmer et enregistrer");
    expect(save).toBeDisabled();
    choose();
    expect(save).toBeEnabled();
    fireEvent.change(screen.getByRole("textbox"), {target: { value: "   " }});
    expect(save).toBeDisabled();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    choose();
    fireEvent.click(save);
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(consultationRequest).toHaveBeenCalledWith("/visit/symptom-decisions", {
        choice: "not_relevant", reason: "Motif fictif", confirmed: true, version: 0,
    });
});
it("cancels without saving", () => {
    choose();
    fireEvent.click(screen.getByText("Annuler"));
    expect(consultationRequest).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
});
it("does not report a successful write after a failed or ambiguous request", async () => {
    vi.mocked(consultationRequest).mockRejectedValueOnce(new Error());
    choose();
    fireEvent.click(screen.getByText("Confirmer et enregistrer"));
    expect(await screen.findByRole("alert")).toHaveTextContent("non confirmé");
    expect(screen.getByText("Confirmer et enregistrer")).toBeDisabled();
    expect(reload).not.toHaveBeenCalled();
});
