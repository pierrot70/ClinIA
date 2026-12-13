import type { ApiResponse } from "../types/api";
import { withSecurityIncidentGuard } from "./securityIncidentGuard";
import { API_URL } from "./config";
import { authFetch } from "./authService";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface Appointment {
    lateArrival?: {
        originalTime: string;
        arrivedAt: string;
        state: "queued" | "standby" | "decision" | "received";
    };
    _id: string;
    patient?: string;
    patientName?: string | null;
    patientInsuranceNumber?: string;
    specialist: string;
    clinique?: string | null;
    date: string;
    time: string;
    reason?: string;
    priority?: "normal" | "urgent";
    status: AppointmentStatus;
    cancellationReason?: "patient" | "clinic_emergency";
    requiresConfirmation?: boolean;
    createdAt: string;
}

export type AppointmentStatus =
    | "scheduled"
    | "awaiting_confirmation"
    | "cancelled"
    | "completed"
    | "no_show"
    | "rescheduled";

export type AppointmentSortDirection = "asc" | "desc";

export interface PaginatedAppointments {
    data: Appointment[];
    meta: {
        page: number;
        limit: number;
        total: number;
        totalPages: number;
        source: "real" | "mock" | "degraded";
        model: string;
    };
}

export interface CreateAppointmentPayload {
    patient: string;
    specialist: string;
    clinique?: string;
    date: string; // YYYY-MM-DD
    time: string; // HH:mm
    reason?: string;
    priority: "normal" | "urgent";
}

export interface AvailableSlotSchedule {
    slots: string[];
    existingAppointmentTimes: string[];
    maximumAppointmentsReached: boolean;
}

export interface RescheduleRecommendation {
    date: string;
    time: string;
    clinique: string;
    availableSlots: string[];
}

export interface AppointmentRecommendation {
    clinique: {
        _id: string;
        nom: string;
        distanceKm: number;
    };
    specialist: {
        _id: string;
        nom: string;
        prenom: string;
        specialite?: string;
    };
    date: string;
    time: string;
    availableSlots: string[];
    existingAppointmentTimes: string[];
}

export interface ReferringClinic {
    _id: string;
    nom: string;
}

export type AppointmentRecommendationStatus =
    | "AVAILABLE"
    | "NO_SPECIALISTS_FOR_SPECIALTY"
    | "NO_AVAILABLE_SLOTS_FOR_SPECIALTY";

export type AppointmentRecommendationResponse =
    ApiResponse<AppointmentRecommendation | null> & {
        meta?: {
            recommendationStatus?: AppointmentRecommendationStatus;
        };
    };

export interface ManualAppointmentOptions {
    cliniques: Array<{ _id: string; nom: string }>;
    specialists: Array<{
        _id: string;
        nom: string;
        prenom: string;
        clinique_associer: string;
        specialite: string;
    }>;
}

