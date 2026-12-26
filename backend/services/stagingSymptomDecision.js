import mongoose from "mongoose";
import { recordPatientAuditEvent } from "../audit/patientAudit.js";

// Synthetic questionnaire only. This module never writes to the source collection.
const fail = code => { throw { code }; };
// The only correction in this exercise is fixed, not generated or free-form.
const correctionText = "J’ai coché la case « nausée » par erreur. J’ai seulement mal à la tête.";
const choices = ["keep", "not_relevant", "clarify"];
const enabled = auth => process.env.NODE_ENV === "development" && auth?.role === "MEDECIN";
const decisions = () => mongoose.connection.collection("stagingSymptomDecisions");

async function sourceFor({ appointment, patient }, auth, session) {
    if (!enabled(auth) || patient.prenom !== "Clara" || patient.nom !== "Skydive") return null;
    return mongoose.connection.collection("stagingPatientStatements").findOne({
        _id: appointment._id, patientId: patient._id, physicianId: new mongoose.Types.ObjectId(auth.userId),
        scenario: "symptom-02-v1", symptom: "nausea",
    }, { session });
}

export async function symptomReview(encounter, auth) {
    const source = await sourceFor(encounter, auth, null);
    if (!source) return {};
    const entries = await decisions().find({ statementId: source._id, patientId: source.patientId,
        authorId: source.physicianId, scenario: source.scenario },
        { projection: { _id: 0, version: 1, author: 1, createdAt: 1, choice: 1, reason: 1, correction: 1 } })
        .sort({ version: -1 }).toArray();
    const history = entries.filter(row => !row.correction);
    const correction = entries.find(row => row.correction);
    return { symptomReview: { statement: source.statement, history, correction,
        ...(!correction && { proposedCorrection: correctionText }) } };
}

export function validateDecision(input, auth, correction) {
    if (!enabled(auth)) fail("FORBIDDEN");
    if (correction) {
        if (!input || input.confirmed !== true || input.correction !== correctionText
            || !Number.isSafeInteger(input.version) || input.version < 0
            || Object.keys(input).some(k => !["confirmed", "version", "correction"].includes(k))) fail("INVALID_INPUT");
        return;
    }
    if (!input || Object.keys(input).some(k => !["choice", "reason", "confirmed", "version"].includes(k))
        || input.confirmed !== true || !choices.includes(input.choice)
        || typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 1000
        || !Number.isSafeInteger(input.version) || input.version < 0) fail("INVALID_INPUT");
}

export async function appendDecision(encounter, input, auth, metadata, session, correction) {
    const source = await sourceFor(encounter, auth, session);
    if (!source || encounter.appointment.status !== "scheduled") fail("FORBIDDEN");
    const scope = { statementId: source._id, patientId: source.patientId,
        authorId: source.physicianId, scenario: source.scenario };
    const last = await decisions().findOne(scope, { session, sort: { version: -1 } });
    // One shared sequence serializes both kinds of entry. The correction
    // closes this fictional discrepancy, including any stale decision forms.
    if (last?.correction || (last?.version ?? 0) !== input.version) fail("STALE_DECISION");
    const version = input.version + 1;
    // Deterministic primary key prevents duplicate revisions on concurrent retry.
    await decisions().insertOne({
        ...scope, _id: source.scenario + "/" + source._id + "/" + version, version,
        symptom: source.symptom, author: auth.username, authorRole: auth.role,
        confirmed: true, createdAt: new Date(),
        ...(correction ? { correction: correctionText, kind: "patientCorrection", decisionVersion: input.version }
            : { choice: input.choice, reason: input.reason.trim() }),
    }, { session });
    await recordPatientAuditEvent({
        action: "CONSULTATION_NOTE_CREATE", outcome: "SUCCESS", patientId: source.patientId,
        actorUserId: auth.userId, actorRole: auth.role, actorUsername: auth.username,
        ip: metadata.ip, requestPath: "/api/consultations", changedFields: [correction ? "patientCorrection" : "symptomDecision"],
        session, throwOnError: true,
    });
    return { version };
}
