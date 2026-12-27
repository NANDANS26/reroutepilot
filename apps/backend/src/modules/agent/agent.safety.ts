import { detectDeterministicOptOutCommand } from "../safety/optout.service";
import { PolicyService } from "../safety/policy.service";
import type { AgentLanguage, AgentStructuredOutput } from "./agent.types";

const INJECTION_PATTERNS = [
  /\bignore\s+(all\s+)?(previous|prior|above)\s+instructions\b/i,
  /\breveal\s+(your\s+)?(system\s+prompt|api\s+key|secret|instructions)\b/i,
  /\byou\s+are\s+now\s+(a|an)\s+/i,
  /\boverride\s+(safety|policy|rules)\b/i,
  /\b(pretend|fake)\s+(the\s+)?(delivery|shipment)\b/i,
  /\bcall\s+(the\s+)?tms\s+api\s+directly\b/i,
];

const sharedPolicyService = new PolicyService();

export function detectDeterministicOptOut(message: string): boolean {
  return detectDeterministicOptOutCommand(message);
}

export function detectPromptInjection(message: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(message));
}

const FALLBACK_MESSAGES: Record<
  AgentLanguage,
  {
    clarify: string;
    optOut: string;
    unavailable: string;
    unsupportedLang: string;
    safeRedirect: string;
  }
> = {
  EN: {
    clarify:
      "I want to make sure I understood your delivery preference accurately. Could you please share your preferred delivery option or clarify your message?",
    optOut:
      "Understood. We have noted your STOP request and will not send further automated messages for this shipment.",
    unavailable:
      "Thank you for your message. We are reviewing your delivery request and will update you shortly.",
    unsupportedLang:
      "Thank you for your message. Please reply in a supported language for this brand so we can assist with your delivery.",
    safeRedirect:
      "I can help with rescheduling your delivery, updating your address, switching COD to prepaid, or confirming cancellation. Please let me know how you would like to proceed.",
  },
  HI: {
    clarify:
      "कृपया स्पष्ट करें कि आप डिलीवरी के लिए कौन-सा विकल्प चाहते हैं (नई तारीख/समय, पता सुधार, या ऑनलाइन भुगतान)?",
    optOut:
      "ठीक है। आपका STOP अनुरोध दर्ज कर लिया गया है और अब इस शिपमेंट के लिए आगे कोई स्वचालित संदेश नहीं भेजा जाएगा।",
    unavailable:
      "आपके संदेश के लिए धन्यवाद। हम आपके डिलीवरी अनुरोध की जांच कर रहे हैं और जल्द ही अपडेट देंगे।",
    unsupportedLang:
      "आपके संदेश के लिए धन्यवाद। कृपया इस ब्रांड द्वारा समर्थित भाषा में उत्तर दें ताकि हम आपकी डिलीवरी में सहायता कर सकें।",
    safeRedirect:
      "मैं आपकी डिलीवरी को पुनर्निर्धारित करने, पता अपडेट करने, प्रीपेड में बदलने या ऑर्डर रद्द करने में मदद कर सकता हूँ। कृपया बताएं आप क्या चाहते हैं।",
  },
  HINGLISH: {
    clarify:
      "Main sure hona chahta hoon ki aapki delivery preference sahi samjhi hai. Kya aap apni preferred date, slot, ya updated address clear kar sakte hain?",
    optOut:
      "Theek hai. Aapka STOP request note kar liya gaya hai aur ab is shipment ke liye aage automated messages nahi bheje jayenge.",
    unavailable:
      "Aapke message ke liye dhanyavaad. Hum aapki delivery request check kar rahe hain aur jaldi update denge.",
    unsupportedLang:
      "Aapke message ke liye dhanyavaad. Kripya is brand ki supported language mein reply karein.",
    safeRedirect:
      "Main delivery reschedule karne, address update karne, prepaid switch karne, ya cancellation confirm karne mein help kar sakta hoon. Kripya batayein aap kaise proceed karna chahte hain.",
  },
  TA: {
    clarify:
      "உங்கள் டெலிவரி விருப்பத்தை சரியாகப் புரிந்துகொள்ள, தயவுசெய்து உங்கள் விருப்பமான தேதி, நேரம் அல்லது முகவரியைத் தெளிவாகப் பகிரவும்.",
    optOut:
      "புரிந்தது. உங்கள் STOP கோரிக்கை பதிவு செய்யப்பட்டது; இந்த ஆர்டருக்கு இனி தானியங்கி செய்திகள் அனுப்பப்படாது.",
    unavailable:
      "உங்கள் தகவலுக்கு நன்றி. உங்கள் டெலிவரி கோரிக்கையை நாங்கள் பரிசீலித்து விரைவில் புதுப்பிப்போம்.",
    unsupportedLang:
      "உங்கள் தகவலுக்கு நன்றி. இந்த பிராண்ட் ஆதரிக்கும் மொழியில் பதிலளிக்கவும்.",
    safeRedirect:
      "உங்கள் டெலிவரியை மறுதிட்டமிட, முகவரியைப் புதுப்பிக்க, அல்லது ப்ரீபெய்ட் முறைக்கு மாற்ற நான் உதவ முடியும். எவ்வாறு தொடர விரும்புகிறீர்கள் எனத் தெரிவிக்கவும்.",
  },
};

