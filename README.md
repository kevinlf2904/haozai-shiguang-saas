# 好在有食光｜SaaS 訂餐系統

好在有食光是面向台灣餐飲店家的多租戶 SaaS 訂餐平台。第一家 Pilot 店家為「老張麵店」。

## 產品設定
- 店家模式：SaaS，多租戶
- 上線策略：Pilot
- 店家網址：Subdomain（例如 `laozhang.haozai.tw`）
- 語系／幣別：繁體中文／TWD
- 技術：Next.js App Router、TypeScript、Supabase PostgreSQL + Auth、Vercel

## 開發狀態
目前已完成第一階段 Pilot 功能：顧客菜單與購物車、伺服器端價格重算及訂單建立、店家登入與訂單狀態管理、商品／分類管理、營業時間／公休／暫停接單、店家資料管理、訂單追蹤與店家新訂單提醒。第一位店家負責人初始化及會員邀請 API 已合併，但 Hosted Supabase Auth 邀請郵件與正式環境流程仍待隔離 Preview 驗收。

資料庫 migrations、RLS、結帳併發與目前 E2E 均以 disposable local PostgreSQL／Supabase 驗證。GitHub CI 通過不代表 hosted Supabase、Vercel Cron、DNS 或正式顧客流程已驗證。

**目前尚未正式上線。** 正式環境仍需設定 hosted Supabase、正式環境密鑰、Vercel Cron、trusted ingress、subdomain/DNS，並完成 hosted Preview 的顧客與店家端到端驗收。請勿將目前系統視為可接收真實訂單的正式服務。

## 本機啟動

1. 安裝 Node.js 20+。
2. 安裝相容版本的 Supabase CLI（目前 repository 的 `supabase/config.toml` 以 CLI v2 為驗證基準）。
3. 安裝依賴：`npm ci`。
4. 複製 `.env.example` 為 `.env.local`，填入本機 Supabase URL、anon key、service-role key，以及專用的 tracking HMAC key ring。不要在本機設定或使用 hosted Pilot 的 bootstrap secret。
5. 啟動本機 Supabase：`supabase start`。
6. 套用所有 timestamped migrations：`supabase db reset`。此命令會重設**本機 Supabase**資料庫；不可對 hosted／正式專案執行。
7. 執行 `supabase status -o env` 取得本機連線資訊，將其中的 `DB_URL` 設定到目前 shell（不要把包含金鑰的完整輸出貼到公開位置），再執行 `psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/seed/001_laozhang_pilot.sql`。
8. 啟動 Next.js：`npm run dev`。

若只執行 `npm run test:db`，該腳本使用 disposable localhost PostgreSQL，僅驗證基礎 migration 與 seed idempotency；完整 migrations、RLS、排程 SQL 與瀏覽器流程由 `.github/workflows/storefront-isolated-e2e.yml` 在隔離 Supabase 執行。

## 店家帳號初始化與會員邀請

第一位 Pilot 負責人只能透過 server-only bootstrap endpoint 初始化。必須在可信任伺服器環境設定 `PILOT_OWNER_BOOTSTRAP_TENANT_ID`（精確的 Pilot tenant UUID）及獨立高熵 `PILOT_OWNER_BOOTSTRAP_SECRET`（至少 32 bytes），再以 HTTPS 呼叫 `POST /api/merchant/bootstrap`，並在 `x-pilot-bootstrap-secret` header 提供該 secret、JSON body 提供負責人 email。資料庫會先以 singleton reservation 保留一次性初始化權，再建立 Auth 邀請；相同 email 的重試會沿用同一 reservation 並核對 Auth metadata，完成後才建立 owner membership。遇到網路結果不明時不會刪除 Auth user 或解除 reservation，避免誤刪已成功建立的負責人；應以相同 email 重試或由管理員核對狀態。成功後立即移除兩個 bootstrap 環境變數。不要把 secret 放入 URL、前端程式、工單或日誌。

登入後，店家負責人可透過 `/api/merchant/members` 管理會員 API：owner 可邀請 manager/staff；manager 僅可邀請 staff。兩者可查看會員；owner 可移除 manager/staff，manager 僅可移除 staff。邀請紀錄以店家與 email 唯一化，重試會檢查並補齊既有會員權限，不重複建立邀請。一般邀請不允許授予 owner。負責人移轉目前不支援，必須另行設計安全的移轉流程。目前已提供店家後台會員管理頁面與 API。

