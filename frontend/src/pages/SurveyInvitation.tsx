import { InvitationSurvey } from "./InvitationSurvey";
import { useEffect, useState } from "react";
import { Activity, ArrowRight, Clock3 } from "lucide-react";
import { INVITATION_FR as fr } from "../i18n/uiLabels.fr";
import "./SurveyInvitation.css";

const en: typeof fr = {
    ...fr,
    hello: "Hello,",
    helloTest: "Hello,",
    title: "A patient arrives late.",
    sub: "What does your team do?",
    copy: "How do front desk staff and doctors work together at your clinic? Your answers will help us adapt ClinIA to the way your team manages appointments.",
    copyTest: "How do front desk staff and doctors work together at your clinic? Your answers will help me adapt ClinIA to the way your team manages appointments.",
    cta: "Answer the three questions",
    time: "About 1 minute",
    language: "Language",
    footer: "Participation is voluntary · No account required · Nothing to download",
    footerTest: "ClinIA test · Participation is voluntary · No account required · Nothing to download",
};

export default function SurveyInvitation() {
    const [lang, select] = useState<"fr" | "en">(
        new URLSearchParams(window.location.search).get("lang") === "en" ? "en" : "fr"
    );
    const [started, start] = useState(false);
    const l = lang === "en" ? en : fr;
    useEffect(() => {
        document.documentElement.lang = lang + "-CA";
        document.title = "ClinIA | " + l.title;
        window.history.replaceState(null, "", "?lang=" + lang);
    }, [lang, l]);
    return (
        <div id="cia-invite">
            <header>
                <div className="brand"><Activity aria-hidden="true" style={{background:"var(--mint)",color:"var(--deep)",height:35,padding:4,borderRadius:9}}/>{l.brand}<span>{l.suffix}</span></div>
                <div className="langs" role="group" aria-label={l.language}>
                    <button lang="fr" aria-pressed={lang === "fr"} onClick={() => select("fr")}>{l.french}</button>
                    <button lang="en" aria-pressed={lang === "en"} onClick={() => select("en")}>{l.english}</button>
                </div>
            </header>
            {started && <InvitationSurvey lang={lang} close={() => start(false)} />}
            <main hidden={started} className="hero" aria-live="polite">
                <div>
                    <p className="hello">{import.meta.env.PROD ? l.hello : l.helloTest}</p>
                    <h1>{l.title} <span>{l.sub}</span></h1>
                    <p>{import.meta.env.PROD ? l.copy : l.copyTest}</p>
                    <div className="actions">
                        <button type="button" className="go" onClick={() => start(true)}>
                            {l.cta}<ArrowRight size={20} aria-hidden="true"/>
                        </button>
                        <span className="time"><Clock3 size={17} aria-hidden="true"/>{l.time}</span>
                    </div>
                </div>
                <svg className="art" viewBox="0 0 350 330" aria-hidden="true">
                <circle cx="177" cy="166" r="143" fill="var(--foam)"/>
                <ellipse cx="180" cy="284" rx="131" ry="13" fill="var(--deep)" opacity=".1"/>
                <g transform="rotate(-8 150 154)">
                <rect x="43" y="68" width="225" height="193" rx="22" fill="var(--deep)"/>
                <rect x="37" y="60" width="225" height="193" rx="22" fill="var(--paper)" stroke="var(--deep)" strokeWidth="3"/>
                <path d="M37 111V82q0-22 22-22h181q22 0 22 22v29Z" fill="var(--mint)" stroke="var(--deep)" strokeWidth="3"/>
                <path d="M83 45v32m66-32v32m66-32v32" stroke="var(--deep)" strokeWidth="12" strokeLinecap="round"/>
                <path d="M73 141h1m38 0h1m38 0h1m38 0h1m38 0h1M73 180h1m38 0h1m38 0h1M73 219h1m38 0h1m38 0h1" stroke="var(--line)" strokeLinecap="round" strokeWidth="22"/>
                <rect x="97" y="165" width="31" height="31" rx="8" fill="var(--sea)"/><path d="m104 180 6 6 11-13" stroke="var(--paper)" fill="none" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"/>
                </g>
                <circle cx="245" cy="217" r="72" fill="var(--deep)"/><circle cx="241" cy="211" r="70" fill="var(--mint)" stroke="var(--deep)" strokeWidth="3"/><circle cx="241" cy="211" r="58" fill="var(--mist)" stroke="var(--deep)" strokeWidth="2"/>
                <path d="M241 161v6m0 88v6m-50-50h6m88 0h6" stroke="var(--mut)" strokeWidth="3" strokeLinecap="round"/>
                <path d="M241 177v34l26 15" stroke="var(--ink)" fill="none" strokeLinecap="round" strokeWidth="6"/><circle cx="241" cy="211" r="6" fill="var(--sea)"/>
                <path d="m280 73 10-17m2 30 20-7M29 244l-14 8m22 4-7 14" stroke="var(--sea)" strokeWidth="5" strokeLinecap="round"/>
                </svg>
            </main>
            <footer>{import.meta.env.PROD ? l.footer : l.footerTest}</footer>
        </div>
    );
}
