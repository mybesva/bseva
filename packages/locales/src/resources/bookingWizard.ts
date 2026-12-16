import type { Lang } from "../constants";

type Dict = Record<string, string>;

// Customer app booking wizard: exact notice period, singular/plural pujari counts, add-on price wording,
// saved-address and service-area guidance, and the "continue your booking?" prompt.
// Plural keys follow translate(): key_one / key_other picked by {{count}}. Non-English text needs native-speaker review.
const en: Dict = {
  "booking.leadHours_one": "This puja must be booked at least {{count}} hour in advance.",
  "booking.leadHours_other": "This puja must be booked at least {{count}} hours in advance.",
  "booking.pujarisIncluded_one": "{{count}} pujari included in this package",
  "booking.pujarisIncluded_other": "{{count}} pujaris included in this package",
  "booking.addonAddsToTotal": "{{amount}} will be added to your total.",
  "booking.addAlankaramQ": "Add Alankaram to your booking?",
  "booking.paymentBlockedArea":
    "Payment is unavailable: this puja is not offered at the selected address. Go back to choose another address, or see the options at the top of this page.",
  "booking.seeOptions": "See Options",
  "booking.savedAddressNoPin":
    "This saved address has no map pin, so we cannot check that a pujari can reach it. Edit the address to set the pin on the map, or choose or add another address.",
  "booking.draftTitle": "Continue your booking?",
  "booking.draftBody": "You started booking this puja earlier ({{date}}, {{time}}). Continue where you left off, or start a new booking.",
  "booking.draftStartOver": "Start Over",
};

const hi: Dict = {
  "booking.leadHours_one": "यह पूजा कम से कम {{count}} घंटा पहले बुक करनी होगी।",
  "booking.leadHours_other": "यह पूजा कम से कम {{count}} घंटे पहले बुक करनी होगी।",
  "booking.pujarisIncluded_one": "इस पैकेज में {{count}} पुजारी शामिल है",
  "booking.pujarisIncluded_other": "इस पैकेज में {{count}} पुजारी शामिल हैं",
  "booking.addonAddsToTotal": "{{amount}} आपकी कुल राशि में जोड़ा जाएगा।",
  "booking.addAlankaramQ": "बुकिंग में अलंकारम् जोड़ें?",
  "booking.paymentBlockedArea":
    "भुगतान उपलब्ध नहीं है: यह पूजा चुने गए पते पर उपलब्ध नहीं है। दूसरा पता चुनने के लिए वापस जाएँ, या इस पेज के ऊपर दिए विकल्प देखें।",
  "booking.seeOptions": "विकल्प देखें",
  "booking.savedAddressNoPin":
    "इस सहेजे गए पते में मानचित्र पिन नहीं है, इसलिए हम जाँच नहीं सकते कि पुजारी वहाँ पहुँच सकते हैं। मानचित्र पर पिन लगाने के लिए पता संपादित करें, या कोई दूसरा पता चुनें या जोड़ें।",
  "booking.draftTitle": "अपनी बुकिंग जारी रखें?",
  "booking.draftBody": "आपने पहले इस पूजा की बुकिंग शुरू की थी ({{date}}, {{time}})। जहाँ छोड़ा था वहीं से जारी रखें, या नई बुकिंग शुरू करें।",
  "booking.draftStartOver": "नए सिरे से शुरू करें",
};

