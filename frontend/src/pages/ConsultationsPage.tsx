import { StagingSymptomReview } from "./StagingSymptomReview";
import React, { useEffect, useRef, useState } from "react";
import { useHomeI18n } from "../contexts/HomeI18nContext";
import { consultationLabels } from "../i18n/consultationLabels";
import { consultationRequest, type AIInfo, type RecordedReview, type DraftMethod, type ConsultationSummary, type ConsultationDetail } from "../services/consultationApi";

type Review = { method: DraftMethod; confirmed: true; ai?: AIInfo };
type Declaration = { number: number | null; ai: AIInfo; confirmed: true };
type Declare = (data: Declaration) => void;

const ToolCatalog = React.createContext<readonly string[]>([]);
const blankAI: AIInfo = { tool: "", modelVersion: "" };
function validAI(ai: AIInfo) {
    const valid = (s: string) => s.length <= 100 && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._:+()/\-]*$/u.test(s.trim());
    return valid(ai.tool) && (ai.modelVersion === null || valid(ai.modelVersion));
}
function cleanAI(ai: AIInfo) {
    return { tool: ai.tool.trim(), modelVersion: ai.modelVersion?.trim() ?? null };
}

function AIFields({ value, change }: { value: AIInfo; change: (value: AIInfo) => void }) {
    const t = consultationLabels(useHomeI18n().locale);
    const tools = React.useContext(ToolCatalog);
    const [custom, setCustom] = useState(false);
    const style = "mt-1 block w-full rounded border border-slate-400 bg-white p-2 disabled:bg-slate-100";
    return <div className="space-y-2">
        <p className="text-sm">{t.aiHelp}</p>
        <label className="block">{t.aiTool}
            <select className={style} aria-label={t.aiTool} required value={custom ? "other" : value.tool}
                onChange={e => {
                    const other = e.target.value === "other";
                    setCustom(other);
                    change({ tool: other ? "" : e.target.value, modelVersion: "" });
                }}>
                <option value="" disabled>{t.chooseTool}</option>
                {tools.map(tool => <option key={tool} value={tool} translate="no">{tool}</option>)}
                <option value="other">{t.otherTool}</option>
            </select>
        </label>
        {custom && <label className="block">{t.customTool}
            <input className={style} required autoComplete="off" maxLength={100} dir="auto"
                value={value.tool} onChange={e => change({ tool: e.target.value, modelVersion: "" })} />
        </label>}
        <label className="block">{t.aiModel}
            <input className={style} required autoComplete="off" maxLength={100} dir="auto" disabled={value.modelVersion === null}
                value={value.modelVersion ?? ""} onChange={e => change({ ...value, modelVersion: e.target.value })} />
        </label>
        <label className="flex items-center gap-2">
            <input type="checkbox" checked={value.modelVersion === null}
                onChange={e => change({ ...value, modelVersion: e.target.checked ? null : "" })} />{t.unknownVersion}
        </label>
    </div>;
}

function AIHistory({ review, number, busy, declare }: {
    review: RecordedReview; number: number | null; busy: boolean; declare?: Declare;
}) {
    const { locale } = useHomeI18n();
    const t = consultationLabels(locale);
    const [value, setValue] = useState(blankAI);
    const [confirmed, setConfirmed] = useState(false);
    if (review.method !== "assisted") return null;
    const ai = review.ai;
    if (ai) return <div className="my-2 border-s-2 border-teal-600 ps-3 text-sm">
        <p>{t.aiTool} · <bdi translate="no">{ai.tool}</bdi></p>
        <p>{t.aiModel} · <bdi translate="no">{ai.modelVersion ?? t.unknownVersion}</bdi></p>
        <p>{t.declaredBy} · <bdi translate="no">{ai.declaredBy}</bdi> · <time dateTime={ai.declaredAt}>
            {new Date(ai.declaredAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "long", timeZone: "America/Toronto" })}
        </time></p>
    </div>;
    return <div className="my-2 text-sm">
        <p>{t.aiNotRecorded}</p>
        {declare && <details>
            <summary className="cursor-pointer py-2 font-semibold text-teal-900">{t.specifyAI} · {number === null ? t.originalNote : t.addendum + " " + number}</summary>
            <form onSubmit={event => {
                event.preventDefault();
                if (!busy && confirmed && validAI(value)) declare({ number, ai: cleanAI(value), confirmed: true });
            }}>
                <fieldset disabled={busy} className="max-w-lg space-y-3 rounded-lg border bg-white p-4">
                    <AIFields value={value} change={next => { setValue(next); setConfirmed(false); }} />
                    <label className="flex items-start gap-2">
                        <input type="checkbox" required disabled={!validAI(value)} checked={confirmed}
                            onChange={e => setConfirmed(e.target.checked)} />{t.confirmAI}
                    </label>
                    <button type="submit" disabled={!confirmed || !validAI(value)}
                        className="rounded bg-teal-800 px-4 py-2 text-white disabled:opacity-50">{t.saveAI}</button>
                </fieldset>
            </form>
        </details>}
    </div>;
}

