import { requireIpsClinicalScope } from "../middleware/ipsClinicalScope.js";
import clinicalCareAccessRouter from "../routes/clinicalCareAccess.js";
import appointmentsRouter from "../routes/appointments.js";
import ownAvailabilityRouter from "../routes/ownAvailability.js";
import patientsRouter from "../routes/patients.js";
import cliniquesRouter from "../routes/cliniques.js";
import specialistsRouter from "../routes/specialists.js";
import securityIncidentsRouter from "../routes/securityIncidents.js";
import cspReportsRouter from "../routes/cspReports.js";
import openaiLogsRouter from "../routes/openaiLogs.js";
import clinicianCommentsRouter from "../routes/clinicianComments.js";
import authRouter from "../routes/auth.js";
import translationRouter from "../routes/translation.js";
import mocksRouter from "../routes/mocks.js";
import healthRouter from "../routes/health.js";
import invitationRouter from "../routes/invitation.js";
import surveyRouter from "../routes/survey.js";
import dbStatusRouter from "../routes/dbStatus.js";
import writeOperationAuditsRouter from "../routes/writeOperationAudits.js";
import coordinationRequestsRouter from "../routes/coordinationRequests.js";
import clinicalSupportAccessRouter from "../routes/clinicalSupportAccess.js";
import receptionRouter from "../routes/reception.js";
import consultationsRouter from "../routes/consultations.js";
import clinicalTermsRouter from "../routes/clinicalTerms.js";
import validationReportsRouter from "../routes/validationReports.js";

import { verifyJWT } from "../middleware/verifyJWT.js";
import { attachOptionalAuth } from "../middleware/attachOptionalAuth.js";
import { requireRole } from "../middleware/requireRole.js";
import { loi25DataLeakGuard } from "../middleware/loi25DataLeakGuard.js";
import { AUTH_ROLES } from "../auth/constants.js";
import { createAiAnalyzeRouter } from "../routes/aiAnalyze.js";

function requireDirectoryAccess(req, res, next) {
    const readRoles = [
        AUTH_ROLES.USER,
        AUTH_ROLES.MEDECIN,
        AUTH_ROLES.IPS,
        AUTH_ROLES.ADMIN,
        AUTH_ROLES.SUPERADMIN,
    ];
    const writeRoles = [AUTH_ROLES.ADMIN, AUTH_ROLES.SUPERADMIN];

    return requireRole(...(req.method === "GET" ? readRoles : writeRoles))(
        req,
        res,
        next
    );
}

