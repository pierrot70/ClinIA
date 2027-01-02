import { afterEach, beforeEach, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import express from "express";
import { once } from "node:events";
import receptionRouter from "../routes/reception.js";
import { AdminUser } from "../models/AdminUser.js";
import { Clinique } from "../models/Clinique.js";
import { Specialist } from "../models/Specialist.js";
import { Patient } from "../models/Patient.js";
import { WalkInWaitlistEntry } from "../models/WalkInWaitlistEntry.js";
import { Appointment } from "../models/Appointment.js";
import { PatientAuditLog } from "../models/PatientAuditLog.js";
import { WriteOperationAuditLog } from "../models/WriteOperationAuditLog.js";
import { AppointmentBookingGuard } from "../models/AppointmentBookingGuard.js";
import { CLINICAL_WRITE_CONCERN } from "../db/clinicalWriteConcern.js";

// Real router, DTOs, services, indexes, audits and MongoDB transactions.
// Only wall-clock Date and the authenticated identity are test-controlled.
// Login/JWT validation and browser rendering have their separate tests.
const day = "2099-01-15";
const tomorrow = "2099-01-16";
let ownsDatabase = false;
let server;
let base;
let clinic;
let urgentologists;
let family;
let auth;
const slots = Array.from({ length: 24 }, (_, i) => `${String(8 + Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);

async function request(path, body, bookingProof) {
    const response = await fetch(`${base}${path}`, body ? {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    } : { headers: bookingProof ? { "X-Reception-Booking-Proof": bookingProof } : {} });
    return { status: response.status, ...await response.json() };
}
const options = () => request(`/walk-in-options?clinic=${clinic}`);
const identity = number => ({ nom: `Walkin_${number}`, prenom: "Fictif", num_assurance_maladie: `TEST${String(number).padStart(8, "0")}`, country: "CA", healthInsuranceJurisdiction: "QC", language: "fr" });
const book = (number, specialist, time, date = day) => request("/walk-in-bookings", {
    clinic, specialist: String(specialist), date, time, patient: identity(number), slotType: "walk_in",
});

beforeEach(async () => {
    ownsDatabase = false;
    server = undefined;
    const uri = process.env.CLINIA_WALKIN_TEST_URI || "";
    if (process.env.NODE_ENV !== "test" || !/^mongodb:\/\/127\.0\.0\.1:\d+\/clinia_walkin_integration\?directConnection=true&replicaSet=walkin_test$/.test(uri)) {
        throw new Error("Use npm run test:walkin: only its disposable local replica set is allowed.");
    }
    await mongoose.connect(uri, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 10000 });
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    expect(hello.setName).toBe("walkin_test");
    // Refuse to erase a pre-existing database, even with the expected test name.
    expect(await mongoose.connection.db.listCollections().toArray()).toHaveLength(0);
    ownsDatabase = true;
    for (const model of Object.values(mongoose.models)) {
        await model.createCollection();
        await model.createIndexes();
    }
    // Freeze Date only: socket/driver timers and transaction retries remain real.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${day}T07:00:00-05:00`));
    const passwordHash = await bcrypt.hash(randomBytes(32).toString("hex"), 10);
    const session = await mongoose.startSession();
    try {
        await session.withTransaction(async () => {
            const [location] = await Clinique.create([{ nom: "clinique_1", num_civique: "1", rue: "Rue fictive", code_postal: "H0H0H0" }], { session });
            clinic = String(location._id);
            const users = [];
            for (const username of ["reception_1", "urgentologue_1", "urgentologue_2", "medecin_1"]) {
                const [user] = await AdminUser.create([{ username, email: `${username}@example.invalid`, passwordHash,
                    role: username === "reception_1" ? "RECEPTION" : "MEDECIN", isActive: true,
                    assignedClinics: username === "reception_1" ? [location._id] : [],
                }], { session });
                users.push(user);
            }
            auth = { userId: String(users[0]._id), username: "reception_1", role: "RECEPTION", sessionId: "integration-session" };
            urgentologists = [];
            for (let i = 1; i <= 3; i++) {
                const [doctor] = await Specialist.create([{ nom: users[i].username, prenom: "Fictif", numero_medecin: `TEST${i}`,
                    specialite: i < 3 ? "Urgentologue" : "Medecin de famille", accountUserId: users[i]._id, clinique_associer: location._id,
                    practiceLocations: [{ clinique: location._id, disponibilites: [],
                        // More than 20 slots: the limit, not exhausted configured times, must block booking 21.
                        walkInDisponibilites: i < 3 ? slots.map(time => new Date(`${day}T${time}:00-05:00`)) : [new Date(`${tomorrow}T09:00:00-05:00`)],
                    }],
                }], { session });
                if (i < 3) urgentologists.push(String(doctor._id)); else family = String(doctor._id);
            }
        }, { writeConcern: CLINICAL_WRITE_CONCERN });
    } finally { await session.endSession(); }
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = auth; next(); });
    app.use(receptionRouter);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
    try {
        if (server) await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
        if (ownsDatabase) {
            expect(mongoose.connection.name).toBe("clinia_walkin_integration");
            await mongoose.connection.dropDatabase();
            expect(await mongoose.connection.db.listCollections().toArray()).toHaveLength(0);
            console.log("CLEANUP_OK isolated test database empty, including audits and booking guards.");
        }
    } finally { vi.useRealTimers(); await mongoose.disconnect(); }
});

