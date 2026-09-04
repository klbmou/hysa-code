import { createClient, type SupabaseClient, type User, type Session } from '@supabase/supabase-js';

/**
 * Supabase Auth initialization for the HYSA web frontend.
 *
 * Provider: Supabase Auth (free tier) — supports "Continue with Google"
 * (OAuth) and Email Auth via Magic Link / OTP.
 *
 * Set real credentials in `web/.env.local`:
 *   - VITE_SUPABASE_URL        (Project URL, e.g. https://abcd.supabase.co)
 *   - VITE_SUPABASE_ANON_KEY   (anon/public API key)
 *
 * DEV BYPASS: When those env vars are missing, `isSupabaseConfigured()` is
 * false and sign-in methods create an instant MOCK session (a deterministic
 * fake user persisted to localStorage). This lets developers click through
 * to the Onboarding → Chat flow immediately. No dead buttons, ever.
 */

const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined) || 'https://placeholder-project.supabase.co';
const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || 'placeholder-anon-key';

export function isSupabaseConfigured(): boolean {
  return (
    SUPABASE_URL.includes('placeholder') === false
    && SUPABASE_ANON_KEY.includes('placeholder') === false
  );
}

// Dev bypass session persistence key.
const DEV_BYPASS_KEY = 'hysa_dev_bypass';

// Always build a client so importing this module never throws. When not
// configured, auth methods fall back to the Dev Bypass below.
export const supabase: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

export interface AuthResult {
  ok: boolean;
  error?: string | null;
  data?: { user: User | null; session: Session | null };
}

function makeDevUser(email: string, provider: 'google' | 'email'): User {
  const now = new Date().toISOString();
  return {
    id: 'dev_' + Date.now().toString(36),
    aud: 'authenticated',
    role: 'authenticated',
    email,
    email_confirmed_at: now,
    created_at: now,
    updated_at: now,
    app_metadata: { provider: 'dev-bypass' },
    user_metadata: { name: 'Dev User', dev_bypass: true, signInProvider: provider },
    identities: [],
  } as unknown as User;
}

function makeDevSession(user: User): Session {
  return {
    access_token: 'dev-bypass-token',
    refresh_token: 'dev-bypass-refresh',
    expires_in: 60 * 60 * 24 * 30,
    expires_at: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
    token_type: 'bearer',
    user,
  } as unknown as Session;
}

function persistDevSession(user: User): void {
  try {
    localStorage.setItem(DEV_BYPASS_KEY, JSON.stringify({ id: user.id, email: user.email }));
  } catch {
    // localStorage unavailable — session lasts for the page lifetime.
  }
}

function readDevSession(): { user: User | null; session: Session | null } {
  try {
    const raw = localStorage.getItem(DEV_BYPASS_KEY);
    if (!raw) return { user: null, session: null };
    const stored = JSON.parse(raw) as { id?: string; email?: string };
    if (!stored?.id) return { user: null, session: null };
    const user = makeDevUser(stored.email || 'dev@hysa.local', 'email');
    // Preserve the persisted identity so the profile stays stable across reloads.
    (user as any).id = stored.id;
    return { user, session: makeDevSession(user) };
  } catch {
    return { user: null, session: null };
  }
}

/**
 * "Continue with Google" sign-in. When Supabase is configured this opens the
 * Google OAuth popup. When NOT configured it instantly returns a Dev Bypass
 * mock user so the developer can enter the app immediately.
 */
export async function signInWithGoogle(): Promise<AuthResult> {
  if (!isSupabaseConfigured()) {
    const user = makeDevUser('dev@hysa.local', 'google');
    persistDevSession(user);
    return { ok: true, error: null, data: { user, session: makeDevSession(user) } };
  }
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin },
  });
  if (error) return { ok: false, error: error.message, data: { user: null, session: null } };
  return { ok: true, error: null, data: { user: null, session: null } };
}

/**
 * Email Auth via Magic Link / OTP. When Supabase is not configured this
 * instantly signs the developer in with a mock user.
 */
export async function signInWithEmailOtp(email: string): Promise<AuthResult> {
  if (!isSupabaseConfigured()) {
    const safeEmail = email && /^\S+@\S+\.\S+$/.test(email.trim()) ? email.trim() : 'dev@hysa.local';
    const user = makeDevUser(safeEmail, 'email');
    persistDevSession(user);
    return { ok: true, error: null, data: { user, session: makeDevSession(user) } };
  }
  const { error } = await supabase.auth.signInWithOtp({ email });
  if (error) return { ok: false, error: error.message, data: { user: null, session: null } };
  return { ok: true, error: null, data: { user: null, session: null } };
}

/**
 * Verify an OTP/code delivered by email (email / token auth).
 */
export async function verifyEmailOtp(email: string, token: string): Promise<AuthResult> {
  if (!isSupabaseConfigured()) return { ok: true, error: null, data: { user: null, session: null } };
  const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'email' });
  if (error) return { ok: false, error: error.message, data: { user: null, session: null } };
  return { ok: true, error: null, data };
}

export async function getCurrentSession(): Promise<{ user: User | null; session: Session | null }> {
  if (!isSupabaseConfigured()) {
    return readDevSession();
  }
  const { data } = await supabase.auth.getSession();
  return { user: data.session?.user ?? null, session: data.session ?? null };
}

export async function signOut(): Promise<void> {
  if (isSupabaseConfigured()) {
    await supabase.auth.signOut();
  }
  try {
    localStorage.removeItem(DEV_BYPASS_KEY);
  } catch {
    // ignore
  }
}