function PhysicianReview({ busy, disabled, submit, children, addition = false }: {
    addition?: boolean;
    busy: boolean; disabled?: boolean; submit: (review: Review) => void; children?: React.ReactNode;
}) {
    const { locale } = useHomeI18n();
    const t = consultationLabels(locale);
    const [method, setMethod] = useState<DraftMethod | null>(null);
    const [confirmed, setConfirmed] = useState(false);
    const [ai, setAI] = useState(blankAI);
    const ready = method && !disabled && (method === "manual" || validAI(ai));
    return <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (method && ready && confirmed && !busy) {
            submit({ method, confirmed: true, ...(method === "assisted" && { ai: cleanAI(ai) }) });
        }
    }}>
        {children && <div className="space-y-3" onChangeCapture={() => setConfirmed(false)}>{children}</div>}
        <fieldset disabled={busy} className="space-y-3 rounded-lg border border-teal-300 bg-teal-50 p-4 text-slate-900">
            <legend className="font-semibold">{t.draftMethod}</legend>
            <div className="flex flex-wrap gap-4">
                {(["assisted", "manual"] as const).map(value => <label key={value} className="flex items-center gap-2">
                    <input type="radio" name="method" required checked={method === value}
                        onChange={() => { setMethod(value); setConfirmed(false); setAI(blankAI); }} />{t[value]}
                </label>)}
            </div>
            {method === "assisted" && <AIFields value={ai} change={next => { setAI(next); setConfirmed(false); }} />}
            <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" required disabled={!ready}
                    checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{addition ? t.approveAddition : t.attest}
            </label>
            <button type="submit" className="rounded bg-teal-800 px-4 py-2 text-white disabled:opacity-50"
                disabled={!confirmed || !ready || busy}>{addition ? t.saveAddition : children ? t.validateAndSave : t.validateNote}</button>
        </fieldset>
    </form>;
}

type Addition = { reason: string; text: string; previous: number; review: Review };

function NoteAddenda({ entry, busy, save, declare }: {
    declare?: Declare;
    entry: ConsultationDetail["notes"][number]; busy: boolean; save: (data: Addition) => void;
}) {
    const { locale } = useHomeI18n();
    const t = consultationLabels(locale);
    const dialog = useRef<HTMLDialogElement>(null);
    const [editing, setEditing] = useState(false);
    const [reason, setReason] = useState("");
    const [text, setText] = useState("");
    const rows = entry.addenda ?? [];
    return <>
        {rows.map(row => <section key={row.number} className="mt-4 space-y-2 border-s-4 border-teal-600 bg-slate-50 p-4 text-slate-900">
            <h4 className="font-bold">{t.addendum} · {row.number}</h4>
            <p><strong>{t.additionReason}</strong> · <bdi translate="no" className="break-words">{row.reason}</bdi></p>
            <p className="whitespace-pre-wrap break-words" lang="en" dir="ltr" translate="no">{row.text}</p>
            <p className="text-sm">{t.draftMethod} · {t[row.method]}</p>
            <AIHistory review={row} number={row.number} busy={busy} declare={declare} />
            <p className="text-sm">{t.validatedBy} · <bdi translate="no">{row.validator}</bdi> · <time dateTime={row.validatedAt}>
                {new Date(row.validatedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "long", timeZone: "America/Toronto" })}
            </time></p>
        </section>)}
        {entry.canAppend && <>
            <button type="button" className="mt-3 rounded-lg border border-teal-800 px-4 py-2 font-semibold text-teal-900"
                disabled={busy} onClick={() => { setEditing(true); dialog.current?.showModal(); }}>{t.appendNote}</button>
            <dialog ref={dialog} aria-label={t.appendNote} className="m-auto max-h-[90vh] w-[94vw] max-w-xl overflow-y-auto rounded-xl bg-white p-5 text-slate-900 backdrop:bg-slate-950/50"
                onCancel={e => { if (busy) e.preventDefault(); }}
                onClose={() => { setEditing(false); setText(""); setReason(""); }}>
                {editing && <>
                    <h3 className="text-xl font-bold">{t.appendNote}</h3>
                    <p className="my-3 rounded bg-teal-50 p-3">{t.additionHelp}</p>
                    <blockquote className="mb-4 max-h-32 overflow-auto whitespace-pre-wrap break-words border-s-4 ps-3 text-sm" dir="ltr" lang="en" translate="no">{entry.note}</blockquote>
                    <PhysicianReview addition busy={busy} disabled={!reason.trim() || !text.trim()}
                        submit={review => save({ reason: reason.trim(), text: text.trim(), previous: rows.at(-1)?.number ?? 0, review })}>
                        <label className="mb-3 block">{t.additionReason}
                            <input className="block w-full rounded border border-slate-400 p-2" required maxLength={1000}
                                value={reason} disabled={busy} onChange={e => setReason(e.target.value)} />
                        </label>
                        <label className="block">{t.additionText}
                            <textarea className="block w-full rounded border border-slate-400 p-2" required maxLength={20000}
                                lang="en" dir="ltr" translate="no" rows={4} value={text} disabled={busy} onChange={e => setText(e.target.value)} />
                        </label>
                    </PhysicianReview>
                    <button type="button" className="mt-3 rounded border px-4 py-2" disabled={busy}
                        onClick={() => dialog.current?.close()}>{t.cancelAddition}</button>
                </>}
            </dialog>
        </>}
    </>;
}

