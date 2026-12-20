import express from "express";
import { JWT } from "google-auth-library";
import { expect, it, vi } from "vitest";
import router, { parseDashboard } from "../survey.js";

const rows = [["Exclure les 11 premiers essais",false],
    [],
    ["01    Quand un patient est-il considéré en retard ?"],
    ["Choix de réponse","Nombre"],
    ["Dès l’heure dépassée",5],
    ["Après 5 minutes",2],
    ["Après 10 minutes",1],
    ["Après 15 minutes ou plus",1],
    ["Quand le médecin est prêt",1],
    ["Selon les circonstances",1],
    ["Réponses à la question",11],
    [],
    ["02    Qui décide si le patient en retard sera reçu ?"],
    ["Choix de réponse","Nombre"],
    ["Le médecin",6],
    ["La réceptionniste",2],
    ["Décision conjointe",1],
    ["Procédure préétablie",1],
    ["Selon les circonstances",1],
    ["Réponses à la question",11],
    [],
    ["03    Comment le médecin est-il informé du retard ?"],
    ["Choix de réponse","Nombre"],
    ["Dossier médical électronique",6],
    ["Messagerie interne",2],
    ["Téléphone ou interphone",1],
    ["En personne",1],
    ["Constat du médecin",1],
    ["Autre moyen",1],
    ["Réponses à la question",11]];

it("separates the trial baseline from new multiple-choice responses", () => {
    const values = structuredClone(rows);
    const filtered = parseDashboard(values).live;
    expect(filtered.total).toBe(0);
    expect(filtered.counts.flat()).toEqual(Array(17).fill(0));
    for (const n of [6,12,16,21,25,26,31]) values[n-2][1]++;
    const { live, all } = parseDashboard(values);
    expect(all.total).toBe(12);
    expect(live).toEqual({ total: 1, counts: [[1,0,0,0,0,0],[1,0,0,0,0],[1,1,0,0,0,0]] });
    values[0][1] = true;
    expect(parseDashboard(values)).toEqual({ all: null, live: all });
});

it("rejects changed labels and formula errors", () => {
    const values = structuredClone(rows);
    values[4][1] = "#REF!";
    expect(() => parseDashboard(values)).toThrow();
    values[4] = ["unexpected", 5];
    expect(() => parseDashboard(values)).toThrow();
});

it("reads only the dashboard range and returns only validated aggregates", async () => {
    const request = vi.spyOn(JWT.prototype, "request");
    const app = express();
    app.use(router);
    const server = app.listen(0, "127.0.0.1");
    try {
        await new Promise(resolve => server.once("listening", resolve));
        const url = "http://127.0.0.1:" + server.address().port + "/";
        vi.stubEnv("CONSULTATION_GOOGLE_CREDENTIALS_FILE", "");
        vi.stubEnv("CONSULTATION_GOOGLE_CREDENTIALS_B64", "");
        expect((await fetch(url)).status).toBe(503);
        vi.stubEnv("CONSULTATION_GOOGLE_CREDENTIALS_B64",
            Buffer.from(JSON.stringify({ client_email: "test@example.invalid", private_key: "dummy" })).toString("base64"));
        request.mockRejectedValueOnce(Error("private error")).mockResolvedValueOnce({ data: { values: rows } });
        const failed = await fetch(url);
        expect(failed.status).toBe(502);
        expect(await failed.text()).not.toContain("private error");
        const response = await fetch(url);
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(await response.json()).toEqual({ data: { live: parseDashboard(rows).live, all: null, trialsRemoved: true, readAt: expect.any(Number) } });
        expect(decodeURIComponent(request.mock.calls[1][0].url)).toMatch(/values\/'Tableau de bord'!B2:C31$/);
        await fetch(url);
        expect(request).toHaveBeenCalledTimes(2);
    } finally {
        server.close();
        request.mockRestore();
        vi.unstubAllEnvs();
    }
});
