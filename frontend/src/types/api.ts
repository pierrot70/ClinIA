// src/types/api.ts

/* ------------------------------------------------------------------ */
/* Codes d’erreur STABLES (contrat frontend IMMUTABLE)                 */
/* ------------------------------------------------------------------ */

export type ApiErrorCode =
    | "AI_UNAVAILABLE"        // OpenAI down / timeout / modèle cassé
    | "AI_DEGRADED"           // IA OK mais fallback/mock utilisé
    | "PERSISTENCE_FAILED"    // Mongo indisponible
    | "FORBIDDEN"
    | "TRANSFER_EXTENSION_UNAVAILABLE"
    | "TRANSFER_CLINIC_REQUIRED"
    | "TRANSFER_ALREADY_PENDING"
    | "TRANSFER_RECIPIENT_UNAVAILABLE"
    | "CARE_ACCESS_ALREADY_ACTIVE"
    | "INVALID_INPUT"         // Payload invalide
    | "POTENTIAL_DUPLICATE"   // Homonyme detecte avant creation patient
    | "PATIENT_ARCHIVED"      // Dossier retiré des opérations actives
    | "RECEIVING_PHYSICIAN_UNAVAILABLE" // Médecin sans compte ClinIA actif
    | "RECEPTION_REPLAN_REQUIRED"
    | "WALK_IN_ALREADY_BOOKED"
    | "CALLBACK_IN_PROGRESS"
    | "SECURITY_INCIDENT_BLOCKING" // Acknowledgment explicite obligatoire
    | "TOKEN_REVOKED"         // Session invalidée par le backend
    | "ACCOUNT_TEMPORARILY_RESTRICTED" // Restriction temporaire sur routes sensibles
    | "PASSWORD_RESET_REQUIRED" // Un vrai reset de mot de passe est imposé
    | "PASSWORD_CHANGE_REQUIRED" // Un mot de passe temporaire doit être remplacé
    | "NETWORK_ERROR"
    | "SESSION_EXPIRED"
    | "CLINICAL_ACCESS_REQUIRED"
    | "REFERENCE_CLINIC_REQUIRED"
    | "APPOINTMENT_RECOMMENDATION_REFRESHED"
    | "UNAPPROVED_CLINICAL_PROFILE_CONTENT"
    | "WAITLIST_CONSENT_REQUIRED"
    | "WAITLIST_SEARCH_CHANGED"
    | "WAITLIST_CLINIC_LIMIT"
    | "WAITLIST_ENTRY_CHANGED"
    | "WAITLIST_ALREADY_ENROLLED"
    | "WAITLIST_CONTACT_IN_USE"
    | "RECEPTION_LOOKUP_REQUIRED"
    | "PATIENT_ALREADY_EXISTS"
    | "MAXIMUM_APPOINTMENTS_REACHED"
    | "INTERNAL_ERROR";       // Bug serveur inattendu

/* ------------------------------------------------------------------ */
/* Erreur normalisée                                                   */
/* ------------------------------------------------------------------ */

export interface ApiError {
    /** Code machine stable (jamais modifié) */
    code: ApiErrorCode;

    /** Message destiné à l’utilisateur final */
    message: string;

    /** Peut-on réessayer automatiquement ? */
    retryable: boolean;

    /** Action de remediation demandee par le backend (optionnelle) */
    action?: string;
}

export interface SecurityIncidentBlockingData {
    required: boolean;
    incident: {
        id: string;
        type: string;
        reason: string;
        phase: string;
        timestamp: string;
        context: Record<string, unknown>;
        matches: Array<Record<string, unknown>>;
        sanitizationPreview?: {
            diagnosis?: string;
            symptoms?: string[];
            medical_history?: string[];
            current_medications?: string[];
        };
    };
    acknowledgment: {
        requiredAction: string;
        method: "POST";
        endpoint: string;
    };
    userMessage: string;
}

export interface WriteVerificationMeta {
    status: "CONFIRMED" | "UNAVAILABLE";
    verificationId: string | null;
    clientMutationId?: string | null;
}

/* ------------------------------------------------------------------ */
/* Succès normalisé                                                    */
/* ------------------------------------------------------------------ */

export interface ApiSuccess<T> {
    /** Données métier garanties */
    data: T;

    /** Métadonnées de traçabilité */
    meta: {
        /** Source réelle de la réponse */
        source: "real" | "mock" | "degraded";

        /** Modèle utilisé (ou "mock"/"unknown") */
        model: string;

        /** Reçu de sauvegarde clinique, lorsque l'écriture est confirmée. */
        writeVerification?: WriteVerificationMeta;
    };
}

/* ------------------------------------------------------------------ */
/* Échec normalisé                                                     */
/* ------------------------------------------------------------------ */

export interface ApiFailure {
    error: ApiError;
    blocking?: SecurityIncidentBlockingData;
}

/* ------------------------------------------------------------------ */
/* Réponse API unique (CONTRAT IMMUTABLE)                              */
/* ------------------------------------------------------------------ */

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;
