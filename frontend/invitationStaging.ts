import type { Plugin } from "vite";
import { names, surveyText } from "./src/i18n/invitationSurvey";

// Separate responder links for staging. Never fall back to the production survey.
const forms = {
    fr: "1FAIpQLSfR0qE8LyJ7N8TjzdBxA3a5O1rTzN9Jf-Pr8Zt496S4hyq1Rw",
    en: "1FAIpQLSePXPoi9lBKRO8j25MxCxl5pRWKqv_3UNsvKzh8e699WDOOPQ",
};

type Language = keyof typeof forms;

// Rebuild the payload, allowing only answers from this questionnaire.
export function validated(lang: Language, input: URLSearchParams) {
    const body = new URLSearchParams();
    const questions = surveyText[lang].questions;
    for (const [i, name] of names.entries()) {
        const values = input.getAll(name);
        if ((!values.length && i !== 3) || (i !== 2 && values.length > 1)
            || new Set(values).size !== values.length) return null;
        for (const value of values) {
            if (!questions[i].choices.includes(value)) return null;
            body.append(name, value);
        }
    }
    const consent = body.get(names[3]) === questions[3].choices[0];
    body.set("pageHistory", consent ? "0,1" : "0");
    if (consent) {
        const email = input.get("entry.294469484")?.trim();
        if (!email || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return null;
        body.set("entry.294469484", email);
    }
    return body;
}

// A 200 alone can also be a validation error or another page of questions.
export async function confirmed(lang: Language, html: string) {
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM(html);
    try {
        const doc = dom.window.document;
        if (doc.querySelector("form")) return false;
        const expected = lang === "fr" ? "Merci ! Vos réponses ont bien été enregistrées." : "Your response has been recorded.";
        return Array.from(doc.querySelectorAll("div, p, span")).some(el =>
            el.textContent?.replace(/\s+/g, " ").trim() === expected);
    } finally {
        dom.window.close();
    }
}

export const invitationStaging: Plugin = {
    name: "clinia-invitation-staging",
    apply: "serve",
    configureServer(server) {
        if (server.config.server.port !== 5174) return;
        server.middlewares.use(async (req, res, next) => {
            const match = req.url?.match(/^\/invitation\/submit\/(fr|en)$/);
            if (!match) return next();
            const lang = match[1] as Language;
            const finish = (status: number) => {
                res.writeHead(status, {"Content-Type":"application/json","Cache-Control":"no-store"});
                res.end(JSON.stringify({recorded:status === 200}));
            };
            if (req.method !== "POST" || req.headers["x-clinia-invitation"] !== "1"
                || !["localhost:5174","127.0.0.1:5174"].includes(req.headers.host ?? "")
                || req.headers.origin !== "http://" + req.headers.host) return finish(403);
            try {
                let raw = "";
                req.setEncoding("utf8");
                for await (const chunk of req) {
                    raw += chunk;
                    if (raw.length > 8192) return finish(413);
                }
                const body = validated(lang, new URLSearchParams(raw));
                if (!body) return finish(400);
                const result = await fetch(`https://docs.google.com/forms/d/e/${forms[lang]}/formResponse?hl=${lang}`, {
                    method:"POST", body, redirect:"error", signal:AbortSignal.timeout(18000),
                });
                finish(result.ok && await confirmed(lang, await result.text()) ? 200 : 502);
            } catch {
                // Do not log personal data or retry an ambiguous submission.
                finish(502);
            }
        });
    },
};
