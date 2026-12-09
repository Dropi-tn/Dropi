// Phone sign-in against the Firebase Auth emulator (test helper). The emulator
// sends no SMS: it records the code, which we read from its REST endpoint.
// Only usable under `firebase emulators:exec --only auth` (FIREBASE_AUTH_EMULATOR_HOST).

const host = () => {
  const value = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!value) throw new Error("FIREBASE_AUTH_EMULATOR_HOST is not set");
  return `http://${value}`;
};
const projectId = () => process.env.GCLOUD_PROJECT ?? "demo-dropi";

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${host()}/identitytoolkit.googleapis.com/v1/${path}?key=emulator`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

export type EmulatorSignIn = { idToken: string; uid: string };

/** Sign in with a phone number through the emulator and return a real ID token. */
export async function signInWithPhone(phoneNumber: string): Promise<EmulatorSignIn> {
  const { sessionInfo } = await post<{ sessionInfo: string }>("accounts:sendVerificationCode", {
    phoneNumber,
    recaptchaToken: "emulator",
  });
  const codes = (await (await fetch(`${host()}/emulator/v1/projects/${projectId()}/verificationCodes`)).json()) as {
    verificationCodes: { sessionInfo: string; code: string }[];
  };
  const code = codes.verificationCodes.find((c) => c.sessionInfo === sessionInfo)?.code;
  if (!code) throw new Error("no verification code recorded by the emulator");
  const { idToken, localId } = await post<{ idToken: string; localId: string }>("accounts:signInWithPhoneNumber", {
    sessionInfo,
    code,
  });
  return { idToken, uid: localId };
}

/** A Tunisian test number unique to this run (`+216` and 8 digits). */
export function testPhone(): string {
  return `+2165${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
}
