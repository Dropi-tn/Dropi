import type { Messages } from "../shared/i18n";

// Customer app strings (fr / ar / en). Moves to the Lingui catalogs with #134.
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
  },
} satisfies Messages<string>;

export type MessageId = keyof (typeof messages)["fr"];
