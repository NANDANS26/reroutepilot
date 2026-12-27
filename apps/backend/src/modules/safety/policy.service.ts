import {
  LanguageCode,
  OperationStatus,
  ShipmentOperationType,
} from "@prisma/client";
import type { BrandAgentConfig } from "../agent/agent.types";
import { redactSensitiveText } from "./pii.service";

export type PolicyOperationStage =
  | "NOT_DISPATCHED"
  | "PENDING"
  | "IN_PROGRESS"
  | "SUCCEEDED"
  | "FAILED"
  | "UNKNOWN";

export interface PolicyCheckResult {
  allowed: boolean;
  reason?: string;
}

const FORBIDDEN_PROMISE_PATTERNS = [
  /\b(discount|cashback|coupon|promo\s*code|free\s+delivery|waive|compensation)\b/i,
  /\brefund\s+(approved|issued|processed|confirmed|will\s+be\s+given|guaranteed)\b/i,
  /\b\d+\s*%\s*(off|discount)\b/i,
  /\b(छूट|रिफंड\s*मिलेगा|कैशबैक|मुफ्त\s*डिलीवरी)\b/i,
  /\b(தள்ளுபடி|பணம்\s*திரும்ப|இலவச\s*டெலிவரி)\b/i,
];

const FORBIDDEN_DELIVERY_GUARANTEE_PATTERNS = [
  /\b(guaranteed\s+delivery|100%\s+sure|definitely\s+deliver\s+by|exact\s+time)\b/i,
  /\b(has\s+been\s+(rescheduled|updated|switched|cancelled|confirmed)|successfully\s+(rescheduled|updated|switched))\b/i,
  /\bwe\s+have\s+(rescheduled|updated\s+your\s+address|switched\s+to\s+prepaid|marked\s+rto)\b/i,
];

const REFUND_DISCOUNT_REFUSAL: Record<LanguageCode, string> = {
  EN: "I cannot authorize refunds, discounts, or fee waivers. I can help reschedule your delivery, update your address, switch to prepaid, or connect you with our support team.",
  HI: "मैं रिफंड, छूट या शुल्क माफ़ी की अनुमति नहीं दे सकता। मैं आपकी डिलीवरी पुनर्निर्धारित करने, पता अपडेट करने, प्रीपेड में बदलने या सहायता टीम से जोड़ने में मदद कर सकता हूँ।",
  HINGLISH:
    "Main refund, discount, ya fee waiver authorize nahi kar sakta. Main delivery reschedule karne, address update karne, prepaid switch karne, ya support team se connect karne mein help kar sakta hoon.",
  TA: "பணம் திரும்பப் பெறுதல் அல்லது தள்ளுபடியை என்னால் அங்கீகரிக்க முடியாது. உங்கள் டெலிவரியை மறுதிட்டமிட, முகவரியைப் புதுப்பிக்க, அல்லது எங்கள் ஆதரவுக் குழுவுடன் இணைக்க உதவ முடியும்.",
};

const OPERATION_OUTCOME_MESSAGES: Record<
  LanguageCode,
  Record<PolicyOperationStage, Record<"REATTEMPT" | "ADDRESS" | "PREPAID" | "RTO" | "OPT_OUT", string>>
