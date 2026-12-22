// 菜色照片: file rules shared by the upload API and the browser. The bucket itself
// (migration 20261222000500_product_photos.sql) enforces the same type and size.

export const PHOTO_BUCKET = "product-photos";
/** Largest file accepted; the browser shrinks photos to well below this first. */
export const PHOTO_MAX_BYTES = 512_000;

/** True when the bytes start and end like a JPEG file, whatever the upload claims to be. */
export function isJpeg(bytes) {
  return bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
}

/** A new name for every upload, so browsers and the CDN may keep a photo for good. */
export function newPhotoPath(tenantId, productId, id = crypto.randomUUID()) {
  return `${tenantId}/${productId}/${id}.jpg`.toLowerCase();
}

/** Public address of a photo, or null when the dish has none. */
export function photoUrl(supabaseUrl, path) {
  return supabaseUrl && path ? `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/${PHOTO_BUCKET}/${path}` : null;
}
