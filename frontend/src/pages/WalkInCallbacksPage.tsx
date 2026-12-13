import { useEffect, useState } from "react";
import { UiMessage } from "../components/i18n/UiMessage";
import { useReceptionClinic } from "../contexts/ReceptionClinicContext";
import { useUiLabels } from "../hooks/useUiLabels";
import { UI_LABELS_FR } from "../i18n/uiLabels.fr";
import { walkInWaitlistLabels } from "../i18n/walkInWaitlistLabels";
import { changeCallback, fetchWalkInCallbacks, type WalkInCallbacks } from "../services/receptionWaitlistApi";

const refreshIntervalMs = 30_000;

export function WalkInCallbacksPage() {
    const { activeClinic, error } = useReceptionClinic();
    const { locale } = useUiLabels();
    return (
        <main className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6">
            <h1 className="text-2xl font-semibold">{walkInWaitlistLabels(locale).callbacks}</h1>
            {error && <p role="alert"><UiMessage message={error} /></p>}
            {activeClinic && <ClinicCallbacks key={activeClinic._id} clinicId={activeClinic._id} />}
        </main>
    );
}

function ClinicCallbacks({ clinicId }: { clinicId: string }) {
    const { locale, t } = useUiLabels();
    const text = walkInWaitlistLabels(locale);
    const [data, setData] = useState<WalkInCallbacks | null>(null);
    const [failed, setFailed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const [refreshVersion, setRefreshVersion] = useState(0);

    async function handleCallback(entryId: string, action: "start" | "release") {
        if (saving) return;
        setSaving(true);
        setActionError(null);
        const result = await changeCallback(clinicId, entryId, action);
        if ("error" in result) {
            setActionError(result.error.code);
        }
        // Discard stale contacts, including when another desk won the race.
        setData(null);
        setSaving(false);
        setRefreshVersion(version => version + 1);
    }

    useEffect(() => {
        const controller = new AbortController();
        let pending = false;
        async function readList() {
            if (pending || document.hidden) return;
            pending = true;
            const response = await fetchWalkInCallbacks(clinicId, controller.signal);
            pending = false;
            if (controller.signal.aborted) return;
            if ("data" in response) {
                setData(response.data);
                setFailed(false);
            } else {
                setData(null);
                setFailed(true);
            }
        }

        void readList();
        const timer = window.setInterval(readList, refreshIntervalMs);
        document.addEventListener("visibilitychange", readList);
        return () => {
            controller.abort();
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", readList);
        };
    }, [clinicId, refreshVersion]);

    return (
        <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div role="status" className="text-slate-800">
                    {data?.availableSlot ? (
                        <>
                            <span className="block text-sm font-medium">{text.callbackSlot}</span>
                            <time className="font-semibold" dateTime={`${data.availableSlot.date}T${data.availableSlot.time}`}>
                                {data.availableSlot.date} · {data.availableSlot.time}
                            </time>
                        </>
                    ) : data ? text.noCallbackSlot : !failed && t(UI_LABELS_FR.clinicalCareAccess.loading)}
                </div>
                <button type="button" className="rounded border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50"
                    onClick={() => setRefreshVersion(version => version + 1)}>
                    {t(UI_LABELS_FR.clinicalCareAccess.refresh)}
                </button>
            </div>
            {actionError && !failed && <p role="alert" className="mt-3 font-medium text-amber-900">{actionError === "CALLBACK_IN_PROGRESS" ? text.callbackBusy : text.callbackError}</p>}
            {failed && <p role="alert" className="mt-3 text-red-800">{text.callbackError}</p>}
            {data?.availableSlot && (data.patients.length ? (
                <div className="mt-5 overflow-x-auto">
                    <p className="mb-3 text-sm text-slate-600">{text.callbackHint}</p>
                    <table className="w-full text-left text-sm">
                        <thead className="border-b border-slate-200 text-slate-600">
                            <tr>
                                <th scope="col" className="p-2">{text.callbackPatient}</th>
                                <th scope="col" className="p-2">{text.channel}</th>
                                <th scope="col" className="p-2">{text.callbackContact}</th>
                                <th scope="col" className="p-2">{text.callbackStatus}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                            {data.patients.map(patient => (
                                <tr key={patient.entryId}>
                                    <th scope="row" className="p-2 font-medium">{patient.prenom} {patient.nom}</th>
                                    <td className="p-2">{text[patient.channel]}</td>
                                    <td className="break-words p-2">{patient.callback === "busy" ? "—" : patient.contact || text.callbackMissing}</td>
                                    <td className="p-2" aria-live="polite">
                                        {patient.callback === "busy" ? (
                                            <span className="inline-block rounded bg-amber-100 px-3 py-2 font-medium text-amber-900">{text.callbackBusy}</span>
                                        ) : patient.callback === "mine" ? (
                                            <>
                                                <span className="block font-medium text-emerald-800">{text.callbackMine}</span>
                                                <button type="button" disabled={saving} className="mt-1 text-blue-800 underline disabled:opacity-50"
                                                    onClick={() => handleCallback(patient.entryId, "release")}>{text.callbackRelease}</button>
                                            </>
                                        ) : (
                                            <button type="button" className="rounded bg-blue-700 px-3 py-2 text-white disabled:opacity-50"
                                                disabled={saving || !patient.contact}
                                                onClick={() => handleCallback(patient.entryId, "start")}>{text.callbackStart}</button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : <p className="mt-4 text-slate-600">{text.noCallbacks}</p>)}
        </section>
    );
}
