import { UI_LABELS_FR } from "../i18n/uiLabels.fr";
import type { UserRole } from "../auth/roles";
import { API_URL } from "./config";

const ACCESS_TOKEN_REFRESH_SKEW_MS = 30_000;
const AUTH_SECURITY_NOTICE_STORAGE_KEY = "clinia.auth.security_notice";
// sessionStorage is scoped to one browser tab.  Unlike the refresh cookie,
// it therefore lets a tab refuse an identity that was established by a
// different login in the same browser profile.
const EXPECTED_SESSION_USER_ID_STORAGE_KEY = "clinia.auth.expected_session_user_id";

export interface AuthUser {
    id?: string;
    email: string;
    role: UserRole;
    passwordResetRequired?: boolean;
    mustChangePasswordOnNextLogin?: boolean;
}

export interface LoginCredentials {
    email: string;
    password: string;
    role?: UserRole;
}

type BasicApiResponse = {
    error?: {
        code?: string;
        message?: string;
        restrictedUntil?: string;
        mfaLockedUntil?: string;
    };
    message?: string;
};

type AuthAppStatusResponse = {
    data?: {
        passwordRecoveryAvailable?: boolean;
    };
};

export type AuthSecurityNotice = {
    code:
        | "TOKEN_REVOKED"
        | "SESSION_REPLACED"
        | "ACCOUNT_TEMPORARILY_RESTRICTED"
        | "PASSWORD_CHANGE_REQUIRED";
    message: string;
    restrictedUntil?: string | null;
};

export interface AuthSession {
    user: AuthUser;
    accessToken: string;
}

export type MfaChallenge = {
    smsTarget?: string;
    authenticator?: boolean;
    method?: "sms" | "totp";
    rememberDevice?: boolean;
    enroll?: boolean;
    mfaChallenge: string;
    enrollmentRequired: boolean;
    manualEntryKey?: string;
    provisioningUri?: string;
};

export class MfaRequiredError extends Error {
    challenge: MfaChallenge;
    constructor(challenge: MfaChallenge) {
        super("MFA_REQUIRED");
        this.name = "MfaRequiredError";
        this.challenge = challenge;
    }
}

export class MfaVerificationError extends Error {
    code: string;
    mfaLockedUntil?: string;

    constructor(code: string, message: string, mfaLockedUntil?: string) {
        super(message);
        this.name = "MfaVerificationError";
        this.code = code;
        this.mfaLockedUntil = mfaLockedUntil;
    }
}

export class SessionExpiredError extends Error {
    constructor(message = "Session expired") {
        super(message);
        this.name = "SessionExpiredError";
    }
}

type DecodedTokenPayload = {
    exp?: number;
    sub?: string;
    id?: string;
    userId?: string;
    email?: string;
    role?: string;
};

type LoginApiResponse = {
    data?: LoginApiResponse;
    meta?: Record<string, unknown>;
    accessToken?: string;
    token?: string;
    refreshToken?: string;
    user?: {
        id?: string;
        _id?: string;
        email?: string;
        username?: string;
        role?: string;
        passwordResetRequired?: boolean;
        mustChangePasswordOnNextLogin?: boolean;
    };
    role?: string;
    email?: string;
    error?:
        | string
        | {
            code?: string;
            message?: string;
            restrictedUntil?: string;
            mfaLockedUntil?: string;
        };
    message?: string;
    smsTarget?: string;
    authenticator?: boolean;
    mfaRequired?: boolean;
    mfaEnrollmentRequired?: boolean;
    mfaChallenge?: string;
    manualEntryKey?: string;
    provisioningUri?: string;
    recoveryCodes?: unknown[];
};

let inMemoryAccessToken: string | null = null;
let inMemoryUser: AuthUser | null = null;
let refreshPromise: Promise<string | null> | null = null;
let diagnosticAccessTokenSnapshot: string | null = null;

function persistAuthSecurityNotice(notice: AuthSecurityNotice): void {
    try {
        window.sessionStorage.setItem(
            AUTH_SECURITY_NOTICE_STORAGE_KEY,
            JSON.stringify(notice)
        );
    } catch {
        // Ignore storage errors to avoid blocking auth UX.
    }
}

