import type { DeliverySlot, LanguageCode, NdrReasonCode } from "@prisma/client";

const SLOT_LABELS: Record<LanguageCode, Record<DeliverySlot, string>> = {
  EN: { MORNING: "morning", AFTERNOON: "afternoon", EVENING: "evening" },
  HI: { MORNING: "सुबह", AFTERNOON: "दोपहर", EVENING: "शाम" },
  HINGLISH: { MORNING: "morning", AFTERNOON: "afternoon", EVENING: "evening" },
  TA: { MORNING: "காலை", AFTERNOON: "மதியம்", EVENING: "மாலை" },
};

export function buildInitialOutreachMessage(
  language: LanguageCode,
  reasonCode: NdrReasonCode,
  awb: string
): string {
  const byLang: Record<LanguageCode, Record<NdrReasonCode, string>> = {
    EN: {
      CUSTOMER_NOT_REACHABLE: `Hello! We could not complete the delivery for your order (${awb}) because you were unreachable. Would you like us to arrange another delivery attempt? Please share your preferred date and slot (morning, afternoon, or evening).`,
      ADDRESS_ISSUE: `Hello! Delivery for your order (${awb}) failed due to an address issue. Please share your complete house/flat number, landmark, city, and 6-digit pincode so we can verify and update it.`,
      FUTURE_DELIVERY_REQUESTED: `Hello! As requested, we are ready to reschedule your order (${awb}). Please share your preferred date (today to 3 days ahead, excluding Sunday) and slot (morning, afternoon, or evening).`,
      COD_NOT_READY: `Hello! Delivery for your COD order (${awb}) could not be completed as cash was not ready. Would you like to switch to online prepaid payment, or schedule another attempt?`,
      CUSTOMER_REFUSED: `Hello! Our courier noted that delivery for your order (${awb}) was refused. Would you like to reconsider another delivery attempt, or confirm cancellation/return?`,
      OTHER: `Hello! We could not complete delivery for your order (${awb}). How would you like us to assist with your shipment?`,
    },
    HI: {
      CUSTOMER_NOT_REACHABLE: `नमस्ते! आपका ऑर्डर (${awb}) डिलीवर नहीं हो सका क्योंकि संपर्क नहीं हो पाया। क्या आप दोबारा डिलीवरी चाहते हैं? कृपया अपनी पसंदीदा तारीख और समय स्लॉट (सुबह, दोपहर या शाम) बताएं।`,
      ADDRESS_ISSUE: `नमस्ते! पते की समस्या के कारण आपका ऑर्डर (${awb}) डिलीवर नहीं हो सका। कृपया पूरा घर/फ्लैट नंबर, लैंडमार्क, शहर और 6-अंकों का पिनकोड साझा करें।`,
      FUTURE_DELIVERY_REQUESTED: `नमस्ते! आपके अनुरोध के अनुसार हम आपका ऑर्डर (${awb}) पुनर्निर्धारित कर सकते हैं। कृपया पसंदीदा तारीख (रविवार छोड़कर आज से 3 दिन तक) और स्लॉट (सुबह, दोपहर या शाम) बताएं।`,
      COD_NOT_READY: `नमस्ते! नकद तैयार न होने के कारण आपका COD ऑर्डर (${awb}) डिलीवर नहीं हो सका। क्या आप ऑनलाइन प्रीपेड भुगतान में बदलना चाहेंगे या दोबारा प्रयास शेड्यूल करना चाहेंगे?`,
      CUSTOMER_REFUSED: `नमस्ते! आपके ऑर्डर (${awb}) की डिलीवरी अस्वीकार की गई थी। क्या आप दोबारा डिलीवरी लेना चाहेंगे या ऑर्डर रद्द/रिटर्न की पुष्टि करना चाहेंगे?`,
      OTHER: `नमस्ते! आपका ऑर्डर (${awb}) डिलीवर नहीं हो सका। कृपया बताएं कि हम इस शिपमेंट में आपकी कैसे मदद कर सकते हैं?`,
    },
    HINGLISH: {
      CUSTOMER_NOT_REACHABLE: `Hello! Aapka order (${awb}) deliver nahi ho paya kyunki aapse contact nahi ho saka. Kya aap reattempt chahte hain? Kripya apni preferred date aur slot (morning, afternoon, ya evening) batayein.`,
      ADDRESS_ISSUE: `Hello! Address issue ke karan aapka order (${awb}) deliver nahi ho paya. Kripya apna house/flat number, landmark, city, aur 6-digit pincode share karein.`,
      FUTURE_DELIVERY_REQUESTED: `Hello! Aapki request ke hisaab se hum aapka order (${awb}) reschedule kar sakte hain. Kripya preferred date (Sunday chhodkar aaj se 3 din tak) aur slot (morning, afternoon, ya evening) batayein.`,
      COD_NOT_READY: `Hello! Cash ready na hone ke karan aapka COD order (${awb}) deliver nahi ho paya. Kya aap online prepaid payment par switch karna chahenge ya reattempt schedule karna chahenge?`,
      CUSTOMER_REFUSED: `Hello! Courier ne note kiya hai ki aapne order (${awb}) lene se mana kiya. Kya aap reattempt lena chahenge ya return (RTO) confirm karna chahenge?`,
      OTHER: `Hello! Aapka order (${awb}) deliver nahi ho paya. Kripya batayein aap is shipment ke liye kya chahte hain?`,
    },
    TA: {
      CUSTOMER_NOT_REACHABLE: `வணக்கம்! உங்களைத் தொடர்பு கொள்ள முடியாததால் உங்கள் ஆர்டர் (${awb}) டெலிவரி செய்யப்படவில்லை. மீண்டும் டெலிவரி செய்ய விரும்புகிறீர்களா? உங்கள் விருப்பமான தேதி மற்றும் நேரம் (காலை, மதியம், மாலை) பகிரவும்.`,
      ADDRESS_ISSUE: `வணக்கம்! முகவரி சிக்கல் காரணமாக உங்கள் ஆர்டர் (${awb}) டெலிவரி ஆகவில்லை. தயவுசெய்து வீடு/பிளாட் எண், அடையாளம் (landmark), நகரம் மற்றும் 6-இலக்க பின்கோடு பகிரவும்.`,
      FUTURE_DELIVERY_REQUESTED: `வணக்கம்! உங்கள் ஆர்டர் (${awb}) மறுதிட்டமிட தயாராக உள்ளது. தயவுசெய்து விருப்பமான தேதி (ஞாயிறு தவிர்த்து இன்று முதல் 3 நாட்களுக்குள்) மற்றும் நேரம் (காலை, மதியம், மாலை) தெரிவிக்கவும்.`,
      COD_NOT_READY: `வணக்கம்! பணம் தயாராக இல்லாததால் உங்கள் COD ஆர்டர் (${awb}) டெலிவரி ஆகவில்லை. ஆன்லைன் ப்ரீபெய்ட் முறைக்கு மாற்ற விரும்புகிறீர்களா அல்லது மீண்டும் முயற்சிக்கலாமா?`,
      CUSTOMER_REFUSED: `வணக்கம்! உங்கள் ஆர்டர் (${awb}) டெலிவரி மறுக்கப்பட்டதாகப் பதிவாகியுள்ளது. மீண்டும் டெலிவரி பெற விரும்புகிறீர்களா அல்லது ரத்து (RTO) செய்ய உறுதிப்படுத்தவா?`,
      OTHER: `வணக்கம்! உங்கள் ஆர்டர் (${awb}) டெலிவரி செய்யப்படவில்லை. இந்த ஆர்டருக்கு நாங்கள் எவ்வாறு உதவ வேண்டும் என்பதைத் தெரிவிக்கவும்.`,
    },
  };

  return byLang[language][reasonCode];
}

