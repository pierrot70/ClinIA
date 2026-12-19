import { useEffect, useState } from "react";
import "./SurveyPage.css";
import { Activity, FlaskConical, Clock3, MessagesSquare, Users } from "lucide-react";
import { useAuth } from "../hooks/useAuth";
import { useUiLabels } from "../hooks/useUiLabels";
import { surveyEnglish } from "../i18n/surveyTranslations";
import { labels } from "../i18n/uiLabels";
import { isAdminRole } from "../auth/roles";
import { SessionExpiredError } from "../services/authService";

type Results = { total: number; counts: number[][] };
type Snapshot = { offline?: boolean; live: Results; all: Results | null; readAt: number };
const icons = [Clock3, Users, MessagesSquare];


const english: typeof labels.survey = JSON.parse(JSON.stringify(labels.survey), (_, value) =>
    typeof value === "string" ? surveyEnglish[value] ?? value : value
);

export function SurveyPage() {
    const { user, isAuthenticated, authFetch } = useAuth();
    const allowed = isAuthenticated && isAdminRole(user?.role);
    const { locale: selected } = useUiLabels();
    const locale = selected.startsWith("fr") ? "fr-CA" : "en-CA";
    const l = locale === "fr-CA" ? labels.survey : english;
    const [data, setData] = useState<Snapshot | null>(null);
    const [error, setError] = useState<"setup" | "unavailable" | null>(null);
    const [exclude, setExclude] = useState(true);
    const [percent, setPercent] = useState(true);

    useEffect(() => {
        setData(null);
        setError(null);
        if (!allowed) return;
        const controller = new AbortController();
        let busy = false;
        let stopped = false;
        async function refresh() {
            if (busy || stopped || document.hidden) return;
            busy = true;
            try {
                const response = await authFetch("/api/admin/survey", { signal: controller.signal });
                if ([401, 403].includes(response.status)) stopped = true;
                const body = await response.json();
                if (controller.signal.aborted) return;
                if (!response.ok || !body.data?.live) {
                    setData(null);
                    setError(body.code === "SURVEY_NOT_CONFIGURED" ? "setup" : "unavailable");
                    return;
                }
                setData(body.data);
                setError(null);
            } catch (err) {
                if (controller.signal.aborted) return;
                if (err instanceof SessionExpiredError) stopped = true;
                setData(null);
                setError("unavailable");
            } finally {
                busy = false;
            }
        }
        void refresh();
        const timer = window.setInterval(refresh, 60000);
        document.addEventListener("visibilitychange", refresh);
        return () => {
            controller.abort();
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", refresh);
        };
    }, [allowed, user?.id, authFetch]);

    if (!allowed) return null;
    const view = exclude || !data?.all ? data?.live : data.all;
    return (
        <section lang={locale} dir="ltr" id="clinia-view" aria-label={l.title}>
            <div className="mast">
                <div className="brand"><Activity size={32} aria-hidden="true" /><span>{l.brand}<em>{l.suffix}</em></span></div>
                <span className="module">{l.module}</span>
            </div>
            <div className="content">
                <div className="kicker">{l.kicker}</div>
                <h1>{l.subject}</h1>
                <div className="tools">
                    <div className="pair" role="status">
                        {error ? l[error] : !view || !data ? l.loading : <>
                            <strong>{view.total} {view.total > 1 ? l.total : l.single}</strong>
                            {data.all && !exclude && <span className="tag"><FlaskConical size={14} />{data.live.total === 0 ? l.trials : l.included.replace("{count}", String(data.all.total - data.live.total))}</span>}
                        </>}
                    </div>
                    {view && data && <div className="pair">
                        {data.all ? <label>
                            <input type="checkbox" checked={exclude} onChange={e => setExclude(e.target.checked)} />
                            {l.exclude}
                        </label> : l.excluded}
                        {view.total > 0 && <div className="group">
                            {[true, false].map(mode => <button key={String(mode)} type="button" aria-pressed={mode === percent}
                                onClick={() => setPercent(mode)}>{mode ? l.percent : l.count}</button>)}
                        </div>}
                    </div>}
                </div>
                {view && (view.total === 0 ? <div className="empty">{l.empty}</div> :
                    <div className="charts">
                        {l.questions.map((question, i) => {
                            const Icon = icons[i];
                            const values = view.counts[i];
                            const peak = Math.max(...values);
                            const format = (n: number) => percent
                                ? (n / view.total).toLocaleString(locale, { style: "percent", maximumFractionDigits: 1 })
                                : n;
                            const leaders = question.options.filter((_, j) => values[j] === peak);
                            return <article key={i}>
                                <div className="key">
                                    <span><Icon size={16} /></span>
                                    {String(i + 1).padStart(2, "0")} · {question.category}
                                </div>
                                <h2>{question.title}</h2>
                                <div className="lead">
                                    <strong>{format(peak)}</strong><span>{leaders.join(" · ")}</span>
                                </div>
                                {question.options.map((name, j) => {
                                    const n = values[j];
                                    return <div key={j} className="row">
                                        <div className="line"><span>{name}</span><b>{format(n)}</b></div>
                                        <div className="rail" aria-hidden="true">
                                            <div style={{ width: n / view.total * 100 + "%" }} />
                                        </div>
                                    </div>;
                                })}
                                {i === 2 && <div className="meta">{l.multiple} · {values.reduce((sum, n) => sum + n, 0)} {l.choices} {view.total} {view.total > 1 ? l.total : l.single}</div>}
                            </article>;
                        })}
                    </div>
                )}
                {data && <div className="foot">{data.offline ? l.copy : l.updated} · {new Date(data.readAt).toLocaleString(locale)}</div>}
            </div>
        </section>
    );
}
