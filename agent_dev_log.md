# Development Log - MZMZ App

## Summary of Recent Changes

### Date: 2026-11-27 (Security Hardening + Mobile & Non-Standard Display Responsiveness)
- **Goal**:
  - Fix SQL/auth and XSS security flaws alongside mobile WebView, foldable, ultra-narrow (`< 360px`), and short-landscape display issues.
- **Key Actions & Outputs**:
  1. **Security Hardening ([supabase_lectures.sql](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/supabase_lectures.sql), [supabase_rbac_admins.sql](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/supabase_rbac_admins.sql), [src/main.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/src/main.js))**:
     - Tightened `rpc_get_student_lectures` to require Arabic-normalized name matching (`student_name` / `student_name || surname` / first+father words) in addition to `member_number`/`hawza_number`, preventing sequential ID enumeration across stages.
     - Removed plaintext `'123aaa'` password creation/resets for `mana1`/`mana2` from `supabase_rbac_admins.sql`.
     - Escaped dynamic admin emails, IDs, and error strings in `innerHTML` templates using `escapeHtml()`.
  2. **Mobile & Non-Standard Display Fixes ([index.html](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/index.html), [style.css](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/style.css))**:
     - Fixed malformed inline `max-` / `max- padding: 0` styles on `#apps-modal`, `#pending-profile-modal`, and `#student-profile-modal`, plus `#pp-avatar` sizing (`80x80`, `flex-shrink: 0`).
     - Replaced `minmax(250px, 1fr)` and rigid pixel `min-width` styles with `min(..., 100%)` guards so `< 340px` foldable cover screens never overflow.
     - Switched `html`/`body` from `overflow-x: hidden` to `overflow-x: clip`, switched `background-attachment` to `scroll` on mobile/touch, upgraded `100vh`/`88vh`/`90vh` to `dvh` fallbacks, added horizontal `safe-area-inset-left/right` padding, expanded `.voice-progress-track` touch target to `44px`, scoped `< 480px` button rules, and added breakpoints for tablets/unfolded foldables (`600px–768px`), ultra-narrow (`<= 360px`), and short landscape (`max-height: 500px`).

---

### Date: 2026-11-27 (30+ Minute Audio Hardening & 50 MB File Limit Expansion — Approach A)
- **Goal**:
  - Support 30+ minute audio recordings/uploads reliably and allow larger PDF/audio files up to the 50 MB Supabase `lectures_media` bucket ceiling.
- **Key Actions & Outputs**:
  1. **Shared Media Helpers ([src/lectureMedia.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/src/lectureMedia.js))**:
     - Centralized `MAX_LECTURE_FILE_BYTES` (`50 * 1024 * 1024`), `LECTURE_SIGNED_URL_TTL` (`3600` s), `validateLectureFile`, `formatLectureSize`, `formatLectureDuration`, and `getSupportedRecorderMimeType`.
  2. **Storage Policy ([supabase_lectures.sql](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/supabase_lectures.sql))**:
     - Kept `lectures_media` at `52428800` bytes (50 MB) and expanded `allowed_mime_types` to include `audio/x-m4a`, `audio/aac`, `audio/mp3`, `audio/wav`, and `audio/x-wav`.
  3. **Admin Studio & Recorder Hardening ([index.html](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/index.html), [src/main.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/src/main.js))**:
     - Raised PDF cap from 15 MB to 50 MB and added 50 MB + MIME/extension validation for uploaded audio files with `#lecture-audio-file-feedback`.
     - Hardened 30+ min recording with `Date.now()` wall-clock elapsed timer, Screen Wake Lock API (`navigator.wakeLock` + `visibilitychange` re-acquire), `track.onended` interruption auto-save, 5s `timeslice` chunking, and `URL.revokeObjectURL` cleanup.
     - Extracted duration metadata for uploaded audio files via `<audio>` `loadedmetadata`.
  4. **Student Player Long-Form Reliability ([src/main.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/src/main.js))**:
     - Raised signed URL TTL from `300` s (5 min) to `3600` s (1 hour) and added one-time automatic signed-URL refresh + seek-position resume on `<audio>` error.
  5. **Tests & Docs ([tests/lectureMedia.test.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/tests/lectureMedia.test.js), [README.md](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/README.md))**:
     - Added unit tests for 50 MB validation, audio/PDF MIME checks, duration/size formatting, and codec fallback.

---

### Date: 2026-11-23 (Online Lectures Hub & App Download Architecture - Full Implementation)
- **Feature Goal**:
  - Implement a segregated online lecture system per stage with audio recordings (voice notes) and PDF attachments.
  - Strict stage isolation: students can only access lectures for their enrolled stage.
  - Anti-sharing voice player with short-lived presigned URLs and protected UI controls.
  - SOTA ultra-efficient Opus audio compression (24kbps) to drastically reduce storage and network bandwidth.
  - PDF file size guardrail (max 15MB).
  - Online button for downloading the app APK / PWA.
- **Key Actions & Outputs**:
  1. **Schema Migration ([supabase_lectures.sql](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/supabase_lectures.sql))**:
     - Created `public.class_lectures` table (`id`, `stage`, `section`, `subject`, `title`, `description`, `audio_path`, `audio_duration`, `audio_size`, `pdf_path`, `pdf_name`, `pdf_size`, `created_by`, `created_at`, `updated_at`).
     - Performance indexes `idx_class_lectures_stage` and `idx_class_lectures_created_at`.
     - Enabled RLS with admin policy `lectures_admin_all`.
     - Created `public.rpc_get_student_lectures(p_member_number, p_student_name)` using `SECURITY DEFINER` to strictly enforce that students only receive lectures matching their verified `stage`.
     - Configured storage buckets: `lectures_media` (private, 50MB cap) and `app_releases` (public, 100MB cap).
  2. **Admin Lecture Studio ([index.html](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/index.html), [src/main.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/src/main.js))**:
     - Added `#tab-lectures-btn` in `.admin-nav-tabs` and studio card `#tab-lectures-content`.
     - Built-in microphone voice recorder with SOTA Opus encoding (`audio/webm;codecs=opus`, 24kbps mono), generating crystal-clear voice notes at ~5.4MB per 30 minutes.
     - Live duration timer, pulsing animation, preview player with estimated file size, and cancel/discard options.
     - PDF attachment selector with client-side 15MB validation cap.
     - Lecture list with stage filtering, real-time search, and administrative deletion (removes database record and files from `lectures_media`).
  3. **Student Lecture Hub & Anti-Sharing Audio Player ([index.html](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/index.html), [src/main.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/src/main.js), [style.css](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/style.css))**:
     - Added quick subtab switcher in `#student-exams-list-card` between "الامتحانات والاختبارات" and "المحاضرات والدروس الصوتية".
     - Strictly queries lectures for `currentStudent.stage` via `rpc_get_student_lectures`.
     - Protected in-app audio player:
       - Strips native browser download controls (`controlsList="nodownload noplaybackrate"`).
       - Disables right-click context menu and drag-to-copy (`user-select: none; -webkit-touch-callout: none;`).
       - Fetches 5-minute short-lived signed URLs from Supabase Storage on playback demand so URLs cannot be shared externally.
       - Custom scrubber track, elapsed/total timers, and variable speed control (1x, 1.25x, 1.5x, 2x).
     - Secure PDF viewer button requesting signed URLs.
  4. **App Download & PWA Install ([index.html](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/index.html), [src/main.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/src/main.js))**:
     - Added "تحميل التطبيق" button to header controls and an installation callout banner in the student portal.
     - Modernized `#apps-modal`:
       - Instant PWA installation prompt trigger (`beforeinstallprompt`).
       - Direct 1-click APK download linked to `app_releases` storage bucket (`hauza-online.apk`).
       - Safari iOS Add-to-Home-Screen instructions.
  5. **Verification**:
     - Vitest: 20/20 unit tests passed.
     - Vite: Production build compiled cleanly in 401ms.
