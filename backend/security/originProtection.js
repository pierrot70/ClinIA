import {mobile} from "../auth/loginStage.js";
const DEFAULT_ALLOWED_ORIGINS = [
    "http://localhost:3000",
    "http://localhost:5173",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:5173",
];

function normalizeOrigin(candidate) {
    if (typeof candidate !== "string" || !candidate.trim()) {
        return null;
    }

    try {
        return new URL(candidate.trim()).origin;
    } catch {
        return null;
    }
}

function isPrivateIpv4(hostname) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(
        hostname
    );
    if (!match) {
        return false;
    }

    const octets = match.slice(1).map(Number);
    if (octets.some((octet) => octet < 0 || octet > 255)) {
        return false;
    }

    const [first, second] = octets;
    return (
        first === 10 ||
        (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168) ||
        (first === 100 && second >= 64 && second <= 127)
    );
}

function isDevelopmentNetworkOrigin(origin, env = process.env) {
    if (env.NODE_ENV === "production") {
        return false;
    }

    try {
        const url = new URL(origin);
        const port = url.port || (url.protocol === "https:" ? "443" : "80");
        if (!["3000", "5173"].includes(port)) {
            return false;
        }

        return (
            url.hostname === "localhost" ||
            url.hostname === "127.0.0.1" ||
            url.hostname === "::1" ||
            isPrivateIpv4(url.hostname)
        );
    } catch {
        return false;
    }
}

export function getAllowedOriginsFromEnv(env = process.env) {
    const configuredOrigins = String(env.CLINIA_ALLOWED_ORIGINS || "")
        .split(",")
        .map((origin) => normalizeOrigin(origin))
        .filter(Boolean);

    if (env === process.env && env.NODE_ENV === "development" && mobile() && configuredOrigins.length) configuredOrigins.push(mobile());
    if (configuredOrigins.length > 0) {
        return new Set(configuredOrigins);
    }

    return new Set(DEFAULT_ALLOWED_ORIGINS);
}

export function isOriginAllowed(
    origin,
    allowedOrigins = getAllowedOriginsFromEnv(),
    env = process.env
) {
    const normalizedOrigin = normalizeOrigin(origin);
    if (!normalizedOrigin) {
        return false;
    }

    return (
        allowedOrigins.has(normalizedOrigin) ||
        isDevelopmentNetworkOrigin(normalizedOrigin, env)
    );
}

export function createCorsOriginDelegate(
    allowedOrigins = getAllowedOriginsFromEnv()
) {
    return function corsOriginDelegate(origin, callback) {
        if (!origin || isOriginAllowed(origin, allowedOrigins)) {
            callback(null, true);
            return;
        }

        const error = new Error("Not allowed by CORS");
        error.code = "CORS_ORIGIN_DENIED";
        error.status = 403;
        callback(error);
    };
}

export function getRequestOrigin(req) {
    const originHeader = req?.headers?.origin;
    if (typeof originHeader === "string" && originHeader.trim()) {
        return normalizeOrigin(originHeader);
    }

    const refererHeader = req?.headers?.referer;
    if (typeof refererHeader === "string" && refererHeader.trim()) {
        return normalizeOrigin(refererHeader);
    }

    return null;
}

function hasCookieHeader(req) {
    return typeof req?.headers?.cookie === "string" && req.headers.cookie.trim();
}

export function enforceTrustedOrigin(
    allowedOrigins = getAllowedOriginsFromEnv()
) {
    return function trustedOriginMiddleware(req, res, next) {
        const requestOrigin = getRequestOrigin(req);

        if (!requestOrigin) {
            if (!hasCookieHeader(req)) {
                return next();
            }

            return res.status(403).json({
                error: {
                    code: "UNTRUSTED_ORIGIN",
                    message:
                        "Origine de requete non verifiee pour cette action sensible.",
                    retryable: false,
                },
            });
        }

        if (isOriginAllowed(requestOrigin, allowedOrigins)) {
            return next();
        }

        return res.status(403).json({
            error: {
                code: "UNTRUSTED_ORIGIN",
                message:
                    "Origine de requete non autorisee pour cette action sensible.",
                retryable: false,
            },
        });
    };
}
