import { Capacitor } from '@capacitor/core';
import { createNativePlatform } from './native.ts';
import type { PlatformAdapter } from './types.ts';
import { createWebPlatform } from './web.ts';

export type { ExportFilePayload, PlatformAdapter, SharePayload } from './types.ts';

export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export const platform: PlatformAdapter = isNativePlatform()
  ? createNativePlatform()
  : createWebPlatform();