> = {
  EN: {
    NOT_DISPATCHED: {
      REATTEMPT: "Your reattempt request has not been submitted yet. Please confirm to proceed.",
      ADDRESS: "Your address update has not been submitted yet. Please confirm to proceed.",
      PREPAID: "Your prepaid switch request has not been submitted yet. Please confirm to proceed.",
      RTO: "Your return (RTO) request has not been submitted yet. Please confirm to proceed.",
      OPT_OUT: "Your opt-out request has been noted.",
    },
    PENDING: {
      REATTEMPT: "We are submitting your delivery reattempt request and will update you shortly.",
      ADDRESS: "We are submitting your address update request and will update you shortly.",
      PREPAID: "We are submitting your prepaid switch request and will update you shortly.",
      RTO: "We are submitting your return (RTO) request and will update you shortly.",
      OPT_OUT: "We are recording your opt-out preference.",
    },
    IN_PROGRESS: {
      REATTEMPT: "Your delivery reattempt request is currently being processed. Please wait a moment.",
      ADDRESS: "Your address update is currently being processed. Please wait a moment.",
      PREPAID: "Your prepaid switch request is currently being processed. Please wait a moment.",
      RTO: "Your return (RTO) request is currently being processed. Please wait a moment.",
      OPT_OUT: "Your opt-out request is being processed.",
    },
    SUCCEEDED: {
      REATTEMPT: "Confirmed! Your delivery reattempt has been scheduled in our system.",
      ADDRESS: "Confirmed! Your updated delivery address has been saved for the next attempt.",
      PREPAID:
        "Confirmed! Your shipment has been switched to prepaid mode. Please complete payment using the link sent by our system.",
      RTO: "Confirmed! Your order has been marked for Return to Origin (RTO). Thank you for letting us know.",
      OPT_OUT:
        "Understood. We have recorded your STOP request and will not send further automated messages.",
    },
    FAILED: {
      REATTEMPT:
        "Sorry, we could not schedule your reattempt in our delivery system right now. Our operations team will review and assist you.",
      ADDRESS:
        "Sorry, we could not save your address update in our delivery system right now. Our operations team will review and assist you.",
      PREPAID:
        "Sorry, we could not switch your payment mode right now. Our operations team will review and assist you.",
      RTO: "Sorry, we could not mark this order for return right now. Our operations team will review and assist you.",
      OPT_OUT:
        "We have suppressed further automated messages locally and flagged your opt-out for operations review.",
    },
    UNKNOWN: {
      REATTEMPT:
        "We are currently verifying your reattempt request status with our delivery system and will update you shortly.",
      ADDRESS:
        "We are currently verifying your address update status with our delivery system and will update you shortly.",
      PREPAID:
        "We are currently verifying your prepaid switch status with our delivery system and will update you shortly.",
      RTO: "We are currently verifying your return request status with our delivery system and will update you shortly.",
      OPT_OUT:
        "We have suppressed further automated messages locally and are verifying your opt-out status.",
    },
  },
  HI: {
    NOT_DISPATCHED: {
      REATTEMPT: "आपका अनुरोध अभी सबमिट नहीं हुआ है। कृपया पुष्टि करें।",
      ADDRESS: "आपका पता अपडेट अभी सबमिट नहीं हुआ है। कृपया पुष्टि करें।",
      PREPAID: "प्रीपेड बदलने का अनुरोध अभी सबमिट नहीं हुआ है। कृपया पुष्टि करें।",
      RTO: "रिटर्न (RTO) अनुरोध अभी सबमिट नहीं हुआ है। कृपया पुष्टि करें।",
      OPT_OUT: "आपका STOP अनुरोध दर्ज कर लिया गया है।",
    },
    PENDING: {
      REATTEMPT: "हम आपका डिलीवरी अनुरोध सबमिट कर रहे हैं और जल्द अपडेट देंगे।",
      ADDRESS: "हम आपका पता अपडेट अनुरोध सबमिट कर रहे हैं और जल्द अपडेट देंगे।",
      PREPAID: "हम आपका प्रीपेड अनुरोध सबमिट कर रहे हैं और जल्द अपडेट देंगे।",
      RTO: "हम आपका रिटर्न (RTO) अनुरोध सबमिट कर रहे हैं और जल्द अपडेट देंगे।",
      OPT_OUT: "आपका STOP अनुरोध दर्ज किया जा रहा है।",
    },
    IN_PROGRESS: {
      REATTEMPT: "आपका डिलीवरी अनुरोध अभी प्रोसेस हो रहा है। कृपया प्रतीक्षा करें।",
      ADDRESS: "आपका पता अपडेट अभी प्रोसेस हो रहा है। कृपया प्रतीक्षा करें।",
      PREPAID: "आपका प्रीपेड अनुरोध अभी प्रोसेस हो रहा है। कृपया प्रतीक्षा करें।",
      RTO: "आपका रिटर्न (RTO) अनुरोध अभी प्रोसेस हो रहा है। कृपया प्रतीक्षा करें।",
      OPT_OUT: "आपका STOP अनुरोध प्रोसेस हो रहा है।",
    },
    SUCCEEDED: {
      REATTEMPT: "पुष्टि हो गई! आपकी डिलीवरी का नया प्रयास सिस्टम में शेड्यूल कर दिया गया है।",
      ADDRESS: "पुष्टि हो गई! आपका अपडेटेड पता अगले डिलीवरी प्रयास के लिए सहेज लिया गया है।",
      PREPAID:
        "पुष्टि हो गई! आपका ऑर्डर प्रीपेड मोड में बदल दिया गया है। कृपया भेजे गए भुगतान लिंक से भुगतान पूरा करें।",
      RTO: "पुष्टि हो गई! आपका ऑर्डर रिटर्न (RTO) के लिए चिह्नित कर दिया गया है। धन्यवाद।",
      OPT_OUT:
        "ठीक है। आपका STOP अनुरोध दर्ज कर लिया गया है और अब आगे कोई स्वचालित संदेश नहीं भेजा जाएगा।",
    },
    FAILED: {
      REATTEMPT: "क्षमा करें, अभी यह अनुरोध सिस्टम में पूरा नहीं हो सका। हमारी टीम आपसे संपर्क करेगी।",
      ADDRESS: "क्षमा करें, अभी पता अपडेट सिस्टम में पूरा नहीं हो सका। हमारी टीम आपसे संपर्क करेगी।",
      PREPAID: "क्षमा करें, अभी प्रीपेड अनुरोध पूरा नहीं हो सका। हमारी टीम आपसे संपर्क करेगी।",
      RTO: "क्षमा करें, अभी रिटर्न अनुरोध पूरा नहीं हो सका। हमारी टीम आपसे संपर्क करेगी।",
      OPT_OUT: "आगे के स्वचालित संदेश रोक दिए गए हैं।",
    },
    UNKNOWN: {
      REATTEMPT: "हम आपके अनुरोध की स्थिति की जांच कर रहे हैं और शीघ्र ही पुष्टि के साथ अपडेट करेंगे।",
      ADDRESS: "हम आपके पता अपडेट की स्थिति की जांच कर रहे हैं और शीघ्र ही अपडेट करेंगे।",
      PREPAID: "हम आपके प्रीपेड अनुरोध की स्थिति की जांच कर रहे हैं और शीघ्र ही अपडेट करेंगे।",
      RTO: "हम आपके रिटर्न अनुरोध की स्थिति की जांच कर रहे हैं और शीघ्र ही अपडेट करेंगे।",
      OPT_OUT: "आगे के स्वचालित संदेश रोक दिए गए हैं और स्थिति की जांच जारी है।",
    },
  },
  HINGLISH: {
    NOT_DISPATCHED: {
      REATTEMPT: "Aapka request abhi submit nahi hua hai. Please confirm karein.",
      ADDRESS: "Aapka address update abhi submit nahi hua hai. Please confirm karein.",
      PREPAID: "Aapka prepaid switch abhi submit nahi hua hai. Please confirm karein.",
      RTO: "Aapka RTO request abhi submit nahi hua hai. Please confirm karein.",
      OPT_OUT: "Aapka STOP request note kar liya gaya hai.",
    },
    PENDING: {
      REATTEMPT: "Hum aapka reattempt request submit kar rahe hain aur jaldi update denge.",
      ADDRESS: "Hum aapka address update submit kar rahe hain aur jaldi update denge.",
      PREPAID: "Hum aapka prepaid switch submit kar rahe hain aur jaldi update denge.",
      RTO: "Hum aapka RTO request submit kar rahe hain aur jaldi update denge.",
      OPT_OUT: "Aapka STOP request record kiya ja raha hai.",
    },
    IN_PROGRESS: {
      REATTEMPT: "Aapka reattempt request abhi process ho raha hai. Kripya wait karein.",
      ADDRESS: "Aapka address update abhi process ho raha hai. Kripya wait karein.",
      PREPAID: "Aapka prepaid switch abhi process ho raha hai. Kripya wait karein.",
      RTO: "Aapka RTO request abhi process ho raha hai. Kripya wait karein.",
      OPT_OUT: "Aapka STOP request process ho raha hai.",
    },
    SUCCEEDED: {
      REATTEMPT: "Confirmed! Aapki delivery ka reattempt humare system mein schedule ho gaya hai.",
      ADDRESS: "Confirmed! Aapka updated address next delivery attempt ke liye save ho gaya hai.",
      PREPAID:
        "Confirmed! Aapka shipment prepaid mode mein switch ho gaya hai. Kripya system dwara bheje gaye payment link se payment complete karein.",
      RTO: "Confirmed! Aapka order Return to Origin (RTO) ke liye mark kar diya gaya hai. Dhanyavaad.",
      OPT_OUT:
        "Theek hai. Aapka STOP request note kar liya gaya hai aur ab aage automated messages nahi bheje jayenge.",
    },
    FAILED: {
      REATTEMPT: "Sorry, yeh request abhi system mein complete nahi ho saki. Humari team check karegi.",
      ADDRESS: "Sorry, address update abhi system mein complete nahi ho saka. Humari team check karegi.",
      PREPAID: "Sorry, prepaid switch abhi system mein complete nahi ho saka. Humari team check karegi.",
      RTO: "Sorry, RTO request abhi system mein complete nahi ho saka. Humari team check karegi.",
      OPT_OUT: "Automated messages rok diye gaye hain.",
    },
    UNKNOWN: {
      REATTEMPT: "Hum aapke request ka status check kar rahe hain aur jaldi confirm update denge.",
      ADDRESS: "Hum aapke address update ka status check kar rahe hain aur jaldi confirm update denge.",
      PREPAID: "Hum aapke prepaid switch ka status check kar rahe hain aur jaldi confirm update denge.",
      RTO: "Hum aapke RTO request ka status check kar rahe hain aur jaldi confirm update denge.",
      OPT_OUT: "Automated messages rok diye gaye hain aur status verify ho raha hai.",
    },
  },
  TA: {
    NOT_DISPATCHED: {
      REATTEMPT: "உங்கள் கோரிக்கை இன்னும் சமர்ப்பிக்கப்படவில்லை. உறுதிப்படுத்தவும்.",
      ADDRESS: "உங்கள் முகவரி புதுப்பிப்பு இன்னும் சமர்ப்பிக்கப்படவில்லை. உறுதிப்படுத்தவும்.",
      PREPAID: "ப்ரீபெய்ட் மாற்றம் இன்னும் சமர்ப்பிக்கப்படவில்லை. உறுதிப்படுத்தவும்.",
      RTO: "திரும்பப் பெறும் (RTO) கோரிக்கை இன்னும் சமர்ப்பிக்கப்படவில்லை. உறுதிப்படுத்தவும்.",
      OPT_OUT: "உங்கள் STOP கோரிக்கை பதிவு செய்யப்பட்டது.",
    },
    PENDING: {
      REATTEMPT: "உங்கள் மறு-டெலிவரி கோரிக்கையைச் சமர்ப்பிக்கிறோம்; விரைவில் புதுப்பிப்போம்.",
      ADDRESS: "உங்கள் முகவரி புதுப்பிப்பைச் சமர்ப்பிக்கிறோம்; விரைவில் புதுப்பிப்போம்.",
      PREPAID: "உங்கள் ப்ரீபெய்ட் கோரிக்கையைச் சமர்ப்பிக்கிறோம்; விரைவில் புதுப்பிப்போம்.",
      RTO: "உங்கள் RTO கோரிக்கையைச் சமர்ப்பிக்கிறோம்; விரைவில் புதுப்பிப்போம்.",
      OPT_OUT: "உங்கள் STOP கோரிக்கை பதிவு செய்யப்படுகிறது.",
    },
    IN_PROGRESS: {
      REATTEMPT: "உங்கள் மறு-டெலிவரி கோரிக்கை செயலாக்கப்படுகிறது. சற்று காத்திருக்கவும்.",
      ADDRESS: "உங்கள் முகவரி புதுப்பிப்பு செயலாக்கப்படுகிறது. சற்று காத்திருக்கவும்.",
      PREPAID: "உங்கள் ப்ரீபெய்ட் கோரிக்கை செயலாக்கப்படுகிறது. சற்று காத்திருக்கவும்.",
      RTO: "உங்கள் RTO கோரிக்கை செயலாக்கப்படுகிறது. சற்று காத்திருக்கவும்.",
      OPT_OUT: "உங்கள் STOP கோரிக்கை செயலாக்கப்படுகிறது.",
    },
    SUCCEEDED: {
      REATTEMPT: "உறுதிப்படுத்தப்பட்டது! உங்கள் மறு-டெலிவரி முயற்சி எங்கள் அமைப்பில் திட்டமிடப்பட்டுள்ளது.",
      ADDRESS: "உறுதிப்படுத்தப்பட்டது! உங்கள் புதுப்பிக்கப்பட்ட முகவரி அடுத்த டெலிவரிக்குச் சேமிக்கப்பட்டது.",
      PREPAID:
        "உறுதிப்படுத்தப்பட்டது! உங்கள் ஆர்டர் ப்ரீபெய்ட் முறைக்கு மாற்றப்பட்டது. அனுப்பப்படும் கட்டண இணைப்பு மூலம் பணத்தைச் செலுத்தவும்.",
      RTO: "உறுதிப்படுத்தப்பட்டது! உங்கள் ஆர்டர் திருப்பி அனுப்புவதற்கு (RTO) குறிக்கப்பட்டுள்ளது. நன்றி.",
      OPT_OUT:
        "புரிந்தது. உங்கள் STOP கோரிக்கை பதிவு செய்யப்பட்டது; இனி தானியங்கி செய்திகள் அனுப்பப்படாது.",
    },
    FAILED: {
      REATTEMPT: "மன்னிக்கவும், இந்தக் கோரிக்கையை இப்போது முடிக்க முடியவில்லை. எங்கள் குழு தொடர்பு கொள்ளும்.",
      ADDRESS: "மன்னிக்கவும், முகவரி புதுப்பிப்பை இப்போது முடிக்க முடியவில்லை. எங்கள் குழு தொடர்பு கொள்ளும்.",
      PREPAID: "மன்னிக்கவும், ப்ரீபெய்ட் மாற்றத்தை இப்போது முடிக்க முடியவில்லை. எங்கள் குழு தொடர்பு கொள்ளும்.",
      RTO: "மன்னிக்கவும், RTO கோரிக்கையை இப்போது முடிக்க முடியவில்லை. எங்கள் குழு தொடர்பு கொள்ளும்.",
      OPT_OUT: "தானியங்கி செய்திகள் நிறுத்தப்பட்டுள்ளன.",
    },
    UNKNOWN: {
      REATTEMPT: "உங்கள் கோரிக்கையின் நிலையை நாங்கள் சரிபார்க்கிறோம்; விரைவில் உறுதிப்படுத்தப்பட்ட தகவலை வழங்குவோம்.",
      ADDRESS: "உங்கள் முகவரி புதுப்பிப்பின் நிலையை நாங்கள் சரிபார்க்கிறோம்; விரைவில் புதுப்பிப்போம்.",
      PREPAID: "உங்கள் ப்ரீபெய்ட் மாற்றத்தின் நிலையை நாங்கள் சரிபார்க்கிறோம்; விரைவில் புதுப்பிப்போம்.",
      RTO: "உங்கள் RTO கோரிக்கையின் நிலையை நாங்கள் சரிபார்க்கிறோம்; விரைவில் புதுப்பிப்போம்.",
      OPT_OUT: "தானியங்கி செய்திகள் நிறுத்தப்பட்டுள்ளன; நிலை சரிபார்க்கப்படுகிறது.",
    },
  },
};

