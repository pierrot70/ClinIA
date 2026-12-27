import mongoose from "mongoose";
import { AdminUser } from "../models/AdminUser.js";
import { Specialist } from "../models/Specialist.js";
import { Appointment } from "../models/Appointment.js";
import { Patient } from "../models/Patient.js";
import { PatientConsultationNote } from "../models/PatientConsultationNote.js";
import { PatientSharedConsultationNote } from "../models/PatientSharedConsultationNote.js";
import { recordPatientAuditEvent } from "../audit/patientAudit.js";
import { CLINICAL_WRITE_CONCERN } from "../db/clinicalWriteConcern.js";

const MAX_SHARED_NOTES = 500;
const fail = (code) => { throw { code }; };
const id = (value) => typeof value === "string" && /^[a-f\d]{24}$/i.test(value);

async function physicianSpecialists(auth, session = null) {
    if (!["MEDECIN", "IPS"].includes(auth?.role) || !id(auth?.userId)) fail("FORBIDDEN");
    const active = await AdminUser.findOne({ _id: auth.userId, role: auth.role, isActive: true }, { _id: 1 }).session(session).lean();
    if (!active) fail("FORBIDDEN");
    const specialists = await Specialist.find({ accountUserId: auth.userId, ...(auth.role === "IPS" ? { specialite: "IPS" } : {}) }, { _id: 1 }).session(session).lean();
    if (auth.role === "IPS" && !specialists.length) fail("FORBIDDEN");
    return specialists.map((entry) => entry._id);
}

async function access(appointmentId, auth, session = null) {
    if (!id(appointmentId)) fail("INVALID_INPUT");
    const specialists = await physicianSpecialists(auth, session);
    const appointment = await Appointment.findOne({
        _id: appointmentId, specialist: { $in: specialists },
        ...(auth.role === "IPS" ? { ownerUserId: auth.userId } : {}),
        status: { $in: ["scheduled", "completed"] },
    }, { patient: 1, status: 1, date: 1, time: 1, ...(auth.role === "IPS" ? { specialist: 1, ownerUserId: 1 } : {}) }).session(session).lean();
    // Deliberately indistinguishable missing/unrelated/cancelled appointment.
    if (!appointment) fail("FORBIDDEN");
    // This exact assigned encounter authorizes consultation access without
    // changing the professional responsible for the patient's dossier.
    const patient = await Patient.findOne({ _id: appointment.patient, archivedAt: null }, {
        nom: 1, prenom: 1, ownerUserId: 1, "secure_request_profile.clinicalNotes": 1,
    }).session(session).lean();
    if (!patient) fail("FORBIDDEN");
    const inCare = String(patient.ownerUserId || "") === auth.userId;
    return { appointment, patient, inCare, fullHistory: appointment.status === "scheduled" || inCare };
}

async function lockAuthorization(appointment, patient, auth, session) {
    // Serialize writes against account deactivation, specialist relinking,
    // appointment changes and patient archival. Transactions retry conflicts.
    const specialists = await Specialist.find({ accountUserId: auth.userId, ...(auth.role === "IPS" ? { specialite: "IPS" } : {}) }, { _id: 1 }).session(session).lean();
    const checks = [
        [AdminUser, { _id: auth.userId, role: auth.role, isActive: true }],
        [Specialist, { _id: auth.role === "IPS" ? appointment.specialist : { $in: specialists.map(s => s._id) }, accountUserId: auth.userId,
            ...(auth.role === "IPS" ? { specialite: "IPS" } : {}) }],
        [Appointment, { _id: appointment._id, status: appointment.status,
            ...(auth.role === "IPS" ? { ownerUserId: auth.userId, specialist: { $in: specialists.map(s => s._id) } } : {}) }],
        [Patient, { _id: patient._id, archivedAt: null,
            ...(auth.role === "IPS" ? { ownerUserId: patient.ownerUserId ?? null } : {}) }],
    ];
    for (const [model, filter] of checks) {
        const result = await model.updateOne(filter, { $inc: { __v: 1 } }, { session });
        if (result.modifiedCount !== 1) fail("FORBIDDEN");
    }
}