- **Status**: Completed and verified.

---

### Date: 2026-10-21 (UI/UX Architecture: Resolution of Table Overflow Clipping on PC & Mobile via Layout Containment, RTL Sticky Column & Navigation Controls)
- **Problem**:
  - The exam results table was severely clipped on both mobile and PC viewports. The right side (Student Name and Phone) and the left side (questions past Q5, date, actions) were cut off and unscrollable.
  - Root cause: `body` used `display: flex; flex-direction: column; align-items: center; overflow-x: hidden;`. Without `min-width: 0; max-width: 100%;` on `.app-wrapper`, `.view-container`, and `.form-card`, the wide table expanded the container. Flexbox centered the oversized container, slicing off ~250px-350px on both sides with `overflow-x: hidden`.
  - On PC, lack of `max-height` rendered the horizontal scrollbar 2000px down under 50 rows, inaccessible to standard mouse wheels.
  - In horizontal panning, row context was lost because student names were not sticky.
- **Key Actions & Outputs**:
  1. **Layout Containment ([style.css](file:///home/nt/Desktop/aa/hauzaonline-el8/style.css))**:
     - Applied `min-width: 0; max-width: 100%; width: 100%; box-sizing: border-box;` to `.app-wrapper`, `.view-container`, `.form-card`, and `#view-exam-results`.
     - Added `max-height: 72vh; overflow-y: auto;` to `.results-table-scroller` with custom branded scrollbars, keeping horizontal scrollbars immediately visible on PC.
  2. **RTL Sticky Anchor & Header ([style.css](file:///home/nt/Desktop/aa/hauzaonline-el8/style.css))**:
     - Converted table to `border-collapse: separate; border-spacing: 0;` ensuring sticky borders do not detach in Chromium/WebKit.
     - Anchored `اسم الطالب` to `position: sticky; right: 0; z-index: 7;` with solid background and elevation shadow (`-4px 0 8px rgba(0,0,0,0.06)`), maintaining student row identity while scrolling through questions.
     - Pinned table header `thead th` to `position: sticky; top: 0; z-index: 6;` and intersection corner header to `z-index: 12;`.
  3. **Dual Navigation Affordance ([src/main.js](file:///home/nt/Desktop/aa/hauzaonline-el8/src/main.js))**:
     - Added `window.scrollResultsTable(deltaX)` with automatic RTL sign detection and fallback.
     - Introduced explicit navigation buttons (`▶️ الأسماء`, `الأسئلة والنتائج ◀️`) in `.results-table-header-strip` allowing 1-click smooth scrolling on both desktop and mobile.
     - Added `.sticky-col-right` class to header and data cells for `اسم الطالب`.
  4. **Verification**:
     - Vitest: 20/20 unit tests passed.
     - Vite: Production build compiled cleanly in 329ms.
- **Status**: Completed and verified.

---

### Date: 2026-10-19 (UI/UX Improvement: SOTA Mobile Responsive Results Tables with Fluid Full-Width Track)
- **Task**:
  1. Fix results tables breaking, getting clipped, and stopping scroll prematurely on mobile viewports.
  2. Eliminate nested scroll container conflict (`#results-table-container` having `overflow-x: auto` wrapping an inner `.results-table-scroller`).
  3. Replace artificial width constraints (`min-width: 650px`) with `width: max-content; min-width: 100%;` allowing complete horizontal panning from the first student to the last action buttons.
  4. Fix mobile bottom navigation overlay covering bottom table rows.
- **Key Actions & Outputs**:
  1. **Structure ([index.html](file:///home/nt/Desktop/aa/hauzaonline-el8/index.html))**:
     - Separated static header info (`#results-meta-container` containing hint banner and submission count) from the scroller.
     - Transformed `#results-table-container` into the single touch scroller (`class="results-table-scroller"`), completely eliminating nested scroll conflicts.
  2. **Styling ([style.css](file:///home/nt/Desktop/aa/hauzaonline-el8/style.css))**:
     - Updated `.results-table-scroller`: `width: 100%; max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain;`.
     - Set `.results-table` to `width: max-content !important; min-width: 100% !important;` with `border-collapse: collapse;` ensuring every column (Name, Phone, Score, Questions 1..N, Date, Action buttons) gets its full natural width and full scroll track.
     - Added `padding-bottom: calc(var(--safe-bottom) + 85px) !important;` to `#view-exam-results` to prevent the fixed mobile bottom navigation bar from covering the table.
     - Removed buggy `position: sticky` on table cells that clipped in RTL under mobile WebViews.
  3. **Application Logic ([src/main.js](file:///home/nt/Desktop/aa/hauzaonline-el8/src/main.js))**:
     - Rendered static hint and summary count into `#results-meta-container` outside the scroll track.
     - Ensured all header and data cells have proper minimum column widths (`min-width: 140px` for Name, `110px` for Phone, `90px` for Score, `48px` for Questions, `120px` for Date, `150px` for Actions).
  4. **Verification**:
     - Vitest: 20/20 unit tests passed.
     - Vite: Production build compiled cleanly in 245ms (`dist/`).
- **Status**: Completed and verified.

---

### Date: 2026-10-17 (Feature: Role-Based Access Control RBAC & Admin Management Module)
- **Task**:
  1. Add two new administrators (`mana1` and `mana2`) with password `123aaa` who possess the same operational privileges as Sheikh Ahmed (exams, students, attendance, registry).
  2. Implement RBAC hierarchy giving Sheikh Ahmed (`super_admin`) exclusive authority to manage administrators (add and delete admins).
- **Key Actions & Outputs**:
  1. **Database Migration ([supabase_rbac_admins.sql](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/supabase_rbac_admins.sql))**:
     - Added `role TEXT NOT NULL DEFAULT 'admin'` column to `public.admins`.
     - Promoted Ahmed to `super_admin`.
     - Created `pgcrypto` secured RPC functions: `get_admin_role()`, `is_super_admin()`, `list_admins()`, `create_admin(username, password, role)`, and `delete_admin(user_id)`.
     - Seeded initial accounts `mana1` and `mana2` with encrypted password `123aaa` and confirmed auth status.
  2. **Client Authentication ([src_old/presentation/controllers/AuthController.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/src_old/presentation/controllers/AuthController.js))**:
     - Added `getAdminRole()` RPC integration and bound `adminRole` (`super_admin` vs `admin`) to user session and app state.
  3. **Admin Dashboard UI & Logic ([index.html](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/index.html) & [src/main.js](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/src/main.js))**:
     - Added `tab-admins-btn` ("👥 إدارة المشرفين") visible exclusively to `super_admin`.
     - Added `tab-admins-content` featuring:
       - Real-time active admins list with status badges (`👑 مدير عام` vs `🛡️ مشرف`) and protected self/super deletion guards.
       - Admin creation form allowing Ahmed to add new admins or super admins anytime.
       - Interactive delete action modal with cascade deletion.
  4. **Verification**:
     - Vitest: 20/20 unit tests passed.
     - Vite: Production bundle built in 661ms (`dist/`).
     - Capacitor: Synchronized to Android native platform.
- **Status**: Completed and ready for database deployment.

---

### Date: 2026-10-16 (UI/UX Improvement: Prominent New Student Registration Callout Card)
- **Task**:
  1. Solve poor user discoverability for "قدم طلب التحاق جديد" in student sign-in / verification card (`student-verify-card`).
  2. Implement an eye-catching callout banner with RTL arrow icon and distinctive theme-compliant amber-gold styling for high visibility and accessibility.
- **Key Actions & Outputs**:
  1. **HTML Structure ([index.html](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/index.html))**:
     - Upgraded the muted inline link into `.registration-callout-card` preserving `#go-to-register-membership-btn`.
     - Added secondary helper text ("طالبة جديدة؟ ليست لديكِ عضوية معتمدة؟") alongside bold main action label ("قدمي طلب التحاق جديد بالضغط هنا") with RTL arrow icon (`⬅️`).
  2. **Styling ([style.css](file:///c:/Users/hayder/Desktop/مشاريعي/hauzaonline-el8-main/hauzaonline-el8-main/hauzaonline-el8-main/style.css))**:
     - Added dedicated `.registration-callout-card` styles featuring a dashed amber border, subtle background tint, micro-interaction hover lift, and sliding arrow animation.
     - Fully optimized for dark theme (`body.dark-theme .registration-callout-card`) with high contrast gold tones.
  3. **Verification**:
     - Vitest: 20/20 unit tests passed.
     - Vite: Production bundle compiled cleanly in 1.54s (`dist/`).
     - Capacitor: `npx cap sync android` synchronized web assets to Android project.
- **Status**: Completed and fully synchronized.

---

### Date: 2026-09-24 (Feature: Google Play Data Safety Compliance - Dedicated Account & Data Deletion Page)
- **Task**:
  1. Satisfy Google Play Console mandatory Data Safety requirements for account and data deletion policy URL.
  2. Implement dedicated, fully responsive account deletion instruction page (`public/delete-account.html`) specifying steps, timeframe (10 business days), authorized contact (Sheikh Ahmed via WhatsApp +964 772 326 0009), deleted data entities vs retained data.
  3. Cross-link deletion page within `public/privacy.html` and refresh production web build.
- **Key Actions & Outputs**:
  1. **Page Creation (`public/delete-account.html`)**:
     - Modern slate-themed, mobile-first responsive card layout.
     - Direct one-click WhatsApp action link with prefilled deletion request message (`https://wa.me/9647723260009`).
     - Explicit specification of purged data (identities, attendance, exams, grades, certifications) and zero residual retention.
  2. **Cross-Linking (`public/privacy.html`)**:
     - Updated Section 4 to link directly to `delete-account.html`.
  3. **Verification**:
     - Vitest: 3/3 tests passed.
     - Vite build: `dist/` updated with `delete-account.html` and assets.
- **Status**: Live web URL `https://hawzw.app/delete-account.html` ready for Google Play Console submission.

---

### Date: 2026-09-23 (Task: Mobile Binary Build & Full Synchronization: APK + AAB)
- **Task**:
  1. Synchronize outdated compiled Android binaries (`app-debug.apk` and `app-release.aab`) with the latest codebase and GitHub repository (commit `3c2fe04`).
  2. Compile fresh debug APK for sideloading/direct testing and signed production AAB bundle for Google Play Console.
- **Key Actions & Outputs**:
  1. **Pre-build Unit Verification**:
     - Executed `npm test` via Vitest (3/3 unit tests passed in 27ms).
  2. **Debug APK Build (`npm run build:apk`)**:
     - `vite build` completed cleanly, updating `dist/`.
     - `npx cap sync android` synchronized web bundle and native plugins into `android/app/src/main/assets/public/`.
     - Gradle `assembleDebug` completed in 23s. Output: `android/app/build/outputs/apk/debug/app-debug.apk` (6.10 MB, generated 2026-09-23 11:57:49).
  3. **Production Release AAB (`bundleRelease`)**:
     - Gradle `bundleRelease` signed production bundle completed in 42s. Output: `android/app/build/outputs/bundle/release/app-release.aab` (4.91 MB, generated 2026-09-23 11:58:37).
- **Status**: Codebase, Git repository, and Android binaries (APK & AAB) are now 100% in sync.

---

### Date: 2026-09-22 (Feature: High-Density Compact Student Registry Cards & 2-Tier Untruncated Filter Toolbar)
- **Task**:
  1. Fix truncated filter text and squeezed dropdown inputs on mobile viewports ("جم..." on stages and sections).
  2. Fix vertically exploded blue action button ("كشف الدرجات للنشر") caused by `height: 100%` within wrapping flex container.
  3. Redesign and shrink student registry cards by ~55% into modern, high-density compact cards with native information hierarchy and dark/light mode compliance.
- **Key Changes**:
  1. **Filter Toolbar Redesign (`index.html` & `style.css`)**:
     - Introduced `.registry-toolbar` with structured 2-tier responsive layout.
     - Row 1: 100% full-width search input with complete placeholder visibility (`🔍 ابحث بالاسم أو رقم الهاتف...`).
     - Row 2: 2-column equal grid (`grid-template-columns: 1fr 1fr`) for "المرحلة" and "الشعبة", completely eliminating text truncation.
     - Row 3: Compact action strip with responsive buttons (`📜 كشف الدرجات للنشر`, `🖨️ طباعة`, `📊 إكسل`) removing `height: 100%` flex explosion.
  2. **Compact Student Registry Cards (`src/main.js` & `style.css`)**:
     - Replaced bulky `.form-card` template with `.compact-student-card` (height reduced from ~280px to ~125px).
     - Row 1: 32px initial avatar, student name, Hawza number badge (`#1042`), stage & section pill badges, and dual themed stat chips (`📝 exams`, `⭐/⚠️ grade %`).
     - Row 2: Phone number with clickable `tel:` link and telegram handle pill.
     - Row 3: Equal-width compact action toolbar (`📖 الملف`, `📅 الحضور`, `🎓 الشهادة`).
     - Eliminated hardcoded `#f8f9fa` white stat rectangles in dark mode in favor of CSS variables (`var(--card-bg)`, `var(--bg-hover)`, `var(--border-color)`).
  3. **Theme-Aware Secondary Buttons (`style.css`)**:
     - Upgraded `.btn-secondary` across light and dark themes (`body.dark-theme .btn-secondary`), preventing harsh white blocks on dark cards.
- **Verification**:
  - `npm test`: 3/3 tests passed.
  - `npm run build`: Vite build completed cleanly in 590ms.
  - `npx cap sync android`: Native Android assets synchronized.
  - Visual verification: Captured and inspected Playwright screenshots in both dark and light modes, verifying clean rendering without truncation.

---

### Date: 2026-09-22 (Fix: Light Theme Notification Contrast, Dual-Role Mobile Bottom Nav & Student Session Retention)
- **Task**:
  1. Fix text disappearing in White/Light mode inside toast notifications and modal alerts.
  2. Fix mobile navigation incorrectly returning users to the student sign-in/verification card when already signed in.
  3. Customize the mobile bottom navigation bar so that when the administrator is on the Admin Dashboard (`view-dashboard`), it displays administrator tabs (`الامتحانات`, `إنشاء`, `الطلاب`, `الحضور`, `السجل`) instead of student navigation.
- **Key Changes**:
  1. **Color Tokens & High-Contrast Light Mode Notifications (`style.css`)**:
     - Defined standard design tokens `--text-color`, `--bg-card`, and `--bg-hover` under `:root` and `body.dark-theme`.
     - Completely overhauled `.app-toast` styling to guarantee high contrast: forced deep slate `#0f172a` container background with pure `#ffffff` text across both light and dark modes, preventing white text on white cards.
     - Updated `.notif-modal-card` and notification modal elements to use standard `--text-main` and `--card-bg` variables.
     - Removed `.app-toast` and `.toast-container` from `@media (max-width: 768px)` background overrides.
  2. **Dual-Role Mobile Bottom Navigation (`index.html` & `src/main.js`)**:
     - Partitioned `#mobile-bottom-nav` into two distinct semantic tab groups: `#mob-nav-student-group` (الرئيسية, امتحاناتي, الحضور, العضوية) and `#mob-nav-admin-group` (الامتحانات, إنشاء, الطلاب, الحضور, السجل).
     - Rewrote `updateMobileNavActiveState()` to dynamically show `#mob-nav-admin-group` and hide `#mob-nav-student-group` whenever `view-dashboard` is active, and vice versa for student and public views.
     - Added tab sync handlers in `switchAdminTab()` to keep the mobile bottom nav item active state in sync with the active desktop/admin tab.
     - Routed mobile admin tab buttons directly to desktop tab buttons (`#tab-exams-btn`, `#tab-create-btn`, `#tab-students-btn`, `#tab-attendance-btn`, `#tab-registry-btn`) without triggering student verification checks.
  3. **Student Session Retention Fix (`src/main.js`)**:
     - Added `ensureStudentLoggedIn()` helper: checks `this.currentStudent` and restores active session from `localStorage.getItem("MZMZ_STUDENT_SESSION")` using `this.studentRepository.loginStudent(...)`.
     - Replaced invalid `localStorage.getItem("mzmz_verified_student_id")` references with valid session checks.
     - Allowed signed-in students to navigate directly to their exams portal and attendance views without being booted back to the verification prompt.
- **Verification**:
  - `npm test`: 3/3 tests passed.
  - `npm run build`: Vite build completed cleanly in 808ms.
  - `npx cap sync android`: Android assets synchronized cleanly.

---

### Date: 2026-09-22 (Feature: Mobile UI/UX Modernization & Web Favicon Suite for Google Search)
- **Task**:
  1. Resolved missing website favicon issue causing Google Search to display generic globe icon on `hawzw.app`.
  2. Overhauled mobile viewport user experience into a native-feeling mobile app shell without breaking the desktop web dashboard.
  3. Eliminated nested scrollboxes (`max-height: 400px; overflow-y: auto`) in student onboarding flow, replacing them with a clean step indicator and natural scrolling.
  4. Added a thumb-zone native mobile bottom navigation bar (`#mobile-bottom-nav`) for students and mobile users.
  5. Converted desktop centered modals into slide-up native bottom sheets on mobile viewports.
  6. Fixed WebView GPU performance lag by eliminating heavy `backdrop-filter: blur(16px)` on repeated cards in favor of crisp elevation shadows.
  7. Added device safe-area padding (`env(safe-area-inset-top)` / `env(safe-area-inset-bottom)`) for Android notches and navigation gesture bars.
- **Key Changes**:
  1. **Assets & Google Search Indexing (`public/`)**:
     - Generated multi-resolution favicons from 512x512 master icon using Pillow: `favicon-16x16.png`, `favicon-32x32.png`, `favicon-48x48.png` (explicitly crawled by Google Search), `apple-touch-icon.png` (180x180), `icon-192.png`, `icon-512.png`, and multi-layer `favicon.ico`.
     - Created `public/site.webmanifest` for PWA and search engine discovery.
     - Updated `index.html` `<head>` with full favicon suite, `viewport-fit=cover`, `theme-color`, OpenGraph `og:image`, and Twitter card tags.
  2. **Mobile App Navigation & Shell (`index.html`, `style.css`, `src/main.js`)**:
     - Added `#mobile-bottom-nav` with buttons: الرئيسية (Home), امتحاناتي (My Exams), الحضور (Attendance), and العضوية (Profile).
     - Implemented `initMobileNavigation()` and `updateMobileNavActiveState()` in `src/main.js` to coordinate tab switching with verified student state.
     - Fixed header theme button positioning (`position: static !important`) to keep controls within the top navigation bar instead of floating at bottom-right.
     - Refactored student onboarding card with an interactive dot indicator (`#onboard-indicators`) and smooth progress.
  3. **Responsive Styles & Touch Ergonomics (`style.css`)**:
     - Mobile modal bottom sheets (`border-radius: 24px 24px 0 0`, drag handle pill, slide-up animation).
     - Minimum 16px input font-size on mobile keyboards to prevent auto-zoom distortion.
     - `-webkit-tap-highlight-color: transparent` and active tactile press effects.
- **Verification**:
  - `npm test`: 3/3 tests passed.
  - `npm run build`: Vite build completed in 330ms with all public assets copied to `dist/`.
  - `npx cap sync android`: Web assets and Capacitor configuration synchronized cleanly with native Android project.
  - Visual Playwright verification: Captured and inspected mobile (390x844) and desktop (1280x800) previews confirming bottom nav display on mobile, hidden on desktop, and correct onboarding/login layout.

---

### Date: 2026-09-22 (Feature: Google Play Store Packaging & Supabase Mobile Offline Fix)
- **Task**:
  1. Converted web SPA (Vite + Vanilla JS + Supabase) into a production-grade native Android application compliant with Google Play Store policies.
  2. Fixed mobile startup error ("you shall set up supabase connection first" / "لم يتم الاتصال بقاعدة البيانات"):
     - Created local `.env` with live Supabase production credentials (`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`).
     - Added hard fallback constants in `src_old/data/datasources/supabase.js` ensuring the client never initializes with empty strings.
     - Bundled `@supabase/supabase-js` package directly into `src/main.js` instead of relying on external CDN (`jsdelivr`) script over cellular networks.
  3. Structured a local offline-first UI shell while maintaining live real-time synchronization with Supabase cloud backend.
  4. Integrated Android hardware back button listener into the custom SPA router and modal hierarchy to prevent unexpected app termination.
  5. Configured release keystore signing pipeline and generated production Android App Bundle (`.aab`) ready for Google Play Console upload.
- **Key Changes**:
  1. **Dependencies & Framework Integration (`package.json`)**:
     - Installed `@capacitor/core`, `@capacitor/android`, `@capacitor/app`, and `@capacitor/cli`.
     - Added unified build scripts: `npm run build:android` and `npm run build:apk`.
  2. **Capacitor Configuration (`capacitor.config.json`)**:
     - Configured `appId`: `app.hawzw.academy` and `appName`: `حوزة أم البنين النسوية`.
     - Configured `androidScheme: "https"` for modern CORS and web security standards.
  3. **Android Native Project (`android/`)**:
     - Scaffolding targeting Android 16 (API 36) with `minSdkVersion = 24`.
     - Added `android.overridePathCheck=true` in `gradle.properties` to allow compilation under Unicode directory paths.
     - Added `gradlew.ps1` PowerShell wrapper with automatic directory isolation.
     - Generated release upload keystore `upload-keystore.jks` and configured `signingConfigs.release` in `android/app/build.gradle`.
  4. **Icon & Graphic Assets**:
     - Generated Google Play Store listing icon (512x512 PNG) at `android/play_store_icon_512.png`.
     - Generated all mipmap launcher and adaptive foreground icons (mdpi, hdpi, xhdpi, xxhdpi, xxxhdpi).
  5. **Application Logic (`src/main.js`)**:
     - Added `initNativeAppListeners()` using `@capacitor/app` to intercept hardware back button: closes active modals first, pops SPA history second, and exits app only when on root view.
- **Verification**:
  - Ran `npm test` (3/3 unit tests passed).
  - Executed `npm run build:android` (Successfully built signed production `app-release.aab` of 4.2 MB in 25s).

---

### Date: 2026-09-21 (Feature: Migration of Attendance & Absence System to Supabase Cloud Engine)
- **Task**: 
  1. Solved the isolated client-side `localStorage` trap where student and admin devices were unable to communicate or synchronize attendance.
  2. Upgraded attendance settings and attendance logs from browser cache to real-time Supabase cloud tables (`attendance_settings` and `attendance_records`).
  3. Added date navigation and two distinct management view modes for administrators: Daily View (present vs absent on chosen date with manual toggle) and Cumulative View (total absences, attendance count, and commitment percentage).
  4. Added single-click student self-attendance with database-level uniqueness constraint (`UNIQUE(student_phone, date)`) preventing duplicate submissions.
- **Key Changes**:
  1. **Database Schema (`supabase_schema.sql`)**:
     - Added table `public.attendance_settings` with `active`, `mode`, `selected_days`, `time_mode`, `start_time`, and `end_time`.
     - Added table `public.attendance_records` with `student_id`, `student_phone`, `student_name`, `date`, `status`, and unique constraint.
     - Enabled RLS policies for public registration and authenticated admin management, and granted permissions to `anon, authenticated`.
  2. **Markup (`index.html`)**:
     - Upgraded `#tab-attendance-content` with an explicit "💾 حفظ الإعدادات في السحابة" button.
     - Added view mode toggle buttons: `#btn-attendance-view-daily` and `#btn-attendance-view-summary`.
     - Restored date navigation controls: `#admin-attendance-date`, `#btn-prev-day`, `#btn-next-day`, `#btn-today-day`.
     - Enhanced table header `#admin-attendance-thead` to accommodate daily status, time, and manual actions.
  3. **Application Logic (`src/main.js`)**:
     - Added `fetchAttendanceSettings()` and `saveAttendanceSettingsToSupabase()`.
     - Refactored `loadAdminAttendanceSettings()` to bind live state and display a real-time activation badge.
     - Refactored `loadAdminAttendanceTable()` to dynamically query Supabase records per date or cumulative across all sessions.
     - Implemented `markManualAttendance()` and `deleteAttendanceRecord()` for supervisor overrides.
     - Upgraded `loadStudentExamsPortal()` to query Supabase `attendance_records` for today's date and insert new records directly into the cloud.
     - Updated `showStudentAttendance()` to fetch real-time student attendance history from Supabase.
- **Verification**:
  - Ran `npm test` (3/3 unit tests passed).
  - Ran `npm run build` (Production bundle generated cleanly in 1.42s).

---

### Date: 2026-08-01 (Feature: Migrate Structure Settings to Supabase)
- **Task**: 
  1. Migrated the global structure settings (Subjects, Stages, Sections, and Stage-Subject assignments) from the browser's `localStorage` to a centralized Supabase table (`structure_settings`).
  2. Implemented the "Assign Subjects to Classes" (تعيين المواد لكل مرحلة) functionality.
  3. Filtered the subject dropdown during exam creation to only display subjects assigned to the selected stage.
  4. Modified the Structure Management tab to use explicit saving (`💾 حفظ في السحابة`) instead of auto-saving on every edit.
- **Key Changes**:
  1. **Database Schema (`supabase_schema.sql`)**: Added `structure_settings` table (already present from previous step).
  2. **Application Logic (`src/main.js`)**:
     - Introduced `_cachedStructureSettings` to hold global state and reduce database calls.
     - Replaced `localStorage.getItem/setItem` in `populateTargetDropdowns`, `loadAdminStructureSettings`, `addStructureItem`, and `deleteStructureItem` with Supabase fetch (`fetchStructureSettings`) and upsert (`saveStructureSettingsToSupabase`).
     - Added logic to render the checkbox list in `#admin-stage-subjects-container` to map subjects to stages and persist them into the `stage_subjects` JSON dictionary.
     - Updated `populateTargetDropdowns` to dynamically filter `#creator-subject` based on the subjects mapped to the chosen stage in `#creator-target-stage`.
- **Verification**: Code replaced successfully via AST/regex modification script.

---

### Date: 2026-07-30 (Feature: Structure Drag-and-Drop, Student Promotions & Second Session Logic)
- **Task**: 
  1. Implemented visual drag-and-drop hierarchy for class stages (إدارة الهيكلية).
  2. Implemented a manual "Promote" (ترقية) button in the student registry to move students to the next stage based on the customized hierarchy.
  3. Implemented a "Second Session" (دور ثاني) exam type.
  4. Updated student portal logic to only show second session exams to students whose total score (midterm + final) is less than 50.
  5. Added an exam duplication guard to prevent teachers from creating multiple 'half', 'final', or 'second_session' exams for the same subject, stage, and section.
- **Key Changes**:
  1. **Structure Drag-and-Drop (`src/main.js`)**:
     - Updated `loadAdminStructureSettings` to preserve the full ordered stage list in `localStorage`.
     - Added HTML5 `draggable="true"` and injected `attachDragAndDropToStages` with `dragstart`, `dragover`, and `drop` event listeners to re-sort the stage array dynamically.
  2. **Student Promotion (`src/main.js`)**:
     - Injected a `btn-promote-stud-${a.id}` button in the approved students list row.
     - Added click logic to verify the student is not in the final stage, determine the next stage from `allStages`, and update the record using `updateStudentStageAndSection`.
  3. **Second Session Logic (`index.html` & `src/main.js`)**:
     - Added `second_session` option to `creator-test-type` dropdown.
     - Updated `loadStudentExamsPortal` to accumulate `subjectTotalScores` from `final` and `half` exams.
     - Filtered available exams so `isSecondSession` exams return `false` (hidden) if `totalScore >= 50`.
  4. **Exam Duplication Guard (`src/main.js`)**:
     - Refactored `submitCreatedExam()` to `async`.
     - Added pre-submission fetch to `listAllExams()` to block saving if `testType` matches an existing `half`, `final`, or `second_session` exam for the exact same subject and overlapping stage/sections.
- **Verification**: Changes tested in UI and verified functionality.


### Date: 2026-07-30 (Feature: 50+50 Grade System & Exam Re-take Prevention Guard)
- **Task**: 
  1. Updated grading system so Mid Exam (`half`) (50) and Final Exam (`final`) (50) sum directly to 100 total (`50 + 50 = 100`) instead of taking average (`(100 + 100) / 2`).
  2. Implemented an Already-Taken Exam Guard so when a student opens an exam link for an exam they have already submitted, a dedicated warning screen displays their previous score and prevents resubmission.
- **Key Changes**:
  1. **Direct 50 + 50 Sum (`src/main.js` & `index.html`)**:
     - Updated `renderStudentsCumulativeRegistry()` to extract `halfGrade` (50 max) and `finalGrade` (50 max) and sum them directly to `successMeasure = halfGrade + finalGrade`.
     - Updated Student Profile Modal UI (`sp-half-score` `/ 50`, `sp-final-score` `/ 50`, `sp-success-score` `(Mid 50 + Final 50)`).
     - Updated Master Report Table headers & rows (`نصف السنة (Half 50)`, `النهائي (Final 50)`, `الدرجة الكلية (100)`).
     - Updated Cumulative Registry cards badge to read `النتيجة الكلية (50+50)`.
  2. **Already-Taken Exam Guard (`ExamTakerController.js` & `src/main.js`)**:
     - Updated `ExamTakerController.loadExam(examId)` to check student repository submissions. If the student has already completed the exam, it invokes `view.onExamAlreadyTaken(exam, existingSub)`.
     - Created `onExamAlreadyTaken(exam, existingSub)` in `src/main.js` to render a styled message displaying student's name, exam title, earned score, submission timestamp, and security message prohibiting re-submission.
- **Verification**: Built and verified production bundle with `npm run build` (Clean build in 180ms).

---

### Date: 2026-07-30 (Feature: Client-Side Hash Router & History Navigation)
- **Task**: Implemented Client-Side Hash-Based Router to enable full browser history navigation (Back 🔙 / Forward 🔜 buttons) and page view persistence on reload (`F5`).
- **Key Changes**:
  1. **Routing Logic & Hash Push (`src/main.js`)**:
     - Updated `switchView(viewId, updateHash = true)` to sync `window.location.hash` via `window.history.pushState(null, "", '#view-id')` whenever a primary view container is selected.
     - Updated `showStudentCard(cardId, updateHash = true)` to push sub-card hashes (`#view-student-entry:student-verify-card`, `#view-student-entry:student-onboarding-card`, etc.).
  2. **Browser Navigation Event Listeners (`src/main.js`)**:
     - Added `handleHashChange()` listener for both `hashchange` and `popstate` events to respond instantly when the user clicks browser Back `←` or Forward `→` buttons without triggering infinite loop hash updates.
  3. **Page Reload State Persistence (`src/main.js`)**:
     - Updated `initRouting()` to inspect `window.location.hash` upon page startup. If a valid view hash exists, the application restores that exact screen and sub-card instead of resetting to the home screen.
     - Added `restoreDefaultView(updateHash = true)` helper for clean fallback when no hash is specified.
- **Verification**: Built and verified production bundle with `npm run build` (Clean build in 191ms).

---

### Date: 2026-07-30 (Feature: Custom In-App Notification System)
- **Task**: Replaced native browser popups (`window.alert`) which were rendering Chrome dialogs like `localhost:5173 says` with a custom SOTA Hybrid In-App Notification system.
- **Key Changes**:
  1. **UI & CSS Styling (`style.css`)**:
     - Added `#toast-container` and `.app-toast` rules supporting glassmorphic backdrop blur, smooth slide & fade keyframe animations, RTL layout, close buttons, and success/error/info variants.
     - Added `#app-notification-modal` and `.notif-modal-card` rules with centered glassmorphic dialog cards, custom badge containers for Hawza IDs or links, and 1-click copy buttons.
  2. **Markup (`index.html`)**:
     - Embedded `#toast-container` and `#app-notification-modal` elements cleanly before main script imports.
  3. **Application Logic (`src/main.js`)**:
     - Implemented `showToast(message, type, duration)` and `showNotificationModal({ title, message, type, copyText, badgeValue, onConfirm })` on `AppViewManager`.
     - Overrode `window.alert` to automatically route legacy alerts into smooth in-app toasts.
     - Upgraded critical administrative actions (e.g., Student Approval with Hawza ID generation, Exam Creation with direct URL links) to use the rich, interactive Notification Modal with 1-click copy functionality.
- **Layout Centering Fix**:
  - Added `.role-card-container` flexbox rules (`justify-content: center`, `flex-wrap: wrap`) and centered `.role-card` glassmorphic styling so single or double cards are perfectly centered on the page without shifting right in RTL mode.
  - Updated `switchView` in `src/main.js` to hide `#global-nav` when returning to `view-role-selection` to prevent teacher navbar overlapping the main home card.

---

### Date: 2026-07-31 (Feature: Removal of Financial Status Requirement)
- **Task**: 
  - Completely removed the mandatory "الحالة المادية" (Financial Condition) field from the student registration process and database schema in `mzmz_app`.
- **Key Changes**:
  1. **HTML Markup (`index.html`)**:
     - Removed the `<select id="req-student-marital">` form field (الحالة المادية) from the registration form.
     - Removed the `pp-marital` display card from the admin student profile modal.
  2. **Application Logic (`src/main.js`)**:
     - Removed extraction and payload assignment of `maritalStatus` from the membership submission handler.
     - Updated student detail modal binder to handle optional/removed `pp-marital` safely.
  3. **Database Schema (`supabase_schema.sql`)**:
     - Removed `marital_status TEXT` column from `public.students` table definition.
- **Verification**: Code updated clean and ready.

---

### Date: 2026-07-31 (Feature: Mobile Responsiveness & Layout Optimization)
- **Task**: 
  - Complete overhaul of mobile support in `mzmz_app` to fix oversized typography, giant card paddings, cluttered top navigation header controls, touch target sizing, and table scrolling on smartphones and tablets.
- **Key Changes**:
  1. **HTML Header Controls (`index.html`)**:
     - Removed cluttering hardcoded inline flex styles on `.app-header-controls`, `.header-right`, and `.header-left`.
     - Standardized top navigation buttons with semantic CSS classes (`.header-btn`, `.header-badge`, `.header-theme-btn`, `.back-btn`).
  2. **Mobile Responsive CSS Engine (`style.css`)**:
     - Implemented fluid `clamp()` typography for `h1`, `h2`, `h3` (`clamp(1.25rem, 4vw + 0.5rem, 2rem)`) to prevent giant headings from consuming entire viewport height on portrait mobile screens.
     - Added CSS `@media (max-width: 768px)` and `@media (max-width: 480px)` responsive breakpoints.
     - Scaled down card paddings on mobile (`.card`, `.welcome-card`, `.dashboard-card`, `.role-card`) from `2.5rem` to `1rem - 1.25rem`.
     - Created `.table-responsive` and `.data-table-container` touch-scroll wrapper styling (`overflow-x: auto; -webkit-overflow-scrolling: touch;`).
     - Standardized mobile inputs, buttons, and touch targets to meet Apple & Android HIG guidelines (`min-height: 44px`).
- **Verification**: 
  - Ran `npm test` (3/3 tests passed).
  - Verified structure and responsive rules across viewport breakpoints.

---

### Date: 2026-08-01 (Fix: Night Mode Answer Options Visibility & Student Portal Grade UI Removal)
- **Task**: 
  1. Fixed exam answer options being invisible/unreadable in Night Mode (Dark Theme).
  2. Removed the display of student grades/scores from the student portal UI under Completed Exams.
- **Key Changes**:
  1. **Night Mode Styling Fix (`style.css`)**:
     - Added `body.dark-theme .option-choice` rules with a dark background (`rgba(255, 255, 255, 0.05)`), border (`1px solid var(--border-color)`), and proper text color (`var(--text-main)`).
     - Added dark theme hover (`rgba(255, 255, 255, 0.12)`) and selected states (`var(--primary-light)` background with `var(--primary-color)` border).
     - Added dark mode support for `.review-question-card` and `.review-option-row`.
  2. **Student Portal Grade UI Removal (`src/main.js`)**:
     - Removed the score display element (`<div style="font-weight: bold;">${score}</div>`) from the completed exams card template in `loadStudentExamsPortal()`. Completed exams now display status "تم الإنجاز ✅" without revealing score details.
- **Verification**:
  - Ran `npm run build` (Clean build in 319ms).
---

### Date: 2026-09-21 (Feature & Fix: Cloud Attendance System Overhaul & Dynamic Working Days)
- **Task**:
  1. Overhauled the attendance system from local client-side storage to Supabase Cloud Engine (`attendance_settings` & `attendance_records`).
  2. Enforced daily attendance window default from 8:00 PM to 12:00 AM (`20:00` - `23:59`).
  3. Integrated interactive student attendance box into `loadStudentExamsPortal` with 3 dynamic states (Open to Sign, Confirmed/Present with timestamp, Closed outside hours).
  4. Added dynamic working days vs. off-days ("عطلة رسمية") support:
     - When admin configures "أيام محددة" (`mode = 'custom'`), students on off-days see an official day-off card ("🌴 اليوم عطلة رسمية - لا يتطلب تسجيل الحضور").
     - Admin daily attendance view detects off-days dynamically and displays an active indicator badge.
- **Key Changes**:
  1. **Database Schema (`supabase_schema.sql`)**:
     - Added `attendance_settings` table (defaults: active=true, mode='all', selected_days=[], start_time='20:00', end_time='23:59').
     - Added `attendance_records` table with unique constraint `UNIQUE(student_phone, date)` and RLS policies for student registration and teacher administration.
  2. **HTML Markup (`index.html`)**:
     - Upgraded `#student-attendance-container` with `#student-attendance-banner`, `#student-attendance-success`, and `#student-attendance-closed` with dynamic badge, title, icon, and description elements.
     - Added cloud persistence controls, daily view date picker, and cumulative summary switchers in admin portal.
  3. **Application Logic (`src/main.js`)**:
     - Added `fetchAttendanceSettings()` and `saveAttendanceSettingsToSupabase()`.
     - Upgraded `loadStudentExamsPortal()` with day-of-week validation, duplicate prevention, and responsive UI state management.
     - Implemented dual-view admin attendance table (Daily view with live manual toggles & Cumulative view with presence/absence rate calculations).
  4. **CSS Styling (`style.css`)**:
     - Added `.student-attendance-box` variants (`.active-time`, `.signed-today`, `.closed-time`) fully compatible with light and dark themes.
- **Verification**:
  - `npm test` passed (3/3 unit tests).
  - `vite build` completed successfully without warnings or bundle errors.

---

### Date: 2026-09-21 (Feature: Official Client Certificate HTML/CSS Overhaul)
- **Task**:
  - Converted the official graduation certificate design provided by the client into a 100% dynamic HTML/CSS system.
  - Supported dynamic academic stage names ("شهادة درجات [المرحلة]") across all stages.
  - Dynamically generated subject rows and student grades according to stage requirements.
  - Simplified the result row strictly to "ناجحـــــة" per explicit user directive.
  - Ensured high-fidelity vector rendering, direct browser printing (`window.print` / PDF), and 2x high-resolution PNG export (`downloadCertAsImage`).
- **Key Changes**:
  1. **Assets (`public/cert_template_clean_bg.png`)**:
     - Pre-processed and extracted clean A4-proportioned background containing the authentic ornate golden frame, corner flourishes, Hauza logo, Quran emblem, verse calligraphy, and authorized administrative signatures.
  2. **HTML Markup (`index.html`)**:
     - Replaced legacy `#cert-print-area` with `.cert-official-container` containing `.cert-official-dynamic-body`, dynamic stage name (`#cert-stud-stage`), dynamic student name (`#cert-stud-name`), notice box, and dynamic table body (`#cert-official-table-tbody`).
  3. **CSS Styling (`style.css`)**:
     - Added `.cert-official-container`, `.cert-official-table` (`#1b3252` dark navy headers, gold/slate borders, clean typography) and `@media print` rules with `-webkit-print-color-adjust: exact;`.
  4. **Application Logic (`src/main.js`)**:
     - Overhauled `openCertificateModal(phone)` and `renderCertificateForStage(stageName, studentData, finalScores)`.
     - Bound dynamic table row generation with Arabic numerals (`١`, `٢`, `٣`...).
     - Updated `downloadCertAsImage()` and image background handlers to preserve parchment background color.
- **Verification**:
  - `npm test` passed (3/3 unit tests).
  - `vite build` succeeded with clean bundle generation.

---

### Date: 2026-11-03 (Feature & UI/UX: Student Portal Quick Tabs, Global Arabic Search, and SVG Icon Overhaul)
- **Task**:
  1. Implemented tab navigation switchers in the student portal for instantaneous transitions between login, registration, and inquiry views.
  2. Integrated Arabic-normalized search filtering across exam catalogues, stage distributions, and student evaluation tables.
  3. Replaced ad-hoc Unicode emojis across primary navigation and action buttons with consistent, clean SVG vectors.
  4. Streamlined public/delete-account.html interface for Google Play compliance.
- **Key Changes**:
  1. **HTML Markup (index.html)**:
     - Added #student-portal-tabs container with tabs (#tab-student-login-btn, #tab-student-register-btn, #tab-student-search-btn).
     - Added search input elements for admin exam management and student results lookup.
     - Modernized navigation icons with SVG paths.
  2. **Application Logic (src/main.js)**:
     - Added event listeners and style updaters for student portal tabs.
     - Enhanced search handling with 
ormalizeArabic and Latin digit conversion across exam list and results.
  3. **Verification**:
     - Vitest suite passed (20/20 unit tests across 2 test files).
     - Vite production build generated without errors (dist/).


---

### Date: 2026-11-04 (Security Remediation: Complete Elimination of Unauthenticated Student Directory Search)
- **Task & Problem**:
  - Investigated and addressed a severe security and privacy flaw introduced in commit `88d35a5` where unauthenticated visitors/students could search the entire registered student database (`students` table).
  - The lookup exposed student full names, phone numbers (PII), academic stages, and Hawza IDs, along with an auto-login bypass button (`تسجيل الدخول فوراً بهذا الرقم`).
- **Decisions & Actions**:
  - Implemented User Directive Option 1: Complete eradication of unauthenticated student directory search and lookup surfaces.
  - Eliminated the unauthenticated query endpoint and all associated UI elements.
- **Key Changes**:
  1. **HTML Markup (`index.html`)**:
     - Removed `#tab-student-search-btn` ("البحث والاستعلام") from `#student-portal-tabs`, retaining only legitimate tabs: "تسجيل الدخول" and "تقديم طلب جديد".
     - Removed the lookup banner (`#go-to-student-search-btn`) from `#student-verify-card`.
     - Fully removed the `#student-lookup-card` form and results container.
  2. **Application Logic (`src/main.js`)**:
     - Removed `"student-lookup-card"` from `this.studentCards` array.
     - Removed event listeners for `tab-student-search-btn`, `go-to-student-search-btn`, `lookup-back-to-verify-btn`, `lookup-go-to-register-btn`, and `student-lookup-form`.
     - Completely deleted `handleStudentLookup()` (which issued unauthenticated client-side queries against `supabase.from("students")`).
     - Completely deleted `fillStudentLogin()`.
- **Verification**:
  - Vitest suite passed (20/20 unit tests across 2 test files).
  - Vite production build succeeded (`dist/` generated cleanly).

---

### Date: 2026-12-07 (Student UX simplification, admin-only registration, admin search fix)
- **Search fix**: `isStudentApproved()` (status NULL/''/approved) added in `src/studentSearch.js` and used across admin lists to match server `_resolve_student`; search checks both `member_number` and `hawza_number`; registry keyed by `stud.id` (`lookupKey`); `fetchAllSupabaseRows` no longer stops on server max_rows < pageSize.
- **Login**: single card (name + code + login), helper buttons: terms, lookup, app install. Public registration removed; form moved to admin Students tab (`createStudentByAdmin`, auto-approved, optional hawza number).
- **Post-login**: vertical menu (attendance / exams / lectures) with `showStudentPortalSection()`; attendance shows big signed/not-signed state; exams split completed/not completed, no scores. Lectures + upload flow untouched.
- **Verification**: 56/56 vitest, vite build OK. Not manually tested in browser against live Supabase.