it.each([false, true])("a walk-in returns the same day using the same dossier (different physician: %s)", async differentPhysician => {
    const { updateAppointmentStatus } = await import("../services/appointments.js");
    const { countUrgentologistConsultations } = await import("../services/urgentologistCapacity.js");
    const firstDoctor = urgentologists[0];
    const secondDoctor = urgentologists[differentPhysician ? 1 : 0];
    expect((await book(1, firstDoctor, slots[0])).status).toBe(201);
    const first = await Appointment.findOne({ specialist: firstDoctor });
    const patientId = String(first.patient);
    const receivingAccount = await Specialist.findById(firstDoctor);

    // An unfinished booking must still trigger replacement, not a second booking.
    const initialLookup = await request(`/patient-lookup?clinic=${clinic}&ramq=${identity(1).num_assurance_maladie}`);
    expect(initialLookup.status).toBe(200);
    const premature = await request("/walk-in-bookings", {
        clinic, specialist: secondDoctor, date: day, time: slots[1], patientId, bookingProof: initialLookup.data.bookingProof, slotType: "walk_in",
    });
    expect(premature.status).toBe(409);
    expect(premature.error.code).toBe("RECEPTION_REPLAN_REQUIRED");
    expect(await Appointment.countDocuments()).toBe(1);

    await updateAppointmentStatus(String(first._id), "completed", {
        userId: String(receivingAccount.accountUserId), role: "MEDECIN",
    });
    vi.setSystemTime(new Date(`${day}T08:10:00-05:00`));
    expect(await countUrgentologistConsultations(firstDoctor, day)).toBe(1);
    const lookup = await request(`/patient-lookup?clinic=${clinic}&ramq=${identity(1).num_assurance_maladie}`);
    expect(lookup.status).toBe(200);
    expect(lookup.data._id).toBe(patientId);
    expect(lookup.data.existingAppointments).toEqual([]);

    // Leave just one place with the receiving doctor. In the same-doctor case,
    // the completed first consultation plus 18 other patients already count 19.
    const others = differentPhysician ? 19 : 18;
    for (let i = 0; i < others; i++) {
        expect((await book(i + 2, secondDoctor, slots[i + 1])).status).toBe(201);
    }
    expect(await countUrgentologistConsultations(secondDoctor, day)).toBe(19);
    const available = await request(`/walk-in-options?clinic=${clinic}&patient=${patientId}`, undefined, lookup.data.bookingProof);
    expect(available.status).toBe(200);
    const option = available.data.today.find(item => item.specialist._id === secondDoctor);
    expect(option).toBeDefined();
    expect(option.slots).not.toContain(first.time);
    const returned = await request("/walk-in-bookings", {
        clinic, specialist: secondDoctor, date: day, time: option.slots[0], patientId, bookingProof: lookup.data.bookingProof, slotType: "walk_in",
    });
    expect(returned.status).toBe(201);
    const visits = await Appointment.find({ patient: patientId, date: day }).sort({ time: 1 }).lean();
    expect(visits).toHaveLength(2);
    expect(visits.map(visit => visit.status)).toEqual(["completed", "scheduled"]);
    expect(visits[0].time).not.toBe(visits[1].time);
    expect(String(visits[1].specialist)).toBe(secondDoctor);
    expect(visits.every(visit => !visit.rescheduledFrom && !visit.rescheduledTo)).toBe(true);
    expect(await Patient.countDocuments()).toBe(others + 1);
    expect(await Appointment.countDocuments()).toBe(others + 2);
    expect(await countUrgentologistConsultations(secondDoctor, day)).toBe(20);
    // At quota, another new patient cannot be booked despite remaining slots.
    expect(["MAXIMUM_APPOINTMENTS_REACHED", "NO_AVAILABILITY"]).toContain((await book(99, secondDoctor, slots[23])).error.code);
    expect(await Patient.countDocuments()).toBe(others + 1);
    console.log("RETURN_OK same dossier, two consultations, completed visit preserved in the daily quota.");
});

