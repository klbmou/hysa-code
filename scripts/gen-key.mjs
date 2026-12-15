#!/usr/bin/env node
/**
 * Generate a 32-byte (256-bit) hex key for HYSA_NAGHAM_API_KEYS.
 *
 * Usage:
 *   node scripts/gen-key.mjs
 *
 * Put the output in the BACKEND environment only:
 *   $env:HYSA_NAGHAM_API_KEYS = "<key>[,<key2>...]"
 *
 * Never commit the key, never put it in .env files that are tracked, and never
 * embed it in a web or mobile bundle. External apps hold it server-side (e.g.
 * a Render environment variable) and call the tunnel from their backend.
 */
import { randomBytes } from 'node:crypto';

console.log(randomBytes(32).toString('hex'));
