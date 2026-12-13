import { isReceptionBooking, waitlistIdsAtBooking, originalWaitlistIds, closeBookedWaitlistEntries } from "./walkInWaitlistBooking.js";
import { Appointment } from "../models/Appointment.js";
import { AppointmentBookingGuard } from "../models/AppointmentBookingGuard.js";
import { AppointmentCoordinationRequest } from "../models/AppointmentCoordinationRequest.js";
import { Specialist } from "../models/Specialist.js";
import { Patient } from "../models/Patient.js";
import { Clinique } from "../models/Clinique.js";
import mongoose from "mongoose";
import { IPS_SPECIALTY, isUrgentologist, URGENTOLOGIST_DAILY_LIMIT } from "../domain/specialties.js";
import { countUrgentologistConsultations, reserveUrgentologistCapacity } from "./urgentologistCapacity.js";
import { buildOwnerScope } from "../auth/resourceAccess.js";
import { CLINICAL_WRITE_CONCERN } from "../db/clinicalWriteConcern.js";
import { recordWriteOperationAuditEvent } from "../audit/writeOperationAudit.js";
import {
    isSchedulingDatePast,
    isSchedulingDateTimePast,
    toSchedulingDateKey,
    toSchedulingSlot,
    toSchedulingTime,
} from "../utils/schedulingTime.js";

const readWithSession = (query, session) => session ? query.session(session) : query;

function getClinicalWriteOptions(session) {
    return session
        ? { ...CLINICAL_WRITE_CONCERN, session }
        : CLINICAL_WRITE_CONCERN;
}

// SUPERADMIN has an explicitly requested, read-only operational overview of
// all appointments. Appointment mutations still use buildOwnerScope below.
function buildAppointmentListReadScope(authUser) {
    if (authUser?.role === "SUPERADMIN") {
        return {};
    }
    return buildOwnerScope(authUser);
}

export function getPracticeLocations(specialist) {
    if (Array.isArray(specialist?.practiceLocations) && specialist.practiceLocations.length > 0) {
        return specialist.practiceLocations.map((location) => ({
            clinique: String(location.clinique),
            disponibilites: location.disponibilites || [],
            walkInDisponibilites: location.walkInDisponibilites || [],
        }));
    }

    if (specialist?.clinique_associer) {
        return [{
            clinique: String(specialist.clinique_associer),
            disponibilites: specialist.disponibilites || [],
            walkInDisponibilites: specialist.walkInDisponibilites || [],
        }];
    }

    return [];
}

function hasPracticeLocation(specialist, clinique) {
    return getPracticeLocations(specialist).some(
        (location) => location.clinique === String(clinique)
    );
}

const MAX_SAME_DAY_PATIENT_SPECIALIST_APPOINTMENTS = 2;

function isPatientDateTimeDuplicate(error) {
    const keyPattern = error?.keyPattern || {};
    return error?.code === 11000 && (
        (keyPattern.patient === 1 && keyPattern.date === 1 && keyPattern.time === 1) ||
        error?.message?.includes("patient_date_time_scheduled_unique")
    );
}

function isSpecialistDateTimeDuplicate(error) {
    const keyPattern = error?.keyPattern || {};
    return error?.code === 11000 && (
        (keyPattern.specialist === 1 && keyPattern.date === 1 && keyPattern.time === 1) ||
        error?.message?.includes("specialist_date_time_unique")
    );
}

function patientAlreadyBookedError() {
    return {
        code: "PATIENT_ALREADY_BOOKED",
        message:
            "Ce patient a déjà un rendez-vous planifié à cette date et cette heure.",
    };
}

function specialistAlreadyBookedError() {
    return {
        code: "SPECIALIST_ALREADY_BOOKED",
        message: "Ce créneau est déjà réservé pour ce spécialiste.",
    };
}

function getBookingGuardKey({ patient, specialist, date }) {
    return { patient, specialist, date };
}

async function reserveDailyAppointmentCapacity({ patient, specialist, date, session }) {
    try {
        const guard = await AppointmentBookingGuard.findOneAndUpdate(
            {
                ...getBookingGuardKey({ patient, specialist, date }),
                scheduledCount: {
                    $lt: MAX_SAME_DAY_PATIENT_SPECIALIST_APPOINTMENTS,
                },
            },
            {
                $inc: { scheduledCount: 1 },
                $setOnInsert: getBookingGuardKey({ patient, specialist, date }),
            },
            {
                new: true,
                upsert: true,
                session,
            }
        );

        if (guard) return;
    } catch (error) {
        // A competing request can lose the unique guard-document insert race.
        if (error?.code !== 11000) throw error;
    }

    throw {
        code: "MAXIMUM_APPOINTMENTS_REACHED",
        message:
            "Ce patient a déjà le nombre maximal de rendez-vous avec ce spécialiste pour cette journée.",
    };
}

export async function releaseDailyAppointmentCapacity({ patient, specialist, date, session }) {
    await AppointmentBookingGuard.updateOne(
        {
            ...getBookingGuardKey({ patient, specialist, date }),
            scheduledCount: { $gt: 0 },
        },
        { $inc: { scheduledCount: -1 } },
        { session }
    );
}

/* ------------------------------------------------------------------ */
/* Service Appointment                                                 */
/* ------------------------------------------------------------------ */