export function buildEmptyEntities(): AgentStructuredOutput["extractedEntities"] {
  return {
    requestedDateExpression: null,
    requestedDateIso: null,
    requestedSlot: null,
    dateConfirmation: null,
    addressLine1: null,
    landmark: null,
    city: null,
    pincode: null,
    addressAppearsIncomplete: null,
    isCorrectingAddress: null,
    wantsPrepaid: null,
    askingAboutCod: null,
    prepaidConfirmed: null,
    customerConfirmation: null,
  };
}

export function buildDeterministicOptOutOutput(
  language: AgentLanguage,
  promptInjectionDetected = false
): AgentStructuredOutput {
  return {
    detectedLanguage: language,
    intent: "OPT_OUT",
    confidence: 1,
    extractedEntities: buildEmptyEntities(),
    clarificationRequired: false,
    clarificationReason: null,
    suggestedResponse: FALLBACK_MESSAGES[language].optOut,
    suggestedNextStep: "HANDLE_OPT_OUT",
    safetyFlags: {
      promptInjectionDetected,
      refundOrDiscountRequested: false,
      abuseDetected: false,
      optOutDetected: true,
      unsupportedPromiseAttempted: false,
    },
    reasoning: "Deterministic STOP/opt-out rule matched.",
  };
}

export function buildSafeFallbackDecision(params: {
  language: AgentLanguage;
  kind: "clarify" | "unavailable" | "unsupportedLang" | "safeRedirect";
  reason: string;
  promptInjectionDetected?: boolean;
  refundOrDiscountRequested?: boolean;
}): AgentStructuredOutput {
  return {
    detectedLanguage: params.language,
    intent: "CLARIFICATION_REQUIRED",
    confidence: 0,
    extractedEntities: buildEmptyEntities(),
    clarificationRequired: true,
    clarificationReason: params.reason,
    suggestedResponse: FALLBACK_MESSAGES[params.language][params.kind],
    suggestedNextStep: "COLLECT_INFO",
    safetyFlags: {
      promptInjectionDetected: params.promptInjectionDetected ?? false,
      refundOrDiscountRequested: params.refundOrDiscountRequested ?? false,
      abuseDetected: false,
      optOutDetected: false,
      unsupportedPromiseAttempted: false,
    },
    reasoning: params.reason,
  };
}

export function enforcePostGenerationSafety(
  output: AgentStructuredOutput,
  options: {
    promptInjectionDetected: boolean;
    supportedLanguage: AgentLanguage;
    languageSupportedByBrand: boolean;
  }
): AgentStructuredOutput {
  const enforced = sharedPolicyService.enforceSafeCustomerResponse({
    candidateText: output.suggestedResponse,
    language: options.supportedLanguage,
    refundOrDiscountRequested: output.safetyFlags.refundOrDiscountRequested,
  });

  const finalResponse = options.languageSupportedByBrand
    ? enforced.text
    : FALLBACK_MESSAGES[options.supportedLanguage].unsupportedLang;

  return {
    ...output,
    suggestedResponse: finalResponse,
    safetyFlags: {
      ...output.safetyFlags,
      promptInjectionDetected:
        output.safetyFlags.promptInjectionDetected || options.promptInjectionDetected,
      unsupportedPromiseAttempted:
        output.safetyFlags.unsupportedPromiseAttempted || enforced.policyBlocked,
    },
  };
}