新店家可自行註冊（`/merchant/signup`），驗證 email 後送出開店申請，經平台管理員在 `/admin/applications` 審核通過才會對顧客公開。流程、資料庫設計與正式環境上線步驟見 [docs/merchant-self-signup.md](docs/merchant-self-signup.md)。

## 店內點餐 QR Code

- 店家後台「點餐 QR Code」（`/merchant/qr`，由「店家資料」進入）可列印櫃台海報（A4 一張）或各桌桌卡（A4 一頁四張），也可存成圖片。QR Code 由 `src/lib/qr-code.mjs` 在瀏覽器產生，不會把網址送到第三方服務，也不需要額外套件。
- 印出的網址是「開啟後台時的網域」加 `/store/<slug>`；桌卡多帶 `?table=<桌號>`，顧客掃了會自動選內用並填好桌號，仍可修改。桌號只是預填，不是驗證；送單時照常存進訂單。列印時輸入的桌號清單不會儲存。
- **已印出的 QR Code 會跟著網址失效**：更改 Netlify 站名或店家 slug 後要重印。加上自訂網域時，只要不改站名並保留原本的 `*.netlify.app`，舊的仍可使用。請在正式網站上列印，不要用預覽網址（頁面會提醒）。
- 正式網站若仍設為私人（Netlify 需登入），顧客掃了會打不開；張貼前要先改成公開，並用沒登入過的手機實測。
- 共用店內 Wi-Fi 的顧客算同一個網路，送單上限見「送單上限」。

## 環境變數

| 變數 | 用途 | 是否公開 |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase 專案 URL | 是 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon/publishable key | 是 |
| `SUPABASE_SERVICE_ROLE_KEY` | 伺服器端受限資料操作 | **否，僅可信任伺服器** |
| `PILOT_OWNER_BOOTSTRAP_TENANT_ID` | 一次性初始化指定 Pilot tenant | **否，server-only 設定** |
| `PILOT_OWNER_BOOTSTRAP_SECRET` | 一次性店主初始化授權 | **否，server-only** |
| `ORDER_TRACKING_HMAC_KEYS` | 訂單追蹤 token 的版本化 HMAC key ring | **否** |
| `ORDER_TRACKING_HMAC_ACTIVE_KEY_VERSION` | 新追蹤連結使用的 key version | **否** |
| `CRON_SECRET` | `/api/cron/order-retention` 排程端點驗證（Vercel Cron／受控手動呼叫） | **否** |
| `TRUSTED_CLIENT_IP_PROVIDER` | 結帳限流可信來源 IP 平台設定（`netlify` 或 `vercel`） | **否，server-only** |
| `NEXT_PUBLIC_APP_DOMAIN` | 公開應用程式網域設定 | 是 |

HMAC key 至少 32 bytes，且不得重用 Supabase service-role key、bootstrap secret 或 CRON secret。產生獨立隨機值可使用 `openssl rand -base64 48`。正式環境不得使用 `.env.example` 中的 placeholder。bootstrap 成功後必須立即移除 `PILOT_OWNER_BOOTSTRAP_TENANT_ID` 與 `PILOT_OWNER_BOOTSTRAP_SECRET`。

## 資料庫與 migration

Migration 位於 `supabase/migrations/`，依檔名時間順序執行。新增 schema 變更時請新增 migration，不要修改已部署環境可能已套用的舊 migration。正式執行前必須先在獨立測試 Supabase 專案驗證 migration、RLS、權限及回復策略。

`supabase/config.toml` 的 project id 是隔離本機測試設定，不代表已建立 hosted Supabase 專案。Repository 目前沒有 hosted migration 執行證據。

## 今日售完與暫停接單

- **今日售完**：商品管理的「今日售完」把 `products.sold_out_on` 設成台北時間的今天。菜仍顯示在顧客菜單（標示今日售完、不能加入），資料庫 trigger `private.reject_sold_out_order_items` 會擋下結帳；過了台北時間午夜自動恢復，不需要排程。「設為停售」（`is_available = false`）仍是下架，直到手動恢復。
- **停止接單**：營業時間外、公休日由 `create_public_order` 依台北時間自動拒單。接單頁上方可一鍵暫停／恢復（`PATCH /api/merchant/settings` 只改 `is_accepting_orders`）。
- Migration `20261222000100_product_sold_out_today.sql` 未套用前，程式會自動退回舊欄位，菜單照常運作，只是不顯示「今日售完」按鈕。