export async function createAppointment(
    dto,
    authUser,
    { session = null, patientFromTransaction = null, receivingPhysicianUserId = null, excludeAppointmentId = null, receptionOriginClinicId = null } = {}
) {
    if (excludeAppointmentId && (!session || !patientFromTransaction)) {
        throw { code: "FORBIDDEN", message: "Transactional replacement required." };
    }
    if (authUser?.role === "RECEPTION" || receivingPhysicianUserId !== null) {
        if (authUser?.role !== "RECEPTION" || !session || !patientFromTransaction ||
            !receivingPhysicianUserId || !mongoose.Types.ObjectId.isValid(receivingPhysicianUserId) ||
            !mongoose.Types.ObjectId.isValid(receptionOriginClinicId)) {
            throw { code: "FORBIDDEN", message: "Validated reception booking required." };
        }
    }
    /* ---------------- Validation métier ---------------- */

    const ALLOWED_PRIORITIES = ["normal", "urgent"];

    if (!mongoose.Types.ObjectId.isValid(dto.patient)) {
        throw {
            code: "INVALID_INPUT",
            message: "Identifiant patient invalide.",
        };
    }

    if (!ALLOWED_PRIORITIES.includes(dto.priority)) {
        throw {
            code: "INVALID_PRIORITY",
            message: "Priorité invalide (normal ou urgent).",
        };
    }

    const slotType = dto.slotType ?? "regular";
    if (!['regular', 'walk_in'].includes(slotType)) {
        throw {
            code: "INVALID_INPUT",
            message: "Type de créneau invalide.",
        };
    }

    if (!isQuarterHourTime(dto.time)) {
        throw {
            code: "INVALID_TIME",
            message: "Le créneau doit être aligné sur 15 minutes.",
        };
    }

    // Date passée
    if (isSchedulingDateTimePast(dto.date, dto.time)) {
        throw {
            code: "INVALID_DATE",
            message: "Impossible de créer un rendez-vous dans le passé.",
        };
    }

    if (!mongoose.Types.ObjectId.isValid(dto.specialist)) {
        throw {
            code: "INVALID_INPUT",
            message: "Identifiant de spécialiste invalide.",
        };
    }

    if (dto.clinique && !mongoose.Types.ObjectId.isValid(dto.clinique)) {
        throw {
            code: "INVALID_INPUT",
            message: "Identifiant de clinique invalide.",
        };
    }

    let patient = patientFromTransaction;
    if (patient && String(patient._id) !== String(dto.patient)) {
        throw {
            code: "INVALID_INPUT",
            message: "Patient de transaction invalide.",
        };
    }
    if (!patient) {
        patient = await Patient.findOne({
            _id: dto.patient,
            ...buildOwnerScope(authUser),
        }).lean();
    }
    if (!patient) {
        throw {
            code: "INVALID_INPUT",
            message: "Patient introuvable.",
        };
    }

    if (patient.archivedAt) {
        throw {
            code: "PATIENT_ARCHIVED",
            message: "Ce dossier patient est archivé. Aucun rendez-vous ne peut y être ajouté.",
        };
    }

    const specialist = await Specialist.findById(dto.specialist, {
        clinique_associer: 1,
        specialite: 1,
        disponibilites: 1,
        walkInDisponibilites: 1,
        practiceLocations: 1,
    }).lean();
    if (!specialist) {
        throw {
            code: "INVALID_INPUT",
            message: "Spécialiste introuvable.",
        };
    }
    if (isUrgentologist(specialist.specialite)) {
        if (slotType !== "walk_in") throw { code: "INVALID_INPUT", message: "Un urgentologue accepte uniquement des rendez-vous walk-in." };
        if (!session) return runAppointmentWriteTransaction(transactionSession => createAppointment(dto, authUser, {
            session: transactionSession, patientFromTransaction, receivingPhysicianUserId, excludeAppointmentId, receptionOriginClinicId,
        }));
        await reserveUrgentologistCapacity(dto.specialist, dto.date, { session, excludeAppointmentId });
    }

    if (dto.clinique) {
        const cliniqueExists = await Clinique.exists({ _id: dto.clinique });

        if (!cliniqueExists) {
            throw {
                code: "INVALID_INPUT",
                message: "Clinique introuvable.",
            };
        }

        if (!hasPracticeLocation(specialist, dto.clinique)) {
            throw {
                code: "INVALID_INPUT",
                message:
                    "Le spécialiste sélectionné n'est pas associé à cette clinique.",
            };
        }
    }

    if (!dto.clinique && getPracticeLocations(specialist).length > 1) {
        throw {
            code: "INVALID_INPUT",
            message: "Une clinique doit être sélectionnée pour ce spécialiste.",
        };
    }

    const availableSlots = await getAvailableSlots(
        dto.specialist,
        dto.date,
        { patient: dto.patient, clinique: dto.clinique, slotType, session, ...(excludeAppointmentId ? { excludeAppointmentId } : {}) }
    );
    if (!availableSlots.includes(dto.time)) {
        throw {
            code: "NO_AVAILABILITY",
            message:
                "Aucun créneau disponible pour ce spécialiste.",
        };
    }

    await reserveDailyAppointmentCapacity({
        patient: dto.patient,
        specialist: dto.specialist,
        date: dto.date,
        session,
    });

    /* ---------------- Persistance ---------------- */

    const { slotType: ignoredSlotType, ...appointmentDto } = dto;
    void ignoredSlotType;
    const appointment = new Appointment({
        ...appointmentDto,
        receptionBooking: Boolean(receptionOriginClinicId),
        waitlistEntryIds: receptionOriginClinicId
            ? await waitlistIdsAtBooking(dto.patient, session) : [],
        patientInsuranceNumber: patient.num_assurance_maladie || undefined,
        patientInsuranceJurisdiction:
            patient.num_assurance_maladie
                ? patient.healthInsuranceJurisdiction || undefined
                : undefined,
        ownerUserId: receivingPhysicianUserId || patient.ownerUserId || authUser.userId,
    });

    try {
        return await appointment.save(getClinicalWriteOptions(session));
    } catch (error) {
        if (isPatientDateTimeDuplicate(error)) {
            throw patientAlreadyBookedError();
        }
        if (isSpecialistDateTimeDuplicate(error)) {
            throw specialistAlreadyBookedError();
        }
        throw error;
    }
}

/* ------------------------------------------------------------------ */
/* GET appointments                                                    */
/* ------------------------------------------------------------------ */

export async function listAppointments(filters = {}, authUser) {
    const query = buildAppointmentListReadScope(authUser);

    if (filters.specialist) query.specialist = filters.specialist;
    if (filters.date) query.date = filters.date;
    if (filters.patientInsuranceNumber) {
        query.patientInsuranceNumber = filters.patientInsuranceNumber;
    }

    return Appointment.find(query)
        .sort({ date: 1, time: 1 })
        .lean();
}

/* ------------------------------------------------------------------ */
/* GET appointment by id                                               */
/* ------------------------------------------------------------------ */

export async function getAppointmentById(id, authUser) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
        throw {
            code: "INVALID_ID",
            message: "Identifiant de rendez-vous invalide.",
        };
    }

    const appointment = await Appointment.findOne({
        _id: id,
        ...buildOwnerScope(authUser),
    }).lean();

    if (!appointment) {
        throw {
            code: "NOT_FOUND",
            message: "Rendez-vous introuvable.",
        };
    }

    return appointment;
}

/* ------------------------------------------------------------------ */
/* Cancel appointment (soft delete)                                   */
/* ------------------------------------------------------------------ */

export async function cancelAppointment(id, authUser, { session = null } = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
        throw {
            code: "INVALID_ID",
            message: "Identifiant de rendez-vous invalide.",
        };
    }

    const appointment = await Appointment.findOne({
        _id: id,
        ...buildOwnerScope(authUser),
    });

    if (!appointment) {
        throw {
            code: "NOT_FOUND",
            message: "Rendez-vous introuvable.",
        };
    }

    if (appointment.status === "cancelled") {
        throw {
            code: "ALREADY_CANCELLED",
            message: "Ce rendez-vous est déjà annulé.",
        };
    }
    if (appointment.status !== "scheduled") {
        throw {
            code: "STATUS_IMMUTABLE",
            message: "Un rendez-vous clôturé ne peut pas être annulé.",
        };
    }

    const releasesDailyCapacity = appointment.status === "scheduled";
    appointment.status = "cancelled";
    await appointment.save(getClinicalWriteOptions(session));
    if (releasesDailyCapacity) {
        await releaseDailyAppointmentCapacity({
            patient: appointment.patient,
            specialist: appointment.specialist,
            date: appointment.date,
            session,
        });
    }

    return appointment;
}

/* ------------------------------------------------------------------ */
/* Update appointment status                                           */
/* ------------------------------------------------------------------ */

const ALLOWED_STATUSES = ["scheduled", "cancelled", "completed", "no_show"];
const CANCELLATION_REASONS = ["patient", "clinic_emergency"];

