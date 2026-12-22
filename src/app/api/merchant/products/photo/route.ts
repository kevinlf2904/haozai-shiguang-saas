import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isColumnMissing } from "@/lib/optional-columns.mjs";
import { isJpeg, newPhotoPath, PHOTO_BUCKET, PHOTO_MAX_BYTES, photoUrl } from "@/lib/product-photo.mjs";

export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (message: string, status: number) => NextResponse.json({ error: message }, { status });
const notReady = () => fail("照片功能還沒啟用（資料庫尚未更新），請稍後再試。", 503);

/**
 * Checks that the signed-in user is an owner or manager of the store and that the
 * dish belongs to it. Files are written with the service role afterwards, so
 * nothing may touch Storage before this has passed.
 */
async function authorizeDish(tenantId: unknown, productId: unknown) {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return { response: fail("請先登入店家管理帳號。", 401) };
  if (typeof tenantId !== "string" || !UUID.test(tenantId) || typeof productId !== "string" || !UUID.test(productId)) {
    return { response: fail("店家或商品識別碼格式錯誤。", 400) };
  }
  const { data: membership } = await supabase.from("memberships").select("role")
    .eq("tenant_id", tenantId).eq("user_id", user.id).maybeSingle();
  if (membership?.role !== "owner" && membership?.role !== "manager") {
    return { response: fail("只有店家負責人或管理者可以修改菜單。", 403) };
  }
  const { data: dish, error } = await supabase.from("products").select("id,tenant_id,photo_path")
    .eq("id", productId).eq("tenant_id", tenantId).maybeSingle();
  if (isColumnMissing(error, "photo_path")) return { response: notReady() };
  if (error || !dish) return { response: fail("找不到商品或沒有修改權限。", 404) };
  return { supabase, dish: dish as { id: string; tenant_id: string; photo_path: string | null } };
}

type Authorized = { supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>; dish: { id: string; tenant_id: string; photo_path: string | null } };

/**
 * Points the dish at `path`, only if nobody changed its photo meanwhile. RLS applies.
 * "unknown" means the answer was lost, so the dish may already use the new path.
 */
async function setPhotoPath({ supabase, dish }: Authorized, path: string | null): Promise<"saved" | "changed" | "unknown"> {
  const update = supabase.from("products").update({ photo_path: path }).eq("id", dish.id).eq("tenant_id", dish.tenant_id);
  const { data, error } = await (dish.photo_path === null ? update.is("photo_path", null) : update.eq("photo_path", dish.photo_path))
    .select("id").maybeSingle();
  if (!error) return data ? "saved" : "changed";
  const { data: current, error: readError } = await supabase.from("products").select("photo_path").eq("id", dish.id).maybeSingle();
  if (readError || !current) return "unknown";
  return current.photo_path === path ? "saved" : "changed";
}

const photoFailures = {
  changed: () => fail("照片沒有更新成功，請重新整理後再試。", 409),
  unknown: () => fail("還不確定照片有沒有更新，請重新整理看看。", 503),
};

/** A leftover file only takes a little space, so failing to delete one is logged, not reported. */
async function removeFile(path: string | null) {
  if (!path) return;
  try {
    const { error } = await createSupabaseAdminClient().storage.from(PHOTO_BUCKET).remove([path]);
    if (error) console.warn("product_photo_cleanup_failed", JSON.stringify({ path }));
  } catch {
    console.warn("product_photo_cleanup_failed", JSON.stringify({ path }));
  }
}

export async function POST(request: NextRequest) {
  // Refuse a large body before reading it; the form itself adds a little to the file.
  if (Number(request.headers.get("content-length") || 0) > PHOTO_MAX_BYTES + 10_000) return fail("照片太大，請換一張。", 413);
  let form: FormData;
  try { form = await request.formData(); } catch { return fail("請確認送出的照片。", 400); }
  const authorized = await authorizeDish(form.get("tenantId"), form.get("productId"));
  if (authorized.response) return authorized.response;
  const { dish } = authorized;

  const file = form.get("photo");
  if (!(file instanceof File) || file.size === 0) return fail("請選擇一張照片。", 400);
  if (file.size > PHOTO_MAX_BYTES) return fail("照片太大，請換一張。", 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isJpeg(bytes)) return fail("只接受 JPEG 照片。", 415);

  const path = newPhotoPath(dish.tenant_id, dish.id);
  let uploadFailed = true;
  try {
    const { error } = await createSupabaseAdminClient().storage.from(PHOTO_BUCKET)
      .upload(path, bytes, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
    uploadFailed = Boolean(error);
    if (error) console.error("product_photo_upload_failed", JSON.stringify({ message: error.message.slice(0, 200) }));
  } catch {
    console.error("product_photo_upload_failed", JSON.stringify({ message: "storage_unavailable" }));
  }
  if (uploadFailed) return fail("照片上傳失敗，請稍後再試。", 503);

  const outcome = await setPhotoPath(authorized, path);
  if (outcome === "changed") await removeFile(path);
  if (outcome !== "saved") return photoFailures[outcome]();
  await removeFile(dish.photo_path);
  return NextResponse.json({ photoUrl: photoUrl(process.env.NEXT_PUBLIC_SUPABASE_URL, path) }, { status: 201 });
}

export async function DELETE(request: NextRequest) {
  let body: { tenantId?: unknown; productId?: unknown };
  try { body = await request.json() as typeof body; } catch { return fail("請確認送出的資料格式。", 400); }
  const authorized = await authorizeDish(body?.tenantId, body?.productId);
  if (authorized.response) return authorized.response;
  if (authorized.dish.photo_path !== null) {
    const outcome = await setPhotoPath(authorized, null);
    if (outcome !== "saved") return photoFailures[outcome]();
    await removeFile(authorized.dish.photo_path);
  }
  return NextResponse.json({ photoUrl: null });
}
