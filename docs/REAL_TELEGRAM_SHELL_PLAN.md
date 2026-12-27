# طرح معماری: استفاده از پوسته واقعی و متن‌باز تلگرام (`Ajaxy/telegram-tt`) روی نشست زنده ایتا وب

> **وضعیت سند:** پیش‌نویس برای بررسی و تأیید شما (قبل از تغییر هر خط کد در پروژه)  
> **مرجع بررسی‌شده:** `https://github.com/Ajaxy/telegram-tt` — نسخه واقعی **`13.0.8`** (شاخه پیش‌فرض `master`، آخرین بروزرسانی `2026-12-26`، بررسی‌شده به صورت سبک از طریق GitHub API بدون دانلود یا بیلد سنگین روی سیستم شما)  
> **مرجع رمزنگاری دست‌نخورده:** `vendor/ciphergap/` (`alisharify7/CipherGap` نسخه `1.9.0` — **Zero-Touch**)

---

## ۱. خلاصه اجرایی و قوانین سخت پروژه

به‌جای پوسته‌سازی با CSS روی صفحه `web.eitaa.com`، در این معماری **خودِ رابط کاربری واقعی Telegram Web A (`Ajaxy/telegram-tt`)** با تمام انیمیشن‌ها، چیدمان‌ها، تایپوگرافی، `MediaViewer`، منوها و حس‌وحال بومی تلگرام به‌عنوان **Frontend اصلی** بالا می‌آید و فقط **لایه شبکه/ارتباطی آن (`gramjs` / Worker)** با یک پل ارتباطی به نام **`Eitaa Transport Bridge`** جایگزین می‌شود.

اصول ثابت:
1. **عدم دستکاری پوشه‌های مرجع (`Zero-Touch`):** نه `vendor/ciphergap/` و نه `vendor/telegram-tt/` مستقیماً ویرایش نمی‌شوند تا آپدیت‌های بعدی هر دو مخزن (از جمله همگام‌سازی خودکار ۳ روزه `sync-upstream.mjs`) بدون تداخل کار کنند.
2. **صفر بیلد سنگین روی سیستم شما:** از آنجا که `telegram-tt` نسخه `13.0.8` دارای ۴۱ dependency و ۶۳ devDependency است و با **Vite** بیلد می‌شود، **هیچ `npm install`، `vite build` یا `Gradle` روی سیستم شما اجرا نمی‌شود.** فایل‌های پیکربندی و سورس آماده می‌شوند و بیلد نهایی روی GitHub Actions (یا هر محیط دلخواه شما) انجام خواهد شد.
3. **بدون مهندسی معکوس APK بسته ایتا:** تمام ارتباط‌ها صرفاً از طریق نشست رسمی کاربر در `https://web.eitaa.com` انجام می‌شود و تمام درخواست‌های پس‌زمینه از فیلتر سخت‌گیرانه **`RateLimitGuard`** عبور می‌کنند.

---

## ۲. ساختار واقعی `Ajaxy/telegram-tt` و نقطه تعویض تمیز (Single Clean Seam)

بررسی فایل‌های واقعی نسخه `13.0.8` نشان می‌دهد که کل رابط کاربری `telegram-tt` (مبتنی بر `Teact` + `Vite`) تنها از طریق **یک فایل مرزی واحد** با لایه شبکه و `GramJS` صحبت می‌کند:

- **فایل مرزی:** `src/api/gramjs/index.ts`
- **توابع صادرشده:**
  - `initApi`, `prepareApiWorker`, `closeApi`, `reconnectApi`
  - `callApi`, `cancelApiProgress`, `cancelApiProgressMaster`, `callApiLocal`
  - `handleMethodCallback`, `handleMethodResponse`
  - `updateFullLocalDb`, `updateLocalDb`, `setShouldEnableDebugLog`
