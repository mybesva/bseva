import type { Lang } from "../constants";

type Dict = Record<string, string>;

// Bookings whose time is over: "Expired" requests for pujaris (same words as web.status.expired) and the
// customer's "Date passed" state. Non-English text needs native-speaker review.
const en: Dict = {
  "status.expired": "Expired",
  "status.date_passed": "Date passed",
  "booking.datePassedNote": "The puja date has passed. Our team will contact you about this booking.",
};

const hi: Dict = {
  "status.expired": "समय समाप्त",
  "status.date_passed": "तिथि बीत गई",
  "booking.datePassedNote": "पूजा की तिथि बीत चुकी है। इस बुकिंग के बारे में हमारी टीम आपसे संपर्क करेगी।",
};

const te: Dict = {
  "status.expired": "గడువు ముగిసింది",
  "status.date_passed": "తేదీ దాటిపోయింది",
  "booking.datePassedNote": "పూజ తేదీ దాటిపోయింది. ఈ బుకింగ్ గురించి మా బృందం మిమ్మల్ని సంప్రదిస్తుంది.",
};

const mr: Dict = {
  "status.expired": "मुदत संपली",
  "status.date_passed": "तारीख उलटून गेली",
  "booking.datePassedNote": "पूजेची तारीख उलटून गेली आहे. या बुकिंगबद्दल आमची टीम तुमच्याशी संपर्क साधेल.",
};

const kn: Dict = {
  "status.expired": "ಅವಧಿ ಮುಗಿದಿದೆ",
  "status.date_passed": "ದಿನಾಂಕ ಕಳೆದಿದೆ",
  "booking.datePassedNote": "ಪೂಜೆಯ ದಿನಾಂಕ ಕಳೆದಿದೆ. ಈ ಬುಕಿಂಗ್ ಬಗ್ಗೆ ನಮ್ಮ ತಂಡ ನಿಮ್ಮನ್ನು ಸಂಪರ್ಕಿಸುತ್ತದೆ.",
};

const ta: Dict = {
  "status.expired": "காலாவதியானது",
  "status.date_passed": "தேதி கடந்துவிட்டது",
  "booking.datePassedNote": "பூஜை தேதி கடந்துவிட்டது. இந்த முன்பதிவு குறித்து எங்கள் குழு உங்களைத் தொடர்புகொள்ளும்.",
};

const ml: Dict = {
  "status.expired": "കാലഹരണപ്പെട്ടു",
  "status.date_passed": "തീയതി കഴിഞ്ഞു",
  "booking.datePassedNote": "പൂജയുടെ തീയതി കഴിഞ്ഞു. ഈ ബുക്കിംഗിനെക്കുറിച്ച് ഞങ്ങളുടെ ടീം നിങ്ങളെ ബന്ധപ്പെടും.",
};

export const bookingLifecycleLocales: Record<Lang, Dict> = { en, hi, te, mr, kn, ta, ml };
