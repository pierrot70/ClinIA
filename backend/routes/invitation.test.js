import assert from "node:assert/strict";
import { test } from "vitest";
import { canonicalAnswers, acknowledged } from "./invitation.js";
import { parseDashboard } from "./survey.js";

const english = {
    "entry.224640029": "After 5 minutes",
    "entry.2147329539": "The doctor",
    "entry.1707720202": ["By internal messaging", "In person"],
    "entry.1641102779": "No, thank you",
    "entry.294469484": "test@example.com",
    pageHistory: "0,1",
};
test("production normalizes languages, consent and multiple selections", () => {
    const out = canonicalAnswers("en", english);
    assert.equal(out.get("entry.224640029"), "Après 5 minutes");
    assert.deepEqual(out.getAll("entry.1707720202"), ["Par messagerie interne", "Verbalement, en personne"]);
    assert.equal(out.has("entry.294469484"), false);
    assert.equal(out.get("pageHistory"), "0");
    const yes = canonicalAnswers("en", {...english, "entry.1641102779": "Yes, gladly"});
    assert.equal(yes.get("entry.294469484"), "test@example.com");
    assert.equal(yes.get("pageHistory"), "0,1");
    assert.equal(canonicalAnswers("fr", Object.fromEntries(out)).get("entry.2147329539"), "Le médecin");
    assert.equal(canonicalAnswers("fr", english), null);
    assert.equal(canonicalAnswers("en", {}), null);
});
test("no success on a form or an unconfirmed HTML response", () => {
    assert.ok(acknowledged("<div>Your response has been recorded.</div>"));
    assert.ok(!acknowledged("<form><div>Your response has been recorded.</div></form>"));
    assert.ok(!acknowledged("<script>Your response has been recorded.</script>"));
});
test("production removes the 11 known trials exactly once", () => {
    const rows = Array.from({length:30}, () => []);
    const options = [
        ["Dès l’heure dépassée", "Après 5 minutes", "Après 10 minutes", "Après 15 minutes ou plus", "Quand le médecin est prêt", "Selon les circonstances"],
        ["Le médecin", "La réceptionniste", "Décision conjointe", "Procédure préétablie", "Selon les circonstances"],
        ["Dossier médical électronique", "Messagerie interne", "Téléphone ou interphone", "En personne", "Constat du médecin", "Autre moyen"],
    ];
    for (const excluded of [false,true]) {
        rows[0]=["",excluded];
        [[5,2,1,1,1,1],[6,2,1,1,1],[6,2,1,1,1,1]].forEach((values,i)=>{
            const offset=[4,14,23][i];
            values.forEach((n,j)=>{rows[offset+j]=[options[i][j],(excluded?0:n)+(j===1?1:0)]});
            rows[offset+values.length]=["Réponses à la question",excluded?1:12];
        });
        const {live} = parseDashboard(rows);
        assert.equal(live.total,1);
        assert.deepEqual(live.counts,[[0,1,0,0,0,0],[0,1,0,0,0],[0,1,0,0,0,0]]);
    }
});
