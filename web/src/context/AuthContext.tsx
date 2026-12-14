import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { User, Session } from '@supabase/supabase-js';
import {
  supabase,
  signInWithGoogle,
  signInWithEmailOtp,
  getCurrentSession,
  signOut as supabaseSignOut,
  isSupabaseConfigured,
} from '../lib/auth.js';
import type { AuthResult } from '../lib/auth.js';

export interface AuthContextValue {
  user: User | null;
  session: Session | null;
  /** True while we are still restoring a persisted session. */
  loading: boolean;
  configured: boolean;
  signInGoogle: () => Promise<AuthResult>;
  signInWithEmail: (email: string) => Promise<AuthResult>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const { user: u, session: s } = await getCurrentSession();
      if (!mounted) return;
      setUser(u);
      setSession(s);
      setLoading(false);
    })();

    const { data: sub } = supabase.auth.onAuthStateChange((_event, currentSession) => {
      setSession(currentSession);
      setUser(currentSession?.user ?? null);
    });

    return () => {
      mounted = false;
      sub?.subscription.unsubscribe();
    };
  }, []);

  const signInGoogle = useCallback(async () => {
    const res = await signInWithGoogle();
    if (res.ok && res.data?.user) {
      setUser(res.data.user);
      setSession(res.data.session);
    }
    return res;
  }, []);

  const signInWithEmail = useCallback(async (email: string) => {
    const res = await signInWithEmailOtp(email);
    if (res.ok && res.data?.user) {
      setUser(res.data.user);
      setSession(res.data.session);
    }
    return res;
  }, []);

  const signOut = useCallback(async () => {
    await supabaseSignOut();
    setUser(null);
    setSession(null);
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    user,
    session,
    loading,
    configured: isSupabaseConfigured(),
    signInGoogle,
    signInWithEmail,
    signOut,
  }), [user, session, loading, signInGoogle, signInWithEmail, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}