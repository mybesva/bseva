import type { Lang } from "../constants";

type Dict = Record<string, string>;

// Date and time slots on the booking and reschedule screens (website and customer app).
// Non-English text needs native-speaker review.
const en: Dict = {
  "booking.slots.selectTime": "Select Time",
  "booking.slots.morning": "Morning",
  "booking.slots.afternoon": "Afternoon",
  "booking.slots.evening": "Evening",
  "booking.slots.ownTime": "Choose Your Own Time",
  "booking.slots.ownTimeHint": "For a muhurtham or any other time",
  "booking.slots.selectDateFirst": "Select a date first",
  "booking.slots.timesShowHere": "Time slots will show here",
  "booking.slots.prompt": "Select a date and time for your puja",
  "booking.slots.youSelected": "You have selected",
  "booking.slots.endsAround": "Ends around {{time}}",
  "booking.slots.available": "Available",
  "booking.slots.selected": "Selected",
  "booking.slots.unavailable": "Not available",
  "booking.slots.tooSoon": "That time is too early for this date. Please choose another time.",
};

const hi: Dict = {
  "booking.slots.selectTime": "समय चुनें",
  "booking.slots.morning": "सुबह",
  "booking.slots.afternoon": "दोपहर",
  "booking.slots.evening": "शाम",
  "booking.slots.ownTime": "अपना समय चुनें",
  "booking.slots.ownTimeHint": "मुहूर्त या किसी अन्य समय के लिए",
  "booking.slots.selectDateFirst": "पहले तारीख चुनें",
  "booking.slots.timesShowHere": "समय यहाँ दिखेंगे",
  "booking.slots.prompt": "अपनी पूजा की तारीख और समय चुनें",
  "booking.slots.youSelected": "आपने चुना है",
  "booking.slots.endsAround": "लगभग {{time}} बजे समाप्त",
  "booking.slots.available": "उपलब्ध",
  "booking.slots.selected": "चुना गया",
  "booking.slots.unavailable": "उपलब्ध नहीं",
  "booking.slots.tooSoon": "इस तारीख के लिए यह समय बहुत जल्दी है। कृपया दूसरा समय चुनें।",
};

const te: Dict = {
  "booking.slots.selectTime": "సమయం ఎంచుకోండి",
  "booking.slots.morning": "ఉదయం",
  "booking.slots.afternoon": "మధ్యాహ్నం",
  "booking.slots.evening": "సాయంత్రం",
  "booking.slots.ownTime": "మీ సొంత సమయం ఎంచుకోండి",
  "booking.slots.ownTimeHint": "ముహూర్తం లేదా వేరే సమయం కోసం",
  "booking.slots.selectDateFirst": "ముందుగా తేదీ ఎంచుకోండి",
  "booking.slots.timesShowHere": "సమయాలు ఇక్కడ కనిపిస్తాయి",
  "booking.slots.prompt": "మీ పూజ తేదీ మరియు సమయం ఎంచుకోండి",
  "booking.slots.youSelected": "మీరు ఎంచుకున్నది",
  "booking.slots.endsAround": "సుమారు {{time}}కి ముగుస్తుంది",
  "booking.slots.available": "అందుబాటులో ఉంది",
  "booking.slots.selected": "ఎంచుకున్నది",
  "booking.slots.unavailable": "అందుబాటులో లేదు",
  "booking.slots.tooSoon": "ఈ తేదీకి ఆ సమయం చాలా ముందుగా ఉంది. దయచేసి మరో సమయం ఎంచుకోండి.",
};

const mr: Dict = {
  "booking.slots.selectTime": "वेळ निवडा",
  "booking.slots.morning": "सकाळ",
  "booking.slots.afternoon": "दुपार",
  "booking.slots.evening": "संध्याकाळ",
  "booking.slots.ownTime": "तुमची स्वतःची वेळ निवडा",
  "booking.slots.ownTimeHint": "मुहूर्त किंवा इतर वेळेसाठी",
  "booking.slots.selectDateFirst": "आधी तारीख निवडा",
  "booking.slots.timesShowHere": "वेळा येथे दिसतील",
  "booking.slots.prompt": "तुमच्या पूजेची तारीख आणि वेळ निवडा",
  "booking.slots.youSelected": "तुम्ही निवडले आहे",
  "booking.slots.endsAround": "अंदाजे {{time}} वाजता समाप्त",
  "booking.slots.available": "उपलब्ध",
  "booking.slots.selected": "निवडलेले",
  "booking.slots.unavailable": "उपलब्ध नाही",
  "booking.slots.tooSoon": "या तारखेसाठी ही वेळ खूप लवकर आहे. कृपया दुसरी वेळ निवडा.",
};