export function consumeAuthSecurityNotice(): AuthSecurityNotice | null {
    try {
        const raw = window.sessionStorage.getItem(AUTH_SECURITY_NOTICE_STORAGE_KEY);
        if (!raw) {
            return null;
        }

        window.sessionStorage.removeItem(AUTH_SECURITY_NOTICE_STORAGE_KEY);
        const parsed = JSON.parse(raw) as AuthSecurityNotice | null;
        if (
            parsed?.code === "TOKEN_REVOKED" ||
            parsed?.code === "SESSION_REPLACED" ||
            parsed?.code === "ACCOUNT_TEMPORARILY_RESTRICTED" ||
            parsed?.code === "PASSWORD_CHANGE_REQUIRED"
        ) {
            return parsed;
        }
    } catch {
        // Ignore storage/parse issues and fall back to no notice.
    }

    return null;
}

function parseJwtPayload(token: string): DecodedTokenPayload | null {
    const parts = token.split(".");
    if (parts.length < 2) {
        return null;
    }

    try {
        const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
        const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
        const json = atob(padded);
        return JSON.parse(json) as DecodedTokenPayload;
    } catch {
        return null;
    }
}

function isLikelyRole(value: unknown): value is UserRole {
    return value === "USER" || value === "RECEPTION" || value === "MEDECIN" || value === "IPS" || value === "ADMIN" || value === "SUPERADMIN";
}

function isAccessTokenExpired(token: string): boolean {
    const payload = parseJwtPayload(token);
    if (!payload?.exp) {
        return false;
    }

    const expiresAt = payload.exp * 1000;
    return Date.now() >= expiresAt - ACCESS_TOKEN_REFRESH_SKEW_MS;
}

function mapUserFromPayload(
    response: LoginApiResponse,
    accessToken: string
): AuthUser | null {
    const payload = parseJwtPayload(accessToken);
    const roleCandidate = response.user?.role ?? response.role ?? payload?.role;

    if (!isLikelyRole(roleCandidate)) {
        return null;
    }

    return {
        id: response.user?.id ?? response.user?._id ?? payload?.id ?? payload?.userId ?? payload?.sub,
        email:
            response.user?.email ??
            response.email ??
            response.user?.username ??
            payload?.email ??
            "",
        role: roleCandidate,
        passwordResetRequired: response.user?.passwordResetRequired === true,
        mustChangePasswordOnNextLogin:
            response.user?.mustChangePasswordOnNextLogin === true,
    };
}

function applySession(session: AuthSession): void {
    inMemoryAccessToken = session.accessToken;
    inMemoryUser = session.user;
}

function getExpectedSessionUserId(): string | null {
    try {
        const userId = window.sessionStorage.getItem(EXPECTED_SESSION_USER_ID_STORAGE_KEY);
        return userId?.trim() || null;
    } catch {
        return null;
    }
}

function setExpectedSessionUser(session: AuthSession): void {
    if (!session.user.id) {
        return;
    }

    try {
        window.sessionStorage.setItem(EXPECTED_SESSION_USER_ID_STORAGE_KEY, session.user.id);
    } catch {
        // Ignore storage errors to avoid blocking authentication.
    }
}

function clearExpectedSessionUser(): void {
    try {
        window.sessionStorage.removeItem(EXPECTED_SESSION_USER_ID_STORAGE_KEY);
    } catch {
        // Ignore storage errors to avoid blocking logout.
    }
}

function isUnexpectedSessionUser(session: AuthSession): boolean {
    const expectedUserId = getExpectedSessionUserId();
    return Boolean(expectedUserId && session.user.id && expectedUserId !== session.user.id);
}

function clearSession({ clearDiagnosticToken = false, clearExpectedUser = true } = {}): void {
    inMemoryAccessToken = null;
    inMemoryUser = null;
    refreshPromise = null;

    if (clearExpectedUser) {
        clearExpectedSessionUser();
    }

    if (clearDiagnosticToken) {
        diagnosticAccessTokenSnapshot = null;
    }
}

function extractAuthSecurityNotice(
    payload: BasicApiResponse | LoginApiResponse
): AuthSecurityNotice | null {
    const error = typeof payload.error === "object" ? payload.error : undefined;
    const code = error?.code;

    if (
        code !== "TOKEN_REVOKED" &&
        code !== "SESSION_REPLACED" &&
        code !== "ACCOUNT_TEMPORARILY_RESTRICTED" &&
        code !== "PASSWORD_CHANGE_REQUIRED"
    ) {
        return null;
    }

    return {
        code,
        message:
            error?.message ||
            payload?.message ||
            "Votre session ClinIA a ete interrompue pour raison de securite.",
        restrictedUntil: error?.restrictedUntil || null,
    };
}