it("40 walk-ins succeed, the 41st gets alternatives, and the last place is protected against parallel booking", async () => {
    expect(await AdminUser.countDocuments()).toBe(4);
    expect(await Clinique.countDocuments()).toBe(1);
    expect(await Specialist.countDocuments()).toBe(3);
    for (let i = 1; i <= 40; i++) {
        const available = await options();
        expect(available.status).toBe(200);
        expect(available.data.presentation).toBe("priority");
        expect(available.data.prioritySpecialty).toBe("Urgentologue");
        expect(available.data.today.every(item => urgentologists.includes(item.specialist._id))).toBe(true);
        expect(available.data.future).toEqual([]);
        expect(available.data.urgentologists.allAtCapacity).toBe(false);
        const option = available.data.today.find(item => urgentologists.includes(item.specialist._id));
        expect(option).toBeDefined();
        const response = await book(i, option.specialist._id, option.slots[0]);
        expect(response.status).toBe(201);
    }
    for (const specialist of urgentologists) expect(await Appointment.countDocuments({ specialist, date: day, status: "scheduled" })).toBe(20);
    expect(await Patient.countDocuments()).toBe(40);
    expect(await Appointment.countDocuments()).toBe(40);
    const full = await options();
    expect(full.status).toBe(200);
    expect(full.data.presentation).toBe("priority");
    expect(full.data.prioritySpecialty).toBe("Medecin de famille");
    expect(full.data.today).toEqual([]);
    expect(full.data.urgentologists).toEqual({ limit: 20, day, allAtCapacity: true });
    const alternative = full.data.future.find(option => option.specialist._id === family);
    expect(alternative).toMatchObject({ date: tomorrow, slots: ["09:00"] });
    // Looking at alternatives / opting to return tomorrow must not create a dossier.
    expect(await Patient.countDocuments()).toBe(40);
    expect(await Appointment.countDocuments()).toBe(40);
    const auditsBefore = await PatientAuditLog.countDocuments();
    const writesBefore = await WriteOperationAuditLog.countDocuments();
    const guardsBefore = await AppointmentBookingGuard.countDocuments();
    for (const specialist of urgentologists) {
        const refused = await book(41, specialist, slots[20]);
        expect(refused.status).toBe(409);
        expect(["MAXIMUM_APPOINTMENTS_REACHED", "NO_AVAILABILITY"]).toContain(refused.error.code);
    }
    // Transaction rollback includes identity, appointment, guard, and audit writes.
    expect(await Patient.countDocuments()).toBe(40);
    expect(await Appointment.countDocuments()).toBe(40);
    expect(await PatientAuditLog.countDocuments()).toBe(auditsBefore);
    expect(await WriteOperationAuditLog.countDocuments()).toBe(writesBefore);
    expect(await AppointmentBookingGuard.countDocuments()).toBe(guardsBefore);
    expect((await book(41, family, "09:00", tomorrow)).status).toBe(201);
    expect(await Patient.countDocuments()).toBe(41);
    expect(await Appointment.countDocuments()).toBe(41);
    console.log("SCENARIO_OK 40 urgent consultations; 41st refused then booked with family physician tomorrow.");

    // Release precisely one place through the real cancellation service, then
    // race different patients AND different slots (not the slot-unique index).
    const { cancelAppointment } = await import("../services/appointments.js");
    const original = await Appointment.findOne({ specialist: urgentologists[0], date: day });
    const doctor = await Specialist.findById(urgentologists[0]);
    await cancelAppointment(String(original._id), { userId: String(doctor.accountUserId), role: "MEDECIN" });
    const race = await Promise.all([book(42, urgentologists[0], slots[21]), book(43, urgentologists[0], slots[22])]);
    expect(race.map(result => result.status).sort()).toEqual([201, 409]);
    expect(["MAXIMUM_APPOINTMENTS_REACHED", "NO_AVAILABILITY"]).toContain(race.find(result => result.status === 409).error.code);
    expect(await Appointment.countDocuments({ specialist: urgentologists[0], date: day, status: { $in: ["scheduled", "completed"] } })).toBe(20);
    expect(await Patient.countDocuments()).toBe(42);
    console.log("RACE_OK one success, one quota rejection; no orphan patient from the losing transaction.");
});