const te: Dict = {
  "booking.leadHours_one": "ఈ పూజను కనీసం {{count}} గంట ముందు బుక్ చేయాలి.",
  "booking.leadHours_other": "ఈ పూజను కనీసం {{count}} గంటల ముందు బుక్ చేయాలి.",
  "booking.pujarisIncluded_one": "ఈ ప్యాకేజీలో {{count}} పూజారి ఉన్నారు",
  "booking.pujarisIncluded_other": "ఈ ప్యాకేజీలో {{count}} పూజారులు ఉన్నారు",
  "booking.addonAddsToTotal": "{{amount}} మీ మొత్తానికి జోడించబడుతుంది.",
  "booking.addAlankaramQ": "బుకింగ్‌కు అలంకారం జోడించాలా?",
  "booking.paymentBlockedArea":
    "చెల్లింపు అందుబాటులో లేదు: ఎంచుకున్న చిరునామాలో ఈ పూజ అందుబాటులో లేదు. వేరే చిరునామా ఎంచుకోవడానికి వెనక్కి వెళ్లండి, లేదా ఈ పేజీ పైన ఉన్న ఎంపికలు చూడండి.",
  "booking.seeOptions": "ఎంపికలు చూడండి",
  "booking.savedAddressNoPin":
    "ఈ సేవ్ చేసిన చిరునామాకు మ్యాప్ పిన్ లేదు, కాబట్టి పూజారి అక్కడికి రాగలరో లేదో మేము తనిఖీ చేయలేము. మ్యాప్‌పై పిన్ పెట్టడానికి చిరునామాను సవరించండి, లేదా వేరే చిరునామాను ఎంచుకోండి లేదా జోడించండి.",
  "booking.draftTitle": "మీ బుకింగ్ కొనసాగించాలా?",
  "booking.draftBody": "మీరు ఇంతకు ముందు ఈ పూజ బుకింగ్ ప్రారంభించారు ({{date}}, {{time}}). ఆపిన చోటు నుండి కొనసాగించండి, లేదా కొత్త బుకింగ్ ప్రారంభించండి.",
  "booking.draftStartOver": "మళ్లీ మొదలుపెట్టండి",
};

const mr: Dict = {
  "booking.leadHours_one": "ही पूजा किमान {{count}} तास आधी बुक करावी.",
  "booking.leadHours_other": "ही पूजा किमान {{count}} तास आधी बुक करावी.",
  "booking.pujarisIncluded_one": "या पॅकेजमध्ये {{count}} पुजारी समाविष्ट आहे",
  "booking.pujarisIncluded_other": "या पॅकेजमध्ये {{count}} पुजारी समाविष्ट आहेत",
  "booking.addonAddsToTotal": "{{amount}} तुमच्या एकूण रकमेत जोडले जाईल.",
  "booking.addAlankaramQ": "बुकिंगमध्ये अलंकारम् जोडायचे?",
  "booking.paymentBlockedArea":
    "पेमेंट उपलब्ध नाही: ही पूजा निवडलेल्या पत्त्यावर उपलब्ध नाही. दुसरा पत्ता निवडण्यासाठी मागे जा, किंवा या पानाच्या वरील पर्याय पहा.",
  "booking.seeOptions": "पर्याय पहा",
  "booking.savedAddressNoPin":
    "या जतन केलेल्या पत्त्यावर नकाशा पिन नाही, त्यामुळे पुजारी तिथे पोहोचू शकतात का हे आम्ही तपासू शकत नाही. नकाशावर पिन लावण्यासाठी पत्ता संपादित करा, किंवा दुसरा पत्ता निवडा किंवा जोडा.",
  "booking.draftTitle": "तुमचे बुकिंग सुरू ठेवायचे?",
  "booking.draftBody": "तुम्ही यापूर्वी या पूजेचे बुकिंग सुरू केले होते ({{date}}, {{time}}). जिथे थांबलात तिथून पुढे सुरू ठेवा, किंवा नवीन बुकिंग सुरू करा.",
  "booking.draftStartOver": "पुन्हा सुरू करा",
};