function redirectToLoginIfSessionWasForcedOut(
    user: AuthUser | null,
    notice: AuthSecurityNotice | null = null
): void {
    if (!user) {
        return;
    }

    if (notice) {
        persistAuthSecurityNotice(notice);
    }

    const currentPath = window.location.pathname;
    if (currentPath === "/login") {
        return;
    }

    window.location.replace("/login");
}

function getResponsePayload(data: LoginApiResponse): LoginApiResponse {
    if (data?.data && typeof data.data === "object") {
        return data.data;
    }

    return data;
}

function getErrorMessage(data: LoginApiResponse, fallback: string): string {
    const payload = getResponsePayload(data);

    // A rejected identifier and a rejected password share the same neutral UI
    // message. Select the versioned label by code, never translate server prose.
    if (typeof payload.error === "object" && payload.error?.code === "INVALID_CREDENTIALS") {
        return UI_LABELS_FR.loginPage.errors.invalidCredentials;
    }

    if (typeof payload.error === "string" && payload.error.trim()) {
        return payload.error;
    }

    if (
        payload.error &&
        typeof payload.error === "object" &&
        typeof payload.error.message === "string" &&
        payload.error.message.trim()
    ) {
        return payload.error.message;
    }

    if (typeof payload.message === "string" && payload.message.trim()) {
        return payload.message;
    }

    if (typeof data.message === "string" && data.message.trim()) {
        return data.message;
    }

    return fallback;
}

async function safeJson(response: Response): Promise<LoginApiResponse> {
    try {
        return (await response.json()) as LoginApiResponse;
    } catch {
        return {};
    }
}

async function safeBasicJson(response: Response): Promise<BasicApiResponse> {
    try {
        return (await response.json()) as BasicApiResponse;
    } catch {
        return {};
    }
}

async function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
    return fetch(`${API_URL}${path}`, {
        method: "POST",
        credentials: "include",
        headers: {
            "Content-Type": "application/json",
            ...headers,
        },
        body: JSON.stringify(body),
    });
}

function normalizeSessionFromResponse(data: LoginApiResponse): AuthSession {
    const payload = getResponsePayload(data);
    const accessToken = payload.accessToken ?? payload.token;
    if (!accessToken) {
        throw new Error("Authentication failed");
    }

    const user = mapUserFromPayload(payload, accessToken);
    if (!user) {
        throw new Error("Authentication failed");
    }

    return {
        user,
        accessToken,
    };
}

async function loginWithAuthApi(credentials: LoginCredentials): Promise<AuthSession> {
    const response = await postJson("/api/auth/login", {
        email: credentials.email,
        password: credentials.password,
    });
    const data = await safeJson(response);

    const payload = getResponsePayload(data);
    if (response.status === 202 && payload.mfaRequired === true && typeof payload.mfaChallenge === "string") {
        throw new MfaRequiredError({
            mfaChallenge: payload.mfaChallenge,
            ...(typeof payload.smsTarget === "string" ? {smsTarget:payload.smsTarget,authenticator:payload.authenticator===true} : {}),
            enrollmentRequired: payload.mfaEnrollmentRequired === true,
            manualEntryKey: typeof payload.manualEntryKey === "string" ? payload.manualEntryKey : undefined,
            provisioningUri: typeof payload.provisioningUri === "string" ? payload.provisioningUri : undefined,
        });
    }
    if (!response.ok) {
        throw new Error(getErrorMessage(data, "Invalid credentials"));
    }

    return normalizeSessionFromResponse(data);
}

export async function sendStageSms(mfaChallenge:string, locale: import("../i18n/uiLocales").UiLocale) {
    const response=await postJson("/api/auth/login/sms",{mfaChallenge,locale});
    const result=await response.json();
    return response.ok && result.sent===true ? "sent" : result.error;
}
export async function forgetStageDevice(){
    return (await postJson("/api/auth/login/forget",{})).ok;
}