- **سایر بخش‌های مرتبط در `telegram-tt`:**
  - `src/api/gramjs/worker/` (`connector.ts`, `worker.ts`, `types.ts`) — پل ارتباطی Main Thread با Web Worker
  - `src/api/gramjs/methods/` — ۳۳ فایل ماژولار شامل `chats.ts`, `messages.ts`, `users.ts`, `media.ts`, `reactions.ts`, `stories.ts`, `calls.ts`, `settings.ts`, `auth.ts` و ماژول‌های نامربوط تلگرام مثل `wallet.ts`, `tonConnect.ts`, `stars.ts`, `fragment.ts`, `payments.ts`
  - `src/api/types/` — قرارداد تایپ‌های نرمال‌شده UI (`ApiChat`, `ApiMessage`, `ApiUser`, `ApiUpdate`, `ApiPeer`, `ApiMedia` و ...)

### معماری پیشنهادی Zero-Touch دوگانه

```mermaid
flowchart TB
    subgraph UI["لایه نمایشی (بدون تغییر مستقیم در vendor/)"]
        TT["vendor/telegram-tt/ (GPL-3.0-or-later)\nTeact UI واقعی + انیمیشن‌ها + RTL فارسی"]
    end

    subgraph BUILD["نقطه تعویض در apps/tg-shell/vite.eitaa.config.ts"]
        ALIAS["Vite resolve.alias:\n'src/api/gramjs' → 'packages/eitaa-transport/'"]
    end

    subgraph BRIDGE["لایه ترجمه و محافظت (کد خودمان)"]
        ET["packages/eitaa-transport/\nEitaaTransportConnector + Method Routers\n+ ApiUpdate Emitter"]
        GUARD["packages/core-guard/\nRateLimitGuard (1 req / 5s + jitter)\nCircuit Breaker + IndexedDB TTL"]
        PLUG["packages/plugins/*\ncloud-sync · reactions · comments\nstories · voice-ai · secret-chat-enhancer"]
        CG["vendor/ciphergap/ (AGPL-3.0, Zero-Touch)\nML-KEM-768 + P-256 · CGP|2 · .cgpe"]
    end

    subgraph HOST["نشست رسمی ایتا (Eitaa Host Session)"]
        WEB["https://web.eitaa.com\nتب/پنجره افزونه MV3 یا WebView دوم اندروید\n+ packages/upstream-bridge/"]
    end

    subgraph EDGE["سرویس اختیاری بدون متن ساده"]
        CF["packages/edge-reactions/\nCloudflare Workers + D1 (یا Supabase)"]
    end

    TT --> ALIAS --> ET
    ET --> GUARD
    ET --> PLUG
    ET --> CG
    GUARD <-->|"chrome.runtime / MessagePort\nیا Android WebMessageListener"| WEB
    PLUG -.->|"فقط هش SHA-256"| CF
```

### نحوه بالا آوردن UI و پل‌زدن امن به `web.eitaa.com`

1. **در پیکربندی Vite خارجی (`apps/tg-shell/vite.eitaa.config.ts`):** هیچ فایلی داخل `vendor/telegram-tt/` دستکاری نمی‌شود؛ فقط با `resolve.alias`، ایمپورت‌های `src/api/gramjs` به `packages/eitaa-transport/src/index.ts` هدایت می‌شوند و فایل‌های نامربوط تلگرام (کیف‌پول، TON، Stars، Fragment، Payments) به stubهای بدون خطا و بدون درخواست شبکه وصل می‌شوند.
2. **اتصال به نشست زنده `web.eitaa.com` (رعایت Same-Origin Policy):**
   - **نسخه افزونه مرورگر (Chrome / Firefox MV3):** پوسته واقعی `telegram-tt` در یک صفحه داخلی امن افزونه (`chrome-extension://<id>/app.html` یا `moz-extension://...`) باز می‌شود. نشست رسمی `https://web.eitaa.com` در یک تب همراه باز است و از طریق `chrome.runtime` / `Port` امن (با بررسی دقیق `sender.id === chrome.runtime.id`) به **`packages/upstream-bridge/`** در تب ایتا پیام می‌دهد. هیچ کوکی یا توکن نشستی از تب ایتا خارج نمی‌شود.
   - **نسخه اندروید (WebView APK):** دقیقاً مطابق الگوی امن `MainActivity.java`، دو WebView جداگانه وجود دارد: WebView اول (`appassets.androidplatform.net`) پوسته واقعی `telegram-tt` را اجرا می‌کند و WebView دوم نشست رسمی `https://web.eitaa.com` را نگه می‌دارد؛ ارتباط بین این دو فقط از طریق `WebViewCompat.addWebMessageListener` (بدون `addJavascriptInterface`) و با بررسی دقیق `origin` و `mainFrame` انجام می‌شود.
