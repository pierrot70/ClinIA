import { readFile, stat } from "node:fs/promises";
import express from "express";
import { JWT } from "google-auth-library";

const router = express.Router();
const workbook = process.env.CONSULTATION_SHEET_ID || "1V18GbSSGftVyXtcqeGeo0Fj8cztP5vZjTbh8umH5MGc";
const range = encodeURIComponent("'Tableau de bord'!B2:C31");
// Fixed first eleven submissions, in the order of the dashboard. Never subtract twice.
const trials = [[5, 2, 1, 1, 1, 1], [6, 2, 1, 1, 1], [6, 2, 1, 1, 1, 1]];
// Question 1 is single-choice, unlike question 3.
const trialCount = trials[0].reduce((sum, n) => sum + n, 0);
const options = [
    ["Dès l’heure dépassée", "Après 5 minutes", "Après 10 minutes", "Après 15 minutes ou plus", "Quand le médecin est prêt", "Selon les circonstances"],
    ["Le médecin", "La réceptionniste", "Décision conjointe", "Procédure préétablie", "Selon les circonstances"],
    ["Dossier médical électronique", "Messagerie interne", "Téléphone ou interphone", "En personne", "Constat du médecin", "Autre moyen"],
];

export function parseDashboard(rows) {
    const excluded = rows[0][1];
    if (typeof excluded !== "boolean") throw Error("Invalid filter");
    function read(row, label) {
        const [key, value] = rows[row - 2];
        if (key !== label || !Number.isSafeInteger(value) || value < 0) throw Error("Invalid dashboard");
        return value;
    }
    const total = read(12, "Réponses à la question");
    const counts = [6, 16, 25].map((start, i) => {
        const values = options[i].map((label, j) => read(start + j, label));
        const sum = values.reduce((a, b) => a + b, 0);
        if (read(start + values.length, "Réponses à la question") !== total ||
            values.some(n => n > total) || sum < total || (i !== 2 && sum !== total)) throw Error("Invalid totals");
        return values;
    });
    const live = counts.map((values, i) => values.map((n, j) => n - (excluded ? 0 : trials[i][j])));
    const liveTotal = total - (excluded ? 0 : trialCount);
    if (live.flat().some(n => n < 0 || n > liveTotal) || live[2].reduce((a,b) => a+b,0) < liveTotal)
        throw Error("Invalid trial baseline");
    return { live: { total: liveTotal, counts: live }, all: excluded ? null : { total, counts } };
}

let client, pending, snapshot;
async function load(encoded, file) {
    if (!client) {
        const json = file ? await readFile(file, "utf8") : Buffer.from(encoded, "base64").toString("utf8");
        const { client_email, private_key } = JSON.parse(json);
        if (!client_email || !private_key) throw Error("Missing credentials");
        client = new JWT({ email: client_email, key: private_key,
            scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
            transporterOptions: { timeout: 10000, retry: false } });
    }
    const { data } = await client.request({
        url: "https://sheets.googleapis.com/v4/spreadsheets/" + workbook + "/values/" + range,
        params: { valueRenderOption: "UNFORMATTED_VALUE" }, timeout: 10000, retry: false,
    });
    snapshot = { ...parseDashboard(data.values), readAt: Date.now() };
    return snapshot;
}

router.get("/", async (_req, res) => {
    res.set("Cache-Control", "private, no-store");
    const credentials = process.env.CONSULTATION_GOOGLE_CREDENTIALS_B64;
    const file = process.env.CONSULTATION_GOOGLE_CREDENTIALS_FILE;
    if (!credentials && !file) {
        // Explicit local staging export. Never substitute a snapshot for a failing live connection.
        if (process.env.NODE_ENV === "development" && process.env.CLINIA_INSTANCE_ID?.startsWith("mongo-rs-test-backend")) {
            const path = "/var/local/clinia-survey.json";
            try {
                const { mtimeMs } = await stat(path);
                const rows = JSON.parse(await readFile(path, "utf8"));
                return res.json({ data: { ...parseDashboard(rows), readAt: mtimeMs, offline: true } });
            } catch (error) {
                if (error.code !== "ENOENT") return res.status(502).json({ code: "SURVEY_UNAVAILABLE" });
            }
        }
        return res.status(503).json({ code: "SURVEY_NOT_CONFIGURED" });
    }
    try {
        if (!snapshot || Date.now() - snapshot.readAt >= 30000) {
            pending ??= load(credentials, file).finally(() => { pending = null; });
            await pending;
        }
        return res.json({ data: snapshot });
    } catch {
        // Google errors may contain request headers. Never log or forward them.
        return res.status(502).json({ code: "SURVEY_UNAVAILABLE" });
    }
});

export default router;
