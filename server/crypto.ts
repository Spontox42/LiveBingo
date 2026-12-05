import crypto from 'node:crypto';
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../shared/protocol.ts';

/**
 * Hache une clé haute entropie (adminKey ou playerSecret) avec un sel aléatoire de 16 octets.
 * Format: "sha256$<saltHex>$<digestHex>"
 */
export function hashToken(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.createHash('sha256').update(`${salt}:${secret}`).digest('hex');
  return `sha256$${salt}$${digest}`;
}

export function verifyToken(secret: string | undefined, storedHash: string): boolean {
  if (!secret || typeof secret !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'sha256') return false;
  const [, salt, expectedHex] = parts;
  const actualDigest = crypto.createHash('sha256').update(`${salt}:${secret}`).digest();
  const expectedDigest = Buffer.from(expectedHex, 'hex');
  if (actualDigest.length !== expectedDigest.length) return false;
  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

export function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    const idx = crypto.randomInt(0, ROOM_CODE_ALPHABET.length);
    code += ROOM_CODE_ALPHABET[idx];
  }
  return code;
}

export function generateAdminKey(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function generateEventId(): string {
  return crypto.randomUUID();
}