const kn: Dict = {
  "booking.leadHours_one": "ಈ ಪೂಜೆಯನ್ನು ಕನಿಷ್ಠ {{count}} ಗಂಟೆ ಮುಂಚಿತವಾಗಿ ಬುಕ್ ಮಾಡಬೇಕು.",
  "booking.leadHours_other": "ಈ ಪೂಜೆಯನ್ನು ಕನಿಷ್ಠ {{count}} ಗಂಟೆ ಮುಂಚಿತವಾಗಿ ಬುಕ್ ಮಾಡಬೇಕು.",
  "booking.pujarisIncluded_one": "ಈ ಪ್ಯಾಕೇಜ್‌ನಲ್ಲಿ {{count}} ಪೂಜಾರಿ ಸೇರಿದ್ದಾರೆ",
  "booking.pujarisIncluded_other": "ಈ ಪ್ಯಾಕೇಜ್‌ನಲ್ಲಿ {{count}} ಪೂಜಾರಿಗಳು ಸೇರಿದ್ದಾರೆ",
  "booking.addonAddsToTotal": "{{amount}} ನಿಮ್ಮ ಒಟ್ಟು ಮೊತ್ತಕ್ಕೆ ಸೇರಿಸಲಾಗುತ್ತದೆ.",
  "booking.addAlankaramQ": "ಬುಕಿಂಗ್‌ಗೆ ಅಲಂಕಾರಂ ಸೇರಿಸಬೇಕೇ?",
  "booking.paymentBlockedArea":
    "ಪಾವತಿ ಲಭ್ಯವಿಲ್ಲ: ಆಯ್ಕೆ ಮಾಡಿದ ವಿಳಾಸದಲ್ಲಿ ಈ ಪೂಜೆ ಲಭ್ಯವಿಲ್ಲ. ಬೇರೆ ವಿಳಾಸ ಆಯ್ಕೆ ಮಾಡಲು ಹಿಂದೆ ಹೋಗಿ, ಅಥವಾ ಈ ಪುಟದ ಮೇಲಿನ ಆಯ್ಕೆಗಳನ್ನು ನೋಡಿ.",
  "booking.seeOptions": "ಆಯ್ಕೆಗಳನ್ನು ನೋಡಿ",
  "booking.savedAddressNoPin":
    "ಈ ಉಳಿಸಿದ ವಿಳಾಸಕ್ಕೆ ನಕ್ಷೆ ಪಿನ್ ಇಲ್ಲ, ಆದ್ದರಿಂದ ಪೂಜಾರಿ ಅಲ್ಲಿಗೆ ತಲುಪಬಹುದೇ ಎಂದು ನಾವು ಪರಿಶೀಲಿಸಲು ಸಾಧ್ಯವಿಲ್ಲ. ನಕ್ಷೆಯಲ್ಲಿ ಪಿನ್ ಇರಿಸಲು ವಿಳಾಸವನ್ನು ಸಂಪಾದಿಸಿ, ಅಥವಾ ಬೇರೆ ವಿಳಾಸವನ್ನು ಆಯ್ಕೆಮಾಡಿ ಅಥವಾ ಸೇರಿಸಿ.",
  "booking.draftTitle": "ನಿಮ್ಮ ಬುಕಿಂಗ್ ಮುಂದುವರಿಸಬೇಕೇ?",
  "booking.draftBody": "ನೀವು ಹಿಂದೆ ಈ ಪೂಜೆಯ ಬುಕಿಂಗ್ ಪ್ರಾರಂಭಿಸಿದ್ದೀರಿ ({{date}}, {{time}}). ನಿಲ್ಲಿಸಿದ ಸ್ಥಳದಿಂದ ಮುಂದುವರಿಸಿ, ಅಥವಾ ಹೊಸ ಬುಕಿಂಗ್ ಪ್ರಾರಂಭಿಸಿ.",
  "booking.draftStartOver": "ಮತ್ತೆ ಪ್ರಾರಂಭಿಸಿ",
};

const ta: Dict = {
  "booking.leadHours_one": "இந்த பூஜையை குறைந்தது {{count}} மணி நேரத்திற்கு முன் முன்பதிவு செய்ய வேண்டும்.",
  "booking.leadHours_other": "இந்த பூஜையை குறைந்தது {{count}} மணி நேரத்திற்கு முன் முன்பதிவு செய்ய வேண்டும்.",
  "booking.pujarisIncluded_one": "இந்தத் தொகுப்பில் {{count}} பூசாரி சேர்க்கப்பட்டுள்ளார்",
  "booking.pujarisIncluded_other": "இந்தத் தொகுப்பில் {{count}} பூசாரிகள் சேர்க்கப்பட்டுள்ளனர்",
  "booking.addonAddsToTotal": "{{amount}} உங்கள் மொத்தத் தொகையில் சேர்க்கப்படும்.",
  "booking.addAlankaramQ": "முன்பதிவில் அலங்காரம் சேர்க்கவா?",
  "booking.paymentBlockedArea":
    "பணம் செலுத்த இயலாது: தேர்ந்தெடுத்த முகவரியில் இந்த பூஜை கிடைக்கவில்லை. வேறு முகவரியைத் தேர்வுசெய்ய பின்செல்லவும், அல்லது இந்தப் பக்கத்தின் மேலே உள்ள விருப்பங்களைப் பார்க்கவும்.",
  "booking.seeOptions": "விருப்பங்களைப் பார்க்கவும்",
  "booking.savedAddressNoPin":
    "இந்தச் சேமித்த முகவரியில் வரைபடப் பின் இல்லை, எனவே பூசாரி அங்கு வர முடியுமா என்று சரிபார்க்க இயலாது. வரைபடத்தில் பின்னை வைக்க முகவரியைத் திருத்தவும், அல்லது வேறு முகவரியைத் தேர்வுசெய்யவும் அல்லது சேர்க்கவும்.",
  "booking.draftTitle": "உங்கள் முன்பதிவைத் தொடரவா?",
  "booking.draftBody": "நீங்கள் முன்பு இந்த பூஜைக்கான முன்பதிவைத் தொடங்கினீர்கள் ({{date}}, {{time}}). விட்ட இடத்திலிருந்து தொடரவும், அல்லது புதிய முன்பதிவைத் தொடங்கவும்.",
  "booking.draftStartOver": "மீண்டும் தொடங்கு",
};

