import mongoose from "mongoose";
import { beforeEach, describe, expect, it, vi } from "vitest";

const findOne = vi.fn();
const find = vi.fn();
const countDocuments = vi.fn();
const appointmentSave = vi.fn();
const bookingGuardFindOneAndUpdate = vi.fn();
const bookingGuardUpdateOne = vi.fn();
const patientFindOne = vi.fn();
const patientFind = vi.fn();
const specialistFindById = vi.fn();
const specialistFind = vi.fn();
const specialistFindOne = vi.fn();
const specialistUpdateOne = vi.fn();
const cliniqueExists = vi.fn();
const cliniqueFind = vi.fn();
const coordinationRequestFindOne = vi.fn();
const coordinationRequestFindOneAndUpdate = vi.fn();
const coordinationRequestSave = vi.fn();
const recordWriteOperationAuditEvent = vi.fn();
const transactionSession = {
    withTransaction: vi.fn(async (callback) => callback()),
    endSession: vi.fn(),
};

function queryWithSession(query) {
    if (query && typeof query === "object" && !query.session) query.session = vi.fn().mockReturnValue(query);
    return query;
}

vi.mock("../../models/Appointment.js", () => {
    function Appointment(payload) {
        Object.assign(this, payload);
        this._id ||= "507f1f77bcf86cd799439077";
        this.save = appointmentSave;
    }

    Appointment.findOne = findOne;
    Appointment.find = (...args) => queryWithSession(find(...args));
    Appointment.countDocuments = countDocuments;

    return { Appointment };
});

vi.mock("../../models/AppointmentBookingGuard.js", () => ({
    AppointmentBookingGuard: {
        findOneAndUpdate: bookingGuardFindOneAndUpdate,
        updateOne: bookingGuardUpdateOne,
    },
}));

vi.mock("../../models/WalkInWaitlistEntry.js", () => ({
    WalkInWaitlistEntry: { find: () => ({ session: () => ({ lean: async () => [] }) }) },
}));

vi.mock("../../models/Patient.js", () => ({
    Patient: { findOne: patientFindOne, find: patientFind },
}));

vi.mock("../../models/Specialist.js", () => ({
    Specialist: { findById: (...args) => queryWithSession(specialistFindById(...args)), find: specialistFind, findOne: specialistFindOne, updateOne: specialistUpdateOne },
}));

vi.mock("../../models/Clinique.js", () => ({
    Clinique: { exists: cliniqueExists, find: cliniqueFind },
}));

vi.mock("../../models/AppointmentCoordinationRequest.js", () => {
    function AppointmentCoordinationRequest(payload) {
        Object.assign(this, payload);
        this.save = coordinationRequestSave;
    }

    AppointmentCoordinationRequest.findOne = coordinationRequestFindOne;
    AppointmentCoordinationRequest.findOneAndUpdate = coordinationRequestFindOneAndUpdate;

    return { AppointmentCoordinationRequest };
});

vi.mock("../../audit/writeOperationAudit.js", () => ({
    recordWriteOperationAuditEvent,
}));

const {
    cancelAppointment,
    cancelAppointmentWithWriteVerification,
    createAppointment,
    createAppointmentWithWriteVerification,
    createAppointmentCoordinationRequest,
    findNearestAvailableAppointment,
    getAvailableSlotSchedule,
    countOwnAvailableSlots,
    getAvailableSlots,
    listManualAppointmentOptions,
    listAppointmentsPaginated,
    rescheduleAppointment,
    updateAppointmentSchedule,
    updateAppointmentStatus,
} = await import("../appointments.js");

function buildAppointment(overrides = {}) {
    return {
        _id: "507f1f77bcf86cd799439011",
        specialist: "cardiology",
        date: "2099-01-01",
        time: "10:00",
        status: "scheduled",
        save: vi.fn().mockResolvedValue(undefined),
        ...overrides,
    };
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(mongoose, "startSession").mockResolvedValue(transactionSession);
    transactionSession.withTransaction.mockImplementation(async (callback) => callback());
    transactionSession.endSession.mockResolvedValue();
    recordWriteOperationAuditEvent.mockResolvedValue(true);
    appointmentSave.mockImplementation(function saveAppointmentMock() {
        return Promise.resolve(this);
    });
    bookingGuardFindOneAndUpdate.mockResolvedValue({ scheduledCount: 1 });
    bookingGuardUpdateOne.mockResolvedValue({ modifiedCount: 1 });
});

