import { defineConfig } from "vite";

export default defineConfig({
  // مسارات نسبية لضمان تحميل ملفات CSS/JS والصور بثبات داخل Android WebView (Capacitor) والويب معاً
  base: "./",
  build: {
    // توافق واسع مع أجهزة أندرويد الأقدم (Android 7+ / WebView 80+)
    target: "es2020",
  },
});
