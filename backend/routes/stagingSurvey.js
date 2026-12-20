// Form Responses 1 = FR, Form Responses 2 = EN. Read only the three answers.
const workbook = "1qNdd-qeCW_yh2sefYOYPsK75rkvHxU-hr6rN5jLVSTc";
const ranges = ["'Form Responses 1'!B1:D", "'Form Responses 2'!B1:D"];
export const choices = [
    [["Dès que l’heure du rendez-vous est dépassée", "As soon as the appointment time has passed"], ["Après 5 minutes", "After 5 minutes"], ["Après 10 minutes", "After 10 minutes"], ["Après 15 minutes ou plus", "After 15 minutes or more"], ["Lorsque le médecin est prêt à le recevoir", "When the doctor is ready to see them"], ["Cela dépend des circonstances", "It depends on the circumstances"]],
    [["Le médecin", "The doctor"], ["La réceptionniste", "The receptionist"], ["Le médecin et la réceptionniste conjointement", "The doctor and the receptionist together"], ["Une procédure préétablie s’applique", "The clinic follows an established procedure"], ["Cela dépend des circonstances", "It depends on the circumstances"]],
    [["Par le dossier médical électronique (DME)", "Through the electronic medical record (EMR)"], ["Par messagerie interne", "By internal messaging"], ["Par téléphone ou interphone", "By phone or intercom"], ["Verbalement, en personne", "In person"], ["Le médecin le constate lui-même", "The doctor notices without being told"], ["Autre moyen", "Another way"]]
];

// Option order follows Consultation. Some individual choices contain commas.
function selected(text, options, language, multiple) {
    const result = new Set();
    let rest = text;
    while (rest) {
        const index = options.findIndex(pair => rest === pair[language] ||
            (multiple && rest.startsWith(pair[language] + ", ")));
        if (index < 0 || result.has(index)) throw Error("Invalid staging choice");
        result.add(index);
        rest = rest.slice(options[index][language].length + 2);
    }
    if (!result.size) throw Error("Incomplete staging answer");
    return result;
}

export function aggregateStaging(sheets) {
    if (sheets?.length !== 2) throw Error("Missing staging sheet");
    const empty = () => ({ total: 0, counts: choices.map(group => group.map(() => 0)) });
    const all = empty();
    const byLanguage = [];
    for (const [language, sheet] of sheets.entries()) {
        const [headers, ...rows] = sheet.values;
        if (!headers?.[0]?.startsWith(language ? "1. When do" : "1. À partir") ||
            !headers[1]?.startsWith("2.") || !headers[2]?.startsWith("3.")) throw Error("Invalid staging headers");
        let total = 0;
        for (const row of rows) {
            if (!row.length) continue;
            choices.forEach((group, question) => {
                for (const index of selected(row[question], group, language, question === 2)) {
                    all.counts[question][index]++;
                }
            });
            total++;
        }
        byLanguage.push(total);
        all.total += total;
    }
    // All submissions on these two staging copies are trials.
    return { all, live: empty(), byLanguage };
}

export async function readStaging(client) {
    const params = new URLSearchParams();
    for (const range of ranges) params.append("ranges", range);
    const { data } = await client.request({
        url: "https://sheets.googleapis.com/v4/spreadsheets/" + workbook + "/values:batchGet?" + params,
        timeout: 10000, retry: false,
    });
    return aggregateStaging(data.valueRanges);
}