async function audit(action, patient, auth, metadata, session = null) {
    await recordPatientAuditEvent({
        action, outcome: "SUCCESS", patientId: patient._id,
        actorUserId: auth.userId, actorRole: auth.role, actorUsername: auth.username,
        ip: metadata.ip, requestPath: "/api/consultations", session, throwOnError: true,
        changedFields: action === "PATIENT_CARE_ACCEPT" ? ["ownerUserId"] :
            action === "CONSULTATION_NOTE_CREATE" ? ["consultationNote"] :
            action === "CONSULTATION_AI_DECLARE" ? ["aiTool", "modelVersion"] :
            action === "CONSULTATION_ADDENDUM_CREATE" ? ["addendum", "draftMethod", "physicianValidation"] :
            action === "CONSULTATION_NOTE_VALIDATE" ? ["draftMethod", "physicianValidation"] : [],
    });
}

export async function listConsultations(auth, metadata = {}) {
    const specialists = await physicianSpecialists(auth);
    const appointments = await Appointment.find({ specialist: { $in: specialists }, ...(auth.role === "IPS" ? { ownerUserId: auth.userId } : {}), status: { $in: ["scheduled", "completed"] } }, {
        patient: 1, date: 1, time: 1, status: 1,
    }).sort({ date: -1, time: -1, _id: -1 }).limit(100).lean();
    const patients = await Patient.find({ _id: { $in: appointments.map(a => a.patient) }, archivedAt: null }, { nom: 1, prenom: 1 }).lean();
    const byId = new Map(patients.map(p => [String(p._id), p]));
    // Only identifiers needed to select an assigned encounter; no RAMQ/profile.
    await audit("CONSULTATION_READ", { _id: null }, auth, metadata);
    return appointments.filter(a => byId.has(String(a.patient))).map(({ _id, date, time, status, patient }) => ({
        _id, date, time, status, patient: byId.get(String(patient)),
    }));
}

export async function readConsultation(appointmentId, auth, metadata = {}) {
    const { appointment, patient, inCare, fullHistory } = await access(appointmentId, auth);
    const filter = { patientId: patient._id, ...(!fullHistory ? { authorUserId: auth.userId, appointmentId } : {}) };
    const encounterNotes = await PatientConsultationNote.find(filter, { note: 1, authorUserId: 1, appointmentId: 1, createdAt: 1 })
        .sort({ createdAt: 1, _id: 1 }).lean();
    // Shared consultation entries remain part of the dossier after the access
    // invitation expires or is revoked. Only the existing full-history policy
    // authorizes them here; completed foreign encounters never query this set.
    const sharedNotes = fullHistory ? await PatientSharedConsultationNote.find({ patientId: patient._id }, {
        note: 1, authorUserId: 1, authorRole: 1, authorSpecialty: 1, createdAt: 1,
    }).sort({ createdAt: -1, _id: -1 }).limit(MAX_SHARED_NOTES + 1).lean() : [];
    const sharedNotesTruncated = fullHistory && sharedNotes.length > MAX_SHARED_NOTES;
    const notes = [
        ...encounterNotes.map(note => ({ ...note, source: "CONSULTATION", authorRole: null, authorSpecialty: null })),
        ...sharedNotes.slice(0, MAX_SHARED_NOTES).map(note => ({ ...note, source: "SHARED", appointmentId: null })),
    ].sort((a, b) => (new Date(a.createdAt).getTime() || 0) - (new Date(b.createdAt).getTime() || 0)
        || String(a._id).localeCompare(String(b._id)));
    const reviewEnabled = isPhysician(auth);
    if (encounterNotes.length) {
        const reviews = await validations().find({
            patientId: patient._id, _id: { $in: encounterNotes.map(n => n._id) },
        }).toArray();
        const byNote = new Map(reviews.map(row => [String(row._id), row]));
        const byParent = new Map();
        const declared = new Map();
        if (reviews.length) {
            const declarations = await aiDeclarations().find({
                patientId: patient._id, noteId: { $in: reviews.map(r => r._id) },
            }, { projection: { tool: 1, modelVersion: 1, declaredBy: 1, declaredAt: 1 } }).toArray();
            for (const { _id, ...info } of declarations) declared.set(_id, { ...info, tool: canonicalTool(info.tool) });
            const rows = await addenda().find({
                patientId: patient._id, noteId: { $in: reviews.map(r => r._id) },
            }, { projection: { _id: 0, noteId: 1, number: 1, reason: 1, text: 1, method: 1, validator: 1, validatedAt: 1 } })
                .sort({ number: 1 }).toArray();
            for (const { noteId, ...entry } of rows) {
                const key = String(noteId);
                if (!byParent.has(key)) byParent.set(key, []);
                byParent.get(key).push(entry);
            }
        }
        for (const note of notes) {
            if (note.source !== "CONSULTATION") continue;
            const row = byNote.get(String(note._id));
            if (row) {
                note.addenda = byParent.get(String(note._id)) || [];
                note.canAppend = reviewEnabled && appointment.status === "scheduled" && String(note.appointmentId) === appointmentId
                    && String(note.authorUserId) === auth.userId && String(row.validatorId) === auth.userId
                    && row.confirmed === true && String(row.appointmentId) === appointmentId;
                note.review = { method: row.method, validator: row.validator, validatedAt: row.validatedAt };
                if (row.method === "assisted") note.review.ai = declared.get(aiKey(note._id, null));
                for (const item of note.addenda) {
                    if (item.method === "assisted") item.ai = declared.get(aiKey(note._id, item.number));
                }
            } else {
                note.canValidate = reviewEnabled && appointment.status === "scheduled" && String(note.appointmentId) === appointmentId
                    && String(note.authorUserId) === auth.userId;
            }
        }
    }
    const authors = await AdminUser.find({ _id: { $in: notes.map(n => n.authorUserId) } }, { username: 1 }).lean();
    const authorNames = new Map(authors.map(a => [String(a._id), a.username]));
    await audit("CONSULTATION_READ", patient, auth, metadata);
    return {
        patient: { _id: patient._id, nom: patient.nom, prenom: patient.prenom },
        appointment, notes: notes.map(n => ({ ...n, author: authorNames.get(String(n.authorUserId)) || String(n.authorUserId) })),
        legacyNote: fullHistory ? patient.secure_request_profile?.clinicalNotes || "" : "",
        ...process.env.NODE_ENV === "development"
            ? await (await import("./stagingSymptomDecision.js")).symptomReview({ appointment, patient }, auth) : {},
        ...(reviewEnabled && { reviewRequired: true, aiTools: AI_TOOLS }),
        fullHistory, sharedNotesTruncated,
        canAddNote: appointment.status === "scheduled",
        canAcceptCare: !patient.ownerUserId,
        inCare,
    };
}

