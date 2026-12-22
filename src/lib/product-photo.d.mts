export const PHOTO_BUCKET: string;
export const PHOTO_MAX_BYTES: number;
export function isJpeg(bytes: Uint8Array): boolean;
export function newPhotoPath(tenantId: string, productId: string, id?: string): string;
export function photoUrl(supabaseUrl: string | undefined, path: string | null | undefined): string | null;