export function registerRoutes(app, deps) {
    const {
        massDownloadRestrictionGuard,
        patientsMassDownloadDetector,
        openAILogsExportMassDownloadDetector,
        aiAnalyzeRouter,
    } = deps;

    app.use("/api/health", healthRouter);
    app.use("/api/invitation", invitationRouter);

    // CSP reports are browser telemetry, not user API requests. The route
    // only accepts minimized reports and applies its own IP-based limit.
    app.use("/api/security/csp-reports", cspReportsRouter);

    app.use("/api/ai", aiAnalyzeRouter || createAiAnalyzeRouter({}));

    app.use("/api/auth", authRouter);
    app.use("/api/my-availability", verifyJWT, requireRole(AUTH_ROLES.MEDECIN, AUTH_ROLES.IPS), ownAvailabilityRouter);
    app.use("/api/consultations", verifyJWT, requireIpsClinicalScope("consultations"), requireRole(AUTH_ROLES.MEDECIN, AUTH_ROLES.IPS),
        massDownloadRestrictionGuard, loi25DataLeakGuard, consultationsRouter);

    app.use(
        "/api/appointments",
        verifyJWT,
        requireIpsClinicalScope("appointments"),
        requireRole(
            AUTH_ROLES.USER,
            AUTH_ROLES.MEDECIN,
            AUTH_ROLES.IPS,
            AUTH_ROLES.ADMIN,
            AUTH_ROLES.SUPERADMIN
        ),
        loi25DataLeakGuard,
        appointmentsRouter
    );
    app.use(
        "/api/patients",
        verifyJWT,
        requireIpsClinicalScope("patients"),
        // Reception uses only clinic-scoped /api/reception workflows, never
        // the generic patient record, clinical profile or note endpoints.
        requireRole(
            AUTH_ROLES.USER,
            AUTH_ROLES.MEDECIN,
            AUTH_ROLES.IPS,
            AUTH_ROLES.ADMIN,
            AUTH_ROLES.SUPERADMIN
        ),
        massDownloadRestrictionGuard,
        patientsMassDownloadDetector,
        loi25DataLeakGuard,
        patientsRouter
    );
    app.use(
        "/api/reception",
        verifyJWT,
        requireRole(AUTH_ROLES.RECEPTION),
        loi25DataLeakGuard,
        receptionRouter
    );
    app.use(
        "/api/cliniques",
        verifyJWT,
        requireIpsClinicalScope("directory"),
        requireDirectoryAccess,
        loi25DataLeakGuard,
        cliniquesRouter
    );
    app.use(
        "/api/specialists",
        verifyJWT,
        requireIpsClinicalScope("directory"),
        requireDirectoryAccess,
        loi25DataLeakGuard,
        specialistsRouter
    );
    app.use(
        "/api/security/incidents",
        verifyJWT,
        requireRole(AUTH_ROLES.ADMIN, AUTH_ROLES.SUPERADMIN),
        loi25DataLeakGuard,
        securityIncidentsRouter
    );
    app.use(
        "/api/openai-logs",
        verifyJWT,
        requireRole(AUTH_ROLES.ADMIN, AUTH_ROLES.SUPERADMIN),
        massDownloadRestrictionGuard,
        openAILogsExportMassDownloadDetector,
        loi25DataLeakGuard,
        openaiLogsRouter
    );
    app.use(
        "/api/admin/survey",
        verifyJWT,
        requireRole(AUTH_ROLES.ADMIN, AUTH_ROLES.SUPERADMIN),
        loi25DataLeakGuard,
        surveyRouter
    );
    app.use(
        "/api/db-status",
        verifyJWT,
        requireRole(AUTH_ROLES.ADMIN, AUTH_ROLES.SUPERADMIN),
        loi25DataLeakGuard,
        dbStatusRouter
    );
    app.use(
        "/api/coordination-requests",
        verifyJWT,
        requireRole(AUTH_ROLES.ADMIN, AUTH_ROLES.SUPERADMIN),
        loi25DataLeakGuard,
        coordinationRequestsRouter
    );
    app.use(
        "/api/clinical-support-access",
        verifyJWT,
        loi25DataLeakGuard,
        clinicalSupportAccessRouter
    );
    app.use(
        "/api/clinical-terms",
        verifyJWT,
        requireIpsClinicalScope("clinicalTerms"),
        loi25DataLeakGuard,
        clinicalTermsRouter
    );
    // Dedicated owner/recipient access with finite expiry and append-only notes.
    app.use("/api/clinical-care-access", verifyJWT,
        requireRole(AUTH_ROLES.IPS, AUTH_ROLES.MEDECIN),
        massDownloadRestrictionGuard, loi25DataLeakGuard, clinicalCareAccessRouter);
    app.use("/api/validation-reports", validationReportsRouter);
    app.use(
        "/api/write-operation-audits",
        verifyJWT,
        loi25DataLeakGuard,
        writeOperationAuditsRouter
    );
    app.use(
        "/api/clinician-comments",
        attachOptionalAuth,
        loi25DataLeakGuard,
        clinicianCommentsRouter
    );
    app.use(
        "/api/mocks",
        verifyJWT,
        requireRole(AUTH_ROLES.ADMIN, AUTH_ROLES.SUPERADMIN),
        mocksRouter
    );
    app.use(
        "/api/auth",
        loi25DataLeakGuard,
        authRouter
    );
    app.use("/api/translation", translationRouter);
}