const ml: Dict = {
  "booking.leadHours_one": "ഈ പൂജ കുറഞ്ഞത് {{count}} മണിക്കൂർ മുമ്പ് ബുക്ക് ചെയ്യണം.",
  "booking.leadHours_other": "ഈ പൂജ കുറഞ്ഞത് {{count}} മണിക്കൂർ മുമ്പ് ബുക്ക് ചെയ്യണം.",
  "booking.pujarisIncluded_one": "ഈ പാക്കേജിൽ {{count}} പൂജാരി ഉൾപ്പെടുന്നു",
  "booking.pujarisIncluded_other": "ഈ പാക്കേജിൽ {{count}} പൂജാരിമാർ ഉൾപ്പെടുന്നു",
  "booking.addonAddsToTotal": "{{amount}} നിങ്ങളുടെ ആകെ തുകയിൽ ചേർക്കും.",
  "booking.addAlankaramQ": "ബുക്കിംഗിൽ അലങ്കാരം ചേർക്കണോ?",
  "booking.paymentBlockedArea":
    "പേയ്‌മെന്റ് ലഭ്യമല്ല: തിരഞ്ഞെടുത്ത വിലാസത്തിൽ ഈ പൂജ ലഭ്യമല്ല. മറ്റൊരു വിലാസം തിരഞ്ഞെടുക്കാൻ പിന്നോട്ട് പോകുക, അല്ലെങ്കിൽ ഈ പേജിന്റെ മുകളിലെ ഓപ്ഷനുകൾ കാണുക.",
  "booking.seeOptions": "ഓപ്ഷനുകൾ കാണുക",
  "booking.savedAddressNoPin":
    "ഈ സേവ് ചെയ്ത വിലാസത്തിൽ മാപ്പ് പിൻ ഇല്ല, അതിനാൽ പൂജാരിക്ക് അവിടെ എത്താനാകുമോ എന്ന് പരിശോധിക്കാൻ കഴിയില്ല. മാപ്പിൽ പിൻ സജ്ജമാക്കാൻ വിലാസം എഡിറ്റ് ചെയ്യുക, അല്ലെങ്കിൽ മറ്റൊരു വിലാസം തിരഞ്ഞെടുക്കുക അല്ലെങ്കിൽ ചേർക്കുക.",
  "booking.draftTitle": "നിങ്ങളുടെ ബുക്കിംഗ് തുടരണോ?",
  "booking.draftBody": "നിങ്ങൾ മുമ്പ് ഈ പൂജയുടെ ബുക്കിംഗ് ആരംഭിച്ചിരുന്നു ({{date}}, {{time}}). നിർത്തിയിടത്തുനിന്ന് തുടരുക, അല്ലെങ്കിൽ പുതിയ ബുക്കിംഗ് ആരംഭിക്കുക.",
  "booking.draftStartOver": "വീണ്ടും ആരംഭിക്കുക",
};

export const bookingWizardLocales: Record<Lang, Dict> = { en, hi, te, mr, kn, ta, ml };
