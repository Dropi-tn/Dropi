import type { ExpoConfig } from "expo/config";

// Courier app (#173, ADR 0014): Android only, development builds (not Expo Go, because the
// native Firebase modules need them). Nothing environment-specific is committed:
// - google-services.json (Firebase Android app config) is written by CI or the developer
//   from the Firebase console (Project settings → Your apps → Android); it is gitignored.
// - EXPO_PUBLIC_API_BASE_URL is the deployed site, e.g. https://dropi-tn.web.app (the API is
//   same-origin /api there); for the emulators, http://10.0.2.2:5000.
const version = "0.1.0"; // keep equal to package.json; sent as X-Dropi-Client (#181)

const config: ExpoConfig = {
  name: "Dropi Livreur",
  slug: "dropi-courier",
  version,
  orientation: "portrait",
  platforms: ["android"],
  android: {
    package: "tn.dropi.courier",
    // The job cache holds recipients' names, phones and addresses: keep it out of Android
    // Auto Backup (Google Drive), so it really ends at sign-out (retention register).
    allowBackup: false,
    // Play needs a higher code for every upload: CI passes its run number (#173).
    versionCode: Number(process.env.DROPI_VERSION_CODE ?? 1),
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? "./google-services.json",
  },
  // Arabic is right-to-left: expo-localization sets android:supportsRtl from this.
  extra: { supportsRTL: true },
  plugins: [
    "@react-native-firebase/app",
    "@react-native-firebase/auth",
    "@react-native-firebase/app-check",
    "expo-sqlite",
    "expo-localization",
    [
      "expo-build-properties",
      // Kotlin 2.3: Firebase Android SDK 25 (BoM 35, from React Native Firebase 27) ships
      // Kotlin 2.4 metadata, which Expo 58's default Kotlin 2.2 can't read.
      { android: { minSdkVersion: 24, kotlinVersion: "2.3.21" } },
    ],
    "./plugins/with-upload-signing",
  ],
};

export default config;