// Keep the original booking and its waitlist references. A late arrival never
// changes physician, clinic or day, and never creates a second appointment.
export async function recordLateArrival(id, action, authUser, audit) {
    if (authUser?.role !== "MEDECIN" || !authUser.userId) {
        throw { code: "FORBIDDEN", message: "Action réservée au médecin du rendez-vous." };
    }
    if (!mongoose.Types.ObjectId.isValid(id) || !["arrive", "receive"].includes(action)) {
        throw { code: "INVALID_INPUT", message: "Action ou rendez-vous invalide." };
    }
    return runAppointmentWriteTransaction(async session => {
        const appointment = await Appointment.findOne({ _id: id, ...buildOwnerScope(authUser) }, null, { session });
        if (!appointment) throw { code: "NOT_FOUND", message: "Rendez-vous introuvable." };
        const { date, time, specialist, clinique, patient } = appointment;
        const now = new Date();
        const invalid = { code: "STATUS_IMMUTABLE", message: "Action indisponible. Actualisez la liste des rendez-vous." };
        if (appointment.status !== "scheduled" || appointment.attendanceResolution ||
            (action === "arrive" ? !!appointment.lateArrival : appointment.lateArrival?.state !== "decision")) throw invalid;
        if (date !== toSchedulingDateKey(now) || time >= toSchedulingTime(now)) {
            throw { code: "INVALID_TIME", message: "Le retard se signale le jour même, après l’heure prévue." };
        }
        // Serialize arrivals across replicas. A retried transaction rereads the tail of the queue.
        const doctor = await Specialist.findOneAndUpdate(
            { _id: specialist, accountUserId: authUser.userId },
            { $inc: { lateArrivalSequence: 1 } },
            { session, returnDocument: "after", timestamps: false }
        ).select("+lateArrivalSequence specialite practiceLocations clinique_associer disponibilites walkInDisponibilites").lean();
        if (!doctor) throw { code: "NOT_FOUND", message: "Rendez-vous introuvable." };
        if (action === "receive") {
            appointment.lateArrival.state = "received";
        } else {
            const others = await Appointment.find({
                specialist, date, _id: { $ne: id }, status: { $in: ["scheduled", "completed"] },
            }, "time lateArrival status", { session }).lean();
            // A patient moved to the tail does not change who was originally last.
            const last = !others.some(row => (row.lateArrival?.originalTime ?? row.time) > time);
            const arrival = { originalTime: time, arrivedAt: now, state: last ? "decision" : "standby" };
            if (!last) {
                const location = getPracticeLocations(doctor).find(loc => loc.clinique === String(clinique));
                const walkIn = isUrgentologist(doctor.specialite) || location?.walkInDisponibilites.some(
                    slot => toSchedulingDateKey(slot) === date && toSchedulingTime(slot) === time
                );
                const waiting = others.some(row => row.status === "scheduled" && row.lateArrival?.state === "standby");
                if (location && !waiting) {
                    const tail = others.reduce((end, row) => row.time > end ? row.time : end, time);
                    const slots = await getAvailableSlots(String(specialist), date, {
                        patient: String(patient), excludeAppointmentId: String(id), clinique: String(clinique),
                        slotType: walkIn ? "walk_in" : "regular", now, session,
                    });
                    const conflicts = await Appointment.distinct("time", {
                        date, patient, status: { $in: ["scheduled", "completed"] },
                    }).session(session);
                    const next = slots.find(slot => slot > tail && !conflicts.includes(slot));
                    if (next) {
                        appointment.time = next;
                        arrival.state = "queued";
                    }
                }
                // No authorized time after the last visit. Keep a visible, ordered queue
                // without manufacturing a slot, releasing priority or booking tomorrow.
                if (arrival.state === "standby") arrival.queueOrder = doctor.lateArrivalSequence;
            }
            appointment.lateArrival = arrival;
        }
        await appointment.save(getClinicalWriteOptions(session));
        await recordAppointmentWriteReceipt(appointment, {
            ...audit, operation: "UPDATE", changedFields: time === appointment.time ? ["lateArrival"] : ["lateArrival", "time"],
        }, session);
        return { appointment, writeAuditRecorded: true };
    });
}


export async function updateAppointmentStatus(id, newStatus, authUser, { session = null, cancellationReason, audit = {} } = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
        throw {
            code: "INVALID_ID",
            message: "Identifiant de rendez-vous invalide.",
        };
    }

    if (!ALLOWED_STATUSES.includes(newStatus)) {
        throw {
            code: "INVALID_STATUS",
            message:
                "Statut invalide. Valeurs autorisées : scheduled, cancelled, completed, no_show.",
        };
    }

    if (cancellationReason !== undefined && !CANCELLATION_REASONS.includes(cancellationReason)) {
        throw { code: "INVALID_CANCELLATION_REASON", message: "Motif d'annulation invalide." };
    }
    if (newStatus === "cancelled" && !cancellationReason) {
        throw { code: "CANCELLATION_REASON_REQUIRED", message: "Un motif d'annulation est requis." };
    }

    const closesWaitlist = newStatus === "no_show" || newStatus === "completed" ||
        (newStatus === "cancelled" && cancellationReason === "patient");
    const appointment = await Appointment.findOne({
        _id: id, ...buildOwnerScope(authUser),
    }, "+waitlistEntryIds", { session });

    if (!appointment) {
        throw {
            code: "NOT_FOUND",
            message: "Rendez-vous introuvable.",
        };
    }

    if (["cancelled", "completed", "no_show", "rescheduled"].includes(appointment.status)) {
        throw {
            code: "STATUS_IMMUTABLE",
            message: "Un rendez-vous clôturé ne peut pas être modifié.",
        };
    }

    const late = appointment.lateArrival;
    if (late && ((newStatus === "no_show" && late.state !== "decision") ||
        (newStatus === "completed" && (late.state === "decision" ||
            (late.state === "queued" && !isSchedulingDateTimePast(appointment.date, appointment.time)))))) {
        throw { code: "STATUS_IMMUTABLE", message: "Cette action ne correspond pas à l’arrivée enregistrée." };
    }
    if (late?.state === "standby" && newStatus === "completed") {
        const ahead = await Appointment.exists({
            specialist: appointment.specialist, date: appointment.date, status: "scheduled", _id: { $ne: id },
            $or: [{ "lateArrival.queueOrder": { $exists: false } }, { "lateArrival.queueOrder": { $lt: late.queueOrder } }],
        }).session(session);
        if (ahead) throw { code: "STATUS_IMMUTABLE", message: "Des patients précèdent encore ce patient." };
    }
    // Stored appointment times are clinic wall times, including for remote users.
    if (newStatus === "no_show" && !isSchedulingDateTimePast(appointment.date, appointment.time)) {
        throw { code: "NO_SHOW_TOO_EARLY", message: "L’absence peut être enregistrée à partir de l’heure du rendez-vous." };
    }

    if (closesWaitlist && !session && (appointment.waitlistEntryIds?.length ||
        (appointment.waitlistEntryIds === undefined && appointment.createdAt))) {
        return runAppointmentWriteTransaction(transaction => updateAppointmentStatus(id, newStatus, authUser,
            { session: transaction, cancellationReason, audit }));
    }

    const releasesDailyCapacity =
        appointment.status === "scheduled" && newStatus !== "scheduled";

    appointment.status = newStatus;
    appointment.cancellationReason = newStatus === "cancelled"
        ? cancellationReason
        : undefined;
    await appointment.save(getClinicalWriteOptions(session));
    if (releasesDailyCapacity) {
        await releaseDailyAppointmentCapacity({
            patient: appointment.patient,
            specialist: appointment.specialist,
            date: appointment.date,
            session,
        });
    }

    if (closesWaitlist) {
        await closeBookedWaitlistEntries(appointment, authUser, audit, session);
    }
    return appointment;
}

/* ------------------------------------------------------------------ */
/* Reschedule while retaining the original appointment as an audit trail */
/* ------------------------------------------------------------------ */