export async function completeMfaLogin(challenge: MfaChallenge, code: string): Promise<{ session: AuthSession; recoveryCodes: string[] }> {
    const response = await postJson("/api/auth/login/mfa", {
        mfaChallenge: challenge.mfaChallenge, code,
        ...(challenge.smsTarget ? {method:challenge.method,rememberDevice:challenge.rememberDevice,enroll:challenge.enroll} : {})
    });
    const data = await safeJson(response);
    if(response.status===202){
        const next=getResponsePayload(data);
        if(next.mfaEnrollmentRequired && next.mfaChallenge) throw new MfaRequiredError({
            enrollmentRequired:true,mfaChallenge:next.mfaChallenge,manualEntryKey:next.manualEntryKey,provisioningUri:next.provisioningUri
        });
        throw new Error("MFA");
    }
    if (!response.ok) {
        const payload = getResponsePayload(data);
        const code =
            typeof payload.error === "object" && payload.error?.code
                ? payload.error.code
                : "MFA_VERIFICATION_FAILED";
        throw new MfaVerificationError(
            code,
            getErrorMessage(data, "Code MFA invalide."),
            typeof payload.error === "object" ? payload.error?.mfaLockedUntil : undefined
        );
    }
    const payload = getResponsePayload(data);
    const session = normalizeSessionFromResponse(data);
    applySession(session);
    setExpectedSessionUser(session);
    return { session, recoveryCodes: Array.isArray(payload.recoveryCodes) ? payload.recoveryCodes.filter((value): value is string => typeof value === "string") : [] };
}

export async function login(credentials: LoginCredentials): Promise<AuthSession> {
    const session = await loginWithAuthApi(credentials);
    applySession(session);
    setExpectedSessionUser(session);
    return session;
}

export async function registerSelf(credentials: LoginCredentials): Promise<AuthSession> {
    const response = await postJson("/api/auth/register-self", {
        email: credentials.email,
        password: credentials.password,
        role: credentials.role,
    });
    const data = await safeJson(response);

    if (!response.ok) {
        throw new Error(getErrorMessage(data, "Impossible de creer le compte"));
    }

    const session = await loginWithAuthApi(credentials);
    applySession(session);
    setExpectedSessionUser(session);
    return session;
}

export async function requestPasswordRecovery(email: string): Promise<void> {
    const response = await postJson("/api/auth/password-recovery/request", {
        email,
    });
    const data = await safeBasicJson(response);

    if (!response.ok) {
        throw new Error(
            data?.error?.message ||
                data?.message ||
                "Impossible d'envoyer le code de verification."
        );
    }
}

export async function isPasswordRecoveryAvailable(): Promise<boolean> {
    try {
        const response = await fetch(`${API_URL}/api/auth/app-status`);
        if (!response.ok) {
            return false;
        }

        const data = (await response.json()) as AuthAppStatusResponse;
        return data.data?.passwordRecoveryAvailable === true;
    } catch {
        return false;
    }
}

export async function verifyPasswordRecoveryCode(
    email: string,
    code: string
): Promise<string> {
    const response = await postJson("/api/auth/password-recovery/verify", {
        email,
        code,
    });
    const data = await safeJson(response);
    const payload = getResponsePayload(data) as LoginApiResponse & {
        recoveryGrant?: string;
    };

    if (!response.ok || !payload.recoveryGrant) {
        throw new Error(
            getErrorMessage(data, "Le code est invalide ou expire.")
        );
    }

    return payload.recoveryGrant;
}

export async function completePasswordRecovery(
    email: string,
    recoveryGrant: string,
    newPassword: string
): Promise<void> {
    const response = await postJson("/api/auth/password-recovery/complete", {
        email,
        recoveryGrant,
        newPassword,
    });
    const data = await safeBasicJson(response);

    if (!response.ok) {
        throw new Error(
            data?.error?.message ||
                data?.message ||
                "Impossible de modifier le mot de passe."
        );
    }
}

export async function logout(): Promise<void> {
    const token = inMemoryAccessToken;

    try {
        await postJson(
            "/api/auth/logout",
            {},
            token ? { Authorization: `Bearer ${token}` } : {}
        );
    } catch {
        // Ignore network/logout errors to ensure local cleanup.
    } finally {
        clearSession({ clearDiagnosticToken: true });
    }
}

export async function reauthenticate(password: string): Promise<void> {
    const token = await getValidAccessToken();
    const response = await postJson(
        "/api/auth/reauth",
        { password },
        token ? { Authorization: `Bearer ${token}` } : {}
    );
    const data = await safeBasicJson(response);

    if (!response.ok) {
        throw new Error(
            data?.error?.message ||
                data?.message ||
                "Impossible de reconfirmer le mot de passe."
        );
    }
}

