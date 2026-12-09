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
    signInIntro: "Connectez-vous avec Google, votre e-mail ou votre numéro. Pas encore de compte ? Il est créé à la première connexion.",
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
    phoneIntro: "Nous vous envoyons un code par SMS.",
    orDivider: "ou",
    continueGoogle: "Continuer avec Google",
    tabPhone: "Téléphone",
    tabEmail: "E-mail",
    methodLabel: "Méthode de connexion",
    emailLabel: "Adresse e-mail",
    passwordLabel: "Mot de passe",
    passwordHint: "8 caractères minimum",
    emailSignIn: "Se connecter",
    emailSignUp: "Créer mon compte",
    toSignUp: "Pas de compte ? Créer un compte",
    toSignIn: "Déjà un compte ? Se connecter",
    forgotPassword: "Mot de passe oublié ?",
    resetSent: "Si un compte existe pour cette adresse, nous venons d’envoyer un e-mail pour choisir un nouveau mot de passe.",
    emailRequiredForReset: "Entrez d’abord votre adresse e-mail.",
    emailInvalid: "Adresse e-mail invalide.",
    wrongCredentials: "E-mail ou mot de passe incorrect.",
    emailInUse: "Un compte existe déjà avec cet e-mail. Connectez-vous.",
    weakPassword: "Mot de passe trop court : 8 caractères minimum.",
    popupBlocked: "La fenêtre Google a été bloquée. Autorisez les fenêtres pop-up et réessayez.",
    otherProvider: "Ce compte utilise une autre méthode de connexion. Essayez Google ou votre e-mail et mot de passe.",
    verifyPhoneTitle: "Vérifiez votre numéro",
    verifyPhoneIntro: "Une seule fois : le coursier vous appelle sur ce numéro. Ensuite, vous vous connectez sans code.",
    phoneInUse: "Ce numéro est déjà lié à un autre compte Dropi. Connectez-vous avec ce numéro.",
    useAnotherAccount: "Utiliser un autre compte",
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
    signInIntro: "ادخل بـ Google ولا بالإيمايل ولا بنومرو تليفونك. ما عندكش حساب؟ يتعمل وحدو أول مرة تدخل.",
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
    phoneIntro: "نبعثولك كود في SMS.",
    orDivider: "ولا",
    continueGoogle: "كمّل بـ Google",
    tabPhone: "تليفون",
    tabEmail: "إيمايل",
    methodLabel: "طريقة الدخول",
    emailLabel: "الإيمايل",
    passwordLabel: "كلمة السر",
    passwordHint: "8 حروف على الأقل",
    emailSignIn: "ادخل",
    emailSignUp: "اعمل حسابي",
    toSignUp: "ما عندكش حساب؟ اعمل حساب",
    toSignIn: "عندك حساب؟ ادخل",
    forgotPassword: "نسيت كلمة السر؟",
    resetSent: "كان فما حساب بالإيمايل هذا، بعثنالك إيمايل باش تختار كلمة سر جديدة.",
    emailRequiredForReset: "اكتب الإيمايل متاعك قبل.",
    emailInvalid: "الإيمايل هذا موش صحيح.",
    wrongCredentials: "الإيمايل ولا كلمة السر غالطين.",
    emailInUse: "فما حساب بالإيمايل هذا. ادخل بيه.",
    weakPassword: "كلمة السر قصيرة برشا: 8 حروف على الأقل.",
    popupBlocked: "المتصفح سكّر نافذة Google. اسمح بالنوافذ المنبثقة وعاود.",
    otherProvider: "الحساب هذا يدخل بطريقة أخرى. جرّب Google ولا الإيمايل وكلمة السر.",
    verifyPhoneTitle: "أكّد نومرو تليفونك",
    verifyPhoneIntro: "مرة برك: الموصّل يكلمك على النومرو هذا. من بعد تدخل بلا كود.",
    phoneInUse: "النومرو هذا مربوط بحساب Dropi آخر. ادخل بالنومرو هذا.",
    useAnotherAccount: "استعمل حساب آخر",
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
    signInIntro: "Sign in with Google, your email or your phone number. No account yet? It's created the first time you sign in.",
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
    phoneIntro: "We'll text you a code.",
    orDivider: "or",
    continueGoogle: "Continue with Google",
    tabPhone: "Phone",
    tabEmail: "Email",
    methodLabel: "Sign-in method",
    emailLabel: "Email address",
    passwordLabel: "Password",
    passwordHint: "At least 8 characters",
    emailSignIn: "Sign in",
    emailSignUp: "Create my account",
    toSignUp: "No account? Create one",
    toSignIn: "Already have an account? Sign in",
    forgotPassword: "Forgot your password?",
    resetSent: "If an account exists for this address, we've sent an email to choose a new password.",
    emailRequiredForReset: "Enter your email address first.",
    emailInvalid: "This email address is not valid.",
    wrongCredentials: "Wrong email or password.",
    emailInUse: "An account already uses this email. Sign in instead.",
    weakPassword: "Password too short: at least 8 characters.",
    popupBlocked: "The Google window was blocked. Allow pop-ups and try again.",
    otherProvider: "This account uses another sign-in method. Try Google or your email and password.",
    verifyPhoneTitle: "Verify your number",
    verifyPhoneIntro: "Just once: the courier calls you on this number. After that you sign in without a code.",
    phoneInUse: "This number is already linked to another Dropi account. Sign in with that number.",
    useAnotherAccount: "Use another account",
  },
} satisfies Messages<string>;

export type MessageId = keyof (typeof messages)["fr"];

/** Message for a Firebase Auth error code or an API reason (`details.reason`). */
export function errorMessageId(code: string | null | undefined): MessageId {
  switch (code) {
    case "auth/credential-already-in-use": // linking a number that belongs to another account
      return "phoneInUse";
    case "auth/invalid-email":
      return "emailInvalid";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
    case "auth/invalid-login-credentials":
      return "wrongCredentials";
    case "auth/email-already-in-use":
      return "emailInUse";
    case "auth/weak-password":
      return "weakPassword";
    case "auth/popup-blocked":
      return "popupBlocked";
    case "auth/account-exists-with-different-credential":
      return "otherProvider";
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