it("reveals only the consented callback coordinate when a local WalkIn slot becomes free", async () => {
    await Clinique.updateOne({ _id: clinic }, { $set: { lat: 45.5, long: -73.6 } });
    const other = await Clinique.create({ lat: 45.51, long: -73.6, nom: "clinique_B_12345678", num_civique: "2", rue: "Test", code_postal: "H0H0H0" });
    const slot = new Date(`${day}T09:00:00-05:00`);
    await Specialist.updateMany({}, { $set: { practiceLocations: [{ clinique: other._id, walkInDisponibilites: [slot] }] } });
    await Specialist.updateOne({ _id: family }, { $set: { practiceLocations: [{ clinique: clinic, disponibilites: [slot] }] } });
    const fixtures = [
        { channel: "phone", expectedField: "telephone" },
        { channel: "sms", expectedField: "telephoneSms" },
        { channel: "email", expectedField: "courriel" },
        { channel: "sms", missingSms: true },
        { channel: "email", archived: true },
        { channel: "phone", otherClinic: true },
        { channel: "sms", missingConsent: true },
    ];
    const expectedPatients = [];
    for (const [index, fixture] of fixtures.entries()) {
        const patient = await Patient.create({ ...identity(100 + index), telephone: `514555010${index}`,
            telephoneSms: fixture.missingSms ? undefined : `438555010${index}`, courriel: `test${index}@example.invalid`,
            archivedAt: fixture.archived ? new Date() : null });
        const entry = await WalkInWaitlistEntry.create({ patient: patient._id, clinic: fixture.otherClinic ? other._id : clinic,
            channel: fixture.channel, enrolledBy: auth.userId, consentedAt: new Date(slot.getTime() - index * 1000) });
        if (fixture.missingConsent) await WalkInWaitlistEntry.collection.updateOne({ _id: entry._id }, { $unset: { consentedAt: "" } });
        if (!fixture.archived && !fixture.otherClinic && !fixture.missingConsent) {
            expectedPatients.unshift({ entryId: String(entry._id), nom: patient.nom, prenom: patient.prenom,
                channel: fixture.channel, contact: fixture.missingSms ? null : patient[fixture.expectedField] });
        }
    }
    const path = `/waitlist/callbacks?clinicId=${clinic}`;
    const empty = { availableSlot: null, patients: [] };
    expect((await request(`/waitlist/callbacks?clinicId=${other._id}`)).status).toBe(403);
    expect((await request(path)).data).toEqual(empty); // Only a regular slot locally; WalkIn slots elsewhere.
    await Specialist.updateOne({ _id: family }, { $set: { "practiceLocations.0.walkInDisponibilites": [slot] } });
    expect((await book(200, family, "09:00")).status).toBe(201);
    expect((await request(path)).data).toEqual(empty); // Occupied slot, even though the schedule contains it.
    const booked = await Appointment.findOne({ specialist: family, status: "scheduled" });
    const doctor = await Specialist.findById(family);
    const { updateAppointmentStatus } = await import("../services/appointments.js");
    await updateAppointmentStatus(String(booked._id), "cancelled", { userId: String(doctor.accountUserId), role: "MEDECIN" },
        { cancellationReason: "patient" });
    const response = await fetch(base + path);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data).toEqual({
        availableSlot: { date: day, time: "09:00" }, patients: expectedPatients,
    });
    const audit = await PatientAuditLog.findOne({ action: "RECEPTION_CALLBACK_LIST_READ" }).lean();
    expect(audit).toMatchObject({ outcome: "SUCCESS", actorRole: "RECEPTION", context: { receptionClinicId: clinic } });
    expect(JSON.stringify(audit)).not.toContain("555010");
    const ramq = identity(100).num_assurance_maladie;
    const { data: selected } = await request(`/patient-lookup?clinic=${clinic}&ramq=${ramq}`);
    await WalkInWaitlistEntry.create({ patient: selected._id, clinic: other._id,
        channel: "phone", enrolledBy: auth.userId, consentedAt: new Date() });
    await AdminUser.updateOne({ _id: auth.userId }, { $addToSet: { assignedClinics: other._id } });
    const otherPath = `/waitlist/callbacks?clinicId=${other._id}`;
    const available = new Date(`${day}T09:30:00-05:00`);
    await Specialist.updateOne({ _id: family }, { $addToSet: { "practiceLocations.0.walkInDisponibilites": available } });
    const readQueue = async url => {
        const result = await request(url);
        expect(result.status).toBe(200);
        expect(result.data.availableSlot).not.toBeNull();
        return result.data.patients;
    };
    const originalQueues = await Promise.all([readQueue(path), readQueue(otherPath)]);
    const registrations = () => WalkInWaitlistEntry.find({ patient: selected._id }).sort({ _id: 1 }).lean();
    const originalEntries = await registrations();
    expect(originalEntries).toHaveLength(2);
    const entryIds = originalEntries.map(entry => String(entry._id));
    for (const queue of originalQueues) expect(queue.some(row => entryIds.includes(row.entryId))).toBe(true);
    const booking = { clinic, specialist: family, patientId: selected._id,
        bookingProof: selected.bookingProof, date: day, time: "09:00", slotType: "walk_in" };
    expect((await request("/walk-in-bookings", { ...booking, time: "09:15" })).status).not.toBe(201);
    expect(await Promise.all([readQueue(path), readQueue(otherPath)])).toEqual(originalQueues);
    const confirmed = await request("/walk-in-bookings", booking);
    expect(confirmed.status).toBe(201);
    expect(await Promise.all([readQueue(path), readQueue(otherPath)]))
        .toEqual(originalQueues.map(queue => queue.filter(row => !entryIds.includes(row.entryId))));
    const clinician = { userId: String(doctor.accountUserId), role: "MEDECIN" };
    const firstAppointment = confirmed.data.appointment._id;
    expect(confirmed.data.appointment).not.toHaveProperty("waitlistEntryIds");
    await updateAppointmentStatus(String(firstAppointment), "cancelled", clinician, { cancellationReason: "clinic_emergency" });
    expect(await Promise.all([readQueue(path), readQueue(otherPath)])).toEqual(originalQueues);
    expect(await registrations()).toEqual(originalEntries);

    // A patient cancellation ends this request in both clinics.
    const freshLookup = async number => (await request(`/patient-lookup?clinic=${clinic}&ramq=${identity(number).num_assurance_maladie}`)).data;
    const rebook = async number => {
        const next = await freshLookup(number);
        const confirmed = await request("/walk-in-bookings", { ...booking, patientId: next._id, bookingProof: next.bookingProof });
        expect(confirmed.status).toBe(201);
        return confirmed.data.appointment._id;
    };
    await updateAppointmentStatus(await rebook(100), "cancelled", clinician, { cancellationReason: "patient" });
    expect(await registrations()).toEqual([]);
    expect(await WriteOperationAuditLog.countDocuments({ collectionName: "walkinwaitlistentries", operation: "DELETE",
        resourceId: { $in: entryIds } })).toBe(2);

    const next = await freshLookup(101);
    await WalkInWaitlistEntry.create({ patient: next._id, clinic: other._id,
        channel: "sms", enrolledBy: auth.userId, consentedAt: new Date() });
    const absenceId = await rebook(101);
    const priorEntries = () => WalkInWaitlistEntry.find({ patient: next._id }).sort({ _id: 1 }).lean();
    const before = await priorEntries();
    expect(before.length).toBeGreaterThan(0);
    const bookingClock = new Date();
    vi.setSystemTime(new Date(`${day}T08:59:59.999-05:00`));
    await expect(updateAppointmentStatus(absenceId, "no_show", clinician)).rejects.toMatchObject({ code: "NO_SHOW_TOO_EARLY" });
    expect((await Appointment.findById(absenceId)).status).toBe("scheduled");
    expect(await priorEntries()).toEqual(before);
    vi.setSystemTime(new Date(`${day}T09:00:00-05:00`));
    await updateAppointmentStatus(absenceId, "no_show", clinician);
    vi.setSystemTime(bookingClock); // The next independent booking also uses the 09:00 fixture.
    expect(await WalkInWaitlistEntry.countDocuments({ patient: next._id })).toBe(0);

    // Passing the scheduled date is not itself a no-show. Reception records the patient's statement.
    const historical = await freshLookup(102);
    const pastId = await rebook(102);
    await Appointment.collection.updateOne({ _id: new mongoose.Types.ObjectId(pastId) }, { $unset: { waitlistEntryIds: "" } });
    vi.setSystemTime(new Date(`${tomorrow}T07:00:00-05:00`));
    expect(await WalkInWaitlistEntry.exists({ patient: historical._id })).toBeTruthy();
    const historicalLookup = await freshLookup(102);
    const resolved = await fetch(`${base}/historical-appointments/${pastId}/attendance`, { method: "PATCH",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clinic, patientId: historical._id,
            bookingProof: historicalLookup.bookingProof, outcome: "not_attended" }) });
    expect(resolved.status).toBe(200);
    expect((await resolved.json()).data.appointment.attendanceResolution.outcome).toBe("not_attended");
    expect(await WalkInWaitlistEntry.countDocuments({ patient: historical._id })).toBe(0);

    // Rejoining requires new consent. Keep the same dossier and sort on the new enrollment time.
    await Specialist.updateMany({}, { $set: { "practiceLocations.$[].walkInDisponibilites": [] } });
    const again = await freshLookup(100);
    const enrolled = await request("/walk-in-waitlist", { clinic, patientId: selected._id, bookingProof: again.bookingProof,
        insuranceNumber: ramq, channel: "phone", telephone: "5145550100", consent: true });
    expect(enrolled.status, enrolled.error?.code).toBe(201);
    const [newEntry] = await registrations();
    expect(entryIds).not.toContain(String(newEntry._id));
    const tomorrowSlot = new Date(`${tomorrow}T09:00:00-05:00`);
    await Specialist.updateOne({ _id: family }, { $set: { "practiceLocations.0.walkInDisponibilites": [tomorrowSlot] } });
    expect((await readQueue(path)).at(-1).entryId).toBe(String(newEntry._id));
    auth.role = "MEDECIN";
    expect((await request(path)).status).toBe(403);
});