export async function rescheduleAppointment(id, schedule, authUser, { session = null } = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
        throw { code: "INVALID_ID", message: "Identifiant de rendez-vous invalide." };
    }

    const appointment = await Appointment.findOne({
        _id: id, ...buildOwnerScope(authUser),
    }, "+waitlistEntryIds +receptionBooking", { session });
    if (!appointment) {
        throw { code: "NOT_FOUND", message: "Rendez-vous introuvable." };
    }
    if (appointment.status !== "scheduled" || appointment.lateArrival) {
        throw {
            code: "STATUS_IMMUTABLE",
            message: "Seul un rendez-vous planifié peut être reporté.",
        };
    }

    const { date, time, clinique } = schedule;
    if (!date || !time) {
        throw { code: "INVALID_INPUT", message: "Les champs 'date' et 'time' sont requis." };
    }
    const targetClinique = clinique || (appointment.clinique ? String(appointment.clinique) : undefined);
    if (
        date === appointment.date &&
        time === appointment.time &&
        (targetClinique || null) === (appointment.clinique ? String(appointment.clinique) : null)
    ) {
        throw { code: "INVALID_INPUT", message: "Le nouvel horaire doit être différent." };
    }

    // The transaction makes this all-or-nothing: removing the previous slot,
    // reserving the new slot, and linking the two records.
    // Scheduling authority comes from the authorized original appointment, not
    // from permanent patient ownership (walk-in patients may have no holder).
    const patient = await Patient.findOne({ _id: appointment.patient, archivedAt: null }, {
        _id: 1, ownerUserId: 1, num_assurance_maladie: 1, healthInsuranceJurisdiction: 1,
    }).lean();
    if (!patient) throw { code: "INVALID_INPUT", message: "Patient introuvable." };
    const receivingSpecialist = await Specialist.findById(appointment.specialist, { specialite: 1 }).lean();
    if (isUrgentologist(receivingSpecialist?.specialite) && !session) {
        return runAppointmentWriteTransaction(transactionSession => rescheduleAppointment(id, schedule, authUser, { session: transactionSession }));
    }
    appointment.status = "rescheduled";
    await appointment.save(getClinicalWriteOptions(session));
    await releaseDailyAppointmentCapacity({
        patient: appointment.patient,
        specialist: appointment.specialist,
        date: appointment.date,
        session,
    });

    const replacement = await createAppointment({
        patient: String(appointment.patient),
        specialist: String(appointment.specialist),
        clinique: targetClinique,
        date,
        time,
        reason: appointment.reason,
        priority: appointment.priority,
        ...(isUrgentologist(receivingSpecialist?.specialite) ? { slotType: "walk_in" } : {}),
    }, authUser, { session, patientFromTransaction: patient,
        ...(isUrgentologist(receivingSpecialist?.specialite) ? { excludeAppointmentId: String(appointment._id) } : {}),
    });

    replacement.ownerUserId = appointment.ownerUserId || authUser.userId;
    replacement.receptionBooking = await isReceptionBooking(appointment, session);
    replacement.waitlistEntryIds = await originalWaitlistIds(appointment, session);
    replacement.rescheduledFrom = appointment._id;
    await replacement.save(getClinicalWriteOptions(session));
    appointment.rescheduledTo = replacement._id;
    await appointment.save(getClinicalWriteOptions(session));

    return { previousAppointment: appointment, appointment: replacement };
}

/* ------------------------------------------------------------------ */
/* Update appointment schedule (date/time)                             */
/* ------------------------------------------------------------------ */

export async function updateAppointmentSchedule(id, { date, time, clinique }, authUser, { session = null } = {}) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
        throw {
            code: "INVALID_ID",
            message: "Identifiant de rendez-vous invalide.",
        };
    }

    if (!date || !time) {
        throw {
            code: "INVALID_INPUT",
            message: "Les champs 'date' et 'time' sont requis.",
        };
    }

    if (!isQuarterHourTime(time)) {
        throw {
            code: "INVALID_TIME",
            message: "Le créneau doit être aligné sur 15 minutes.",
        };
    }

    if (isSchedulingDateTimePast(date, time)) {
        throw {
            code: "INVALID_DATE",
            message: "Impossible de déplacer un rendez-vous dans le passé.",
        };
    }

    const appointment = await Appointment.findOne({
        _id: id,
        ...buildOwnerScope(authUser),
    });

    if (!appointment) {
        throw {
            code: "NOT_FOUND",
            message: "Rendez-vous introuvable.",
        };
    }

    if (appointment.status !== "scheduled" || appointment.lateArrival) {
        throw {
            code: "STATUS_IMMUTABLE",
            message:
                "Un rendez-vous annulé ou complété ne peut pas être modifié.",
        };
    }

    const targetClinique = clinique === undefined
        ? appointment.clinique
        : clinique || null;
    const receivingSpecialist = await Specialist.findById(appointment.specialist, { specialite: 1 }).lean();
    const urgentologist = isUrgentologist(receivingSpecialist?.specialite);
    if (urgentologist) {
        if (!session) return runAppointmentWriteTransaction(transactionSession => updateAppointmentSchedule(id, { date, time, clinique }, authUser, { session: transactionSession }));
        await reserveUrgentologistCapacity(appointment.specialist, date, { session, excludeAppointmentId: appointment._id });
    }
    if (
        clinique !== undefined &&
        (!targetClinique || !mongoose.Types.ObjectId.isValid(targetClinique))
    ) {
        throw {
            code: "INVALID_INPUT",
            message: "Une clinique valide est requise pour déplacer ce rendez-vous.",
        };
    }

    const findScheduleConflict = async () => {
        const conflictQuery = Appointment.findOne({
            _id: { $ne: appointment._id },
            specialist: appointment.specialist,
            date,
            time,
            status: { $in: ["scheduled", "completed"] },
        });
        return typeof conflictQuery?.lean === "function"
            ? conflictQuery.lean()
            : conflictQuery;
    };

    if (await findScheduleConflict()) {
        throw specialistAlreadyBookedError();
    }

    const availableSlots = await getAvailableSlots(
        String(appointment.specialist),
        date,
        {
            patient: String(appointment.patient),
            excludeAppointmentId: String(appointment._id),
            clinique: targetClinique ? String(targetClinique) : null,
            ...(urgentologist ? { slotType: "walk_in" } : {}),
        }
    );
    if (!availableSlots.includes(time)) {
        if (await findScheduleConflict()) {
            throw specialistAlreadyBookedError();
        }
        throw {
            code: "NO_AVAILABILITY",
            message: "Aucun créneau disponible pour ce spécialiste.",
        };
    }

    const previousDate = appointment.date;
    const movesToAnotherDay = previousDate !== date;
    if (movesToAnotherDay) {
        await reserveDailyAppointmentCapacity({
            patient: appointment.patient,
            specialist: appointment.specialist,
            date,
            session,
        });
    }

    appointment.date = date;
    appointment.time = time;
    appointment.clinique = targetClinique;
    try {
        await appointment.save(getClinicalWriteOptions(session));
    } catch (error) {
        if (isPatientDateTimeDuplicate(error)) {
            throw patientAlreadyBookedError();
        }
        if (isSpecialistDateTimeDuplicate(error)) {
            throw specialistAlreadyBookedError();
        }
        throw error;
    }
    if (movesToAnotherDay) {
        await releaseDailyAppointmentCapacity({
            patient: appointment.patient,
            specialist: appointment.specialist,
            date: previousDate,
            session,
        });
    }

    return appointment;
}

export async function runAppointmentWriteTransaction(callback) {
    const session = await mongoose.startSession();

    try {
        let result;
        await session.withTransaction(async () => {
            result = await callback(session);
        }, { writeConcern: CLINICAL_WRITE_CONCERN });
        return result;
    } finally {
        await session.endSession();
    }
}

