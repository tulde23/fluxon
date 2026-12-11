import { extname } from 'node:path';

/** What fluxon.yaml's `icon:` may name: pictures a page can draw (projectIcon.ts). */
export const IconTypes = ['.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.gif'] as const;

export const isIconType = (file: string): boolean => (IconTypes as readonly string[]).includes(extname(file).toLowerCase());