export interface AppointmentCoordinationRequestResult {
    request: {
        _id: string;
        patient: string;
        specialty: string;
        status: "open" | "resolved" | "cancelled";
        createdAt?: string;
    };
    alreadyOpen: boolean;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

async function safeJson(response: Response): Promise<any> {
    try {
        return await response.json();
    } catch {
        return {
            error: {
                code: "INTERNAL_ERROR",
                message: "Réponse serveur invalide.",
                retryable: true,
            },
        };
    }
}

/* ------------------------------------------------------------------ */
/* GET appointments (pagination backend)                               */
/* ------------------------------------------------------------------ */

export async function fetchAppointmentsPaginated(
    params: {
        page: number;
        limit: number;
        specialist?: string;
        clinique?: string;
        status?: AppointmentStatus;
        patientInsuranceNumber?: string;
        todayOnly?: boolean;
        sortDirection?: AppointmentSortDirection;
    }
): Promise<ApiResponse<PaginatedAppointments>> {
    const query = new URLSearchParams();

    query.set("page", String(params.page));
    query.set("limit", String(params.limit));

    if (params.specialist) {
        query.set("specialist", params.specialist);
    }
    if (params.clinique) {
        query.set("clinique", params.clinique);
    }
    if (params.status) {
        query.set("status", params.status);
    }
    if (params.patientInsuranceNumber) {
        query.set(
            "patientInsuranceNumber",
            params.patientInsuranceNumber
        );
    }
    if (params.todayOnly) query.set("todayOnly", "true");
    if (params.sortDirection) {
        query.set("sortDirection", params.sortDirection);
    }

    return withSecurityIncidentGuard(
        (async () => {
            try {
                const response = await authFetch(
                    `${API_URL}/api/appointments?${query.toString()}`
                );
                return (await safeJson(response)) as ApiResponse<PaginatedAppointments>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible de récupérer les rendez-vous.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

/* ------------------------------------------------------------------ */
/* CREATE appointment                                                  */
/* ------------------------------------------------------------------ */

export async function createAppointment(
    payload: CreateAppointmentPayload
): Promise<ApiResponse<Appointment>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const response = await authFetch(`${API_URL}/api/appointments`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload),
                });
                return (await safeJson(response)) as ApiResponse<Appointment>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible de créer le rendez-vous.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

/* ------------------------------------------------------------------ */
/* FETCH available slots                                               */
/* ------------------------------------------------------------------ */

export async function fetchAvailableSlots(
    specialist: string,
    date: string,
    patient?: string,
    clinique?: string,
    excludeAppointmentId?: string
): Promise<ApiResponse<AvailableSlotSchedule>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const query = new URLSearchParams({ specialist, date });
                if (patient) {
                    query.set("patient", patient);
                }
                if (clinique) {
                    query.set("clinique", clinique);
                }
                if (excludeAppointmentId) {
                    query.set("excludeAppointmentId", excludeAppointmentId);
                }
                const response = await authFetch(
                    `${API_URL}/api/appointments/slots?${query.toString()}`
                );
                return (await safeJson(response)) as ApiResponse<AvailableSlotSchedule>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible de récupérer les créneaux.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

export async function fetchRescheduleRecommendation(
    appointmentId: string
): Promise<ApiResponse<RescheduleRecommendation | null>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const response = await authFetch(
                    `${API_URL}/api/appointments/reschedule-recommendation?appointmentId=${encodeURIComponent(appointmentId)}`
                );
                return (await safeJson(response)) as ApiResponse<
                    RescheduleRecommendation | null
                >;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible de rechercher le prochain créneau disponible.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

/* ------------------------------------------------------------------ */
/* FETCH nearest available appointment recommendation                  */
/* ------------------------------------------------------------------ */

export async function fetchAppointmentRecommendation(
    patient: string,
    specialty: string,
    originClinique: string
): Promise<AppointmentRecommendationResponse> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const query = new URLSearchParams({ patient, specialty, originClinique });
                const response = await authFetch(
                    `${API_URL}/api/appointments/recommendation?${query.toString()}`
                );
                return (await safeJson(response)) as AppointmentRecommendationResponse;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible de proposer un rendez-vous.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

export async function fetchReferringClinics(): Promise<ApiResponse<ReferringClinic[]>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const response = await authFetch(`${API_URL}/api/appointments/referring-clinics`);
                return (await safeJson(response)) as ApiResponse<ReferringClinic[]>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible de charger les cliniques de référence.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

export async function fetchManualAppointmentOptions(
    specialty: string
): Promise<ApiResponse<ManualAppointmentOptions>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const query = new URLSearchParams({ specialty });
                const response = await authFetch(
                    `${API_URL}/api/appointments/manual-options?${query.toString()}`
                );
                return (await safeJson(response)) as ApiResponse<ManualAppointmentOptions>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message:
                            "Impossible de récupérer les options d'attribution manuelle.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

export async function createAppointmentCoordinationRequest(
    patient: string,
    specialty: string
): Promise<ApiResponse<AppointmentCoordinationRequestResult>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const response = await authFetch(
                    `${API_URL}/api/appointments/coordination-requests`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ patient, specialty }),
                    }
                );
                return (await safeJson(response)) as ApiResponse<AppointmentCoordinationRequestResult>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible d'enregistrer la demande de coordination.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

/* ------------------------------------------------------------------ */
/* Cancel appointment                                                  */
/* ------------------------------------------------------------------ */

export async function cancelAppointment(
    id: string
): Promise<ApiResponse<Appointment>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const response = await authFetch(
                    `${API_URL}/api/appointments/${id}`,
                    { method: "DELETE" }
                );
                return (await safeJson(response)) as ApiResponse<Appointment>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible d’annuler le rendez-vous.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

/* ------------------------------------------------------------------ */
/* Update appointment status                                           */
/* ------------------------------------------------------------------ */

export async function recordLateArrival(id: string, action: "arrive" | "receive"): Promise<ApiResponse<Appointment>> {
    return withSecurityIncidentGuard((async (): Promise<ApiResponse<Appointment>> => {
        try {
            const response = await authFetch(`${API_URL}/api/appointments/${id}/late-arrival`, {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
            });
            return (await safeJson(response)) as ApiResponse<Appointment>;
        } catch {
            return { error: { code: "INTERNAL_ERROR", message: "Arrivée non enregistrée.", retryable: true } };
        }
    })());
}

export async function updateAppointmentStatus(
    id: string,
    status: Exclude<AppointmentStatus, "awaiting_confirmation" | "rescheduled">,
    cancellationReason?: "patient" | "clinic_emergency"
): Promise<ApiResponse<Appointment>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const response = await authFetch(
                    `${API_URL}/api/appointments/${id}/status`,
                    {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ status, cancellationReason }),
                    }
                );
                return (await safeJson(response)) as ApiResponse<Appointment>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible de mettre à jour le statut.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