async function recordAppointmentWriteReceipt(appointment, audit, session) {
    await recordWriteOperationAuditEvent({
        ...audit,
        collectionName: "appointments",
        outcome: "SUCCESS",
        resourceId: String(appointment._id),
        patientId: appointment.patient ? String(appointment.patient) : null,
        session,
        throwOnError: true,
    });
}

async function resolveCoordinationRequestForAppointment(appointment, specialty, session) {
    if (!specialty) return null;

    return AppointmentCoordinationRequest.findOneAndUpdate(
        {
            patient: appointment.patient,
            specialty,
            status: { $in: ["open", "ready_to_schedule"] },
        },
        {
            $set: {
                status: "resolved",
                resolvedAppointment: appointment._id,
                resolvedAt: new Date(),
            },
        },
        { new: true, ...getClinicalWriteOptions(session) }
    ).lean();
}

async function recordCoordinationResolutionReceipt(request, audit, session) {
    if (!request) return;

    await recordWriteOperationAuditEvent({
        ...audit,
        collectionName: "appointmentcoordinationrequests",
        operation: "UPDATE",
        outcome: "SUCCESS",
        resourceId: String(request._id),
        patientId: request.patient ? String(request.patient) : null,
        changedFields: ["resolvedAppointment", "resolvedAt", "status"],
        session,
        throwOnError: true,
    });
}

async function executeAppointmentWriteWithReceipt(writeAppointment, audit, { resolveCoordination = false } = {}) {
    return runAppointmentWriteTransaction(async (session) => {
        const appointment = await writeAppointment(session);
        const resolvedCoordinationRequest = resolveCoordination
            ? await resolveCoordinationRequestForAppointment(
                appointment,
                (await Specialist.findById(appointment.specialist, { specialite: 1 }).lean())?.specialite,
                session
            )
            : null;
        await recordAppointmentWriteReceipt(appointment, audit, session);
        await recordCoordinationResolutionReceipt(
            resolvedCoordinationRequest,
            audit,
            session
        );

        return {
            appointment,
            writeAuditRecorded: true,
        };
    });
}

export function createAppointmentWithWriteVerification(dto, authUser, audit) {
    return executeAppointmentWriteWithReceipt(
        (session) => createAppointment(dto, authUser, { session }),
        { ...audit, operation: "CREATE" },
        { resolveCoordination: true }
    );
}

export function cancelAppointmentWithWriteVerification(id, authUser, audit) {
    return executeAppointmentWriteWithReceipt(
        (session) => cancelAppointment(id, authUser, { session }),
        { ...audit, operation: "DELETE" }
    );
}

export function updateAppointmentStatusWithWriteVerification(id, status, authUser, audit) {
    return executeAppointmentWriteWithReceipt(
        (session) => updateAppointmentStatus(id, status, authUser, {
            session,
            cancellationReason: audit.cancellationReason, audit,
        }),
        { ...audit, operation: "UPDATE" }
    );
}

export async function rescheduleAppointmentWithWriteVerification(id, schedule, authUser, audit) {
    return runAppointmentWriteTransaction(async (session) => {
        const result = await rescheduleAppointment(id, schedule, authUser, { session });
        await recordAppointmentWriteReceipt(result.previousAppointment, {
            ...audit,
            operation: "UPDATE",
            changedFields: ["status", "rescheduledTo"],
        }, session);
        await recordAppointmentWriteReceipt(result.appointment, {
            ...audit,
            operation: "CREATE",
            changedFields: ["date", "time", "clinique", "rescheduledFrom"],
        }, session);
        return { ...result, writeAuditRecorded: true };
    });
}

export function updateAppointmentScheduleWithWriteVerification(id, schedule, authUser, audit) {
    return executeAppointmentWriteWithReceipt(
        (session) => updateAppointmentSchedule(id, schedule, authUser, { session }),
        { ...audit, operation: "UPDATE" }
    );
}

/* ------------------------------------------------------------------ */
/* Available slots                                                     */
/* ------------------------------------------------------------------ */

function formatTime(date) {
    return toSchedulingTime(date);
}

function toLocalDateKey(value) {
    return toSchedulingDateKey(value);
}

function calculateDistanceKm(origin, destination) {
    if (
        !Number.isFinite(origin?.lat) ||
        !Number.isFinite(origin?.long) ||
        !Number.isFinite(destination?.lat) ||
        !Number.isFinite(destination?.long)
    ) {
        return null;
    }

    const toRadians = (degrees) => (degrees * Math.PI) / 180;
    const latitudeDelta = toRadians(destination.lat - origin.lat);
    const longitudeDelta = toRadians(destination.long - origin.long);
    const haversine =
        Math.sin(latitudeDelta / 2) ** 2 +
        Math.cos(toRadians(origin.lat)) *
            Math.cos(toRadians(destination.lat)) *
            Math.sin(longitudeDelta / 2) ** 2;

    return 2 * 6371 * Math.asin(Math.sqrt(haversine));
}

async function findEarliestSpecialistSchedule(specialistLocations, patientId) {
    let earliest = null;

    for (const candidateLocation of specialistLocations) {
        const { specialist, clinique } = candidateLocation;
        const dates = Array.from(
            new Set(
                (candidateLocation.disponibilites || [])
                    .map(toLocalDateKey)
                    .filter((date) => date && !isSchedulingDatePast(date))
            )
        ).sort();

        for (const date of dates) {
            const schedule = await getAvailableSlotSchedule(
                String(specialist._id),
                date,
                { patient: patientId, clinique }
            );
            const time = schedule.slots[0];
            if (!time) continue;

            const candidate = { specialist, clinique, date, time, schedule };
            if (
                !earliest ||
                `${candidate.date}T${candidate.time}` <
                    `${earliest.date}T${earliest.time}`
            ) {
                earliest = candidate;
            }
        }
    }

    return earliest;
}

function normalizeAppointmentSpecialty(value) {
    const specialty = typeof value === "string" ? value.trim() : "";
    if (!specialty || specialty.length > 100) {
        throw {
            code: "INVALID_INPUT",
            message: "Spécialité invalide.",
        };
    }

    return specialty;
}

export async function listManualAppointmentOptions({ specialty }) {
    const normalizedSpecialty = normalizeAppointmentSpecialty(specialty);
    const specialists = await Specialist.find({
        specialite: normalizedSpecialty,
        clinique_associer: { $ne: null },
    }).lean();
    const specialistLocations = specialists.flatMap((specialist) =>
        getPracticeLocations(specialist).map((location) => ({
            specialist,
            ...location,
        }))
    );
    if (specialistLocations.length === 0) {
        return { cliniques: [], specialists: [] };
    }

    const clinicIds = [
        ...new Set(specialistLocations.map((item) => item.clinique)),
    ];
    const clinics = await Clinique.find({ _id: { $in: clinicIds } }).lean();

    return {
        cliniques: clinics
            .map((clinic) => ({ _id: String(clinic._id), nom: clinic.nom }))
            .sort((left, right) => left.nom.localeCompare(right.nom, "fr")),
        specialists: specialistLocations
            .map(({ specialist, clinique }) => ({
                _id: String(specialist._id),
                nom: specialist.nom,
                prenom: specialist.prenom,
                clinique_associer: clinique,
                specialite: specialist.specialite,
            }))
            .sort((left, right) =>
                `${left.prenom} ${left.nom}`.localeCompare(
                    `${right.prenom} ${right.nom}`,
                    "fr"
                )
            ),
    };
}

