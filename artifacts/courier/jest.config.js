module.exports = {
  preset: "jest-expo/android",
  // pnpm keeps packages under node_modules/.pnpm: let Babel transform React Native,
  // Expo and the workspace packages (TypeScript sources).
  transformIgnorePatterns: [
    "node_modules/(?!(\\.pnpm|((jest-)?react-native|@react-native(-community)?|@react-native-firebase|expo(nent)?|@expo(nent)?/.*|expo-.*|@workspace|@lingui|@messageformat|@tanstack)/))",
  ],
  // Lingui ships ESM only (.mjs); the preset transforms .js/.ts. Jest merges this with it.
  transform: { "\\.mjs$": "babel-jest" },
  setupFiles: ["./jest.setup.ts"],
  testPathIgnorePatterns: ["/node_modules/", "/android/"],
};
