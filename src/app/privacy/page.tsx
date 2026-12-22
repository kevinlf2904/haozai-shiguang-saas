import type { Metadata } from "next";
import Link from "next/link";
import { LEGAL_CONTACT_EMAIL, LEGAL_LAST_UPDATED, LEGAL_OPERATOR_NAME, LEGAL_PAGES_DRAFT } from "@/lib/legal";
import { BrandName } from "@/app/_components/brand-name";

export const metadata: Metadata = { title: "隱私權政策｜好在有食光" };

export default function PrivacyPage() {
  return <main className="legal">
    <Link href="/" className="brand"><BrandName /></Link>
    <h1>隱私權政策</h1>
    <p className="legal-meta">最後更新：{LEGAL_LAST_UPDATED}</p>
    {LEGAL_PAGES_DRAFT && <p className="legal-draft" role="note">本頁為草稿，內容將於正式開放前確認。</p>}

    <p>好在有食光（以下稱「本平台」）由{LEGAL_OPERATOR_NAME}營運。本政策依個人資料保護法說明我們蒐集哪些資料、如何使用與保存，以及您的權利。</p>

    <h2>一、蒐集的資料</h2>
    <ul>
      <li><strong>顧客點餐：</strong>稱呼、聯絡電話、取餐方式與取餐時間、內用桌號、備註（整張訂單與個別餐點）與訂購的餐點內容。您以電話或現場點餐時，店家也可能代為輸入這些資料。</li>
      <li><strong>防止濫用：</strong>送單時的連線 IP 與電話號碼，會先經過單向加密（雜湊）再保存，用於限制短時間內大量送單。</li>
      <li><strong>店家帳號：</strong>店家登入用的 email、店家名稱、電話、地址等店家資料；若店家開啟新訂單通知，會保存瀏覽器提供的通知訂閱資訊、登入的 email 與瀏覽器與裝置系統資訊。</li>
      <li><strong>取餐通知：</strong>您在訂單進度頁開啟通知時，會保存瀏覽器提供的通知訂閱資訊，只用來在那筆訂單的餐點備妥時通知您一次。</li>
      <li><strong>瀏覽器儲存：</strong>點餐頁會在您的瀏覽器暫存送單識別碼，避免重複送單；也會記住還沒送出的購物車（最後一次更動後 6 小時內）與上一次點的餐點（90 天內，可在點餐頁清除），只記餐點名稱、規格、數量、個別餐點的備註、當時的價格與時間，不含稱呼、電話、桌號與整張訂單的備註；店家後台使用登入所需的 Cookie。本平台目前沒有使用廣告或追蹤用的 Cookie。</li>
    </ul>

    <h2>二、使用目的</h2>
    <p>處理與完成訂單、讓店家聯絡您或通知取餐、提供訂單進度查詢、供店家查帳、處理消費爭議與營業統計，以及防止濫用與維護系統安全。我們不會出售您的個人資料，也不會用於行銷。</p>

    <h2>三、資料的提供對象</h2>
    <ul>
      <li>您下單的店家：可在店家後台看到您的稱呼、電話與訂單內容，用於處理訂單、查帳、處理消費爭議與營業統計。</li>
      <li>系統服務供應商：本平台使用雲端主機（Netlify）與資料庫（Supabase）處理與存放資料。資料庫位於日本東京，網站主機位於美國，因此您的資料會傳輸並存放於中華民國境外。</li>
      <li>推播服務：您開啟通知時，通知會經由瀏覽器廠商（例如 Google、Apple）的推播服務送到您的裝置。給顧客的取餐通知只顯示店名與訂單編號，點開會進入您的訂單進度頁；給店家的新訂單通知另有金額與取餐時間，不含顧客的稱呼與電話。</li>
      <li>寄信服務：寄送店家帳號的驗證、邀請與重設密碼信時，會使用 Google 的郵件服務；系統不會寄信給點餐的顧客。</li>
      <li>依法令或主管機關要求提供時。</li>
    </ul>

    <h2>四、保存期間</h2>
    <ul>
      <li>防止濫用的 IP 與電話雜湊：保存 24 小時，之後由每日排程刪除，最長約 2 天。</li>
      <li>防止重複送單的紀錄：保存 7 天，之後由每日排程刪除，最長約 8 天。</li>
      <li>取餐通知的訂閱資訊：通知送出或訂單取消後即刪除，最長約 2 天。</li>
      <li>訂單資料（含稱呼、電話與備註）：自下單日起保存 2 年，供店家查帳與處理爭議；期滿後刪除稱呼、電話與備註，餐點與金額紀錄可能保留供統計。</li>
      <li>店家帳號與店家資料：使用本服務期間保存；店家可來信要求刪除。新訂單通知的訂閱資訊在關閉通知後刪除。</li>
    </ul>

    <h2>五、您的權利</h2>
    <p>依個人資料保護法第 3 條，您可以請求查詢、閱覽、製給複本、補充或更正、停止蒐集處理利用，或刪除您的個人資料。請來信 <a href={`mailto:${LEGAL_CONTACT_EMAIL}`}>{LEGAL_CONTACT_EMAIL}</a>，或聯絡您下單的店家協助轉達。若您不提供稱呼與電話，將無法完成線上點餐。</p>

    <h2>六、資料安全</h2>
    <p>我們以存取權限控管、資料傳輸加密等方式保護資料。訂單查詢連結是專屬憑證，請勿轉傳給他人。</p>

    <h2>七、政策修改</h2>
    <p>本政策修改時會更新本頁的「最後更新」日期。</p>

    <nav className="legal-nav"><Link href="/terms">服務條款</Link><Link href="/">回首頁</Link></nav>
  </main>;
}
