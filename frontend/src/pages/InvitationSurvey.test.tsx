import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import SurveyInvitation from "./SurveyInvitation";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

test("switching languages preserves choices and posts localized values only to staging", () => {
    vi.stubGlobal("scrollTo", vi.fn());
    history.replaceState(null, "", "/invitation?lang=en");
    const { container } = render(<SurveyInvitation />);
    const click = (label: string) => fireEvent.click(screen.getByText(label));
    const form = () => container.querySelector("form")!;
    const data = () => new FormData(form());
    click("Answer the three questions");
    click("Next");
    expect(screen.getByRole("alert").textContent).toContain("Please answer");
    click("After 5 minutes");
    click("The doctor");
    click("By internal messaging");
    click("In person");
    click("Yes, gladly");
    click("Next");
    fireEvent.change(screen.getByRole("textbox"), {target: {value: "test@example.com"}});
    expect(form().action).toContain("/invitation/submit/en");
    expect(data().getAll("entry.1707720202")).toEqual(["By internal messaging", "In person"]);
    click("Français");
    expect(form().action).toContain("/invitation/submit/fr");
    expect(data().get("entry.294469484")).toBe("test@example.com");
    expect(data().getAll("entry.1707720202")).toEqual(["Par messagerie interne", "Verbalement, en personne"]);
    click("Retour");
    click("Non, merci");
    click("Suivant");
    click("English");
    expect(data().get("entry.1641102779")).toBe("No, thank you");
    expect(data().has("entry.294469484")).toBe(false);
    expect(data().get("pageHistory")).toBe("0");
});

test("only a confirmed response replaces the review, and the receipt follows the language", async () => {
    vi.stubGlobal("scrollTo", vi.fn());
    const post = vi.fn().mockResolvedValueOnce({ok:true, json:async () => ({recorded:false})})
        .mockResolvedValueOnce({ok:true, json:async () => ({recorded:true})});
    vi.stubGlobal("fetch", post);
    history.replaceState(null, "", "/invitation?lang=en");
    render(<SurveyInvitation />);
    for (const label of ["Answer the three questions","After 5 minutes","The doctor","In person","No, thank you","Next","Submit my answers"]) {
        fireEvent.click(screen.getByText(label));
    }
    expect((await screen.findByRole("alert")).textContent).toContain("could not confirm");
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByText("Submit my answers"));
    expect((await screen.findByRole("status")).textContent).toContain("Thank you");
    fireEvent.click(screen.getByText("Français"));
    expect(screen.getByRole("status").textContent).toContain("Merci");
    expect(post).toHaveBeenCalledTimes(2);
});