export function buildReattemptConfirmationPrompt(
  language: LanguageCode,
  dateIso: string,
  slot: DeliverySlot
): string {
  const slotLabel = SLOT_LABELS[language][slot];
  switch (language) {
    case "HI":
      return `कृपया पुष्टि करें: क्या हम ${dateIso} (${slotLabel}) के लिए आपकी डिलीवरी पुनर्निर्धारित करें?`;
    case "HINGLISH":
      return `Please confirm karein: kya hum ${dateIso} (${slotLabel}) ke liye delivery reschedule karein?`;
    case "TA":
      return `தயவுசெய்து உறுதிப்படுத்தவும்: ${dateIso} (${slotLabel}) அன்று டெலிவரியை மறுதிட்டமிடலாமா?`;
    default:
      return `Please confirm: would you like us to schedule your delivery reattempt for ${dateIso} (${slotLabel})?`;
  }
}

export function buildAddressConfirmationPrompt(
  language: LanguageCode,
  address: { line1: string; landmark: string; city: string; pincode: string }
): string {
  const formatted = `${address.line1}, near ${address.landmark}, ${address.city} - ${address.pincode}`;
  switch (language) {
    case "HI":
      return `पिनकोड ${address.pincode} सेवा योग्य है। कृपया पुष्टि करें कि क्या हम यह पता अपडेट करें: ${formatted}`;
    case "HINGLISH":
      return `Pincode ${address.pincode} serviceable hai. Please confirm karein ki hum yeh address update karein: ${formatted}`;
    case "TA":
      return `பின்கோடு ${address.pincode} சேவைக்கு உட்பட்டது. இந்த முகவரியைப் புதுப்பிக்கலாமா என உறுதிப்படுத்தவும்: ${formatted}`;
    default:
      return `Pincode ${address.pincode} is serviceable. Please confirm if we should update your delivery address to: ${formatted}`;
  }
}