3. **پشتیبانی از RTL فارسی:** از آنجا که `telegram-tt` خودش فایل‌های زبان و چیدمان RTL و `dir="auto"` دارد، فونت محلی `Vazirmatn` (که همین الان در `vendor/ciphergap/CipherGap/assets/fonts/` موجود است) مستقیماً به آن تزریق می‌شود — هیچ درخواست فونت خارجی نداریم.

---

## ۳. نقشه فازبندی اتصال بخش‌های `telegram-tt`

| فاز | ماژول / پوشه واقعی در `telegram-tt` | متدهای `src/api/gramjs/methods/` | نحوه اتصال در `Eitaa Transport Bridge` |
| --- | --- | --- | --- |
| **فاز ۱ (هسته اصلی / MVP)** | `src/components/auth/` | `auth.ts`, `client.ts` | به‌جای فرم شماره تلگرام، صفحه خوش‌آمد فارسی نمایش می‌دهد و وضعیت لاگین تب/وب‌ویو `web.eitaa.com` را می‌خواند. با تشخیص لاگین موفق، `ApiUpdate` نوع `updateAuthorizationState: 'authorizationStateReady'` ارسال می‌کند. |
| **فاز ۱** | `src/components/left/` | `chats.ts`, `users.ts`, `topPeers.ts` | خواندن لیست چت‌های بارگذاری‌شده، نام، آواتار محلی، آخرین پیام و شمارنده خوانده‌نشده از نشست زنده `web.eitaa.com` (مشاهده منفعلانه بدون Polling). جستجوی محلی روی کش `IndexedDB`. |
| **فاز ۱** | `src/components/middle/` | `messages.ts`, `media.ts` | باز کردن گفتگو، نمایش حباب‌های پیام (متن، ریپلای، عکس، فایل، صوت، ویس)، ارسال متن و فایل از طریق `UpstreamBridge.sendEitaaText` / `sendEitaaFile` با حفظ پیش‌نویس و بررسی شناسه چت. |
| **فاز ۱** | `src/components/mediaViewer/` | `media.ts` (`downloadMedia`) | اتصال دانلود مدیا به `CacheStorage` محلی ایتا (`cachedFiles`) و پل دانلود Blob ایمن در `vendor/ciphergap/CipherGap/content/main_world_bridge.js`. |
| **فاز ۱** | هدر `middle/` و پنل `right/` | (اکستنشن داخلی شل) | افزودن دکمه **«گفتگوی امن / Secret Chat»**، نشانگر وضعیت قفل و تایید کد ۱۸ رقمی **SAS** متصل به موتور `vendor/ciphergap/`. |
| **فاز ۲ (پلاگین‌های سرورلس)** | واکنش‌ها در `middle/` | `reactions.ts` | اتصال به `reactions-plugin`: حالت اول **Cloudflare Workers + D1** (با fallback به Supabase؛ ارسال فقط هش SHA-256) و حالت دوم **In-Band Fallback** (ریپلای ایموجی با تگ نامرئی و جمع‌کردن به شکل pillهای واقعی تلگرام). |
| **فاز ۲** | بخش کامنت / Thread در `middle/` و `right/` | `messages.ts` (بخش `replies` / `thread`) | اتصال به `comments-plugin`: تشخیص گروه گفتگو از بیو کانال (`💬 @group`) و بارگذاری **فقط با کلیک صریح کاربر** از طریق `RateLimitGuard` (کش ۵ دقیقه‌ای). |
| **فاز ۲** | `src/components/story/` | `stories.ts` | اتصال به `stories-plugin`: نوار حلقه‌ای استوری واقعی تلگرام، انتشار در کانال استوری شخصی (حداکثر ۲ مگابایت، کمک‌حذف ۲۴ ساعته)، بررسی فقط هنگام اجرا یا کشیدن دستی با **TTL سخت‌گیرانه ۱۵ دقیقه** برای هر کانال. |
| **فاز ۳ (هوش مصنوعی و ایتا)** | دکمه تبدیل ویس در `middle/` | `messages.ts` (`transcribeAudio`) | اتصال به `voice-ai-plugin`: حفظ خروجی AI بومی ایتا + موتور آفلاین فارسی (`whisper-wasm` / `sherpa-onnx`) با دکمه مقایسه دوگانه (**Dual-View**) و استودیو بازنویسی متن **BYOK** (Gemini / OpenAI-compatible / Ollama محلی). |
| **فاز ۳** | پنل تنظیمات `left/` + تب اکسپلور | `settings.ts`, `account.ts` | اتصال تنظیمات غیرمحرمانه به `cloud-sync-plugin` (`ESSDB1|` فشرده در پیام‌های ذخیره‌شده با debounce ۳۰ تا ۶۰ ثانیه) + دکمه باز کردن **اکسپلور بومی ایتا**. |
| **فاز ۳** | `src/components/calls/` | `calls.ts` (Stub + Redirect) | هیچ VoIP اختصاصی ساخته نمی‌شود؛ کلیک روی تماس، تماس بومی را در `web.eitaa.com` باز می‌کند. |
| **غیرفعال (Stub تمیز)** | `payment/`, `gili/` و بخش‌های کریپتو | `wallet.ts`, `tonConnect.ts`, `stars.ts`, `fragment.ts`, `payments.ts`, `bots.ts` | بازگرداندن مقادیر امن/خالی و غیرفعال‌سازی دکمه‌ها از طریق flag تنظیمات، بدون حذف یا تغییر فایل‌های `vendor/telegram-tt/`. |