it("keeps the original booking and capacity intact after invalid scheduling input", async () => {
    const { getAvailableSlotSchedule, updateAppointmentSchedule, rescheduleAppointment } = await import("../services/appointments.js");
    const { countUrgentologistConsultations } = await import("../services/urgentologistCapacity.js");
    const specialist = urgentologists[0];
    expect((await book(303, specialist, slots[0])).status).toBe(201);
    const original = await Appointment.findOne({ specialist }).lean();
    const physician = { userId: String(original.ownerUserId), role: "MEDECIN" };
    const id = String(original._id);
    const options = { patient: String(original.patient), clinique: clinic, slotType: "walk_in" };
    const before = await getAvailableSlotSchedule(specialist, day, options);
    expect(before.existingAppointmentTimes).toEqual([slots[0]]);
    expect(before.slots).not.toContain(slots[0]);
    expect(before.slots).toContain(slots[1]);

    const date = [day];
    const change = { date, time: slots[1], clinique: clinic };
    const invalid = { code: "INVALID_INPUT" };
    await expect(getAvailableSlotSchedule(specialist, date, options)).rejects.toMatchObject(invalid);
    await expect(countUrgentologistConsultations(specialist, date)).rejects.toMatchObject(invalid);
    await expect(updateAppointmentSchedule(id, change, physician)).rejects.toMatchObject(invalid);
    await expect(rescheduleAppointment(id, change, physician)).rejects.toMatchObject(invalid);
    expect(await Appointment.findById(id).lean()).toEqual(original);
    expect(await countUrgentologistConsultations(specialist, day)).toBe(1);
    expect(await getAvailableSlotSchedule(specialist, day, options)).toEqual(before);
    expect((await book(304, specialist, slots[1])).status).toBe(201);
    expect(await countUrgentologistConsultations(specialist, day)).toBe(2);
});