## 取餐時間

- 外帶顧客結帳時可選「盡快」（預設）或當天的取餐時間；內用不選時間。只接受當天，營業時間外仍不能下單。
- 可選時間的規則寫在 `src/lib/pickup-time.mjs`，資料庫 `private.is_pickup_time_allowed` 以同一套規則再檢查一次，**修改時兩邊要一起改**：每 15 分鐘一格、不早於「現在＋備餐時間」、不早於「該時段開店＋備餐時間」、在營業時段內且早於打烊。選好後有 5 分鐘寬限可填完資料。
- `store_settings.pickup_interval_minutes` 是間隔（10／15／20／30），設為 `NULL` 就關閉這家店的取餐時間選擇。店家在「營業設定」的「外帶取餐時間」自己調整；新店家與既有店家預設都是開放、15 分鐘一格。
- `orders.requested_pickup_at` 是顧客選的時間（`NULL` 為盡快），`orders.due_at` 是應出餐時間；接單頁「依出餐順序排列」先列待接單，再依 `due_at` 排製作中的單，選擇記在該裝置。
- Migration `20261222000200_order_pickup_time.sql` 未套用前，程式會自動退回舊欄位，點餐、接單與訂單查詢照常運作，只是不顯示取餐時間。
- 要停用時，在「營業設定」選「不開放」即可，不必動資料庫。若一定要退回舊的下單函式：先把所有店家的 `pickup_interval_minutes` 設為 `NULL`，再於同一個交易內 `drop function` 12 個參數的 `create_public_order`，並重新執行 `20261222000100_product_sold_out_today.sql`（可重複執行，會重建 11 個參數的版本與權限）。這樣做也會一併退回「送單上限」的舊規則（10 分鐘 20 筆）。新增的欄位保留即可。

## 購物車保留與再點一次

- 顧客選好的餐點存在自己瀏覽器的 `localStorage`，重新整理或關掉再開都還在，最後一次更動後 6 小時失效；上一次送出的餐點保留 90 天，購物車是空的時候可以按「再點一次」帶入，也可以按「清除紀錄」。
- 只存商品、規格、數量、單品備註，以及用來比對的品名與單價；**不存**稱呼、電話、桌號、整張訂單的備註。帶入時一律用當下的菜單重算：下架的不帶入並說明，售完或規格改過的在購物車標示（再點一次則不帶入並說明），改價用新價格並提醒。實際金額仍由資料庫計算。
- 送單途中頁面被關掉或重新整理時，再打開會先提醒「上一筆訂單可能已經送出」，請顧客向店家確認後選「有成立」（清空購物車）或「沒有成立」（可再送出），避免重複下單。同一支手機開兩個分頁時，購物車與這個提醒會同步。
- 規則在 `src/lib/cart.mjs`，顧客點餐頁與店內加單共用。

## 單品備註

- 顧客點餐頁與店內加單的每一項餐點都能各自寫備註（最多 100 字），接單頁與訂單查詢頁顯示在那道菜下面，「再點一次」會一起帶回。整張訂單的備註照舊。
- 同一道菜備註不同就分開列；一次點多份時，按「其中 1 份要分開寫」拆出一份。備註不影響價格。
- 存在 `order_items.note`，由 `create_public_order` 與 `create_merchant_order` 寫入。長度上限寫在 `src/lib/item-notes.mjs` 與 migration，**修改時兩邊要一起改**。
- 需要 migration `20261222000600_item_notes.sql`（新增一個欄位，並以相同參數重新宣告上述兩個函式，沒有刪除任何東西）。套用前畫面不顯示這個欄位，其他功能照常。要退回時，重新執行 `20261222000300_dine_in_order_limits.sql` 與 `20261222000400_merchant_manual_orders.sql` 裡的 `create or replace function` 即可，欄位保留；程式也要一起退回，否則備註會寫得進去卻存不到。

## 餐點好了通知客人

- 顧客在訂單查詢頁按「開啟通知」，店家按「通知取餐」時，那台裝置會跳一次通知。店家頁面會說明通知有沒有送出去。設定與限制見 [docs/push-notifications.md](docs/push-notifications.md)。
- 需要 migration `20261222000700_order_ready_notifications.sql`（新增一個資料表，並以相同參數重新宣告 `cleanup_public_order_retention`，沒有刪除任何東西）與推播金鑰。兩者缺一時不顯示按鈕，其他功能照常。