> **نکته صادقانه درباره محدودیت داده‌های DOM در `web.eitaa.com`:** در فاز ۱ که هیچ مهندسی معکوس پروتکل بسته انجام نمی‌دهیم، `UpstreamBridge` بر داده‌های واقعی رندرشده و `CacheStorage` مرورگر تکیه می‌کند. بنابراین اسکرول بسیار عمیق تاریخچه، دریافت پیام‌های چت‌های بازنشده یا اطلاعات متادیتای غنی ممکن است نسبت به MTProto واقعی تلگرام محدودتر باشد یا فقط پس از باز شدن آن چت توسط کاربر بارگذاری شود (که در عین حال به نفع ضد-محدودیت / Anti-Rate-Limit ایتاست!).

---

## ۴. معماری سکرت چت + حالت مخفی اختیاری (`Stealth Container`)

### الف) اتصال رابط سکرت چت واقعی تلگرام به `vendor/ciphergap/`

1. تمام عملیات کلیدسازی، تبادل کلید، رمزنگاری متن و فایل و Ratchet روزانه **۱۰۰٪ در `vendor/ciphergap/`** باقی می‌مانند (`ML-KEM-768 + P-256`, `CGP|2`, `.cgpe` v2, `cgfs1`).
2. `Eitaa Transport Bridge` هنگام دریافت پیام خام از `web.eitaa.com`:
   - اگر پیام یک بسته `CGP|2` یا تبادل کلید (`cg-hybrid-start:` / `cg-hybrid-ack:` / `cg-group-hybrid-*`) بود، پیش از تحویل به UI `telegram-tt` آن را از لایه `CipherGap` عبور می‌دهد و متن رمزگشایی‌شده را با نشانگر `isEncrypted: true` و وضعیت اعتماد (`verified` / `unverified` / `changed`) در مدل `ApiMessage` قرار می‌دهد.
   - اگر کاربر روی پیام‌رسان `web.eitaa.com` قفل خودتخریبی تعیین کرده باشد، تایمر واقعی تلگرام (`selfDestruct`) روی همان حباب نمایش داده می‌شود.
   - در اندروید، هنگام باز بودن چت امن یا وجود پیام رمزگشایی‌شده، `FLAG_SECURE` به‌صورت خودکار فعال می‌شود (قابل تنظیم توسط کاربر).

### ب) طراحی گزینه اختیاری «حالت مخفی / `Stealth Container`» (PNG / PDF)

این قابلیت **به‌صورت پیش‌فرض خاموش (`opt-in`)** است و در `packages/plugins/secret-chat-enhancer/` پیاده‌سازی می‌شود تا سازگاری کامل با کاربران عادی `CipherGap` حفظ شود.