export async function createAppointmentCoordinationRequest(
    { patientId, specialty },
    authUser
) {
    if (!mongoose.Types.ObjectId.isValid(patientId)) {
        throw {
            code: "INVALID_INPUT",
            message: "Identifiant patient invalide.",
        };
    }

    const normalizedSpecialty = normalizeAppointmentSpecialty(specialty);
    const patient = await Patient.findOne({
        _id: patientId,
        ...buildOwnerScope(authUser),
    }).lean();
    if (!patient) {
        throw {
            code: "NOT_FOUND",
            message: "Patient introuvable.",
        };
    }

    const activeRequestQuery = {
        patient: patient._id,
        specialty: normalizedSpecialty,
        status: { $in: ["open", "ready_to_schedule"] },
    };
    const existing = await AppointmentCoordinationRequest.findOne(
        activeRequestQuery
    ).lean();
    if (existing) {
        return { request: existing, alreadyOpen: true };
    }

    try {
        const request = new AppointmentCoordinationRequest({
            patient: patient._id,
            ownerUserId: patient.ownerUserId || authUser.userId,
            specialty: normalizedSpecialty,
            status: "open",
            requestedByUserId: authUser.userId,
        });
        await request.save(CLINICAL_WRITE_CONCERN);
        return { request, alreadyOpen: false };
    } catch (error) {
        if (error?.code !== 11000) throw error;

        const concurrentRequest = await AppointmentCoordinationRequest.findOne(
            activeRequestQuery
        ).lean();
        if (concurrentRequest) {
            return { request: concurrentRequest, alreadyOpen: true };
        }
        throw error;
    }
}

async function getRequestingSpecialistPracticeClinics(authUser) {
    if (!mongoose.Types.ObjectId.isValid(authUser?.userId)) {
        throw {
            code: "INVALID_INPUT",
            message: "Compte médecin invalide.",
        };
    }

    const requester = await Specialist.findOne({
        accountUserId: authUser.userId,
    }).lean();
    if (!requester) {
        throw {
            code: "REQUESTING_PHYSICIAN_NOT_LINKED",
            message: "Votre compte ClinIA doit être associé à votre fiche spécialiste avant de proposer un rendez-vous.",
        };
    }

    const clinicIds = getPracticeLocations(requester).map(
        (location) => location.clinique
    );
    if (clinicIds.length === 0) {
        throw {
            code: "REQUESTING_PHYSICIAN_NO_CLINIC",
            message: "Votre fiche spécialiste ne contient aucune clinique de pratique.",
        };
    }

    const clinics = await Clinique.find({
        _id: { $in: clinicIds },
    }).lean();
    const clinicsById = new Map(clinics.map((clinic) => [String(clinic._id), clinic]));

    return clinicIds
        .map((clinicId) => clinicsById.get(clinicId))
        .filter(Boolean);
}

export async function listRequestingPhysicianPracticeClinics(authUser) {
    const clinics = await getRequestingSpecialistPracticeClinics(authUser);
    return clinics
        .map((clinic) => ({ _id: String(clinic._id), nom: clinic.nom }))
        .sort((left, right) => left.nom.localeCompare(right.nom, "fr"));
}

/**
 * Finds the closest clinic that can actually offer an appointment for the
 * requested specialty. This is advisory only: createAppointment remains the
 * authoritative, atomic availability check.
 */
export async function findNearestAvailableAppointment(
    { patientId, specialty, originClinique },
    authUser
) {
    if (!mongoose.Types.ObjectId.isValid(patientId)) {
        throw {
            code: "INVALID_INPUT",
            message: "Identifiant patient invalide.",
        };
    }

    const normalizedSpecialty = normalizeAppointmentSpecialty(specialty);

    const patient = await Patient.findOne({
        _id: patientId,
        ...buildOwnerScope(authUser),
    }).lean();
    if (!patient) {
        throw {
            code: "NOT_FOUND",
            message: "Patient introuvable.",
        };
    }

    if (!mongoose.Types.ObjectId.isValid(originClinique)) {
        throw {
            code: "INVALID_INPUT",
            message:
                "Une clinique de référence valide est requise.",
        };
    }

    const requesterClinics = await getRequestingSpecialistPracticeClinics(authUser);
    const referenceClinic = requesterClinics.find(
        (clinic) => String(clinic._id) === String(originClinique)
    );
    if (!referenceClinic) {
        throw {
            code: "REFERENCE_CLINIC_FORBIDDEN",
            message: "La clinique de référence doit faire partie de vos lieux de pratique.",
        };
    }

    if (!Number.isFinite(referenceClinic.lat) || !Number.isFinite(referenceClinic.long)) {
        throw {
            code: "MISSING_REFERENCE_CLINIC_COORDINATES",
            message: "Les coordonnées de la clinique de référence sont requises pour proposer la clinique la plus proche.",
        };
    }

    const specialists = await Specialist.find({
        specialite: normalizedSpecialty,
        clinique_associer: { $ne: null },
    }).lean();
    const specialistLocations = specialists.flatMap((specialist) =>
        getPracticeLocations(specialist).map((location) => ({
            specialist,
            ...location,
        }))
    );
    if (specialistLocations.length === 0) {
        return {
            recommendation: null,
            status: "NO_SPECIALISTS_FOR_SPECIALTY",
        };
    }

    const clinicIds = [...new Set(specialistLocations.map((item) => item.clinique))];
    const clinics = await Clinique.find({ _id: { $in: clinicIds } }).lean();

    const candidates = clinics
        .map((clinic) => ({
            clinic,
            distanceKm: calculateDistanceKm(referenceClinic, clinic),
            specialists: specialistLocations.filter(
                (item) => item.clinique === String(clinic._id)
            ),
        }))
        .filter((candidate) => candidate.distanceKm !== null)
        .sort(
            (left, right) =>
                left.distanceKm - right.distanceKm ||
                left.clinic.nom.localeCompare(right.clinic.nom, "fr")
        );

    for (const candidate of candidates) {
        const schedule = await findEarliestSpecialistSchedule(
            candidate.specialists,
            patientId
        );
        if (!schedule) continue;

        return {
            recommendation: {
                clinique: {
                    _id: String(candidate.clinic._id),
                    nom: candidate.clinic.nom,
                    distanceKm: candidate.distanceKm,
                },
                specialist: {
                    _id: String(schedule.specialist._id),
                    nom: schedule.specialist.nom,
                    prenom: schedule.specialist.prenom,
                    specialite: schedule.specialist.specialite,
                },
                date: schedule.date,
                time: schedule.time,
                availableSlots: schedule.schedule.slots,
                existingAppointmentTimes:
                    schedule.schedule.existingAppointmentTimes,
            },
            status: "AVAILABLE",
        };
    }

    return {
        recommendation: null,
        status: "NO_AVAILABLE_SLOTS_FOR_SPECIALTY",
    };
}

/**
 * Finds the next bookable slot for the specialist already assigned to an
 * appointment being rescheduled. It intentionally does not substitute a
 * different specialist: continuity of care is preserved unless a clinician
 * explicitly creates a new referral.
 */
