import { test } from "vitest";
import assert from "node:assert/strict";
import { aggregateStaging } from "./stagingSurvey.js";

const fr = ["1. À partir de quel moment", "2. Qui", "3. Comment"];
const en = ["1. When do you", "2. Who", "3. How"];
const first = ["Après 5 minutes", "Le médecin", "Verbalement, en personne, Autre moyen"];
const second = ["After 5 minutes", "The doctor", "In person"];

test("Combines equivalent choices without splitting punctuation inside a choice", () => {
    const result = aggregateStaging([{values:[fr, first]}, {values:[en, second]}]);
    assert.deepEqual(result.byLanguage, [1, 1]);
    assert.deepEqual(result.all, { total: 2, counts: [[0,2,0,0,0,0],[2,0,0,0,0],[0,0,0,2,0,1]] });
    assert.equal(result.live.total, 0);
    assert.equal(result.live.counts.flat().some(Boolean), false);
});

test("Accepts empty forms but rejects missing tabs, incomplete answers and unknown options", () => {
    const empty = {values:[fr]};
    assert.equal(aggregateStaging([empty, {values:[en]}]).all.total, 0);
    assert.throws(() => aggregateStaging([empty]));
    for (const answer of [second.slice(0,2), [...second.slice(0,2), "New option"]]) {
        assert.throws(() => aggregateStaging([empty, {values:[en, answer]}]));
    }
});
