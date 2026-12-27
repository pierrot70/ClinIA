import React from "react";
import { fireEvent, render as renderWithLocale, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { MfaRequiredError, MfaVerificationError } from "../services/authService";
import { UI_LOCALES } from "../i18n/uiLocales";
import { getLocalUiTranslation } from "../i18n/localUiTranslations";
import { UI_LABELS_FR, stagingMfa } from "../i18n/uiLabels.fr";
import { HomeI18nContext } from "../contexts/HomeI18nContext";

const language = vi.hoisted(() => ({ locale: "fr" }));

const auth = vi.hoisted(() => ({
    completeMfaLogin: vi.fn(),
    isAuthenticated: false,
    login: vi.fn(),
    logout: vi.fn(),
    passwordResetRequired: false,
    mustChangePasswordOnNextLogin: false,
    registerSelf: vi.fn(),
    user: null as null | { id: string; email: string; role: "SUPERADMIN" },
}));

vi.mock("../hooks/useAuth", () => ({
    useAuth: () => ({
        ...auth,
        user: auth.user,
    }),
}));


import LoginPage from "./LoginPage";

function render(ui: React.ReactElement) {
    return renderWithLocale(ui, { wrapper: ({ children }) =>
        <HomeI18nContext.Provider value={{ locale: language.locale } as any}>{children}</HomeI18nContext.Provider> });
}

describe("LoginPage MFA recovery codes", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        language.locale = "fr";
        window.sessionStorage.clear();
        auth.isAuthenticated = false;
        auth.user = null;
        auth.login.mockRejectedValue(
            new MfaRequiredError({
                mfaChallenge: "mfa-enrollment-challenge",
                enrollmentRequired: true,
                manualEntryKey: "TESTMFASECRET",
            })
        );
        auth.completeMfaLogin.mockImplementation(async () => {
            auth.isAuthenticated = true;
            auth.user = {
                id: "user-1",
                email: "local-medecin@clinia.test",
                role: "SUPERADMIN",
            };
            return {
                session: {
                    accessToken: "access-token",
                    user: auth.user,
                },
                recoveryCodes: ["RECOVERY-ONE", "RECOVERY-TWO"],
            };
        });
    });

    it.each(UI_LOCALES)("renders SMS actions, errors and device choice in %s",async locale=>{
        language.locale=locale;
        const translated=(source:string)=>getLocalUiTranslation(source,locale)!;
        const api=await import("../services/authService");
        const send=vi.spyOn(api,"sendStageSms").mockResolvedValueOnce("disabled").mockResolvedValueOnce("sent").mockResolvedValueOnce("busy");
        try {
            auth.login.mockRejectedValueOnce(new MfaRequiredError({mfaChallenge:"test",smsTarget:"••• 0123",enrollmentRequired:false}));
            render(<MemoryRouter><LoginPage /></MemoryRouter>);
            expect(screen.getByRole("combobox")).toHaveValue(locale);
            fireEvent.submit(document.querySelector("form")!);
            const button=await screen.findByText(translated(stagingMfa.send));
            expect(screen.getByText(translated(stagingMfa.target))).toBeInTheDocument();
            fireEvent.click(button);
            expect(await screen.findByText(translated(stagingMfa.disabled))).toBeInTheDocument();
            fireEvent.click(button);
            const field=await screen.findByLabelText(translated(stagingMfa.code));
            expect(screen.getByLabelText(translated(stagingMfa.remember))).not.toBeChecked();
            expect(screen.getByText(translated(stagingMfa.warning))).toBeInTheDocument();
            expect(screen.getByText(translated(stagingMfa.addTotp))).toBeInTheDocument();
            fireEvent.click(screen.getByText(translated(stagingMfa.resend)));
            expect(send).toHaveBeenLastCalledWith("test",locale);
            expect(await screen.findByText(translated(stagingMfa.busy))).toBeInTheDocument();
            fireEvent.submit(document.querySelector("form")!);
            expect(await screen.findByText(translated(stagingMfa.digits))).toBeInTheDocument();
            fireEvent.change(field,{target:{value:"123456"}});
            auth.completeMfaLogin.mockRejectedValueOnce(new MfaVerificationError("INVALID_MFA_CHALLENGE","expired"));
            fireEvent.submit(document.querySelector("form")!);
            expect(await screen.findByText(translated(UI_LABELS_FR.loginPage.mfa.challengeExpiredRestart))).toBeInTheDocument();
        }finally{send.mockRestore();}
    });

    it("keeps the SMS challenge when switching from French to English",async()=>{
        const api=await import("../services/authService");
        const send=vi.spyOn(api,"sendStageSms").mockResolvedValue("sent");
        try{
            auth.login.mockRejectedValueOnce(new MfaRequiredError({mfaChallenge:"test",smsTarget:"••• 0123",enrollmentRequired:false}));
            function TestLocale(){
                const [locale,setLocale]=React.useState("fr-CA");
                return <HomeI18nContext.Provider value={{locale,setLocaleFromDropdown:async(value:string)=>{
                    language.locale=value;setLocale(value);
                }} as any}><MemoryRouter><LoginPage loginTest/></MemoryRouter></HomeI18nContext.Provider>;
            }
            render(<TestLocale/>);
            fireEvent.submit(document.querySelector("form")!);
            fireEvent.click(await screen.findByText("Demander un code"));
            fireEvent.change(await screen.findByLabelText("Code de validation"),{target:{value:"123"}});
            fireEvent.submit(document.querySelector("form")!);
            expect(await screen.findByText(stagingMfa.digits)).toBeInTheDocument();
            fireEvent.change(screen.getByRole("combobox"),{target:{value:"en-CA"}});
            expect(await screen.findByLabelText("Verification code")).toHaveValue("123");
            expect(screen.getByText("Enter the six-digit code.")).toBeInTheDocument();
            expect(screen.queryByText(stagingMfa.digits)).not.toBeInTheDocument();
            expect(send).toHaveBeenCalledOnce();
            expect(send).toHaveBeenCalledWith("test","fr-CA");
            fireEvent.click(screen.getByText("Resend code"));
            await waitFor(()=>expect(send).toHaveBeenLastCalledWith("test","en-CA"));
            await waitFor(()=>expect(screen.getByLabelText("Verification code")).toHaveValue(""));
        }finally{send.mockRestore();}
    });

    it("offers SMS after password and requires explicit device opt-in",async()=>{
        const api=await import("../services/authService");
        const send=vi.spyOn(api,"sendStageSms").mockResolvedValue("sent");
        try{
            auth.login.mockRejectedValueOnce(new MfaRequiredError({mfaChallenge:"test",smsTarget:"••• 0123",enrollmentRequired:false}));
            render(<MemoryRouter><LoginPage /></MemoryRouter>);
            fireEvent.submit(document.querySelector("form")!);
            fireEvent.click(await screen.findByText("Demander un code"));
            const field=await screen.findByLabelText("Code de validation");
            expect(send).toHaveBeenCalledWith("test","fr-CA");
            expect(field).toHaveAttribute("autocomplete","one-time-code");
            const trust=screen.getByLabelText(/Ne plus demander/);
            expect(trust).not.toBeChecked();
            fireEvent.click(trust);
            fireEvent.change(field,{target:{value:"123456"}});
            auth.completeMfaLogin.mockRejectedValueOnce(new Error("test"));
            fireEvent.submit(document.querySelector("form")!);
            await waitFor(()=>expect(auth.completeMfaLogin).toHaveBeenCalledWith(expect.objectContaining({method:"sms",rememberDevice:true}),"123456"));
        } finally {send.mockRestore();}
    });

    it.each(UI_LOCALES)("renders credential and MFA error states in %s with mocked authentication", async locale => {
        language.locale = locale;
        const copy = UI_LABELS_FR.loginPage;
        const translated = (source: string) => getLocalUiTranslation(source, locale)!;
        auth.login.mockRejectedValue(new Error(copy.errors.invalidCredentials));
        render(<MemoryRouter><LoginPage /></MemoryRouter>);
        fireEvent.submit(document.querySelector("form")!);
        expect(await screen.findByText(translated(copy.errors.invalidCredentials))).toBeInTheDocument();
        auth.login.mockRejectedValue(new MfaRequiredError({ mfaChallenge: "synthetic", enrollmentRequired: false }));
        fireEvent.submit(document.querySelector("form")!);
        expect(await screen.findByText(translated(copy.mfa.title))).toBeInTheDocument();
        expect(screen.getByText(translated(copy.mfa.description))).toBeInTheDocument();
        expect(screen.getByLabelText(translated(copy.mfa.codeLabel))).toBeInTheDocument();
        auth.completeMfaLogin.mockRejectedValue(new MfaVerificationError("INVALID_MFA_CODE", copy.errors.invalidMfaCode));
        fireEvent.submit(document.querySelector("form")!);
        expect(await screen.findByText(translated(copy.errors.invalidMfaCode))).toBeInTheDocument();
        expect(screen.getByRole("button", { name: translated(copy.mfa.verify) })).toBeInTheDocument();
    });

    it("passes an existing password over 72 bytes to login unchanged", async () => {
        const password = "é".repeat(64);
        render(<MemoryRouter><LoginPage /></MemoryRouter>);
        fireEvent.change(screen.getByLabelText("Identifiant (courriel ou nom d'utilisateur)"), {
            target: { value: "legacy@clinia.test" },
        });
        fireEvent.change(screen.getByLabelText("Mot de passe"), { target: { value: password } });
        fireEvent.click(screen.getByRole("button", { name: "Se connecter" }));
        await waitFor(() => expect(auth.login).toHaveBeenCalledWith({ email: "legacy@clinia.test", password }));
    });

    it("shows a full-screen explanation when a newer sign-in replaced this session", async () => {
        window.sessionStorage.setItem(
            "clinia.auth.security_notice",
            JSON.stringify({
                code: "SESSION_REPLACED",
                message: "Cette session a ete remplacee.",
            })
        );

        render(
            <MemoryRouter initialEntries={["/login"]}>
                <Routes>
                    <Route path="/login" element={<LoginPage />} />
                </Routes>
            </MemoryRouter>
        );

        expect(await screen.findByRole("alertdialog")).toHaveTextContent(
            "Une connexion plus recente a remplace cette session."
        );

        fireEvent.click(
            screen.getByRole("button", { name: "Se reconnecter avec MFA" })
        );

        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Se connecter" })).toBeInTheDocument();
    });

    it("shows recovery codes before redirecting after a successful MFA enrollment", async () => {
        render(
            <MemoryRouter initialEntries={["/admin/login"]}>
                <Routes>
                    <Route path="/admin/login" element={<LoginPage adminOnly />} />
                    <Route path="/mock-studio" element={<p>Mock Studio</p>} />
                </Routes>
            </MemoryRouter>
        );

        fireEvent.change(
            screen.getByLabelText("Identifiant (courriel ou nom d'utilisateur)"),
            { target: { value: "local-medecin@clinia.test" } }
        );
        fireEvent.change(screen.getByLabelText("Mot de passe"), {
            target: { value: "password123" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Se connecter" }));

        await screen.findByText("Verification a deux facteurs");

        fireEvent.change(
            screen.getByLabelText("Code de verification ou code de recuperation"),
            { target: { value: "123456" } }
        );
        fireEvent.click(
            screen.getByRole("button", { name: "Verifier et se connecter" })
        );

        await waitFor(() => {
            expect(screen.getByText("Codes de recuperation")).toBeInTheDocument();
            expect(
                screen.getByText(
                    (_content, element) =>
                        element?.tagName === "PRE" &&
                        element.textContent?.includes("RECOVERY-ONE") === true
                )
            ).toBeInTheDocument();
            expect(screen.queryByText("Mock Studio")).not.toBeInTheDocument();
        });
    });

    it("returns to password login when the MFA challenge has been exhausted", async () => {
        auth.login.mockRejectedValueOnce(
            new MfaRequiredError({
                mfaChallenge: "mfa-login-challenge",
                enrollmentRequired: false,
            })
        );
        auth.completeMfaLogin.mockRejectedValueOnce(
            new MfaVerificationError(
                "INVALID_MFA_CHALLENGE",
                "Verification MFA invalide ou expiree."
            )
        );

        render(
            <MemoryRouter initialEntries={["/login"]}>
                <Routes>
                    <Route path="/login" element={<LoginPage />} />
                </Routes>
            </MemoryRouter>
        );

        fireEvent.change(
            screen.getByLabelText("Identifiant (courriel ou nom d'utilisateur)"),
            { target: { value: "local-medecin@clinia.test" } }
        );
        fireEvent.change(screen.getByLabelText("Mot de passe"), {
            target: { value: "password123" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Se connecter" }));

        await screen.findByText("Verification a deux facteurs");
        fireEvent.change(
            screen.getByLabelText("Code de verification ou code de recuperation"),
            { target: { value: "112233" } }
        );
        fireEvent.click(
            screen.getByRole("button", { name: "Verifier et se connecter" })
        );

        await waitFor(() => {
            expect(
                screen.getByText(
                    "Ce defi MFA n'est plus valide. Reconnectez-vous avec vos identifiants pour obtenir un nouveau defi."
                )
            ).toBeInTheDocument();
            expect(screen.queryByText("Verification a deux facteurs")).not.toBeInTheDocument();
            expect(screen.getByRole("button", { name: "Se connecter" })).toBeInTheDocument();
        });
    });

    it("returns to password login with a cooldown message after five invalid MFA codes", async () => {
        auth.login.mockRejectedValueOnce(
            new MfaRequiredError({
                mfaChallenge: "mfa-login-challenge",
                enrollmentRequired: false,
            })
        );
        auth.completeMfaLogin.mockRejectedValueOnce(
            new MfaVerificationError(
                "MFA_TEMPORARILY_LOCKED",
                "Verification MFA temporairement bloquee suite a trop d'echecs.",
                "2026-07-27T16:15:00.000Z"
            )
        );

        render(
            <MemoryRouter initialEntries={["/login"]}>
                <Routes>
                    <Route path="/login" element={<LoginPage />} />
                </Routes>
            </MemoryRouter>
        );

        fireEvent.change(
            screen.getByLabelText("Identifiant (courriel ou nom d'utilisateur)"),
            { target: { value: "local-medecin@clinia.test" } }
        );
        fireEvent.change(screen.getByLabelText("Mot de passe"), {
            target: { value: "password123" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Se connecter" }));

        await screen.findByText("Verification a deux facteurs");
        fireEvent.change(
            screen.getByLabelText("Code de verification ou code de recuperation"),
            { target: { value: "112233" } }
        );
        fireEvent.click(
            screen.getByRole("button", { name: "Verifier et se connecter" })
        );

        await waitFor(() => {
            expect(
                screen.getByText(
                    "Trop de codes MFA invalides. Reessayez dans 15 minutes avec vos identifiants."
                )
            ).toBeInTheDocument();
            expect(screen.queryByText("Verification a deux facteurs")).not.toBeInTheDocument();
        });
    });
    it("translates invalid credentials and an existing error when the locale changes", async () => {
        language.locale = "en-CA";
        auth.login.mockRejectedValue(new Error("Identifiants invalides."));
        const { rerender } = render(<MemoryRouter><LoginPage /></MemoryRouter>);
        fireEvent.submit(document.querySelector("form")!);
        expect(await screen.findByText("Invalid credentials.")).toBeInTheDocument();
        expect(screen.queryByText("Identifiants invalides.")).not.toBeInTheDocument();
        language.locale = "fr-CA";
        rerender(<MemoryRouter><LoginPage /></MemoryRouter>);
        expect(await screen.findByText("Identifiants invalides.")).toBeInTheDocument();
    });

    it("shows English MFA labels and invalid-code errors, then switches back to French", async () => {
        language.locale = "en-CA";
        auth.completeMfaLogin.mockRejectedValue(new MfaVerificationError("INVALID_MFA_CODE", "Code MFA invalide."));
        const { rerender } = render(<MemoryRouter><LoginPage /></MemoryRouter>);
        fireEvent.submit(document.querySelector("form")!);
        expect(await screen.findByText("Two-factor verification")).toBeInTheDocument();
        expect(screen.getByText("Add this key to your authenticator app, then enter the displayed code.")).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("Verification code or recovery code"), { target: { value: "000000" } });
        fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" }));
        expect(await screen.findByText("Invalid MFA code.")).toBeInTheDocument();
        language.locale = "fr-CA";
        rerender(<MemoryRouter><LoginPage /></MemoryRouter>);
        expect(await screen.findByText("Verification a deux facteurs")).toBeInTheDocument();
        expect(await screen.findByText("Code MFA invalide.")).toBeInTheDocument();
    });

});