export async function findNextAvailableRescheduleSlot(id, authUser) {
    const appointment = await getAppointmentById(id, authUser);

    if (appointment.status !== "scheduled" || appointment.lateArrival) {
        throw {
            code: "STATUS_IMMUTABLE",
            message: "Seul un rendez-vous planifié peut être reporté.",
        };
    }

    const specialist = await Specialist.findById(appointment.specialist, {
        clinique_associer: 1,
        specialite: 1,
        walkInDisponibilites: 1,
        disponibilites: 1,
        practiceLocations: 1,
    }).lean();

    if (!specialist) {
        throw {
            code: "NOT_FOUND",
            message: "Spécialiste introuvable.",
        };
    }

    let earliest = null;
    for (const location of getPracticeLocations(specialist)) {
        const dates = Array.from(
            new Set(
                (isUrgentologist(specialist.specialite) ? location.walkInDisponibilites || [] : location.disponibilites || [])
                    .map(toLocalDateKey)
                    .filter((date) => date && !isSchedulingDatePast(date))
            )
        ).sort();

        for (const date of dates) {
            const schedule = await slotsForAssignedAppointment(appointment, specialist, date, location.clinique);
            const time = schedule.slots[0];
            if (!time) continue;

            const candidate = {
                date,
                time,
                clinique: location.clinique,
                availableSlots: schedule.slots,
            };
            if (
                !earliest ||
                `${candidate.date}T${candidate.time}` <
                    `${earliest.date}T${earliest.time}`
            ) {
                earliest = candidate;
            }
        }
    }

    return earliest;
}

function isQuarterHourTime(value) {
    return /^([01]\d|2[0-3]):(00|15|30|45)$/.test(value || "");
}

async function getSpecialistAvailableTimes(
    specialist,
    date,
    clinique = null,
    slotType = "regular",
    excludeAppointmentId = null,
    session = null
) {
    if (!["regular", "walk_in"].includes(slotType)) {
        throw { code: "INVALID_INPUT", message: "Type de créneau invalide." };
    }
    if (!mongoose.Types.ObjectId.isValid(specialist)) {
        return new Set();
    }

    const specialistDoc = await readWithSession(Specialist.findById(
        specialist,
        {
            specialite: 1,
            disponibilites: 1,
            walkInDisponibilites: 1,
            clinique_associer: 1,
            practiceLocations: 1,
        }
    ), session).lean();

    const availableTimes = new Set();

    if (!specialistDoc) {
        return availableTimes;
    }
    if (isUrgentologist(specialistDoc.specialite)) {
        if (slotType !== "walk_in") return availableTimes;
        if (await countUrgentologistConsultations(specialist, date, { session, excludeAppointmentId }) >= URGENTOLOGIST_DAILY_LIMIT) return availableTimes;
    }

    const locations = getPracticeLocations(specialistDoc).filter(
        (location) => !clinique || location.clinique === String(clinique)
    );
    const configuredSlots = locations.length
        ? locations.flatMap((location) =>
            slotType === "walk_in"
                ? location.walkInDisponibilites || []
                : location.disponibilites || []
        )
        : slotType === "walk_in"
            ? specialistDoc.walkInDisponibilites || []
            : specialistDoc.disponibilites || [];
    configuredSlots.forEach((slot) => {
        const slotDate = new Date(slot);
        if (toSchedulingDateKey(slotDate) === date) {
            availableTimes.add(formatTime(slotDate));
        }
    });

    return availableTimes;
}

export const AVAILABILITY_REMINDER_MINIMUM_NOTICE_MS = 15 * 60 * 1000;

export function ownSpecialistFilter(authUser) {
    return {
        accountUserId: authUser.userId,
        ...(authUser.role === "IPS" ? { specialite: IPS_SPECIALTY } : {}),
    };
}

export async function countOwnAvailableSlots(authUser, now = new Date()) {
    const specialist = await Specialist.findOne(
        ownSpecialistFilter(authUser),
        { specialite: 1, practiceLocations: 1, clinique_associer: 1, disponibilites: 1, walkInDisponibilites: 1 }
    ).lean();
    if (!specialist) return 0;
    return (await readAvailabilityInventory(specialist, now)).count;
}

export async function readAvailabilityInventory(specialist, now, { dates = [], session = null } = {}) {
    const urgentologist = isUrgentologist(specialist.specialite);
    const practiceLocations = getPracticeLocations(specialist);
    const locations = practiceLocations.length ? practiceLocations : [specialist];
    const earliestSlot = now.getTime() + AVAILABILITY_REMINDER_MINIMUM_NOTICE_MS;
    const timesByDate = new Map();

    for (const location of locations) {
        const slots = [
            ...(urgentologist ? [] : location.disponibilites || []),
            ...(location.walkInDisponibilites || []),
        ];
        for (const slot of slots) {
            const start = new Date(slot);
            if (!(start.getTime() >= earliestSlot)) continue;

            const { date, time } = toSchedulingSlot(start);

            if (!timesByDate.has(date)) timesByDate.set(date, new Set());
            timesByDate.get(date).add(time);
        }
    }
    const dateKeys = [...new Set([...timesByDate.keys(), ...dates])];
    const occupied = new Set();
    const consultationsByDate = new Map();
    if (!dateKeys.length) return { count: 0, timesByDate, occupied, consultationsByDate };

    // A booking blocks this professional's time across all locations.
    const booked = await readWithSession(Appointment.find(
        { specialist: specialist._id, date: { $in: dateKeys }, status: { $in: ["scheduled", "completed"] } },
        { date: 1, time: 1, _id: 0 }
    ), session).lean();
    for (const { date, time } of booked) {
        timesByDate.get(date)?.delete(time);
        occupied.add(`${date}T${time}`);
        consultationsByDate.set(date, (consultationsByDate.get(date) ?? 0) + 1);
    }

    let count = 0;
    for (const [date, times] of timesByDate) {
        const capacity = urgentologist
            ? Math.max(0, URGENTOLOGIST_DAILY_LIMIT - (consultationsByDate.get(date) ?? 0))
            : times.size;
        count += Math.min(times.size, capacity);
    }
    return { count, timesByDate, occupied, consultationsByDate };
}

export async function getAvailableSlots(
    specialist,
    date,
    {
        patient = null,
        excludeAppointmentId = null,
        authUser = null,
        clinique = null,
        slotType = "regular",
        session = null,
        now = new Date(),
    } = {}
) {
    const schedule = await getAvailableSlotSchedule(specialist, date, {
        patient,
        excludeAppointmentId,
        authUser,
        clinique,
        slotType,
        session,
        now,
    });

    return schedule.slots;
}

// Called only with a scheduled appointment already read within the actor's owner scope.
async function slotsForAssignedAppointment(appointment, practitioner, date, clinic, now) {
    const location = clinic ?? (appointment.clinique && String(appointment.clinique));
    if (!practitioner || (location && !hasPracticeLocation(practitioner, location))) {
        throw { code: "INVALID_INPUT", message: "Clinique non disponible pour ce rendez-vous." };
    }
    const { slots, maximumAppointmentsReached } = await calculateSlotSchedule(
        String(appointment.specialist), date, {
            patient: String(appointment.patient), excludeAppointmentId: String(appointment._id),
            clinique: location, now, slotType: isUrgentologist(practitioner.specialite) ? "walk_in" : "regular",
        }
    );
    // This form may see bookable times, never the patient's other appointment times.
    return { slots, existingAppointmentTimes: [], maximumAppointmentsReached };
}