describe("appointments service", () => {
    const authUser = {
        userId: "507f1f77bcf86cd799439099",
        role: "MEDECIN",
    };

    describe("scheduling input validation", () => {
        const specialist = "507f1f77bcf86cd799439021";
        const patient = "507f1f77bcf86cd799439012";
        const id = "507f1f77bcf86cd799439011";
        const day = "2099-01-01";
        const dto = { specialist, patient, date: day, time: "12:00", priority: "normal" };

        it.each([
            { date: { $eq: day } }, { date: [day] }, { date: 20990101 },
            { date: "2099-02-29" }, { date: "2100-02-29" }, { date: "2099-04-31" },
            { date: "2099-1-1" }, { date: day + "T00:00:00Z" }, { date: day + " " },
        ])("refuses invalid days before reading or writing appointments: %j", async ({ date }) => {
            const invalid = { code: "INVALID_INPUT" };
            await expect(getAvailableSlots(specialist, date, { patient })).rejects.toMatchObject(invalid);
            await expect(getAvailableSlotSchedule(specialist, date, {
                patient, authUser, excludeAppointmentId: id,
            })).rejects.toMatchObject(invalid);
            await expect(createAppointment({ ...dto, date }, authUser)).rejects.toMatchObject(invalid);
            await expect(updateAppointmentSchedule(id, { ...dto, date }, authUser)).rejects.toMatchObject(invalid);
            for (const mock of [find, findOne, patientFindOne, specialistFindById, appointmentSave, countDocuments]) {
                expect(mock).not.toHaveBeenCalled();
            }
        });

        it.each([{ time: ["12:00"] }, { time: { $eq: "12:00" } }])("requires a string time: %j", async ({ time }) => {
            const invalid = { code: "INVALID_TIME" };
            await expect(createAppointment({ ...dto, time }, authUser)).rejects.toMatchObject(invalid);
            await expect(updateAppointmentSchedule(id, { ...dto, time }, authUser)).rejects.toMatchObject(invalid);
            expect(findOne).not.toHaveBeenCalled();
            expect(appointmentSave).not.toHaveBeenCalled();
        });

        it("rejects non-scalar identifiers before fetching the schedule", async () => {
            const invalid = { code: "INVALID_INPUT" };
            await expect(getAvailableSlots([specialist], day)).rejects.toMatchObject(invalid);
            await expect(getAvailableSlots(specialist, day, { patient: { $eq: patient } })).rejects.toMatchObject(invalid);
            await expect(getAvailableSlots(specialist, day, { excludeAppointmentId: [id] })).rejects.toMatchObject(invalid);
            expect(find).not.toHaveBeenCalled();
            expect(specialistFindById).not.toHaveBeenCalled();
        });

        it("matches a real leap day literally for both patient and physician", async () => {
            const date = "2096-02-29";
            specialistFindById.mockReturnValue({ lean: async () => ({
                disponibilites: [new Date("2096-02-29T12:00:00")],
            }) });
            find.mockReturnValue({ lean: async () => [] });
            await expect(getAvailableSlots(specialist, date, { patient, excludeAppointmentId: id })).resolves.toEqual(["12:00"]);
            const common = { specialist: { $eq: specialist }, date: { $eq: date }, _id: { $ne: id } };
            expect(find.mock.calls.map(([query]) => query)).toEqual([
                { ...common, patient: { $eq: patient }, status: "scheduled" },
                { ...common, status: { $in: ["scheduled", "completed"] } },
            ]);
        });
    });

    describe("own available slots", () => {
        const now = new Date("2099-01-01T15:00:00Z");
        const specialist = "507f1f77bcf86cd799439021";
        const slot = (time) => new Date(`2099-01-01T${time}:00Z`);

        it("counts free times at least 15 minutes away once across slot types and clinics for the signed-in IPS", async () => {
            specialistFindOne.mockReturnValue({ lean: async () => ({
                _id: specialist,
                specialite: "IPS",
                disponibilites: [slot("22:00")], // Superseded by practiceLocations.
                practiceLocations: [
                    {
                        clinique: "a",
                        disponibilites: [
                            slot("14:00"), slot("15:00"), new Date("2099-01-01T15:14:59.999Z"),
                            slot("15:15"), slot("15:30"), slot("16:00"), slot("16:30"),
                        ],
                    },
                    { clinique: "b", walkInDisponibilites: [slot("16:30"), slot("17:00")] },
                ],
            }) });
            find.mockReturnValue({ lean: async () => [
                { date: "2099-01-01", time: "10:30" }, // scheduled
                { date: "2099-01-01", time: "11:00" }, // completed
            ] });

            await expect(countOwnAvailableSlots({ ...authUser, role: "IPS" }, now)).resolves.toBe(3);
            expect(specialistFindOne).toHaveBeenCalledWith(
                { accountUserId: authUser.userId, specialite: "IPS" }, expect.any(Object)
            );
            expect(find).toHaveBeenCalledWith(
                { specialist, date: { $in: ["2099-01-01"] }, status: { $in: ["scheduled", "completed"] } },
                { date: 1, time: 1, _id: 0 }
            );
        });

        it("counts legacy urgentologist WalkIn slots up to the remaining daily capacity", async () => {
            specialistFindOne.mockReturnValue({ lean: async () => ({
                _id: specialist,
                specialite: "Urgentologue",
                clinique_associer: "a",
                disponibilites: [new Date("2099-01-02T19:00:00Z")],
                walkInDisponibilites: [slot("16:00"), slot("16:30"), slot("17:00")],
            }) });
            find.mockReturnValue({ lean: async () => Array.from({ length: 19 }, (_, index) => ({
                date: "2099-01-01", time: `09:${String(index).padStart(2, "0")}`,
            })) });

            await expect(countOwnAvailableSlots(authUser, now)).resolves.toBe(1);
        });
    });

    describe("urgentologist booking", () => {
        const specialist = "507f1f77bcf86cd799439021";
        const patient = "507f1f77bcf86cd799439012";
        const clinique = "507f1f77bcf86cd799439022";
        const dto = { patient, specialist, clinique, date: "2099-01-01", time: "12:00", slotType: "walk_in", priority: "normal" };
        beforeEach(() => {
            specialistFindById.mockReturnValue({ lean: vi.fn().mockResolvedValue({ specialite: "Urgentologue", clinique_associer: clinique,
                disponibilites: [new Date("2099-01-01T12:00:00")], walkInDisponibilites: [new Date("2099-01-01T12:00:00")] }) });
            patientFindOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: patient, ownerUserId: authUser.userId }) });
            cliniqueExists.mockResolvedValue(true);
            find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });
            specialistUpdateOne.mockResolvedValue({ modifiedCount: 1 });
            countDocuments.mockReturnValue({ session: vi.fn().mockResolvedValue(19) });
        });
        it("does not accept an origin binding forged in appointment DTO data", async () => {
            const reception = { userId: authUser.userId, role: "RECEPTION" };
            await expect(createAppointment({ ...dto, receptionOriginClinicId: clinique }, reception, {
                session: transactionSession, patientFromTransaction: { _id: patient }, receivingPhysicianUserId: authUser.userId,
            })).rejects.toMatchObject({ code: "FORBIDDEN" });
            expect(appointmentSave).not.toHaveBeenCalled();
        });
        it("automatically uses a transaction for the twentieth booking", async () => {
            expect((await createAppointment(dto, authUser)).time).toBe("12:00");
            expect(transactionSession.withTransaction).toHaveBeenCalledOnce();
            expect(specialistUpdateOne).toHaveBeenCalledWith({ _id: specialist }, { $inc: { __v: 1 } }, { session: transactionSession });
            expect(appointmentSave).toHaveBeenCalledOnce();
        });
        it("rejects the twenty-first booking before saving", async () => {
            countDocuments.mockReturnValue({ session: vi.fn().mockResolvedValue(20) });
            await expect(createAppointment(dto, authUser)).rejects.toMatchObject({ code: "MAXIMUM_APPOINTMENTS_REACHED" });
            expect(appointmentSave).not.toHaveBeenCalled();
        });
        it("can replace one of twenty consultations without treating it as consultation 21", async () => {
            const original = buildAppointment({ receptionBooking: false, specialist, patient, clinique, date: dto.date, time: "11:45", priority: "normal" });
            findOne.mockResolvedValue(original);
            countDocuments.mockImplementation(query => ({ session: vi.fn().mockResolvedValue(query._id?.$ne === original._id ? 19 : 20) }));
            const result = await rescheduleAppointment(original._id, { date: dto.date, time: dto.time }, authUser);
            expect(result.appointment.time).toBe(dto.time);
            expect(result.previousAppointment.status).toBe("rescheduled");
            expect(countDocuments).toHaveBeenCalledWith(expect.objectContaining({ _id: { $ne: original._id } }));
        });
        it("rejects a direct regular booking even if old regular availability exists", async () => {
            await expect(createAppointment({ ...dto, slotType: "regular" }, authUser)).rejects.toMatchObject({ code: "INVALID_INPUT" });
            expect(appointmentSave).not.toHaveBeenCalled();
        });
        it("never advertises regular slots", async () => {
            expect(await getAvailableSlots(specialist, dto.date, { clinique, slotType: "regular" })).toEqual([]);
        });
        it("hides walk-in slots when twenty scheduled or completed consultations count", async () => {
            countDocuments.mockReturnValue({ session: vi.fn().mockResolvedValue(20) });
            expect(await getAvailableSlots(specialist, dto.date, { clinique, slotType: "walk_in" })).toEqual([]);
        });
    });

    describe("completed slots remain occupied", () => {
        const specialistId = "507f1f77bcf86cd799439021";
        const patientId = "507f1f77bcf86cd799439012";
        const clinicId = "507f1f77bcf86cd799439022";
        beforeEach(() => {
            const times = ["12:00", "12:15", "12:30", "12:45", "13:00"];
            specialistFindById.mockReturnValue({ lean: vi.fn().mockResolvedValue({
                clinique_associer: clinicId,
                disponibilites: times.map(time => new Date(`2099-01-01T${time}:00`)),
                walkInDisponibilites: times.map(time => new Date(`2099-01-01T${time}:00`)),
            }) });
            const visits = [
                { time: "12:00", status: "completed" },
                { time: "12:15", status: "scheduled" },
                { time: "12:30", status: "cancelled" },
                { time: "12:45", status: "rescheduled" },
                { time: "13:00", status: "no_show" },
            ];
            find.mockImplementation(query => ({ lean: vi.fn().mockResolvedValue(
                query.patient ? [] : visits.filter(v => typeof query.status === "string"
                    ? v.status === query.status : query.status.$in.includes(v.status))
            ) }));
            patientFindOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: patientId, ownerUserId: authUser.userId }) });
            cliniqueExists.mockResolvedValue(true);
        });

        it.each(["regular", "walk_in"])("excludes completed and scheduled slots from %s availability, even without a patient filter", async slotType => {
            expect(await getAvailableSlots(specialistId, "2099-01-01", { clinique: clinicId, slotType }))
                .toEqual(["12:30", "12:45", "13:00"]);
            expect(find).toHaveBeenCalledWith({ specialist: { $eq: specialistId }, date: { $eq: "2099-01-01" }, status: { $in: ["scheduled", "completed"] } }, { time: 1, _id: 0 });
        });

        it.each(["MEDECIN", "RECEPTION"])("rejects a direct %s booking on a completed slot before saving", async role => {
            const actor = { ...authUser, role };
            const options = role === "RECEPTION" ? { session: transactionSession,
                receivingPhysicianUserId: authUser.userId, receptionOriginClinicId: clinicId, patientFromTransaction: { _id: patientId } } : {};
            await expect(createAppointment({ patient: patientId, specialist: specialistId, clinique: clinicId,
                date: "2099-01-01", time: "12:00", priority: "normal", slotType: "walk_in" }, actor, options))
                .rejects.toMatchObject({ code: "NO_AVAILABILITY" });
            expect(appointmentSave).not.toHaveBeenCalled();
            expect(bookingGuardFindOneAndUpdate).not.toHaveBeenCalled();
        });

        it("still permits another free slot for a returning patient", async () => {
            const result = await createAppointment({ patient: patientId, specialist: specialistId, clinique: clinicId,
                date: "2099-01-01", time: "12:30", priority: "normal" }, authUser);
            expect(result.time).toBe("12:30");
            expect(appointmentSave).toHaveBeenCalledOnce();
        });

        it("also refuses moving an existing appointment onto a completed slot", async () => {
            const appointment = buildAppointment({ specialist: specialistId, patient: patientId, clinique: clinicId });
            findOne.mockResolvedValueOnce(appointment).mockReturnValueOnce({ lean: vi.fn().mockResolvedValue({ status: "completed" }) });
            await expect(updateAppointmentSchedule(appointment._id, { date: "2099-01-01", time: "12:00" }, authUser))
                .rejects.toMatchObject({ code: "SPECIALIST_ALREADY_BOOKED" });
            expect(findOne).toHaveBeenLastCalledWith(expect.objectContaining({
                date: { $eq: "2099-01-01" }, time: { $eq: "12:00" }, status: { $in: ["scheduled", "completed"] },
            }));
            expect(appointment.save).not.toHaveBeenCalled();
        });
    });

    it.each([null, "507f1f77bcf86cd799439088"])("reschedules an authorized encounter without requiring patient ownership (%s)", async ownerUserId => {
        const patientId = "507f1f77bcf86cd799439012";
        const specialistId = "507f1f77bcf86cd799439021";
        const appointment = buildAppointment({ receptionBooking: true, patient: patientId, specialist: specialistId, ownerUserId: authUser.userId, priority: "normal" });
        findOne.mockResolvedValue(appointment);
        patientFindOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: patientId, ownerUserId }) });
        specialistFindById.mockReturnValue({ lean: vi.fn().mockResolvedValue({ disponibilites: [new Date("2099-01-01T12:00:00")] }) });
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });
        const result = await rescheduleAppointment(appointment._id, { date: "2099-01-01", time: "12:00" }, authUser, { session: transactionSession });
        expect(findOne).toHaveBeenCalledWith({ _id: appointment._id, ownerUserId: authUser.userId }, "+waitlistEntryIds +receptionBooking", { session: transactionSession });
        expect(result.appointment.receptionBooking).toBe(true);
        expect(result.appointment.ownerUserId).toBe(authUser.userId);
        expect(result.previousAppointment.status).toBe("rescheduled");
        expect(patientFindOne).toHaveBeenCalledTimes(1);
    });

    it("shows a patient name to the assigned IPS without giving the name to other appointment rows", async () => {
        const ips = { role: "IPS", userId: "507f1f77bcf86cd799439088" };
        const linkedSpecialist = "507f1f77bcf86cd799439021";
        const patient = "507f1f77bcf86cd799439012";
        const linked = { ...buildAppointment(), patient, specialist: linkedSpecialist, ownerUserId: ips.userId };
        const appointments = [
            linked,
            { ...linked, status: "cancelled" },
            { ...linked, specialist: "507f1f77bcf86cd799439022" },
        ];
        find.mockReturnValue({
            sort: vi.fn().mockReturnThis(),
            skip: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            lean: vi.fn().mockResolvedValue(appointments),
        });
        countDocuments.mockResolvedValue(appointments.length);
        const select = vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([
            { _id: patient, prenom: "Camille", nom: "Fictif" },
        ]) });
        patientFind.mockReturnValue({ select });
        const result = await listAppointmentsPaginated({
            authUser: ips,
            ipsSpecialistIds: new Set([linkedSpecialist]),
        });

        expect(find).toHaveBeenCalledWith({ ownerUserId: ips.userId });
        expect(patientFind).toHaveBeenCalledExactlyOnceWith({ _id: { $in: [patient] }, archivedAt: null });
        expect(select).toHaveBeenCalledWith("_id nom prenom");
        expect(result.data.map(row => row.patientName)).toEqual(["Camille Fictif", "Camille Fictif", null]);
    });

    it("returns only the current page's patient display names", async () => {
        const appointment = {
            _id: "appointment-1",
            patient: "507f1f77bcf86cd799439012",
            date: "2099-01-01",
            time: "10:00",
        };
        const appointmentQuery = {
            sort: vi.fn().mockReturnThis(),
            skip: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            lean: vi.fn().mockResolvedValue([appointment]),
        };
        find.mockReturnValue(appointmentQuery);
        countDocuments.mockResolvedValue(1);
        patientFind.mockReturnValue({
            select: vi.fn().mockReturnValue({
                lean: vi.fn().mockResolvedValue([
                    { _id: appointment.patient, prenom: "Bailey", nom: "Spenard" },
                ]),
            }),
        });

        await expect(listAppointmentsPaginated({
            page: 1,
            limit: 10,
            authUser,
        })).resolves.toMatchObject({
            data: [{ _id: "appointment-1", patientName: "Bailey Spenard" }],
        });

        expect(patientFind).toHaveBeenCalledWith({
            _id: { $in: [appointment.patient] },
        });
        expect(find).toHaveBeenCalledWith({ ownerUserId: authUser.userId });
        expect(patientFind.mock.results[0].value.select).toHaveBeenCalledWith("_id nom prenom");
        expect(appointmentQuery.sort).toHaveBeenCalledWith({ date: 1, "lateArrival.queueOrder": 1, time: 1 });
    });

    it("allows SUPERADMIN to view appointments and patient display names across owners", async () => {
        const appointment = {
            _id: "appointment-reception-1",
            patient: "507f1f77bcf86cd799439012",
            date: "2099-01-01",
            time: "10:00",
            status: "scheduled",
        };
        const appointmentQuery = {
            sort: vi.fn().mockReturnThis(),
            skip: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            lean: vi.fn().mockResolvedValue([appointment]),
        };
        find.mockReturnValue(appointmentQuery);
        countDocuments.mockResolvedValue(1);
        patientFind.mockReturnValue({
            select: vi.fn().mockReturnValue({
                lean: vi.fn().mockResolvedValue([
                    { _id: appointment.patient, prenom: "Micko", nom: "Spenard" },
                ]),
            }),
        });

        await expect(listAppointmentsPaginated({
            page: 1,
            limit: 10,
            authUser: { userId: "507f1f77bcf86cd799439098", role: "SUPERADMIN" },
        })).resolves.toMatchObject({
            data: [{ _id: appointment._id, patientName: "Micko Spenard" }],
        });

        expect(find).toHaveBeenCalledWith({});
        expect(patientFind).toHaveBeenCalledWith({
            _id: { $in: [appointment.patient] },
        });
    });

    it("exposes the specialist's configured evening slots", async () => {
        const specialistId = "507f1f77bcf86cd799439021";
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                disponibilites: [
                    new Date("2099-01-01T12:00:00"),
                    new Date("2099-01-01T18:45:00"),
                ],
            }),
        });
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });

        await expect(
            getAvailableSlots(specialistId, "2099-01-01")
        ).resolves.toEqual(["12:00", "18:45"]);
    });

    it("scopes a two-clinic specialist's slots to the selected clinic", async () => {
        const specialistId = "507f1f77bcf86cd799439021";
        const clinicA = "507f1f77bcf86cd799439022";
        const clinicB = "507f1f77bcf86cd799439023";
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                practiceLocations: [
                    {
                        clinique: clinicA,
                        disponibilites: [new Date("2099-01-01T10:00:00")],
                    },
                    {
                        clinique: clinicB,
                        disponibilites: [new Date("2099-01-01T11:00:00")],
                    },
                ],
            }),
        });
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });

        await expect(
            getAvailableSlots(specialistId, "2099-01-01", { clinique: clinicB })
        ).resolves.toEqual(["11:00"]);
    });

    it("returns only slots explicitly reserved for walk-ins", async () => {
        const specialistId = "507f1f77bcf86cd799439021";
        const clinicId = "507f1f77bcf86cd799439022";
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                practiceLocations: [{
                    clinique: clinicId,
                    disponibilites: [new Date("2099-01-01T10:00:00")],
                    walkInDisponibilites: [new Date("2099-01-01T11:00:00")],
                }],
            }),
        });
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });

        await expect(
            getAvailableSlots(specialistId, "2099-01-01", {
                clinique: clinicId,
                slotType: "walk_in",
            })
        ).resolves.toEqual(["11:00"]);
    });

    it("recommends the nearest clinic that has a free specialty appointment", async () => {
        const patientId = "507f1f77bcf86cd799439012";
        const nearbyClinicId = "507f1f77bcf86cd799439021";
        const fartherClinicId = "507f1f77bcf86cd799439022";
        const nearbySpecialistId = "507f1f77bcf86cd799439031";
        const fartherSpecialistId = "507f1f77bcf86cd799439032";

        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: patientId,
                lat: 45.5,
                long: -73.5,
            }),
        });
        const referenceClinicId = "507f1f77bcf86cd799439041";
        specialistFindOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({ clinique_associer: referenceClinicId }) });
        specialistFind.mockReturnValue({
            lean: vi.fn().mockResolvedValue([
                {
                    _id: nearbySpecialistId,
                    nom: "Proche",
                    prenom: "Sara",
                    specialite: "Cardiologue",
                    clinique_associer: nearbyClinicId,
                    disponibilites: [new Date("2099-01-02T10:00:00")],
                },
                {
                    _id: fartherSpecialistId,
                    nom: "Loin",
                    prenom: "Marc",
                    specialite: "Cardiologue",
                    clinique_associer: fartherClinicId,
                    disponibilites: [new Date("2099-01-01T09:00:00")],
                },
            ]),
        });
        cliniqueFind.mockReturnValueOnce({ lean: vi.fn().mockResolvedValue([
            { _id: referenceClinicId, nom: "Clinique demandeuse", lat: 45.5, long: -73.5 },
        ]) }).mockReturnValueOnce({
            lean: vi.fn().mockResolvedValue([
                { _id: nearbyClinicId, nom: "Clinique proche", lat: 45.51, long: -73.5 },
                { _id: fartherClinicId, nom: "Clinique loin", lat: 46.5, long: -73.5 },
            ]),
        });
        specialistFindById.mockImplementation((id) => ({
            lean: vi.fn().mockResolvedValue({
                disponibilites:
                    id === nearbySpecialistId
                        ? [new Date("2099-01-02T10:00:00")]
                        : [new Date("2099-01-01T09:00:00")],
            }),
        }));
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });

        await expect(
            findNearestAvailableAppointment(
                { patientId, specialty: "Cardiologue", originClinique: referenceClinicId },
                authUser
            )
        ).resolves.toMatchObject({
            status: "AVAILABLE",
            recommendation: {
                clinique: { _id: nearbyClinicId, nom: "Clinique proche" },
                specialist: { _id: nearbySpecialistId },
                date: "2099-01-02",
                time: "10:00",
                availableSlots: ["10:00"],
            },
        });
    });

    it("reports when no specialist is associated with the selected specialty", async () => {
        const patientId = "507f1f77bcf86cd799439012";
        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: patientId,
                lat: 45.5,
                long: -73.5,
            }),
        });
        const referenceClinicId = "507f1f77bcf86cd799439041";
        specialistFindOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({ clinique_associer: referenceClinicId }) });
        cliniqueFind.mockReturnValue({ lean: vi.fn().mockResolvedValue([
            { _id: referenceClinicId, nom: "Clinique demandeuse", lat: 45.5, long: -73.5 },
        ]) });
        specialistFind.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });

        await expect(
            findNearestAvailableAppointment(
                { patientId, specialty: "Cardiologue", originClinique: referenceClinicId },
                authUser
            )
        ).resolves.toEqual({
            recommendation: null,
            status: "NO_SPECIALISTS_FOR_SPECIALTY",
        });
    });

    it("reports when specialists exist but have no available slot", async () => {
        const patientId = "507f1f77bcf86cd799439012";
        const clinicId = "507f1f77bcf86cd799439021";
        const referenceClinicId = "507f1f77bcf86cd799439041";
        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: patientId,
                lat: 45.5,
                long: -73.5,
            }),
        });
        specialistFindOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({ clinique_associer: referenceClinicId }) });
        specialistFind.mockReturnValue({
            lean: vi.fn().mockResolvedValue([
                {
                    _id: "507f1f77bcf86cd799439031",
                    nom: "Proche",
                    prenom: "Sara",
                    specialite: "Cardiologue",
                    clinique_associer: clinicId,
                    disponibilites: [],
                },
            ]),
        });
        cliniqueFind.mockReturnValueOnce({ lean: vi.fn().mockResolvedValue([
            { _id: referenceClinicId, nom: "Clinique demandeuse", lat: 45.5, long: -73.5 },
        ]) }).mockReturnValueOnce({
            lean: vi.fn().mockResolvedValue([
                { _id: clinicId, nom: "Clinique proche", lat: 45.51, long: -73.5 },
            ]),
        });

        await expect(
            findNearestAvailableAppointment(
                { patientId, specialty: "Cardiologue", originClinique: referenceClinicId },
                authUser
            )
        ).resolves.toEqual({
            recommendation: null,
            status: "NO_AVAILABLE_SLOTS_FOR_SPECIALTY",
        });
    });

    it("creates one open coordination request when no specialist is registered", async () => {
        const patientId = "507f1f77bcf86cd799439012";
        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: patientId,
                ownerUserId: authUser.userId,
            }),
        });
        coordinationRequestFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue(null),
        });
        coordinationRequestSave.mockResolvedValue(undefined);

        await expect(
            createAppointmentCoordinationRequest(
                { patientId, specialty: "Cardiologue" },
                authUser
            )
        ).resolves.toMatchObject({ alreadyOpen: false });

        expect(coordinationRequestSave).toHaveBeenCalledWith(
            expect.objectContaining({
                w: "majority",
                j: true,
            })
        );
        expect(coordinationRequestSave.mock.instances[0]).toMatchObject(
            expect.objectContaining({
                patient: patientId,
                ownerUserId: authUser.userId,
                specialty: "Cardiologue",
                status: "open",
                requestedByUserId: authUser.userId,
            })
        );
    });

    it("reuses an open coordination request instead of creating a duplicate", async () => {
        const patientId = "507f1f77bcf86cd799439012";
        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: patientId,
                ownerUserId: authUser.userId,
            }),
        });
        coordinationRequestFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: "507f1f77bcf86cd799439041",
                patient: patientId,
                specialty: "Cardiologue",
                status: "open",
            }),
        });

        await expect(
            createAppointmentCoordinationRequest(
                { patientId, specialty: "Cardiologue" },
                authUser
            )
        ).resolves.toMatchObject({ alreadyOpen: true });

        expect(coordinationRequestSave).not.toHaveBeenCalled();
    });

    it("lists only clinics and specialists matching a manual specialty selection", async () => {
        const clinicId = "507f1f77bcf86cd799439021";
        const specialistId = "507f1f77bcf86cd799439031";
        specialistFind.mockReturnValue({
            lean: vi.fn().mockResolvedValue([
                {
                    _id: specialistId,
                    nom: "Proche",
                    prenom: "Sara",
                    specialite: "Cardiologue",
                    clinique_associer: clinicId,
                },
            ]),
        });
        cliniqueFind.mockReturnValue({
            lean: vi.fn().mockResolvedValue([
                { _id: clinicId, nom: "Clinique proche" },
            ]),
        });

        await expect(
            listManualAppointmentOptions({ specialty: "Cardiologue" })
        ).resolves.toEqual({
            cliniques: [{ _id: clinicId, nom: "Clinique proche" }],
            specialists: [
                {
                    _id: specialistId,
                    nom: "Proche",
                    prenom: "Sara",
                    specialite: "Cardiologue",
                    clinique_associer: clinicId,
                },
            ],
        });

        expect(specialistFind).toHaveBeenCalledWith({
            specialite: "Cardiologue",
            clinique_associer: { $ne: null },
        });
    });

    it("lists each practice location for a specialist who works at two clinics", async () => {
        const clinicA = "507f1f77bcf86cd799439021";
        const clinicB = "507f1f77bcf86cd799439022";
        const specialistId = "507f1f77bcf86cd799439031";
        specialistFind.mockReturnValue({
            lean: vi.fn().mockResolvedValue([{
                _id: specialistId,
                nom: "Morgan",
                prenom: "Dexter",
                specialite: "Cardiologue",
                clinique_associer: clinicA,
                practiceLocations: [
                    { clinique: clinicA, disponibilites: [] },
                    { clinique: clinicB, disponibilites: [] },
                ],
            }]),
        });
        cliniqueFind.mockReturnValue({
            lean: vi.fn().mockResolvedValue([
                { _id: clinicA, nom: "Clinique A" },
                { _id: clinicB, nom: "Clinique B" },
            ]),
        });

        await expect(
            listManualAppointmentOptions({ specialty: "Cardiologue" })
        ).resolves.toEqual({
            cliniques: [
                { _id: clinicA, nom: "Clinique A" },
                { _id: clinicB, nom: "Clinique B" },
            ],
            specialists: [
                {
                    _id: specialistId,
                    nom: "Morgan",
                    prenom: "Dexter",
                    specialite: "Cardiologue",
                    clinique_associer: clinicA,
                },
                {
                    _id: specialistId,
                    nom: "Morgan",
                    prenom: "Dexter",
                    specialite: "Cardiologue",
                    clinique_associer: clinicB,
                },
            ],
        });
    });

    it("only exposes later slots for a patient's second same-day appointment", async () => {
        const specialistId = "507f1f77bcf86cd799439021";
        const patientId = "507f1f77bcf86cd799439012";
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                disponibilites: [
                    new Date("2099-01-01T12:00:00"),
                    new Date("2099-01-01T12:15:00"),
                    new Date("2099-01-01T12:30:00"),
                    new Date("2099-01-01T12:45:00"),
                ],
            }),
        });
        find
            .mockReturnValueOnce({
                lean: vi.fn().mockResolvedValue([{ time: "12:30" }]),
            })
            .mockReturnValueOnce({ lean: vi.fn().mockResolvedValue([]) });

        await expect(
            getAvailableSlots(specialistId, "2099-01-01", {
                patient: patientId,
            })
        ).resolves.toEqual(["12:45"]);
    });

    it("returns availability in the Quebec scheduling time zone", async () => {
        const specialistId = "507f1f77bcf86cd799439021";
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                practiceLocations: [{
                    clinique: "clinic-1",
                    disponibilites: [new Date("2099-01-01T13:00:00.000Z")],
                }],
            }),
        });
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });

        await expect(
            getAvailableSlots(specialistId, "2099-01-01", {
                clinique: "clinic-1",
            })
        ).resolves.toEqual(["08:00"]);
    });

    it("reports the existing patient appointment without exposing another patient's details", async () => {
        const specialistId = "507f1f77bcf86cd799439021";
        const patientId = "507f1f77bcf86cd799439012";
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                disponibilites: [
                    new Date("2099-01-01T12:00:00"),
                    new Date("2099-01-01T12:30:00"),
                    new Date("2099-01-01T12:45:00"),
                ],
            }),
        });
        find
            .mockReturnValueOnce({ lean: vi.fn().mockResolvedValue([{ time: "12:30" }]) })
            .mockReturnValueOnce({ lean: vi.fn().mockResolvedValue([]) });

        await expect(
            getAvailableSlotSchedule(specialistId, "2099-01-01", {
                patient: patientId,
            })
        ).resolves.toEqual({
            slots: ["12:45"],
            existingAppointmentTimes: ["12:30"],
            maximumAppointmentsReached: false,
        });
    });

    it("does not expose a third same-day appointment for a patient and specialist", async () => {
        const specialistId = "507f1f77bcf86cd799439021";
        const patientId = "507f1f77bcf86cd799439012";
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                disponibilites: [new Date("2099-01-01T12:00:00")],
            }),
        });
        find
            .mockReturnValueOnce({
                lean: vi
                    .fn()
                    .mockResolvedValue([{ time: "12:00" }, { time: "12:30" }]),
            });

        await expect(
            getAvailableSlots(specialistId, "2099-01-01", {
                patient: patientId,
            })
        ).resolves.toEqual([]);
    });

    it("annule un rendez-vous", async () => {
        const appointment = buildAppointment();
        findOne.mockResolvedValue(appointment);

        const result = await cancelAppointment(appointment._id, authUser);

        expect(findOne).toHaveBeenCalledWith({
            _id: appointment._id,
            ownerUserId: authUser.userId,
        });
        expect(result.status).toBe("cancelled");
        expect(appointment.save).toHaveBeenCalledTimes(1);
        expect(bookingGuardUpdateOne).toHaveBeenCalledWith(
            expect.objectContaining({
                patient: appointment.patient,
                specialist: appointment.specialist,
                date: appointment.date,
            }),
            { $inc: { scheduledCount: -1 } },
            { session: null }
        );
    });

    it("annule toute la mutation quand le reçu d'écriture échoue", async () => {
        const appointment = buildAppointment({ patient: "patient-atomic" });
        findOne.mockResolvedValue(appointment);
        recordWriteOperationAuditEvent.mockRejectedValueOnce(
            new Error("audit unavailable")
        );

        await expect(
            cancelAppointmentWithWriteVerification(
                appointment._id,
                authUser,
                {
                    verificationId: "WRV-ATOMIC",
                    clientMutationId: "appointment-atomic-1",
                    changedFields: ["status"],
                }
            )
        ).rejects.toThrow("audit unavailable");

        expect(transactionSession.withTransaction).toHaveBeenCalledWith(
            expect.any(Function),
            expect.objectContaining({
                writeConcern: expect.objectContaining({ w: "majority" }),
            })
        );
        expect(appointment.save).toHaveBeenCalledWith(
            expect.objectContaining({ session: transactionSession })
        );
        expect(recordWriteOperationAuditEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                collectionName: "appointments",
                operation: "DELETE",
                resourceId: appointment._id,
                patientId: "patient-atomic",
                session: transactionSession,
                throwOnError: true,
            })
        );
        expect(transactionSession.endSession).toHaveBeenCalledTimes(1);
    });

    it("résout automatiquement la demande de coordination après un rendez-vous confirmé", async () => {
        const patientId = "507f1f77bcf86cd799439012";
        const specialistId = "507f1f77bcf86cd799439021";
        const clinicId = "507f1f77bcf86cd799439022";
        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({ _id: patientId, ownerUserId: authUser.userId }),
        });
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                clinique_associer: clinicId,
                specialite: "Cardiologue",
                disponibilites: [new Date("2099-01-01T12:00:00")],
            }),
        });
        cliniqueExists.mockResolvedValue(true);
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });
        coordinationRequestFindOneAndUpdate.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: "507f1f77bcf86cd799439088",
                patient: patientId,
                status: "resolved",
            }),
        });

        await createAppointmentWithWriteVerification(
            {
                patient: patientId,
                specialist: specialistId,
                clinique: clinicId,
                date: "2099-01-01",
                time: "12:00",
                priority: "normal",
            },
            authUser,
            { verificationId: "WRV-COORDINATION", changedFields: ["patient", "specialist"] }
        );

        expect(coordinationRequestFindOneAndUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                patient: patientId,
                specialty: "Cardiologue",
                status: { $in: ["open", "ready_to_schedule"] },
            }),
            expect.objectContaining({
                $set: expect.objectContaining({ status: "resolved" }),
            }),
            expect.objectContaining({ session: transactionSession })
        );
        expect(recordWriteOperationAuditEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                collectionName: "appointmentcoordinationrequests",
                operation: "UPDATE",
                resourceId: "507f1f77bcf86cd799439088",
                patientId,
                changedFields: ["resolvedAppointment", "resolvedAt", "status"],
                session: transactionSession,
            })
        );
    });

    it("marque un rendez-vous comme completed", async () => {
        const appointment = buildAppointment({ status: "scheduled" });
        findOne.mockResolvedValue(appointment);

        const result = await updateAppointmentStatus(
            appointment._id,
            "completed",
            authUser
        );

        expect(result.status).toBe("completed");
        expect(appointment.save).toHaveBeenCalledTimes(1);
        expect(bookingGuardUpdateOne).toHaveBeenCalledTimes(1);
    });

    it("refuse une absence prématurée sans toucher à la réservation ni aux priorités", async () => {
        const appointment = buildAppointment({ waitlistEntryIds: ["original-entry"] });
        findOne.mockResolvedValue(appointment);
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2099-01-01T14:59:59.999Z")); // 09:59:59 à Montréal
            await expect(updateAppointmentStatus(appointment._id, "no_show", authUser))
                .rejects.toMatchObject({ code: "NO_SHOW_TOO_EARLY" });
            expect(appointment.status).toBe("scheduled");
            expect(appointment.waitlistEntryIds).toEqual(["original-entry"]);
            expect(appointment.save).not.toHaveBeenCalled();
            expect(mongoose.startSession).not.toHaveBeenCalled();
            expect(bookingGuardUpdateOne).not.toHaveBeenCalled();
        } finally { vi.useRealTimers(); }
    });

    it.each(["15:00:00.000", "15:00:01.000"])("autorise l’absence dès le début (%s UTC)", async (utc) => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date(`2099-01-01T${utc}Z`));
            const appointment = buildAppointment({});
            findOne.mockResolvedValue(appointment);
            await updateAppointmentStatus(appointment._id, "no_show", authUser);
            expect(appointment.status).toBe("no_show");
        } finally { vi.useRealTimers(); }
    });

    it("enregistre explicitement l'absence du patient", async () => {
        const appointment = buildAppointment({ date: "2000-01-01", status: "scheduled" });
        findOne.mockResolvedValue(appointment);

        const result = await updateAppointmentStatus(
            appointment._id,
            "no_show",
            authUser
        );

        expect(result.status).toBe("no_show");
        expect(bookingGuardUpdateOne).toHaveBeenCalledTimes(1);
    });

    it("exige un motif précis pour une annulation", async () => {
        await expect(
            updateAppointmentStatus(
                "507f1f77bcf86cd799439011",
                "cancelled",
                authUser
            )
        ).rejects.toEqual({
            code: "CANCELLATION_REASON_REQUIRED",
            message: "Un motif d'annulation est requis.",
        });
    });

    it("marque les rendez-vous planifiés dépassés comme à confirmer dans la liste", async () => {
        const appointment = {
            _id: "appointment-past",
            patient: "507f1f77bcf86cd799439012",
            date: "2000-01-01",
            time: "08:00",
            status: "scheduled",
        };
        const appointmentQuery = {
            sort: vi.fn().mockReturnThis(),
            skip: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            lean: vi.fn().mockResolvedValue([appointment]),
        };
        find.mockReturnValue(appointmentQuery);
        countDocuments.mockResolvedValue(1);
        patientFind.mockReturnValue({
            select: vi.fn().mockReturnValue({
                lean: vi.fn().mockResolvedValue([]),
            }),
        });

        await expect(listAppointmentsPaginated({
            page: 1,
            limit: 10,
            status: "awaiting_confirmation",
            authUser,
        })).resolves.toMatchObject({
            data: [{
                _id: "appointment-past",
                status: "awaiting_confirmation",
                requiresConfirmation: true,
            }],
        });
        expect(countDocuments).toHaveBeenCalledWith(expect.objectContaining({
            status: "scheduled",
            $or: expect.any(Array),
        }));
    });

    it("modifie l'horaire d'un rendez-vous", async () => {
        const appointment = buildAppointment({
            patient: "507f1f77bcf86cd799439012",
            specialist: "507f1f77bcf86cd799439021",
            clinique: "507f1f77bcf86cd799439031",
            date: "2099-01-01",
            time: "10:00",
        });
        findOne.mockResolvedValueOnce(appointment).mockReturnValueOnce({
            lean: vi.fn().mockResolvedValue(null),
        });
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                practiceLocations: [{
                    clinique: "507f1f77bcf86cd799439032",
                    disponibilites: [new Date("2099-01-02T11:15:00")],
                }],
            }),
        });
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });

        const result = await updateAppointmentSchedule(
            appointment._id,
            {
                date: "2099-01-02",
                time: "11:15",
                clinique: "507f1f77bcf86cd799439032",
            },
            authUser
        );

        expect(result.date).toBe("2099-01-02");
        expect(result.time).toBe("11:15");
        expect(result.clinique).toBe("507f1f77bcf86cd799439032");
        expect(appointment.save).toHaveBeenCalledTimes(1);
        expect(bookingGuardUpdateOne).toHaveBeenCalledWith(
            expect.objectContaining({ date: "2099-01-01" }),
            { $inc: { scheduledCount: -1 } },
            { session: null }
        );
    });

    it("reports a same-patient schedule race rejected by MongoDB", async () => {
        const appointment = buildAppointment({
            patient: "507f1f77bcf86cd799439012",
            specialist: "507f1f77bcf86cd799439021",
            date: "2099-01-01",
            time: "10:00",
        });
        findOne.mockResolvedValueOnce(appointment).mockReturnValueOnce({
            lean: vi.fn().mockResolvedValue(null),
        });
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                disponibilites: [new Date("2099-01-02T11:15:00")],
            }),
        });
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });
        appointment.save.mockRejectedValueOnce({
            code: 11000,
            keyPattern: { patient: 1, date: 1, time: 1 },
        });

        await expect(
            updateAppointmentSchedule(
                appointment._id,
                { date: "2099-01-02", time: "11:15" },
                authUser
            )
        ).rejects.toEqual({
            code: "PATIENT_ALREADY_BOOKED",
            message:
                "Ce patient a déjà un rendez-vous planifié à cette date et cette heure.",
        });
    });

    it("scopes operational-admin appointment lookups by owner", async () => {
        const appointment = buildAppointment();
        findOne.mockResolvedValue(appointment);

        await cancelAppointment(appointment._id, {
            userId: authUser.userId,
            role: "ADMIN",
        });

        expect(findOne).toHaveBeenCalledWith({
            _id: appointment._id,
            ownerUserId: authUser.userId,
        });
    });

    it("rejects a specialist assigned to another clinic", async () => {
        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: "507f1f77bcf86cd799439012",
                num_assurance_maladie: "RAMQ1234567890",
                ownerUserId: authUser.userId,
            }),
        });
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                clinique_associer: "507f1f77bcf86cd799439022",
            }),
        });
        cliniqueExists.mockResolvedValue(true);

        await expect(
            createAppointment(
                {
                    patient: "507f1f77bcf86cd799439012",
                    specialist: "507f1f77bcf86cd799439021",
                    clinique: "507f1f77bcf86cd799439023",
                    date: "2099-01-01",
                    time: "10:00",
                    priority: "normal",
                },
                authUser
            )
        ).rejects.toEqual({
            code: "INVALID_INPUT",
            message:
                "Le spécialiste sélectionné n'est pas associé à cette clinique.",
        });
    });

    it("rejects an appointment for an archived patient", async () => {
        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: "507f1f77bcf86cd799439012",
                archivedAt: new Date(),
            }),
        });

        await expect(
            createAppointment(
                {
                    patient: "507f1f77bcf86cd799439012",
                    specialist: "507f1f77bcf86cd799439021",
                    date: "2099-01-01",
                    time: "10:00",
                    priority: "normal",
                },
                authUser
            )
        ).rejects.toEqual({
            code: "PATIENT_ARCHIVED",
            message: "Ce dossier patient est archivé. Aucun rendez-vous ne peut y être ajouté.",
        });
    });

    it("reports a concurrent same-patient booking rejected by MongoDB", async () => {
        const patientId = "507f1f77bcf86cd799439012";
        const specialistId = "507f1f77bcf86cd799439021";
        const clinicId = "507f1f77bcf86cd799439022";

        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: patientId,
                ownerUserId: authUser.userId,
            }),
        });
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                clinique_associer: clinicId,
                disponibilites: [new Date("2099-01-01T12:00:00")],
            }),
        });
        cliniqueExists.mockResolvedValue(true);
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });
        appointmentSave.mockRejectedValueOnce({
            code: 11000,
            keyPattern: { patient: 1, date: 1, time: 1 },
        });

        await expect(
            createAppointment(
                {
                    patient: patientId,
                    specialist: specialistId,
                    clinique: clinicId,
                    date: "2099-01-01",
                    time: "12:00",
                    priority: "normal",
                },
                authUser
            )
        ).rejects.toEqual({
            code: "PATIENT_ALREADY_BOOKED",
            message:
                "Ce patient a déjà un rendez-vous planifié à cette date et cette heure.",
        });
    });

    it("reports a concurrent same-specialist booking rejected by MongoDB", async () => {
        const patientId = "507f1f77bcf86cd799439012";
        const specialistId = "507f1f77bcf86cd799439021";
        const clinicId = "507f1f77bcf86cd799439022";

        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: patientId,
                ownerUserId: authUser.userId,
            }),
        });
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                clinique_associer: clinicId,
                disponibilites: [new Date("2099-01-01T12:00:00")],
            }),
        });
        cliniqueExists.mockResolvedValue(true);
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });
        appointmentSave.mockRejectedValueOnce({
            code: 11000,
            keyPattern: { specialist: 1, date: 1, time: 1 },
        });

        await expect(
            createAppointment(
                {
                    patient: patientId,
                    specialist: specialistId,
                    clinique: clinicId,
                    date: "2099-01-01",
                    time: "12:00",
                    priority: "normal",
                },
                authUser
            )
        ).rejects.toEqual({
            code: "SPECIALIST_ALREADY_BOOKED",
            message: "Ce créneau est déjà réservé pour ce spécialiste.",
        });
    });

    it("atomically rejects a concurrent third daily appointment", async () => {
        const patientId = "507f1f77bcf86cd799439012";
        const specialistId = "507f1f77bcf86cd799439021";
        const clinicId = "507f1f77bcf86cd799439022";

        patientFindOne.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                _id: patientId,
                num_assurance_maladie: "RAMQ1234567890",
                ownerUserId: authUser.userId,
            }),
        });
        specialistFindById.mockReturnValue({
            lean: vi.fn().mockResolvedValue({
                clinique_associer: clinicId,
                disponibilites: [
                    new Date("2099-01-01T12:00:00"),
                    new Date("2099-01-01T12:15:00"),
                ],
            }),
        });
        cliniqueExists.mockResolvedValue(true);
        find.mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });
        bookingGuardFindOneAndUpdate
            .mockResolvedValueOnce({ scheduledCount: 2 })
            .mockResolvedValueOnce(null);

        const baseDto = {
            patient: patientId,
            specialist: specialistId,
            clinique: clinicId,
            date: "2099-01-01",
            priority: "normal",
        };

        const results = await Promise.allSettled([
            createAppointment({ ...baseDto, time: "12:00" }, authUser),
            createAppointment({ ...baseDto, time: "12:15" }, authUser),
        ]);

        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        expect(results.find((result) => result.status === "rejected")?.reason).toEqual({
            code: "MAXIMUM_APPOINTMENTS_REACHED",
            message:
                "Ce patient a déjà le nombre maximal de rendez-vous avec ce spécialiste pour cette journée.",
        });
        expect(bookingGuardFindOneAndUpdate).toHaveBeenCalledTimes(2);
        expect(bookingGuardFindOneAndUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                patient: patientId,
                specialist: specialistId,
                date: "2099-01-01",
                scheduledCount: { $lt: 2 },
            }),
            expect.objectContaining({ $inc: { scheduledCount: 1 } }),
            expect.objectContaining({ upsert: true })
        );
        expect(appointmentSave).toHaveBeenCalledTimes(1);
    });
});