## 客人自己取消訂單

- 顧客在訂單查詢頁可以自己取消，條件是店家還沒接單、也還沒標記已付款。接單後頁面改為請顧客直接聯絡店家。店內加單沒有查詢連結，不適用。
- 由 `POST /api/orders/[token]/cancel` 以一次有條件的更新完成；客人按取消與店家按「接受訂單」同時發生時，先到資料庫的那一個成立，另一個不會改到訂單，畫面會說明原因。
- 接單頁顯示「客人取消」並提醒請勿製作，店家的推播也會更新。`orders.customer_cancelled_at` 記錄取消時間（店家取消的為 `NULL`），瀏覽器端沒有權限寫入。營業統計照舊算在已取消；已取消的訂單仍占「送單上限」的額度，避免反覆送單再取消。

## 店家公告

- 「營業設定」最上面的「店家公告」是顯示在點餐頁菜單上方的一句話（最多 60 字），可選「只顯示今天」（台北時間午夜後自動消失）或「一直顯示，直到我移除」。負責人與管理者可以改，和營業設定分開儲存。
- 存在 `store_settings.announcement` 與 `announcement_until`。長度上限寫在 `src/lib/announcement.mjs` 與 migration，**修改時兩邊要一起改**。內容是公開的，請不要寫顧客資料。
- 這兩項功能需要 migration `20261222000800_customer_cancel_and_announcement.sql`（只新增 3 個欄位，沒有刪除或修改任何資料）。套用前不顯示取消按鈕與公告設定，其他功能照常。要退回時只退程式即可，欄位保留。

## 店內加單

- 店家後台「訂單管理」的「＋ 店內加單」（`/merchant/orders/new`）讓店員輸入電話或現場點的餐，負責人、管理者與店員都能用。桌號、稱呼、電話、取餐時間都是選填；網路暫停接單或非營業時間也能加。
- 訂單直接是「已接單」，勾選「餐點已經給客人」則直接「已完成」，都會算進營業統計（輸入錯誤可在訂單管理按「作廢」，線上訂單完成後則不能取消），並另外列出店內加單的筆數與金額。`orders.source` 記錄來源：`online`、`phone`、`walk_in`。
- 由 `create_merchant_order`（只有伺服器能呼叫）再次確認是這間店的成員、重算價格，並擋下重複送出。它不受「送單上限」限制，也不占顧客的額度。計價規則與 `create_public_order` 相同，**修改計價時兩個函式要一起改**；`supabase/tests/016_merchant_manual_orders.sql` 會比對兩邊的結果。
- 需要 migration `20261222000400_merchant_manual_orders.sql`。套用前加單會顯示「還沒啟用」，其他功能照常。

## 菜色照片

- 「商品管理」可幫每道菜加一張照片（JPG／PNG／WebP）。瀏覽器先縮到最長邊 720px、約 150 KB 以內的 JPEG 再上傳，並去掉拍攝地點等附加資料；伺服器與 Storage 都再限制只收 JPEG、最大 500 KB。只有負責人與管理者能改，且只能改自己店的菜。
- 檔案放在 Supabase Storage 的公開 bucket `product-photos`，路徑是 `<店家>/<商品>/<隨機名稱>.jpg`，商品只記 `products.photo_path`。瀏覽器端沒有任何寫入或列出檔案的權限，一律經由 `/api/merchant/products/photo`。換照片或移除時會刪掉舊檔。
- Supabase 免費方案含 1 GB 儲存空間，流量每月未快取 5 GB、已快取 5 GB。每張約 0.15 MB，27 道菜約 4 MB。超過時會先通知，持續超量會限制服務，不會自動扣款。沒有使用需付費的圖片轉換功能。
- 需要 migration `20261222000500_product_photos.sql`（新增欄位並建立 bucket）。套用前不顯示照片按鈕，菜單照常。

## 送單上限

