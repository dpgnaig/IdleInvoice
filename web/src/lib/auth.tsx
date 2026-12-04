import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, tokenStore, attemptRefresh, setUnauthorizedHandler } from './api';
import { startAuthentication } from '@simplewebauthn/browser';
import { endpoints } from './endpoints';

export interface AuthUser {
  id: number;
  email: string;
  fullName: string;
  role: 'admin' | 'accountant';
  status: string;
}

interface AuthState {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
  loginWithPasskey: () => Promise<AuthUser>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      const token = await attemptRefresh();
      if (token) {
        try {
          const { data } = await api.get<AuthUser>(endpoints.auth.me);
          if (alive) setUser(data);
        } catch {
          tokenStore.set(null);
        }
      }
      if (alive) setLoading(false);
    })();
    setUnauthorizedHandler(() => {
      tokenStore.set(null);
      setUser(null);
    });
    return () => {
      alive = false;
    };
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      async login(email, password) {
        const { data } = await api.post<{ accessToken: string; user: AuthUser }>(endpoints.auth.login, {
          email,
          password,
        });
        tokenStore.set(data.accessToken);
        setUser(data.user);
        return data.user;
      },
      async loginWithPasskey() {
        const { data: opt } = await api.post<{ challengeId: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>(
          endpoints.auth.passkeyLoginOptions,
        );
        const response = await startAuthentication({ optionsJSON: opt.options });
        const { data } = await api.post<{ accessToken: string; user: AuthUser }>(endpoints.auth.passkeyLoginVerify, {
          challengeId: opt.challengeId,
          response,
        });
        tokenStore.set(data.accessToken);
        setUser(data.user);
        return data.user;
      },
      async logout() {
        try {
          await api.post(endpoints.auth.logout);
        } finally {
          tokenStore.set(null);
          setUser(null);
        }
      },
      async refreshMe() {
        const { data } = await api.get<AuthUser>(endpoints.auth.me);
        setUser(data);
      },
    }),
    [user, loading],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth phải dùng trong AuthProvider');
  return ctx;
}