#### جریان بسته‌بندی و استخراج (بدون تغییر در فرمت `.cgpe`)

1. **ارسال (اختیاری):**
   - ابتدا فایل اصلی توسط همان تابع دست‌نخورده `encrypt_file()` در `vendor/ciphergap/` به یک ظرف **`.cgpe` v2 استاندارد** رمزنگاری می‌شود (هدر، نام اصلی، MIME و محتوا همگی با AES-256-GCM و AAD احراز هویت شده‌اند).
   - سپس لایه `StealthContainer` این بایت‌های `.cgpe` را با یک پیشوند کوتاه و CRC/طول دقیق (`STLH1` + 4 بایت طول Little-Endian + بایت‌های `.cgpe` + فوتر جادویی) داخل یک فایل **ظاهراً عادی** قرار می‌دهد:
     - **حالت `PNG`:** یک تصویر PNG معتبر و کوچک (مثلاً کارت ساده یا کاور دلخواه کاربر) + قرار دادن بسته `STLH1` **پس از چانک پایان `IEND`** (یا به‌عنوان چانک کمکی خصوصی با `CRC32` استاندارد). در تمام نمایشگرهای عکس، تصویر کاملاً سالم باز می‌شود.
     - **حالت `PDF`:** یک سند PDF تک‌صفحه‌ای معتبر (مثلاً متن ساده/یادداشت) + پیوست‌کردن بسته `STLH1` **پس از `%%EOF`** (یا به شکل `EmbeddedFile` در شیء PDF). در تمام PDF Readerها به‌عنوان یک PDF سالم باز می‌شود.
   - **قاعده حیاتی انتقال:** این فایل **حتماً باید به صورت Document / File** (بدون فشرده‌سازی مجدد توسط ایتا) ارسال شود تا بایت‌های مخفی پس از `IEND` یا `%%EOF` پاک نشوند.
2. **دریافت (خودکار و سازگار با هر دو حالت):**
   - اگر فایل `.cgpe` معمولی بود → مستقیم به `decrypt_cgpe()` در `vendor/ciphergap/` تحویل می‌شود.
   - اگر فایل `.png` یا `.pdf` بود → ابتدا فقط فوتر/هدر سبک با بررسی `slice` انتهای فایل (بدون مصرف رم اضافی) چک می‌شود. اگر نشانه `STLH1` معتبر وجود داشت، فقط بایت‌های خالص `.cgpe` استخراج و به همان تابع دست‌نخورده `decrypt_cgpe()` تحویل می‌شوند. اگر نشانه وجود نداشت، فایل مثل یک عکس/PDF عادی نمایش داده می‌شود.

#### مقایسه شفاف حالت استاندارد و حالت مخفی

| ویژگی | حالت پیش‌فرض (`.cgpe` استاندارد) | حالت مخفی اختیاری (`Stealth Container` — PNG/PDF) |
| --- | --- | --- |
| سازگاری با کاربران عادی CipherGap | **۱۰۰٪ سازگار** | **نیازمند شل ما در هر دو طرف** (کاربر عادی فقط عکس/PDF ظاهری می‌بیند) |
| رمزنگاری و احراز هویت | `ML-KEM-768 + P-256` / `AES-256-GCM` | همان موتور ۱۰۰٪ دست‌نخورده (فقط لایه پوشش بیرونی اضافه می‌شود) |
| مقاوم در برابر فشرده‌سازی خودکار عکس | — (به‌صورت فایل ارسال می‌شود) | **فقط در صورت ارسال به شکل Document/File** |
| امنیت واقعی | رمزنگاری قوی و اثبات‌شده | **صرفاً کاهش دیده‌شدن سطحی، نه جایگزین رمزنگاری!** (حجم غیرعادی PNG/PDF یا داده بعد از `IEND`/`%%EOF` با تحلیل عمیق فایل قابل تشخیص است) |

---

## ۵. وضعیت دقیق لایسنس‌ها و جداسازی ماژول‌ها (`AGPL-3.0` + `GPL-3.0`)

بر اساس بررسی واقعی فایل `LICENSE` در `CipherGap` و اطلاعات واقعی GitHub API / `package.json` در `Ajaxy/telegram-tt`:

