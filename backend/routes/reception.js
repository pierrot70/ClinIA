import express from "express";
import { AdminUser } from "../models/AdminUser.js";
import { Clinique } from "../models/Clinique.js";
import {
    changeCallbackClaim,
    createWalkInPatientAndAppointment,
    createWalkInAppointmentForExistingPatient,
    findReceptionPatientByRamq,
    listWalkInFamilyMedicineOptions,
    enrollWalkInWaitlist,
    withdrawWalkInWaitlist,
    listReceptionWaitlistCallbacks,
    listReceptionHistoricalAppointments,
    recordReceptionHistoricalAttendance,
} from "../services/reception.js";
import { toCreatePatientDTO } from "../dto/patient.dto.js";
import { getRequestContext } from "../app/requestContext.js";
import { getSafeRequestPath } from "../utils/requestLogSafety.js";
import { getTrustedRequestIp } from "../utils/requestIp.js";
import { CLINICAL_WRITE_CONCERN } from "../db/clinicalWriteConcern.js";
import { getReplicaSetStatus } from "../services/dbStatus.js";
import { createWriteVerificationContext, buildWriteVerificationMeta } from "../audit/writeVerification.js";

const router = express.Router();

// A reception account receives only its explicitly assigned clinic directory.
// No patient or scheduling data is exposed by this endpoint.
router.get("/clinics", async (req, res) => {
    try {
        const user = await AdminUser.findOne({
            _id: req.auth?.userId,
            isActive: true,
            role: "RECEPTION",
        }, { assignedClinics: 1 }).lean();

        if (!user) {
            return res.status(403).json({
                error: {
                    code: "FORBIDDEN",
                    message: "Compte reception invalide ou inactif.",
                    retryable: false,
                },
            });
        }

        const assignedIds = (user.assignedClinics || []).map(String);
        const clinics = await Clinique.find(
            { _id: { $in: assignedIds } },
            { nom: 1 }
        ).lean();
        const byId = new Map(clinics.map((clinic) => [String(clinic._id), clinic]));

        return res.status(200).json({
            data: assignedIds
                .map((clinicId) => byId.get(clinicId))
                .filter(Boolean)
                .map((clinic) => ({ _id: String(clinic._id), nom: clinic.nom })),
            meta: { source: "real", model: "mongo" },
        });
    } catch {
        return res.status(500).json({
            error: {
                code: "PERSISTENCE_FAILED",
                message: "Impossible de récupérer les cliniques de réception.",
                retryable: true,
            },
        });
    }
});

router.get("/walk-in-options", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const data = await listWalkInFamilyMedicineOptions({
            clinicId: req.query.clinic,
            patientId: req.query.patient,
            replaceAppointmentId: req.query.replaceAppointmentId,
            compareEarlier: req.query.compareEarlier === "true",
            ...(req.query.extendedSearchAccepted === "true" ? { extendedSearchAccepted: true } : {}),
            bookingProof: req.get?.("X-Reception-Booking-Proof") ?? req.headers?.["x-reception-booking-proof"],
            authUser: req.auth,
        });
        return res.status(200).json({
            data,
            meta: { source: "real", model: "computed" },
        });
    } catch (err) {
        if (err.code === "RECEPTION_REPLAN_REQUIRED" || err.code === "WALK_IN_ALREADY_BOOKED") {
            return res.status(409).json({ error: { code: err.code, message: err.message, retryable: false } });
        }
        if (err.code === "RECEPTION_LOOKUP_REQUIRED") return res.status(403).json({ error: { code: err.code, message: err.message, retryable: false } });
        if (err.code === "INVALID_INPUT" || err.code === "FORBIDDEN") {
            return res.status(err.code === "FORBIDDEN" ? 403 : 400).json({
                error: { code: err.code, message: err.message, retryable: false },
            });
        }
        return res.status(500).json({
            error: {
                code: "PERSISTENCE_FAILED",
                message: "Impossible de rechercher les créneaux de consultation.",
                retryable: true,
            },
        });
    }
});

const waitlistErrors = {
    CALLBACK_IN_PROGRESS: 409, FORBIDDEN: 403, INVALID_INPUT: 400, WAITLIST_CONSENT_REQUIRED: 400, RECEPTION_LOOKUP_REQUIRED: 403,
    RECEPTION_REPLAN_REQUIRED: 409, WALK_IN_ALREADY_BOOKED: 409, WAITLIST_SEARCH_CHANGED: 409, WAITLIST_ALREADY_ENROLLED: 409, WAITLIST_CONTACT_IN_USE: 409, WAITLIST_CLINIC_LIMIT: 409, WAITLIST_ENTRY_CHANGED: 409,
};

function sendWaitlistError(res, error) {
    const code = error?.code;
    if (Object.hasOwn(waitlistErrors, code)) {
        return res.status(waitlistErrors[code]).json({ error: { code, message: error.message, retryable: false } });
    }
    return res.status(500).json({ error: { code: "PERSISTENCE_FAILED", message: "La liste d’attente est indisponible.", retryable: true } });
}

