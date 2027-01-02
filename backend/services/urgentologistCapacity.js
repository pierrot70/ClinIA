import { assertSchedulingDate, isSchedulingId } from "../domain/schedulingInputs.js";
import { Appointment } from "../models/Appointment.js";
import { Specialist } from "../models/Specialist.js";
import { URGENTOLOGIST_DAILY_LIMIT } from "../domain/specialties.js";

// Count consultations, not distinct patients. No clinic filter: a physician
// cannot double their daily capacity by working at two clinics.
export async function countUrgentologistConsultations(specialist, date, { session = null, excludeAppointmentId = null } = {}) {
    const query = capacityFilter(specialist, date, excludeAppointmentId);
    return Appointment.countDocuments(query).session(session);
}

function capacityFilter(specialist, date, excludeAppointmentId) {
    assertSchedulingDate(date);
    if (!isSchedulingId(specialist) || (excludeAppointmentId != null && !isSchedulingId(excludeAppointmentId))) {
        throw { code: "INVALID_INPUT", message: "Identifiant invalide pour le calcul de capacité." };
    }
    const query = {
        specialist: { $eq: specialist }, date: { $eq: date }, status: { $in: ["scheduled", "completed"] },
    };
    if (excludeAppointmentId != null) query._id = { $ne: excludeAppointmentId };
    return query;
}

export async function reserveUrgentologistCapacity(specialist, date, { session, excludeAppointmentId = null } = {}) {
    if (!session) throw { code: "FORBIDDEN", message: "Transactional booking required." };
    const query = capacityFilter(specialist, date, excludeAppointmentId);
    // Every urgentologist booking/move locks the same physician before counting.
    // Competing transactions retry against the newly committed appointments.
    const lock = await Specialist.updateOne({ _id: specialist }, { $inc: { __v: 1 } }, { session });
    if (lock.modifiedCount !== 1) throw { code: "INVALID_INPUT", message: "Médecin introuvable." };
    const count = await Appointment.countDocuments(query).session(session);
    if (count >= URGENTOLOGIST_DAILY_LIMIT) {
        throw { code: "MAXIMUM_APPOINTMENTS_REACHED", message: `Limite quotidienne atteinte pour cet urgentologue (${URGENTOLOGIST_DAILY_LIMIT}).` };
    }
}