export async function rescheduleAppointment(
    id: string,
    payload: { date: string; time: string; clinique?: string }
): Promise<ApiResponse<Appointment>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const response = await authFetch(
                    `${API_URL}/api/appointments/${id}/reschedule`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(payload),
                    }
                );
                return (await safeJson(response)) as ApiResponse<Appointment>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message: "Impossible de reporter le rendez-vous.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}

export async function requestSpecialistAvailability(id: string): Promise<ApiResponse<{ id: string; status: string }>> {
    return withSecurityIncidentGuard((async () => {
        try {
            const response = await authFetch(`${API_URL}/api/appointments/${id}/availability-request`, { method: "POST" });
            return (await safeJson(response)) as ApiResponse<{ id: string; status: string }>;
        } catch {
            return { error: { code: "INTERNAL_ERROR", message: "Impossible d'aviser la gestion clinique.", retryable: true } };
        }
    })());
}

export type SpecialistAvailabilityRequest = { id: string; specialist: string; clinique: string; createdAt: string };
export async function fetchSpecialistAvailabilityRequests(): Promise<ApiResponse<SpecialistAvailabilityRequest[]>> {
    return withSecurityIncidentGuard((async () => {
        try {
            return (await safeJson(await authFetch(`${API_URL}/api/appointments/availability-requests`))) as ApiResponse<SpecialistAvailabilityRequest[]>;
        } catch {
            return { error: { code: "INTERNAL_ERROR", message: "Impossible de charger les demandes de disponibilités.", retryable: true } };
        }
    })());
}
export async function resolveSpecialistAvailabilityRequest(id: string): Promise<ApiResponse<{ id: string; status: string }>> {
    return withSecurityIncidentGuard(
        (async () =>
            (await safeJson(
                await authFetch(
                    `${API_URL}/api/appointments/availability-requests/${id}/resolve`,
                    { method: "PATCH" }
                )
            )) as ApiResponse<{ id: string; status: string }>)()
    );
}

/* ------------------------------------------------------------------ */
/* Update appointment schedule                                         */
/* ------------------------------------------------------------------ */

export async function updateAppointmentSchedule(
    id: string,
    payload: { date: string; time: string; clinique?: string }
): Promise<ApiResponse<Appointment>> {
    return withSecurityIncidentGuard(
        (async () => {
            try {
                const response = await authFetch(
                    `${API_URL}/api/appointments/${id}/schedule`,
                    {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(payload),
                    }
                );
                return (await safeJson(response)) as ApiResponse<Appointment>;
            } catch {
                return {
                    error: {
                        code: "INTERNAL_ERROR",
                        message:
                            "Impossible de modifier l’horaire du rendez-vous.",
                        retryable: true,
                    },
                };
            }
        })()
    );
}