- 以「同一間店、同一個網路」計算，滾動 10 分鐘內：店家還沒接（或已取消）的訂單最多 30 筆，全部訂單最多 120 筆。店家接單後，那一筆就不再占 30 筆的額度，所以店內多桌共用 Wi-Fi 時，只要持續接單就不會被擋。
- 網路指對外的 IPv4 位址或 IPv6 的 /64 網段（`src/lib/trusted-client-ip.mjs` 的 `clientNetwork`），只保存雜湊。桌號是顧客可以自己改的，不拿來判斷。
- 同一支電話每 10 分鐘最多 5 筆，維持不變。超過任一上限都回 HTTP 429。
- 兩個數字寫在 `create_public_order`，要調整請新增 migration；營運頁「點餐 QR Code」的說明文字也要一起改。
- 上線順序：先套 `20261222000200_order_pickup_time.sql`，再套 `20261222000300_dine_in_order_limits.sql`（少了前者會直接報錯、不會改動資料庫），最後部署程式。先部署程式也能點餐，但套用前仍是原本 10 分鐘 20 筆的上限。要退回時，把 `20261222000200_order_pickup_time.sql` 裡 `create_public_order` 的那一段（從 `create function` 開始，不含前面的 `drop function`）改成 `create or replace function` 重新執行即可；新增的 `order_id` 欄位保留不影響。

## 資料保留排程

- **Netlify（Pilot NT$0 方案）**：`netlify/functions/order-retention.mjs` 設定為 Netlify Scheduled Function，於每日 03:17 UTC（台灣時間 11:17）執行共用清理邏輯（僅於 Production published deploy 自動觸發）。
- **Vercel（保留回復方案）**：`vercel.json` 維持每日 03:17 UTC 呼叫 `GET /api/cron/order-retention`。

部署環境必須設定獨立的 server-only `CRON_SECRET`（HTTP 排程端點使用）、Supabase URL 與 service-role key。排程只清理過期的 rate-limit hashes、checkout idempotency records 與沒用到的取餐通知裝置紀錄，不刪除訂單、餐點明細、顧客姓名、電話、備註或追蹤連結。

程式碼與隔離 SQL／單元測試已完成，不代表 Netlify Scheduled Function 或 Vercel Cron 已部署或曾在 hosted Supabase 成功執行。部署後仍須驗證授權拒絕、成功執行、失敗監控與租戶清理統計。

## 每日營業統計

- 店家後台「營業統計」（`/merchant/stats`）顯示某一天的訂單數、營業額、已收／未收款與熱賣菜色，預設今天，可往前查。只有負責人與管理者看得到，只讀自己店的訂單。
- 計算規則在 `src/lib/daily-stats.mjs`：以下單時間的台灣日期歸屬；已接單、製作中、可取餐、已完成才算營業額（不論是否付款），待接單與已取消另外列出；菜色金額含加購。
- 店內加單也算在內。不需要新的資料表，直接由 RLS 保護的 `orders`、`order_items` 即時計算。
- 頁面下方可以下載某個月的統計（`/api/merchant/stats/export`，權限相同）：每日營業額、菜色銷量或每筆訂單，CSV 檔，Excel 與 Google 試算表都能開。金額用同一個 `summarizeDailyOrders` 計算，和頁面一致；檔案不含顧客的稱呼、電話、桌號與備註，菜名若以 `=`、`+`、`-`、`@` 開頭會加上單引號，避免被當成公式執行。僅供店內對帳。

## 安全原則

- 不提交任何 API key、service-role key、HMAC secret、Cron secret、bootstrap secret、密碼或真實客戶資料。
- 前端只使用 Supabase anon/publishable key；service-role key 僅限可信任伺服器環境。
- 所有店家資料表以 tenant_id 隔離並啟用 RLS；資料庫權限是最終授權界線。
- RLS 用的 SECURITY DEFINER 輔助函式（`is_tenant_member`、`has_tenant_role`、`is_modifier_group_publicly_assigned`）放在不對外開放的 `private` schema，不能透過 `/rest/v1/rpc` 直接呼叫；新增這類函式也請放在 `private`，不要放 `public`，建立後要 `revoke all ... from public`，再明確 `grant execute` 給 anon、authenticated（API 角色沒有 `private` 的 USAGE，只能透過 RLS 規則間接呼叫）。修改既有輔助函式請用 `create or replace function private.<名稱>`；寫成 `public.` 會另外建立一個對外開放、但規則不會用到的新函式。
- 訂單金額必須由伺服器／資料庫依商品現價計算，不信任瀏覽器傳入價格。
- 訂單追蹤只保存 HMAC token hash，不保存原始 bearer token；追蹤連結應視同敏感憑證。
- 不要將正式 Supabase URL 放入 `TEST_DATABASE_URL`，也不要對正式資料庫執行本機測試腳本或 `supabase db reset`。