export async function refreshAccessToken(): Promise<string | null> {
    if (refreshPromise) {
        return refreshPromise;
    }

    refreshPromise = (async () => {
        try {
            const response = await postJson("/api/auth/refresh", {});
            const data = await safeJson(response);
            const payload = getResponsePayload(data);

            if (!response.ok) {
                const previousUser = inMemoryUser;
                const securityNotice = extractAuthSecurityNotice(data);
                clearSession();
                redirectToLoginIfSessionWasForcedOut(previousUser, securityNotice);
                return null;
            }

            const session = normalizeSessionFromResponse({
                ...payload,
            });

            if (isUnexpectedSessionUser(session)) {
                clearSession({ clearExpectedUser: false });
                persistAuthSecurityNotice({
                    code: "SESSION_REPLACED",
                    message: "La session de cet onglet ne correspond plus au compte attendu.",
                });
                return null;
            }

            applySession(session);
            if (!getExpectedSessionUserId()) {
                setExpectedSessionUser(session);
            }
            return session.accessToken;
        } catch {
            const previousUser = inMemoryUser;
            clearSession();
            redirectToLoginIfSessionWasForcedOut(previousUser);
            return null;
        } finally {
            refreshPromise = null;
        }
    })();

    return refreshPromise;
}

export async function bootstrapSession(): Promise<AuthSession | null> {
    if (inMemoryAccessToken && inMemoryUser) {
        return {
            user: inMemoryUser,
            accessToken: inMemoryAccessToken,
        };
    }

    const accessToken = await refreshAccessToken();
    if (!accessToken || !inMemoryUser) {
        return null;
    }

    return {
        user: inMemoryUser,
        accessToken,
    };
}

export function getUser(): AuthUser | null {
    return inMemoryUser;
}

export function hasActiveSession(): boolean {
    return Boolean(inMemoryAccessToken && inMemoryUser);
}

export async function getValidAccessToken(): Promise<string | null> {
    if (!inMemoryAccessToken) {
        return refreshAccessToken();
    }

    if (isAccessTokenExpired(inMemoryAccessToken)) {
        return refreshAccessToken();
    }

    return inMemoryAccessToken;
}

type AuthFetchOptions = RequestInit & {
    retryOnUnauthorized?: boolean;
    skipTokenRefresh?: boolean;
};

function resolveApiUrl(input: RequestInfo | URL): RequestInfo | URL {
    if (typeof input === "string" && input.startsWith("/")) {
        return `${API_URL}${input}`;
    }

    if (input instanceof URL && input.origin === window.location.origin) {
        return new URL(`${API_URL}${input.pathname}${input.search}`, input.origin);
    }

    return input;
}

export async function authFetch(input: RequestInfo | URL, init: AuthFetchOptions = {}) {
    const {
        retryOnUnauthorized = true,
        skipTokenRefresh = false,
        headers,
        ...rest
    } = init;

    let token = skipTokenRefresh ? (inMemoryAccessToken || diagnosticAccessTokenSnapshot) : await getValidAccessToken();

    if (skipTokenRefresh && inMemoryAccessToken) {
        diagnosticAccessTokenSnapshot = inMemoryAccessToken;
        token = inMemoryAccessToken;
    }

    const requestHeaders = new Headers(headers);
    if (token) {
        requestHeaders.set("Authorization", `Bearer ${token}`);
    }

    const requestTarget = resolveApiUrl(input);

    let response = await fetch(requestTarget, {
        ...rest,
        credentials: "include",
        headers: requestHeaders,
    });

    if (response.status === 423) {
        const securityNotice = extractAuthSecurityNotice(
            await safeBasicJson(response.clone())
        );
        if (securityNotice) {
            persistAuthSecurityNotice(securityNotice);
        }
        return response;
    }

    if (response.status !== 401 || !retryOnUnauthorized) {
        return response;
    }

    const securityNotice = extractAuthSecurityNotice(
        await safeBasicJson(response.clone())
    );
    if (securityNotice) {
        persistAuthSecurityNotice(securityNotice);
    }

    const refreshedToken = await refreshAccessToken();
    if (!refreshedToken) {
        throw new SessionExpiredError();
    }

    requestHeaders.set("Authorization", `Bearer ${refreshedToken}`);
    response = await fetch(requestTarget, {
        ...rest,
        credentials: "include",
        headers: requestHeaders,
    });

    if (response.status === 401) {
        const previousUser = inMemoryUser;
        clearSession();
        redirectToLoginIfSessionWasForcedOut(previousUser, securityNotice);
        throw new SessionExpiredError();
    }

    return response;
}
