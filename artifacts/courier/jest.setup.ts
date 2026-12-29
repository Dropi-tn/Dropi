// Native modules the unit tests don't exercise.
jest.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "fr-TN" }] }));
