import { useEffect, useState } from "react";
import { CircleCheck } from "lucide-react";
import { names, surveyText } from "../i18n/invitationSurvey";

export function InvitationSurvey({ lang, close }: { lang: "en" | "fr"; close: () => void }) {
    const l = surveyText[lang];
    const [status, setStatus] = useState<"idle" | "sending" | "saved">("idle");
    const sending = status === "sending";
    const [answers, setAnswers] = useState<number[][]>([[], [], [], []]);
    const [review, setReview] = useState(false);
    const [error, setIssueKey] = useState<"" | "missing" | "invalid" | "uncertain">("");
    const consent = answers[3][0] === 0;
    useEffect(() => { window.scrollTo(0, 0); }, [review, status]);
    function choose(index: number, value: number, checked: boolean) {
        setIssueKey("");
        setAnswers(old => old.map((row, i) => {
            if (index !== i) return row;
            if (i !== 2) return [value];
            return checked ? [...row, value] : row.filter(x => x !== value);
        }));
    }
    if (status === "saved") return (
        <main className="invitation-survey receipt" role="status">
            <CircleCheck aria-hidden="true" size={52} />
            <h1>{l.thanks}</h1>
            <p>{l.saved}</p>
        </main>
    );
    return (
        <form className="invitation-survey" method="post" noValidate aria-busy={sending}
            action={`${import.meta.env.PROD ? "/api" : ""}/invitation/submit/${lang}`}
            onSubmit={async event => {
                event.preventDefault();
                if (sending) return;
                const form = event.currentTarget;
                if (!review) {
                    if (answers.slice(0, 3).some(row => !row.length)) setIssueKey("missing");
                    else setReview(true);
                    return;
                }
                const email = form.elements.namedItem("entry.294469484") as HTMLInputElement | null;
                if (consent && !email?.validity.valid) {
                    setIssueKey("invalid");
                    email?.focus();
                    return;
                }
                const body = new URLSearchParams();
                new FormData(form).forEach((v, k) => body.append(k, String(v)));
                setIssueKey("");
                setStatus("sending");
                try {
                    const response = await fetch(form.action, {
                        method: "POST", body, redirect: "error", credentials: "omit",
                        headers: { "X-ClinIA-Invitation": "1" },
                        signal: AbortSignal.timeout(25000),
                    });
                    if (!response.ok || (await response.json()).recorded !== true) throw Error();
                    setAnswers([[], [], [], []]);
                    setStatus("saved");
                } catch {
                    setIssueKey("uncertain");
                    setStatus("idle");
                }
            }}>
            <p>{import.meta.env.PROD ? l.info : l.infoTest}</p>
            {review && <h1>{l.review}</h1>}
            {l.questions.map(({ title, choices }, i) => (
                <fieldset key={names[i]}>
                    <legend>{title}</legend>
                    {review ? <p>{answers[i].map(index => choices[index]).join(" · ") || "—"}</p> :
                        choices.map((value, index) => (
                            <label key={index}>
                                <input type={i === 2 ? "checkbox" : "radio"} name={names[i]}
                                    value={value} checked={answers[i].includes(index)}
                                    onChange={e => choose(i, index, e.target.checked)} />
                                {value}
                            </label>
                        ))}
                </fieldset>
            ))}
            {review && <>
                <input type="hidden" name="pageHistory" value={consent ? "0,1" : "0"} />
                {answers.map((row, i) => row.map(index =>
                    <input key={names[i]+index} type="hidden" name={names[i]} value={l.questions[i].choices[index]} />))}
                {consent && <label className="email">{l.email}
                    <input type="email" disabled={sending} required pattern=".+@.+[.].+" name="entry.294469484"
                        autoComplete="email" onChange={() => setIssueKey("")} />
                </label>}
            </>}
            {error && <p role="alert">{l[error]}</p>}
            <div className="actions">
                <button disabled={sending} type="button" onClick={() => {
                    setIssueKey("");
                    if (review) setReview(false);
                    else close();
                }}>{l.back}</button>
                <button disabled={sending} type="submit" className="go">{sending ? l.sending : review ? l.submit : l.next}</button>
            </div>
        </form>
    );
}
