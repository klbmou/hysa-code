import type { Persona } from './types.js';
import { codingPersona } from './coding.js';
import { naghamPersona } from './nagham.js';

const PERSONAS: Record<string, Persona> = {
  coding: codingPersona,
  nagham: naghamPersona,
};

export const DEFAULT_PERSONA_ID = 'coding';

/** Resolve a persona server-side by id. Unknown ids fall back to coding. */
export function getPersona(id: string | null | undefined): Persona {
  const key = (id || '').trim().toLowerCase();
  return PERSONAS[key] || PERSONAS[DEFAULT_PERSONA_ID];
}

/** Resolve a persona or return undefined when the id is unknown. */
export function findPersona(id: string | null | undefined): Persona | undefined {
  const key = (id || '').trim().toLowerCase();
  return PERSONAS[key];
}

export function listPersonas(): Persona[] {
  return Object.values(PERSONAS);
}