const kn: Dict = {
  "booking.slots.selectTime": "ಸಮಯ ಆಯ್ಕೆಮಾಡಿ",
  "booking.slots.morning": "ಬೆಳಿಗ್ಗೆ",
  "booking.slots.afternoon": "ಮಧ್ಯಾಹ್ನ",
  "booking.slots.evening": "ಸಂಜೆ",
  "booking.slots.ownTime": "ನಿಮ್ಮದೇ ಸಮಯ ಆಯ್ಕೆಮಾಡಿ",
  "booking.slots.ownTimeHint": "ಮುಹೂರ್ತ ಅಥವಾ ಬೇರೆ ಸಮಯಕ್ಕಾಗಿ",
  "booking.slots.selectDateFirst": "ಮೊದಲು ದಿನಾಂಕ ಆಯ್ಕೆಮಾಡಿ",
  "booking.slots.timesShowHere": "ಸಮಯಗಳು ಇಲ್ಲಿ ಕಾಣಿಸುತ್ತವೆ",
  "booking.slots.prompt": "ನಿಮ್ಮ ಪೂಜೆಯ ದಿನಾಂಕ ಮತ್ತು ಸಮಯ ಆಯ್ಕೆಮಾಡಿ",
  "booking.slots.youSelected": "ನೀವು ಆಯ್ಕೆ ಮಾಡಿದ್ದು",
  "booking.slots.endsAround": "ಸುಮಾರು {{time}}ಕ್ಕೆ ಮುಗಿಯುತ್ತದೆ",
  "booking.slots.available": "ಲಭ್ಯವಿದೆ",
  "booking.slots.selected": "ಆಯ್ಕೆಯಾಗಿದೆ",
  "booking.slots.unavailable": "ಲಭ್ಯವಿಲ್ಲ",
  "booking.slots.tooSoon": "ಈ ದಿನಾಂಕಕ್ಕೆ ಆ ಸಮಯ ತುಂಬಾ ಬೇಗವಾಗಿದೆ. ದಯವಿಟ್ಟು ಬೇರೆ ಸಮಯ ಆಯ್ಕೆಮಾಡಿ.",
};

const ta: Dict = {
  "booking.slots.selectTime": "நேரத்தைத் தேர்வுசெய்க",
  "booking.slots.morning": "காலை",
  "booking.slots.afternoon": "மதியம்",
  "booking.slots.evening": "மாலை",
  "booking.slots.ownTime": "உங்கள் சொந்த நேரத்தைத் தேர்வுசெய்க",
  "booking.slots.ownTimeHint": "முகூர்த்தம் அல்லது வேறு நேரத்திற்கு",
  "booking.slots.selectDateFirst": "முதலில் தேதியைத் தேர்வுசெய்க",
  "booking.slots.timesShowHere": "நேரங்கள் இங்கே தோன்றும்",
  "booking.slots.prompt": "உங்கள் பூஜைக்கான தேதி மற்றும் நேரத்தைத் தேர்வுசெய்க",
  "booking.slots.youSelected": "நீங்கள் தேர்வுசெய்தது",
  "booking.slots.endsAround": "சுமார் {{time}} மணிக்கு முடியும்",
  "booking.slots.available": "கிடைக்கும்",
  "booking.slots.selected": "தேர்வானது",
  "booking.slots.unavailable": "கிடைக்காது",
  "booking.slots.tooSoon": "இந்தத் தேதிக்கு அந்த நேரம் மிக விரைவானது. வேறு நேரத்தைத் தேர்வுசெய்க.",
};

const ml: Dict = {
  "booking.slots.selectTime": "സമയം തിരഞ്ഞെടുക്കുക",
  "booking.slots.morning": "രാവിലെ",
  "booking.slots.afternoon": "ഉച്ചയ്ക്ക്",
  "booking.slots.evening": "വൈകുന്നേരം",
  "booking.slots.ownTime": "നിങ്ങളുടെ സ്വന്തം സമയം തിരഞ്ഞെടുക്കുക",
  "booking.slots.ownTimeHint": "മുഹൂർത്തത്തിനോ മറ്റൊരു സമയത്തിനോ",
  "booking.slots.selectDateFirst": "ആദ്യം തീയതി തിരഞ്ഞെടുക്കുക",
  "booking.slots.timesShowHere": "സമയങ്ങൾ ഇവിടെ കാണിക്കും",
  "booking.slots.prompt": "നിങ്ങളുടെ പൂജയുടെ തീയതിയും സമയവും തിരഞ്ഞെടുക്കുക",
  "booking.slots.youSelected": "നിങ്ങൾ തിരഞ്ഞെടുത്തത്",
  "booking.slots.endsAround": "ഏകദേശം {{time}}ന് അവസാനിക്കും",
  "booking.slots.available": "ലഭ്യമാണ്",
  "booking.slots.selected": "തിരഞ്ഞെടുത്തു",
  "booking.slots.unavailable": "ലഭ്യമല്ല",
  "booking.slots.tooSoon": "ഈ തീയതിക്ക് ആ സമയം വളരെ നേരത്തെയാണ്. ദയവായി മറ്റൊരു സമയം തിരഞ്ഞെടുക്കുക.",
};

export const bookingSlotsLocales: Record<Lang, Dict> = { en, hi, te, mr, kn, ta, ml };