export async function getAvailableSlotSchedule(specialist, date, options = {}) {
    const { authUser, excludeAppointmentId, patient, clinique, now } = options;
    if (!authUser || excludeAppointmentId == null) return calculateSlotSchedule(specialist, date, options);

    const invalid = () => ({ code: "INVALID_INPUT", message: "Rendez-vous indisponible pour ce report." });
    const validId = id => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);
    if (![excludeAppointmentId, specialist, patient].every(validId) || (clinique != null && !validId(clinique))) throw invalid();
    const appointment = await Appointment.findOne({
        _id: excludeAppointmentId, ...buildOwnerScope(authUser), status: "scheduled", specialist, patient,
    }, "_id specialist patient clinique").lean();
    if (!appointment) throw invalid();
    const practitioner = await Specialist.findById(appointment.specialist, {
        specialite: 1, clinique_associer: 1, "practiceLocations.clinique": 1,
    }).lean();
    return slotsForAssignedAppointment(appointment, practitioner, date, clinique, now);
}

async function calculateSlotSchedule(
    specialist,
    date,
    {
        patient = null,
        excludeAppointmentId = null,
        authUser = null,
        clinique = null,
        slotType = "regular",
        session = null,
        now = new Date(),
    } = {}
) {
    if (!specialist || !date) {
        throw {
            code: "INVALID_INPUT",
            message:
                "Spécialiste et date sont requis pour les créneaux.",
        };
    }

    if (!mongoose.Types.ObjectId.isValid(specialist)) {
        throw {
            code: "INVALID_INPUT",
            message: "Identifiant de spécialiste invalide.",
        };
    }

    if (isSchedulingDatePast(date, now)) {
        return {
            slots: [],
            existingAppointmentTimes: [],
            maximumAppointmentsReached: false,
        };
    }


    let latestPatientTime = null;
    let existingAppointmentTimes = [];
    if (patient) {
        if (!mongoose.Types.ObjectId.isValid(patient)) {
            if (authUser) {
                throw {
                    code: "INVALID_INPUT",
                    message: "Identifiant patient invalide.",
                };
            }
        } else if (authUser) {
            const patientExists = await Patient.exists({
                _id: patient,
                ...buildOwnerScope(authUser),
            });

            if (!patientExists) {
                throw {
                    code: "INVALID_INPUT",
                    message: "Patient introuvable.",
                };
            }
        }

        if (mongoose.Types.ObjectId.isValid(patient)) {
            const patientAppointmentsQuery = {
                patient,
                specialist,
                date,
                status: "scheduled",
            };
            if (excludeAppointmentId) {
                patientAppointmentsQuery._id = { $ne: excludeAppointmentId };
            }

            const patientAppointments = await readWithSession(Appointment.find(
                patientAppointmentsQuery,
                { time: 1, _id: 0 }
            ), session).lean();

            existingAppointmentTimes = patientAppointments
                .map((appointment) => appointment.time)
                .sort();

            latestPatientTime = existingAppointmentTimes.reduce(
                (latest, appointment) =>
                    !latest || appointment > latest
                        ? appointment
                        : latest,
                null
            );
        }
    }

    const maximumAppointmentsReached = existingAppointmentTimes.length >= 2;
    if (maximumAppointmentsReached) {
        return {
            slots: [],
            existingAppointmentTimes,
            maximumAppointmentsReached,
        };
    }

    const specialistTimes = await getSpecialistAvailableTimes(
        specialist,
        date,
        clinique,
        slotType,
        excludeAppointmentId,
        session
    );
    if (specialistTimes.size === 0) {
        return {
            slots: [],
            existingAppointmentTimes,
            maximumAppointmentsReached,
        };
    }

    // A completed encounter consumed this physician's time. Closing it must
    // never make the configured slot bookable again, including future test dates.
    // Keep this separate from the daily limit, which counts scheduled visits.
    const bookedQuery = { specialist, date, status: { $in: ["scheduled", "completed"] } };
    if (excludeAppointmentId) {
        bookedQuery._id = { $ne: excludeAppointmentId };
    }

    const booked = await readWithSession(Appointment.find(
        bookedQuery,
        { time: 1, _id: 0 }
    ), session).lean();

    const bookedTimes = new Set(booked.map((a) => a.time));

    const slots = [...specialistTimes].sort().filter((slot) => {
        if (bookedTimes.has(slot)) return false;

        if (latestPatientTime && slot <= latestPatientTime) return false;

        if (isSchedulingDateTimePast(date, slot, now)) {
            return false;
        }

        return true;
    });

    return {
        slots,
        existingAppointmentTimes,
        maximumAppointmentsReached,
    };
}

export async function listAppointmentsPaginated({
                                                    todayOnly = false,
                                                    page = 1,
                                                    limit = 20,
                                                    specialist,
                                                    clinique,
                                                    status,
                                                    patientInsuranceNumber,
                                                    sortDirection = "asc",
                                                    authUser,
                                                    ipsSpecialistIds,
}) {
    const query = buildAppointmentListReadScope(authUser);

    if (todayOnly) query.date = toSchedulingDateKey(new Date());
    if (specialist) query.specialist = specialist;
    if (clinique) query.clinique = clinique;
    if (status === "awaiting_confirmation") {
        const now = new Date();
        const today = toSchedulingDateKey(now);
        const currentTime = toSchedulingTime(now);
        query.status = "scheduled";
        if (today && currentTime) {
            query.$or = [
                { date: { $lt: today } },
                { date: today, time: { $lte: currentTime } },
            ];
        }
    } else if (status) query.status = status;
    if (patientInsuranceNumber)
        query.patientInsuranceNumber = patientInsuranceNumber;

    const sortOrder = sortDirection === "desc" ? -1 : 1;

    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
        Appointment.find(query)
            .sort({ date: sortOrder, "lateArrival.queueOrder": sortOrder, time: sortOrder })
            .skip(skip)
            .limit(limit)
            .lean(),
        Appointment.countDocuments(query),
    ]);

    // For IPS, the display name follows the same ownership and professional
    // assignment as access to the individual appointment, including its history.
    const canShowPatientName = appointment => authUser?.role !== "IPS" || (
        String(appointment.ownerUserId) === String(authUser.userId) &&
        ipsSpecialistIds?.has(String(appointment.specialist))
    );
    const patientIds = Array.from(
        new Set(
            data
                .filter(canShowPatientName)
                .map((appointment) => appointment.patient)
                .filter(Boolean)
                .map((patientId) => String(patientId))
        )
    );
    const patients = patientIds.length
        ? await Patient.find({
            _id: { $in: patientIds },
            // These IDs come exclusively from the already-authorized page of
            // appointments. A doctor's booking may concern an unassigned patient
            // or another doctor's patient. Expose display names, never a profile.
            ...(authUser?.role === "IPS" ? { archivedAt: null }
                : authUser?.role === "MEDECIN" ? {} : buildAppointmentListReadScope(authUser)),
        })
            .select("_id nom prenom")
            .lean()
        : [];
    const patientNames = new Map(
        patients.map((patient) => [
            String(patient._id),
            `${patient.prenom || ""} ${patient.nom || ""}`.trim() || null,
        ])
    );

    return {
        data: data.map((appointment) => {
            const requiresConfirmation =
                appointment.status === "scheduled" &&
                isSchedulingDateTimePast(appointment.date, appointment.time);
            return {
                ...appointment,
                status: requiresConfirmation ? "awaiting_confirmation" : appointment.status,
                requiresConfirmation,
                patientName: canShowPatientName(appointment)
                    ? patientNames.get(String(appointment.patient)) || null
                    : null,
            };
        }),
        meta: {
            page,
            limit,
            total,
            totalPages: Math.ceil(total / limit),
        },
    };
}
