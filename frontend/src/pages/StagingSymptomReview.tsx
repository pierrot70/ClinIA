import { STAGING_CHOICES_FR as choices, STAGING_SUMMARIES_FR as summaries, STAGING_SYMPTOM_FR as ui } from "../i18n/uiLabels.fr";
import { STAGING_AUDIT_FR as audit, STAGING_CORRECTION_FR as labels } from "../i18n/uiLabels.fr";
import React, { useRef, useState } from "react";
import { consultationRequest, type SymptomChoice, type SymptomReview } from "../services/consultationApi";

const button = "rounded-lg bg-teal-800 px-4 py-2 font-semibold text-white disabled:opacity-50";
const dateFormat = new Intl.DateTimeFormat("fr-CA", {
    timeZone: "America/Toronto", dateStyle: "long", timeStyle: "long",
});

export function StagingSymptomReview({ review, id, editable, busy, reload }: {
    review: SymptomReview; id: string; editable: boolean; busy: boolean;
    reload: () => Promise<void>;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const pending = useRef(false);
    const [choice, setChoice] = useState<SymptomChoice | "">("");
    const [reason, setReason] = useState("");
    const [confirmed, setConfirmed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState(false);
    const latest = review.history[0];
    const [correcting, setCorrecting] = useState(false);
    const { correction, proposedCorrection } = review;
    const previous = correction ? review.history : review.history.slice(1);
    const ready = correcting ? proposedCorrection : choice && reason.trim();
    const valid = editable && !correction && ready && confirmed && !saving && !failed && !busy;
    function start(isCorrection: boolean) {
        setCorrecting(isCorrection);
        setChoice(""); setReason(""); setConfirmed(false); setFailed(false);
        dialog.current?.showModal();
    }
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (!valid || pending.current) return;
        pending.current = true;
        setSaving(true);
        try {
            const version = latest?.version ?? 0;
            if (correcting) {
                await consultationRequest("/" + id + "/patient-correction", { correction: proposedCorrection, confirmed, version });
            } else {
                await consultationRequest("/" + id + "/symptom-decisions", { choice, reason: reason.trim(), confirmed, version });
            }
        } catch {
            setFailed(true);
            return;
        } finally {
            pending.current = false;
            setSaving(false);
        }
        dialog.current?.close();
        await reload();
    }
    return <section lang="fr-CA" dir="ltr" translate="no" className="space-y-4 rounded-xl border border-teal-200 bg-teal-50 p-5 text-slate-900">
        <div className="text-xs font-bold uppercase tracking-wider text-teal-800">{ui.caseName}</div>
        <h3 className="text-lg font-bold">{ui.original}</h3>
        <blockquote className="border-l-4 border-teal-600 pl-4">« {review.statement} »</blockquote>
        {correction && <section role="status" className="rounded-lg border border-teal-600 bg-white p-4">
            <h3 className="font-bold">{labels.title}</h3>
            <blockquote className="my-2">« {correction.correction} »</blockquote>
            <p className="text-sm">{labels.by} {correction.author} · {dateFormat.format(new Date(correction.createdAt))}</p>
            <p className="mt-2 text-sm">{labels.closed}</p>
        </section>}
        <section aria-label={ui.region} className="rounded-lg border border-teal-200 bg-white p-4">
            <h3 className="font-semibold">{correction ? labels.summary : latest
                ? ui.summary + " " + latest.version
                : ui.proposal}</h3>
            <p className="mt-1 text-lg">{correction ? labels.headache : latest ? summaries[latest.choice] : ui.headache}</p>
            {!correction && !latest && <p className="mt-2 text-sm text-amber-900">{ui.reminder}</p>}
        </section>
        {!correction && latest && <div role="status" className="rounded-lg bg-white p-4">
            <strong>{ui.recorded} {latest.version}</strong>
            <p>{choices[latest.choice]}</p>
            <p className="whitespace-pre-wrap break-words">{latest.reason}</p>
            <p className="text-sm">{ui.doctor} {latest.author} · {dateFormat.format(new Date(latest.createdAt))}</p>
        </div>}
        {editable && !correction && <button className={button} disabled={busy} onClick={() => start(false)}>
            {latest ? ui.revise : ui.examine}</button>}
        {editable && !correction && proposedCorrection && <button type="button" disabled={busy}
            className="block rounded-lg border border-teal-800 bg-white px-4 py-2 font-semibold text-teal-900"
            onClick={() => start(true)}>{labels.open}</button>}
        {previous.length > 0 && <details>
            <summary className="cursor-pointer font-semibold">{correction ? labels.history : ui.previous} ({previous.length})</summary>
            {previous.map(row => <article key={row.version} className="mt-3 rounded bg-white p-3">
                <b>{ui.version} {row.version} · {choices[row.choice]}</b>
                <p className="whitespace-pre-wrap break-words">{row.reason}</p>
                <small>{row.author} · {dateFormat.format(new Date(row.createdAt))}</small>
            </article>)}
        </details>}
        {import.meta.env.DEV && correction && <details className="rounded-lg border border-amber-400 bg-amber-50 p-4">
            <summary className="cursor-pointer font-bold text-amber-950">{audit.title}</summary>
            <article className="mt-3 space-y-3">
                <h3 className="font-semibold">{audit.reference}</h3>
                <p className="text-sm text-amber-950">{audit.notice}</p>
                <h4 className="font-semibold">{audit.trace}</h4>
                <ol className="divide-y rounded-lg bg-white px-3">
                    {audit.events.map(([time, step, description]) => <li key={time} className="py-3">
                        <span className="text-sm tabular-nums text-slate-600">{time}</span>
                        <strong className="ms-3">{step}</strong>
                        <p>{description}</p>
                    </li>)}
                </ol>
                <h4 className="font-semibold">{audit.control}</h4>
                <p>{audit.result}</p>
                <p className="text-sm text-slate-700">{audit.limit}</p>
            </article>
        </details>}
        <dialog ref={dialog} aria-labelledby="symptom-title" className="m-auto max-h-[90vh] w-[94vw] max-w-xl overflow-y-auto rounded-2xl bg-white p-6 text-slate-900 shadow-xl backdrop:bg-slate-950/50"
            onCancel={e => { if (pending.current) e.preventDefault(); }}>
            <form onSubmit={submit} className="space-y-4">
                <h2 id="symptom-title" className="text-xl font-bold">{correcting ? labels.title : ui.title}</h2>
                <blockquote className="rounded-lg bg-teal-50 p-4"><b>{ui.questionnaire}</b><br/>« {review.statement} »</blockquote>
                {correcting ? <div className="rounded-lg border border-teal-600 p-4">
                    <strong>{labels.preview}</strong>
                    <blockquote>« {proposedCorrection} »</blockquote>
                </div> : <>
                <fieldset disabled={saving || failed} className="space-y-2">
                    <legend className="font-semibold">{ui.decision}</legend>
                    {(Object.keys(choices) as SymptomChoice[]).map(key => <label key={key} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3">
                        <input className="mt-1" type="radio" name="decision" required checked={choice === key}
                            onChange={() => { setChoice(key); setConfirmed(false); }} />{choices[key]}</label>)}
                </fieldset>
                <label className="block font-semibold" htmlFor="decision-reason">{ui.why}</label>
                <textarea id="decision-reason" maxLength={1000} rows={3} required value={reason} disabled={saving || failed}
                    className="w-full rounded-lg border border-slate-400 p-3" placeholder={ui.placeholder}
                    onChange={e => { setReason(e.target.value); setConfirmed(false); }} />
                </>}
                <label className="flex items-start gap-3"><input type="checkbox" className="mt-1" required checked={confirmed}
                    disabled={saving || failed || !ready} onChange={e => setConfirmed(e.target.checked)} />
                    {correcting ? labels.confirm : ui.confirm}</label>
                {failed && <div role="alert" className="text-red-800">{ui.failed}
                    <button type="button" className="block underline" onClick={() => { dialog.current?.close(); void reload(); }}>{ui.reread}</button>
                </div>}
                <div className="flex flex-wrap justify-end gap-3">
                    <button type="button" disabled={saving} className="rounded-lg border px-4 py-2" onClick={() => dialog.current?.close()}>{ui.cancel}</button>
                    <button type="submit" disabled={!valid} className={button}>{saving ? ui.saving : correcting ? labels.save : ui.submit}</button>
                </div>
            </form>
        </dialog>
    </section>;
}
