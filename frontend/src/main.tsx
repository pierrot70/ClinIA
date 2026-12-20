import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { ClinicalResultSessionProvider } from "./contexts/ClinicalResultReturnContext";
import { SecurityIncidentProvider } from "./contexts/SecurityIncidentContext";
import "./index.css";
import { HomeI18nProvider } from "./contexts/HomeI18nContext";
import { AuthProvider } from "./auth/AuthContext";
import { ClinicalAnalysisNavigationProvider } from "./contexts/ClinicalAnalysisNavigationContext";
import { ReceptionClinicProvider } from "./contexts/ReceptionClinicContext";

// Keep the standalone invitation outside the clinical session providers.
const SurveyInvitation = React.lazy(() => import("./pages/SurveyInvitation"));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  window.location.pathname === "/invitation" && (import.meta.env.PROD || window.location.port === "5174")
    ? <React.Suspense fallback={null}><SurveyInvitation /></React.Suspense>
    :
    <BrowserRouter>
      <HomeI18nProvider>
        <AuthProvider>
          <ClinicalResultSessionProvider>
          <ClinicalAnalysisNavigationProvider>
            <ReceptionClinicProvider>
              <SecurityIncidentProvider>
                <App />
              </SecurityIncidentProvider>
            </ReceptionClinicProvider>
          </ClinicalAnalysisNavigationProvider>
          </ClinicalResultSessionProvider>
        </AuthProvider>
      </HomeI18nProvider>
    </BrowserRouter>
  // </React.StrictMode>
);