async function transaction(work) {
    const session = await mongoose.startSession();
    try {
        let result;
        await session.withTransaction(async () => { result = await work(session); }, { writeConcern: CLINICAL_WRITE_CONCERN });
        return result;
    } finally { await session.endSession(); }
}

const isPhysician = auth => auth?.role === "MEDECIN";
// Keep existing development records separate from production. No migration of clinical notes.
const noteCollection = suffix => mongoose.connection.collection(
    (process.env.NODE_ENV === "development" ? "stagingNote" : "consultationNote") + suffix
);
const validations = () => noteCollection("Validations");

// A physician declaration, never inferred from the text or a configured default model.
const aiDeclarations = () => noteCollection("AiDeclarations");
const aiKey = (noteId, number) => String(noteId) + "/" + (number ?? "note");
const identifier = value => typeof value === "string" && value.length <= 100
    && value.trim() === value && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._:+()/\-]*$/u.test(value);

// One catalog for the menu, new declarations and legacy display. Preserve the stored history.
const AI_TOOLS = ["ChatGPT Skydive", "ChatGPT", "Claude", "Google Gemini", "Microsoft Copilot", "Perplexity"];
const toolKey = value => value.normalize("NFKC").toLowerCase().replace(/[\s._-]+/g, "");
const toolNames = new Map(AI_TOOLS.map(name => [toolKey(name), name]));
toolNames.set("skydive", "ChatGPT Skydive");
toolNames.set("gemini", "Google Gemini");

function canonicalTool(value) {
    return toolNames.get(toolKey(value)) ?? value.trim().replace(/ +/g, " ");
}

function checkAI(ai) {
    // null explicitly means the model version was unavailable.
    if (!identifier(ai?.tool) || (ai.modelVersion !== null && !identifier(ai.modelVersion))
        || Object.keys(ai).some(key => !["tool", "modelVersion"].includes(key))) fail("INVALID_INPUT");
}