it("limits an urgentologist's WalkIn reschedule to the assigned appointment without granting chart access", async () => {
    const { getAvailableSlotSchedule, findNextAvailableRescheduleSlot, rescheduleAppointmentWithWriteVerification } = await import("../services/appointments.js");
    const { getPatientById } = await import("../services/patients.js");
    const specialist = urgentologists[0];
    expect((await book(301, specialist, slots[0])).status).toBe(201);
    const original = await Appointment.findOne({ specialist });
    const id = String(original._id), patient = String(original.patient);
    const physician = { userId: String(original.ownerUserId), role: "MEDECIN" };
    const reader = { ...physician, userId: String(new mongoose.Types.ObjectId()) };
    const context = { patient, clinique: clinic, excludeAppointmentId: id, authUser: physician };
    const chartDenied = () => expect(getPatientById(patient, physician)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await chartDenied();
    expect((await findNextAvailableRescheduleSlot(id, physician)).availableSlots).toContain(slots[1]);
    const schedule = await getAvailableSlotSchedule(specialist, day, context);
    expect(schedule.slots).toContain(slots[1]);
    expect(schedule.existingAppointmentTimes).toEqual([]);
    for (const changes of [{ authUser: reader }, { patient: String(new mongoose.Types.ObjectId()) },
        { clinique: String(new mongoose.Types.ObjectId()) }, { excludeAppointmentId: null }]) {
        await expect(getAvailableSlotSchedule(specialist, day, { ...context, ...changes })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    await expect(getAvailableSlotSchedule(urgentologists[1], day, context)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(findNextAvailableRescheduleSlot(id, reader)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { appointment } = await rescheduleAppointmentWithWriteVerification(id, { date: day, time: slots[1], clinique: clinic }, physician, {
        actorRole: physician.role, actorUserId: physician.userId, actorUsername: "urgentologue_1", changedFields: ["status"],
    });
    expect(String(appointment.rescheduledFrom)).toBe(id);
    await expect(getAvailableSlotSchedule(specialist, day, context)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await chartDenied();
});

async function lateFixture(times) {
    const specialist = urgentologists[0];
    for (const [index, time] of times.entries()) {
        expect((await book(410 + index, specialist, time)).status).toBe(201);
    }
    const rows = await Appointment.find({ specialist }).sort({ time: 1 });
    const physician = { userId: String(rows[0].ownerUserId), role: "MEDECIN" };
    const audit = { actorRole: physician.role, actorUserId: physician.userId, actorUsername: "urgentologue_1" };
    const { recordLateArrival, listAppointmentsPaginated, updateAppointmentStatus, rescheduleAppointment } = await import("../services/appointments.js");
    const late = (index, action = "arrive", actor = physician) => recordLateArrival(String(rows[index]._id), action, actor, audit);
    const status = (index, value) => updateAppointmentStatus(String(rows[index]._id), value, physician);
    const list = async () => (await listAppointmentsPaginated({ todayOnly: true, authUser: physician })).data;
    const at = time => vi.setSystemTime(new Date(day + "T" + time + ":00-05:00"));
    return { rows, physician, late, status, list, at, rescheduleAppointment };
}

it("puts late arrivals after punctual bookings in arrival order and preserves clinic, physician and day", async () => {
    const { rows, physician, late, status, list, at, rescheduleAppointment } = await lateFixture(["08:00", "08:15", "12:00"]);
    await expect(late(0)).rejects.toMatchObject({ code: "INVALID_TIME" });
    at("08:00");
    await expect(late(0)).rejects.toMatchObject({ code: "INVALID_TIME" });
    at("08:20");
    await expect(late(1, "arrive", auth)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(late(1, "arrive", { ...physician, userId: String(new mongoose.Types.ObjectId()) })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { appointment } = await late(1);
    expect(appointment).toMatchObject({ date: day, time: "12:15", lateArrival: { originalTime: "08:15", state: "queued" } });
    expect(String(appointment.clinique)).toBe(clinic);
    expect(String(appointment.specialist)).toBe(String(urgentologists[0]));
    await expect(late(1)).rejects.toMatchObject({ code: "STATUS_IMMUTABLE" });
    await expect(status(1, "no_show")).rejects.toMatchObject({ code: "STATUS_IMMUTABLE" });
    await expect(rescheduleAppointment(String(appointment._id), {}, physician)).rejects.toMatchObject({ code: "STATUS_IMMUTABLE" });
    at("09:00");
    await late(0);
    expect((await list()).map(row => row.time)).toEqual(["12:00", "12:15", "12:30"]);
    expect(await Appointment.countDocuments({ _id: rows[2]._id, time: "12:00", status: "scheduled" })).toBe(1);
    expect(await WriteOperationAuditLog.countDocuments({ resourceId: String(appointment._id), changedFields: "lateArrival" })).toBe(1);
    at("12:05");
    expect((await late(2)).appointment.lateArrival.state).toBe("decision");
    await expect(status(2, "completed")).rejects.toMatchObject({ code: "STATUS_IMMUTABLE" });
    expect((await late(2, "receive")).appointment.lateArrival.state).toBe("received");
    await expect(status(2, "no_show")).rejects.toMatchObject({ code: "STATUS_IMMUTABLE" });
    expect((await status(2, "completed")).status).toBe("completed");
});

it("leaves the last decision to the physician and never automatically records an absence", async () => {
    const { late, status, at } = await lateFixture(["09:00"]);
    at("09:15");
    expect((await late(0)).appointment).toMatchObject({ status: "scheduled", time: "09:00", lateArrival: { state: "decision" } });
    expect((await status(0, "no_show")).status).toBe("no_show");
    await expect(late(0, "receive")).rejects.toMatchObject({ code: "STATUS_IMMUTABLE" });
});

it("orders standby arrivals durably when the final configured slot is occupied", async () => {
    const { rows, list, late, at, status } = await lateFixture(["08:00", "08:15", "13:45"]);
    at("09:05");
    await late(1);
    await late(0);
    expect((await list()).map(row => String(row._id))).toEqual([2, 1, 0].map(i => String(rows[i]._id)));
    expect((await list())[1].lateArrival.state).toBe("standby");
    await expect(status(0, "completed")).rejects.toMatchObject({ code: "STATUS_IMMUTABLE" });
    at("13:58");
    await status(2, "completed");
    await status(1, "completed");
    await status(0, "completed");
});

it("serializes concurrent arrivals without assigning the same free slot twice", async () => {
    const { list, late, at } = await lateFixture(["08:00", "08:15", "11:00"]);
    at("09:05");
    await Promise.all([late(0), late(1)]);
    expect((await list()).map(row => row.time)).toEqual(["11:00", "11:15", "11:30"]);
});
