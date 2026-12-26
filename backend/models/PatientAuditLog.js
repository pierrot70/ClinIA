import mongoose from "mongoose";

const PatientAuditLogSchema = new mongoose.Schema(
    {
        action: {
            type: String,
            enum: [
                "PATIENT_CREATE",
                "PATIENT_UPDATE",
                "PATIENT_ARCHIVE",
                "PATIENT_RESTORE",
                "PATIENT_DELETE",
                "RECEPTION_RAMQ_LOOKUP",
                "RECEPTION_HISTORY_READ",
                "RECEPTION_CALLBACK_LIST_READ",
                "RECEPTION_ATTENDANCE_UPDATE",
                "CONSULTATION_READ",
                "CONSULTATION_NOTE_CREATE",
                "CONSULTATION_NOTE_VALIDATE",
                "CONSULTATION_ADDENDUM_CREATE",
                "CONSULTATION_AI_DECLARE",
                "PATIENT_CARE_ACCEPT",
            ],
            required: true,
        },
        outcome: {
            type: String,
            enum: ["SUCCESS", "FAILED", "NOT_FOUND"],
            validate: {
                validator(outcome) {
                    return outcome !== "NOT_FOUND" || this.action === "RECEPTION_RAMQ_LOOKUP";
                },
                message: "NOT_FOUND is only valid for a reception patient lookup.",
            },
            required: true,
        },
        actorUserId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AdminUser",
            default: null,
        },
        actorUsernameMasked: {
            type: String,
            default: "unknown",
        },
        actorRole: {
            type: String,
            default: null,
        },
        ip: {
            type: String,
            default: null,
        },
        patientId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Patient",
            default: null,
            index: true,
        },
        changedFields: {
            type: [String],
            default: [],
        },
        requestPath: {
            type: String,
            default: null,
        },
        context: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        timestamp: {
            type: Date,
            required: true,
            default: Date.now,
            index: true,
        },
    },
    { timestamps: true }
);

PatientAuditLogSchema.index({ action: 1, timestamp: -1 });

export const PatientAuditLog =
    mongoose.models.PatientAuditLog ||
    mongoose.model("PatientAuditLog", PatientAuditLogSchema);