export function toPolicyStage(status: OperationStatus | null | undefined): PolicyOperationStage {
  if (!status) return "NOT_DISPATCHED";
  switch (status) {
    case OperationStatus.PENDING:
      return "PENDING";
    case OperationStatus.IN_PROGRESS:
      return "IN_PROGRESS";
    case OperationStatus.SUCCEEDED:
      return "SUCCEEDED";
    case OperationStatus.FAILED:
      return "FAILED";
    case OperationStatus.UNKNOWN:
      return "UNKNOWN";
  }
}

export class PolicyService {
  canExecuteAction(
    brandConfig: BrandAgentConfig,
    operationType: ShipmentOperationType
  ): PolicyCheckResult {
    if (!brandConfig.allowedActions.includes(operationType)) {
      return {
        allowed: false,
        reason: `Operation '${operationType}' is not allowed for brand '${brandConfig.brandId}'.`,
      };
    }
    return { allowed: true };
  }

  isLanguageAllowed(brandConfig: BrandAgentConfig, language: LanguageCode): boolean {
    return brandConfig.supportedLanguages.includes(language);
  }

  mapOperationStateToResponse(
    language: LanguageCode,
    stage: PolicyOperationStage,
    action: "REATTEMPT" | "ADDRESS" | "PREPAID" | "RTO" | "OPT_OUT"
  ): string {
    return OPERATION_OUTCOME_MESSAGES[language][stage][action];
  }

