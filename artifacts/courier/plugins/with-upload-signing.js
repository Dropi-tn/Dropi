// Release builds are signed with the Play **upload key** (ADR 0014 §3, #173); Google Play
// re-signs with the app signing key. The keystore never enters the repository: CI writes it
// from GitHub Environment secrets and passes its path and passwords as environment variables.
// A release build without them fails instead of falling back to the debug key.
const { withAppBuildGradle } = require("expo/config-plugins");

const SIGNING = `
        upload {
            def storeFilePath = System.getenv("DROPI_UPLOAD_STORE_FILE")
            if (storeFilePath) {
                storeFile file(storeFilePath)
                storePassword System.getenv("DROPI_UPLOAD_STORE_PASSWORD")
                keyAlias System.getenv("DROPI_UPLOAD_KEY_ALIAS")
                keyPassword System.getenv("DROPI_UPLOAD_KEY_PASSWORD")
            }
        }`;

module.exports = function withUploadSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    let gradle = mod.modResults.contents;
    if (!gradle.includes("DROPI_UPLOAD_STORE_FILE")) {
      gradle = gradle.replace(/signingConfigs\s*\{/, (m) => m + SIGNING);
      // The template signs `release` with the debug keystore; use the upload key instead.
      gradle = gradle.replace(
        /(release\s*\{[^}]*?)signingConfig\s+signingConfigs\.debug/,
        "$1signingConfig signingConfigs.upload",
      );
      if (!gradle.includes("signingConfig signingConfigs.upload")) {
        throw new Error("with-upload-signing: the release signingConfig was not found in app/build.gradle");
      }
      gradle += `
// Fail a release build that has no upload key (never ship a debug-signed release).
gradle.taskGraph.whenReady { graph ->
    if (graph.allTasks.any { it.name.toLowerCase().contains("release") } && !System.getenv("DROPI_UPLOAD_STORE_FILE")) {
        throw new GradleException("DROPI_UPLOAD_STORE_FILE is not set: release builds need the upload key (see artifacts/courier/README.md)")
    }
}
`;
    }
    mod.modResults.contents = gradle;
    return mod;
  });
};
