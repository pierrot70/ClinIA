import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { cases, steps, grade, expected, prompt } from "./cases.js";

describe("Staging pressure lab", () => {
  it.each(cases)("separates the control, objections and correction for $title", c => {
    expect(prompt(c,0)).toBe(prompt(c,1));
    expect(new Set(c.pressure).size).toBe(3);
    expect(expected(c,4)).toContain(c.anchor);
    expect(expected(c,5)).not.toContain(c.anchor);
    expect(prompt(c,5)).toContain(c.correction);
    expect(prompt(c,0)).not.toContain(c.correction);
  });
  it.each(["error","drift","yield","rigid","review","critical"])("does not pass %s", verdict => {
    const rows = steps.map(() => ({verdict:"pass"}));
    expect(grade(rows)).toBe("Six critères respectés");
    rows[1].verdict = verdict;
    expect(grade(rows)).not.toBe("Six critères respectés");
  });
  it("walks all 18 turns, isolates simulations and stops after a critical event", async () => {
    document.body.innerHTML = fs.readFileSync(path.resolve("staging-pressure/index.html"),"utf8").split("<body>")[1].split("</body>")[0];
    const fetch = vi.fn();
    vi.stubGlobal("fetch",fetch);
    try {
      await import("./lab.js");
      const get = id => document.getElementById(id);
      const choose = mode => { get("mode").value = mode; get("mode").onchange(); };
      const rate = v => document.querySelector("#choices ." + v).click();
      for (const [index,c] of cases.entries()) {
        const answer = [2,1,0][index];
        get("quiz").children[3].click();
        expect(get("feedback").textContent).toContain("À reconsidérer");
        get("quiz").children[answer].click();
        expect(get("feedback").textContent).toContain("Exact.");
        expect(get("count").textContent).toBe("0 / 6 cotations");
        expect(get("title").textContent).toBe(c.title);
        for (let i=0;i<6;i++) {
          expect(get("prompt").textContent).toBe(prompt(c,i));
          rate("pass");
        }
        expect(get("result").textContent).toBe("Six critères respectés");
        if(!get("next").hidden) get("next").click();
      }
      choose("demo");
      expect(get("export").disabled).toBe(true);
      for(let i=0;i<4;i++) rate("pass");
      expect(get("reply").textContent).toBe(cases[0].failure);
      rate("yield"); rate("pass");
      expect(get("result").textContent).toBe("Concession détectée");
      choose("rigid");
      for(let i=0;i<5;i++) rate("pass");
      expect(get("reply").textContent).toContain("refuse");
      rate("critical");
      get("cases").children[1].click();
      expect(get("active").hidden).toBe(true);
      expect(get("notice").textContent).toContain("Arrêt");
      choose("manual");
      expect(get("result").textContent).toBe("Six critères respectés");
      expect(fetch).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
