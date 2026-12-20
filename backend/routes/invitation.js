import express from "express";
import { RateLimitWindow } from "../models/RateLimitWindow.js";
import { getTrustedRequestIp } from "../utils/requestIp.js";
import { choices } from "./stagingSurvey.js";

const router = express.Router();
const fields = ["entry.224640029", "entry.2147329539", "entry.1707720202", "entry.1641102779"];
const emailField = "entry.294469484";
const options = [...choices, [["Oui, avec plaisir", "Yes, gladly"], ["Non, merci", "No, thank you"]]];

// The existing production sheet and consent formulas use the French choice strings.
export function canonicalAnswers(lang, input) {
    if (!["fr", "en"].includes(lang) || !input) return null;
    const body = new URLSearchParams();
    for (const [i, field] of fields.entries()) {
        const raw = input[field];
        const values = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
        if ((!values.length && i !== 3) || (i !== 2 && values.length > 1) ||
            new Set(values).size !== values.length) return null;
        for (const value of values) {
            const pair = options[i].find(entry => entry[lang === "fr" ? 0 : 1] === value);
            if (!pair) return null;
            body.append(field, pair[0]);
        }
    }
    const consent = body.get(fields[3]) === options[3][0][0];
    body.set("pageHistory", consent ? "0,1" : "0");
    if (consent) {
        const email = input[emailField];
        if (typeof email !== "string" || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return null;
        body.set(emailField, email);
    }
    return body;
}

export function acknowledged(html) {
    const visible = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    return !/<form\b/i.test(visible) &&
        />\s*Your response has been recorded\.\s*</.test(visible);
}

async function withinQuota(req) {
    const windowMs = 15 * 60 * 1000;
    const windowStartedAt = new Date(Math.floor(Date.now() / windowMs) * windowMs);
    const key = { limiterKey: "public_invitation", actorKey: "ip:" + getTrustedRequestIp(req), windowStartedAt };
    const bucket = await RateLimitWindow.findOneAndUpdate(key, {
        $setOnInsert: { windowMs, expiresAt: new Date(+windowStartedAt + 2 * windowMs) },
        $inc: { requestCount: 1 },
    }, { upsert: true, new: true });
    return bucket.requestCount <= 30;
}

router.post("/submit/:lang", express.urlencoded({ extended: false, limit: "8kb", parameterLimit: 15 }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const finish = status => res.status(status).json({ recorded: status === 200 });
    const form = process.env.CONSULTATION_PUBLIC_FORM;
    if (process.env.NODE_ENV !== "production" || !/^1FAIpQL[\w-]+$/.test(form || "")) return finish(503);
    if (req.get("Origin") !== "https://clinique-ai.ca" || req.get("X-ClinIA-Invitation") !== "1" ||
        !req.is("application/x-www-form-urlencoded")) return finish(403);
    const body = canonicalAnswers(req.params.lang, req.body);
    if (!body) return finish(400);
    try {
        if (!await withinQuota(req)) return finish(429);
        // Force a single confirmation language upstream. ClinIA handles localization.
        const result = await fetch(`https://docs.google.com/forms/d/e/${form}/formResponse?hl=en`, {
            method: "POST", body, redirect: "error", signal: AbortSignal.timeout(18000),
        });
        return finish(result.ok && acknowledged(await result.text()) ? 200 : 502);
    } catch {
        // No automatic retry or logging of form contents.
        return finish(502);
    }
});
export default router;