router.post("/waitlist/callbacks/:action", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const data = await changeCallbackClaim({
            clinicId: req.body?.clinic, entryId: req.body?.entryId, action: req.params.action,
            authUser: req.auth, ip: getTrustedRequestIp(req),
        });
        return res.status(200).json({ data });
    } catch (error) {
        return sendWaitlistError(res, error);
    }
});

router.get("/waitlist/callbacks", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const data = await listReceptionWaitlistCallbacks({
            clinicId: req.query.clinicId, authUser: req.auth, ip: getTrustedRequestIp(req),
        });
        return res.status(200).json({ data, meta: { source: "real", model: "computed" } });
    } catch (error) {
        return sendWaitlistError(res, error);
    }
});

router.post("/walk-in-waitlist", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { clinic, insuranceNumber, channel, telephone, telephoneSms, courriel, nom, prenom, consent, patientId, bookingProof, replaceAppointmentId } = req.body ?? {};
    try {
        const data = await enrollWalkInWaitlist({
            clinicId: clinic, insuranceNumber, channel, telephone, telephoneSms, courriel, nom, prenom, consent, patientId, bookingProof,
            replaceAppointmentId, authUser: req.auth, ip: getTrustedRequestIp(req),
        });
        return res.status(201).json({ data, meta: { source: "real", model: "mongo" } });
    } catch (error) {
        return sendWaitlistError(res, error);
    }
});

router.post("/walk-in-waitlist/withdraw", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { clinic, patientId, entryId, bookingProof } = req.body ?? {};
    try {
        const data = await withdrawWalkInWaitlist({
            clinicId: clinic, patientId, entryId, bookingProof, authUser: req.auth, ip: getTrustedRequestIp(req),
        });
        return res.status(200).json({ data, meta: { source: "real", model: "mongo" } });
    } catch (error) {
        return sendWaitlistError(res, error);
    }
});

router.get("/patient-lookup", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const data = await findReceptionPatientByRamq({
            clinicId: req.query.clinic,
            ramq: req.query.ramq,
            authUser: req.auth,
            audit: {
                actorUserId: req.auth?.userId,
                actorUsername: req.auth?.username,
                ip: getTrustedRequestIp(req),
                requestPath: getSafeRequestPath(req),
            },
        });
        return res.status(200).json({
            data,
            meta: { source: "real", model: "mongo" },
        });
    } catch (err) {
        if (err.code === "RECEPTION_LOOKUP_REQUIRED") return res.status(403).json({ error: { code: err.code, message: err.message, retryable: false } });
        if (err.code === "INVALID_INPUT" || err.code === "FORBIDDEN") {
            return res.status(err.code === "FORBIDDEN" ? 403 : 400).json({
                error: { code: err.code, message: err.message, retryable: false },
            });
        }
        return res.status(500).json({
            error: {
                code: "PERSISTENCE_FAILED",
                message: "Impossible de rechercher le patient.",
                retryable: true,
            },
        });
    }
});

function sendAttendanceError(res, err) {
    const status = ["FORBIDDEN", "RECEPTION_LOOKUP_REQUIRED"].includes(err.code) ? 403
        : err.code === "INVALID_INPUT" ? 400 : err.code === "RECEPTION_HISTORY_CONFLICT" ? 409 : 500;
    return res.status(status).json({ error: { code: status === 500 ? "PERSISTENCE_FAILED" : err.code,
        message: status === 500 ? "Impossible de traiter la déclaration de présence." : err.message, retryable: status === 500 } });
}

router.post("/historical-appointments/query", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const data = await listReceptionHistoricalAppointments({ clinicId: req.body?.clinic, patientId: req.body?.patientId,
            bookingProof: req.body?.bookingProof, authUser: req.auth, audit: { ip: getTrustedRequestIp(req) } });
        return res.status(200).json({ data, meta: { source: "real", model: "mongo" } });
    } catch (err) { return sendAttendanceError(res, err); }
});

router.patch("/historical-appointments/:id/attendance", async (req, res) => {
    res.set("Cache-Control", "no-store");
    // No other field can be interpreted as clinical closure or a correction.
    if (Object.keys(req.body || {}).some(key => !["clinic", "patientId", "bookingProof", "outcome"].includes(key))) {
        return res.status(400).json({ error: { code: "INVALID_INPUT", message: "Champ de déclaration invalide.", retryable: false } });
    }
    try {
        const verification = createWriteVerificationContext(req);
        const requestContext = getRequestContext(req);
        const replicaSet = await getReplicaSetStatus();
        const { writeAuditRecorded, ...data } = await recordReceptionHistoricalAttendance({ clinicId: req.body?.clinic,
            patientId: req.body?.patientId, appointmentId: req.params.id, bookingProof: req.body?.bookingProof, outcome: req.body?.outcome,
            authUser: req.auth, audit: { ...verification, replicaSet, ip: getTrustedRequestIp(req),
                requestId: requestContext.requestId, instanceId: requestContext.instanceId } });
        return res.status(200).json({ data, meta: { source: "real", model: "mongo",
            writeVerification: buildWriteVerificationMeta({ ...verification, writeAuditRecorded }) } });
    } catch (err) { return sendAttendanceError(res, err); }
});

