import mongoose from "mongoose";

// A scheduling day is a civil date, not an instant in the server's timezone.
export function assertSchedulingDate(date) {
    if (typeof date === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) {
        const day = new Date(date + "T00:00:00Z");
        if (Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date) return;
    }
    throw { code: "INVALID_INPUT", message: "Date invalide. Format attendu : AAAA-MM-JJ." };
}

// Internal callers may pass a real ObjectId, HTTP callers must supply a string.
export function isSchedulingId(value) {
    return value instanceof mongoose.Types.ObjectId ||
        (typeof value === "string" && /^[a-f0-9]{24}$/i.test(value));
}