export function buildPrepaidConfirmationPrompt(language: LanguageCode): string {
  switch (language) {
    case "HI":
      return "कृपया पुष्टि करें: क्या आप इस COD ऑर्डर को प्रीपेड में बदलना चाहते हैं? (हम भुगतान लिंक भेजने के लिए अनुरोध दर्ज करेंगे।)";
    case "HINGLISH":
      return "Please confirm karein: kya aap is COD order ko prepaid mein switch karna chahte hain?";
    case "TA":
      return "தயவுசெய்து உறுதிப்படுத்தவும்: இந்த COD ஆர்டரை ப்ரீபெய்ட் முறைக்கு மாற்ற விரும்புகிறீர்களா?";
    default:
      return "Please confirm: would you like to switch this COD shipment to online prepaid payment?";
  }
}

export function buildRtoConfirmationPrompt(language: LanguageCode): string {
  switch (language) {
    case "HI":
      return "कृपया अंतिम पुष्टि करें: क्या आप इस ऑर्डर को रद्द करके वापस (RTO) भेजना चाहते हैं?";
    case "HINGLISH":
      return "Please final confirm karein: kya aap is order ko cancel karke return (RTO) mark karwana chahte hain?";
    case "TA":
      return "தயவுசெய்து இறுதி உறுதிப்படுத்தவும்: இந்த ஆர்டரை ரத்து செய்து திருப்பி அனுப்ப (RTO) விரும்புகிறீர்களா?";
    default:
      return "Please confirm: do you want us to cancel delivery and mark this order for Return to Origin (RTO)?";
  }
}

export function buildOperationSuccessResponse(
  language: LanguageCode,
  action: "REATTEMPT" | "ADDRESS" | "PREPAID" | "RTO"
): string {
  const messages: Record<LanguageCode, Record<typeof action, string>> = {
    EN: {
      REATTEMPT: "Confirmed! Your delivery reattempt has been scheduled in our system.",
      ADDRESS: "Confirmed! Your updated delivery address has been saved for the next attempt.",
      PREPAID:
        "Confirmed! Your shipment has been switched to prepaid mode. Please complete payment using the link sent by our system.",
      RTO: "Confirmed! Your order has been marked for Return to Origin (RTO). Thank you for letting us know.",
    },
    HI: {
      REATTEMPT: "पुष्टि हो गई! आपकी डिलीवरी का नया प्रयास सिस्टम में शेड्यूल कर दिया गया है।",
      ADDRESS: "पुष्टि हो गई! आपका अपडेटेड पता अगले डिलीवरी प्रयास के लिए सहेज लिया गया है।",
      PREPAID:
        "पुष्टि हो गई! आपका ऑर्डर प्रीपेड मोड में बदल दिया गया है। कृपया भेजे गए भुगतान लिंक से भुगतान पूरा करें।",
      RTO: "पुष्टि हो गई! आपका ऑर्डर रिटर्न (RTO) के लिए चिह्नित कर दिया गया है। धन्यवाद।",
    },
    HINGLISH: {
      REATTEMPT: "Confirmed! Aapki delivery ka reattempt humare system mein schedule ho gaya hai.",
      ADDRESS: "Confirmed! Aapka updated address next delivery attempt ke liye save ho gaya hai.",
      PREPAID:
        "Confirmed! Aapka shipment prepaid mode mein switch ho gaya hai. Kripya system dwara bheje gaye payment link se payment complete karein.",
      RTO: "Confirmed! Aapka order Return to Origin (RTO) ke liye mark kar diya gaya hai. Dhanyavaad.",
    },
    TA: {
      REATTEMPT: "உறுதிப்படுத்தப்பட்டது! உங்கள் மறு-டெலிவரி முயற்சி எங்கள் அமைப்பில் திட்டமிடப்பட்டுள்ளது.",
      ADDRESS: "உறுதிப்படுத்தப்பட்டது! உங்கள் புதுப்பிக்கப்பட்ட முகவரி அடுத்த டெலிவரிக்குச் சேமிக்கப்பட்டது.",
      PREPAID:
        "உறுதிப்படுத்தப்பட்டது! உங்கள் ஆர்டர் ப்ரீபெய்ட் முறைக்கு மாற்றப்பட்டது. அனுப்பப்படும் கட்டண இணைப்பு மூலம் பணத்தைச் செலுத்தவும்.",
      RTO: "உறுதிப்படுத்தப்பட்டது! உங்கள் ஆர்டர் திருப்பி அனுப்புவதற்கு (RTO) குறிக்கப்பட்டுள்ளது. நன்றி.",
    },
  };

  return messages[language][action];
}