| بخش / پوشه | لایسنس واقعی | نقش در سیستم | وضعیت ویرایش |
| --- | --- | --- | --- |
| `vendor/ciphergap/` (`alisharify7/CipherGap`) | **`AGPL-3.0`** | موتور رمزنگاری (`CGP\|2`, `ML-KEM-768 + P-256`, `.cgpe`) | Zero-Touch (تغییرنایافته) |
| `vendor/ciphergap/CipherGap/share/vendor/noble-pq.js`, `qrcode.js` | **`MIT`** | کتابخانه‌های رمزنگاری پساکوانتومی و ساخت QR | Zero-Touch |
| `vendor/ciphergap/CipherGap/share/vendor/jsQR.js` | **`Apache-2.0`** | اسکن آفلاین QR | Zero-Touch |
| `vendor/telegram-tt/` (`Ajaxy/telegram-tt` v13.0.8) | **`GPL-3.0-or-later`** | پوسته واقعی UI تلگرام (Frontend) | Zero-Touch (تغییرنایافته) |
| `packages/*` و `apps/tg-shell/` و `apps/extension/` و `apps/android/` | **`AGPL-3.0-only`** (سازگار با ترکیب GPL-3.0-or-later + AGPL-3.0) | پل انتقال، `RateLimitGuard`، پلاگین‌های کلاینت، بیلد افزونه و APK | کد خودمان |
| `packages/edge-reactions/` | مستقل (`MIT` یا `AGPL-3.0` به انتخاب شما) | سرویس HTTP/D1 اختیاری بدون کد مشترک با کلاینت | ایزوله در سرور جداگانه |

### نکات حقوقی مهم برای شفافیت کامل
1. **ترکیب `GPL-3.0-or-later` و `AGPL-3.0`:** طبق **بند ۱۳** هر دو مجوز `GPL-3.0` و `AGPL-3.0`، ترکیب این دو در یک نرم‌افزار واحد از نظر حقوقی **مجاز است**؛ مشروط بر اینکه:
   - کل نرم‌افزار ترکیبی (افزونه مرورگر و APK اندروید) تحت مجوز **`AGPL-3.0`** توزیع شود،
   - اعلان‌های کپی‌رایت و فایل‌های مجوز اصلی (`GPL-3.0` برای `telegram-tt`، `AGPL-3.0` برای `CipherGap` و `MIT`/`Apache-2.0` برای کتابخانه‌های وابسته) در فایلی مثل `THIRD_PARTY_NOTICES.md` حفظ شوند،
   - سورس کامل مطابق با نسخه توزیع‌شده (Corresponding Source) شامل هرگونه تغییر در پیکربندی بیلد و پلاگین‌ها در دسترس کاربران قرار گیرد.
2. **مرز تمیز سرویس `edge-reactions`:** چون `packages/edge-reactions/` یک سرویس مستقل Cloudflare Workers/D1 است که فقط هش‌های JSON می‌گیرد و هیچ کدی از `CipherGap` یا `telegram-tt` وارد آن نمی‌شود، از نظر لایسنس کاملاً مستقل و تمیز باقی می‌ماند.
3. **لایسنس `telegram-tt` هنگام آپدیت:** برای `vendor/telegram-tt/` هم دقیقاً همان الگوی `upstream.lock.json` و بررسی diff خودکار (بدون ویرایش مستقیم) اعمال خواهد شد.

---

## ۶. ساختار پیشنهادی مخزن و برنامه بیلد بدون فشار روی سیستم شما

