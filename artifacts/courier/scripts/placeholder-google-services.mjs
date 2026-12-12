// Writes a placeholder google-services.json for builds that never talk to Firebase (CI debug
// APKs, local compile checks). Real builds use the file from the Firebase console (README).
import { writeFileSync } from "node:fs";

const out = process.argv[2] ?? "google-services.json";
writeFileSync(
  out,
  JSON.stringify(
    {
      project_info: { project_number: "000000000000", project_id: "demo-dropi", storage_bucket: "demo-dropi.appspot.com" },
      client: [
        {
          client_info: {
            mobilesdk_app_id: "1:000000000000:android:0000000000000000000000",
            android_client_info: { package_name: "tn.dropi.courier" },
          },
          oauth_client: [],
          api_key: [{ current_key: "placeholder-not-a-key" }],
          services: { appinvite_service: { other_platform_oauth_client: [] } },
        },
      ],
      configuration_version: "1",
    },
    null,
    2,
  ) + "\n",
);
console.log(`wrote placeholder ${out}`);