async function insertAI(noteId, number, appointment, patient, ai, auth, metadata, session) {
    const _id = aiKey(noteId, number);
    if (await aiDeclarations().findOne({ _id }, { session })) fail("AI_ALREADY_DECLARED");
    await aiDeclarations().insertOne({
        _id, noteId, number, patientId: patient._id, appointmentId: appointment._id,
        tool: canonicalTool(ai.tool), modelVersion: ai.modelVersion,
        declaredBy: auth.username, declaredById: new mongoose.Types.ObjectId(auth.userId), declaredAt: new Date(),
    }, { session });
    await audit("CONSULTATION_AI_DECLARE", patient, auth, metadata, session);
}

// Older assisted entries can be supplemented once without changing the validated records.
export async function declareNoteAI(appointmentId, noteId, input, auth, metadata = {}) {
    if (!isPhysician(auth)) fail("FORBIDDEN");
    if (!id(noteId) || input?.confirmed !== true
        || (input.number !== null && (!Number.isSafeInteger(input.number) || input.number < 1))
        || Object.keys(input).some(key => !["confirmed", "number", "ai"].includes(key))) fail("INVALID_INPUT");
    checkAI(input.ai);
    return transaction(async session => {
        const { patient, appointment } = await access(appointmentId, auth, session);
        if (appointment.status !== "scheduled") fail("FORBIDDEN");
        await lockAuthorization(appointment, patient, auth, session);
        const scope = { patientId: patient._id, appointmentId: appointment._id };
        const note = await PatientConsultationNote.findOne({
            ...scope, _id: noteId, authorUserId: auth.userId,
        }, { _id: 1 }).session(session).lean();
        if (!note) fail("FORBIDDEN");
        const target = { ...scope, confirmed: true, role: "MEDECIN", validatorId: new mongoose.Types.ObjectId(auth.userId) };
        const validation = await validations().findOne({ ...target, _id: note._id }, { session });
        if (!validation) fail("FORBIDDEN");
        const entry = input.number === null ? validation : await addenda().findOne({
            ...target, noteId: note._id, number: input.number,
        }, { session });
        if (entry?.method !== "assisted") fail("FORBIDDEN");
        await insertAI(note._id, input.number, appointment, patient, input.ai, auth, metadata, session);
        return { recorded: true };
    });
}

function checkReview(input, auth) {
    if (!isPhysician(auth)) fail("FORBIDDEN");
    if (input?.confirmed !== true || !["manual", "assisted"].includes(input.method)
        || Object.keys(input).some(key => !["method", "confirmed", "ai"].includes(key))) fail("INVALID_INPUT");
    if (input.method === "assisted") checkAI(input.ai);
    else if ("ai" in input) fail("INVALID_INPUT");
}

async function recordValidation(noteId, appointment, patient, input, auth, metadata, session) {
    if (await validations().findOne({ _id: noteId }, { session })) fail("NOTE_ALREADY_VALIDATED");
    await validations().insertOne({
        _id: noteId, appointmentId: appointment._id, patientId: patient._id,
        method: input.method, confirmed: true, validatorId: new mongoose.Types.ObjectId(auth.userId),
        validator: auth.username, role: auth.role, validatedAt: new Date(),
    }, { session });
    if (input.ai) await insertAI(noteId, null, appointment, patient, input.ai, auth, metadata, session);
    await audit("CONSULTATION_NOTE_VALIDATE", patient, auth, metadata, session);
}

const addenda = () => noteCollection("Addenda");

