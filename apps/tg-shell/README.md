# پوسته واقعی تلگرام (`apps/tg-shell`)

این پوشه پیکربندی خارجی Vite را نگه می‌دارد تا بدون تغییر هیچ فایلی داخل `vendor/telegram-tt/` (`Ajaxy/telegram-tt` v13.0.8)، لایه `src/api/gramjs` با `packages/eitaa-transport/` جایگزین شود.

> روی سیستم کاربر هیچ `npm install` یا بیلد Vite اجرا نکنید؛ بیلد توسط `.github/workflows/build-android-apk.yml` روی سرورهای GitHub Actions انجام می‌شود.
