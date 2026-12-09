import type { Messages } from "../shared/i18n";

// Customer app strings (fr / ar / en). Moves to the Lingui catalogs with #134.
// Arabic follows docs/i18n-glossary.md (Derja for UI); to be reviewed by a native speaker.
export const messages = {
  fr: {
    skip: "Aller au contenu",
    langLabel: "Choisir la langue",
    home: "Accueil Dropi",
    loading: "Chargement…",
    welcomeTitle: "Votre espace Dropi",
    welcomeText: "Envoyez et suivez vos colis depuis votre téléphone.",
    notFound: "Page introuvable.",
    backHome: "Retour à l’accueil",
    configError: "Le service de connexion est indisponible. Réessayez plus tard.",
    signInCta: "Se connecter ou créer un compte",
    signInTitle: "Connexion",
    signInIntro: "Entrez votre numéro tunisien. Nous vous envoyons un code par SMS. Pas encore de compte ? Il est créé à la première connexion.",
    phoneLabel: "Numéro de téléphone",
    phoneHint: "8 chiffres, par exemple 20 123 456",
    sendCode: "Recevoir le code",
    sending: "Envoi…",
    codeTitle: "Code de vérification",
    codeSentTo: "Code envoyé par SMS au {phone}.",
    codeLabel: "Code à 6 chiffres",
    verify: "Valider",
    verifying: "Vérification…",
    resendIn: "Renvoyer le code dans {s} s",
    resend: "Renvoyer le code",
    codeResent: "Nouveau code envoyé.",
    changeNumber: "Changer de numéro",
    phoneInvalid: "Entrez les 8 chiffres de votre numéro tunisien.",
    phoneNotSupported: "Seuls les numéros tunisiens (+216) sont acceptés.",
    tooManyRequests: "Trop de tentatives. Patientez quelques minutes avant de réessayer.",
    captchaFailed: "La vérification anti-robot a échoué. Rechargez la page et réessayez.",
    network: "Pas de connexion. Vérifiez votre réseau et réessayez.",
    codeInvalid: "Code incorrect. Vérifiez le SMS et réessayez.",
    codeExpired: "Ce code a expiré. Demandez-en un nouveau.",
    appCheck: "Cette version de l’application n’a pas pu être vérifiée. Rechargez la page.",
    suspended: "Ce compte est suspendu. Contactez le support Dropi.",
    sessionEnded: "Votre session a pris fin. Connectez-vous à nouveau.",
    genericError: "Une erreur est survenue. Réessayez.",
    retry: "Réessayer",
    signedInAs: "Connecté avec le {phone}",
    comingSoon: "L’envoi de colis arrive bientôt dans votre espace.",
    signOut: "Se déconnecter",
  },
  ar: {
    skip: "انتقل إلى المحتوى",
    langLabel: "اختيار اللغة",
    home: "الصفحة الرئيسية لـ Dropi",
    loading: "جارٍ التحميل…",
    welcomeTitle: "فضاءك في Dropi",
    welcomeText: "ابعث طرودك وتابعها من تليفونك.",
    notFound: "الصفحة غير موجودة.",
    backHome: "الرجوع للصفحة الرئيسية",
    configError: "خدمة الدخول غير متوفرة حاليًا. حاول مرة أخرى لاحقًا.",
    signInCta: "ادخل ولا اعمل حساب",
    signInTitle: "الدخول",
    signInIntro: "اكتب نومرو تليفونك التونسي ونبعثولك كود في SMS. ما عندكش حساب؟ يتعمل وحدو أول مرة تدخل.",
    phoneLabel: "نومرو التليفون",
    phoneHint: "8 أرقام، مثلاً 20 123 456",
    sendCode: "ابعثلي الكود",
    sending: "جاري الإرسال…",
    codeTitle: "كود التحقق",
    codeSentTo: "بعثنا الكود في SMS للنومرو {phone}.",
    codeLabel: "الكود (6 أرقام)",
    verify: "تأكيد",
    verifying: "جاري التحقق…",
    resendIn: "تنجم تعاود تبعث الكود بعد {s} ثانية",
    resend: "عاود ابعث الكود",
    codeResent: "بعثنالك كود جديد.",
    changeNumber: "بدّل النومرو",
    phoneInvalid: "اكتب الـ 8 أرقام متاع نومرو تليفونك التونسي.",
    phoneNotSupported: "نقبلو كان النومروات التونسية (+216).",
    tooManyRequests: "برشا محاولات. استنى شوية دقايق وعاود.",
    captchaFailed: "التحقق فشل. اعمل تحديث للصفحة وعاود.",
    network: "ما فماش كونكسيون. ثبّت في الريزو وعاود.",
    codeInvalid: "الكود غالط. ثبّت في الـ SMS وعاود.",
    codeExpired: "الكود هذا وفى وقتو. اطلب كود جديد.",
    appCheck: "ما نجمناش نتحققو من التطبيق. اعمل تحديث للصفحة.",
    suspended: "الحساب هذا موقوف. اتصل بخدمة حرفاء Dropi.",
    sessionEnded: "الجلسة متاعك وفات. ادخل من جديد.",
    genericError: "صار مشكل. عاود من فضلك.",
    retry: "عاود",
    signedInAs: "داخل بالنومرو {phone}",
    comingSoon: "إرسال الطرود باش يكون متوفر قريب في فضاءك.",
    signOut: "اخرج",
  },
  en: {
    skip: "Skip to content",
    langLabel: "Choose language",
    home: "Dropi home",
    loading: "Loading…",
    welcomeTitle: "Your Dropi space",
    welcomeText: "Send and track your parcels from your phone.",
    notFound: "Page not found.",
    backHome: "Back to home",
    configError: "Sign-in is unavailable right now. Please try again later.",
    signInCta: "Sign in or create an account",
    signInTitle: "Sign in",
    signInIntro: "Enter your Tunisian number and we'll text you a code. No account yet? It's created the first time you sign in.",
    phoneLabel: "Phone number",
    phoneHint: "8 digits, for example 20 123 456",
    sendCode: "Send me a code",
    sending: "Sending…",
    codeTitle: "Verification code",
    codeSentTo: "We texted a code to {phone}.",
    codeLabel: "6-digit code",
    verify: "Verify",
    verifying: "Verifying…",
    resendIn: "Resend the code in {s} s",
    resend: "Resend the code",
    codeResent: "New code sent.",
    changeNumber: "Use another number",
    phoneInvalid: "Enter the 8 digits of your Tunisian number.",
    phoneNotSupported: "Only Tunisian numbers (+216) are accepted.",
    tooManyRequests: "Too many attempts. Wait a few minutes and try again.",
    captchaFailed: "The robot check failed. Reload the page and try again.",
    network: "No connection. Check your network and try again.",
    codeInvalid: "Wrong code. Check the text message and try again.",
    codeExpired: "This code has expired. Ask for a new one.",
    appCheck: "This version of the app could not be verified. Reload the page.",
    suspended: "This account is suspended. Contact Dropi support.",
    sessionEnded: "Your session has ended. Please sign in again.",
    genericError: "Something went wrong. Please try again.",
    retry: "Try again",
    signedInAs: "Signed in as {phone}",
    comingSoon: "Sending parcels is coming soon to your space.",
    signOut: "Sign out",
  },
} satisfies Messages<string>;

export type MessageId = keyof (typeof messages)["fr"];

/** Message for a Firebase Auth error code or an API reason (`details.reason`). */
export function errorMessageId(code: string | null | undefined): MessageId {
  switch (code) {
    case "auth/invalid-phone-number":
    case "auth/missing-phone-number":
      return "phoneInvalid";
    case "auth/operation-not-allowed": // SMS region policy: Tunisia only (#128)
    case "phone_country_not_supported":
      return "phoneNotSupported";
    case "auth/too-many-requests":
    case "auth/quota-exceeded":
      return "tooManyRequests";
    case "auth/captcha-check-failed":
    case "auth/invalid-app-credential":
      return "captchaFailed";
    case "auth/network-request-failed":
    case "auth/timeout": // no answer from reCAPTCHA / Identity Toolkit
      return "network";
    case "auth/invalid-verification-code":
    case "auth/missing-verification-code":
      return "codeInvalid";
    case "auth/code-expired":
    case "auth/session-expired":
      return "codeExpired";
    case "app_check_required":
    case "app_check_failed":
      return "appCheck";
    case "account_suspended":
      return "suspended";
    case "session_revoked":
      return "sessionEnded";
    default:
      return "genericError";
  }
}
