import { FRENCH_SURVEY as fr } from "./uiLabels.fr";

const en: typeof fr = {
    thanks: "Thank you for taking part!",
    saved: "Your answers have been recorded. You can close this page.",
    sending: "Submitting…",
    uncertain: "We could not confirm the submission. Your answers may already have been recorded. Please check before trying again.",
    next: "Next",
    submit: "Submit my answers",
    back: "Back",
    review: "Review your answers",
    email: "Which email address should we use for future ClinIA surveys?",
    invalid: "Please enter a valid email address.",
    missing: "Please answer all three questions before continuing.",
    info: "Your answers will be recorded in Google Forms. Please do not include any patient information.",
    infoTest: "Test only. Please use fictional information. Your answers will be sent to Google Forms.",
    questions: [
        { title: "When do you consider a patient late?",
          choices: ["As soon as the appointment time has passed", "After 5 minutes", "After 10 minutes", "After 15 minutes or more", "When the doctor is ready to see them", "It depends on the circumstances"] },
        { title: "Who decides whether a late patient will be seen?",
          choices: ["The doctor", "The receptionist", "The doctor and the receptionist together", "The clinic follows an established procedure", "It depends on the circumstances"] },
        { title: "How does the front desk let the doctor know a patient has arrived late? (Select all that apply.)",
          choices: ["Through the electronic medical record (EMR)", "By internal messaging", "By phone or intercom", "In person", "The doctor notices without being told", "Another way"] },
        { title: "Would you like to receive occasional short surveys to help improve ClinIA? (Optional)",
          choices: ["Yes, gladly", "No, thank you"] },
    ],
};

// Both staging copies share entry IDs and option order. Google expects localized values.
export const names = ["entry.224640029", "entry.2147329539", "entry.1707720202", "entry.1641102779"];

export const surveyText = { fr, en };
