import { useEffect, useState } from "react";
import { UiMessage } from "../components/i18n/UiMessage";
import { useReceptionClinic } from "../contexts/ReceptionClinicContext";
import { useUiLabels } from "../hooks/useUiLabels";
import { UI_LABELS_FR } from "../i18n/uiLabels.fr";
import { walkInWaitlistLabels } from "../i18n/walkInWaitlistLabels";
import { fetchWalkInCallbacks, type WalkInCallbacks } from "../services/receptionWaitlistApi";

const refreshIntervalMs = 30_000;

export function WalkInCallbacksPage() {
    const { activeClinic, error } = useReceptionClinic();
    const { locale } = useUiLabels();
    return (
        <main className="mx-auto w-full max-w-4xl space-y-5 px-4 py-6">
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
    const [refreshVersion, setRefreshVersion] = useState(0);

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
            {failed && <p role="alert" className="mt-3 text-red-800">{text.callbackError}</p>}
            {data?.availableSlot && (data.patients.length ? (
                <div className="mt-5 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                        <thead className="border-b border-slate-200 text-slate-600">
                            <tr>
                                <th scope="col" className="p-2">{text.callbackPatient}</th>
                                <th scope="col" className="p-2">{text.channel}</th>
                                <th scope="col" className="p-2">{text.callbackContact}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                            {data.patients.map(patient => (
                                <tr key={patient.entryId}>
                                    <th scope="row" className="p-2 font-medium">{patient.prenom} {patient.nom}</th>
                                    <td className="p-2">{text[patient.channel]}</td>
                                    <td className="break-words p-2">{patient.contact || text.callbackMissing}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : <p className="mt-4 text-slate-600">{text.noCallbacks}</p>)}
        </section>
    );
}