export async function addNoteAddendum(appointmentId, noteId, input, auth, metadata = {}) {
    checkReview(input?.review, auth);
    if (!id(noteId) || !Number.isSafeInteger(input.previous) || input.previous < 0
        || typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 1000
        || typeof input.text !== "string" || !input.text.trim() || input.text.length > 20000
        || Object.keys(input).some(k => !["previous", "text", "reason", "review"].includes(k))) fail("INVALID_INPUT");
    return transaction(async session => {
        const { patient, appointment } = await access(appointmentId, auth, session);
        if (appointment.status !== "scheduled") fail("FORBIDDEN");
        await lockAuthorization(appointment, patient, auth, session);
        const scope = { patientId: patient._id, appointmentId: appointment._id };
        const note = await PatientConsultationNote.findOne({
            ...scope, _id: noteId, authorUserId: auth.userId,
        }, { _id: 1 }).session(session).lean();
        const validatorId = new mongoose.Types.ObjectId(auth.userId);
        if (!note || !await validations().findOne({
            ...scope, _id: note._id, confirmed: true, validatorId, role: "MEDECIN",
        }, { session })) fail("FORBIDDEN");

        // Reject stale forms and duplicate submissions without updating any prior entry.
        const parent = { ...scope, noteId: note._id };
        const last = await addenda().findOne(parent, { session, sort: { number: -1 } });
        if ((last?.number ?? 0) !== input.previous) fail("STALE_ADDENDUM");
        const number = input.previous + 1;
        await addenda().insertOne({
            ...parent, _id: String(note._id) + "/" + number, number,
            reason: input.reason.trim(), text: input.text.trim(), method: input.review.method,
            validatorId, validator: auth.username, role: auth.role, confirmed: true, validatedAt: new Date(),
        }, { session });
        if (input.review.ai) await insertAI(note._id, number, appointment, patient, input.review.ai, auth, metadata, session);
        await audit("CONSULTATION_ADDENDUM_CREATE", patient, auth, metadata, session);
        return { number };
    });
}

export async function validateExistingNote(appointmentId, noteId, input, auth, metadata = {}) {
    checkReview(input, auth);
    if (!id(noteId)) fail("INVALID_INPUT");
    return transaction(async session => {
        const { patient, appointment } = await access(appointmentId, auth, session);
        if (appointment.status !== "scheduled") fail("FORBIDDEN");
        await lockAuthorization(appointment, patient, auth, session);
        const note = await PatientConsultationNote.findOne({
            _id: noteId, patientId: patient._id, appointmentId, authorUserId: auth.userId,
        }, { _id: 1 }).session(session).lean();
        if (!note) fail("FORBIDDEN");
        await recordValidation(note._id, appointment, patient, input, auth, metadata, session);
        return { _id: note._id };
    });
}

export async function addConsultationNote(appointmentId, note, auth, metadata = {}) {
    if (isPhysician(auth)) checkReview(metadata.review, auth);
    else if (metadata.review !== undefined) fail("FORBIDDEN");
    if (typeof note !== "string" || !note.trim() || note.length > 20000) fail("INVALID_INPUT");
    return transaction(async (session) => {
        const { patient, appointment } = await access(appointmentId, auth, session);
        if (appointment.status !== "scheduled") fail("FORBIDDEN");
        await lockAuthorization(appointment, patient, auth, session);
        const [entry] = await PatientConsultationNote.create([{
            patientId: patient._id, appointmentId, authorUserId: auth.userId, note: note.trim(),
        }], { session });
        await audit("CONSULTATION_NOTE_CREATE", patient, auth, metadata, session);
        if (isPhysician(auth)) {
            await recordValidation(entry._id, appointment, patient, metadata.review, auth, metadata, session);
        }
        return { _id: entry._id };
    });
}

export async function addSymptomDecision(appointmentId, input, auth, metadata = {}, correction = false) {
    if (process.env.NODE_ENV !== "development") fail("FORBIDDEN");
    const { validateDecision, appendDecision } = await import("./stagingSymptomDecision.js");
    validateDecision(input, auth, correction);
    return transaction(async session => {
        const encounter = await access(appointmentId, auth, session);
        await lockAuthorization(encounter.appointment, encounter.patient, auth, session);
        return appendDecision(encounter, input, auth, metadata, session, correction);
    });
}

export async function acceptPatientCare(appointmentId, auth, metadata = {}) {
    return transaction(async (session) => {
        const { appointment, patient, inCare } = await access(appointmentId, auth, session);
        if (inCare) return { accepted: true };
        if (patient.ownerUserId) fail("CARE_ALREADY_ASSIGNED");
        await lockAuthorization(appointment, patient, auth, session);
        const updated = await Patient.updateOne({ _id: patient._id, archivedAt: null, ownerUserId: null },
            { $set: { ownerUserId: auth.userId } }, { session });
        if (updated.modifiedCount !== 1) fail("CARE_ALREADY_ASSIGNED");
        await audit("PATIENT_CARE_ACCEPT", patient, auth, metadata, session);
        return { accepted: true };
    });
}
