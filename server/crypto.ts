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

/**
 * Hache un mot de passe de salle choisi par un humain via scrypt (résistant au cassage hors ligne).
 * Format: "scrypt$<saltHex>$<derivedKeyHex>"
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyToken(secret: string | undefined, storedHash: string): boolean {
  if (!secret || typeof secret !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [algo, salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;

  const expectedDigest = Buffer.from(expectedHex, 'hex');
  if (algo === 'sha256') {
    const actualDigest = crypto.createHash('sha256').update(`${salt}:${secret}`).digest();
    if (actualDigest.length !== expectedDigest.length) return false;
    return crypto.timingSafeEqual(actualDigest, expectedDigest);
  }
  if (algo === 'scrypt') {
    const actualDigest = crypto.scryptSync(secret, salt, expectedDigest.length);
    if (actualDigest.length !== expectedDigest.length) return false;
    return crypto.timingSafeEqual(actualDigest, expectedDigest);
  }
  return false;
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
