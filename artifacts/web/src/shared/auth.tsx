import { onIdTokenChanged, signOut as firebaseSignOut, type Auth, type User } from "firebase/auth";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { firebaseClients } from "./firebase";
import { setSessionHint } from "./session-hint";

// Firebase sign-in state for the React tree. `user` is undefined while Firebase
// restores the session, null when signed out. Roles and profile come from the
// API (GET/POST /api/v1/me), never from the token (ADR 0007).

type AuthState = { auth: Auth | null; user: User | null | undefined; error: Error | null; signOut: () => Promise<void> };
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [auth, setAuth] = useState<Auth | null>(null);
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);
  // Firebase reuses the same User object when it changes (e.g. a phone number is
  // linked, ADR 0016), so a counter forces consumers to re-render.
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let unsubscribe = () => {};
    let cancelled = false;
    firebaseClients().then(
      (clients) => {
        if (cancelled) return;
        setAuth(clients.auth);
        unsubscribe = onIdTokenChanged(clients.auth, (next) => {
          setSessionHint(next !== null); // for the landing page (#653)
          setUser(next);
          setVersion((v) => v + 1);
        });
      },
      (err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err : new Error(String(err)));
        setUser(null);
      },
    );
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      auth,
      user,
      error,
      signOut: async () => {
        setSessionHint(false); // first: the landing page must not send a signing-out visitor back (#653)
        if (auth) await firebaseSignOut(auth);
        queryClient.clear(); // no cached personal data survives a sign-out
      },
    }),
    // `version` is listed on purpose: see above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [auth, user, error, queryClient, version],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}