```text
eitaa-shell/
├── vendor/
│   ├── ciphergap/              # AGPL-3.0 — تغییرنایافته (آپدیت هر ۳ روز با sync-upstream.mjs)
│   └── telegram-tt/            # GPL-3.0-or-later — تغییرنایافته (مرجع واقعی UI تلگرام)
├── patches/                    # فعلاً ۰ پچ؛ فقط برای hook اجتناب‌ناپذیر
├── packages/
│   ├── core-guard/             # RateLimitGuard + LocalStore + PluginManager (موجود و تست‌شده)
│   ├── upstream-bridge/        # خواندن/ارسال روی نشست زنده web.eitaa.com (موجود و تست‌شده)
│   ├── eitaa-transport/        # [جدید] جایگزین src/api/gramjs با امضای callApi/ApiUpdate
│   ├── ui-telegram/            # توکن‌ها و کامپوننت‌های کمکی RTL (قابل بازاستفاده یا آرشیو پس از مهاجرت)
│   ├── edge-reactions/         # Cloudflare Workers + D1 + Supabase fallback (موجود و تست‌شده)
│   └── plugins/                # cloud-sync, reactions, comments, stories, voice-ai, secret-chat-enhancer
├── apps/
│   ├── tg-shell/               # [جدید] vite.eitaa.config.ts + entry برای بالا آوردن UI واقعی telegram-tt
│   ├── extension/              # بسته‌بندی افزونه MV3 (همراه تب ایتا + app.html)
│   └── android/                # پوسته اندروید دو-WebView ایمن (بدون REQUEST_INSTALL_PACKAGES + با FLAG_SECURE)
├── .github/workflows/
│   ├── upstream-sync.yml       # چک ۳ روزه CipherGap + اسکن امنیتی Diff
│   └── build-cloud.yml         # [جدید - اختیاری] بیلد Vite و Gradle روی سرور ابری GitHub Actions
├── upstream.lock.json          # ثبت نسخه و هش‌های CipherGap (و اضافه شدن telegram-tt)
└── docs/
    ├── SECURITY_AUDIT_CIPHERGAP.md
    ├── UPSTREAM_GAP_ANALYSIS.md
    ├── RATE_LIMIT_BUDGET.md
    └── REAL_TELEGRAM_SHELL_PLAN.md  ← همین سند
```

---

## ۷. گام‌های بعدی پیشنهادی پس از تأیید شما

1. **تأیید این طرح معماری** (به‌خصوص مدل دو-تب/دو-WebView، سیاست `Stealth Container` و بیلد فقط روی CI ابری یا محیط دلخواه شما).
2. **افزودن `vendor/telegram-tt` در `upstream.lock.json`** (بدون اجرای `npm install` یا بیلد روی سیستم شما؛ می‌توانید تعیین کنید که فقط سورس را با اسکریپت یا GitHub Actions دریافت کنیم).
3. **پیاده‌سازی کامل `packages/eitaa-transport/`** (شامل تایپ‌های سازگار فاز ۱، مسیریاب `callApi`، مبدل `ApiChat` / `ApiMessage` / `ApiUser` / `ApiUpdate`، استاب‌های تمیز برای `wallet`/`stars`/`tonConnect`/`fragment`/`payments`، و اتصال مستقیم به `RateLimitGuard` و `UpstreamBridge`).
4. **افزودن `Stealth Container` (PNG `IEND` / PDF `%%EOF` + `STLH1`)** به `packages/plugins/secret-chat-enhancer/` همراه با تست‌های واحد سبک Node (بدون بیلد سنگین).
5. **آماده‌سازی `apps/tg-shell/vite.eitaa.config.ts` و `THIRD_PARTY_NOTICES.md`** و فایل workflow بیلد ابری در `.github/workflows/` تا هر زمان خواستید بیلد را خارج از سیستم خودتان اجرا کنید.

---

### سوالاتی که پیش از شروع کدنویسی نیاز به تأیید شما دارند
1. آیا مدل **دو-صفحه‌ای** (صفحه اصلی `telegram-tt` به‌عنوان UI + تب/وب‌ویو رسمی `web.eitaa.com` به‌عنوان نشست انتقال) را تأیید می‌کنید؟
2. برای `Stealth Container`، آیا پیش‌فرض بودن حالت **`.cgpe` استاندارد** و قرار دادن **`PNG` (بعد از `IEND`) + `PDF` (بعد از `%%EOF`)** به‌عنوان گزینه اختیاری (opt-in) مورد تأیید است؟
3. آیا مایل هستید در فاز بعدی فقط فایل‌های `packages/eitaa-transport/`، `Stealth Container` و پیکربندی `apps/tg-shell/` (+ workflow بیلد ابری GitHub Actions) را آماده کنم بدون هیچ دانلود یا بیلد سنگینی روی سیستم شما؟