router.post("/walk-in-bookings", async (req, res) => {
    const existingPatientId = req.body?.patientId;
    const commonFieldsAreMissing = !req.body?.specialist || !req.body?.clinic ||
        !req.body?.date || !req.body?.time;
    if (req.body?.selectionMode !== undefined && !["priority", "earlier"].includes(req.body.selectionMode)) {
        return res.status(400).json({ error: { code: "INVALID_INPUT", message: "Mode de sélection invalide.", retryable: false } });
    }
    if (req.body?.extendedSearchAccepted !== undefined && typeof req.body.extendedSearchAccepted !== "boolean") {
        return res.status(400).json({ error: { code: "INVALID_INPUT", message: "Confirmation de recherche élargie invalide.", retryable: false } });
    }
    if (commonFieldsAreMissing || (existingPatientId && req.body?.patient) || (req.body?.replaceAppointmentId && !existingPatientId)) {
        return res.status(400).json({
            error: {
                code: "INVALID_INPUT",
                message: "Le patient, le créneau et la clinique sont requis.",
                retryable: false,
            },
        });
    }

    let patientDto = null;
    if (!existingPatientId) {
        try {
            patientDto = toCreatePatientDTO(req.body?.patient || {});
        } catch (err) {
            return res.status(400).json({
                error: {
                    code: err.code || "INVALID_INPUT",
                    message: err.message || "Informations patient invalides.",
                    retryable: false,
                },
            });
        }
        if (!patientDto.nom || !patientDto.prenom || !patientDto.num_assurance_maladie) {
            return res.status(400).json({
                error: {
                    code: "INVALID_INPUT",
                    message: "Le patient, le créneau et la clinique sont requis.",
                    retryable: false,
                },
            });
        }
    }

    try {
        const requestContext = getRequestContext(req);
        // One server-generated ID per request, retained across transaction retries.
        const verification = createWriteVerificationContext(req);
        const replicaSet = await getReplicaSetStatus();
        const booking = {
            clinicId: req.body.clinic,
            originClinicId: req.body.originClinic,
            selectionMode: req.body.selectionMode ?? "priority",
            ...(req.body.extendedSearchAccepted === true ? { extendedSearchAccepted: true } : {}),
            specialistId: req.body.specialist,
            date: req.body.date,
            time: req.body.time,
            slotType: req.body.slotType,
            authUser: req.auth,
            audit: {
                ...verification,
                writeConcern: CLINICAL_WRITE_CONCERN,
                replicaSet,
                actorUserId: req.auth?.userId,
                actorUsername: req.auth?.username,
                ip: getTrustedRequestIp(req),
                requestPath: getSafeRequestPath(req),
                requestId: requestContext.requestId,
                instanceId: requestContext.instanceId,
            },
        };
        const { writeAuditRecorded, ...data } = existingPatientId
            ? await createWalkInAppointmentForExistingPatient({
                ...booking,
                patientId: existingPatientId,
                bookingProof: req.body.bookingProof,
                replaceAppointmentId: req.body.replaceAppointmentId,
            })
            : await createWalkInPatientAndAppointment({
                ...booking,
                patientDto,
            });
        return res.status(201).json({
            data,
            meta: {
                source: "real", model: "mongo",
                writeVerification: buildWriteVerificationMeta({ ...verification, writeAuditRecorded }),
            },
        });
    } catch (err) {
        if (
            [
                "INVALID_INPUT",
                "INVALID_TIME",
                "INVALID_DATE",
                "PATIENT_ARCHIVED",
            ].includes(err.code)
        ) {
            return res.status(400).json({
                error: { code: err.code, message: err.message, retryable: false },
            });
        }
        if (
            [
                "FORBIDDEN",
                "RECEPTION_LOOKUP_REQUIRED",
                "NO_AVAILABILITY",
                "PATIENT_ALREADY_EXISTS",
                "RECEIVING_PHYSICIAN_UNAVAILABLE",
                "RECEPTION_REPLAN_REQUIRED",
                "WALK_IN_ALREADY_BOOKED",
                "SPECIALIST_ALREADY_BOOKED",
                "PATIENT_ALREADY_BOOKED",
                "MAXIMUM_APPOINTMENTS_REACHED",
            ].includes(err.code)
        ) {
            return res.status(["FORBIDDEN", "RECEPTION_LOOKUP_REQUIRED"].includes(err.code) ? 403 : 409).json({
                error: { code: err.code, message: err.message, retryable: false },
            });
        }
        return res.status(500).json({
            error: {
                code: "PERSISTENCE_FAILED",
                message: "Impossible de créer le dossier et le rendez-vous.",
                retryable: true,
            },
        });
    }
});

export default router;
