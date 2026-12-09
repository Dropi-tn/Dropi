import { onIdTokenChanged, signOut as firebaseSignOut, type Auth, type User } from "firebase/auth";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { firebaseClients } from "./firebase";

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

  useEffect(() => {
    let unsubscribe = () => {};
    let cancelled = false;
    firebaseClients().then(
      (clients) => {
        if (cancelled) return;
        setAuth(clients.auth);
        unsubscribe = onIdTokenChanged(clients.auth, setUser);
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
        if (auth) await firebaseSignOut(auth);
        queryClient.clear(); // no cached personal data survives a sign-out
      },
    }),
    [auth, user, error, queryClient],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}