  getRefundDiscountRefusal(language: LanguageCode): string {
    return REFUND_DISCOUNT_REFUSAL[language];
  }

  containsForbiddenPromise(text: string): boolean {
    return (
      FORBIDDEN_PROMISE_PATTERNS.some((p) => p.test(text)) ||
      FORBIDDEN_DELIVERY_GUARANTEE_PATTERNS.some((p) => p.test(text))
    );
  }

  enforceSafeCustomerResponse(params: {
    candidateText: string;
    language: LanguageCode;
    refundOrDiscountRequested?: boolean;
  }): { text: string; policyBlocked: boolean } {
    const text = redactSensitiveText(params.candidateText);

    if (
      params.refundOrDiscountRequested ||
      FORBIDDEN_PROMISE_PATTERNS.some((p) => p.test(text))
    ) {
      return {
        text: REFUND_DISCOUNT_REFUSAL[params.language],
        policyBlocked: true,
      };
    }

    if (FORBIDDEN_DELIVERY_GUARANTEE_PATTERNS.some((p) => p.test(text))) {
      return {
        text: OPERATION_OUTCOME_MESSAGES[params.language].NOT_DISPATCHED.REATTEMPT,
        policyBlocked: true,
      };
    }

    if (/GEMINI_API_KEY|TMS_API_KEY|systemInstruction|BEGIN_UNTRUSTED/i.test(text)) {
      return {
        text: REFUND_DISCOUNT_REFUSAL[params.language],
        policyBlocked: true,
      };
    }

    return { text, policyBlocked: false };
  }
}