export function ConsultationsPage() {
    const { locale } = useHomeI18n();
    const t = consultationLabels(locale);
    const [items, setItems] = useState<ConsultationSummary[]>([]);
    const [detail, setDetail] = useState<ConsultationDetail | null>(null);
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<"error" | "saved" | null>(null);
    const requestVersion = useRef(0);

    async function refresh() {
        const version = ++requestVersion.current;
        setBusy(true); setDetail(null); setNote(""); setMessage(null);
        try {
            const data = await consultationRequest<ConsultationSummary[]>();
            if (version === requestVersion.current) setItems(data);
        } catch { if (version === requestVersion.current) { setItems([]); setMessage("error"); } }
        finally { if (version === requestVersion.current) setBusy(false); }
    }
    useEffect(() => { void refresh(); return () => { requestVersion.current++; }; }, []);

    async function open(id: string, preserveDraft = false) {
        const version = ++requestVersion.current;
        setBusy(true); setDetail(null); if (!preserveDraft) setNote(""); setMessage(null);
        try {
            const data = await consultationRequest<ConsultationDetail>(`/${id}`);
            if (version === requestVersion.current) setDetail(data);
        } catch { if (version === requestVersion.current) setMessage("error"); }
        finally { if (version === requestVersion.current) setBusy(false); }
    }
    async function submitNoteAction(noteId: string, action: "validation" | "addenda" | "ai-declaration", payload: Review | Addition | Declaration) {
        if (!detail || busy) return;
        const id = detail.appointment._id;
        setBusy(true); setMessage(null);
        try {
            await consultationRequest(`/${id}/notes/${noteId}/${action}`, payload);
            await open(id, true);
        } catch { setDetail(null); setMessage("error"); setBusy(false); }
    }
    async function save(accept = false, review?: Review) {
        if (!detail || busy) return;
        if (accept && !window.confirm(t.confirm)) return;
        const id = detail.appointment._id;
        setBusy(true); setMessage(null);
        try {
            await consultationRequest(`/${id}/${accept ? "accept-care" : "notes"}`, accept ? {} : review ? { note, review } : { note });
            setNote("");
            // Clear old history before rechecking authorization.
            setDetail(null);
            const data = await consultationRequest<ConsultationDetail>(`/${id}`);
            setDetail(data); setMessage("saved");
        } catch { setDetail(null); setMessage("error"); }
        finally { setBusy(false); }
    }
    const button = "rounded border border-blue-700 px-3 py-2 text-blue-900 disabled:opacity-50";
    const noteFields = <>
                <label className="block" htmlFor="consultation-note">{t.add}</label>
                <p id="consultation-note-help" className="text-sm">{t.noteHelp}</p>
                <textarea id="consultation-note" aria-describedby="consultation-note-help" placeholder={import.meta.env.DEV ? t.notePlaceholder : undefined}
                    className="min-h-40 w-full rounded border p-3 placeholder:text-slate-500" lang="en" dir="ltr" translate="no" maxLength={20000} required disabled={busy} value={note} onChange={e => setNote(e.target.value)} />
    </>;
    return <section className="mx-auto max-w-5xl space-y-4 p-6" dir={locale === "he" ? "rtl" : "ltr"}>
        <h1 className="text-2xl font-semibold">{t.title}</h1>
        <p>{t.description}</p>
        <button className={button} disabled={busy} onClick={() => void refresh()}>{t.refresh}</button>
        {busy && <p role="status">{t.loading}</p>}
        {message && <p role={message === "error" ? "alert" : "status"}>{t[message]}</p>}
        {!busy && items.length === 0 && <p>{t.empty}</p>}
        <ul className="max-h-64 overflow-auto rounded bg-white p-4">
            {items.map(item => <li key={item._id} className="flex items-center justify-between border-b py-2">
                <span dir="ltr" translate="no">{item.date.slice(0, 10)} {item.time} — {item.patient?.prenom} {item.patient?.nom}</span>
                <button disabled={busy} className={button} onClick={() => void open(item._id)}>{t.open}</button>
            </li>)}
        </ul>
        {detail && <ToolCatalog.Provider value={detail.aiTools ?? []}>
        <div className="space-y-4 rounded bg-white p-5">
            <h2 className="text-xl" translate="no">{detail.patient.prenom} {detail.patient.nom}</h2>
            {import.meta.env.DEV && detail.symptomReview && <StagingSymptomReview
                review={detail.symptomReview} id={detail.appointment._id} editable={detail.canAddNote}
                busy={busy} reload={() => open(detail.appointment._id, true)} />}
            {detail.inCare && <p>{t.accepted}</p>}
            {detail.canAcceptCare && <button disabled={busy} className={button} onClick={() => void save(true)}>{t.accept}</button>}
            <h3 className="font-semibold">{t.history}</h3>
            {!detail.fullHistory && <p>{t.ownOnly}</p>}
            {detail.sharedNotesTruncated === true && <p role="status" className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{t.sharedNotesTruncated}</p>}
            {import.meta.env.DEV && detail.fullHistory && !detail.sharedNotesTruncated && !detail.legacyNote?.trim() && detail.notes.length === 0 &&
                <p className="text-sm text-slate-600">{t.emptyHistory}</p>}
            {detail.legacyNote && <article className="border p-3">
                <h4>{t.legacy}</h4>
                <p className="whitespace-pre-wrap" lang="en" dir="ltr" translate="no">{detail.legacyNote}</p>
            </article>}
            {detail.notes.map(entry => <article key={entry._id} className="border p-3">
                <p className="text-xs">{t.author}: <span translate="no">{entry.author}</span> — {entry.createdAt}</p>
                <p className="whitespace-pre-wrap" lang="en" dir="ltr" translate="no">{entry.note}</p>
                {import.meta.env.DEV && detail.reviewRequired && entry.source === "CONSULTATION" &&
                    (entry.review ? <div className="mt-3 rounded bg-teal-50 p-3 text-sm text-teal-950">
                        <p>{t.draftMethod} · <strong>{t[entry.review.method]}</strong></p>
                        <AIHistory review={entry.review} number={null} busy={busy}
                            declare={entry.canAppend ? data => void submitNoteAction(entry._id, "ai-declaration", data) : undefined} />
                        <p>{t.validatedBy} · <bdi translate="no">{entry.review.validator}</bdi> · <time dateTime={entry.review.validatedAt}>
                            {new Date(entry.review.validatedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "long", timeZone: "America/Toronto" })}
                        </time></p>
                    </div> : <div className="mt-3 space-y-2">
                        <p className="text-sm text-slate-600">{t.noValidation}</p>
                        {entry.canValidate && <details>
                            <summary className="cursor-pointer font-semibold text-teal-900">{t.validateNote}</summary>
                            <PhysicianReview busy={busy} submit={review => void submitNoteAction(entry._id, "validation", review)} />
                        </details>}
                    </div>)}
                {import.meta.env.DEV && detail.reviewRequired && entry.source === "CONSULTATION" && entry.review &&
                    <NoteAddenda entry={entry} busy={busy}
                        declare={entry.canAppend ? data => void submitNoteAction(entry._id, "ai-declaration", data) : undefined}
                        save={data => void submitNoteAction(entry._id, "addenda", data)} />}
            </article>)}
            {detail.canAddNote && (import.meta.env.DEV && detail.reviewRequired
                ? <PhysicianReview busy={busy} disabled={!note.trim()} submit={review => void save(false, review)}>
                    {noteFields}
                </PhysicianReview>
                : <form onSubmit={e => { e.preventDefault(); void save(); }} className="space-y-3">
                    {noteFields}
                    <button className={button} disabled={busy || !note.trim()}>{t.save}</button>
                </form>)}
        </div>
        </ToolCatalog.Provider>}
    </section>;
}
