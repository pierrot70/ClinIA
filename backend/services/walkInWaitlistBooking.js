import { WalkInWaitlistEntry } from "../models/WalkInWaitlistEntry.js";
import { WriteOperationAuditLog } from "../models/WriteOperationAuditLog.js";
import { recordWriteOperationAuditEvent } from "../audit/writeOperationAudit.js";
import { CLINICAL_WRITE_CONCERN } from "../db/clinicalWriteConcern.js";

const receptionBookingReceipt = {
    collectionName: "appointments", operation: "CREATE", outcome: "SUCCESS",
    actorRole: "RECEPTION", receptionClinicId: { $ne: null },
};

export async function waitlistIdsAtBooking(patient, session) {
    const rows = await WalkInWaitlistEntry.find({ patient }, { _id: 1 }).session(session).lean();
    return rows.map(row => row._id);
}

// Older WalkIn appointments have a verified booking receipt but no saved entry IDs.
export async function originalWaitlistIds(appointment, session) {
    if (Array.isArray(appointment.waitlistEntryIds)) return appointment.waitlistEntryIds;
    if (!appointment.createdAt || !appointment.patient) return [];
    const receipt = await WriteOperationAuditLog.exists({ ...receptionBookingReceipt,
        resourceId: String(appointment._id), patientId: String(appointment.patient) }).session(session);
    if (!receipt) return [];
    const rows = await WalkInWaitlistEntry.find({ patient: appointment.patient,
        createdAt: { $lte: appointment.createdAt } }, { _id: 1 }).session(session).lean();
    return rows.map(row => row._id);
}

export function pendingBookingLookup(appointments) {
    return { $lookup: {
        from: appointments, localField: "patient", foreignField: "patient", as: "scheduled",
        let: { entryId: "$_id", enrolled: "$createdAt" },
        pipeline: [
            { $match: { status: "scheduled", attendanceResolution: null, $expr: { $or: [
                { $in: ["$$entryId", { $ifNull: ["$waitlistEntryIds", []] }] },
                { $and: [{ $eq: [{ $type: "$waitlistEntryIds" }, "missing"] }, { $gte: ["$createdAt", "$$enrolled"] }] },
            ] } } },
            { $set: { legacyId: { $cond: [{ $eq: [{ $type: "$waitlistEntryIds" }, "missing"] }, { $toString: "$_id" }, ""] } } },
            { $lookup: { from: WriteOperationAuditLog.collection.name, localField: "legacyId", foreignField: "resourceId",
                pipeline: [{ $match: receptionBookingReceipt }, { $limit: 1 }, { $project: { _id: 1 } }], as: "receipt" } },
            { $match: { $or: [{ legacyId: "" }, { "receipt.0": { $exists: true } }] } },
            { $limit: 1 }, { $project: { _id: 1 } },
        ],
    } };
}

export async function closeBookedWaitlistEntries(appointment, actor, audit, session) {
    const ids = await originalWaitlistIds(appointment, session);
    if (!ids.length) return;
    const entries = await WalkInWaitlistEntry.find({ _id: { $in: ids }, patient: appointment.patient },
        { _id: 1 }).session(session).lean();
    for (const entry of entries) {
        const deletion = await WalkInWaitlistEntry.deleteOne({ _id: entry._id, patient: appointment.patient }, { session });
        if (!deletion.deletedCount) continue;
        await recordWriteOperationAuditEvent({ ...audit, collectionName: "walkinwaitlistentries",
            operation: "DELETE", outcome: "SUCCESS", changedFields: [], actorUserId: actor.userId,
            actorUsername: actor.username, actorRole: actor.role, resourceId: String(entry._id),
            patientId: String(appointment.patient), writeConcern: CLINICAL_WRITE_CONCERN, session, throwOnError: true });
    }
}