export function buildOperationUnknownResponse(language: LanguageCode): string {
  switch (language) {
    case "HI":
      return "हम आपके अनुरोध की स्थिति की जांच कर रहे हैं और शीघ्र ही पुष्टि के साथ अपडेट करेंगे।";
    case "HINGLISH":
      return "Hum aapke request ka status check kar rahe hain aur jaldi confirm update denge.";
    case "TA":
      return "உங்கள் கோரிக்கையின் நிலையை நாங்கள் சரிபார்க்கிறோம்; விரைவில் உறுதிப்படுத்தப்பட்ட தகவலை வழங்குவோம்.";
    default:
      return "We are currently verifying your request status with our delivery system and will update you shortly.";
  }
}

export function buildOperationFailedResponse(language: LanguageCode): string {
  switch (language) {
    case "HI":
      return "क्षमा करें, अभी यह अनुरोध सिस्टम में पूरा नहीं हो सका। हमारी टीम इसे देखकर आपसे संपर्क करेगी।";
    case "HINGLISH":
      return "Sorry, yeh request abhi system mein complete nahi ho saki. Humari team isse check karke aapse contact karegi.";
    case "TA":
      return "மன்னிக்கவும், இந்தக் கோரிக்கையை இப்போது அமைப்பில் முடிக்க முடியவில்லை. எங்கள் குழு இதைச் சரிபார்த்துத் தொடர்பு கொள்ளும்.";
    default:
      return "Sorry, we could not complete this update in our delivery system right now. Our operations team will review and assist you.";
  }
}

export function buildValidationErrorMessage(
  language: LanguageCode,
  detail: string
): string {
  switch (language) {
    case "HI":
      return `कृपया ध्यान दें: ${detail} कृपया सही विवरण साझा करें।`;
    case "HINGLISH":
      return `Kripya dhyan dein: ${detail} Please sahi details share karein.`;
    case "TA":
      return `தயவுசெய்து கவனிக்கவும்: ${detail} சரியான விவரங்களைப் பகிரவும்.`;
    default:
      return `Could not validate your request: ${detail} Please provide valid details.`;
  }
}

export function buildCancelledResponse(language: LanguageCode): string {
  switch (language) {
    case "HI":
      return "ठीक है, हमने यह अनुरोध रोक दिया है। अगर आप कोई अन्य विकल्प चुनना चाहते हैं तो बताएं।";
    case "HINGLISH":
      return "Theek hai, humne yeh request rok di hai. Agar aap koi aur option choose karna chahte hain toh batayein.";
    case "TA":
      return "சரி, இந்தக் கோரிக்கையை நிறுத்திவிட்டோம். வேறு விருப்பம் இருந்தால் தெரிவிக்கவும்.";
    default:
      return "Understood, we have cancelled this pending request. Please let us know how else you would like to proceed.";
  }
}

export function buildActionDisallowedResponse(language: LanguageCode): string {
  switch (language) {
    case "HI":
      return "यह विकल्प इस ऑर्डर के लिए उपलब्ध नहीं है। हमारी टीम आगे आपकी सहायता करेगी।";
    case "HINGLISH":
      return "Yeh option is order ke liye available nahi hai. Humari operations team aage aapki help karegi.";
    case "TA":
      return "இந்த ஆர்டருக்கு இந்த விருப்பம் கிடைக்கவில்லை. எங்கள் குழு உங்களுக்குத் தொடர்ந்து உதவும்.";
    default:
      return "This option is not enabled for your order. Our operations team will review and assist you shortly.";
  }
}
