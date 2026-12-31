// The landing page sends signed-in visitors to the app (#653). It loads no Firebase code, so
// the app leaves it a hint: "1" while Firebase has a session, nothing otherwise. Not personal,
// not a credential: the app still checks the real session.
const KEY = "dropi.session";

export function setSessionHint(signedIn: boolean): void {
  try {
    if (signedIn) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    // storage blocked: the landing page just shows itself
  }
}
