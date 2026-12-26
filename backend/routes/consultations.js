import express from "express";
import { listConsultations, readConsultation, addConsultationNote, addNoteAddendum, declareNoteAI, validateExistingNote, addSymptomDecision, acceptPatientCare } from "../services/consultations.js";
import { getTrustedRequestIp } from "../utils/requestIp.js";

const router = express.Router();
const handle = (work, status = 200) => async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const data = await work(req, { ip: getTrustedRequestIp(req) });
        res.status(status).json({ data });
    } catch (err) {
        const statuses = { INVALID_INPUT: 400, FORBIDDEN: 403, CARE_ALREADY_ASSIGNED: 409, STALE_DECISION: 409, NOTE_ALREADY_VALIDATED: 409, STALE_ADDENDUM: 409, AI_ALREADY_DECLARED: 409 };
        const code = Object.hasOwn(statuses, err?.code) ? err.code : "PERSISTENCE_FAILED";
        res.status(statuses[code] || 500).json({ error: { code, message: "Consultation request could not be completed." } });
    }
};
router.get("/", handle((req, metadata) => listConsultations(req.auth, metadata)));
router.get("/:appointmentId", handle((req, metadata) => readConsultation(req.params.appointmentId, req.auth, metadata)));
router.post("/:appointmentId/notes", handle((req, metadata) => addConsultationNote(req.params.appointmentId, req.body?.note, req.auth, process.env.NODE_ENV === "development" ? { ...metadata, review: req.body?.review } : metadata), 201));
router.post("/:appointmentId/accept-care", handle((req, metadata) => acceptPatientCare(req.params.appointmentId, req.auth, metadata)));
if (process.env.NODE_ENV === "development") {
    router.post("/:appointmentId/notes/:noteId/ai-declaration", handle((req, metadata) =>
        declareNoteAI(req.params.appointmentId, req.params.noteId, req.body, req.auth, metadata), 201));
    router.post("/:appointmentId/notes/:noteId/addenda", handle((req, metadata) =>
        addNoteAddendum(req.params.appointmentId, req.params.noteId, req.body, req.auth, metadata), 201));
    router.post("/:appointmentId/notes/:noteId/validation", handle((req, metadata) =>
        validateExistingNote(req.params.appointmentId, req.params.noteId, req.body, req.auth, metadata), 201));
    router.post("/:appointmentId/patient-correction", handle((req, metadata) =>
        addSymptomDecision(req.params.appointmentId, req.body, req.auth, metadata, true), 201));
    router.post("/:appointmentId/symptom-decisions", handle((req, metadata) =>
        addSymptomDecision(req.params.appointmentId, req.body, req.auth, metadata), 201));
}
export default router;
