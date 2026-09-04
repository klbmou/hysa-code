export interface UserProfile {
  name: string;
  age: string;
  email: string;
  createdAt: number;
  updatedAt: number;
}

const PROFILE_PREFIX = 'hysa_profile_';
const ONBOARDED_PREFIX = 'hysa_onboarded_';

export function profileKey(userId: string): string {
  return PROFILE_PREFIX + userId;
}

export function onboardedKey(userId: string): string {
  return ONBOARDED_PREFIX + userId;
}

export function getProfile(userId: string): UserProfile | null {
  try {
    const raw = localStorage.getItem(profileKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    if (!parsed || typeof parsed.name !== 'string' || typeof parsed.age !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveProfile(userId: string, name: string, age: string, email: string): UserProfile {
  const now = Date.now();
  const existing = getProfile(userId);
  const profile: UserProfile = {
    name: name.trim(),
    age: age.trim(),
    email: email || existing?.email || '',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  localStorage.setItem(profileKey(userId), JSON.stringify(profile));
  localStorage.setItem(onboardedKey(userId), '1');
  return profile;
}

export function hasCompletedOnboarding(userId: string): boolean {
  try {
    return localStorage.getItem(onboardedKey(userId)) === '1' && getProfile(userId) !== null;
  } catch {
    return false;
  }
}

export function usernameInitial(name: string): string {
  return (name || '?').trim().charAt(0).toUpperCase();
}