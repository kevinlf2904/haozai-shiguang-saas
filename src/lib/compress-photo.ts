import { PHOTO_MAX_BYTES } from "./product-photo.mjs";

// Menu cards are small, so photos are kept small too: quicker for customers on a
// phone, and the free Supabase allowance lasts longer.
const MAX_SIDE = 720;
const TARGET_BYTES = 150_000;
const QUALITIES = [0.82, 0.7, 0.55];

function loadImage(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("這個檔案打不開，請改用 JPG 或 PNG 照片。")); };
    image.src = url;
  });
}

/**
 * Shrinks a photo in the browser and saves it again as JPEG. Drawing it anew also
 * drops everything else in the file, such as the place where it was taken.
 */
export async function compressPhoto(file: File): Promise<Blob> {
  const image = await loadImage(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("這個瀏覽器無法處理照片，請換一個瀏覽器。");
  // JPEG has no transparency; without this a transparent PNG turns black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  let result: Blob | null = null;
  for (const quality of QUALITIES) {
    result = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
    if (result && result.size <= TARGET_BYTES) break;
  }
  if (!result || result.type !== "image/jpeg" || result.size > PHOTO_MAX_BYTES) throw new Error("這張照片無法處理，請換一張。");
  return result;
}
