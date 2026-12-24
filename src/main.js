import * as Grading from "./grading.js";
window.Grading = Grading;

import {
  MAX_LECTURE_FILE_BYTES,
  MAX_LECTURE_FILE_MB,
  LECTURE_SIGNED_URL_TTL,
  AUDIO_SKIP_SECONDS,
  formatLectureSize,
  formatLectureDuration,
  validateLectureFile,
  resolveAudioUploadMime,
  resolveAttachmentUploadMime,
  getAttachmentIcon,
  buildSafeStoragePath,
  deriveLectureTitleFromFile,
  deriveAudioPartLabel,
  getLectureAudioItems,
  getLectureAttachmentItems,
  collectLectureStoragePaths,
  computeSeekTarget,
  groupLecturesBySubject,
  getSupportedRecorderMimeType,
} from "./lectureMedia.js";
import { compressLectureAudio } from "./audioCompressor.js";
import {
  loadLectureProgressMap,
  getLectureProgress,
  saveLecturePlaybackPosition,
  setLectureCompleted,
  getResumeSeconds,
  getLecturesCompletionStats,
  findLastInProgressLecture,
} from "./lectureProgress.js";
import { filterAndRankStudents, scoreStudentSearchMatch, isStudentApproved } from "./studentSearch.js";

import "../src_old/domain/entities/Exam.js";
import "../src_old/domain/entities/Question.js";
import "../src_old/domain/entities/Submission.js";
import "../src_old/domain/entities/Student.js";

import "../src_old/domain/repositories/IExamRepository.js";
import "../src_old/domain/repositories/ISubmissionRepository.js";
import "../src_old/domain/repositories/IStudentRepository.js";

import "../src_old/domain/usecases/CreateExamUseCase.js";
import "../src_old/domain/usecases/GetExamUseCase.js";
import "../src_old/domain/usecases/SubmitExamUseCase.js";
import "../src_old/domain/usecases/GetSubmissionsUseCase.js";
import "../src_old/domain/usecases/SubmitMembershipUseCase.js";
import "../src_old/domain/usecases/ApproveStudentUseCase.js";
import "../src_old/domain/usecases/VerifyStudentUseCase.js";

import "../src_old/data/datasources/supabase.js";
import "../src_old/data/repositories/SupabaseExamRepository.js";
import "../src_old/data/repositories/SupabaseSubmissionRepository.js";
import "../src_old/data/repositories/SupabaseStudentRepository.js";

import "../src_old/presentation/controllers/AuthController.js";
import "../src_old/presentation/controllers/ExamCreatorController.js";
import "../src_old/presentation/controllers/ExamTakerController.js";

import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { createClient } from "@supabase/supabase-js";

// نستخدم نسخة المكتبة المضمّنة في الحزمة دائماً (تعمل بدون إنترنت خارجي وبإصدار ثابت)
if (typeof window !== "undefined") {
  window.supabase = { createClient };
}

const {
  normalizeArabic,
  toLatinDigits,
  normalizePhone,
  round2,
  formatScore,
  examType,
  examTargetsStudent,
  computeStageResults,
  isSecondSessionEligible,
  nextStageOf,
  findStageIndex,
  sectionForNextStage,
  splitEvenly,
  gradeAnswer,
  correctIndices,
  selectedIndices,
  optionText,
  percentOf,
  gradeWord,
  OVERALL_LABELS,
  SUBJECT_STATUS_LABELS,
  GRADED_TYPES,
  COMPONENT_MAX,
} = Grading;

const BAGHDAD_TZ = "Asia/Baghdad";

// التاريخ والوقت بتوقيت بغداد (مطابق لتحقق السيرفر من الحضور)
function baghdadNow() {
  const parts = {};
  try {
    new Intl.DateTimeFormat("en-GB", {
      timeZone: BAGHDAD_TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    })
      .formatToParts(new Date())
      .forEach((p) => (parts[p.type] = p.value));
  } catch (e) {
    const d = new Date();
    return {
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
      time: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
      dow: d.getDay(),
    };
  }
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    dow: dowMap[parts.weekday] ?? new Date().getDay(),
  };
}

function formatIsoDate(date) {
  return (
    date.getFullYear() +
    "-" +
    String(date.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(date.getDate()).padStart(2, "0")
  );
}

function shiftIsoDate(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return formatIsoDate(dt);
}

// View Manager
class AppViewManager {
  constructor() {
    this.currentUserId = null;
    this.currentExamId = null;
    this.currentStudent = null;

    // Bind global app instance and override native alert dialogs
    window.appController = this;
    window.alert = (msg) => {
      if (this && typeof this.showToast === "function") {
        this.showToast(String(msg), "info", 4000);
      }
    };

    // Repositories & Use Cases (Loaded from window object)
    this.studentRepository = new window.SupabaseStudentRepository();
    this.submitMembershipUseCase = new window.SubmitMembershipUseCase(
      this.studentRepository,
    );
    this.approveStudentUseCase = new window.ApproveStudentUseCase(
      this.studentRepository,
    );
    this.verifyStudentUseCase = new window.VerifyStudentUseCase(
      this.studentRepository,
    );

    // Core Controllers
    this.authController = new window.AuthController(this);
    this.creatorController = new window.ExamCreatorController(this);
    this.takerController = new window.ExamTakerController(this);

    this.initEventListeners();
    this.initRouting();
    // this.initDropdownMenu();
    this.updateTeacherMenuVisibility();
    this.populateBirthdateSelectors();
    this.fetchStructureSettings();

    // تصدير ميثودز الكلاس للنطاق العام لاستخدامها بـ HTML
    window.toggleCreatorCustomSubject = (val) =>
      this.toggleCreatorCustomSubject(val);
    window.closeExamDetailsModal = () => this.closeExamDetailsModal();
    window.openExamDetails = (examId, phone, name) =>
      this.openExamDetails(examId, phone, name);
    window.renderStudentsCumulativeRegistry = () =>
      this.renderStudentsCumulativeRegistry();
    window.startExamFromList = (examId) => this.startExamFromList(examId);
    window.scrollResultsTable = (deltaX) => {
      const scroller = document.getElementById("results-table-container");
      if (!scroller) return;
      const initialScroll = scroller.scrollLeft;
      scroller.scrollBy({ left: deltaX, behavior: "smooth" });
      setTimeout(() => {
        if (scroller.scrollLeft === initialScroll) {
          scroller.scrollBy({ left: -deltaX, behavior: "smooth" });
        }
      }, 60);
    };

    this.initNativeAppListeners();
  }

  initNativeAppListeners() {
    try {
      if (Capacitor && Capacitor.isNativePlatform()) {
        document.body.classList.add("is-native-app");
        // إخفاء أزرار وبانر «تحميل التطبيق» داخل تطبيق الأندرويد المثبّت بالفعل
        const downloadHeaderBtn = document.getElementById("btn-download-app-header");
        if (downloadHeaderBtn) downloadHeaderBtn.style.display = "none";
        const installBanner = document.getElementById("student-app-install-banner");
        if (installBanner) installBanner.style.display = "none";

        App.addListener("backButton", ({ canGoBack }) => {
          // 1. Close admin login/settings/apps modals if open
          const appsModalEl = document.getElementById("apps-modal");
          if (appsModalEl && (appsModalEl.style.display === "flex" || appsModalEl.style.display === "block")) {
            appsModalEl.style.display = "none";
            return;
          }
          const adminModal = document.getElementById("admin-modal");
          if (adminModal && (adminModal.style.display === "flex" || adminModal.style.display === "block")) {
            adminModal.style.display = "none";
            return;
          }

          // 2. Close exam details modal if open
          const detailsModal = document.getElementById("student-exam-details-modal");
          if (detailsModal && detailsModal.classList.contains("active")) {
            window.closeExamDetailsModal();
            return;
          }

          // 3. Close generic modals if any are visible
          const genericModal = document.querySelector(".modal[style*='display: flex'], .modal[style*='display: block']");
          if (genericModal) {
            genericModal.style.display = "none";
            document.body.classList.remove("printing-modal");
            return;
          }

          // 3.5 Guard accidental hardware/gesture back button during active exam
          if (this.examInProgress) {
            if (!this.confirmLeaveActiveExam()) {
              return;
            }
          }

          // 4. If viewing inside a sub-route/portal, navigate backward in history
          const hash = window.location.hash;
          if (hash && hash !== "#view-role-selection" && hash !== "#" && hash !== "") {
            window.history.back();
          } else {
            // 5. Exit application cleanly when at root view
            App.exitApp();
          }
        });
      }
    } catch (e) {
      console.warn("Capacitor native listeners initialization skipped:", e);
    }
  }

  // ملء خيارات تاريخ الميلاد يدوياً لضمان واقعية السنة
  populateBirthdateSelectors() {
    const daySelect = document.getElementById("req-student-birth-day");
    const monthSelect = document.getElementById("req-student-birth-month");
    const yearSelect = document.getElementById("req-student-birth-year");

    if (daySelect && monthSelect && yearSelect) {
      yearSelect.innerHTML = '<option value="">السنة (واقعية)</option>';

      for (let i = 1; i <= 31; i++) {
        daySelect.options.add(new Option(i, i));
      }
      for (let i = 1; i <= 12; i++) {
        monthSelect.options.add(new Option(i, i));
      }
      for (let i = 2026; i >= 1950; i--) {
        yearSelect.options.add(new Option(i, i));
      }
    }
  }

  async fetchStructureSettings(force = false) {
    if (this._cachedStructureSettings && !force) {
      return this._cachedStructureSettings;
    }
    
    const defaults = {
      stages: ["المرحلة الأولى", "المرحلة الثانية", "المرحلة الثالثة", "المرحلة الرابعة", "المرحلة الخامسة", "المرحلة السادسة"],
      subjects: ["التلاوة", "الفقه", "العقائد", "النحو", "المنطق", "علوم القران", "التفسر", "السيرة", "الأخلاق", "التنمية البشرية", "بلاغة", "الاسرة و الطفل"],
      sections: {},
      stage_subjects: {}
    };

    try {
      const supabase = window.getSupabaseClient();
      if (!supabase) {
        if (!this._cachedStructureSettings) this._cachedStructureSettings = defaults;
        return this._cachedStructureSettings;
      }
      const { data, error } = await supabase
        .from('structure_settings')
        .select('*')
        .eq('id', 'global')
        .maybeSingle();
        
      if (error) {
        console.error("Supabase fetch error:", error);
      }
      
      if (data) {
        this._cachedStructureSettings = {
          stages: data.stages || defaults.stages,
          subjects: data.subjects || defaults.subjects,
          sections: data.sections || defaults.sections,
          stage_subjects: data.stage_subjects || defaults.stage_subjects
        };
      } else {
        this._cachedStructureSettings = defaults;
      }
    } catch (err) {
      console.error(err);
      this._cachedStructureSettings = defaults;
    }
    
    return this._cachedStructureSettings;
  }

  async saveStructureSettingsToSupabase() {
    if (!this._cachedStructureSettings) return;
    this.showLoading();
    try {
      const supabase = window.getSupabaseClient();
      if (!supabase) throw new Error("لم يتم الاتصال بقاعدة البيانات. تأكد من إعدادات Supabase.");
      
      const { error } = await supabase
        .from('structure_settings')
        .upsert({
          id: 'global',
          stages: this._cachedStructureSettings.stages,
          subjects: this._cachedStructureSettings.subjects,
          sections: this._cachedStructureSettings.sections,
          stage_subjects: this._cachedStructureSettings.stage_subjects,
          updated_at: new Date().toISOString()
        });
      
      if (error) throw error;
      this.showToast("تم حفظ الهيكلية بنجاح في السحابة", "success");
      this.loadAdminStructureSettings();
    } catch (err) {
      console.error(err);
      const errMsg = err.message || JSON.stringify(err);
      if (errMsg.includes('row-level security') || errMsg.includes('JWT') || errMsg.includes('expired')) {
        alert("جلستك انتهت أو غير مصرح لك. سيتم توجيهك لتسجيل الدخول من جديد.");
        if (this.authController && this.authController.signOut) {
          this.authController.signOut();
        }
        document.getElementById("global-nav").style.display = "none";
        this.switchView("view-role-selection");
        const adminModal = document.getElementById("admin-modal");
        if (adminModal) adminModal.style.display = "flex";
        return;
      }
      alert("فشل الحفظ: " + errMsg);
      this.showToast("حدث خطأ: " + (err.message || "فشل غير معروف"), "error");
    } finally {
      this.hideLoading();
    }
  }

  async fetchAttendanceSettings(force = false) {
    if (this._cachedAttendanceSettings && !force) {
      return this._cachedAttendanceSettings;
    }

    const defaults = {
      active: true,
      mode: 'all',
      selected_days: [],
      time_mode: 'customtime',
      start_time: '20:00', // 8:00 PM
      end_time: '23:59',   // 12:00 PM (Midnight)
    };

    try {
      const supabase = window.getSupabaseClient();
      if (!supabase) {
        if (!this._cachedAttendanceSettings) this._cachedAttendanceSettings = defaults;
        return this._cachedAttendanceSettings;
      }
      const { data, error } = await supabase
        .from('attendance_settings')
        .select('*')
        .eq('id', 'global')
        .maybeSingle();

      if (error) {
        console.error("Supabase attendance_settings fetch error:", error);
      }

      if (data) {
        this._cachedAttendanceSettings = {
          active: data.active ?? defaults.active,
          mode: data.mode || defaults.mode,
          selected_days: Array.isArray(data.selected_days) ? data.selected_days : defaults.selected_days,
          time_mode: data.time_mode || defaults.time_mode,
          start_time: data.start_time || defaults.start_time,
          end_time: data.end_time || defaults.end_time,
        };
      } else {
        this._cachedAttendanceSettings = defaults;
      }
    } catch (err) {
      console.error("Error fetching attendance settings:", err);
      this._cachedAttendanceSettings = defaults;
    }

    return this._cachedAttendanceSettings;
  }

  async saveAttendanceSettingsToSupabase() {
    this.showLoading();
    try {
      const supabase = window.getSupabaseClient();
      if (!supabase) throw new Error("لم يتم الاتصال بقاعدة البيانات. تأكد من إعدادات Supabase.");

      const active = document.getElementById("admin-attendance-active")?.checked ?? false;
      const mode = document.getElementById("admin-attendance-mode")?.value || "all";
      const selected_days = [];
      if (mode === "custom") {
        document.querySelectorAll(".attendance-day-cb:checked").forEach((cb) => {
          selected_days.push(parseInt(cb.value));
        });
      }
      const time_mode = document.getElementById("admin-attendance-time-mode")?.value || "allday";
      const start_time = document.getElementById("admin-attendance-start-time")?.value || "20:00";
      const end_time = document.getElementById("admin-attendance-end-time")?.value || "23:59";

      const payload = {
        id: 'global',
        active,
        mode,
        selected_days,
        time_mode,
        start_time,
        end_time,
        updated_at: new Date().toISOString(),
      };

      const { error } = await supabase
        .from('attendance_settings')
        .upsert(payload);

      if (error) throw error;

      this._cachedAttendanceSettings = payload;
      this.showToast("تم حفظ إعدادات الحضور والغياب بنجاح في السحابة ", "success");
      await this.loadAdminAttendanceSettings();
      await this.loadAdminAttendanceTable();
    } catch (err) {
      console.error("Error saving attendance settings:", err);
      this.showError("حدث خطأ أثناء حفظ إعدادات الحضور: " + (err.message || err));
    } finally {
      this.hideLoading();
    }
  }


  getSectionsForStage(stageName) {
    if (!stageName || !this._cachedStructureSettings) return [];
    const sections = this._cachedStructureSettings.sections || {};
    if (Object.prototype.hasOwnProperty.call(sections, stageName)) {
      return sections[stageName];
    }
    const key = normalizeArabic(stageName);
    const found = Object.keys(sections).find((k) => normalizeArabic(k) === key);
    if (found) return sections[found];
    return ["أ", "ب", "ج", "د"];
  }

  saveSectionsForStage(stageName, sectionsArray) {
    if (!stageName || !this._cachedStructureSettings) return;
    this._cachedStructureSettings.sections[stageName] = sectionsArray;
    // We don't save to supabase automatically, wait for manual save
  }

  async populateTargetDropdowns(selectedStageForCheckboxes = null) {
    await this.fetchStructureSettings();
    
    const stageSelect = document.getElementById("creator-target-stage");
    const checkboxesContainer = document.getElementById(
      "creator-target-section-checkboxes",
    );
    const subjectSelect = document.getElementById("creator-subject");

    const allStages = this._cachedStructureSettings.stages;
    const allSubjects = this._cachedStructureSettings.subjects;
    const stageSubjects = this._cachedStructureSettings.stage_subjects;

    if (stageSelect) {
      // إعادة بناء الخيارات دائماً (قد تتغير المراحل من إدارة الهيكلية) مع الحفاظ على الاختيار الحالي
      const previousStage = stageSelect.value;
      stageSelect.innerHTML =
        `<option value="" disabled>-- اختر المرحلة --</option>` +
        allStages
          .map(
            (s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`,
          )
          .join("");
      stageSelect.value = previousStage && allStages.includes(previousStage) ? previousStage : "";

      // نستخدم onchange (وليس addEventListener مرة واحدة) حتى يبقى الحدث مربوطاً دائماً بالعنصر الحالي
      stageSelect.onchange = (e) => {
        this.populateTargetDropdowns(e.target.value);
      };
    }

    if (subjectSelect) {
      const currentStage = stageSelect ? stageSelect.value : null;
      const previousSubject = subjectSelect.value;

      if (!currentStage) {
        subjectSelect.innerHTML = `<option value="" disabled selected>-- يرجى اختيار المرحلة أولاً --</option>`;
        subjectSelect.disabled = true;
      } else {
        subjectSelect.disabled = false;
        let availableSubjects = allSubjects;
        const assigned = this.getStageSubjects(currentStage);
        if (assigned.length > 0) {
          availableSubjects = assigned;
        }

        subjectSelect.innerHTML =
          `<option value="" disabled>-- اختر المادة --</option>` +
          availableSubjects
            .map(
              (s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`,
            )
            .join("");
        subjectSelect.value = availableSubjects.includes(previousSubject) ? previousSubject : "";
      }
    }

    let targetStageForSections = selectedStageForCheckboxes;
    if (!targetStageForSections && stageSelect && stageSelect.value) {
      targetStageForSections = stageSelect.value;
    }

    if (checkboxesContainer && targetStageForSections) {
      // نحتفظ بالشعب المختارة فقط إذا لم تتغير المرحلة
      const previouslyChecked = new Set(
        checkboxesContainer.dataset.stage === targetStageForSections
          ? Array.from(checkboxesContainer.querySelectorAll(".creator-target-section-cb:checked")).map((cb) => cb.value)
          : [],
      );
      checkboxesContainer.dataset.stage = targetStageForSections;
      const stageSections = this.getSectionsForStage(
        targetStageForSections,
      );
      if (stageSections.length === 0) {
        checkboxesContainer.innerHTML = '<span class="text-danger" style="font-size:0.85rem;">لا توجد شعب مسجلة لهذه المرحلة. يرجى إضافتها من إدارة الهيكلية.</span>';
      } else {
        checkboxesContainer.innerHTML = stageSections
          .map(
            (s) => `
              <label style="display:flex; align-items:center; gap:5px; cursor:pointer;">
                <input type="checkbox" value="${escapeHtml(s)}" class="creator-target-section-cb" ${previouslyChecked.has(s) ? "checked" : ""}> ${escapeHtml(s)}
              </label>
            `,
          )
          .join("") +
          `<small class="text-muted" style="width:100%; font-size:0.78rem;">إذا لم تحدد أي شعبة سيُوجَّه الامتحان لكل شعب المرحلة.</small>`;
      }
    } else if (checkboxesContainer) {
      checkboxesContainer.dataset.stage = "";
      checkboxesContainer.innerHTML =
        '<span class="text-muted" style="font-size:0.85rem;">يرجى اختيار المرحلة أولاً لعرض الشعب.</span>';
    }
  }

  // مواد المرحلة المعيّنة من إدارة الهيكلية (مع تطابق مرن لكتابة اسم المرحلة)
  getStageSubjects(stageName) {
    const map = (this._cachedStructureSettings && this._cachedStructureSettings.stage_subjects) || {};
    if (Array.isArray(map[stageName]) && map[stageName].length > 0) return map[stageName];
    const key = normalizeArabic(stageName);
    const found = Object.keys(map).find((k) => normalizeArabic(k) === key);
    return found && Array.isArray(map[found]) ? map[found] : [];
  }

  async loadAdminStructureSettings() {
    await this.fetchStructureSettings();
    
    const subjectsList = document.getElementById("admin-subjects-list");
    const stagesList = document.getElementById("admin-stages-list");
    const sectionsList = document.getElementById("admin-sections-list");
    const stageFilter = document.getElementById("admin-section-stage-filter");
    const subjectStageFilter = document.getElementById("admin-subject-stage-filter");
    const stageSubjectsContainer = document.getElementById("admin-stage-subjects-container");
    const saveBtn = document.getElementById("btn-admin-save-structure");

    if (saveBtn && !saveBtn.dataset.listenerAttached) {
      saveBtn.addEventListener("click", () => this.saveStructureSettingsToSupabase());
      saveBtn.dataset.listenerAttached = "true";
    }

    const allStages = this._cachedStructureSettings.stages;
    const allSubjects = this._cachedStructureSettings.subjects;
    const stageSubjects = this._cachedStructureSettings.stage_subjects;

    const createListItem = (name, type, extraData = null) => {
      let extraAttr = extraData ? `data-ext="${escapeHtml(extraData)}"` : "";
      let dragAttr =
        type === "stage"
          ? `draggable="true" data-index="${allStages.indexOf(name)}"`
          : "";
      let dragStyle = type === "stage" ? "cursor: grab;" : "";
      return `<li ${dragAttr} class="struct-list-item" style="display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.03); padding: 8px 12px; border-radius: var(--radius-sm); border: 1px solid var(--border-color); ${dragStyle}">
            <span>${type === "stage" ? "↕ " : ""}${escapeHtml(name)}</span>
            <button class="btn-danger btn-delete-struct" data-type="${type}" data-name="${escapeHtml(name)}" ${extraAttr} style="padding: 4px 8px; font-size: 0.8rem;">حذف </button>
          </li>`;
    };

    if (subjectsList) {
      subjectsList.innerHTML = allSubjects
        .map((s) => createListItem(s, "subject"))
        .join("");
      this.filterAdminSubjects();
    }
    if (stagesList) {
      stagesList.innerHTML = allStages
        .map((s) => createListItem(s, "stage"))
        .join("");
      this.attachDragAndDropToStages(stagesList, allStages);
    }

    // Handle Sections
    if (stageFilter) {
      const currentSelection = stageFilter.value;
      stageFilter.innerHTML =
        `<option value="" disabled selected>-- اختر المرحلة لعرض شعبها --</option>` +
        allStages
          .map(
            (s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`,
          )
          .join("");
      if (currentSelection && allStages.includes(currentSelection)) {
        stageFilter.value = currentSelection;
      }

      const renderSectionsList = () => {
        const selectedStage = stageFilter.value;
        if (!selectedStage) {
          if (sectionsList)
            sectionsList.innerHTML =
              '<li class="text-muted" style="font-size:0.85rem;">يرجى اختيار المرحلة أولاً لعرض الشعب.</li>';
          return;
        }
        const stageSections = this.getSectionsForStage(selectedStage);
        if (sectionsList)
          sectionsList.innerHTML = stageSections
            .map((s) => createListItem(s, "section", selectedStage))
            .join("");

        attachDeleteListeners();
      };

      if (!stageFilter.dataset.listenerAttached) {
        stageFilter.addEventListener("change", renderSectionsList);
        stageFilter.dataset.listenerAttached = "true";
      }
      renderSectionsList();
    }
    
    // Handle Subject assignments to Stages
    if (subjectStageFilter) {
      const currentSelection = subjectStageFilter.value;
      subjectStageFilter.innerHTML =
        `<option value="" disabled selected>-- اختر المرحلة لتعيين المواد لها --</option>` +
        allStages
          .map(
            (s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`,
          )
          .join("");
      if (currentSelection && allStages.includes(currentSelection)) {
        subjectStageFilter.value = currentSelection;
      }
      
      const renderStageSubjectsList = () => {
        const selectedStage = subjectStageFilter.value;
        if (!selectedStage) {
          if (stageSubjectsContainer)
            stageSubjectsContainer.innerHTML =
              '<span class="text-muted" style="font-size:0.85rem;">يرجى اختيار المرحلة أولاً لعرض موادها.</span>';
          return;
        }
        
        const currentAssigned = stageSubjects[selectedStage] || [];
        
        if (stageSubjectsContainer) {
          stageSubjectsContainer.innerHTML = allSubjects.map(subject => {
            const isChecked = currentAssigned.includes(subject) ? 'checked' : '';
            return `
              <label style="display:flex; align-items:center; gap:5px; cursor:pointer;">
                <input type="checkbox" value="${escapeHtml(subject)}" class="assign-subject-cb" data-stage="${escapeHtml(selectedStage)}" ${isChecked}> 
                ${escapeHtml(subject)}
              </label>
            `;
          }).join("");
          
          // Attach listeners to checkboxes
          document.querySelectorAll('.assign-subject-cb').forEach(cb => {
            cb.addEventListener('change', (e) => {
              const stage = e.target.getAttribute('data-stage');
              const subject = e.target.value;
              const isChecked = e.target.checked;
              
              if (!this._cachedStructureSettings.stage_subjects[stage]) {
                this._cachedStructureSettings.stage_subjects[stage] = [];
              }
              
              if (isChecked && !this._cachedStructureSettings.stage_subjects[stage].includes(subject)) {
                this._cachedStructureSettings.stage_subjects[stage].push(subject);
              } else if (!isChecked) {
                this._cachedStructureSettings.stage_subjects[stage] = this._cachedStructureSettings.stage_subjects[stage].filter(s => s !== subject);
              }
            });
          });
        }
      };
      
      if (!subjectStageFilter.dataset.listenerAttached) {
        subjectStageFilter.addEventListener("change", renderStageSubjectsList);
        subjectStageFilter.dataset.listenerAttached = "true";
      }
      renderStageSubjectsList();
    }

    const attachDeleteListeners = () => {
      document.querySelectorAll(".btn-delete-struct").forEach((btn) => {
        btn.onclick = (e) => {
          const type = e.target.getAttribute("data-type");
          const name = e.target.getAttribute("data-name");
          const ext = e.target.getAttribute("data-ext");
          if (confirm(`هل أنت متأكد من حذف ${name}؟`)) {
            this.deleteStructureItem(type, name, ext);
          }
        };
      });
    };

    attachDeleteListeners();
  }

  attachDragAndDropToStages(listElement, allStages) {
    let draggedIndex = -1;
    const items = listElement.querySelectorAll('li[draggable="true"]');
    items.forEach((item) => {
      item.addEventListener("dragstart", (e) => {
        draggedIndex = parseInt(item.getAttribute("data-index"));
        e.dataTransfer.effectAllowed = "move";
        item.style.opacity = "0.5";
      });
      item.addEventListener("dragover", (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      });
      item.addEventListener("drop", (e) => {
        e.preventDefault();
        const targetIndex = parseInt(item.getAttribute("data-index"));
        if (
          draggedIndex !== targetIndex &&
          draggedIndex > -1 &&
          targetIndex > -1
        ) {
          const draggedStage = allStages.splice(draggedIndex, 1)[0];
          allStages.splice(targetIndex, 0, draggedStage);
          this._cachedStructureSettings.stages = allStages;
          this.loadAdminStructureSettings();
          this.populateTargetDropdowns();
        }
      });
      item.addEventListener("dragend", () => {
        item.style.opacity = "1";
      });
    });
  }

  deleteStructureItem(type, name, extraData = null) {
    if (!this._cachedStructureSettings) return;
    
    if (type === "section") {
      const stageName = extraData;
      if (!stageName) return;

      let stageSections = this.getSectionsForStage(stageName);
      stageSections = stageSections.filter((x) => x !== name);
      this.saveSectionsForStage(stageName, stageSections);
      this.loadAdminStructureSettings();
      this.populateTargetDropdowns();
      return;
    }

    if (type === "subject") {
      this._cachedStructureSettings.subjects = this._cachedStructureSettings.subjects.filter(x => x !== name);
      // Clean up assignments
      for (const stage in this._cachedStructureSettings.stage_subjects) {
        this._cachedStructureSettings.stage_subjects[stage] = this._cachedStructureSettings.stage_subjects[stage].filter(x => x !== name);
      }
    } else if (type === "stage") {
      this._cachedStructureSettings.stages = this._cachedStructureSettings.stages.filter(x => x !== name);
    }
    
    this.loadAdminStructureSettings();
    this.populateTargetDropdowns();
  }

  addStructureItem(type, name, extraData = null) {
    if (!name || name.trim() === "" || !this._cachedStructureSettings) return;
    name = name.trim();

    if (type === "section") {
      const stageName = extraData;
      if (!stageName) {
        alert("يرجى اختيار المرحلة أولاً لإضافة شعبة لها.");
        return;
      }
      let stageSections = this.getSectionsForStage(stageName);
      if (!stageSections.includes(name)) {
        stageSections.push(name);
        this.saveSectionsForStage(stageName, stageSections);
        this.loadAdminStructureSettings();
        this.populateTargetDropdowns();
      }
      return;
    }

    if (type === "subject") {
      if (!this._cachedStructureSettings.subjects.includes(name)) {
        this._cachedStructureSettings.subjects.push(name);
      }
    } else if (type === "stage") {
      if (!this._cachedStructureSettings.stages.includes(name)) {
        this._cachedStructureSettings.stages.push(name);
      }
    }
    
    this.loadAdminStructureSettings();
    this.populateTargetDropdowns();
  }

  async loadAdminsList() {
    const container = document.getElementById("admins-list-container");
    if (!container) return;

    const supabase = window.getSupabaseClient();
    if (!supabase) {
      container.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;"> لم يتم الاتصال بـ Supabase.</p>`;
      return;
    }

    container.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">جاري تحميل المشرفين...</p>`;

    try {
      const { data, error } = await supabase.rpc("list_admins");
      if (error) throw error;

      if (!data || data.length === 0) {
        container.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">لا يوجد مشرفين مسجلين.</p>`;
        return;
      }

      let html = `
        <table class="cert-official-table" style="width: 100%; border-collapse: collapse; margin-top: 0.5rem;">
          <thead>
            <tr style="background: var(--primary-light); color: var(--primary-color);">
              <th style="padding: 10px; text-align: right;">المشرف / المعرف</th>
              <th style="padding: 10px; text-align: center;">الرتبة</th>
              <th style="padding: 10px; text-align: center;">تاريخ الإضافة</th>
              <th style="padding: 10px; text-align: center;">الإجراءات</th>
            </tr>
          </thead>
          <tbody>
      `;

      data.forEach((admin) => {
        const isSuper = admin.role === "super_admin";
        const isSelf = admin.user_id === this.currentUserId;
        const roleBadge = isSuper
          ? `<span style="background: rgba(245, 158, 11, 0.15); color: #d97706; padding: 3px 10px; border-radius: 12px; font-weight: 700; font-size: 0.8rem; border: 1px solid rgba(245, 158, 11, 0.4);"> مدير عام</span>`
          : `<span style="background: rgba(16, 185, 129, 0.15); color: #059669; padding: 3px 10px; border-radius: 12px; font-weight: 700; font-size: 0.8rem; border: 1px solid rgba(16, 185, 129, 0.4);"> مشرف</span>`;

        const dateStr = admin.created_at
          ? new Date(admin.created_at).toLocaleDateString("ar-IQ", { year: "numeric", month: "short", day: "numeric" })
          : "-";

        const cleanEmail = (admin.email || "").replace("@hawza.local", "");
        const safeEmail = escapeHtml(cleanEmail);

        const actionBtn = isSuper || isSelf
          ? `<span style="color: var(--text-muted); font-size: 0.8rem;">محمي</span>`
          : `<button type="button" class="btn-danger btn-delete-admin" data-admin-id="${escapeHtml(admin.user_id)}" data-admin-email="${safeEmail}" style="padding: 4px 10px; font-size: 0.8rem; border-radius: 6px; cursor: pointer;"> حذف</button>`;

        html += `
          <tr style="border-bottom: 1px solid var(--border-color);">
            <td style="padding: 10px; font-weight: 600;">
              ${safeEmail}
              ${isSelf ? '<small style="color: var(--primary-color); margin-right: 4px;">(أنت)</small>' : ""}
            </td>
            <td style="padding: 10px; text-align: center;">${roleBadge}</td>
            <td style="padding: 10px; text-align: center; font-size: 0.85rem; color: var(--text-muted);">${dateStr}</td>
            <td style="padding: 10px; text-align: center;">${actionBtn}</td>
          </tr>
        `;
      });

      html += `</tbody></table>`;
      container.innerHTML = html;

      // ربط أزرار الحذف
      container.querySelectorAll(".btn-delete-admin").forEach((btn) => {
        btn.addEventListener("click", () => {
          const adminId = btn.getAttribute("data-admin-id");
          const adminEmail = btn.getAttribute("data-admin-email");
          this.deleteAdmin(adminId, adminEmail);
        });
      });

      this.filterAdminsList();
    } catch (err) {
      console.error("Error loading admins:", err);
      container.innerHTML = `<p class="text-danger text-center" style="padding: 1.5rem 0;"> فشل تحميل قائمة المشرفين: ${escapeHtml(err.message || "")}</p>`;
    }
  }

  async handleCreateAdminSubmit() {
    const usernameInput = document.getElementById("new-admin-username");
    const passwordInput = document.getElementById("new-admin-password");
    const roleSelect = document.getElementById("new-admin-role");
    const saveBtn = document.getElementById("btn-save-new-admin");

    const username = usernameInput?.value.trim() || "";
    const password = passwordInput?.value.trim() || "";
    const role = roleSelect?.value || "admin";

    if (!username || !password) {
      alert("يرجى إدخال اسم المشرف وكلمة المرور.");
      return;
    }

    if (password.length < 6) {
      alert("كلمة المرور يجب أن لا تقل عن 6 أحرف أو أرقام.");
      return;
    }

    const supabase = window.getSupabaseClient();
    if (!supabase) {
      alert("تعذر الاتصال بقاعدة البيانات.");
      return;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "جاري الحفظ...";
    }

    try {
      const { data, error } = await supabase.rpc("create_admin", {
        p_username: username,
        p_password: password,
        p_role: role,
      });

      if (error) throw error;

      alert(` تم إنشاء حساب المشرف (${username}) بنجاح!`);
      if (usernameInput) usernameInput.value = "";
      if (passwordInput) passwordInput.value = "";
      this.loadAdminsList();
    } catch (err) {
      console.error("Error creating admin:", err);
      alert(" فشل إنشاء المشرف: " + (err.message || "حدث خطأ غير متوقع"));
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = "حفظ وإنشاء المشرف ";
      }
    }
  }

  async deleteAdmin(adminId, adminEmail) {
    if (!confirm(`هل أنت متأكد من رغبتك بحذف المشرف (${adminEmail})؟ لن يتمكن من الدخول إلى لوحة التحكم بعد الحذف.`)) {
      return;
    }

    const supabase = window.getSupabaseClient();
    if (!supabase) return;

    this.showLoading();
    try {
      const { data, error } = await supabase.rpc("delete_admin", {
        p_user_id: adminId,
      });

      if (error) throw error;

      alert(` تم حذف المشرف (${adminEmail}) بنجاح.`);
      this.loadAdminsList();
    } catch (err) {
      console.error("Error deleting admin:", err);
      alert(" فشل حذف المشرف: " + (err.message || "حدث خطأ"));
    } finally {
      this.hideLoading();
    }
  }

  showLoading() {
    document.getElementById("loading-overlay").style.display = "flex";
  }

  hideLoading() {
    document.getElementById("loading-overlay").style.display = "none";
  }

  showToast(msg, type = "success", duration = 3500) {
    const container = document.getElementById("toast-container");
    if (!container) {
      console.warn("Toast container missing:", msg);
      return;
    }

    const icons = {
      success: "",
      error: "✕",
      info: "i",
    };
    const icon = icons[type] || "";

    const toast = document.createElement("div");
    toast.className = `app-toast app-toast-${type}`;
    // نص فقط (textContent) لأن الرسائل قد تحتوي أسماء أدخلها الزوار أو نصوص أخطاء
    toast.innerHTML = `
          <span class="app-toast-icon">${icon}</span>
          <span class="app-toast-message" style="white-space: pre-line;"></span>
          <button class="app-toast-close" title="إغلاق">✕</button>
        `;
    toast.querySelector(".app-toast-message").textContent = String(msg ?? "");

    const closeBtn = toast.querySelector(".app-toast-close");
    const removeToast = () => {
      if (toast.classList.contains("app-toast-hiding")) return;
      toast.classList.add("app-toast-hiding");
      setTimeout(() => {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 300);
    };

    closeBtn.addEventListener("click", removeToast);
    container.appendChild(toast);

    if (duration > 0) {
      setTimeout(removeToast, duration);
    }
  }

  showNotificationModal({
    title = "إشعار",
    message = "",
    type = "success",
    copyText = null,
    badgeValue = null,
    onConfirm = null,
  }) {
    const modal = document.getElementById("app-notification-modal");
    if (!modal) {
      this.showToast(message, type);
      return;
    }

    const iconEl = document.getElementById("notif-modal-icon");
    const titleEl = document.getElementById("notif-modal-title");
    const bodyEl = document.getElementById("notif-modal-body");
    const badgeBox = document.getElementById("notif-modal-badge-container");
    const badgeValEl = document.getElementById("notif-modal-badge-val");
    const copyBtn = document.getElementById("notif-modal-copy-btn");
    const confirmBtn = document.getElementById("notif-modal-confirm-btn");

    if (type === "error") {
      iconEl.className = "notif-modal-header-icon icon-error";
      iconEl.textContent = "✕";
    } else if (type === "info") {
      iconEl.className = "notif-modal-header-icon icon-info";
      iconEl.textContent = "i";
    } else {
      iconEl.className = "notif-modal-header-icon";
      iconEl.textContent = "";
    }

    titleEl.textContent = title;
    bodyEl.innerHTML = message;

    const valToCopy = copyText || badgeValue;
    if (valToCopy) {
      badgeBox.style.display = "block";
      badgeValEl.textContent = valToCopy;
      copyBtn.onclick = () => {
        window.copyTextSafe(String(valToCopy)).then((ok) => {
          if (ok) this.showToast(" تم النسخ بنجاح!", "success", 2500);
          else this.showToast("فشل النسخ تلقائياً، انسخه يدوياً.", "error");
        });
      };
    } else {
      badgeBox.style.display = "none";
    }

    modal.style.display = "flex";

    confirmBtn.onclick = () => {
      modal.style.display = "none";
      if (typeof onConfirm === "function") onConfirm();
    };
  }

  showError(msg) {
    if (typeof this.hideLoading === "function") {
      this.hideLoading();
    }
    this.showToast(msg, "error", 4500);
  }

  updateOnboardSteps() {
    for (let i = 1; i <= 4; i++) {
      const stepEl = document.getElementById(`onboard-step-${i}`);
      if (stepEl) {
        if (i === this.currentOnboardStep) {
          stepEl.style.display = "block";
          stepEl.style.animation = "none";
          // Trigger reflow to restart animation
          stepEl.offsetHeight;
          stepEl.style.animation = "slideInRight 0.4s ease forwards";
        } else {
          stepEl.style.display = "none";
        }
      }

      const dotEl = document.getElementById(`onboard-dot-${i}`);
      if (dotEl) {
        if (i === this.currentOnboardStep) {
          dotEl.classList.add("active");
        } else {
          dotEl.classList.remove("active");
        }
      }
    }

    const backBtn = document.getElementById("onboard-back-btn");
    const nextBtn = document.getElementById("onboard-next-btn");

    if (this.currentOnboardStep === 1) {
      backBtn.style.display = "none";
    } else {
      backBtn.style.display = "inline-flex";
    }

    if (this.currentOnboardStep === 4) {
      nextBtn.innerHTML = "العودة لتسجيل الدخول";
    } else {
      nextBtn.innerHTML = "التالي ";
    }
  }

  clearExamSessionState() {
    this.stopExamTimer();
    this.examInProgress = null;
    if (this._examBeforeUnload) {
      window.removeEventListener("beforeunload", this._examBeforeUnload);
      this._examBeforeUnload = null;
    }
  }

  confirmLeaveActiveExam() {
    if (!this.examInProgress) return true;
    const leave = window.confirm(
      "أنتِ حالياً داخل الامتحان ولم يتم تسليم إجاباتكِ بعد.\nهل تريدين الخروج حقاً؟ (إجاباتكِ محفوظة تلقائياً ويمكنكِ العودة لإكمالها قبل انتهاء الوقت)",
    );
    if (leave) {
      this.clearExamSessionState();
    }
    return leave;
  }

  switchView(viewId, updateHash = true) {
    const viewElement = document.getElementById(viewId);
    if (!viewElement) return false;

    if (this.examInProgress && viewId !== "view-exam-taker") {
      if (!this.confirmLeaveActiveExam()) {
        if (window.location.hash !== "#view-exam-taker" && window.history && window.history.pushState) {
          window.history.pushState(null, "", "#view-exam-taker");
        }
        return false;
      }
    }

    document.querySelectorAll(".view-container").forEach((view) => {
      view.style.display = "none";
    });
    viewElement.style.display = "block";
    // أثناء الامتحان نخفي شريط التنقل السفلي وأزرار الهيدر على الجوال ونمنع التحديث بالسحب للأسفل
    const inExam = viewId === "view-exam-taker";
    document.body.classList.toggle("exam-mode", inExam);
    document.documentElement.classList.toggle("exam-mode-active", inExam);

    const creatorsBtn = document.getElementById("top-right-creators-btn");
    const globalBackBtn = document.getElementById("global-back-btn");
    const isMainScreen = viewId === "view-role-selection";

    if (creatorsBtn) {
      creatorsBtn.style.display = isMainScreen ? "inline-flex" : "none";
    }

    if (globalBackBtn) {
      globalBackBtn.style.display = isMainScreen || inExam ? "none" : "inline-flex";
    }

    const globalNav = document.getElementById("global-nav");
    if (globalNav && viewId === "view-role-selection") {
      globalNav.style.display = "none";
    }

    if (updateHash && window.location.hash !== `#${viewId}`) {
      if (window.history && window.history.pushState) {
        window.history.pushState(null, "", `#${viewId}`);
      } else {
        window.location.hash = viewId;
      }
    }

    window.scrollTo(0, 0);
    this.updateMobileNavActiveState();
  }

  showStudentCard(cardId, updateHash = true) {
    // نموذج التسجيل أصبح من اختصاص الأساتذة فقط
    const safeCardId = cardId === "student-request-card" ? "student-verify-card" : cardId;
    const cards = [
      "student-onboarding-card",
      "student-verify-card",
      "student-lookup-card",
      "student-exams-list-card",
    ];
    cards.forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.style.display = id === safeCardId ? "block" : "none";
      }
    });

    if (updateHash) {
      const currentView = "view-student-entry";
      const newHash = `#${currentView}:${safeCardId}`;
      if (window.location.hash !== newHash) {
        if (window.history && window.history.pushState) {
          window.history.pushState(null, "", newHash);
        } else {
          window.location.hash = newHash;
        }
      }
    }
    this.updateMobileNavActiveState();
  }

  showStudentPortalSection(section = "menu") {
    this._activeStudentSection = section;
    const menuEl = document.getElementById("student-vertical-menu");
    const attEl = document.getElementById("student-portal-attendance-section");
    const examsEl = document.getElementById("student-portal-exams-section");
    const lecturesEl = document.getElementById("student-portal-lectures-section");
    const logoutBtn = document.getElementById("student-logout-from-exams");

    if (section !== "lectures") {
      this._pauseAllLectureAudios();
    }

    if (menuEl) menuEl.style.display = section === "menu" ? "flex" : "none";
    if (attEl) attEl.style.display = section === "attendance" ? "block" : "none";
    if (examsEl) examsEl.style.display = section === "exams" ? "block" : "none";
    if (lecturesEl) lecturesEl.style.display = section === "lectures" ? "block" : "none";
    if (logoutBtn) logoutBtn.style.display = section === "menu" ? "block" : "none";

    if (section === "attendance") {
      this.renderStudentAttendanceBox().catch((err) => console.warn("Attendance refresh failed:", err));
    } else if (section === "lectures") {
      this.loadStudentLectures();
    }
  }

  handleHashChange() {
    const rawHash = window.location.hash.replace("#", "").trim();
    if (this.examInProgress && rawHash !== "view-exam-taker") {
      if (!this.confirmLeaveActiveExam()) {
        if (window.history && window.history.pushState) {
          window.history.pushState(null, "", "#view-exam-taker");
        } else {
          window.location.hash = "view-exam-taker";
        }
        return;
      }
    }
    if (!rawHash) {
      this.restoreDefaultView(false);
      return;
    }
    this.navigateToHash(rawHash);
  }

  // التوجيه حسب الرابط مع حماية الشاشات التي تحتاج جلسة (المشرف/الطالبة)
  async navigateToHash(rawHash) {
    const [viewId, cardId] = rawHash.split(":");
    const targetView = document.getElementById(viewId);
    if (!targetView || !targetView.classList.contains("view-container")) {
      this.restoreDefaultView(true);
      return;
    }

    const adminViews = ["view-dashboard", "view-exam-results"];
    if (adminViews.includes(viewId)) {
      if (this.currentUserId) {
        this.switchView(viewId, false);
      } else {
        document.getElementById("global-nav").style.display = "flex";
        await this.authController.checkSession();
      }
      return;
    }

    // شاشات مؤقتة لا معنى لها بعد إعادة التحميل: نعيد الطالبة لبوابتها
    const transientStudentViews = ["view-exam-taker", "view-success", "view-exam-message"];
    if (transientStudentViews.includes(viewId) || (viewId === "view-student-entry" && cardId === "student-exams-list-card")) {
      if (viewId === "view-exam-taker" && this.examInProgress) {
        this.switchView(viewId, false);
        return;
      }
      this.switchView("view-student-entry", false);
      if (await this.ensureStudentLoggedIn()) {
        this.showStudentCard("student-exams-list-card", viewId !== "view-student-entry");
      } else {
        this.showStudentCard("student-verify-card", true);
      }
      return;
    }

    this.switchView(viewId, false);
    if (cardId) {
      this.showStudentCard(cardId, false);
    }
  }

  // تعيين الطالبة الحالية: نحتفظ بالاسم والرقم كما أدخلتهما لأنهما هويتها عند السيرفر
  setCurrentStudent(student, loginName, loginNumber) {
    this.currentStudent = {
      id: student.id,
      studentName: student.student_name || student.studentName,
      studentPhone: student.student_phone || student.studentPhone,
      memberNumber: student.member_number || student.hawza_number || student.memberNumber || Number(loginNumber),
      stage: student.stage,
      qualification: student.qualification,
      loginName: student.login_name || loginName || student.student_name,
    };
  }

  // استعادة جلسة الطالبة المحفوظة (إن وجدت) دون فتح البوابة
  async restoreStudentSession() {
    if (this.currentStudent) return true;
    const saved = localStorage.getItem("MZMZ_STUDENT_SESSION");
    if (!saved) return false;
    try {
      const sessionData = JSON.parse(saved);
      if (!sessionData || !sessionData.name || !sessionData.id) {
        localStorage.removeItem("MZMZ_STUDENT_SESSION");
        return false;
      }
      const student = await this.studentRepository.loginStudent(sessionData.name, sessionData.id);
      if (student) {
        this.setCurrentStudent(student, sessionData.name, sessionData.id);
        return true;
      }
      // الحساب لم يعد صالحاً (حُذف أو تغير الرقم)
      localStorage.removeItem("MZMZ_STUDENT_SESSION");
    } catch (e) {
      // خطأ شبكة: لا نحذف الجلسة حتى تحاول الطالبة مجدداً
      console.error("Auto login failed:", e);
    }
    return false;
  }

  async ensureStudentLoggedIn() {
    if (this.currentStudent) return true;
    if (!localStorage.getItem("MZMZ_STUDENT_SESSION")) return false;
    this.showLoading();
    try {
      if (await this.restoreStudentSession()) {
        await this.loadStudentExamsPortal();
        return true;
      }
      return false;
    } finally {
      this.hideLoading();
    }
  }

  initMobileNavigation() {
    const navItems = document.querySelectorAll(".mobile-nav-item");
    if (!navItems.length) return;

    navItems.forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (this.examInProgress && !this.confirmLeaveActiveExam()) {
          return;
        }
        // 1. Admin Tab Navigation
        const adminTabId = btn.dataset.adminTab;
        if (adminTabId) {
          const targetTabBtn = document.getElementById(adminTabId);
          if (targetTabBtn) {
            targetTabBtn.click();
          }
          this.updateMobileNavActiveState();
          return;
        }

        // 2. View Navigation (e.g. Home)
        const targetView = btn.dataset.view;
        if (targetView) {
          this.switchView(targetView);
          this.updateMobileNavActiveState();
          return;
        }

        // 3. Student Action Navigation
        const studentAction = btn.dataset.studentAction;
        if (studentAction) {
          const loggedIn = await this.ensureStudentLoggedIn();

          if (studentAction === "attendance") {
            if (loggedIn) {
              this.switchView("view-student-entry");
              this.showStudentCard("student-exams-list-card");
              this.showStudentPortalSection("attendance");
            } else {
              this.switchView("view-student-entry");
              this.showStudentCard("student-verify-card");
              this.showToast(
                "يرجى إدخال الاسم الثلاثي والرمز للوصول إلى الحضور",
                "info",
                3500
              );
            }
          } else if (studentAction === "exams") {
            if (loggedIn) {
              this.switchView("view-student-entry");
              this.showStudentCard("student-exams-list-card");
              this.showStudentPortalSection("exams");
            } else {
              this.switchView("view-student-entry");
              this.showStudentCard("student-verify-card");
              this.showToast(
                "يرجى إدخال الاسم الثلاثي والرمز لعرض الامتحانات",
                "info",
                3500
              );
            }
          } else if (studentAction === "profile") {
            if (loggedIn) {
              this.switchView("view-student-entry");
              this.showStudentCard("student-exams-list-card");
              this.showStudentPortalSection("menu");
            } else {
              this.switchView("view-student-entry");
              this.showStudentCard("student-verify-card");
            }
          }
        }
        this.updateMobileNavActiveState();
      });
    });
  }

  updateMobileNavActiveState() {
    const studentGroup = document.getElementById("mob-nav-student-group");
    const adminGroup = document.getElementById("mob-nav-admin-group");

    const activeView = document.querySelector(
      ".view-container[style*='display: block']"
    );
    const activeViewId = activeView ? activeView.id : "";

    if (activeViewId === "view-dashboard") {
      if (studentGroup) studentGroup.style.display = "none";
      if (adminGroup) adminGroup.style.display = "flex";

      // Highlight active admin tab in bottom nav
      const activeAdminTab = document.querySelector(
        ".admin-nav-tabs .tab-btn.active"
      );
      const activeAdminTabId = activeAdminTab
        ? activeAdminTab.id
        : "tab-exams-btn";

      if (adminGroup) {
        adminGroup.querySelectorAll(".mobile-nav-item").forEach((btn) => {
          if (btn.dataset.adminTab === activeAdminTabId) {
            btn.classList.add("active");
          } else {
            btn.classList.remove("active");
          }
        });
      }
    } else {
      if (adminGroup) adminGroup.style.display = "none";
      if (studentGroup) studentGroup.style.display = "flex";

      if (studentGroup) {
        studentGroup.querySelectorAll(".mobile-nav-item").forEach((btn) => {
          btn.classList.remove("active");
        });
        const navHome = document.getElementById("mob-nav-home");
        const navExams = document.getElementById("mob-nav-exams");
        const navProfile = document.getElementById("mob-nav-profile");

        if (activeViewId === "view-role-selection" || !activeViewId) {
          if (navHome) navHome.classList.add("active");
        } else if (activeViewId === "view-student-entry") {
          const activeCard = document.querySelector(
            "#view-student-entry .form-card[style*='display: block']"
          );
          const activeCardId = activeCard ? activeCard.id : "";
          if (activeCardId === "student-exams-list-card") {
            if (navExams) navExams.classList.add("active");
          } else if (activeCardId === "student-verify-card") {
            if (navProfile) navProfile.classList.add("active");
          } else {
            if (navHome) navHome.classList.add("active");
          }
        }
      }
    }
  }

  updateTeacherMenuVisibility() {
    const authorized = localStorage.getItem("mzmz_admin_authorized") === "true";
    const menuItem = document.getElementById("menu-item-teacher");
    if (menuItem) {
      menuItem.style.display = authorized ? "block" : "none";
    }

    const teacherCard = document.getElementById("role-teacher-card");
    if (teacherCard) {
      teacherCard.style.display = authorized ? "block" : "none";
    }

    const backHomeBtn = document.getElementById("student-back-home");
    if (backHomeBtn) {
      backHomeBtn.style.display = authorized ? "block" : "none";
    }

    const btnAdminGateTrigger = document.getElementById(
      "btn-admin-gate-trigger",
    );
    if (btnAdminGateTrigger) {
      btnAdminGateTrigger.style.display = authorized ? "none" : "block";
    }
  }

  initDropdownMenu() {
    const menuBtn = document.getElementById("menu-dots-btn");
    const dropdown = document.getElementById("menu-dropdown-content");

    menuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dropdown.style.display =
        dropdown.style.display === "flex" ? "none" : "flex";
    });

    document.addEventListener("click", () => {
      dropdown.style.display = "none";
    });

    const aboutModal = document.getElementById("about-modal");
    document
      .getElementById("menu-item-about")
      .addEventListener("click", (e) => {
        e.preventDefault();
        aboutModal.style.display = "flex";
      });
    document.getElementById("about-close-btn").addEventListener("click", () => {
      aboutModal.style.display = "none";
    });

    window.triggerSecretAdmin = (e) => {
      if (e) e.stopPropagation();
      const aboutModal = document.getElementById("about-modal");
      if (aboutModal) aboutModal.style.display = "none";

      document.getElementById("admin-gate-id").value = "";
      document.getElementById("admin-gate-password").value = "";
      document.getElementById("admin-auth-modal").style.display = "flex";
    };

    document
      .getElementById("menu-item-teacher")
      .addEventListener("click", (e) => {
        e.preventDefault();
        document.getElementById("global-nav").style.display = "flex";
        this.authController.checkSession();
      });

    const appsModal = document.getElementById("apps-modal");
    document.getElementById("menu-item-apps").addEventListener("click", (e) => {
      e.preventDefault();
      appsModal.style.display = "flex";
    });
    document.getElementById("apps-close-btn").addEventListener("click", () => {
      appsModal.style.display = "none";
    });
    document.getElementById("apps-web-run").addEventListener("click", (e) => {
      e.preventDefault();
      appsModal.style.display = "none";
    });

    const creatorsModal = document.getElementById("creators-modal");
    if (creatorsModal && document.getElementById("menu-item-creators")) {
      document
        .getElementById("menu-item-creators")
        .addEventListener("click", (e) => {
          e.preventDefault();
          creatorsModal.style.display = "flex";
        });
    }
  }

  initEventListeners() {
    this.initMobileNavigation();
    this.updateMobileNavActiveState();
    this.initAppDownload();
    this.initAdminLectures();
    this.initStudentLectures();

    // التحكم بواجهة النخبة (Elite Galaxy Modal) - من قام بصنع التطبيق
    const eliteModal =
      document.getElementById("elite-galaxy-modal") ||
      document.getElementById("creators-modal");
    const openEliteModal = (e) => {
      if (e) e.preventDefault();
      if (eliteModal) {
        eliteModal.setAttribute("aria-hidden", "false");
        eliteModal.style.display = "flex";
        document.body.style.overflow = "hidden";
      }
    };
    const closeEliteModal = (e) => {
      if (e) e.preventDefault();
      if (eliteModal) {
        eliteModal.setAttribute("aria-hidden", "true");
        eliteModal.style.display = "none";
        document.body.style.overflow = "";
      }
    };

    const topBtn = document.getElementById("top-right-creators-btn");
    if (topBtn) {
      topBtn.addEventListener("click", openEliteModal);
    }

    const menuBtnCreators = document.getElementById("menu-item-creators");
    if (menuBtnCreators) {
      menuBtnCreators.addEventListener("click", openEliteModal);
    }

    const closeBtnCreators = document.getElementById("creators-close-btn");
    if (closeBtnCreators) {
      closeBtnCreators.addEventListener("click", closeEliteModal);
    }

    if (eliteModal) {
      eliteModal.addEventListener("click", (event) => {
        if (event.target === eliteModal) closeEliteModal(event);
      });
      document.addEventListener("keydown", (event) => {
        if (
          event.key === "Escape" &&
          (eliteModal.getAttribute("aria-hidden") === "false" ||
            eliteModal.style.display === "flex")
        ) {
          closeEliteModal(event);
        }
      });
    }

    // إعداد وإدارة النبذة الثابتة أعلى الامتحانات من داخل التطبيق
    const defaultMotto =
      "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ ۞ حَوّْزَةُ أُمِّ الْبَنِين (عَلَيْهَا السَّلَام) ۞ «طَلَبُ الْعِلْمِ فَرِيضَةٌ»";
    const mottoInput = document.getElementById("admin-exam-motto-input");
    const saveMottoBtn = document.getElementById("btn-save-exam-motto");
    const resetMottoBtn = document.getElementById("btn-reset-exam-motto");

    if (mottoInput) {
      mottoInput.value =
        localStorage.getItem("mzmz_exam_header_motto") || defaultMotto;
    }
    if (saveMottoBtn) {
      saveMottoBtn.addEventListener("click", () => {
        if (mottoInput && mottoInput.value.trim() !== "") {
          localStorage.setItem(
            "mzmz_exam_header_motto",
            mottoInput.value.trim(),
          );
          alert(
            " تم حفظ وتطبيق النبذة بنجاح! ستظهر الآن بثبات أعلى جميع اختبارات الطلاب.",
          );
        } else {
          alert(" الرجاء كتابة عبارة قبل الحفظ.");
        }
      });
    }
    if (resetMottoBtn) {
      resetMottoBtn.addEventListener("click", () => {
        localStorage.setItem("mzmz_exam_header_motto", defaultMotto);
        if (mottoInput) mottoInput.value = defaultMotto;
        alert("↺ تم استعادة النبذة الافتراضية بنجاح.");
      });
    }

    // Theme toggle logic
    const themeBtn = document.getElementById("theme-toggle-btn");
    if (themeBtn) {
      // Check saved preference
      if (localStorage.getItem("mzmz_theme") === "dark") {
        document.body.classList.add("dark-theme");
        themeBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>';
      }

      themeBtn.addEventListener("click", () => {
        document.body.classList.toggle("dark-theme");
        const isDark = document.body.classList.contains("dark-theme");
        themeBtn.innerHTML = isDark ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>' : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>';
        localStorage.setItem("mzmz_theme", isDark ? "dark" : "light");
      });
    }

    const adminModal = document.getElementById("admin-auth-modal");

    // Show modal when clicking "دخول المشرف"
    const adminGateTrigger = document.getElementById("btn-admin-gate-trigger");
    if (adminGateTrigger) {
      adminGateTrigger.addEventListener("click", () => {
        // في الوضع المتصل بالسحابة (Supabase)، يتم توجيه المشرف مباشرة للمصادقة السحابية الآمنة
        if (window.getSupabaseClient()) {
          document.getElementById("global-nav").style.display = "flex";
          this.authController.checkSession();
          return;
        }
        document.getElementById("admin-gate-id").value = "";
        document.getElementById("admin-gate-password").value = "";
        adminModal.style.display = "flex";
      });
    }

    // Close modal when clicking cancel
    const adminGateCancel = document.getElementById("admin-gate-cancel-btn");
    if (adminGateCancel) {
      adminGateCancel.addEventListener("click", () => {
        adminModal.style.display = "none";
      });
    }

    // Handle login form submission
    const adminGateForm = document.getElementById("admin-gate-form");
    if (adminGateForm) {
      adminGateForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const id = document.getElementById("admin-gate-id").value.trim();
        const password = document
          .getElementById("admin-gate-password")
          .value.trim();

        if (window.getSupabaseClient()) {
          adminModal.style.display = "none";
          document.getElementById("global-nav").style.display = "flex";
          const authEmail = id.includes("@") ? id : `${id}@hawza.local`;
          this.authController.signIn(authEmail, password);
        } else {
          alert(" يرجى تهيئة الاتصال بـ Supabase أولاً.");
        }
      });
    }

    // Handle secure teacher login submission (Email-based)
    const authLoginForm = document.getElementById("auth-login-form");
    if (authLoginForm) {
      authLoginForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const email = document.getElementById("auth-email")?.value.trim() || "";
        const password =
          document.getElementById("auth-password")?.value.trim() || "";

        if (email && password) {
          const authEmail = email.includes("@")
            ? email
            : `${email}@hawza.local`;
          this.authController.signIn(authEmail, password);
        } else {
          alert("يرجى إدخال البريد الإلكتروني وكلمة المرور.");
        }
      });
    }

    // أحداث شاشة اختيار الدور (طالب / معلم) - مقتبس من haz.1
    document
      .getElementById("role-student-card")
      .addEventListener("click", async () => {
        this.switchView("view-student-entry");
        if (await this.ensureStudentLoggedIn()) {
          this.showStudentCard("student-exams-list-card");
          return;
        }
        this.showStudentCard("student-verify-card");
      });

    // Onboarding / Terms logic
    document
      .getElementById("onboard-next-btn")
      ?.addEventListener("click", () => {
        if (this.currentOnboardStep < 4) {
          this.currentOnboardStep++;
          this.updateOnboardSteps();
        } else {
          this.showStudentCard("student-verify-card");
        }
      });

    document
      .getElementById("onboard-back-btn")
      .addEventListener("click", () => {
        if (this.currentOnboardStep > 1) {
          this.currentOnboardStep--;
          this.updateOnboardSteps();
        }
      });

    document
      .getElementById("go-to-verify-membership-onboard-btn")
      .addEventListener("click", (e) => {
        e.preventDefault();
        this.showStudentCard("student-verify-card");
      });

    document
      .getElementById("role-teacher-card")
      .addEventListener("click", () => {
        document.getElementById("global-nav").style.display = "flex";
        this.authController.checkSession();
      });

    document
      .getElementById("student-back-home")
      .addEventListener("click", () => {
        this.switchView("view-role-selection");
      });

    // Logout
    document.getElementById("nav-logout").addEventListener("click", async () => {
      localStorage.removeItem("mzmz_admin_authorized");
      this.updateTeacherMenuVisibility();
      await this.authController.signOut();
      this.currentUserId = null;
      this.academicCache = null;
      this.currentRegistry = null;
      document.getElementById("global-nav").style.display = "none";
      this.switchView("view-role-selection");
    });

    // Dashboard Tabs Routing (مقتبس من haz.1)
    const switchAdminTab = (activeTabId, activeBtnId) => {
      // إخفاء جميع الأقسام
      document.getElementById("tab-exams-content").style.display = "none";
      document.getElementById("tab-create-content").style.display = "none";
      document.getElementById("tab-students-content").style.display = "none";
      document.getElementById("tab-registry-content").style.display = "none";
      document.getElementById("tab-attendance-content").style.display = "none";
      document.getElementById("tab-structure-content").style.display = "none";
      const tabAdminsContent = document.getElementById("tab-admins-content");
      if (tabAdminsContent) tabAdminsContent.style.display = "none";
      const tabLecturesContent = document.getElementById("tab-lectures-content");
      if (tabLecturesContent) tabLecturesContent.style.display = "none";

      // إظهار القسم النشط
      document.getElementById(activeTabId).style.display = "block";

      // إزالة الفئة النشطة من جميع الأزرار
      document
        .querySelectorAll(".tab-btn")
        .forEach((btn) => btn.classList.remove("active"));

      // إضافة الفئة النشطة للزر المحدد
      document.getElementById(activeBtnId).classList.add("active");
      this.updateMobileNavActiveState();
    };

    document.getElementById("tab-exams-btn").addEventListener("click", () => {
      switchAdminTab("tab-exams-content", "tab-exams-btn");
      this.creatorController.loadMyExams();
    });

    document.getElementById("tab-create-btn").addEventListener("click", () => {
      switchAdminTab("tab-create-content", "tab-create-btn");
      this.renderExamCreator();
    });

    document
      .getElementById("tab-students-btn")
      .addEventListener("click", () => {
        switchAdminTab("tab-students-content", "tab-students-btn");
        this.loadStudentsList();
      });

    // أحداث أزرار فرز الطلاب
    document.querySelectorAll(".sort-student-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const sortType = e.target.getAttribute("data-sort");
        const currentSort = this.currentStudentSort || {
          by: "date",
          order: "desc",
        };
        const order =
          currentSort.by === sortType && currentSort.order === "asc"
            ? "desc"
            : "asc";
        this.currentStudentSort = { by: sortType, order };

        document.querySelectorAll(".sort-student-btn").forEach((b) => {
          b.style.fontWeight = "normal";
          b.style.border = "1px solid var(--border-color)";
        });
        e.target.style.fontWeight = "bold";
        e.target.style.border = "2px solid var(--primary-color)";

        this.loadStudentsList();
      });
    });

    document
      .getElementById("tab-registry-btn")
      .addEventListener("click", () => {
        switchAdminTab("tab-registry-content", "tab-registry-btn");
        // بطاقة "إدارة بيانات الأعضاء" (الترقية وتعديل المراحل) موجودة داخل تبويب السجل
        this.renderStudentsCumulativeRegistry();
        this.loadStudentsList();
      });

    document
      .getElementById("tab-attendance-btn")
      .addEventListener("click", () => {
        switchAdminTab("tab-attendance-content", "tab-attendance-btn");
        this.loadAdminAttendanceSettings();
        this.loadAdminAttendanceTable();
      });

    document
      .getElementById("tab-structure-btn")
      ?.addEventListener("click", () => {
        switchAdminTab("tab-structure-content", "tab-structure-btn");
        this.loadAdminStructureSettings();
      });

    document
      .getElementById("tab-admins-btn")
      ?.addEventListener("click", () => {
        switchAdminTab("tab-admins-content", "tab-admins-btn");
        this.loadAdminsList();
      });

    document
      .getElementById("tab-lectures-btn")
      ?.addEventListener("click", () => {
        switchAdminTab("tab-lectures-content", "tab-lectures-btn");
        this.loadAdminLectures();
      });

    document
      .getElementById("admin-create-admin-form")
      ?.addEventListener("submit", (e) => {
        e.preventDefault();
        this.handleCreateAdminSubmit();
      });

    document
      .getElementById("btn-refresh-admins")
      ?.addEventListener("click", () => {
        this.loadAdminsList();
      });

    document
      .getElementById("btn-admin-add-subject")
      ?.addEventListener("click", () => {
        const input = document.getElementById("admin-new-subject");
        this.addStructureItem("subject", input.value);
        input.value = "";
      });

    document
      .getElementById("btn-admin-add-stage")
      ?.addEventListener("click", () => {
        const input = document.getElementById("admin-new-stage");
        this.addStructureItem("stage", input.value);
        input.value = "";
      });

    document
      .getElementById("btn-admin-add-section")
      ?.addEventListener("click", () => {
        const input = document.getElementById("admin-new-section");
        const stageFilter = document.getElementById(
          "admin-section-stage-filter",
        );
        const selectedStage = stageFilter ? stageFilter.value : null;

        this.addStructureItem("section", input.value, selectedStage);
        input.value = "";
      });

    // Attendance Admin Settings Listeners
    const attendanceActiveCb = document.getElementById(
      "admin-attendance-active",
    );

    const attendanceModeSelect = document.getElementById(
      "admin-attendance-mode",
    );
    const attendanceCustomDays = document.getElementById(
      "admin-attendance-custom-days",
    );
    const btnSaveAttendance = document.getElementById(
      "btn-save-attendance-settings",
    );

    const attendanceTimeModeSelect = document.getElementById(
      "admin-attendance-time-mode",
    );
    const attendanceCustomTime = document.getElementById(
      "admin-attendance-custom-time",
    );

    if (attendanceModeSelect) {
      attendanceModeSelect.addEventListener("change", (e) => {
        if (e.target.value === "custom") {
          attendanceCustomDays.style.display = "flex";
        } else {
          attendanceCustomDays.style.display = "none";
        }
      });
    }

    if (attendanceTimeModeSelect) {
      attendanceTimeModeSelect.addEventListener("change", (e) => {
        if (e.target.value === "customtime") {
          attendanceCustomTime.style.display = "flex";
        } else {
          attendanceCustomTime.style.display = "none";
        }
      });
    }

    if (btnSaveAttendance) {
      btnSaveAttendance.addEventListener("click", () => {
        this.saveAttendanceSettingsToSupabase();
      });
    }

    const btnViewDaily = document.getElementById("btn-attendance-view-daily");
    const btnViewSummary = document.getElementById("btn-attendance-view-summary");
    const dateContainer = document.getElementById("admin-attendance-date-container");

    if (btnViewDaily && btnViewSummary) {
      btnViewDaily.addEventListener("click", () => {
        this.attendanceViewMode = "daily";
        btnViewDaily.className = "btn-primary";
        btnViewSummary.className = "btn-secondary";
        if (dateContainer) dateContainer.style.display = "block";
        this.loadAdminAttendanceTable();
      });

      btnViewSummary.addEventListener("click", () => {
        this.attendanceViewMode = "summary";
        btnViewSummary.className = "btn-primary";
        btnViewDaily.className = "btn-secondary";
        if (dateContainer) dateContainer.style.display = "none";
        this.loadAdminAttendanceTable();
      });
    }

    const datePicker = document.getElementById("admin-attendance-date");
    if (datePicker) {
      // تاريخ اليوم بتوقيت بغداد (نفس تاريخ تسجيل الطالبات)
      datePicker.value = baghdadNow().date;

      datePicker.addEventListener("change", () => {
        this.loadAdminAttendanceTable();
      });

      document.getElementById("btn-prev-day")?.addEventListener("click", () => {
        if (!datePicker.value) return;
        datePicker.value = shiftIsoDate(datePicker.value, -1);
        this.loadAdminAttendanceTable();
      });

      document.getElementById("btn-next-day")?.addEventListener("click", () => {
        if (!datePicker.value) return;
        datePicker.value = shiftIsoDate(datePicker.value, 1);
        this.loadAdminAttendanceTable();
      });

      document
        .getElementById("btn-today-day")
        ?.addEventListener("click", () => {
          datePicker.value = baghdadNow().date;
          this.loadAdminAttendanceTable();
        });
    }

    const stageFilter = document.getElementById("admin-attendance-filter-stage");
    if (stageFilter) {
      stageFilter.addEventListener("change", () => {
        this.loadAdminAttendanceTable();
      });
    }

    const sectionFilter = document.getElementById("admin-attendance-filter-section");
    if (sectionFilter) {
      sectionFilter.addEventListener("change", () => {
        this.loadAdminAttendanceTable();
      });
    }

    const btnLoadAttendance = document.getElementById("btn-load-attendance");
    if (btnLoadAttendance) {
      btnLoadAttendance.addEventListener("click", () => {
        this.loadAdminAttendanceTable();
      });
    }


    document
      .getElementById("results-back-btn")
      .addEventListener("click", () => {
        this.switchView("view-dashboard");
        document.getElementById("tab-exams-btn").click();
      });

    // Student Login Helper Buttons (Terms & Self-Lookup)
    document
      .getElementById("btn-open-student-terms")
      ?.addEventListener("click", (e) => {
        e.preventDefault();
        this.showStudentCard("student-onboarding-card");
        this.currentOnboardStep = 1;
        this.updateOnboardSteps();
      });

    const openStudentLookup = (e) => {
      if (e) e.preventDefault();
      this.showStudentCard("student-lookup-card");
      const resBox = document.getElementById("student-lookup-results-container");
      if (resBox && !resBox.innerHTML.trim()) {
        resBox.innerHTML = "";
      }
      document.getElementById("student-lookup-name")?.focus();
    };
    document.getElementById("go-to-student-search-btn")?.addEventListener("click", openStudentLookup);
    document.getElementById("lookup-back-to-verify-btn")?.addEventListener("click", () => {
      this.showStudentCard("student-verify-card");
    });
    document.getElementById("student-lookup-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      await this.handleStudentSelfLookup();
    });

    // Admin Exclusive: Toggle New Student Registration Form
    const toggleAdminRegBtn = document.getElementById("btn-toggle-admin-register-form");
    const adminRegWrapper = document.getElementById("admin-register-form-wrapper");
    if (toggleAdminRegBtn && adminRegWrapper) {
      toggleAdminRegBtn.addEventListener("click", () => {
        const isOpen = adminRegWrapper.style.display === "block";
        adminRegWrapper.style.display = isOpen ? "none" : "block";
        toggleAdminRegBtn.textContent = isOpen ? "فتح نموذج التسجيل" : "إخفاء النموذج";
      });
    }

    const adminRegStageSelect = document.getElementById("req-admin-stage");
    const adminRegSecSelect = document.getElementById("req-admin-section");
    if (adminRegStageSelect && adminRegSecSelect) {
      adminRegStageSelect.addEventListener("change", () => {
        const secs = this.getSectionsForStage(adminRegStageSelect.value) || [];
        adminRegSecSelect.innerHTML = secs.length
          ? secs.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("")
          : `<option value="">غير محدد</option>`;
      });
    }

    // تهيئة بحث وتصفية امتحانات الطالبة
    this.setupStudentExamSearch();
    // تهيئة خاصية البحث في جميع أقسام الموقع ولوحات التحكم
    this.setupGlobalSearchListeners();

    // Conditional visibility for new Academic and Hawza fields
    const academicStudySelect = document.getElementById("req-academic-study");
    const academicDeptContainer = document.getElementById(
      "req-academic-dept-container",
    );
    if (academicStudySelect && academicDeptContainer) {
      academicStudySelect.addEventListener("change", (e) => {
        const val = e.target.value;
        if (val === "بكالوريوس" || val === "ماجستير" || val === "دكتوراه") {
          academicDeptContainer.style.display = "block";
        } else {
          academicDeptContainer.style.display = "none";
        }
      });
    }

    const hawzaStudySelect = document.getElementById("req-hawza-study");
    const hawzaDescContainer = document.getElementById(
      "req-hawza-desc-container",
    );
    if (hawzaStudySelect && hawzaDescContainer) {
      hawzaStudySelect.addEventListener("change", (e) => {
        if (e.target.value === "نعم") {
          hawzaDescContainer.style.display = "block";
        } else {
          hawzaDescContainer.style.display = "none";
        }
      });
    }

    // Teacher/Admin Exclusive Student Registration Submission
    document
      .getElementById("student-request-form")
      ?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const firstName = document
          .getElementById("req-student-first-name")
          .value.trim();
        const fatherName = document
          .getElementById("req-student-father-name")
          .value.trim();
        const grandName = document
          .getElementById("req-student-grand-name")
          .value.trim();
        const name = `${firstName} ${fatherName} ${grandName}`.trim();

        const surname = document
          .getElementById("req-student-surname")
          .value.trim();
        const birthdate = document
          .getElementById("req-student-birth")
          .value.trim();
        const province = document
          .getElementById("req-student-province")
          .value.trim();
        const phone = document.getElementById("req-student-phone").value.trim();
        const telegramUser = document
          .getElementById("req-telegram-user")
          .value.trim();
        const socialStatus = document.getElementById(
          "req-student-social-status",
        ).value;

        const academicStudy =
          document.getElementById("req-academic-study").value;
        const academicDept = document
          .getElementById("req-academic-dept")
          .value.trim();
        const hawzaStudy = document.getElementById("req-hawza-study").value;
        const hawzaDesc = document
          .getElementById("req-hawza-desc")
          .value.trim();
        const adminStage = document.getElementById("req-admin-stage")?.value || "";
        const adminSection = document.getElementById("req-admin-section")?.value || "";
        const adminHawzaNum = document.getElementById("req-admin-hawza-number")?.value.trim() || "";

        if (this._registering) return;
        this._registering = true;
        this.showLoading();
        try {
          const cleanName = window.Grading.cleanPersonName(name);
          const cleanSurname = window.Grading.cleanPersonName(surname);
          const cleanPhone = window.Grading.normalizePhone(phone);
          const studyType =
            academicDept && ["بكالوريوس", "ماجستير", "دكتوراه"].includes(academicStudy)
              ? `${academicStudy} - ${academicDept}`
              : academicStudy;
          const hawzaInfo =
            hawzaStudy === "نعم" && hawzaDesc ? `نعم - ${hawzaDesc}` : hawzaStudy;

          const created = await this.studentRepository.createStudentByAdmin({
            student_name: cleanName || name,
            surname: cleanSurname || surname,
            student_phone: cleanPhone || phone,
            city: province,
            province,
            social_status: socialStatus,
            is_student: hawzaInfo,
            study_type: studyType,
            hawza_study: hawzaInfo,
            qualification: adminSection,
            birthdate,
            stage: adminStage,
            telegram_user: telegramUser,
            hawzaNumber: adminHawzaNum,
          });

          this.hideLoading();
          const assignedNum = created?.member_number || created?.hawza_number || "";
          this.showToast(
            `تم تسجيل واعتماد الطالبة بنجاح! الرمز الحوزوي: ${assignedNum}`,
            "success",
            6000,
          );
          document.getElementById("student-request-form").reset();
          this.invalidateAcademicData();
          await this.loadStudentsList();
        } catch (error) {
          this.showError(error.message);
        } finally {
          this._registering = false;
        }
      });

    // Student Verify Submission
    document
      .getElementById("student-verify-form")
      .addEventListener("submit", async (e) => {
        e.preventDefault();

        const name = document
          .getElementById("student-verify-name")
          .value.trim()
          .replace(/\s+/g, " ");
        // الطالبات قد يكتبن الرقم بالأرقام العربية (١٢٣٤٥)
        const studentId = toLatinDigits(
          document.getElementById("student-verify-id").value,
        ).replace(/\D/g, "");

        if (!name || !studentId) {
          this.showError("يرجى إدخال الاسم والرقم الحوزوي.");
          return;
        }

        this.showLoading();
        try {
          // 1. التحقق من بيانات الطالب
          const student = await this.studentRepository.loginStudent(
            name,
            studentId,
          );
          if (!student) {
            throw new Error(
              "بيانات الطالب (الاسم أو العضوية) غير صحيحة أو غير معتمدة.",
            );
          }

          // 2. توجيه الطالب إلى بوابة الامتحانات
          this.setCurrentStudent(student, name, studentId);

          // Save session to localStorage
          localStorage.setItem(
            "MZMZ_STUDENT_SESSION",
            JSON.stringify({ name: name, id: studentId }),
          );

          if (this.currentExamId) {
            await this.takerController.loadExam(this.currentExamId);
          } else {
            await this.loadStudentExamsPortal();
            this.showStudentCard("student-exams-list-card");
            this.showStudentPortalSection("menu");
          }
          this.hideLoading();
        } catch (error) {
          this.showError(error.message);
        }
      });

    // Student Logout from Exams Portal
    const studentExamsLogout = document.getElementById(
      "student-logout-from-exams",
    );
    if (studentExamsLogout) {
      studentExamsLogout.addEventListener("click", () => {
        this.currentStudent = null;
        this.currentExamId = null;
        this.studentPortalCache = null;
        localStorage.removeItem("MZMZ_STUDENT_SESSION"); // Clear the persistent token
        this.showStudentCard("student-verify-card");
        document.getElementById("student-verify-form").reset();
      });
    }

    // زر العودة من شاشة رسائل الامتحان (لم يبدأ / انتهى / غير مسموح / تم أداؤه)
    const examMessageBackBtn = document.getElementById("exam-message-back-btn");
    if (examMessageBackBtn) {
      examMessageBackBtn.addEventListener("click", async () => {
        this.currentExamId = null;
        if (window.location.search && window.history && window.history.replaceState) {
          window.history.replaceState(null, "", window.location.pathname + window.location.hash);
        }
        this.switchView("view-student-entry");
        if (this.currentStudent || (await this.ensureStudentLoggedIn())) {
          this.showStudentCard("student-exams-list-card");
          await this.loadStudentExamsPortal();
        } else {
          this.showStudentCard("student-verify-card");
        }
      });
    }

    // Success page back button
    const successBackBtn = document.getElementById(
      "success-back-to-portal-btn",
    );
    if (successBackBtn) {
      successBackBtn.addEventListener("click", async () => {
        if (this.currentStudent) {
          this.switchView("view-student-entry");
          this.showStudentCard("student-exams-list-card");
          await this.loadStudentExamsPortal();
        } else {
          this.restoreDefaultView(true);
        }
      });
    }
  }

  async handleStudentSelfLookup() {
    const nameInput = document.getElementById("student-lookup-name");
    const phoneInput = document.getElementById("student-lookup-phone");
    const resultsBox = document.getElementById("student-lookup-results-container");
    const submitBtn = document.getElementById("student-lookup-submit-btn");
    if (!resultsBox) return;

    const rawName = (nameInput?.value || "").trim();
    const rawPhone = (phoneInput?.value || "").trim();

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "جاري التحقق والاستعلام...";
    }
    resultsBox.innerHTML = `<p class="text-muted text-center" style="padding: 1rem 0;">جاري البحث الآمن في السجلات...</p>`;

    try {
      const record = await this.studentRepository.lookupStudentSelf(rawName, rawPhone);

      if (!record) {
        resultsBox.innerHTML = `
          <div style="padding: 1rem; border-radius: var(--radius-sm); background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.3); color: #991b1b; line-height: 1.7;">
            <strong>لم يتم العثور على سجل مطابق.</strong><br>
            تأكدي من كتابة <strong>الاسم الكامل</strong> كما تم التسجيل به و<strong>رقم الواتساب الصحيح</strong> معاً، أو قدمي طلب التحاق جديد إذا لم تسجّلي سابقاً.
          </div>
        `;
        return;
      }

      if (record.status === "pending") {
        resultsBox.innerHTML = `
          <div style="padding: 1rem; border-radius: var(--radius-sm); background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.4); color: #92400e; line-height: 1.7;">
            <div style="font-weight: 800; font-size: 1rem; margin-bottom: 0.35rem;">⏳ طلبكِ قيد المراجعة لدى الإدارة</div>
            <div>الاسم المسجل: <strong>${escapeHtml(record.student_name)}</strong></div>
            <div style="font-size: 0.88rem; margin-top: 0.35rem;">سيظهر رقمكِ الحوزوي هنا فور موافقة الإدارة على الطلب.</div>
          </div>
        `;
        return;
      }

      if (record.status === "rejected") {
        resultsBox.innerHTML = `
          <div style="padding: 1rem; border-radius: var(--radius-sm); background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.3); color: #991b1b; line-height: 1.7;">
            <div style="font-weight: 800; font-size: 1rem; margin-bottom: 0.35rem;">❌ حالة الطلب: غير مقبول</div>
            <div>الاسم المسجل: <strong>${escapeHtml(record.student_name)}</strong></div>
            <div style="font-size: 0.88rem; margin-top: 0.35rem;">يرجى التواصل مع إدارة الحوزة للاستفسار أو إعادة التقديم.</div>
          </div>
        `;
        return;
      }

      const hawzaNum = record.hawza_number != null ? String(record.hawza_number) : "—";
      const placement = [record.stage, record.qualification ? `شعبة ${record.qualification}` : ""]
        .filter(Boolean)
        .join(" / ");

      resultsBox.innerHTML = `
        <div style="padding: 1.1rem; border-radius: var(--radius-sm); background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.35); line-height: 1.8;">
          <div style="font-weight: 800; font-size: 1.02rem; color: #047857; margin-bottom: 0.5rem;">✅ عضويتكِ معتمدة في الحوزة</div>
          <div>الاسم المسجل: <strong>${escapeHtml(record.student_name)}</strong></div>
          <div style="margin: 0.45rem 0; display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
            <span>الرقم الحوزوي:</span>
            <span style="display: inline-block; background: var(--primary-color); color: #fff; font-weight: 800; font-size: 1.05rem; padding: 0.2rem 0.75rem; border-radius: 999px; letter-spacing: 0.5px;">${escapeHtml(hawzaNum)}</span>
            ${hawzaNum !== "—" ? `<button type="button" id="btn-lookup-copy-hawza" class="btn-secondary" style="padding: 0.25rem 0.65rem; font-size: 0.78rem;">نسخ الرقم</button>` : ""}
          </div>
          ${placement ? `<div>المرحلة والشعبة: <strong>${escapeHtml(placement)}</strong></div>` : ""}
          ${hawzaNum !== "—" ? `
            <button type="button" id="btn-lookup-fill-login" class="btn-primary" style="width: 100%; margin-top: 0.85rem; font-weight: 700;">
              تعبئة بيانات تسجيل الدخول والانتقال للبوابة
            </button>
          ` : ""}
        </div>
      `;

      document.getElementById("btn-lookup-copy-hawza")?.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(hawzaNum);
          this.showToast("تم نسخ الرقم الحوزوي بنجاح ✅", "success");
        } catch {
          this.showToast(`رقمكِ الحوزوي هو: ${hawzaNum}`, "info");
        }
      });

      document.getElementById("btn-lookup-fill-login")?.addEventListener("click", () => {
        const vName = document.getElementById("student-verify-name");
        const vId = document.getElementById("student-verify-id");
        if (vName) vName.value = record.student_name || rawName;
        if (vId) vId.value = hawzaNum;
        this.showStudentCard("student-verify-card");
        this.showToast("تم تعبئة اسمكِ ورقمكِ الحوزوي — اضغطي «تسجيل الدخول للطلبة» للدخول.", "success");
      });
    } catch (err) {
      resultsBox.innerHTML = `
        <div style="padding: 0.9rem; border-radius: var(--radius-sm); background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.3); color: #991b1b;">
          ${escapeHtml(err.message || String(err))}
        </div>
      `;
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "بحث واستعلام عن بياناتي";
      }
    }
  }

  restoreDefaultView(updateHash = true) {
    const authorized = localStorage.getItem("mzmz_admin_authorized") === "true";
    if (authorized) {
      // المعلم المرخص يرى شاشة اختيار الدور (البوابتين معاً)
      this.switchView("view-role-selection", updateHash);
    } else {
      // الطالب غير المرخص يذهب مباشرة لبوابة الطلاب ويرى شاشة الترحيب
      this.switchView("view-student-entry", updateHash);
      this.showStudentCard("student-verify-card", updateHash);
    }
  }

  async initRouting() {
    this.updateTeacherMenuVisibility();

    if (!this._hashListenerAttached) {
      window.addEventListener("hashchange", () => this.handleHashChange());
      window.addEventListener("popstate", () => this.handleHashChange());
      this._hashListenerAttached = true;
    }

    if (!this._authListenerAttached) {
      const sb = window.getSupabaseClient();
      if (sb && sb.auth && typeof sb.auth.onAuthStateChange === "function") {
        this._authListenerAttached = true;
        sb.auth.onAuthStateChange((event, session) => {
          if (event === "SIGNED_OUT" && this.currentUserId) {
            this.currentUserId = null;
            const activeView = document.querySelector(".view-container.active")?.id;
            if (activeView === "view-dashboard" || activeView === "view-exam-results") {
              this.onUnauthenticated();
              this.showToast("انتهت جلسة المشرف، يرجى تسجيل الدخول مجدداً.", "info", 4500);
            }
          } else if (session?.user && this.currentUserId) {
            this.currentUserId = session.user.id;
          }
        });
      }
    }

    const params = new URLSearchParams(window.location.search);
    const examId = params.get("examId") || params.get("exam");

    if (examId) {
      this.currentExamId = examId;
      document.getElementById("global-nav").style.display = "none";

      this.showLoading();
      try {
        const repo = this.takerController.examRepository;
        const examData = await repo.getExamById(examId);
        if (!examData) {
          this.onExamNotFound();
          return;
        }
        document.getElementById("entry-exam-title").textContent =
          "امتحان: " + examData.title;
        document.getElementById("entry-exam-desc").textContent =
          examData.description || "أدخل رقم عضويتك المعتمد لحل الأسئلة.";

        this.switchView("view-student-entry", false);

        if (await this.restoreStudentSession()) {
          await this.takerController.loadExam(this.currentExamId);
          return;
        }

        this.hideLoading();
        this.showStudentCard("student-verify-card", false);
      } catch (e) {
        this.showError(e.message);
      }
    } else {
      const rawHash = window.location.hash.replace("#", "").trim();
      if (rawHash) {
        await this.navigateToHash(rawHash);
        return;
      }

      this.restoreDefaultView(true);
    }
  }

  onAuthenticated(user) {
    this.hideLoading();
    this.currentUserId = user.id;
    this.adminRole = user.adminRole || this.adminRole || "admin";
    this.academicCache = null;
    document.getElementById("nav-logout").style.display = "block";
    document.getElementById("global-nav").style.display = "flex";

    const tabAdminsBtn = document.getElementById("tab-admins-btn");
    if (tabAdminsBtn) {
      tabAdminsBtn.style.display =
        this.adminRole === "super_admin" ? "inline-block" : "none";
    }

    this.switchView("view-dashboard");
    document.getElementById("tab-exams-btn").click();
  }

  async loadAdminAttendanceSettings() {
    const settings = await this.fetchAttendanceSettings(true);

    const cbActive = document.getElementById("admin-attendance-active");
    if (cbActive) cbActive.checked = !!settings.active;

    const selMode = document.getElementById("admin-attendance-mode");
    if (selMode) selMode.value = settings.mode || "all";

    const customDiv = document.getElementById("admin-attendance-custom-days");
    if (customDiv) {
      customDiv.style.display = selMode && selMode.value === "custom" ? "flex" : "none";
      document.querySelectorAll(".attendance-day-cb").forEach((cb) => {
        cb.checked =
          settings.selected_days &&
          settings.selected_days.includes(parseInt(cb.value));
      });
    }

    const selTimeMode = document.getElementById("admin-attendance-time-mode");
    if (selTimeMode) selTimeMode.value = settings.time_mode || "allday";

    const customTimeDiv = document.getElementById(
      "admin-attendance-custom-time",
    );
    if (customTimeDiv) {
      customTimeDiv.style.display =
        selTimeMode && selTimeMode.value === "customtime" ? "flex" : "none";
    }

    const startTimeInput = document.getElementById(
      "admin-attendance-start-time",
    );
    if (startTimeInput) startTimeInput.value = settings.start_time || "20:00";

    const endTimeInput = document.getElementById("admin-attendance-end-time");
    if (endTimeInput) endTimeInput.value = settings.end_time || "23:59";

    const badge = document.getElementById("attendance-active-badge");
    if (badge) {
      if (settings.active) {
        badge.innerHTML = `<span style="color: #16a34a; background: rgba(22, 163, 74, 0.1); padding: 4px 12px; border-radius: 20px; border: 1px solid rgba(22, 163, 74, 0.3);"> نظام الحضور مفعّل سحابياً</span>`;
      } else {
        badge.innerHTML = `<span style="color: #64748b; background: rgba(100, 116, 139, 0.1); padding: 4px 12px; border-radius: 20px; border: 1px solid rgba(100, 116, 139, 0.2);"> نظام الحضور معطّل حالياً</span>`;
      }
    }
  }

  async loadAdminAttendanceTable() {
    const tbody = document.getElementById("admin-attendance-tbody");
    if (!tbody) return;

    const thead = document.getElementById("admin-attendance-thead");
    const viewMode = this.attendanceViewMode || "daily";

    tbody.innerHTML = `<tr><td colspan="6" class="text-center" style="padding: 2rem;">جاري تحميل سجل الحضور من السحابة... </td></tr>`;

    try {
      const supabase = window.getSupabaseClient();
      const studentsList = await this.studentRepository.listAllStudents();
      const approvedStudents = (studentsList || []).filter((s) =>
        isStudentApproved(s),
      );

      if (approvedStudents.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted" style="padding: 2rem;">لا يوجد طالبات معتمدات حالياً.</td></tr>`;
        return;
      }

      // Populate stage & section filters if not populated
      const stageFilter = document.getElementById(
        "admin-attendance-filter-stage",
      );
      const sectionFilter = document.getElementById(
        "admin-attendance-filter-section",
      );

      // إعادة بناء خيارات التصفية في كل تحميل (طالبات جديدات أو مراحل جديدة) مع الحفاظ على الاختيار
      const rebuildFilter = (select, values) => {
        if (!select) return;
        const prev = select.value || "الكل";
        select.innerHTML = `<option value="الكل">الكل</option>` +
          values.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
        select.value = values.includes(prev) ? prev : "الكل";
      };
      rebuildFilter(stageFilter, [...new Set(approvedStudents.map((s) => s.stage).filter(Boolean))]);
      rebuildFilter(sectionFilter, [...new Set(approvedStudents.map((s) => s.qualification).filter(Boolean))]);

      const selectedStage = stageFilter ? stageFilter.value : "الكل";
      const selectedSection = sectionFilter ? sectionFilter.value : "الكل";

      // Apply filters
      const filteredStudents = approvedStudents.filter((student) => {
        const matchStage =
          selectedStage === "الكل" || student.stage === selectedStage;
        const matchSection =
          selectedSection === "الكل" ||
          student.qualification === selectedSection;
        return matchStage && matchSection;
      });

      if (filteredStudents.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted" style="padding: 2rem;">لا توجد نتائج تطابق الفلاتر المحددة.</td></tr>`;
        return;
      }

      const datePicker = document.getElementById("admin-attendance-date");
      if (datePicker && !datePicker.value) {
        datePicker.value = baghdadNow().date;
      }
      const selectedDate = datePicker?.value || baghdadNow().date;
      const settings = await this.fetchAttendanceSettings();

      // Update badge in Admin view with active status + holiday indicator
      const badge = document.getElementById("attendance-active-badge");
      if (badge) {
        let badgeHtml = settings.active
          ? `<span style="color: #16a34a; background: rgba(22, 163, 74, 0.1); padding: 4px 12px; border-radius: 20px; border: 1px solid rgba(22, 163, 74, 0.3);"> مفعّل سحابياً</span>`
          : `<span style="color: #64748b; background: rgba(100, 116, 139, 0.1); padding: 4px 12px; border-radius: 20px; border: 1px solid rgba(100, 116, 139, 0.2);"> معطّل حالياً</span>`;

        if (viewMode === "daily" && settings.mode === "custom") {
          const selDateParts = selectedDate.split("-");
          const selDateObj = new Date(
            parseInt(selDateParts[0]),
            parseInt(selDateParts[1]) - 1,
            parseInt(selDateParts[2]),
          );
          const selDayOfWeek = selDateObj.getDay();
          const isWorkDay =
            Array.isArray(settings.selected_days) &&
            settings.selected_days.includes(selDayOfWeek);
          if (!isWorkDay) {
            badgeHtml += ` <span style="color: #d97706; background: rgba(217, 119, 6, 0.12); padding: 4px 12px; border-radius: 20px; border: 1px solid rgba(217, 119, 6, 0.3);"> التاريخ المحدد عطلة رسمية</span>`;
          }
        }
        badge.innerHTML = badgeHtml;
      }

      if (viewMode === "daily") {
        if (thead) {
          thead.innerHTML = `
            <tr>
              <th>اسم الطالبة</th>
              <th>الرقم الحوزوي</th>
              <th>المرحلة والقسم</th>
              <th style="text-align: center;">الحالة</th>
              <th style="text-align: center;">وقت التحضير</th>
              <th style="text-align: center;">إجراء يدوي</th>
            </tr>
          `;
        }

        // Fetch ALL attendance records for this specific date (paginated)
        let records = [];
        if (supabase) {
          records = await window.fetchAllSupabaseRows((from, to) =>
            supabase
              .from("attendance_records")
              .select("*")
              .eq("date", selectedDate)
              .order("id", { ascending: true })
              .range(from, to)
          );
        }

        const recByPhone = new Map();
        const recByStudentId = new Map();
        records.forEach((r) => {
          if (r.student_phone && !recByPhone.has(r.student_phone)) recByPhone.set(r.student_phone, r);
          if (r.student_id && !recByStudentId.has(r.student_id)) recByStudentId.set(r.student_id, r);
        });

        let html = "";
        filteredStudents.forEach((student, idx) => {
          const phone = student.student_phone || student.phone;
          const hawzaNumber =
            student.member_number || student.hawza_number || "غير محدد";
          const stageText = escapeHtml(student.stage || "غير محدد");
          const sectionText = escapeHtml(student.qualification || "غير محدد");
          const studentFullName = `${student.student_name} ${student.surname || ""}`.trim();
          const rowAttrs = `data-orig-idx="${idx}" data-hawza="${escapeHtml(hawzaNumber)}" data-name="${escapeHtml(studentFullName)}" data-phone="${escapeHtml(phone || "")}"`;

          const rec =
            (phone && recByPhone.get(phone)) ||
            (student.id && recByStudentId.get(student.id)) ||
            null;

          if (rec) {
            let timeStr = "مسجلة";
            if (rec.created_at) {
              const dt = new Date(rec.created_at);
              timeStr = dt.toLocaleTimeString("ar-EG", {
                hour: "2-digit",
                minute: "2-digit",
              });
            }
            html += `
              <tr ${rowAttrs} style="background: rgba(22, 163, 74, 0.03);">
                <td><strong>${escapeHtml(studentFullName)}</strong></td>
                <td><span style="font-family: monospace; font-weight: bold;">${escapeHtml(hawzaNumber)}</span></td>
                <td>${stageText} - ${sectionText}</td>
                <td style="text-align: center;"><span class="badge success" style="padding: 4px 12px; font-weight: bold;">حاضرة ✅</span></td>
                <td style="text-align: center; color: #15803d; font-weight: 600;">${timeStr}</td>
                <td style="text-align: center;">
                  <button class="btn-secondary" style="padding: 3px 10px; font-size: 0.8rem; color: #dc2626; border-color: #fca5a5;" onclick="window.app.deleteAttendanceRecord(${jsArg(rec.id)}, ${jsArg(selectedDate)})">✕ إلغاء التحضير</button>
                </td>
              </tr>
            `;
          } else {
            html += `
              <tr ${rowAttrs}>
                <td><strong>${escapeHtml(studentFullName)}</strong></td>
                <td><span style="font-family: monospace; font-weight: bold;">${escapeHtml(hawzaNumber)}</span></td>
                <td>${stageText} - ${sectionText}</td>
                <td style="text-align: center;"><span class="badge danger" style="padding: 4px 12px; font-weight: bold;">غائبة ❌</span></td>
                <td style="text-align: center; color: #94a3b8;">-</td>
                <td style="text-align: center;">
                  <button class="btn-primary" style="padding: 3px 10px; font-size: 0.8rem; background: #16a34a; border-color: #16a34a;" onclick="window.app.markManualAttendance(${jsArg(phone)}, ${jsArg(student.student_name)}, ${jsArg(student.id)}, ${jsArg(selectedDate)})">✓ تسجيل حضور</button>
                </td>
              </tr>
            `;
          }
        });

        tbody.innerHTML = html;
      } else {
        // SUMMARY VIEW (الملخص التراكمي — جلب جميع السجلات بدون حد 1000 صف)
        if (thead) {
          thead.innerHTML = `
            <tr>
              <th>اسم الطالبة</th>
              <th>الرقم الحوزوي</th>
              <th>المرحلة والقسم</th>
              <th style="text-align: center;">أيام الحضور</th>
              <th style="text-align: center;">أيام الغياب</th>
              <th style="text-align: center;">نسبة الالتزام</th>
            </tr>
          `;
        }

        let allRecords = [];
        if (supabase) {
          allRecords = await window.fetchAllSupabaseRows((from, to) =>
            supabase
              .from("attendance_records")
              .select("id, student_id, student_phone, date")
              .order("id", { ascending: true })
              .range(from, to)
          );
        }

        const distinctDates = new Set();
        const datesByPhone = new Map();
        const datesByStudentId = new Map();
        allRecords.forEach((r) => {
          if (r.date) distinctDates.add(r.date);
          if (r.student_phone) {
            if (!datesByPhone.has(r.student_phone)) datesByPhone.set(r.student_phone, new Set());
            datesByPhone.get(r.student_phone).add(r.date || r.id);
          }
          if (r.student_id) {
            if (!datesByStudentId.has(r.student_id)) datesByStudentId.set(r.student_id, new Set());
            datesByStudentId.get(r.student_id).add(r.date || r.id);
          }
        });
        const totalSessionDays = distinctDates.size;

        let html = "";
        filteredStudents.forEach((student, idx) => {
          const phone = student.student_phone || student.phone;
          const hawzaNumber =
            student.member_number || student.hawza_number || "غير محدد";
          const stageText = escapeHtml(student.stage || "غير محدد");
          const sectionText = escapeHtml(student.qualification || "غير محدد");
          const studentFullName = `${student.student_name} ${student.surname || ""}`.trim();
          const rowAttrs = `data-orig-idx="${idx}" data-hawza="${escapeHtml(hawzaNumber)}" data-name="${escapeHtml(studentFullName)}" data-phone="${escapeHtml(phone || "")}"`;

          const mergedDates = new Set();
          if (phone && datesByPhone.has(phone)) {
            datesByPhone.get(phone).forEach((d) => mergedDates.add(d));
          }
          if (student.id && datesByStudentId.has(student.id)) {
            datesByStudentId.get(student.id).forEach((d) => mergedDates.add(d));
          }
          const studentPresences = mergedDates.size;

          const absences = Math.max(0, totalSessionDays - studentPresences);
          const commitmentRate =
            totalSessionDays > 0
              ? Math.round((studentPresences / totalSessionDays) * 100)
              : 100;

          html += `
            <tr ${rowAttrs}>
              <td><strong>${escapeHtml(studentFullName)}</strong></td>
              <td><span style="font-family: monospace; font-weight: bold;">${escapeHtml(hawzaNumber)}</span></td>
              <td>${stageText} - ${sectionText}</td>
              <td style="text-align: center;"><span class="badge success" style="font-size: 0.95rem; font-weight: bold;">${studentPresences}</span></td>
              <td style="text-align: center;"><span class="badge ${absences > 0 ? "danger" : "secondary"}" style="font-size: 0.95rem; font-weight: bold;">${absences}</span></td>
              <td style="text-align: center;">
                <span style="font-weight: 800; color: ${commitmentRate >= 80 ? "#15803d" : commitmentRate >= 50 ? "#d97706" : "#dc2626"};">${commitmentRate}%</span>
              </td>
            </tr>
          `;
        });

        tbody.innerHTML = html;
      }
      this.filterAdminAttendance();
    } catch (e) {
      console.error("Error loading attendance table", e);
      tbody.innerHTML = `<tr><td colspan="6" class="text-center text-danger" style="padding: 2rem;">حدث خطأ أثناء تحميل البيانات: ${escapeHtml(e.message || String(e))}</td></tr>`;
    }
  }

  async markManualAttendance(phone, name, studentId, date) {
    if (!phone || !date) return;
    this.showLoading();
    try {
      const supabase = window.getSupabaseClient();
      if (!supabase) throw new Error("قاعدة البيانات غير متصلة.");

      const { error } = await supabase.from("attendance_records").upsert(
        {
          student_id: studentId || null,
          student_phone: phone,
          student_name: name,
          date: date,
          status: "present",
          created_at: new Date().toISOString(),
        },
        { onConflict: "student_phone,date" },
      );

      if (error) throw error;
      this.showToast(`تم تسجيل حضور الطالبة (${name}) بنجاح `, "success");
      await this.loadAdminAttendanceTable();
    } catch (err) {
      console.error("Error marking manual attendance:", err);
      this.showError("فشل تسجيل الحضور: " + (err.message || err));
    } finally {
      this.hideLoading();
    }
  }

  async deleteAttendanceRecord(recordId, date) {
    if (!recordId) return;
    if (!confirm("هل أنتِ متأكدة من إلغاء تحضير هذه الطالبة لهذا اليوم؟")) return;
    this.showLoading();
    try {
      const supabase = window.getSupabaseClient();
      if (!supabase) throw new Error("قاعدة البيانات غير متصلة.");

      const { error } = await supabase
        .from("attendance_records")
        .delete()
        .eq("id", recordId);

      if (error) throw error;
      this.showToast("تم إلغاء التحضير بنجاح", "info");
      await this.loadAdminAttendanceTable();
    } catch (err) {
      console.error("Error deleting attendance record:", err);
      this.showError("فشل إلغاء التحضير: " + (err.message || err));
    } finally {
      this.hideLoading();
    }
  }


  onUnauthenticated() {
    this.hideLoading();
    this.currentUserId = null;
    this.adminRole = null;
    const tabAdminsBtn = document.getElementById("tab-admins-btn");
    if (tabAdminsBtn) tabAdminsBtn.style.display = "none";
    document.getElementById("nav-logout").style.display = "none";
    this.switchView("view-auth");
  }

  onSupabaseNotConfigured() {
    this.hideLoading();
    this.currentUserId = null;
    document.getElementById("nav-logout").style.display = "none";
    alert(
      "لم يتم الاتصال بقاعدة البيانات (Supabase). يرجى التأكد من إضافة الرابط والمفتاح في الإعدادات البرمجية.",
    );
    this.switchView("view-auth");
  }

  // ===================== بوابة الطالبة =====================

  studentCredentials() {
    const s = this.currentStudent || {};
    return { name: s.loginName || s.studentName, number: s.memberNumber, phone: s.studentPhone };
  }

  async getStudentAttendanceToday() {
    const supabase = window.getSupabaseClient();
    const creds = this.studentCredentials();
    const { data, error } = await supabase.rpc("rpc_attendance_today", {
      p_name: creds.name,
      p_number: Number(creds.number),
    });
    if (!error) return data;
    if (!window.isMissingRpcError(error)) throw new Error(window.translateRpcError(error));

    // قبل تشغيل ملف التحديث SQL
    const now = baghdadNow();
    const { data: rec } = await supabase
      .from("attendance_records")
      .select("id, created_at")
      .eq("student_phone", creds.phone)
      .eq("date", now.date)
      .maybeSingle();
    return { date: now.date, time: now.time, dow: now.dow, signed: Boolean(rec), signed_at: rec ? rec.created_at : null };
  }

  async markStudentAttendance() {
    const supabase = window.getSupabaseClient();
    const creds = this.studentCredentials();
    const { data, error } = await supabase.rpc("rpc_mark_attendance", {
      p_name: creds.name,
      p_number: Number(creds.number),
    });
    if (!error) return data;
    if (!window.isMissingRpcError(error)) throw new Error(window.translateRpcError(error));

    const now = baghdadNow();
    const student = this.currentStudent;
    const ins = await supabase.from("attendance_records").insert({
      student_id: student.id || null,
      student_phone: student.studentPhone,
      student_name: student.studentName,
      date: now.date,
      status: "present",
    });
    if (ins.error && !/duplicate|unique/i.test(ins.error.message || "")) {
      throw new Error(ins.error.message);
    }
    return { date: now.date, signed: true, signed_at: new Date().toISOString() };
  }

  formatBaghdadTime(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit", timeZone: BAGHDAD_TZ });
    } catch (e) {
      return new Date(iso).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
    }
  }

  async renderStudentAttendanceBox() {
    const container = document.getElementById("student-attendance-container");
    if (!container) return;
    const banner = document.getElementById("student-attendance-banner");
    const success = document.getElementById("student-attendance-success");
    const closed = document.getElementById("student-attendance-closed");
    const closedIcon = document.getElementById("student-attendance-closed-icon");
    const closedTitle = document.getElementById("student-attendance-closed-title");
    const closedDesc = document.getElementById("student-attendance-closed-desc");
    const closedBadge = document.getElementById("student-attendance-closed-badge");
    const timeTag = document.getElementById("student-attendance-time-tag");

    const settings = await this.fetchAttendanceSettings(true);
    const setMenuPill = (text, cls) => {
      const pill = document.getElementById("student-menu-attendance-pill");
      if (pill) { pill.textContent = text; pill.className = "student-menu-status-pill " + (cls || ""); }
    };
    if (!settings || settings.active === false) {
      container.style.display = "none";
      setMenuPill("غير مفعّل", "");
      return;
    }
    container.style.display = "block";
    [banner, success, closed].forEach((el) => el && (el.style.display = "none"));

    const showSigned = (signedAt) => {
      setMenuPill("✅ مسجّلة اليوم", "pill-ok");
      if (banner) banner.style.display = "none";
      if (closed) closed.style.display = "none";
      if (success) success.style.display = "flex";
      if (timeTag) {
        const t = this.formatBaghdadTime(signedAt || new Date().toISOString());
        timeTag.textContent = `تم تسجيل الحضور اليوم في تمام الساعة ${t} `;
      }
    };

    let status;
    try {
      status = await this.getStudentAttendanceToday();
    } catch (e) {
      console.warn("Attendance status failed:", e);
      container.style.display = "none";
      return;
    }

    if (status && status.signed) {
      showSigned(status.signed_at);
      return;
    }

    const now = baghdadNow();
    const dow = status && Number.isInteger(status.dow) ? status.dow : now.dow;
    const time = (status && status.time) || now.time;
    const isWorkDay =
      settings.mode !== "custom" ||
      (Array.isArray(settings.selected_days) && settings.selected_days.map(Number).includes(dow));

    if (!isWorkDay) {
      setMenuPill("عطلة", "");
      if (closed) {
        closed.style.display = "flex";
        if (closedIcon) closedIcon.textContent = "";
        if (closedTitle) closedTitle.textContent = "اليوم عطلة رسمية";
        if (closedDesc) closedDesc.textContent = "لا يتطلب تسجيل الحضور لهذا اليوم وفق جدول الدوام المعتمد.";
        if (closedBadge) {
          closedBadge.textContent = "عطلة";
          closedBadge.style.background = "rgba(16, 185, 129, 0.15)";
          closedBadge.style.color = "#047857";
        }
      }
      return;
    }

    const startTime = settings.start_time || "20:00";
    const endTime = settings.end_time || "23:59";
    const isWithinTime = settings.time_mode === "allday" || (time >= startTime && time <= endTime);

    if (!isWithinTime) {
      setMenuPill("⚠️ غير مسجّلة (مغلق)", "pill-warn");
      if (closed) {
        closed.style.display = "flex";
        if (closedIcon) closedIcon.textContent = "";
        if (closedTitle) closedTitle.textContent = "موعد تسجيل الحضور اليومي";
        if (closedDesc) {
          closedDesc.innerHTML = `يفتح باب الحضور اليوم من الساعة <strong>${escapeHtml(startTime)}</strong> حتى <strong>${escapeHtml(endTime)}</strong> (بتوقيت بغداد)`;
        }
        if (closedBadge) {
          closedBadge.textContent = "مغلق حالياً";
          closedBadge.style.background = "rgba(100, 116, 139, 0.15)";
          closedBadge.style.color = "var(--text-muted)";
        }
      }
      return;
    }

    setMenuPill("⚠️ غير مسجّلة — سجّلي الآن", "pill-warn");
    if (banner) banner.style.display = "block";
    const btnReg = document.getElementById("btn-register-attendance");
    if (btnReg) {
      btnReg.disabled = false;
      btnReg.textContent = " تسجيل حضوري لليوم";
      btnReg.onclick = async () => {
        btnReg.disabled = true;
        btnReg.textContent = "جاري التسجيل في السحابة... ";
        try {
          const res = await this.markStudentAttendance();
          showSigned(res && res.signed_at);
          this.showToast("تم تسجيل حضوركِ بنجاح بارك الله فيكِ ", "success");
        } catch (regErr) {
          console.error("Attendance registration failed:", regErr);
          this.showError("حدث خطأ أثناء تسجيل الحضور: " + (regErr.message || regErr));
          btnReg.disabled = false;
          btnReg.textContent = " تسجيل حضوري لليوم";
        }
      };
    }
  }

  async loadStudentExamsPortal() {
    if (!this.currentStudent) return;
    this.showLoading();
    try {
      // نعيد قراءة بيانات الطالبة من السيرفر حتى يظهر أي تغيير من الإدارة في المرحلة أو الشعبة فوراً
      try {
        const { loginName, memberNumber } = this.currentStudent;
        const fresh = await this.studentRepository.loginStudent(loginName, memberNumber);
        if (fresh) this.setCurrentStudent(fresh, loginName, memberNumber);
      } catch (refreshErr) {
        console.warn("Could not refresh student data:", refreshErr);
      }
      const student = this.currentStudent;
      const placement = `${student.stage || "مرحلة غير محددة"} / شعبة ${student.qualification || "غير محددة"}`;

      document.getElementById("student-list-name").textContent = student.studentName;
      const placementEl = document.getElementById("student-list-placement");
      if (placementEl) placementEl.textContent = placement;
      await this.fetchStructureSettings();

      try {
        await this.renderStudentAttendanceBox();
      } catch (attErr) {
        console.warn("Attendance box failed:", attErr);
      }

      if (window.syncServerTime) {
        await window.syncServerTime();
      }
      const allExams = await this.creatorController.examRepository.listAllExams();
      const submissions = await this.takerController.submissionRepository.getMySubmissions(this.studentCredentials());
      this.studentPortalCache = { exams: allExams, submissions };

      const submittedIds = new Set(submissions.map((s) => s.exam_id));
      const maxScores = {};
      submissions.forEach((s) => {
        if (s.max_score !== undefined && s.max_score !== null) maxScores[s.exam_id] = Number(s.max_score);
      });
      const ctx = { exams: allExams, submissions, stage: student.stage, section: student.qualification, maxScores };

      const targeted = allExams.filter(
        (exam) => !submittedIds.has(exam.id) && examTargetsStudent(exam, student.stage, student.qualification),
      );
      const eligible = (exam) => examType(exam) !== "second_session" || isSecondSessionEligible(exam, ctx);
      const byStart = (a, b) => (a.startTime ? a.startTime.getTime() : 0) - (b.startTime ? b.startTime.getTime() : 0);

      const availableExams = targeted.filter((exam) => exam.isActive() && eligible(exam)).sort(byStart);
      const upcomingExams = targeted.filter((exam) => !exam.isStarted() && eligible(exam)).sort(byStart);
      const completedExams = allExams.filter((exam) => submittedIds.has(exam.id));

      const container = document.getElementById("student-exams-list-container");
      const completedContainer = document.getElementById("completed-exams-list-container");
      const subjectTag = (exam) =>
        exam.subject && exam.subject !== "غير محدد"
          ? `<span class="badge primary" style="font-size: 0.75rem; margin-inline-start: 0.5rem; vertical-align: middle;"> ${escapeHtml(exam.subject)}</span>`
          : "";
      const typeTag = (exam) =>
        examType(exam) === "second_session"
          ? `<span class="badge" style="background-color: #fef3c7; color: #92400e; font-size: 0.8rem; padding: 0.3rem 0.6rem; border-radius: 6px;"> دور ثانٍ</span>`
          : "";

      if (container) {
        let html = "";
        if (availableExams.length === 0) {
          html += `
                <div style="text-align: center; padding: 2.5rem; background: var(--card-bg, #f8f9fa); border-radius: 12px; margin-top: 1rem; border: 1px dashed #ccc;">
                  <div style="font-size: 2.5rem; margin-bottom: 1rem;"></div>
                  <h3 style="color: var(--primary-color); margin-bottom: 0.5rem;">لا توجد امتحانات نشطة حالياً</h3>
                  <p style="color: var(--text-muted);">لا يوجد امتحان مفتوح في الوقت الحالي مخصص لـ <strong>${escapeHtml(placement)}</strong>.</p>
                  <p style="color: var(--text-muted); font-size: 0.85rem; margin-top: 0.5rem;">إذا كان من المفترض وجود امتحان الآن، تحدّثي الصفحة أو راجعي الإدارة للتأكد من مرحلتكِ وشعبتكِ.</p>
                </div>
              `;
        } else {
          html += availableExams
            .map((exam) => {
              const ends = exam.endTime ? exam.endTime.toLocaleString("ar") : "";
              return `
              <div class="form-card" style="margin-bottom: 0.5rem; border-right: 4px solid var(--primary-color); padding: 1.25rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem;">
                <div>
                  <h3 style="margin: 0; margin-bottom: 0.4rem; font-size: 1.1rem; display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                    <span>${escapeHtml(exam.title)}</span>
                    ${subjectTag(exam)}
                  </h3>
                  <p style="margin: 0; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.6rem;">${escapeHtml(exam.description || "")}</p>
                  <div style="display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center;">
                    <span class="badge" style="background-color: #dbeafe; color: #1e40af; font-size: 0.8rem; padding: 0.3rem 0.6rem; border-radius: 6px;">نشط ومتاح </span>
                    ${typeTag(exam)}
                    ${ends ? `<span style="font-size: 0.78rem; color: var(--text-muted);"> ينتهي: ${escapeHtml(ends)}</span>` : ""}
                  </div>
                </div>
                <div>
                  <button class="btn-primary" style="padding: 0.5rem 1.25rem; font-weight: bold;" onclick="window.startExamFromList(${jsArg(exam.id)})">دخول الامتحان </button>
                </div>
              </div>
            `;
            })
            .join("");
        }

        if (upcomingExams.length > 0) {
          html += `<h4 style="margin: 1.25rem 0 0.5rem; color: var(--text-muted);"> امتحانات قادمة</h4>` +
            upcomingExams
              .map((exam) => `
              <div class="form-card" style="margin-bottom: 0.5rem; border-right: 4px solid #94a3b8; padding: 1rem; opacity: 0.9;">
                <div style="font-weight: 700; display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">${escapeHtml(exam.title)} ${subjectTag(exam)} ${typeTag(exam)}</div>
                <div style="font-size: 0.82rem; color: var(--text-muted); margin-top: 0.35rem;"> يبدأ: ${escapeHtml(exam.startTime ? exam.startTime.toLocaleString("ar") : "")}</div>
              </div>`)
              .join("");
        }
        container.innerHTML = html;
      }

      if (completedContainer) {
        if (completedExams.length === 0) {
          completedContainer.innerHTML = `<p class="text-muted text-center">لا توجد امتحانات منجزة حتى الآن.</p>`;
        } else {
          completedContainer.innerHTML = completedExams
            .map((exam) => `
                  <div class="form-card" style="margin-bottom: 0.5rem; border-right: 4px solid #10b981; padding: 1.25rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; opacity: 0.9;">
                    <div>
                      <h3 style="margin: 0; margin-bottom: 0.4rem; font-size: 1.1rem; display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                        <span style="text-decoration: line-through; color: var(--text-muted);">${escapeHtml(exam.title)}</span>
                        ${subjectTag(exam)}
                      </h3>
                      <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
                        <span class="badge" style="background-color: #d1fae5; color: #065f46; font-size: 0.8rem; padding: 0.3rem 0.6rem; border-radius: 6px;">تم الإنجاز </span>
                      </div>
                    </div>
                  </div>
                `)
            .join("");
        }
      }

      // تفعيل تصفية وبحث الامتحانات
      this.filterStudentExams();
    } catch (error) {
      this.showError("فشل تحميل بوابة الامتحانات: " + error.message);
    } finally {
      this.hideLoading();
    }
  }

  startExamFromList(examId) {
    this.currentExamId = examId;
    this.takerController.loadExam(examId);
  }

  // هل يحق للطالبة دخول هذا الامتحان (للروابط المباشرة أيضاً)؟
  async checkExamAccess(exam, mySubs) {
    const s = this.currentStudent;
    if (!examTargetsStudent(exam, s.stage, s.qualification)) {
      return { allowed: false, reason: "هذا الامتحان غير موجّه لمرحلتكِ أو شعبتكِ الدراسية." };
    }
    if (examType(exam) === "second_session") {
      const exams = await this.creatorController.examRepository.listAllExams();
      const maxScores = {};
      (mySubs || []).forEach((sub) => {
        if (sub.max_score !== undefined && sub.max_score !== null) maxScores[sub.exam_id] = Number(sub.max_score);
      });
      const ok = isSecondSessionEligible(exam, {
        exams,
        submissions: mySubs || [],
        stage: s.stage,
        section: s.qualification,
        maxScores,
      });
      if (!ok) {
        return {
          allowed: false,
          reason: "امتحان الدور الثاني متاح فقط للطالبات اللواتي لم يجتزن هذه المادة في (نصف السنة + النهائي) بعد صدور نتيجة النهائي.",
        };
      }
    }
    return { allowed: true };
  }

  onExamNotAllowed(exam, reason) {
    this.hideLoading();
    this.clearExamSessionState();
    this.switchView("view-exam-message");
    document.getElementById("exam-message-title").textContent = "لا يمكن دخول هذا الامتحان";
    document.getElementById("exam-message-body").textContent = reason;
  }

  renderExamsList(exams) {
    this.hideLoading();
    this.switchView("view-dashboard");

    this._allAdminExams = exams || [];
    this.filterAdminExams();
  }

  filterAdminExams() {
    const container = document.getElementById("exams-list-container");
    if (!container) return;
    const allExams = this._allAdminExams || [];
    const searchInput = document.getElementById("admin-exams-search-input");
    const typeSelect = document.getElementById("admin-exams-type-filter");
    const query = normalizeArabic(searchInput?.value || "").trim().toLowerCase();
    const type = typeSelect?.value || "";

    if (allExams.length === 0) {
      container.innerHTML = `<p class="text-muted text-center" style="padding: 2rem 0;">لا توجد امتحانات مضافة بعد. اضغط على تبويب "إنشاء" للبدء.</p>`;
      return;
    }

    let filtered = allExams;
    if (type) {
      filtered = filtered.filter((exam) => examType(exam) === type);
    }
    if (query) {
      filtered = filtered.filter((exam) => {
        const title = normalizeArabic(exam.title || "").toLowerCase();
        const desc = normalizeArabic(exam.description || "").toLowerCase();
        const subject = normalizeArabic(exam.subject || "").toLowerCase();
        const stage = normalizeArabic(exam.target_stage || exam.targetStage || "").toLowerCase();
        const sections = (exam.targetSections || []).map((s) => normalizeArabic(s).toLowerCase()).join(" ");
        return title.includes(query) || desc.includes(query) || subject.includes(query) || stage.includes(query) || sections.includes(query);
      });
    }

    if (filtered.length === 0) {
      container.innerHTML = `<p class="text-muted text-center" style="padding: 2rem 0;">لا توجد امتحانات مطابقة للبحث أو الفلتر المحدد.</p>`;
      return;
    }

    const typeInfo = {
      half: ["half", " نصف السنة (50)"],
      final: ["final", " النهائي (50)"],
      second_session: ["warning", " الدور الثاني (50)"],
      quiz: ["quiz", " اختبار قصير (Quiz)"],
    };

    container.innerHTML = filtered
      .map((exam) => {
        const shareUrl = `${window.location.origin}${window.location.pathname}?examId=${exam.id}`;
        const subjectTag =
          exam.subject && exam.subject !== "غير محدد"
            ? `<span class="badge primary" style="font-size: 0.75rem; margin-inline-start: 0.5rem; vertical-align: middle;"> ${escapeHtml(exam.subject)}</span>`
            : "";
        const [badgeClass, label] = typeInfo[examType(exam)] || typeInfo.quiz;
        const state = exam.isEnded()
          ? `<span class="badge" style="background:#e2e8f0; color:#475569;">منتهي</span>`
          : exam.isStarted()
            ? `<span class="badge" style="background:#dcfce7; color:#166534;">جارٍ الآن</span>`
            : `<span class="badge" style="background:#e0e7ff; color:#3730a3;">قادم</span>`;

        return `
            <div class="form-card" style="margin-bottom: 1rem; border-right: 4px solid var(--primary-color);">
              <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.5rem; flex-wrap: wrap; gap: 0.5rem;">
                <h3 style="margin: 0; display: inline-block;">${escapeHtml(exam.title)}</h3>
                <div style="display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap;">
                  ${state}
                  <span class="test-type-badge ${badgeClass}" title="يظهر للمشرف فقط"> ${label}</span>
                  ${subjectTag}
                </div>
              </div>
              <p class="text-muted" style="font-size: 0.9rem; margin-bottom: 0.75rem;">${escapeHtml(exam.description || "لا يوجد وصف")}</p>
              <div style="font-size: 0.85rem; color: var(--text-muted); margin-bottom: 1rem; line-height: 1.8;">
                 <strong>البدء:</strong> ${escapeHtml(exam.startTime ? exam.startTime.toLocaleString("ar") : "—")} |
                <strong>الانتهاء:</strong> ${escapeHtml(exam.endTime ? exam.endTime.toLocaleString("ar") : "—")}<br>
                 <strong>الاستهداف:</strong> <span style="font-weight: bold; color: var(--primary-color); background: var(--bg-hover); padding: 0.1rem 0.5rem; border-radius: 4px;">مرحلة: ${escapeHtml(exam.target_stage || exam.targetStage || "الكل")} | شعبة: ${escapeHtml((exam.targetSections || []).join("، ") || "الكل")}</span>
              </div>
              <div class="button-bar" style="flex-wrap: wrap;">
                <button onclick="window.copyToClipboard(${jsArg(shareUrl)})" class="btn-secondary" style="font-size: 0.85rem;"> نسخ الرابط</button>
                <button data-exam-results="${escapeHtml(exam.id)}" class="btn-secondary" style="font-size: 0.85rem;"> عرض النتائج</button>
                <button data-exam-pdf="${escapeHtml(exam.id)}" class="btn-secondary" style="font-size: 0.85rem; background: #ecfdf5; color: #065f46; border-color: #10b981;" title="تصدير كشف نتائج هذا الامتحان بصيغة PDF"> تصدير PDF</button>
                <button data-exam-edit="${escapeHtml(exam.id)}" class="btn-secondary" style="font-size: 0.85rem;" title="تعديل عنوان الامتحان ووقته وأسئلته وإجاباته الصحيحة"> تعديل الامتحان</button>
                <button data-exam-extend="${escapeHtml(exam.id)}" class="btn-secondary" style="font-size: 0.85rem;" title="تعديل وقت انتهاء الامتحان"> تعديل الوقت</button>
                <button data-exam-reset="${escapeHtml(exam.id)}" class="btn-secondary" style="font-size: 0.85rem;" title="السماح لطالبة بإعادة دخول الامتحان"> إعادة فتح</button>
                <button data-exam-delete="${escapeHtml(exam.id)}" class="btn-danger" style="font-size: 0.85rem; padding: 0.4rem 0.8rem; margin-inline-start: auto;"> حذف</button>
              </div>
            </div>
          `;
      })
      .join("");

    const byId = new Map(filtered.map((e) => [e.id, e]));
    container.querySelectorAll("[data-exam-results]").forEach((btn) => {
      btn.addEventListener("click", () => this.creatorController.loadExamResults(btn.dataset.examResults));
    });
    container.querySelectorAll("[data-exam-pdf]").forEach((btn) => {
      btn.addEventListener("click", () => this.exportExamResultsPDF(btn.dataset.examPdf));
    });
    container.querySelectorAll("[data-exam-edit]").forEach((btn) => {
      btn.addEventListener("click", () => this.openEditExamModal(btn.dataset.examEdit));
    });
    container.querySelectorAll("[data-exam-extend]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const exam = byId.get(btn.dataset.examExtend);
        if (!exam) return;
        const input = window.prompt(
          `أدخل وقت انتهاء الامتحان الجديد بنظام 24 ساعة (مثلاً 01:00 للساعة 1 ليلاً، أو 23:59):`,
          "01:00",
        );
        if (input === null) return;
        const clean = toLatinDigits(input).trim();
        const m = clean.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
        if (!m) {
          this.showError("صيغة الوقت غير صحيحة. يرجى الكتابة مثل 01:00 أو 23:59.");
          return;
        }
        const hours = parseInt(m[1], 10);
        const minutes = parseInt(m[2], 10);
        const baseStart = exam.startTime ? new Date(exam.startTime.getTime()) : new Date();
        const newEnd = new Date(baseStart.getTime());
        newEnd.setHours(hours, minutes, 0, 0);
        if (newEnd <= baseStart) {
          newEnd.setDate(newEnd.getDate() + 1);
        }
        try {
          this.showLoading();
          const supabase = window.getSupabaseClient();
          if (!supabase) throw new Error("تعذر الاتصال بقاعدة البيانات.");
          const { error } = await supabase
            .from("exams")
            .update({ end_time: newEnd.toISOString() })
            .eq("id", exam.id);
          if (error) throw error;
          this.showSuccess(`تم تحديث وقت انتهاء الامتحان إلى ${newEnd.toLocaleString("ar")}.`);
          await this.creatorController.loadMyExams();
        } catch (err) {
          this.showError("فشل تحديث وقت الامتحان: " + err.message);
        } finally {
          this.hideLoading();
        }
      });
    });
    container.querySelectorAll("[data-exam-reset]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const examId = btn.dataset.examReset;
        const studentNumber = window.prompt("أدخل رقم الطالبة لإعادة فتح الامتحان لها (أو اتركه فارغاً لإعادة الفتح لجميع الطالبات):");
        if (studentNumber === null) return;
        try {
          this.showLoading();
          const supabase = window.getSupabaseClient();
          if (!supabase) throw new Error("تعذر الاتصال بقاعدة البيانات.");
          const { data, error } = await supabase.rpc("rpc_reset_exam_session", {
            p_exam_id: examId,
            p_student_number: studentNumber.trim() || null,
          });
          if (error) throw error;
          this.showSuccess(`تمت إعادة فتح الامتحان (تم مسح ${data?.deleted ?? 0} جلسة).`);
        } catch (err) {
          this.showError("فشل إعادة فتح الامتحان: " + err.message);
        } finally {
          this.hideLoading();
        }
      });
    });
    container.querySelectorAll("[data-exam-delete]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const exam = byId.get(btn.dataset.examDelete);
        if (exam) this.creatorController.deleteExam(exam);
      });
    });
  }

  // ===================== البيانات الأكاديمية للمشرف =====================

  async loadAcademicData(force = false) {
    if (!force && this.academicCache && Date.now() - this.academicCache.at < 10000) {
      return this.academicCache;
    }
    if (!force && this._academicLoading) return this._academicLoading;
    this._academicLoading = this.fetchAcademicData().finally(() => {
      this._academicLoading = null;
    });
    return this._academicLoading;
  }

  async fetchAcademicData() {
    await this.fetchStructureSettings();
    const [students, exams, submissions, maxScores] = await Promise.all([
      this.studentRepository.listAllStudents(),
      this.creatorController.examRepository.listAllExams(),
      this.creatorController.submissionRepository.listAllSubmissions(),
      this.creatorController.examRepository.getMaxScoresByExam(),
    ]);
    const subsByStudentId = new Map();
    const subsByPhone = new Map();
    submissions.forEach((s) => {
      if (s.student_id) {
        if (!subsByStudentId.has(s.student_id)) subsByStudentId.set(s.student_id, []);
        subsByStudentId.get(s.student_id).push(s);
      } else {
        const key = (s.student_phone || "").trim();
        if (!subsByPhone.has(key)) subsByPhone.set(key, []);
        subsByPhone.get(key).push(s);
      }
    });
    this.academicCache = { at: Date.now(), students, exams, submissions, maxScores, subsByStudentId, subsByPhone };
    return this.academicCache;
  }

  getStudentSubmissions(student, data = this.academicCache) {
    if (!data || !student) return [];
    const byId = student.id && data.subsByStudentId ? data.subsByStudentId.get(student.id) || [] : [];
    const phone = (student.student_phone || student.phone || "").trim();
    const legacyByPhone = phone && data.subsByPhone ? data.subsByPhone.get(phone) || [] : [];
    if (legacyByPhone.length === 0) return byId;
    const normStudName = normalizeArabic(student.student_name || student.studentName || "");
    const matchedLegacy = legacyByPhone.filter((s) => {
      const normSubName = normalizeArabic(s.student_name || "");
      return !normSubName || !normStudName || normSubName === normStudName;
    });
    return byId.length === 0 ? matchedLegacy : [...byId, ...matchedLegacy];
  }

  invalidateAcademicData() {
    this.academicCache = null;
  }

  studentResults(student, stage) {
    const data = this.academicCache;
    if (!data) return null;
    const targetStage = stage || student.stage;
    return computeStageResults({
      exams: data.exams,
      submissions: this.getStudentSubmissions(student, data),
      stage: targetStage,
      section: student.qualification,
      requiredSubjects: this.getStageSubjects(targetStage),
      maxScores: data.maxScores,
    });
  }

  overallBadge(results) {
    if (!results) return "";
    const colors = {
      pass: ["#dcfce7", "#166534"],
      retake: ["#fef3c7", "#92400e"],
      fail: ["#fee2e2", "#991b1b"],
      pending: ["#e0e7ff", "#3730a3"],
      none: ["#f1f5f9", "#475569"],
    };
    const [bg, fg] = colors[results.overall] || colors.none;
    const avg = results.average !== null ? ` (${formatScore(results.average)})` : "";
    return `<span style="background:${bg}; color:${fg}; padding:2px 8px; border-radius:12px; font-size:0.78rem; font-weight:700; white-space:nowrap;">${escapeHtml(OVERALL_LABELS[results.overall])}${avg}</span>`;
  }

  describeResultsProblem(results) {
    if (!results || results.requiredCount === 0) {
      return "لا توجد مواد مقيّمة لهذه المرحلة بعد (يجب إنشاء امتحانات نصف السنة والنهائي، أو تعيين مواد المرحلة من إدارة الهيكلية).";
    }
    const list = (st) => results.subjects.filter((s) => s.status === st).map((s) => s.subject).join("، ");
    const parts = [];
    if (results.failed) parts.push(`راسبة في: ${list("fail")}`);
    if (results.retake) parts.push(`مكملة (دور ثانٍ) في: ${list("retake")}`);
    if (results.pending) parts.push(`بانتظار امتحانات: ${list("pending")}`);
    return parts.join(" | ");
  }


  // ===================== تبويب الطلاب والطلبات =====================

  async loadStudentsList() {
    this.showLoading();
    try {
      const data = await this.loadAcademicData();
      const list = data.students.map((s) => ({ ...s }));
      const allStages = (this._cachedStructureSettings && this._cachedStructureSettings.stages) || [];
      const regStage = document.getElementById("req-admin-stage");
      if (regStage && regStage.options.length === 0) {
        regStage.innerHTML = allStages.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
        regStage.dispatchEvent(new Event("change"));
      }

      list.forEach((student) => {
        if (!isStudentApproved(student)) return;
        student.results = this.studentResults(student);
        student.avg_score = student.results && student.results.average !== null ? student.results.average : -1;
        student.nextStage = nextStageOf(allStages, student.stage);
        student.canPromote = Boolean(student.results && student.results.allPassed && student.nextStage);
      });

      const currentSort = this.currentStudentSort || {
        by: "date",
        order: "desc",
      };
      list.sort((a, b) => {
        let valA, valB;
        switch (currentSort.by) {
          case "name":
            valA = a.student_name || "";
            valB = b.student_name || "";
            break;
          case "hawza_number":
            valA = Number(a.member_number || a.hawza_number) || 0;
            valB = Number(b.member_number || b.hawza_number) || 0;
            break;
          case "stage":
            valA = a.stage || "";
            valB = b.stage || "";
            break;
          case "status":
            valA = a.status || "";
            valB = b.status || "";
            break;
          case "avg_score":
            valA = a.avg_score ?? -1;
            valB = b.avg_score ?? -1;
            break;
          case "date":
          default:
            valA = new Date(a.created_at).getTime();
            valB = new Date(b.created_at).getTime();
            break;
        }
        if (typeof valA === "string" && typeof valB === "string") {
          const c = valA.localeCompare(valB, "ar");
          return currentSort.order === "asc" ? c : -c;
        }
        if (valA < valB) return currentSort.order === "asc" ? -1 : 1;
        if (valA > valB) return currentSort.order === "asc" ? 1 : -1;
        return 0;
      });

      const pendContainer = document.getElementById("pending-requests-container");
      const appContainer = document.getElementById("approved-students-container");

      const pending = list.filter((s) => s.status === "pending");
      const approved = list.filter((s) => isStudentApproved(s));
      this.pendingStudents = pending;

      const stageOptions = (selected) => {
        const stages = [...allStages];
        if (selected && !stages.includes(selected)) stages.unshift(selected); // لا نغيّر مرحلة الطالبة بصمت
        return stages
          .map((s) => `<option value="${escapeHtml(s)}"${s === selected ? " selected" : ""}>${escapeHtml(s)}</option>`)
          .join("");
      };

      const getSectionOpts = (stageName, selectedSec = "") => {
        const stageSections = [...this.getSectionsForStage(stageName)];
        if (selectedSec && !stageSections.includes(selectedSec)) stageSections.unshift(selectedSec);
        return stageSections
          .map((s) => `<option value="${escapeHtml(s)}"${selectedSec === s ? " selected" : ""}>${escapeHtml(s)}</option>`)
          .join("");
      };

      const afterMutation = async () => {
        this.invalidateAcademicData();
        await this.loadStudentsList();
      };

      if (pending.length === 0) {
        pendContainer.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">لا توجد طلبات التحاق معلقة حالياً.</p>`;
      } else {
        pendContainer.innerHTML = pending
          .map(
            (p) => `
              <div class="form-card" style="margin-bottom: 1rem; border-right: 4px solid var(--warning-color);">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 0.75rem;">
                  <div>
                    <h4 style="margin: 0 0 0.5rem 0;">${escapeHtml(p.student_name)} ${escapeHtml(p.surname || "")}</h4>
                    <p style="margin: 0; font-size: 0.9rem; color: var(--text-muted);">
                      رقم الهاتف: ${escapeHtml(p.student_phone)} | المحافظة: ${escapeHtml(p.province || p.city || "—")}
                    </p>
                    <div style="margin-top: 1rem; display: flex; gap: 10px; align-items: center; flex-wrap: wrap;">
                       <label style="font-size: 0.85rem; font-weight: bold;">المرحلة:</label>
                       <select data-pending-stage="${escapeHtml(p.id)}" class="text-input" style="padding: 4px; font-size: 0.85rem; width: 140px;">
                          ${stageOptions(allStages[0])}
                       </select>
                       <label style="font-size: 0.85rem; font-weight: bold;">الشعبة:</label>
                       <select data-pending-sec="${escapeHtml(p.id)}" class="text-input" style="padding: 4px; font-size: 0.85rem; width: 100px;">
                          ${getSectionOpts(allStages[0])}
                       </select>
                       <label style="font-size: 0.85rem; font-weight: bold;">الرقم الحوزوي:</label>
                       <input type="text" inputmode="numeric" data-pending-hawza="${escapeHtml(p.id)}" class="text-input" style="padding: 4px; font-size: 0.85rem; width: 100px;" placeholder="تلقائي">
                    </div>
                  </div>
                  <div style="display: flex; gap: 0.5rem;">
                    <button data-approve="${escapeHtml(p.id)}" class="btn-primary" style="font-size: 0.85rem;"> قبول</button>
                    <button data-reject="${escapeHtml(p.id)}" class="btn-danger" style="font-size: 0.85rem; border: none;"> رفض</button>
                  </div>
                </div>
              </div>
            `,
          )
          .join("");

        pending.forEach((p) => {
          const q = (attr) => pendContainer.querySelector(`[${attr}="${CSS.escape(p.id)}"]`);
          const stageSel = q("data-pending-stage");
          const secSel = q("data-pending-sec");
          stageSel.addEventListener("change", () => {
            secSel.innerHTML = getSectionOpts(stageSel.value);
          });

          q("data-approve").addEventListener("click", async () => {
            const cleanStage = (stageSel.value || "").trim();
            const cleanSection = (secSel.value || "").trim();
            const cleanHawza = q("data-pending-hawza").value.trim() || null;
            if (!cleanStage || !cleanSection) {
              this.showError("يرجى اختيار المرحلة والشعبة قبل القبول.");
              return;
            }

            this.showLoading();
            try {
              const approvedStudent = await this.studentRepository.approveStudent(p.id, cleanStage, cleanSection, cleanHawza);
              this.hideLoading();
              const hawzaNum = approvedStudent.member_number || approvedStudent.hawza_number;
              this.showNotificationModal({
                title: "تم قبول الطالب بنجاح! ",
                message: `تم قبول الطالب <strong>${escapeHtml(p.student_name || "")}</strong> بنجاح وتعيين الرقم الحوزوي.`,
                type: "success",
                badgeValue: hawzaNum,
                copyText: hawzaNum,
              });
              await afterMutation();
            } catch (e) {
              this.showError(e.message);
            }
          });

          q("data-reject").addEventListener("click", async () => {
            if (!confirm("هل أنت متأكد من رفض طلب هذا الطالب؟")) return;
            this.showLoading();
            try {
              await this.studentRepository.rejectStudent(p.id);
              await afterMutation();
            } catch (e) {
              this.showError(e.message);
            }
          });
        });
      }

      const promote = async (a) => {
        const nextSection = sectionForNextStage(this.getSectionsForStage(a.nextStage), a.qualification);
        await this.studentRepository.updateStudentStageAndSection(a.id, a.nextStage, nextSection);
      };

      this._approvedStudentsAll = approved;
      this._approvedStudentsById = new Map(approved.map((a) => [a.id, a]));
      this._approvedStageOptionsFn = stageOptions;
      this._approvedSectionOptsFn = getSectionOpts;
      this._approvedPromoteFn = promote;
      this._approvedAfterMutationFn = afterMutation;
      if (!this._approvedRenderLimit || this._approvedRenderLimit < 100) {
        this._approvedRenderLimit = 100;
      }

      if (approved.length === 0) {
        appContainer.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">لا يوجد طلاب معتمدين بعد.</p>`;
      } else {
        const eligibleCount = approved.filter((a) => a.canPromote).length;
        appContainer.innerHTML = `
              <div style="margin-bottom: 1rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem;">
                <h4 id="approved-students-heading" style="margin: 0; color: var(--primary-color);">قائمة الطلاب المعتمدين (${approved.length})</h4>
                <button id="btn-promote-all-successful" class="btn-primary" style="padding: 0.5rem 1.25rem; font-weight: 800; background-color: #10b981; border: none;" ${eligibleCount ? "" : "disabled"}>
                  ترقية جميع الناجحين (${eligibleCount})
                </button>
              </div>
              <p class="text-muted" style="font-size:0.8rem; margin: 0 0 0.75rem;">الترقية متاحة فقط للطالبة الناجحة في جميع مواد مرحلتها (نصف السنة + النهائي ≥ 50 لكل مادة، أو بعد الدور الثاني).</p>
              <div class="table-scroll-hint">↔️ اسحب الجدول أفقياً للاطلاع على جميع البيانات والنتائج</div>
              <div class="results-table-scroller">
              <table class="results-table">
                <thead>
                  <tr>
                    <th>الرقم الحوزوي</th>
                    <th>الاسم</th>
                    <th>رقم الواتساب</th>
                    <th>المحافظة</th>
                    <th>المواليد</th>
                    <th>الحالة الاجتماعية</th>
                    <th>الدراسة</th>
                    <th>طالبة؟</th>
                    <th>الشعبة / المرحلة</th>
                    <th>تاريخ التسجيل</th>
                    <th>نتيجة المرحلة</th>
                    <th>إجراء</th>
                  </tr>
                </thead>
                <tbody id="approved-students-tbody"></tbody>
              </table>
              </div>
              <div id="approved-students-pagination" style="margin-top: 0.85rem; display: flex; justify-content: center; gap: 0.6rem; flex-wrap: wrap; align-items: center;"></div>
            `;

        const promoteAllBtn = document.getElementById("btn-promote-all-successful");
        if (promoteAllBtn) {
          promoteAllBtn.addEventListener("click", async () => {
            const eligible = (this._approvedStudentsAll || []).filter((a) => a.canPromote);
            if (eligible.length === 0) {
              this.showToast("لا يوجد طلاب ناجحين ومستوفين لشروط الترقية حالياً.", "info");
              return;
            }
            if (!confirm(`هل أنت متأكد من ترقية جميع الطلاب الناجحين وعددهم (${eligible.length}) إلى مراحلهم التالية؟`)) return;

            this.showLoading();
            let successCount = 0;
            const failures = [];
            for (const a of eligible) {
              try {
                await promote(a);
                successCount++;
              } catch (e) {
                failures.push(`${a.student_name}: ${e.message}`);
              }
            }
            this.hideLoading();
            this.showNotificationModal({
              title: failures.length ? "اكتملت الترقية مع بعض الأخطاء" : "تمت الترقية الجماعية بنجاح! ✅",
              message: `تم ترقية <strong>${successCount}</strong> طالب إلى مرحلتهم التالية.` +
                (failures.length ? `<br><br>تعذرت ترقية:<br>${failures.map(escapeHtml).join("<br>")}` : ""),
              type: failures.length ? "info" : "success",
            });
            await afterMutation();
          });
        }

        // ربط الأحداث بالتفويض (Event Delegation) لتسريع العرض عند وجود آلاف الطالبات
        if (!appContainer.dataset.delegated) {
          appContainer.dataset.delegated = "1";
          appContainer.addEventListener("change", (e) => {
            const stageSel = e.target.closest("[data-edit-stage]");
            if (!stageSel) return;
            const row = stageSel.closest("tr[data-student-row]");
            const secSel = row?.querySelector("[data-edit-sec]");
            if (secSel && this._approvedSectionOptsFn) {
              secSel.innerHTML = this._approvedSectionOptsFn(stageSel.value);
            }
          });

          appContainer.addEventListener("click", async (e) => {
            const moreBtn = e.target.closest("[data-approved-load-more]");
            if (moreBtn) {
              this._approvedRenderLimit = (this._approvedRenderLimit || 100) + 150;
              this.filterApprovedStudents();
              return;
            }
            const allBtn = e.target.closest("[data-approved-show-all]");
            if (allBtn) {
              this._approvedRenderLimit = (this._approvedStudentsAll?.length || 10000);
              this.filterApprovedStudents();
              return;
            }

            const row = e.target.closest("tr[data-student-row]");
            if (!row) return;
            const studentId = row.dataset.studentRow;
            const a = this._approvedStudentsById?.get(studentId);
            if (!a) return;

            if (e.target.closest("[data-promote]")) {
              if (!a.canPromote) return;
              if (!confirm(`هل أنت متأكد من ترقية الطالبة من '${a.stage}' إلى '${a.nextStage}'؟`)) return;
              this.showLoading();
              try {
                await this._approvedPromoteFn(a);
                this.hideLoading();
                this.showNotificationModal({
                  title: "تمت الترقية بنجاح! ✅",
                  message: `تم ترقية الطالبة <strong>${escapeHtml(a.student_name)}</strong> إلى <strong>${escapeHtml(a.nextStage)}</strong>.`,
                  type: "success",
                });
                await this._approvedAfterMutationFn();
              } catch (err) {
                this.showError(err.message);
              }
              return;
            }

            if (e.target.closest("[data-delete-student]")) {
              if (!confirm(`هل أنت متأكد من حذف عضوية الطالبة "${a.student_name}"؟ سيُحذف سجل حضورها، وتبقى نتائج امتحاناتها محفوظة.`)) return;
              this.showLoading();
              try {
                await this.studentRepository.deleteStudent(a.id);
                await this._approvedAfterMutationFn();
              } catch (err) {
                this.showError(err.message);
              }
              return;
            }

            if (e.target.closest("[data-edit-hawza]")) {
              const newNum = prompt("أدخل الرقم الحوزوي الجديد:", a.member_number || a.hawza_number || "");
              if (newNum === null || newNum.trim() === "") return;
              this.showLoading();
              try {
                await this.studentRepository.updateStudentMemberNumber(a.id, newNum.trim());
                await this._approvedAfterMutationFn();
              } catch (err) {
                this.showError(err.message);
              }
              return;
            }

            if (e.target.closest("[data-save-sec]")) {
              const stageSel = row.querySelector("[data-edit-stage]");
              const secSel = row.querySelector("[data-edit-sec]");
              if (!stageSel || !secSel) return;
              this.showLoading();
              try {
                await this.studentRepository.updateStudentStageAndSection(a.id, stageSel.value, secSel.value);
                a.stage = stageSel.value;
                a.qualification = secSel.value;
                this.hideLoading();
                this.showToast("تم حفظ المرحلة والشعبة بنجاح! ✅", "success");
                this.invalidateAcademicData();
              } catch (err) {
                this.showError(err.message);
              }
            }
          });
        }
      }

      this.filterPendingStudents();
      this.filterApprovedStudents();
    } catch (e) {
      this.showError(e.message);
    } finally {
      this.hideLoading();
    }
  }


  // ===================== إنشاء الامتحان =====================

  async renderExamCreator() {
    const form = document.getElementById("exam-creator-form");

    // ربط الأحداث مرة واحدة فقط (كان استنساخ النموذج يُفقد حدث تغيير المرحلة ويكرر حقول التاريخ)
    if (!form.dataset.bound) {
      form.dataset.bound = "1";
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        this.submitCreatedExam();
      });
      document.getElementById("creator-add-question-btn").addEventListener("click", () => {
        this.addCreatorQuestionBox();
        this.recalculateCreatorGrades();
      });
      document.getElementById("creator-total-grade")?.addEventListener("input", () => this.recalculateCreatorGrades());
      document.querySelectorAll('input[name="grade_distribution"]').forEach((radio) => {
        radio.addEventListener("change", () => this.recalculateCreatorGrades());
      });
      document.getElementById("creator-test-type")?.addEventListener("change", () => this.applyTestTypeGradeRules());
      document.getElementById("creator-cancel-btn").addEventListener("click", () => {
        document.getElementById("tab-exams-btn").click();
      });
      document.getElementById("creator-questions-container").addEventListener("input", (e) => {
        if (e.target.classList.contains("q-points-input")) this.updateCreatorGradeHint();
      });
    }

    form.reset();
    document.getElementById("creator-questions-container").innerHTML = "";
    const stageSelect = document.getElementById("creator-target-stage");
    if (stageSelect) stageSelect.value = "";
    const sectionsBox = document.getElementById("creator-target-section-checkboxes");
    if (sectionsBox) sectionsBox.dataset.stage = "";
    const subjectSelect = document.getElementById("creator-subject");
    if (subjectSelect) subjectSelect.value = "";

    await this.populateTargetDropdowns();

    const now = new Date();
    const dateInput = document.getElementById("creator-date");
    const startTimeInput = document.getElementById("creator-start-time");
    const endTimeInput = document.getElementById("creator-end-time");
    dateInput.value = formatIsoDate(now);
    startTimeInput.value = "20:00";
    endTimeInput.value = "01:00";

    if (typeof window.flatpickr !== "undefined") {
      if (!dateInput._flatpickr) {
        window.flatpickr(dateInput, { locale: "ar", disableMobile: true, altInput: true, altFormat: "F j, Y", dateFormat: "Y-m-d" });
        window.flatpickr(startTimeInput, { enableTime: true, noCalendar: true, dateFormat: "H:i", locale: "ar", disableMobile: true, time_24hr: false });
        window.flatpickr(endTimeInput, { enableTime: true, noCalendar: true, dateFormat: "H:i", locale: "ar", disableMobile: true, time_24hr: false });
      }
      dateInput._flatpickr && dateInput._flatpickr.setDate(dateInput.value, false);
      startTimeInput._flatpickr && startTimeInput._flatpickr.setDate(startTimeInput.value, false);
      endTimeInput._flatpickr && endTimeInput._flatpickr.setDate(endTimeInput.value, false);
    }

    const shuffle = document.getElementById("creator-shuffle-order");
    if (shuffle) shuffle.checked = true;

    this.addCreatorQuestionBox();
    this.applyTestTypeGradeRules();
  }

  isGradedType(type) {
    return GRADED_TYPES.includes(type);
  }

  // امتحانات نصف السنة والنهائي والدور الثاني من 50 درجة دائماً
  applyTestTypeGradeRules() {
    const type = document.getElementById("creator-test-type")?.value || "quiz";
    const totalInput = document.getElementById("creator-total-grade");
    if (totalInput) {
      if (this.isGradedType(type)) {
        totalInput.value = String(COMPONENT_MAX);
        totalInput.readOnly = true;
        totalInput.title = "امتحانات نصف السنة والنهائي والدور الثاني من 50 درجة";
      } else {
        if (totalInput.readOnly) totalInput.value = "100";
        totalInput.readOnly = false;
        totalInput.title = "";
      }
    }
    this.recalculateCreatorGrades();
  }

  creatorTotalGrade() {
    const type = document.getElementById("creator-test-type")?.value || "quiz";
    if (this.isGradedType(type)) return COMPONENT_MAX;
    const v = parseFloat(toLatinDigits(document.getElementById("creator-total-grade")?.value));
    return v > 0 ? v : 100;
  }

  updateCreatorGradeHint() {
    const hint = document.getElementById("grade-dist-hint");
    if (!hint) return;
    const total = this.creatorTotalGrade();
    const sum = Array.from(document.querySelectorAll(".q-points-input")).reduce(
      (acc, input) => acc + (parseFloat(toLatinDigits(input.value)) || 0),
      0,
    );
    const type = document.getElementById("creator-test-type")?.value || "quiz";
    const mustMatch = this.isGradedType(type);
    const ok = Math.abs(sum - total) < 0.01;
    hint.textContent =
      `مجموع درجات الأسئلة: ${formatScore(sum)} من ${formatScore(total)}` +
      (mustMatch ? " (يجب أن يساوي 50 بالضبط لامتحانات نصف السنة والنهائي والدور الثاني)" : "");
    hint.style.color = mustMatch && !ok ? "#dc2626" : "var(--text-muted)";
  }

  addCreatorQuestionBox() {
    const container = document.getElementById("creator-questions-container");
    const idx = container.children.length;

    const box = document.createElement("div");
    box.className = "form-card creator-question-box";
    box.dataset.index = idx;
    box.innerHTML = `
          <div class="form-group">
            <label style="font-weight: 600; color: var(--primary-color);">السؤال رقم ${idx + 1}</label>
            <div style="display: flex; gap: 0.5rem;">
              <input type="text" class="text-input q-text-input" placeholder="أدخل نص السؤال هنا" required style="flex: 1;">
              <input type="number" class="text-input q-points-input" value="1" min="0.01" step="any" style="width: 90px;" placeholder="الدرجة" title="درجة السؤال">
            </div>
            <small class="text-muted" style="font-size:0.75rem;"> ضع علامة على الإجابة الصحيحة (يمكن تحديد أكثر من إجابة صحيحة)</small>
          </div>
          <div class="options-creation-list">
            <div class="option-row">
              <input type="checkbox" class="q-correct-checkbox" name="correct-for-${idx}" value="0" checked title="إجابة صحيحة">
              <input type="text" class="text-input q-option-input" placeholder="الخيار الأول (صحيح)" required>
            </div>
            <div class="option-row">
              <input type="checkbox" class="q-correct-checkbox" name="correct-for-${idx}" value="1" title="إجابة صحيحة">
              <input type="text" class="text-input q-option-input" placeholder="الخيار الثاني" required>
            </div>
          </div>
          <div class="button-bar" style="margin-top: 1rem; font-size: 0.85rem;">
            <button type="button" class="btn-secondary add-opt-btn" style="padding: 0.3rem 0.75rem; font-size: 0.8rem;"> إضافة خيار</button>
            <button type="button" class="btn-danger delete-q-btn" style="padding: 0.3rem 0.75rem; font-size: 0.8rem; margin-inline-start: auto; border: none;"> حذف السؤال</button>
          </div>
        `;

    container.appendChild(box);

    box.querySelector(".delete-q-btn").addEventListener("click", () => {
      if (container.children.length > 1) {
        box.remove();
        this.reindexCreatorQuestions();
        this.recalculateCreatorGrades();
      } else {
        this.showToast("يجب إبقاء سؤال واحد على الأقل.", "info");
      }
    });

    box.querySelector(".add-opt-btn").addEventListener("click", () => {
      const optList = box.querySelector(".options-creation-list");
      const optIdx = optList.children.length;
      const optRow = document.createElement("div");
      optRow.className = "option-row";
      optRow.innerHTML = `
            <input type="checkbox" class="q-correct-checkbox" name="correct-for-${box.dataset.index}" value="${optIdx}" title="إجابة صحيحة">
            <input type="text" class="text-input q-option-input" placeholder="الخيار رقم ${optIdx + 1}" required>
            <button type="button" class="remove-btn">✕</button>
          `;
      optList.appendChild(optRow);

      optRow.querySelector(".remove-btn").addEventListener("click", () => {
        if (optList.children.length > 2) {
          optRow.remove();
          optList.querySelectorAll(".option-row").forEach((row, rIdx) => {
            row.querySelector('input[type="checkbox"]').value = rIdx;
          });
        } else {
          this.showToast("يجب توفير خيارين على الأقل.", "info");
        }
      });
    });
  }

  recalculateCreatorGrades() {
    const distMode =
      document.querySelector('input[name="grade_distribution"]:checked')?.value || "equal";
    const gradeInputs = document.querySelectorAll(".q-points-input");
    const totalGrade = this.creatorTotalGrade();

    if (distMode === "equal") {
      // توزيع دقيق بحيث يكون المجموع مساوياً للدرجة الكلية تماماً (مثلاً 16.67 + 16.67 + 16.66 = 50)
      const parts = splitEvenly(totalGrade, gradeInputs.length);
      gradeInputs.forEach((input, i) => {
        input.value = parts[i];
        input.readOnly = true;
        input.style.backgroundColor = "var(--bg-hover, rgba(0,0,0,0.05))";
        input.style.cursor = "not-allowed";
      });
    } else {
      gradeInputs.forEach((input) => {
        input.readOnly = false;
        input.style.backgroundColor = "";
        input.style.cursor = "text";
      });
    }
    this.updateCreatorGradeHint();
  }

  reindexCreatorQuestions() {
    const container = document.getElementById("creator-questions-container");
    Array.from(container.children).forEach((box, idx) => {
      box.dataset.index = idx;
      box.querySelector("label").textContent = `السؤال رقم ${idx + 1}`;
      box
        .querySelectorAll('input[type="checkbox"].q-correct-checkbox')
        .forEach((chk) => {
          chk.name = `correct-for-${idx}`;
        });
    });
  }

  async submitCreatedExam() {
    if (this._creatingExam) return; // منع الحفظ المزدوج
    const title = document.getElementById("creator-title").value.trim();
    const description = document.getElementById("creator-desc").value.trim();

    let startTime, endTime;
    try {
      const dateVal = document.getElementById("creator-date").value;
      const startVal = document.getElementById("creator-start-time").value;
      const endVal = document.getElementById("creator-end-time").value;

      if (!dateVal || !startVal || !endVal) {
        throw new Error("يجب ملء حقول تاريخ ووقت الامتحان.");
      }

      const startDateTime = new Date(`${dateVal}T${startVal}`);
      let endDateTime = new Date(`${dateVal}T${endVal}`);
      if (Number.isNaN(startDateTime.getTime()) || Number.isNaN(endDateTime.getTime())) {
        throw new Error("صيغة التاريخ أو الوقت غير صحيحة.");
      }

      // If end time is earlier than start time, assume it ends the next day
      if (endDateTime <= startDateTime) {
        endDateTime.setDate(endDateTime.getDate() + 1);
      }

      startTime = startDateTime.toISOString();
      endTime = endDateTime.toISOString();
    } catch (e) {
      this.showError(" خطأ في التواريخ: " + e.message);
      return;
    }

    if (!title) {
      this.showError("عنوان الامتحان مطلوب.");
      return;
    }

    let subject = document.getElementById("creator-subject").value.trim();
    if (!subject) subject = "غير محدد";

    const targetStage = document.getElementById("creator-target-stage").value.trim();
    let targetSections = [];
    document.querySelectorAll(".creator-target-section-cb:checked").forEach((cb) => targetSections.push(cb.value));

    if (!targetStage) {
      this.showError(" يجب تحديد المرحلة المستهدفة للامتحان.");
      return;
    }
    if (targetSections.length === 0) {
      targetSections = ["الكل"];
    }

    const testType = document.getElementById("creator-test-type")?.value || "quiz";
    if (this.isGradedType(testType) && subject === "غير محدد") {
      this.showError(" يجب اختيار المادة لامتحانات نصف السنة والنهائي والدور الثاني (تُحسب النتيجة لكل مادة).");
      return;
    }

    const questions = [];
    let errorMsg = null;

    document.querySelectorAll(".creator-question-box").forEach((box, qIdx) => {
      if (errorMsg) return;
      const questionText = box.querySelector(".q-text-input").value.trim();
      const points = Math.round((parseFloat(toLatinDigits(box.querySelector(".q-points-input").value)) || 0) * 100) / 100;
      if (!(points > 0)) {
        errorMsg = `درجة السؤال رقم ${qIdx + 1} يجب أن تكون أكبر من صفر.`;
        return;
      }

      const optionInputs = box.querySelectorAll(".q-option-input");
      const correctCheckboxes = box.querySelectorAll("input.q-correct-checkbox:checked");
      if (correctCheckboxes.length === 0) {
        errorMsg = `السؤال رقم ${qIdx + 1} لا يحتوي على أي إجابة صحيحة محددة.`;
        return;
      }

      const correctIndicesList = Array.from(correctCheckboxes).map((chk) => parseInt(chk.value, 10));
      const scorePerOption = Math.round((points / correctIndicesList.length) * 10000) / 10000;
      const stamp = Date.now();

      const options = Array.from(optionInputs).map((inp, oIdx) => ({
        id: `opt_${stamp}_${qIdx}_${oIdx}`,
        text: inp.value.trim(),
        isCorrect: correctIndicesList.includes(oIdx),
        score: correctIndicesList.includes(oIdx) ? scorePerOption : 0,
      }));

      questions.push({
        questionText,
        options,
        correctOptionIndex: correctIndicesList[0],
        points,
      });
    });

    if (errorMsg) {
      this.showError(errorMsg);
      return;
    }

    const totalPoints = Math.round(questions.reduce((a, q) => a + q.points, 0) * 100) / 100;
    if (this.isGradedType(testType) && Math.abs(totalPoints - COMPONENT_MAX) > 0.01) {
      this.showError(` مجموع درجات الأسئلة ${formatScore(totalPoints)} ويجب أن يكون 50 بالضبط لهذا النوع من الامتحانات.`);
      return;
    }

    const shuffleOrder = document.getElementById("creator-shuffle-order")
      ? document.getElementById("creator-shuffle-order").checked
      : true;

    this._creatingExam = true;
    try {
      if (this.isGradedType(testType)) {
        this.showLoading();
        const allExams = await this.creatorController.examRepository.listAllExams();
        this.hideLoading();

        const duplicate = allExams.find((exam) => {
          if (examType(exam) !== testType) return false;
          if (normalizeArabic(exam.subject) !== normalizeArabic(subject)) return false;
          const st = normalizeArabic(exam.target_stage || exam.targetStage);
          if (st !== normalizeArabic(targetStage) && st !== normalizeArabic("الكل")) return false;
          const existingSections = (exam.targetSections || ["الكل"]).map(normalizeArabic);
          const newSections = targetSections.map(normalizeArabic);
          return (
            existingSections.includes(normalizeArabic("الكل")) ||
            newSections.includes(normalizeArabic("الكل")) ||
            existingSections.some((s) => newSections.includes(s))
          );
        });

        if (duplicate) {
          const typeLabel = testType === "final" ? "نهائي" : testType === "half" ? "نصف السنة" : "دور ثانٍ";
          const when = duplicate.startTime ? duplicate.startTime.toLocaleDateString("ar") : "";
          // تنبيه وليس منعاً: في السنة الدراسية التالية يجب السماح بامتحان جديد لنفس المادة.
          if (!confirm(`يوجد امتحان (${typeLabel}) سابق لنفس المادة والمرحلة: "${duplicate.title}" ${when}.\n\nعند احتساب النتائج يُعتمد الامتحان الأحدث فقط. هل تريد إنشاء الامتحان الجديد؟`)) {
            return;
          }
        }
      }

      let createdBy = this.currentUserId;
      if (!createdBy) {
        try {
          const { data } = await window.getSupabaseClient().auth.getUser();
          createdBy = data && data.user ? data.user.id : null;
          this.currentUserId = createdBy;
        } catch (e) {
          createdBy = null;
        }
      }

      await this.creatorController.createNewExam({
        title,
        description,
        start_time: startTime,
        end_time: endTime,
        created_by: createdBy,
        questions,
        subject,
        target_stage: targetStage,
        target_sections: targetSections,
        shuffle_order: shuffleOrder,
        test_type: testType,
      });
    } finally {
      this._creatingExam = false;
      this.hideLoading();
    }
  }

  onExamCreated(exam) {
    this.hideLoading();
    this.invalidateAcademicData();
    const shareUrl = `${window.location.origin}${window.location.pathname}?examId=${exam.id}`;
    this.showNotificationModal({
      title: " تم إنشاء ونشر الامتحان بنجاح!",
      message: `تم حفظ الامتحان <strong>${escapeHtml(exam.title || "")}</strong> ونشره بنجاح. يمكنك إرسال الرابط المباشر للطلاب:`,
      type: "success",
      badgeValue: shareUrl,
      copyText: shareUrl,
      onConfirm: () => {
        document.getElementById("tab-exams-btn").click();
      },
    });
  }

  // ===================== حل الامتحان =====================

  examAnswersKey(examId) {
    const key = this.currentStudent ? (this.currentStudent.id || this.currentStudent.memberNumber || this.currentStudent.studentPhone || "") : "";
    return `mzmz_answers_${examId}_${key}`;
  }

  stopExamTimer() {
    if (this._examTimer) {
      clearInterval(this._examTimer);
      this._examTimer = null;
    }
  }

  renderExamTaker({ exam, questions, resumed = false }) {
    this.hideLoading();
    this.clearExamSessionState();
    this.examInProgress = exam.id;
    if (!this._examBeforeUnload) {
      this._examBeforeUnload = (e) => {
        if (this.examInProgress) {
          e.preventDefault();
          e.returnValue = "";
        }
      };
      window.addEventListener("beforeunload", this._examBeforeUnload);
    }
    this.switchView("view-exam-taker");

    const defaultMotto =
      "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ ۞ حَوّْزَةُ أُمِّ الْبَنِين (عَلَيْهَا السَّلَام) ۞ «طَلَبُ الْعِلْمِ فَرِيضَةٌ»";
    const customMotto = localStorage.getItem("mzmz_exam_header_motto") || defaultMotto;
    const mottoTextEl = document.getElementById("taker-exam-motto-text");
    if (mottoTextEl) mottoTextEl.textContent = customMotto;

    document.getElementById("taker-exam-title").textContent = exam.title;
    document.getElementById("taker-exam-desc").textContent = exam.description || "يرجى الإجابة بدقة.";

    const totalPoints = Math.round(questions.reduce((sum, q) => sum + (Number(q.points) || 1), 0) * 100) / 100;
    const headerBadge = document.getElementById("taker-student-badge");
    headerBadge.textContent = `الطالب: ${this.currentStudent.studentName} (عضو رقم: ${this.currentStudent.memberNumber || ""})`;
    const totalSpan = document.createElement("span");
    totalSpan.style.cssText = "margin-right:15px; color:#10b981;";
    totalSpan.textContent = ` | الدرجة الكلية: ${formatScore(totalPoints)}`;
    headerBadge.appendChild(totalSpan);

    // ترتيب عشوائي ثابت لكل محاولة (لا يتغير عند إعادة تحميل الصفحة أو استئناف الامتحان)
    const studentKey = this.currentStudent.id || this.currentStudent.memberNumber || this.currentStudent.studentPhone || "";
    const attemptKey = `mzmz_attempt_${exam.id}_${studentKey}`;
    let attemptId = null;
    try {
      attemptId = localStorage.getItem(attemptKey) || sessionStorage.getItem(attemptKey);
    } catch (e) {
      attemptId = sessionStorage.getItem(attemptKey);
    }
    if (!attemptId) {
      attemptId = "attempt_" + Math.random().toString(36).substring(2);
    }
    try {
      localStorage.setItem(attemptKey, attemptId);
    } catch (e) {
      /* ignore */
    }
    try {
      sessionStorage.setItem(attemptKey, attemptId);
    } catch (e) {
      /* ignore */
    }
    const hashString = (str) => {
      let hash = 0;
      for (let i = 0; i < str.length; i++) {
        hash = (Math.imul(31, hash) + str.charCodeAt(i)) | 0;
      }
      return hash;
    };
    const mulberry32 = (a) => () => {
      let t = (a += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const randomFunc = mulberry32(hashString(attemptId));
    const shuffleArray = (array) => {
      const arr = [...array];
      for (let cur = arr.length - 1; cur > 0; cur--) {
        const r = Math.floor(randomFunc() * (cur + 1));
        [arr[cur], arr[r]] = [arr[r], arr[cur]];
      }
      return arr;
    };

    const shouldShuffle = exam.shuffleOrder !== false && exam.shuffle_order !== false;
    const displayedQuestions = shouldShuffle ? shuffleArray(questions) : [...questions];

    // استعادة الإجابات المحفوظة محلياً (في حال انقطاع الإنترنت أو إعادة تحميل الصفحة)
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(this.examAnswersKey(exam.id)) || "{}") || {};
    } catch (e) {
      saved = {};
    }
    if (Object.keys(saved).length > 0) {
      this.showToast("تمت استعادة إجاباتكِ المحفوظة تلقائياً، يمكنكِ إكمال الامتحان الآن.", "info", 4500);
    } else if (resumed) {
      this.showToast("تم استئناف الامتحان بنجاح، يرجى إكمال الإجابات والضغط على تسليم.", "info", 4500);
    }

    // استنساخ النموذج أولاً لإزالة أحداث الامتحانات السابقة، ثم العمل على العناصر الجديدة فقط
    const oldForm = document.getElementById("exam-taker-form");
    const newForm = oldForm.cloneNode(true);
    oldForm.replaceWith(newForm);
    const container = newForm.querySelector("#taker-questions-container");
    container.innerHTML = displayedQuestions
      .map((q, idx) => {
        const inputType = q.multi ? "checkbox" : "radio";
        const indexed = q.options.map((opt, originalIndex) => ({ opt, originalIndex }));
        const displayedOptions = shouldShuffle ? shuffleArray(indexed) : indexed;
        const savedSel = selectedIndices(saved[q.id]);

        return `
            <div class="form-card" style="margin-bottom: 1.5rem;">
              <h3 style="font-weight: 500; font-size: 1.15rem; margin-bottom: 1rem;">
                <span style="color: var(--primary-color); font-weight: 600;">س${idx + 1}:</span> ${escapeHtml(q.questionText)}
                <span style="font-size:0.8rem; color: var(--text-muted); font-weight:600;">(${formatScore(q.points)} درجة)</span>
              </h3>
              ${q.multi ? `<p style="margin:-0.5rem 0 0.75rem; font-size:0.85rem; color:#b45309; font-weight:600;"> هذا السؤال له أكثر من إجابة صحيحة: اختاري كل الإجابات الصحيحة (اختيار إجابة خاطئة يلغي درجة السؤال).</p>` : ""}
              <div class="options-container" data-question-id="${escapeHtml(q.id)}">
                ${displayedOptions
                  .map(({ opt, originalIndex }) => {
                    const checked = savedSel.includes(originalIndex);
                    return `
                  <label class="option-choice${checked ? " selected" : ""}" data-choice="${escapeHtml(q.id)}-${originalIndex}">
                    <input type="${inputType}" name="answer-for-${escapeHtml(q.id)}" value="${originalIndex}"${checked ? " checked" : ""}>
                    <span>${escapeHtml(optionText(opt))}</span>
                  </label>
                  `;
                  })
                  .join("")}
              </div>
            </div>
          `;
      })
      .join("");

    const collectAnswers = () => {
      const answers = {};
      displayedQuestions.forEach((q) => {
        const checkedInputs = container.querySelectorAll(`input[name="answer-for-${CSS.escape(q.id)}"]:checked`);
        if (checkedInputs.length === 0) return;
        const values = Array.from(checkedInputs).map((inp) => parseInt(inp.value, 10));
        answers[q.id] = q.multi ? values : values[0];
      });
      return answers;
    };

    container.onchange = (e) => {
      const input = e.target;
      if (!input.name || !input.name.startsWith("answer-for-")) return;
      const group = input.closest(".options-container");
      group.querySelectorAll("label.option-choice").forEach((lbl) => {
        const inp = lbl.querySelector("input");
        lbl.classList.toggle("selected", inp.checked);
      });
      const card = group.closest(".form-card");
      if (card && group.querySelector("input:checked")) {
        card.style.border = "";
      }
      try {
        localStorage.setItem(this.examAnswersKey(exam.id), JSON.stringify(collectAnswers()));
      } catch (err) {
        console.warn("Could not save answers locally:", err);
      }
    };

    // عداد الوقت المتبقي والتسليم التلقائي عند انتهاء الوقت
    let countdown = newForm.querySelector("#taker-countdown");
    if (!countdown) {
      countdown = document.createElement("div");
      countdown.id = "taker-countdown";
      countdown.style.cssText =
        "position: sticky; top: 0; z-index: 50; margin-bottom: 1rem; padding: 0.6rem 1rem; border-radius: 10px; text-align: center; font-weight: 800; background: var(--primary-light); color: var(--primary-color); border: 1px solid var(--border-color);";
      container.parentNode.insertBefore(countdown, container);
    }

    const submitBtn = newForm.querySelector('button[type="submit"]');
    // النموذج المستنسخ يحمل حالة "معطّل" من تسليم الامتحان السابق
    if (submitBtn) submitBtn.disabled = false;
    let submitting = false;

    const doSubmit = async (auto = false) => {
      if (submitting) return;
      const answers = collectAnswers();
      if (!auto) {
        container.querySelectorAll(".form-card").forEach((c) => {
          c.style.border = "";
        });
        const unansweredQuestions = displayedQuestions.filter((q) => answers[q.id] === undefined);
        if (unansweredQuestions.length > 0) {
          let firstCard = null;
          unansweredQuestions.forEach((q) => {
            const qGroup = container.querySelector(`.options-container[data-question-id="${CSS.escape(q.id)}"]`);
            const qCard = qGroup ? qGroup.closest(".form-card") : null;
            if (qCard) {
              qCard.style.border = "2px solid #dc2626";
              if (!firstCard) firstCard = qCard;
            }
          });
          if (firstCard) {
            firstCard.scrollIntoView({ behavior: "smooth", block: "center" });
          }
          this.showError(
            `يرجى الإجابة على جميع الأسئلة قبل التسليم (متبقي ${unansweredQuestions.length} سؤال).`
          );
          return;
        }
      }
      submitting = true;
      if (submitBtn) submitBtn.disabled = true;
      const ok = await this.takerController.submitAnswers({
        examId: exam.id,
        studentName: this.currentStudent.studentName,
        studentPhone: this.currentStudent.studentPhone,
        studentNumber: this.currentStudent.memberNumber,
        loginName: this.currentStudent.loginName,
        answers,
      });
      if (!ok) {
        submitting = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    };

    newForm.addEventListener("submit", (e) => {
      e.preventDefault();
      doSubmit(false);
    });

    const endMs = exam.endTime ? exam.endTime.getTime() : null;
    const tick = () => {
      if (!endMs) {
        countdown.style.display = "none";
        return;
      }
      countdown.style.display = "block";
      const nowMs = typeof window.getServerNowMs === "function" ? window.getServerNowMs() : Date.now();
      const left = endMs - nowMs;
      if (left <= 0) {
        countdown.textContent = " انتهى الوقت - جاري تسليم إجاباتك تلقائياً...";
        this.stopExamTimer();
        doSubmit(true);
        return;
      }
      const totalSec = Math.floor(left / 1000);
      const h = Math.floor(totalSec / 3600);
      const m = Math.floor((totalSec % 3600) / 60);
      const s = totalSec % 60;
      const pad = (n) => String(n).padStart(2, "0");
      countdown.textContent = ` الوقت المتبقي: ${h > 0 ? pad(h) + ":" : ""}${pad(m)}:${pad(s)}`;
      countdown.style.background = left < 5 * 60 * 1000 ? "#fee2e2" : "var(--primary-light)";
      countdown.style.color = left < 5 * 60 * 1000 ? "#991b1b" : "var(--primary-color)";
    };
    tick();
    if (endMs) this._examTimer = setInterval(tick, 1000);
  }

  onExamSubmitted(examId) {
    this.hideLoading();
    this.clearExamSessionState();
    try {
      localStorage.removeItem(this.examAnswersKey(examId));
      const studentKey = this.currentStudent
        ? (this.currentStudent.id || this.currentStudent.memberNumber || this.currentStudent.studentPhone || "")
        : "";
      const attemptKey = `mzmz_attempt_${examId}_${studentKey}`;
      localStorage.removeItem(attemptKey);
      sessionStorage.removeItem(attemptKey);
    } catch (e) {
      /* ignore */
    }
    this.currentExamId = null;
    // إزالة رابط الامتحان من العنوان حتى لا يُعاد فتحه عند تحديث الصفحة
    if (window.location.search && window.history && window.history.replaceState) {
      window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    }
    this.switchView("view-success");
  }


  onExamNotStarted(exam) {
    this.hideLoading();
    this.clearExamSessionState();
    this.switchView("view-exam-message");
    document.getElementById("exam-message-title").textContent =
      "لم يبدأ الامتحان بعد";
    document.getElementById("exam-message-body").innerHTML = `
          عذراً، هذا الامتحان غير متاح للحل حالياً.<br>
           سيبدأ في: <strong>${escapeHtml(exam.startTime ? exam.startTime.toLocaleString("ar") : "")}</strong>
        `;
  }

  onExamEnded(exam) {
    this.hideLoading();
    this.clearExamSessionState();
    this.switchView("view-exam-message");
    document.getElementById("exam-message-title").textContent =
      "انتهى وقت الامتحان";
    document.getElementById("exam-message-body").innerHTML = `
          عذراً، لقد انتهى الوقت المحدد لتقديم الإجابات لهذا الامتحان.<br>
           انتهى في: <strong>${escapeHtml(exam.endTime ? exam.endTime.toLocaleString("ar") : "")}</strong>
        `;
  }

  onExamNotFound() {
    this.hideLoading();
    this.clearExamSessionState();
    this.switchView("view-exam-message");
    document.getElementById("exam-message-title").textContent =
      "الامتحان غير موجود";
    document.getElementById("exam-message-body").textContent =
      "عذراً، الرابط غير صحيح أو تم حذف هذا الامتحان من قبل المسؤول.";
  }

  onExamAlreadyTaken(exam, existingSub) {
    this.hideLoading();
    this.clearExamSessionState();
    this.switchView("view-exam-message");
    document.getElementById("exam-message-title").textContent =
      " تم أداء هذا الامتحان مسبقاً";
    const studentName = this.currentStudent
      ? this.currentStudent.studentName
      : "";
    document.getElementById("exam-message-body").innerHTML = `
          <div style="text-align: center; padding: 1rem 0;">
            <div style="font-size: 2.5rem; margin-bottom: 0.5rem;"></div>
            <h3 style="color: var(--primary-color); margin: 0 0 0.5rem 0;">أهلاً بك ${escapeHtml(studentName)}!</h3>
            <p style="font-size: 1.05rem; color: var(--text-main); margin-bottom: 1rem;">
              لقد قمت بأداء وتسليم إجابات امتحان <strong>"${escapeHtml(exam.title)}"</strong> بنجاح مسبقاً.
            </p>
            <div style="background: var(--primary-light); border: 2px solid var(--primary-color); border-radius: 12px; padding: 1rem; margin: 1rem 0; box-shadow: var(--shadow-sm);">
              <div style="font-size: 1.1rem; color: var(--primary-color); font-weight: bold; margin-bottom: 8px;">تم استلام إجاباتك بنجاح </div>
              <div style="font-size: 0.8rem; color: var(--text-muted);"> تاريخ التسليم: ${escapeHtml(existingSub.submitted_at ? new Date(existingSub.submitted_at).toLocaleString("ar") : "—")}</div>
            </div>
            <p style="font-size: 0.85rem; color: #dc2626; font-weight: bold; margin-top: 1rem;">
               تنبيه: لا يُسمح بإعادة تقديم أو تكرار الإجابات للامتحان نفسه.
            </p>
          </div>
        `;
  }

  // ===================== نتائج امتحان =====================

  populateStageSectionFilters(stageSelectId, sectionSelectId) {
    const stages = [...((this._cachedStructureSettings && this._cachedStructureSettings.stages) || [])];
    const students = (this.academicCache && this.academicCache.students) || [];
    students.forEach((s) => {
      if (isStudentApproved(s) && s.stage && !stages.includes(s.stage)) stages.push(s.stage);
    });
    const sections = [];
    const addSection = (sec) => {
      if (sec && !sections.includes(sec)) sections.push(sec);
    };
    stages.forEach((st) => this.getSectionsForStage(st).forEach(addSection));
    students.forEach((s) => isStudentApproved(s) && addSection(s.qualification));

    const fill = (id, values, allLabel, labelFn) => {
      const sel = document.getElementById(id);
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = `<option value="">${allLabel}</option>` +
        values.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(labelFn(v))}</option>`).join("");
      sel.value = values.includes(prev) ? prev : "";
    };
    fill(stageSelectId, stages, "جميع المراحل", (v) => v);
    fill(sectionSelectId, sections, "جميع الشعب", (v) => `شعبة ${v}`);
  }

  async renderExamResults({ exam, questions, submissions }) {
    try {
      await this.loadAcademicData();
    } catch (e) {
      console.warn("Could not load students for results filters:", e);
    }
    this.hideLoading();
    this.switchView("view-exam-results");
    document.getElementById("results-exam-title").textContent = `نتائج: ${exam.title}`;
    this.populateStageSectionFilters("results-stage-filter", "results-qual-filter");

    this.currentExamViewData = { exam, questions, submissions };
    this.renderFilteredExamResults();
  }

  async renderFilteredExamResults() {
    const data = this.currentExamViewData;
    if (!data) return;
    const { exam, questions, submissions } = data;
    const metaContainer = document.getElementById("results-meta-container");
    const container = document.getElementById("results-table-container");

    const stageFilter = document.getElementById("results-stage-filter")?.value || "";
    const qualFilter = document.getElementById("results-qual-filter")?.value || "";
    const searchInput = document.getElementById("results-search-input");

    const students = (this.academicCache && this.academicCache.students) || [];
    const byId = new Map();
    const byPhone = new Map();
    const byNormPhone = new Map();
    const byNormName = new Map();
    students.forEach((s) => {
      if (s.id) byId.set(s.id, s);
      if (s.student_phone) {
        if (!byPhone.has(s.student_phone)) byPhone.set(s.student_phone, s);
        const np = normalizePhone(s.student_phone);
        if (np && !byNormPhone.has(np)) byNormPhone.set(np, s);
      }
      const nn = normalizeArabic(s.student_name || "");
      if (nn && !byNormName.has(nn)) byNormName.set(nn, s);
      const nf = normalizeArabic(`${s.student_name || ""} ${s.surname || ""}`);
      if (nf && !byNormName.has(nf)) byNormName.set(nf, s);
    });

    const findStudent = (sub) => {
      if (sub.studentId && byId.has(sub.studentId)) {
        return byId.get(sub.studentId);
      }
      const normSubName = normalizeArabic(sub.studentName || "");
      if (normSubName && byNormName.has(normSubName)) {
        return byNormName.get(normSubName);
      }
      if (sub.studentPhone) {
        const direct = byPhone.get(sub.studentPhone) || byNormPhone.get(normalizePhone(sub.studentPhone));
        if (direct) return direct;
      }
      return null;
    };

    let filteredSubmissions = submissions.map((sub) => ({ sub, student: findStudent(sub) }));
    if (stageFilter || qualFilter) {
      filteredSubmissions = filteredSubmissions.filter(({ student }) => {
        if (!student) return false;
        if (stageFilter && normalizeArabic(student.stage) !== normalizeArabic(stageFilter)) return false;
        if (qualFilter && normalizeArabic(student.qualification) !== normalizeArabic(qualFilter)) return false;
        return true;
      });
    }

    filteredSubmissions.sort((a, b) => {
      const stageA = a.student?.stage || "";
      const stageB = b.student?.stage || "";
      if (stageA !== stageB) return stageA.localeCompare(stageB, "ar");
      const qualA = a.student?.qualification || "";
      const qualB = b.student?.qualification || "";
      if (qualA !== qualB) return qualA.localeCompare(qualB, "ar");
      return (a.sub.studentName || "").localeCompare(b.sub.studentName || "", "ar");
    });

    const rawSearch = searchInput?.value || "";
    if (rawSearch.trim()) {
      filteredSubmissions = filterAndRankStudents(
        filteredSubmissions,
        rawSearch,
        ({ sub, student }) => ({
          student_name: student?.student_name || sub.studentName || "",
          surname: student?.surname || "",
          member_number: student?.member_number ?? student?.hawza_number ?? "",
          student_phone: student?.student_phone || sub.studentPhone || "",
          stage: student?.stage || "",
          qualification: student?.qualification || "",
        }),
        ({ sub }) => `${sub.studentName || ""} ${sub.studentPhone || ""}`,
      );
    }

    this.currentFilteredResults = { exam, questions, rows: filteredSubmissions, stageFilter, qualFilter, rawSearch };

    // جلب الجلسات المفتوحة (طالبات دخلن الامتحان ولم يُسلّمن بعد)
    let unsubmittedSessions = [];
    const supabase = window.getSupabaseClient ? window.getSupabaseClient() : null;
    if (supabase) {
      try {
        const { data: sessData } = await supabase.rpc("rpc_get_exam_sessions", { p_exam_id: exam.id });
        const submittedKeys = new Set(
          (submissions || []).flatMap((s) => {
            const st = findStudent(s);
            return [
              String(st?.member_number ?? st?.hawza_number ?? "").trim(),
              String(s.studentPhone || "").trim(),
              normalizeArabic(s.studentName || ""),
            ];
          }).filter(Boolean)
        );
        unsubmittedSessions = (sessData || []).filter(
          (sess) =>
            !submittedKeys.has(String(sess.student_number || "").trim()) &&
            !submittedKeys.has(normalizeArabic(sess.student_name || ""))
        );
      } catch (e) {
        console.warn("Could not load exam sessions:", e);
      }
    }

    const unsubmittedHtml = unsubmittedSessions.length > 0 ? `
      <div style="margin-top: 1.5rem; padding: 1rem; border: 1px solid var(--border-color); border-radius: 10px; background: var(--bg-hover);">
        <h4 style="margin: 0 0 0.5rem; font-size: 0.95rem;">طالبات دخلن الامتحان ولم يُسلّمن (${unsubmittedSessions.length})</h4>
        <div style="display: flex; flex-direction: column; gap: 0.4rem;">
          ${unsubmittedSessions.map((sess) => `
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; padding: 0.4rem 0.6rem; background: var(--card-bg, #fff); border-radius: 6px;">
              <span><strong>${escapeHtml(sess.student_name || sess.student_number)}</strong> <small class="text-muted">(${escapeHtml(sess.student_number)})</small></span>
              <button onclick="window.app.resetStudentExamSession(${jsArg(exam.id)}, ${jsArg(sess.student_number)}, ${jsArg(sess.student_name || sess.student_number)})" class="btn-secondary" style="padding: 0.25rem 0.6rem; font-size: 0.8rem;">إعادة فتح</button>
            </div>
          `).join("")}
        </div>
      </div>
    ` : "";

    if (filteredSubmissions.length === 0) {
      if (metaContainer) metaContainer.innerHTML = "";
      if (container) container.innerHTML = `<p class="text-muted text-center" style="padding: 2rem 0;">لا توجد تسليمات مسجلة بهذه الفلاتر.</p>${unsubmittedHtml}`;
      return;
    }

    const totalPoints = Math.round(questions.reduce((sum, q) => sum + (Number(q.points) || 0), 0) * 100) / 100;
    const questionHeaders = questions.map((q, idx) => `<th style="min-width: 48px;">س${idx + 1}</th>`).join("");
    const rows = filteredSubmissions
      .map(({ sub, student }) => {
        const dateStr = sub.submittedAt ? sub.submittedAt.toLocaleString("ar") : "—";
        const answersCells = questions
          .map((q) => {
            const ans = sub.answers ? sub.answers[q.id] : undefined;
            if (selectedIndices(ans).length === 0) return `<td style="color: var(--text-muted);">-</td>`;
            const earned = gradeAnswer(q, ans);
            const full = earned >= (Number(q.points) || 1) - 0.001;
            const icon = full ? "✅" : earned > 0 ? "◐" : "❌";
            const color = full ? "#16a34a" : earned > 0 ? "#d97706" : "#dc2626";
            return `<td style="color: ${color}; font-weight: bold; font-size: 1rem;" title="${formatScore(earned)} / ${formatScore(q.points)}">${icon}</td>`;
          })
          .join("");
        const where = student ? `${student.stage || ""} / ${student.qualification || ""}` : "—";

        return `
            <tr>
              <td class="sticky-col-right" style="text-align: right; min-width: 140px;"><strong>${escapeHtml(sub.studentName)}</strong><div style="font-size:0.75rem; color:var(--text-muted);">${escapeHtml(where)}</div></td>
              <td style="min-width: 110px;">${escapeHtml(sub.studentPhone || "-")}</td>
              <td style="font-weight: bold; color: var(--primary-color); white-space: nowrap; min-width: 90px;">${formatScore(sub.score)} / ${formatScore(totalPoints)}</td>
              ${answersCells}
              <td style="font-size: 0.8rem; color: var(--text-muted); min-width: 120px;">${escapeHtml(dateStr)}</td>
              <td class="no-print" style="white-space: nowrap; min-width: 210px;">
                <button onclick="window.openExamDetails(${jsArg(exam.id)}, ${jsArg(sub.studentPhone || "")}, ${jsArg(sub.studentName || "")})" class="btn-primary" style="padding: 0.3rem 0.5rem; font-size: 0.8rem; margin-left: 0.35rem;">مراجعة الورقة</button>
                <button onclick="window.app.redoStudentExam(${jsArg(exam.id)}, ${jsArg(sub.id)}, ${jsArg(student?.member_number || student?.hawza_number || sub.studentPhone || "")}, ${jsArg(sub.studentName || "")})" class="btn-secondary" style="padding: 0.3rem 0.5rem; font-size: 0.8rem; margin-left: 0.35rem;" title="حذف تسليم الطالبة وجلستها للسماح لها بإعادة الامتحان">إعادة الامتحان</button>
                <button onclick="window.app.creatorController.deleteExamResult(${jsArg(sub.id)}, ${jsArg(exam.id)})" class="btn-danger" style="padding: 0.3rem 0.5rem; font-size: 0.8rem;">حذف</button>
              </td>
            </tr>
          `;
      })
      .join("");

    if (metaContainer) {
      metaContainer.innerHTML = `
        <div class="results-table-header-strip">
          <div class="table-scroll-hint">↔️ اسحب الجدول أفقياً للاطلاع على جميع الأسئلة والدرجات</div>
          <div class="table-scroll-nav-btns no-print">
            <button type="button" class="btn-scroll-nav" onclick="window.scrollResultsTable(320)" title="التمرير لليمين (الاسم)">
              ▶ الأسماء
            </button>
            <button type="button" class="btn-scroll-nav" onclick="window.scrollResultsTable(-320)" title="التمرير لليسار (بقية الأسئلة والنتائج)">
              الأسئلة والنتائج ◀
            </button>
          </div>
        </div>
        <p class="text-muted" style="font-size:0.85rem; margin: 0.35rem 0 0.75rem;">عدد التسليمات: ${filteredSubmissions.length} | ✅ صحيحة، ◐ صحيحة جزئياً، ❌ خاطئة، - بدون إجابة</p>
      `;
    }

    container.innerHTML = `
      <table class="results-table">
        <thead>
          <tr>
            <th class="sticky-col-right" style="min-width: 140px; text-align: right;">اسم الطالب</th>
            <th style="min-width: 110px;">رقم الهاتف</th>
            <th style="min-width: 90px;">النتيجة</th>
            ${questionHeaders}
            <th style="min-width: 120px;">وقت التسليم</th>
            <th class="no-print" style="min-width: 150px;">إجراء</th>
          </tr>
        </thead>
        <tbody>
          ${rows}
        </tbody>
      </table>
      ${unsubmittedHtml}
    `;
  }

  async exportStageGradesPDF(presetStage = null, presetSection = null) {
    try {
      this.showLoading();
      const data = await this.loadAcademicData(true);
      this.hideLoading();

      const approvedStudents = (data.students || []).filter(isStudentApproved);
      if (approvedStudents.length === 0) {
        this.showError("لا توجد طالبات معتمدات لإصدار الكشف.");
        return;
      }

      const stageOrder = [...((this._cachedStructureSettings && this._cachedStructureSettings.stages) || [])];
      approvedStudents.forEach((s) => {
        if (s.stage && !stageOrder.includes(s.stage)) stageOrder.push(s.stage);
      });
      const availableStages = stageOrder.filter((st) =>
        approvedStudents.some((s) => normalizeArabic(s.stage) === normalizeArabic(st))
      );
      if (availableStages.length === 0) {
        this.showError("لا توجد مراحل تحتوي على طالبات معتمدات.");
        return;
      }

      const regStage = document.getElementById("registry-stage-filter")?.value || "";
      const regQual = document.getElementById("registry-qual-filter")?.value || "";
      let selectedStage = presetStage || (regStage && availableStages.includes(regStage) ? regStage : availableStages[0]);
      let selectedSection = presetSection !== null ? presetSection : regQual || "";
      let selectedPeriod = "half"; // 'half' | 'final'

      const preferredSubjectOrder = [
        "التلاوة", "تلاوة",
        "الفقه", "فقه",
        "العقائد", "عقائد",
        "النحو", "نحو",
        "علوم القران", "علوم القرآن",
        "السيرة", "سيرة",
        "المنطق", "منطق",
      ].map(normalizeArabic);

      const getHijriYear = () => {
        try {
          const raw = new Intl.DateTimeFormat("en-u-ca-islamic", { year: "numeric" }).format(new Date());
          const digits = toLatinDigits(raw).replace(/\D/g, "");
          if (digits.length === 4) return digits;
        } catch (e) {
          /* ignore */
        }
        return String(Math.floor((new Date().getFullYear() - 622) * (33 / 32)));
      };
      const gregYear = String(new Date().getFullYear());
      const hijriYear = getHijriYear();

      const getSectionsInStage = (stage) => {
        const secs = [];
        approvedStudents.forEach((s) => {
          if (normalizeArabic(s.stage) === normalizeArabic(stage) && s.qualification) {
            if (!secs.some((x) => normalizeArabic(x) === normalizeArabic(s.qualification))) {
              secs.push(s.qualification);
            }
          }
        });
        const configured = this.getSectionsForStage(stage) || [];
        secs.sort((a, b) => {
          const ia = configured.findIndex((c) => normalizeArabic(c) === normalizeArabic(a));
          const ib = configured.findIndex((c) => normalizeArabic(c) === normalizeArabic(b));
          if (ia !== -1 && ib !== -1) return ia - ib;
          if (ia !== -1) return -1;
          if (ib !== -1) return 1;
          return a.localeCompare(b, "ar");
        });
        return secs;
      };

      const buildSheetsData = (stage, sectionFilter, period) => {
        const periodLabel = period === "final" ? "النهائي" : "نصف السنه";
        const stageExams = (data.exams || []).filter((e) => {
          const es = normalizeArabic(e.target_stage || e.targetStage || "");
          return es === normalizeArabic(stage) || es === normalizeArabic("الكل");
        });

        // جمع مواد هذه المرحلة من الامتحانات الفعلية (وترتيبها حسب الترتيب المعتمد في الكشف الرسمي)
        const subjectMap = new Map();
        stageExams.forEach((e) => {
          const subj = (e.subject || "").trim();
          const norm = normalizeArabic(subj);
          if (!norm || norm === normalizeArabic("غير محدد")) return;
          if (!subjectMap.has(norm)) subjectMap.set(norm, subj);
        });
        const subjects = Array.from(subjectMap.entries())
          .sort(([normA, nameA], [normB, nameB]) => {
            const ia = preferredSubjectOrder.indexOf(normA);
            const ib = preferredSubjectOrder.indexOf(normB);
            if (ia !== -1 && ib !== -1) return ia - ib;
            if (ia !== -1) return -1;
            if (ib !== -1) return 1;
            return nameA.localeCompare(nameB, "ar");
          })
          .map(([, name]) => name);

        const sections = sectionFilter ? [sectionFilter] : getSectionsInStage(stage);
        const sectionsToRender = sections.length > 0 ? sections : ["الكل"];

        const sheetsHtml = sectionsToRender
          .map((sec) => {
            const secStudents = approvedStudents
              .filter(
                (s) =>
                  normalizeArabic(s.stage) === normalizeArabic(stage) &&
                  (sec === "الكل" || normalizeArabic(s.qualification) === normalizeArabic(sec))
              )
              .sort((a, b) => (a.student_name || "").localeCompare(b.student_name || "", "ar"));

            const rowsHtml = secStudents
              .map((stud, idx) => {
                const studSubs = this.getStudentSubmissions(stud, data);
                const subByExam = new Map();
                studSubs.forEach((s) => {
                  const prev = subByExam.get(s.exam_id);
                  if (!prev || (Number(s.score) || 0) > (Number(prev.score) || 0)) {
                    subByExam.set(s.exam_id, s);
                  }
                });

                let failOrMissingCount = 0;
                const cellsHtml = subjects
                  .map((subj) => {
                    const normSubj = normalizeArabic(subj);
                    const matchingExams = stageExams.filter(
                      (e) =>
                        normalizeArabic(e.subject) === normSubj &&
                        (examTargetsStudent(e, stud.stage, stud.qualification) || subByExam.has(e.id))
                    );
                    // إذا وُجدت امتحانات بنوع الفترة المطلوبة نفضلها، وإلا نعتمد الامتحانات الموجودة للمادة (مثل quiz من 50)
                    const typedExams = matchingExams.filter((e) => examType(e) === period);
                    const candidateExams = typedExams.length > 0 ? typedExams : matchingExams;

                    let bestScore = null;
                    candidateExams.forEach((e) => {
                      const sub = subByExam.get(e.id);
                      if (!sub) return;
                      const maxPts = Number(data.maxScores[e.id]) || 50;
                      const raw = Number(sub.score) || 0;
                      const scaled = Math.abs(maxPts - 50) > 0.01 && maxPts > 0 ? round2((raw / maxPts) * 50) : round2(raw);
                      if (bestScore === null || scaled > bestScore) bestScore = scaled;
                    });

                    if (bestScore === null) {
                      failOrMissingCount++;
                      return `<td class="cell-score cell-red">؟</td>`;
                    }
                    const isFail = bestScore < 25;
                    if (isFail) failOrMissingCount++;
                    return `<td class="cell-score ${isFail ? "cell-red" : "cell-black"}">${formatScore(bestScore)}</td>`;
                  })
                  .join("");

                const nameRed = failOrMissingCount >= 3;
                const displayName = (stud.student_name || "").trim();
                return `
                  <tr>
                    <td class="cell-idx">.${idx + 1}</td>
                    <td class="cell-name ${nameRed ? "cell-red" : "cell-black"}">${escapeHtml(displayName)}</td>
                    ${cellsHtml}
                  </tr>
                `;
              })
              .join("");

            const subjectRow1 = subjects
              .map((subj) => `<th class="th-subject">${escapeHtml(subj)}</th>`)
              .join("");
            const subjectRow2 = subjects
              .map(() => `<th class="th-period">${escapeHtml(periodLabel)}</th>`)
              .join("");

            return `
              <div class="grade-sheet-page">
                <div class="sheet-top-title">
                  <span class="title-red">(درجة الامتحان من 50 )</span>
                  <span class="title-black">درجات ${escapeHtml(periodLabel)} &nbsp; ${escapeHtml(stage)} &nbsp; ( &nbsp; ${escapeHtml(sec)} &nbsp; ) &nbsp; ${escapeHtml(gregYear)} - ${escapeHtml(hijriYear)}</span>
                </div>
                <table class="official-sheet-table">
                  <thead>
                    <tr>
                      <th rowspan="2" class="th-idx">ت</th>
                      <th rowspan="2" class="th-name">الاســـــــــم</th>
                      ${subjectRow1}
                    </tr>
                    <tr>
                      ${subjectRow2}
                    </tr>
                  </thead>
                  <tbody>
                    ${rowsHtml || `<tr><td colspan="${2 + subjects.length}" style="padding:16px; text-align:center;">لا توجد طالبات في هذه الشعبة.</td></tr>`}
                  </tbody>
                </table>
              </div>
            `;
          })
          .join("");

        return { sheetsHtml, subjectsCount: subjects.length, sectionsCount: sectionsToRender.length };
      };

      const sheetStyles = `
        @page { size: A4 portrait; margin: 10mm; }
        .grade-sheet-page { background: #fff; color: #000; direction: rtl; padding: 6px 2px 18px; }
        .sheet-top-title {
          text-align: center;
          font-size: 16px;
          font-weight: 800;
          margin: 0 0 10px 0;
          line-height: 1.6;
          display: flex;
          justify-content: center;
          align-items: center;
          flex-wrap: wrap;
          gap: 14px;
        }
        .sheet-top-title .title-red { color: #b91c1c; }
        .sheet-top-title .title-black { color: #000; }
        .official-sheet-table {
          width: 100%;
          border-collapse: collapse;
          border: 1.5px solid #000;
          font-family: "Segoe UI", Tahoma, Arial, sans-serif;
          background: #fff;
        }
        .official-sheet-table thead { display: table-header-group; }
        .official-sheet-table tr { page-break-inside: avoid; break-inside: avoid; }
        .official-sheet-table th,
        .official-sheet-table td {
          border: 1px solid #000;
          text-align: center;
          vertical-align: middle;
        }
        .official-sheet-table thead th {
          background: #d9d9d9;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        .official-sheet-table .th-idx {
          width: 34px;
          font-size: 15px;
          font-weight: 800;
          color: #000;
          padding: 6px 4px;
        }
        .official-sheet-table .th-name {
          min-width: 175px;
          font-size: 16px;
          font-weight: 800;
          color: #000;
          padding: 6px 8px;
        }
        .official-sheet-table .th-subject {
          font-size: 15px;
          font-weight: 800;
          color: #b91c1c;
          padding: 6px 5px;
          white-space: nowrap;
        }
        .official-sheet-table .th-period {
          font-size: 12px;
          font-weight: 700;
          color: #000;
          padding: 3px 4px;
          white-space: nowrap;
        }
        .official-sheet-table .cell-idx {
          font-size: 13px;
          font-weight: 700;
          color: #000;
          padding: 5px 4px;
          direction: ltr;
        }
        .official-sheet-table .cell-name {
          text-align: right;
          font-size: 14px;
          font-weight: 700;
          padding: 5px 10px;
          white-space: nowrap;
        }
        .official-sheet-table .cell-score {
          font-size: 14px;
          font-weight: 800;
          padding: 5px 4px;
          white-space: nowrap;
        }
        .official-sheet-table .cell-red { color: #c0392b; }
        .official-sheet-table .cell-black { color: #000; }
      `;

      const existingModal = document.getElementById("exam-results-pdf-modal");
      if (existingModal) existingModal.remove();

      const modal = document.createElement("div");
      modal.id = "exam-results-pdf-modal";
      modal.className = "modal";
      modal.style.cssText =
        "position:fixed; inset:0; z-index:10050; background:rgba(15,23,42,0.75); display:flex; flex-direction:column; align-items:center; overflow-y:auto; padding:0.75rem;";

      modal.innerHTML = `
        <div class="no-print" style="width:100%; max-width:960px; display:flex; flex-wrap:wrap; gap:0.5rem; justify-content:space-between; align-items:center; background:#0f172a; color:#fff; padding:0.75rem 1rem; border-radius:12px 12px 0 0; position:sticky; top:0; z-index:3;">
          <div style="display:flex; gap:0.45rem; flex-wrap:wrap; align-items:center;">
            <select id="stage-pdf-stage-sel" style="padding:0.4rem 0.6rem; border-radius:6px; border:1px solid #475569; background:#1e293b; color:#fff; font-size:0.85rem; font-weight:700;">
              ${availableStages.map((st) => `<option value="${escapeHtml(st)}" ${st === selectedStage ? "selected" : ""}>${escapeHtml(st)}</option>`).join("")}
            </select>
            <select id="stage-pdf-sec-sel" style="padding:0.4rem 0.6rem; border-radius:6px; border:1px solid #475569; background:#1e293b; color:#fff; font-size:0.85rem; font-weight:700;"></select>
            <select id="stage-pdf-period-sel" style="padding:0.4rem 0.6rem; border-radius:6px; border:1px solid #475569; background:#1e293b; color:#fff; font-size:0.85rem; font-weight:700;">
              <option value="half" selected>نصف السنة</option>
              <option value="final">النهائي</option>
            </select>
          </div>
          <div style="display:flex; gap:0.45rem; flex-wrap:wrap;">
            <button type="button" id="stage-pdf-print-btn" class="btn-primary" style="padding:0.45rem 1rem; background:#059669; border-color:#059669; font-weight:700; font-size:0.85rem;">حفظ كـ PDF / طباعة</button>
            <button type="button" id="stage-pdf-download-btn" class="btn-secondary" style="padding:0.45rem 0.85rem; font-size:0.82rem;">تنزيل الكشف</button>
            <button type="button" id="stage-pdf-close-btn" class="btn-danger" style="padding:0.45rem 0.85rem; font-size:0.82rem;">إغلاق</button>
          </div>
        </div>
        <div id="exam-results-pdf-sheet" style="width:100%; max-width:960px; background:#fff; color:#000; padding:1rem; border-radius:0 0 12px 12px; direction:rtl; overflow-x:auto;">
          <style>${sheetStyles}</style>
          <div id="stage-pdf-sheets-body"></div>
        </div>
      `;

      document.body.appendChild(modal);
      document.body.classList.add("printing-modal");

      const stageSel = modal.querySelector("#stage-pdf-stage-sel");
      const secSel = modal.querySelector("#stage-pdf-sec-sel");
      const periodSel = modal.querySelector("#stage-pdf-period-sel");
      const bodyEl = modal.querySelector("#stage-pdf-sheets-body");

      let lastRenderedHtml = "";

      const populateSections = () => {
        const secs = getSectionsInStage(selectedStage);
        secSel.innerHTML =
          `<option value="">جميع الشعب (صفحة لكل شعبة)</option>` +
          secs.map((s) => `<option value="${escapeHtml(s)}" ${normalizeArabic(s) === normalizeArabic(selectedSection) ? "selected" : ""}>شعبة ${escapeHtml(s)}</option>`).join("");
        if (selectedSection && !secs.some((s) => normalizeArabic(s) === normalizeArabic(selectedSection))) {
          selectedSection = "";
          secSel.value = "";
        }
      };

      const renderSheets = () => {
        const { sheetsHtml } = buildSheetsData(selectedStage, selectedSection, selectedPeriod);
        lastRenderedHtml = sheetsHtml;
        bodyEl.innerHTML = sheetsHtml;
      };

      populateSections();
      renderSheets();

      stageSel.addEventListener("change", () => {
        selectedStage = stageSel.value;
        selectedSection = "";
        populateSections();
        renderSheets();
      });
      secSel.addEventListener("change", () => {
        selectedSection = secSel.value;
        renderSheets();
      });
      periodSel.addEventListener("change", () => {
        selectedPeriod = periodSel.value;
        renderSheets();
      });

      const closeModal = () => {
        document.body.classList.remove("printing-modal");
        modal.remove();
      };

      modal.querySelector("#stage-pdf-close-btn").addEventListener("click", closeModal);
      modal.addEventListener("click", (ev) => {
        if (ev.target === modal) closeModal();
      });
      modal.querySelector("#stage-pdf-print-btn").addEventListener("click", () => {
        window.print();
      });
      modal.querySelector("#stage-pdf-download-btn").addEventListener("click", () => {
        const fullHtml = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>كشف درجات ${escapeHtml(selectedStage)}</title><style>body{margin:0;padding:12px;background:#fff;font-family:"Segoe UI",Tahoma,Arial,sans-serif;} .grade-sheet-page + .grade-sheet-page{page-break-before:always;break-before:page;} ${sheetStyles}</style></head><body>${lastRenderedHtml}</body></html>`;
        const safeStage = selectedStage.replace(/[^\u0600-\u06FFa-zA-Z0-9_-]+/g, "_");
        const safeSec = selectedSection ? `_${selectedSection}` : "_جميع_الشعب";
        const blob = new Blob([fullHtml], { type: "text/html;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `درجات_${safeStage}${safeSec}.html`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    } catch (err) {
      this.hideLoading();
      this.showError("فشل إنشاء كشف درجات المرحلة: " + err.message);
    }
  }

  async exportExamResultsPDF(examId = null) {
    try {
      let exam, questions, rows, stageFilter = "", qualFilter = "";

      if (examId && (!this.currentExamViewData || this.currentExamViewData.exam?.id !== examId)) {
        this.showLoading();
        const [examRaw, questionsData, submissionsRaw] = await Promise.all([
          this.creatorController.examRepository.getExamById(examId),
          this.creatorController.examRepository.getAdminExamQuestions(examId),
          this.creatorController.submissionRepository.getSubmissionsByExam(examId),
          this.loadAcademicData().catch(() => null),
        ]);
        this.hideLoading();
        if (!examRaw) {
          this.showError("لم يتم العثور على الامتحان.");
          return;
        }
        exam = new window.Exam(examRaw);
        questions = (questionsData || []).map((q) => new window.Question(q));
        const submissions = (submissionsRaw || []).map((s) => new window.Submission(s));

        const students = (this.academicCache && this.academicCache.students) || [];
        const byId = new Map();
        const byPhone = new Map();
        const byNormPhone = new Map();
        const byNormName = new Map();
        students.forEach((s) => {
          if (s.id) byId.set(s.id, s);
          if (s.student_phone) {
            if (!byPhone.has(s.student_phone)) byPhone.set(s.student_phone, s);
            const np = normalizePhone(s.student_phone);
            if (np && !byNormPhone.has(np)) byNormPhone.set(np, s);
          }
          const nn = normalizeArabic(s.student_name || "");
          if (nn && !byNormName.has(nn)) byNormName.set(nn, s);
          const nf = normalizeArabic(`${s.student_name || ""} ${s.surname || ""}`);
          if (nf && !byNormName.has(nf)) byNormName.set(nf, s);
        });
        const findStudent = (sub) => {
          if (sub.studentId && byId.has(sub.studentId)) return byId.get(sub.studentId);
          const normSubName = normalizeArabic(sub.studentName || "");
          if (normSubName && byNormName.has(normSubName)) return byNormName.get(normSubName);
          if (sub.studentPhone) return byPhone.get(sub.studentPhone) || byNormPhone.get(normalizePhone(sub.studentPhone)) || null;
          return null;
        };
        rows = submissions.map((sub) => ({ sub, student: findStudent(sub) }));
        rows.sort((a, b) => {
          const stageA = a.student?.stage || "";
          const stageB = b.student?.stage || "";
          if (stageA !== stageB) return stageA.localeCompare(stageB, "ar");
          const qualA = a.student?.qualification || "";
          const qualB = b.student?.qualification || "";
          if (qualA !== qualB) return qualA.localeCompare(qualB, "ar");
          return (a.sub.studentName || "").localeCompare(b.sub.studentName || "", "ar");
        });
      } else if (this.currentFilteredResults) {
        ({ exam, questions, rows, stageFilter, qualFilter } = this.currentFilteredResults);
      } else {
        this.showError("لا توجد نتائج محمّلة للتصدير.");
        return;
      }

      if (!rows || rows.length === 0) {
        this.showError("لا توجد تسليمات لتصديرها كملف PDF.");
        return;
      }

      const totalPoints = Math.round((questions || []).reduce((sum, q) => sum + (Number(q.points) || 0), 0) * 100) / 100;
      const pcts = rows.map(({ sub }) => (totalPoints > 0 ? percentOf(sub.score, totalPoints) : null)).filter((p) => p !== null);
      const avgPct = pcts.length ? round2(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null;
      const passedCount = pcts.filter((p) => p >= 50).length;
      const printDate = new Date().toLocaleDateString("ar-EG", { year: "numeric", month: "long", day: "numeric" });
      const stageLabel = stageFilter || exam.target_stage || exam.targetStage || "جميع المراحل";
      const qualLabel = qualFilter ? `شعبة ${qualFilter}` : "جميع الشعب";
      const subjectLabel = exam.subject && exam.subject !== "غير محدد" ? exam.subject : "—";
      const logoUrl = new URL("./logo.png", window.location.href).href;

      const tableRowsHtml = rows
        .map(({ sub, student }, idx) => {
          const hawzaNum = student?.member_number ?? student?.hawza_number ?? "—";
          const where = student
            ? `${student.stage || "—"}${student.qualification ? " / شعبة " + student.qualification : ""}`
            : "—";
          const pct = totalPoints > 0 ? percentOf(sub.score, totalPoints) : null;
          const word = pct !== null ? gradeWord(pct) : "—";
          const isPass = pct === null || pct >= 50;
          const scoreColor = isPass ? "#065f46" : "#b91c1c";
          const fullName = student
            ? `${student.student_name || sub.studentName || ""} ${student.surname || ""}`.trim()
            : sub.studentName || "—";

          return `
            <tr>
              <td class="num">${idx + 1}</td>
              <td class="name">${escapeHtml(fullName)}</td>
              <td class="num">${escapeHtml(String(hawzaNum))}</td>
              <td>${escapeHtml(where)}</td>
              <td class="score" style="color:${scoreColor};">${formatScore(sub.score)} / ${formatScore(totalPoints)}</td>
              <td class="num">${pct !== null ? `${formatScore(pct)}%` : "—"}</td>
              <td style="font-weight:700; color:${scoreColor};">${escapeHtml(word)}</td>
            </tr>
          `;
        })
        .join("");

      const htmlDoc = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>نتائج امتحان - ${escapeHtml(exam.title || "")}</title>
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Segoe UI", Tahoma, Arial, sans-serif;
      color: #0f172a;
      margin: 0;
      padding: 0;
      direction: rtl;
      background: #fff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 3px solid #1b3d8c;
      padding-bottom: 10px;
      margin-bottom: 14px;
      gap: 12px;
    }
    .header-brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .header-brand img {
      width: 58px;
      height: 58px;
      object-fit: contain;
      border-radius: 50%;
      border: 2px solid #c5a04f;
    }
    .header-brand h1 {
      margin: 0;
      font-size: 18px;
      color: #1b3d8c;
    }
    .header-brand p {
      margin: 3px 0 0;
      font-size: 12px;
      color: #475569;
    }
    .header-meta {
      text-align: left;
      font-size: 12px;
      color: #334155;
      line-height: 1.7;
    }
    .summary-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 8px 12px;
      margin-bottom: 12px;
      font-size: 12px;
    }
    .summary-bar span {
      margin-left: 14px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    thead {
      display: table-header-group;
    }
    tr {
      page-break-inside: avoid;
      break-inside: avoid;
    }
    th {
      background: #1b3d8c;
      color: #fff;
      padding: 7px 6px;
      border: 1px solid #1b3d8c;
      font-weight: 700;
      text-align: center;
    }
    th.name { text-align: right; }
    td {
      padding: 6px;
      border: 1px solid #cbd5e1;
      text-align: center;
    }
    td.name {
      text-align: right;
      font-weight: 600;
    }
    td.score {
      font-weight: 800;
      direction: ltr;
      white-space: nowrap;
    }
    td.num {
      white-space: nowrap;
    }
    tbody tr:nth-child(even) {
      background: #f8fafc;
    }
    .footer {
      margin-top: 14px;
      text-align: center;
      font-size: 11px;
      color: #64748b;
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="header-brand">
      <img src="${escapeHtml(logoUrl)}" alt="شعار الحوزة" onerror="this.style.display='none'">
      <div>
        <h1>حوزة أم البنين النسوية الإلكترونية</h1>
        <p>كشف نتائج امتحان: <strong>${escapeHtml(exam.title || "")}</strong></p>
      </div>
    </div>
    <div class="header-meta">
      <div><strong>المادة:</strong> ${escapeHtml(subjectLabel)}</div>
      <div><strong>تاريخ التصدير:</strong> ${escapeHtml(printDate)}</div>
    </div>
  </div>
  <div class="summary-bar">
    <span><strong>المرحلة:</strong> ${escapeHtml(stageLabel)}</span>
    <span><strong>الشعبة:</strong> ${escapeHtml(qualLabel)}</span>
    <span><strong>عدد الممتحنات:</strong> ${rows.length}</span>
    <span><strong>الدرجة الكلية:</strong> ${formatScore(totalPoints)}</span>
    ${avgPct !== null ? `<span><strong>متوسط النسبة:</strong> ${formatScore(avgPct)}%</span>` : ""}
    ${pcts.length ? `<span><strong>الناجحات:</strong> ${passedCount} / ${pcts.length}</span>` : ""}
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:36px;">#</th>
        <th class="name">اسم الطالبة</th>
        <th style="width:76px;">الرقم الحوزوي</th>
        <th>المرحلة / الشعبة</th>
        <th style="width:88px;">الدرجة</th>
        <th style="width:66px;">النسبة</th>
        <th style="width:78px;">التقدير</th>
      </tr>
    </thead>
    <tbody>
      ${tableRowsHtml}
    </tbody>
  </table>
  <div class="footer">صادر من منصة حوزة أم البنين النسوية الإلكترونية</div>
</body>
</html>`;

      const existingModal = document.getElementById("exam-results-pdf-modal");
      if (existingModal) existingModal.remove();

      const modal = document.createElement("div");
      modal.id = "exam-results-pdf-modal";
      modal.className = "modal";
      modal.style.cssText =
        "position:fixed; inset:0; z-index:10050; background:rgba(15,23,42,0.72); display:flex; flex-direction:column; align-items:center; overflow-y:auto; padding:1rem;";
      modal.innerHTML = `
        <div class="no-print" style="width:100%; max-width:900px; display:flex; flex-wrap:wrap; gap:0.5rem; justify-content:space-between; align-items:center; background:#0f172a; color:#fff; padding:0.75rem 1rem; border-radius:12px 12px 0 0; position:sticky; top:0; z-index:2;">
          <div style="font-weight:700; font-size:0.95rem;">معاينة كشف النتائج (${rows.length} طالبة)</div>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
            <button type="button" id="exam-pdf-print-btn" class="btn-primary" style="padding:0.45rem 1rem; background:#059669; border-color:#059669; font-weight:700; font-size:0.88rem;">حفظ كـ PDF / طباعة</button>
            <button type="button" id="exam-pdf-download-btn" class="btn-secondary" style="padding:0.45rem 0.9rem; font-size:0.85rem;">تنزيل الكشف</button>
            <button type="button" id="exam-pdf-close-btn" class="btn-danger" style="padding:0.45rem 0.9rem; font-size:0.85rem;">إغلاق</button>
          </div>
        </div>
        <div id="exam-results-pdf-sheet" style="width:100%; max-width:900px; background:#fff; color:#0f172a; padding:1.25rem; border-radius:0 0 12px 12px; direction:rtl; overflow-x:auto;">
          <style>
            #exam-results-pdf-sheet .pdf-header { display:flex; align-items:center; justify-content:space-between; border-bottom:3px solid #1b3d8c; padding-bottom:10px; margin-bottom:14px; gap:12px; flex-wrap:wrap; }
            #exam-results-pdf-sheet .pdf-brand { display:flex; align-items:center; gap:12px; }
            #exam-results-pdf-sheet .pdf-brand img { width:54px; height:54px; object-fit:contain; border-radius:50%; border:2px solid #c5a04f; }
            #exam-results-pdf-sheet .pdf-brand h1 { margin:0; font-size:18px; color:#1b3d8c; }
            #exam-results-pdf-sheet .pdf-brand p { margin:3px 0 0; font-size:12px; color:#475569; }
            #exam-results-pdf-sheet .pdf-meta { font-size:12px; color:#334155; line-height:1.7; }
            #exam-results-pdf-sheet .pdf-summary { display:flex; flex-wrap:wrap; gap:10px 16px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:8px; padding:8px 12px; margin-bottom:12px; font-size:12px; }
            #exam-results-pdf-sheet table { width:100%; border-collapse:collapse; font-size:12px; color:#0f172a; }
            #exam-results-pdf-sheet thead { display:table-header-group; }
            #exam-results-pdf-sheet tr { page-break-inside:avoid; break-inside:avoid; }
            #exam-results-pdf-sheet th { background:#1b3d8c; color:#fff; padding:7px 6px; border:1px solid #1b3d8c; font-weight:700; text-align:center; }
            #exam-results-pdf-sheet th.name { text-align:right; }
            #exam-results-pdf-sheet td { padding:6px; border:1px solid #cbd5e1; text-align:center; }
            #exam-results-pdf-sheet td.name { text-align:right; font-weight:600; }
            #exam-results-pdf-sheet td.score { font-weight:800; direction:ltr; white-space:nowrap; }
            #exam-results-pdf-sheet td.num { white-space:nowrap; }
            #exam-results-pdf-sheet tbody tr:nth-child(even) { background:#f8fafc; }
            #exam-results-pdf-sheet .pdf-footer { margin-top:14px; text-align:center; font-size:11px; color:#64748b; }
          </style>
          <div class="pdf-header">
            <div class="pdf-brand">
              <img src="${escapeHtml(logoUrl)}" alt="شعار الحوزة" onerror="this.style.display='none'">
              <div>
                <h1>حوزة أم البنين النسوية الإلكترونية</h1>
                <p>كشف نتائج امتحان: <strong>${escapeHtml(exam.title || "")}</strong></p>
              </div>
            </div>
            <div class="pdf-meta">
              <div><strong>المادة:</strong> ${escapeHtml(subjectLabel)}</div>
              <div><strong>تاريخ التصدير:</strong> ${escapeHtml(printDate)}</div>
            </div>
          </div>
          <div class="pdf-summary">
            <span><strong>المرحلة:</strong> ${escapeHtml(stageLabel)}</span>
            <span><strong>الشعبة:</strong> ${escapeHtml(qualLabel)}</span>
            <span><strong>عدد الممتحنات:</strong> ${rows.length}</span>
            <span><strong>الدرجة الكلية:</strong> ${formatScore(totalPoints)}</span>
            ${avgPct !== null ? `<span><strong>متوسط النسبة:</strong> ${formatScore(avgPct)}%</span>` : ""}
            ${pcts.length ? `<span><strong>الناجحات:</strong> ${passedCount} / ${pcts.length}</span>` : ""}
          </div>
          <table>
            <thead>
              <tr>
                <th style="width:36px;">#</th>
                <th class="name">اسم الطالبة</th>
                <th style="width:76px;">الرقم الحوزوي</th>
                <th>المرحلة / الشعبة</th>
                <th style="width:88px;">الدرجة</th>
                <th style="width:66px;">النسبة</th>
                <th style="width:78px;">التقدير</th>
              </tr>
            </thead>
            <tbody>
              ${tableRowsHtml}
            </tbody>
          </table>
          <div class="pdf-footer">صادر من منصة حوزة أم البنين النسوية الإلكترونية</div>
        </div>
      `;

      document.body.appendChild(modal);
      document.body.classList.add("printing-modal");

      const closeModal = () => {
        document.body.classList.remove("printing-modal");
        modal.remove();
      };

      modal.querySelector("#exam-pdf-close-btn").addEventListener("click", closeModal);
      modal.addEventListener("click", (ev) => {
        if (ev.target === modal) closeModal();
      });
      modal.querySelector("#exam-pdf-print-btn").addEventListener("click", () => {
        window.print();
      });
      modal.querySelector("#exam-pdf-download-btn").addEventListener("click", () => {
        const safeName = (exam.title || "exam-results").replace(/[^\u0600-\u06FFa-zA-Z0-9_-]+/g, "_");
        const blob = new Blob([htmlDoc], { type: "text/html;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `نتائج_${safeName}.html`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    } catch (err) {
      this.hideLoading();
      this.showError("فشل تصدير ملف PDF للنتائج: " + err.message);
    }
  }

  async resetStudentExamSession(examId, studentNumber, studentName) {
    if (!studentNumber) {
      this.showError("لا يوجد رقم طالبة لإعادة فتح الامتحان.");
      return;
    }
    if (!window.confirm(`هل تريد إعادة فتح الامتحان للطالبة "${studentName || studentNumber}"؟`)) return;
    try {
      this.showLoading();
      const supabase = window.getSupabaseClient();
      if (!supabase) throw new Error("تعذر الاتصال بقاعدة البيانات.");
      const { data, error } = await supabase.rpc("rpc_reset_exam_session", {
        p_exam_id: examId,
        p_student_number: String(studentNumber).trim(),
      });
      if (error) throw error;
      this.showSuccess(`تمت إعادة فتح الامتحان للطالبة (تم مسح ${data?.deleted ?? 0} جلسة).`);
      if (this.currentExamViewData && this.currentExamViewData.exam?.id === examId) {
        await this.renderFilteredExamResults();
      }
    } catch (err) {
      this.showError("فشل إعادة فتح الامتحان: " + err.message);
    } finally {
      this.hideLoading();
    }
  }

  async redoStudentExam(examId, submissionId, studentNumber, studentName) {
    const label = studentName || studentNumber || "الطالبة";
    if (
      !window.confirm(
        `هل تريد السماح لـ "${label}" بإعادة الامتحان؟\nسيتم حذف تسليمها السابق ودرجتها وجلسة دخولها بشكل نهائي لتتمكن من الدخول مجدداً.`
      )
    ) {
      return;
    }
    try {
      this.showLoading();
      const supabase = window.getSupabaseClient();
      if (!supabase) throw new Error("تعذر الاتصال بقاعدة البيانات.");
      const { data, error } = await supabase.rpc("rpc_admin_redo_exam_for_student", {
        p_exam_id: examId,
        p_submission_id: submissionId || null,
        p_student_number: studentNumber ? String(studentNumber).trim() : null,
      });
      if (error) {
        if (window.isMissingRpcError && window.isMissingRpcError(error)) {
          throw new Error("يرجى تشغيل ملف supabase_exam_admin_tools.sql في Supabase أولاً لتفعيل إعادة الامتحان لطالبة.");
        }
        throw error;
      }
      this.showSuccess(
        `تمت إعادة الامتحان للطالبة "${label}" (حُذف ${data?.deleted_submissions ?? 0} تسليم و${data?.deleted_sessions ?? 0} جلسة).`
      );
      await this.creatorController.loadExamResults(examId);
    } catch (err) {
      this.showError("فشل إعادة الامتحان للطالبة: " + err.message);
    } finally {
      this.hideLoading();
    }
  }

  async openEditExamModal(examId) {
    try {
      this.showLoading();
      const supabase = window.getSupabaseClient();
      if (!supabase) throw new Error("تعذر الاتصال بقاعدة البيانات.");

      const { data: exam, error: examErr } = await supabase
        .from("exams")
        .select("*")
        .eq("id", examId)
        .single();
      if (examErr || !exam) throw new Error("تعذر جلب بيانات الامتحان.");

      const { data: questions, error: qErr } = await supabase
        .from("questions")
        .select("*")
        .eq("exam_id", examId)
        .order("created_at", { ascending: true });
      if (qErr) throw new Error("تعذر جلب أسئلة الامتحان: " + qErr.message);

      this.hideLoading();

      const toLocalDatetimeInput = (iso) => {
        if (!iso) return "";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return "";
        const pad = (n) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      };

      const existingModal = document.getElementById("edit-exam-modal");
      if (existingModal) existingModal.remove();

      const modal = document.createElement("div");
      modal.id = "edit-exam-modal";
      modal.className = "modal-overlay";
      modal.style.cssText =
        "position: fixed; inset: 0; background: rgba(0,0,0,0.6); z-index: 9999; display: flex; align-items: center; justify-content: center; padding: 1rem;";

      const qBlocks = (questions || [])
        .map((q, qIdx) => {
          const rawOpts = Array.isArray(q.options) ? q.options : [];
          const optsHtml = rawOpts
            .map((opt, oIdx) => {
              const text = typeof opt === "string" ? opt : opt?.text || "";
              const isCorrect =
                typeof opt === "object" && opt !== null
                  ? opt.isCorrect === true || opt.isCorrect === "true"
                  : Number(q.correct_option_index) === oIdx;
              return `
                <div class="edit-opt-row" style="display:flex; align-items:center; gap:0.5rem; margin-bottom:0.4rem;">
                  <input type="checkbox" class="edit-q-correct" value="${oIdx}" ${isCorrect ? "checked" : ""} title="إجابة صحيحة" />
                  <input type="text" class="edit-q-opt-text form-control" value="${escapeHtml(text)}" placeholder="نص الخيار ${oIdx + 1}" style="flex:1; padding:0.4rem;" />
                  <button type="button" class="btn-danger edit-remove-opt" style="padding:0.25rem 0.5rem; font-size:0.75rem;" title="حذف الخيار">✕</button>
                </div>`;
            })
            .join("");

          return `
            <div class="edit-q-card form-card" data-q-id="${escapeHtml(q.id)}" style="margin-bottom:1rem; padding:0.9rem; border:1px solid var(--border-color); border-radius:8px;">
              <div style="display:flex; gap:0.5rem; align-items:center; margin-bottom:0.6rem; flex-wrap:wrap;">
                <strong style="color:var(--primary-color);">س${qIdx + 1}:</strong>
                <input type="text" class="edit-q-text form-control" value="${escapeHtml(q.question_text || "")}" style="flex:1; min-width:200px; padding:0.4rem;" />
                <label style="font-size:0.85rem; display:flex; align-items:center; gap:0.25rem;">
                  الدرجة:
                  <input type="number" step="0.25" min="0.25" class="edit-q-points form-control" value="${escapeHtml(String(q.points ?? 1))}" style="width:75px; padding:0.35rem;" />
                </label>
              </div>
              <div class="edit-opts-list">${optsHtml}</div>
              <button type="button" class="btn-secondary edit-add-opt" style="font-size:0.8rem; padding:0.25rem 0.6rem; margin-top:0.25rem;">+ إضافة خيار</button>
            </div>`;
        })
        .join("");

      modal.innerHTML = `
        <div class="form-card" style="width:100%; max-width:780px; max-height:90vh; overflow-y:auto; padding:1.25rem; background:var(--card-bg, #fff); border-radius:12px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem;">
            <h3 style="margin:0;">تعديل الامتحان</h3>
            <button type="button" id="edit-exam-close" class="btn-secondary" style="padding:0.3rem 0.7rem;">إغلاق</button>
          </div>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.75rem; margin-bottom:1rem;">
            <div>
              <label style="font-size:0.85rem; font-weight:600;">عنوان الامتحان</label>
              <input type="text" id="edit-exam-title" class="form-control" value="${escapeHtml(exam.title || "")}" style="width:100%; padding:0.45rem;" />
            </div>
            <div>
              <label style="font-size:0.85rem; font-weight:600;">المرحلة المستهدفة</label>
              <input type="text" id="edit-exam-stage" class="form-control" value="${escapeHtml(exam.target_stage || "")}" style="width:100%; padding:0.45rem;" />
            </div>
            <div>
              <label style="font-size:0.85rem; font-weight:600;">وقت البدء</label>
              <input type="datetime-local" id="edit-exam-start" class="form-control" value="${escapeHtml(toLocalDatetimeInput(exam.start_time))}" style="width:100%; padding:0.45rem;" />
            </div>
            <div>
              <label style="font-size:0.85rem; font-weight:600;">وقت الانتهاء</label>
              <input type="datetime-local" id="edit-exam-end" class="form-control" value="${escapeHtml(toLocalDatetimeInput(exam.end_time))}" style="width:100%; padding:0.45rem;" />
            </div>
          </div>

          <label style="display:flex; align-items:center; gap:0.5rem; margin-bottom:1rem; font-size:0.9rem;">
            <input type="checkbox" id="edit-exam-shuffle" ${exam.shuffle_order !== false ? "checked" : ""} />
            ترتيب عشوائي للأسئلة والخيارات
          </label>

          <hr style="margin:1rem 0; border-color:var(--border-color);" />
          <h4 style="margin:0 0 0.75rem;">الأسئلة والإجابات الصحيحة (${(questions || []).length})</h4>
          <div id="edit-exam-questions-list">${qBlocks}</div>

          <label style="display:flex; align-items:center; gap:0.5rem; margin:1rem 0; padding:0.6rem; background:var(--bg-hover, #f8fafc); border-radius:8px; font-size:0.9rem;">
            <input type="checkbox" id="edit-exam-regrade" checked />
            إعادة تصحيح جميع التسليمات الحالية تلقائياً بعد الحفظ
          </label>

          <div style="display:flex; gap:0.5rem; justify-content:flex-end;">
            <button type="button" id="edit-exam-cancel" class="btn-secondary">إلغاء</button>
            <button type="button" id="edit-exam-save" class="btn-primary">حفظ التعديلات</button>
          </div>
        </div>
      `;

      document.body.appendChild(modal);

      const close = () => modal.remove();
      modal.querySelector("#edit-exam-close").addEventListener("click", close);
      modal.querySelector("#edit-exam-cancel").addEventListener("click", close);
      modal.addEventListener("click", (e) => {
        if (e.target === modal) close();
      });

      const reindexOpts = (card) => {
        card.querySelectorAll(".edit-opt-row").forEach((row, idx) => {
          const cb = row.querySelector(".edit-q-correct");
          if (cb) cb.value = String(idx);
        });
      };

      modal.querySelectorAll(".edit-q-card").forEach((card) => {
        const optsList = card.querySelector(".edit-opts-list");
        optsList.addEventListener("click", (e) => {
          if (e.target.classList.contains("edit-remove-opt")) {
            if (optsList.querySelectorAll(".edit-opt-row").length <= 2) {
              this.showError("يجب إبقاء خيارين على الأقل لكل سؤال.");
              return;
            }
            e.target.closest(".edit-opt-row").remove();
            reindexOpts(card);
          }
        });
        card.querySelector(".edit-add-opt").addEventListener("click", () => {
          const idx = optsList.querySelectorAll(".edit-opt-row").length;
          const row = document.createElement("div");
          row.className = "edit-opt-row";
          row.style.cssText = "display:flex; align-items:center; gap:0.5rem; margin-bottom:0.4rem;";
          row.innerHTML = `
            <input type="checkbox" class="edit-q-correct" value="${idx}" title="إجابة صحيحة" />
            <input type="text" class="edit-q-opt-text form-control" value="" placeholder="نص الخيار ${idx + 1}" style="flex:1; padding:0.4rem;" />
            <button type="button" class="btn-danger edit-remove-opt" style="padding:0.25rem 0.5rem; font-size:0.75rem;" title="حذف الخيار">✕</button>
          `;
          optsList.appendChild(row);
        });
      });

      modal.querySelector("#edit-exam-save").addEventListener("click", async () => {
        const newTitle = modal.querySelector("#edit-exam-title").value.trim();
        const newStage = modal.querySelector("#edit-exam-stage").value.trim();
        const startVal = modal.querySelector("#edit-exam-start").value;
        const endVal = modal.querySelector("#edit-exam-end").value;
        const newShuffle = modal.querySelector("#edit-exam-shuffle").checked;
        const doRegrade = modal.querySelector("#edit-exam-regrade").checked;

        if (!newTitle) {
          this.showError("عنوان الامتحان مطلوب.");
          return;
        }
        const newStartDate = startVal ? new Date(startVal) : null;
        const newEndDate = endVal ? new Date(endVal) : null;
        if (newStartDate && newEndDate && newEndDate <= newStartDate) {
          this.showError("وقت الانتهاء يجب أن يكون بعد وقت البدء.");
          return;
        }

        const updates = [];
        let validationError = null;
        modal.querySelectorAll(".edit-q-card").forEach((card, qIdx) => {
          if (validationError) return;
          const qId = card.dataset.qId;
          const qText = card.querySelector(".edit-q-text").value.trim();
          const points = Math.round((parseFloat(toLatinDigits(card.querySelector(".edit-q-points").value)) || 0) * 100) / 100;
          if (!qText) {
            validationError = `نص السؤال رقم ${qIdx + 1} مطلوب.`;
            return;
          }
          if (!(points > 0)) {
            validationError = `درجة السؤال رقم ${qIdx + 1} يجب أن تكون أكبر من صفر.`;
            return;
          }
          const rows = Array.from(card.querySelectorAll(".edit-opt-row"));
          const correctIndices = [];
          rows.forEach((row, oIdx) => {
            if (row.querySelector(".edit-q-correct")?.checked) correctIndices.push(oIdx);
          });
          if (correctIndices.length === 0) {
            validationError = `السؤال رقم ${qIdx + 1} يجب أن يحتوي على إجابة صحيحة واحدة على الأقل.`;
            return;
          }
          const scorePerOption = Math.round((points / correctIndices.length) * 10000) / 10000;
          const stamp = Date.now();
          const options = rows.map((row, oIdx) => ({
            id: `opt_${stamp}_${qIdx}_${oIdx}`,
            text: row.querySelector(".edit-q-opt-text").value.trim(),
            isCorrect: correctIndices.includes(oIdx),
            score: correctIndices.includes(oIdx) ? scorePerOption : 0,
          }));
          updates.push({
            id: qId,
            question_text: qText,
            points,
            options,
            correct_option_index: correctIndices[0],
          });
        });

        if (validationError) {
          this.showError(validationError);
          return;
        }

        try {
          this.showLoading();
          const examPatch = {
            title: newTitle,
            target_stage: newStage || exam.target_stage,
            shuffle_order: newShuffle,
          };
          if (newStartDate) examPatch.start_time = newStartDate.toISOString();
          if (newEndDate) examPatch.end_time = newEndDate.toISOString();

          const { error: upExamErr } = await supabase
            .from("exams")
            .update(examPatch)
            .eq("id", examId);
          if (upExamErr) throw upExamErr;

          for (const qUp of updates) {
            const { error: upQErr } = await supabase
              .from("questions")
              .update({
                question_text: qUp.question_text,
                points: qUp.points,
                options: qUp.options,
                correct_option_index: qUp.correct_option_index,
              })
              .eq("id", qUp.id)
              .eq("exam_id", examId);
            if (upQErr) throw upQErr;
          }

          let regradeNote = "";
          if (doRegrade) {
            const { data: rgData, error: rgErr } = await supabase.rpc("rpc_regrade_exam", {
              p_exam_id: examId,
            });
            if (rgErr) {
              if (window.isMissingRpcError && window.isMissingRpcError(rgErr)) {
                regradeNote = " (لم تتم إعادة التصحيح: شغّل supabase_exam_admin_tools.sql أولاً)";
              } else {
                throw rgErr;
              }
            } else {
              regradeNote = ` (تمت إعادة تصحيح ${rgData?.regraded ?? 0} تسليم)`;
            }
          }

          close();
          this.showSuccess(`تم حفظ تعديلات الامتحان بنجاح${regradeNote}.`);
          await this.creatorController.loadMyExams();
        } catch (err) {
          this.showError("فشل حفظ تعديلات الامتحان: " + err.message);
        } finally {
          this.hideLoading();
        }
      });
    } catch (err) {
      this.hideLoading();
      this.showError(err.message);
    }
  }

  toggleCreatorCustomSubject(val) {
    const el = document.getElementById("creator-custom-subject-group");
    if (el) el.style.display = val === "custom" ? "block" : "none";
  }

  closeExamDetailsModal() {
    document.getElementById("student-exam-details-modal").classList.remove("active");
  }

  // ورقة الإجابة التفصيلية للمشرف
  async openExamDetails(examId, studentPhone, studentName) {
    this.showLoading();
    try {
      const repo = this.creatorController.examRepository;
      const subRepo = this.creatorController.submissionRepository;

      const exam = await repo.getExamById(examId);
      const questions = (await repo.getAdminExamQuestions(examId)).map((q) => new window.Question(q));
      const submissions = await subRepo.getSubmissionsByExam(examId);

      const phone = (studentPhone || "").trim();
      const normName = normalizeArabic(studentName || "");
      const sub =
        (phone && normName
          ? submissions.find((s) => (s.student_phone || "").trim() === phone && normalizeArabic(s.student_name || "") === normName)
          : null) ||
        (normName ? submissions.find((s) => normalizeArabic(s.student_name || "") === normName) : null) ||
        (phone ? submissions.find((s) => (s.student_phone || "").trim() === phone) : null);

      this.hideLoading();

      if (!exam || !sub) {
        this.showError("عذراً، لم يتم العثور على ورقة الإجابة التفصيلية.");
        return;
      }

      document.getElementById("details-student-name").textContent = sub.student_name || studentName;
      document.getElementById("details-student-phone").textContent = sub.student_phone || "غير متوفر";
      document.getElementById("details-exam-title").textContent = exam.title;

      const totalPoints = Math.round(questions.reduce((sum, q) => sum + (Number(q.points) || 0), 0) * 100) / 100;
      const scorePercent = totalPoints > 0 ? Math.round((Number(sub.score) / totalPoints) * 100) : 0;
      document.getElementById("details-score-badge").innerHTML =
        `<span style="color:var(--primary-color);">${formatScore(sub.score)} / ${formatScore(totalPoints)}</span> (${scorePercent}%)`;

      const container = document.getElementById("details-questions-container");
      container.innerHTML = "";
      const answers = sub.answers || {};

      questions.forEach((q, qIdx) => {
        const selected = selectedIndices(answers[q.id]);
        const correct = correctIndices(q);
        const earned = gradeAnswer(q, answers[q.id]);
        const full = earned >= (Number(q.points) || 1) - 0.001;
        const stateColor = full ? "#2e7d32" : earned > 0 ? "#b45309" : "#c62828";

        const card = document.createElement("div");
        card.className = "review-q-card";
        card.style.borderRight = `4px solid ${full ? "#4caf50" : earned > 0 ? "#f59e0b" : "#f44336"}`;

        card.innerHTML = `
            <div style="font-weight:600; margin-bottom:0.75rem;">
              <span style="color:${stateColor}">السؤال ${qIdx + 1}: </span> ${escapeHtml(q.questionText)}
              <span style="font-size:0.8rem; color:${stateColor};">(${formatScore(earned)} / ${formatScore(q.points)})</span>
              ${selected.length === 0 ? `<span class="badge danger" style="font-size:10px;">بدون إجابة</span>` : ""}
            </div>
            <div style="display:flex; flex-direction:column; gap:0.5rem;">
              ${q.options
                .map((opt, oIdx) => {
                  let borderStyle = "1px solid var(--border-color)";
                  let bgColor = "transparent";
                  let badge = "";
                  const isSelected = selected.includes(oIdx);
                  const isModel = correct.includes(oIdx);

                  if (isModel) {
                    borderStyle = "2px dashed #4caf50";
                    badge = ` <span style="font-size:11px; font-weight:700; color:#2e7d32; margin-inline-start:auto;">✅ إجابة نموذجية</span>`;
                  }
                  if (isSelected) {
                    if (isModel) {
                      bgColor = "#e8f5e9";
                      borderStyle = "1px solid #4caf50";
                      badge += ` <span class="badge success" style="font-size:9px; margin-inline-start:0.5rem;">إجابتها ✅</span>`;
                    } else {
                      bgColor = "#ffebee";
                      borderStyle = "1px solid #f44336";
                      badge += ` <span class="badge danger" style="font-size:9px; margin-inline-start:0.5rem;">إجابتها ❌</span>`;
                    }
                  }

                  return `
                  <div class="review-option-row" style="background:${bgColor}; border:${borderStyle}; font-weight:${isSelected ? "600" : "normal"};">
                    <span style="width:20px; height:20px; border-radius:50%; border:1px solid var(--text-muted); display:flex; align-items:center; justify-content:center; font-size:11px; background:${isSelected ? "var(--primary-color)" : "#fff"}; color:${isSelected ? "#fff" : "#111"};">
                      ${String.fromCharCode(65 + oIdx)}
                    </span>
                    <span>${escapeHtml(optionText(opt))}</span>
                    ${badge}
                  </div>
                `;
                })
                .join("")}
            </div>
          `;
        container.appendChild(card);
      });

      const detailsSearch = document.getElementById("details-questions-search");
      if (detailsSearch) detailsSearch.value = "";
      this.filterExamDetailsQuestions();

      document.getElementById("student-exam-details-modal").classList.add("active");
    } catch (e) {
      this.hideLoading();
      if (e && e.code === "ADMIN_SESSION_EXPIRED") {
        this.currentUserId = null;
        this.onUnauthenticated();
      }
      this.showError("فشل فتح تفاصيل ورقة الإجابة: " + e.message);
    }
  }

  // ===================== السجل التراكمي =====================

  async renderStudentsCumulativeRegistry() {
    const container = document.getElementById("students-cumulative-registry-container");
    this.showLoading();

    try {
      const data = await this.loadAcademicData();
      const approvedStudents = data.students.filter((s) => isStudentApproved(s));
      this.populateStageSectionFilters("registry-stage-filter", "registry-qual-filter");

      if (approvedStudents.length === 0) {
        this.currentRegistry = {};
        container.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">لا يوجد طلاب معتمدين بعد.</p>`;
        return;
      }

      const registry = {};
      const examsById = new Map(data.exams.map((e) => [e.id, e]));

      approvedStudents.forEach((stud) => {
        const subs = this.getStudentSubmissions(stud, data);
        const submittedIds = new Set(subs.map((s) => s.exam_id));
        const history = [];

        subs.forEach((sub) => {
          const exam = examsById.get(sub.exam_id);
          const max = data.maxScores[sub.exam_id];
          history.push({
            examId: sub.exam_id,
            examTitle: exam ? exam.title : sub.examTitle || "امتحان محذوف",
            subject: exam ? exam.subject || "غير محدد" : sub.subject || "غير محدد",
            testType: exam ? examType(exam) : "quiz",
            score: Number(sub.score) || 0,
            max: max || null,
            pct: percentOf(sub.score, max),
            status: "present",
            submittedAt: sub.submitted_at,
          });
        });

        // الغياب: امتحانات منتهية موجهة للطالبة ولم تسلمها (الدور الثاني اختياري حسب الأهلية فلا يُحسب غياباً)
        data.exams.forEach((exam) => {
          if (submittedIds.has(exam.id) || examType(exam) === "second_session") return;
          if (!exam.isEnded() || !examTargetsStudent(exam, stud.stage, stud.qualification)) return;
          history.push({
            examId: exam.id,
            examTitle: exam.title,
            subject: exam.subject || "غير محدد",
            testType: examType(exam),
            score: 0,
            max: data.maxScores[exam.id] || null,
            pct: 0,
            status: "absent",
            submittedAt: null,
          });
        });

        history.sort((a, b) => new Date(b.submittedAt || 0) - new Date(a.submittedAt || 0));

        const regKey = stud.id || stud.student_phone;
        registry[regKey] = {
          id: stud.id,
          lookupKey: regKey,
          raw: stud,
          name: stud.student_name,
          surname: stud.surname || "",
          phone: stud.student_phone,
          hawza_number: stud.member_number || stud.hawza_number || "غير محدد",
          member_number: stud.member_number ?? null,
          city: stud.province || stud.city || "—",
          qualification: stud.qualification || "",
          birthdate: stud.birthdate || "—",
          telegram: stud.telegram_user || "—",
          stage: stud.stage || "",
          social_status: stud.social_status || "—",
          study_type: stud.study_type || "—",
          is_student: stud.is_student || "—",
          submissions: history,
          results: this.studentResults(stud),
        };
      });

      this.currentRegistry = registry;
      this._registryRenderLimit = 80;
      this.filterRegistry();
    } catch (e) {
      this.showError("حدث خطأ أثناء تحميل السجل التراكمي: " + e.message);
    } finally {
      this.hideLoading();
    }
  }

  renderFilteredRegistry(students, limit = null) {
    const container = document.getElementById("students-cumulative-registry-container");
    if (!container) return;

    this._lastFilteredRegistryStudents = students;

    if (students.length === 0) {
      container.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">لا توجد بيانات مطابقة.</p>`;
      return;
    }

    const effectiveLimit = limit || this._registryRenderLimit || 80;
    const visible = students.slice(0, effectiveLimit);
    const remaining = students.length - visible.length;

    const cardsHtml = visible
      .map((student) => {
        const subs = student.submissions;
        const r = student.results;
        const avatarColor = subs.length > 0 ? "var(--primary-color)" : "var(--text-muted)";
        const passed = r && r.overall === "pass";
        const scoreClass = passed ? "compact-stat-pass" : "compact-stat-fail";
        const scoreIcon = passed ? "✅" : r && r.overall === "pending" ? "⏳" : "";
        const scoreText = r
          ? `${OVERALL_LABELS[r.overall]}${r.average !== null ? ` ${formatScore(r.average)}` : ""}`
          : "—";

        const stageLabel = student.stage || "المرحلة غير محددة";
        const qualLabel = student.qualification ? `شعبة ${student.qualification}` : "";
        const hawzaPill =
          student.hawza_number && student.hawza_number !== "غير محدد"
            ? `<span class="compact-pill compact-pill-gold">#${escapeHtml(student.hawza_number)}</span>`
            : "";
        const telegramPill =
          student.telegram && student.telegram !== "—"
            ? `<span class="compact-pill" title="تليجرام"> ${escapeHtml(student.telegram)}</span>`
            : "";
        const lookupKey = student.lookupKey || student.id || student.phone;

        return `
          <div class="compact-student-card" style="border-right: 4px solid ${avatarColor};">
            <div class="compact-card-header">
              <div class="compact-card-user">
                <div class="compact-avatar" style="background:${avatarColor};">
                  ${escapeHtml((student.name || "?").charAt(0))}
                </div>
                <div class="compact-card-name-group">
                  <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
                    <span class="compact-card-name"> ${escapeHtml(student.name)}${student.surname ? ` ${escapeHtml(student.surname)}` : ""}</span>
                    ${hawzaPill}
                  </div>
                  <div class="compact-pills-row" style="margin-top:2px;">
                    <span class="compact-pill"> ${escapeHtml(stageLabel)}</span>
                    ${qualLabel ? `<span class="compact-pill"> ${escapeHtml(qualLabel)}</span>` : ""}
                  </div>
                </div>
              </div>

              <div class="compact-stats-row">
                <span class="compact-stat-chip compact-stat-neutral" title="عدد الامتحانات">
                   ${subs.length}
                </span>
                <span class="compact-stat-chip ${scoreClass}" title="نتيجة المرحلة الحالية (معدل المواد من 100)">
                  ${scoreIcon} ${escapeHtml(scoreText)}
                </span>
              </div>
            </div>

            <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:0.4rem; font-size:0.75rem; color:var(--text-muted); padding:0 2px;">
              <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
                <span> <a href="tel:${escapeHtml(student.phone)}" style="color:inherit; text-decoration:none; font-weight:600;">${escapeHtml(student.phone)}</a></span>
                ${telegramPill}
              </div>
              ${r && r.requiredCount ? `<span style="font-size:0.7rem; color:var(--text-muted); font-weight:600;">المواد المجتازة: ${r.passed}/${r.requiredCount}</span>` : ""}
            </div>

            <div class="compact-card-actions">
              <button onclick="window.app.openStudentProfile(${jsArg(lookupKey)})" class="btn-primary compact-action-btn">
                 الملف
              </button>
              <button onclick="window.app.showStudentAttendance(${jsArg(student.id)}, ${jsArg(student.name)}, ${jsArg(student.phone)})" class="btn-secondary compact-action-btn">
                 الحضور
              </button>
              <button onclick="window.app.openCertificateModal(${jsArg(lookupKey)})" class="btn-primary compact-action-btn" style="background: linear-gradient(135deg, #d97706, #b45309); border: none; font-weight: 700;">
                 الشهادة
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    const pagerHtml =
      remaining > 0
        ? `
          <div style="display:flex; justify-content:center; align-items:center; gap:0.6rem; flex-wrap:wrap; padding: 0.75rem 0;">
            <span class="text-muted" style="font-size:0.82rem;">عرض ${visible.length} من أصل ${students.length} طالبة</span>
            <button type="button" id="btn-registry-load-more" class="btn-secondary" style="padding:0.4rem 1rem; font-size:0.85rem;">عرض المزيد (+100)</button>
            <button type="button" id="btn-registry-show-all" class="btn-secondary" style="padding:0.4rem 1rem; font-size:0.85rem;">عرض الكل (${students.length})</button>
          </div>
        `
        : `<div class="text-muted text-center" style="font-size:0.8rem; padding-top:0.25rem;">إجمالي النتائج: ${students.length} طالبة</div>`;

    container.innerHTML = cardsHtml + pagerHtml;

    document.getElementById("btn-registry-load-more")?.addEventListener("click", () => {
      this._registryRenderLimit = (this._registryRenderLimit || 80) + 100;
      this.renderFilteredRegistry(this._lastFilteredRegistryStudents || []);
    });
    document.getElementById("btn-registry-show-all")?.addEventListener("click", () => {
      this._registryRenderLimit = (this._lastFilteredRegistryStudents?.length || 10000);
      this.renderFilteredRegistry(this._lastFilteredRegistryStudents || []);
    });
  }

  getFilteredRegistryStudents() {
    const rawSearch = document.getElementById("registry-search-input")?.value || "";
    const stageFilter = document.getElementById("registry-stage-filter")?.value || "";
    const qualFilter = document.getElementById("registry-qual-filter")?.value || "";

    let students = Object.values(this.currentRegistry || {});
    if (stageFilter) {
      students = students.filter((s) => normalizeArabic(s.stage) === normalizeArabic(stageFilter));
    }
    if (qualFilter) {
      students = students.filter((s) => normalizeArabic(s.qualification) === normalizeArabic(qualFilter));
    }
    students.sort((a, b) => b.submissions.length - a.submissions.length);
    if (rawSearch.trim()) {
      students = filterAndRankStudents(students, rawSearch);
    }
    return students;
  }

  filterRegistry() {
    if (!this.currentRegistry) return;
    this._registryRenderLimit = 80;
    const students = this.getFilteredRegistryStudents();
    this.renderFilteredRegistry(students);
  }

  exportRegistryToCSV() {
    if (!this.currentRegistry) {
      this.showError("لا توجد بيانات للتصدير.");
      return;
    }

    const students = this.getFilteredRegistryStudents();
    if (students.length === 0) {
      this.showError("لا توجد بيانات للتصدير.");
      return;
    }

    const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    let csvContent = "﻿"; // UTF-8 BOM لضمان عمل اللغة العربية في الإكسل
    csvContent += ["الاسم", "الرقم الحوزوي", "رقم الهاتف", "المرحلة", "الشعبة", "عدد الامتحانات", "المواد المجتازة", "عدد المواد", "معدل المواد (100)", "النتيجة"]
      .map(cell)
      .join(",") + "\n";

    students.forEach((s) => {
      const r = s.results;
      csvContent += [
        `${s.name} ${s.surname || ""}`.trim(),
        s.hawza_number,
        s.phone,
        s.stage,
        s.qualification,
        s.submissions.filter((x) => x.status === "present").length,
        r ? r.passed : "",
        r ? r.requiredCount : "",
        r && r.average !== null ? formatScore(r.average) : "",
        r ? OVERALL_LABELS[r.overall] : "",
      ].map(cell).join(",") + "\n";
    });

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `سجل_الطلاب_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async showStudentAttendance(studentId, studentName, studentPhone = null) {
    this.showLoading();
    try {
      const supabase = window.getSupabaseClient();
      let query = supabase.from("attendance_records").select("*");
      if (studentPhone && /^\d+$/.test(studentPhone)) {
        query = query.or(`student_phone.eq.${studentPhone},student_id.eq.${studentId}`);
      } else {
        query = query.eq("student_id", studentId);
      }
      const { data, error } = await query.order("date", { ascending: false });
      if (error) throw new Error(error.message);
      const studentRecords = data || [];

      const totalDays = studentRecords.length;
      const lastDays = studentRecords.slice(0, 10).map((r) => escapeHtml(r.date)).join(" ، ");

      this.hideLoading();
      this.showNotificationModal({
        title: `سجل الحضور: ${studentName}`,
        type: "info",
        message: ` عدد أيام الحضور المسجلة: <strong>${totalDays}</strong> يوم` +
          (totalDays > 0
            ? `<br><br> آخر التواريخ المسجلة:<br>${lastDays}`
            : `<br><br> لم يتم تسجيل أي حضور لهذه الطالبة بعد.`),
      });
    } catch (e) {
      console.error(e);
      this.showError("تعذر جلب سجل الحضور للطالبة: " + (e.message || e));
    } finally {
      this.hideLoading();
    }
  }

  // ===================== ملف الطالبة =====================

  renderSubjectResultsTable(results) {
    if (!results || results.requiredCount === 0) {
      return `<p class="text-muted" style="margin:0;">لا توجد مواد مقيّمة لهذه المرحلة بعد (امتحانات نصف السنة والنهائي).</p>`;
    }
    const comp = (c) => {
      if (c.state === "done") return formatScore(c.score);
      if (c.state === "absent") return `<span style="color:#dc2626;">غائبة (0)</span>`;
      if (c.state === "upcoming") return `<span class="text-muted">لم يُعقد بعد</span>`;
      return `<span class="text-muted">—</span>`;
    };
    const statusColor = { pass: "#15803d", retake: "#b45309", fail: "#dc2626", pending: "#4f46e5" };
    return `
      <div class="table-scroll-hint"> اسحب الجدول أفقياً لرؤية بقية التقييمات</div>
      <div class="results-table-scroller">
      <table class="results-table">
        <thead>
          <tr style="background: var(--bg-hover);">
            <th style="padding:0.5rem; text-align:right;">المادة</th>
            <th style="padding:0.5rem;">نصف السنة /50</th>
            <th style="padding:0.5rem;">النهائي /50</th>
            <th style="padding:0.5rem;">الدور الثاني /50</th>
            <th style="padding:0.5rem;">المجموع /100</th>
            <th style="padding:0.5rem;">الحالة</th>
          </tr>
        </thead>
        <tbody>
          ${results.subjects
            .map(
              (s) => `
            <tr>
              <td style="padding:0.5rem; text-align:right; font-weight:700;">${escapeHtml(s.subject)}</td>
              <td style="padding:0.5rem;">${comp(s.half)}</td>
              <td style="padding:0.5rem;">${comp(s.final)}</td>
              <td style="padding:0.5rem;">${s.second.state === "none" ? "—" : comp(s.second)}</td>
              <td style="padding:0.5rem; font-weight:800;">${s.total === null ? "—" : formatScore(s.total)}</td>
              <td style="padding:0.5rem; font-weight:700; color:${statusColor[s.status] || "inherit"};">${escapeHtml(SUBJECT_STATUS_LABELS[s.status] || s.status)}${s.viaSecond ? " (بالدور الثاني)" : ""}</td>
            </tr>`,
            )
            .join("")}
        </tbody>
      </table>
      </div>`;
  }

  openStudentProfile(phone) {
    if (!this.currentRegistry || !this.currentRegistry[phone]) {
      this.showError("لم يتم العثور على بيانات الطالب.");
      return;
    }

    const student = this.currentRegistry[phone];
    this.currentProfilePhone = phone;
    const subs = student.submissions;
    const results = student.results;
    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setText("sp-avatar", (student.name || "?").charAt(0));
    setText("sp-name", `${student.name} ${student.surname || ""}`.trim());
    setText("sp-stage", ` المرحلة: ${student.stage || "—"}`);
    setText("sp-qual", ` الشعبة: ${student.qualification || "—"}`);
    setText("sp-phone", ` الرقم الحوزوي: ${student.hawza_number || "—"}`);
    setText("sp-whatsapp", ` واتساب: ${student.phone}`);
    setText("sp-city", ` المدينة: ${student.city || "—"}`);
    setText("sp-birthdate", ` المواليد: ${student.birthdate || "—"}`);
    setText("sp-marital", ` الحالة: ${student.social_status || "—"}`);
    setText("sp-study", ` الدراسة: ${student.study_type || "—"}`);
    setText("sp-isstudent", ` طالبة: ${student.is_student || "—"}`);

    const present = subs.filter((s) => s.status === "present");
    setText("sp-total-exams", String(present.length));
    const pcts = subs.map((s) => s.pct).filter((p) => p !== null && p !== undefined);
    setText("sp-avg-score", pcts.length ? `${formatScore(pcts.reduce((a, b) => a + b, 0) / pcts.length)}%` : "—");

    const tableBox = document.getElementById("sp-subject-results");
    if (tableBox) tableBox.innerHTML = this.renderSubjectResultsTable(results);
    setText("sp-success-score", results && results.average !== null ? formatScore(results.average) : "—");

    const elStatus = document.getElementById("sp-success-status");
    if (elStatus) {
      const bg = { pass: "#10b981", retake: "#d97706", fail: "#ef4444", pending: "var(--accent-gold)", none: "#64748b" };
      const overall = results ? results.overall : "none";
      elStatus.style.background = bg[overall];
      elStatus.textContent = OVERALL_LABELS[overall];
    }

    const subjects = [...new Set(subs.map((s) => s.subject).filter((s) => s && s !== "غير محدد"))];
    const subjectsEl = document.getElementById("sp-subjects");
    if (subjectsEl) {
      subjectsEl.innerHTML =
        subjects
          .map(
            (s) =>
              `<span style="background:var(--primary-light); color:var(--primary-color); font-size:0.85rem; font-weight:700; padding:4px 12px; border-radius:20px; border:1.5px solid var(--primary-color);">${escapeHtml(s)}</span>`,
          )
          .join(" ") || '<span class="text-muted">لم يدرس أي مادة بعد</span>';
    }

    const typeBadge = {
      quiz: ["quiz", " كويز"],
      half: ["half", " نصف السنة"],
      final: ["final", " النهائي"],
      second_session: ["warning", " الدور الثاني"],
    };
    const tbody = document.getElementById("sp-exams-table-body");
    if (subs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 1rem;" class="text-muted">لم تؤدِّ هذه الطالبة أي امتحان بعد.</td></tr>`;
    } else {
      tbody.innerHTML = subs
        .map((r) => {
          const dateStr = r.submittedAt ? new Date(r.submittedAt).toLocaleDateString("ar") : "—";
          const isAbsent = r.status === "absent";
          const [badgeClass, badgeText] = typeBadge[r.testType] || typeBadge.quiz;
          const scoreText = `${formatScore(r.score)}${r.max ? ` / ${formatScore(r.max)}` : ""}`;

          return `
            <tr style="border-bottom: 1px solid var(--border-color); ${isAbsent ? "background-color: rgba(239, 68, 68, 0.08);" : ""}">
              <td style="padding: 1rem; text-align: right;">
                <div style="font-weight: bold;">${escapeHtml(r.examTitle)} ${isAbsent ? '<span style="color:red; font-size:0.8rem;">(غائبة)</span>' : ""}</div>
                <span class="test-type-badge ${badgeClass}" style="font-size: 0.72rem; margin-top: 4px; display: inline-block;">${badgeText}</span>
              </td>
              <td style="padding: 1rem; text-align: right;">${escapeHtml(r.subject)}</td>
              <td style="padding: 1rem; text-align: center; font-weight: bold; color: ${isAbsent ? "red" : "var(--primary-color)"}; font-size: 1.05rem; white-space:nowrap;">${scoreText}</td>
              <td style="padding: 1rem; text-align: center; color: var(--text-muted); font-size: 0.9rem;">${escapeHtml(dateStr)}</td>
              <td class="no-print" style="padding: 1rem; text-align: center;">
                ${
                  isAbsent
                    ? `<span class="text-muted" style="font-size:0.85rem;">لا توجد ورقة إجابة</span>`
                    : `<button class="btn-secondary" style="padding: 4px 10px; font-size: 0.85rem;" onclick="document.getElementById('student-profile-modal').style.display='none'; document.body.classList.remove('printing-modal'); window.openExamDetails(${jsArg(r.examId)}, ${jsArg(student.phone)}, ${jsArg(student.name)})"> ورقة الإجابة</button>`
                }
              </td>
            </tr>
          `;
        })
        .join("");
    }

    document.body.classList.add("printing-modal");
    document.getElementById("student-profile-modal").style.display = "flex";
  }

  // ===================== الشهادة =====================

  openCertificateModalFromProfile() {
    if (this.currentProfilePhone) {
      document.getElementById("student-profile-modal").style.display = "none";
      this.openCertificateModal(this.currentProfilePhone);
    } else {
      this.showError("يرجى تحديد الطالب أولاً.");
    }
  }

  // تُصدر الشهادة فقط لمرحلة نجحت فيها الطالبة بجميع موادها (بعد الترقية تبقى شهادة المرحلة السابقة متاحة)
  openCertificateModal(phone, stageOverride = null) {
    if (!this.currentRegistry || !this.currentRegistry[phone] || !this.academicCache) {
      this.showError("بيانات الطالب غير متاحة. افتح السجل التراكمي أولاً.");
      return false;
    }
    const student = this.currentRegistry[phone];
    const stages = (this._cachedStructureSettings && this._cachedStructureSettings.stages) || [];

    let stage = stageOverride;
    if (!stage) {
      const current = this.studentResults(student.raw, student.stage);
      if (current && current.allPassed) {
        stage = student.stage;
      } else {
        const idx = findStageIndex(stages, student.stage);
        for (let i = (idx === -1 ? stages.length : idx) - 1; i >= 0; i--) {
          const r = this.studentResults(student.raw, stages[i]);
          if (r && r.allPassed) {
            stage = stages[i];
            break;
          }
        }
        if (!stage) stage = student.stage;
      }
    }

    const results = this.studentResults(student.raw, stage);
    if (!results || !results.allPassed) {
      this.showError(`لا يمكن إصدار شهادة (${stage || "المرحلة غير محددة"}): ${this.describeResultsProblem(results)}`);
      return false;
    }

    this.currentCertStudent = student;
    this.currentCertStage = stage;
    this.renderCertificateForStage(stage, results);

    const elName = document.getElementById("cert-stud-name");
    if (elName) elName.textContent = `${student.name} ${student.surname || ""}`.trim();

    const btnBox = document.getElementById("cert-stage-buttons");
    if (btnBox) {
      btnBox.innerHTML = stages
        .map(
          (st) =>
            `<button onclick="window.app.switchCertStagePreview(${jsArg(st)})" class="btn-secondary stage-btn" style="padding: 4px 10px; font-weight: bold;${st === stage ? " background:#d97706; color:#fff;" : ""}">${escapeHtml(st)}</button>`,
        )
        .join("");
    }

    this.loadCertImageFromStorage();
    document.body.classList.add("printing-modal");
    document.getElementById("certificate-modal").style.display = "flex";
    return true;
  }

  renderCertificateForStage(stageName, results) {
    const elStage = document.getElementById("cert-stud-stage");
    if (elStage) elStage.textContent = stageName;

    const tbody = document.getElementById("cert-official-table-tbody");
    if (tbody) {
      const arabicNumerals = ["١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩", "١٠", "١١", "١٢", "١٣", "١٤", "١٥"];
      tbody.innerHTML = results.subjects
        .map(
          (s, idx) => `
          <tr>
            <td class="col-num">${arabicNumerals[idx] || idx + 1}</td>
            <td class="col-subj">${escapeHtml(s.subject)}</td>
            <td class="col-grade">${formatScore(s.total)}</td>
          </tr>
        `,
        )
        .join("");
    }

    const elFinal = document.getElementById("cert-final-status");
    if (elFinal) elFinal.textContent = "ناجحـــــة";
  }

  // أزرار المراحل في نافذة الشهادة: إصدار شهادة نفس الطالبة لمرحلة أخرى (بدرجاتها الحقيقية فقط)
  switchCertStagePreview(stageName) {
    if (!this.currentCertStudent) return;
    if (this.openCertificateModal(this.currentCertStudent.lookupKey || this.currentCertStudent.id || this.currentCertStudent.phone, stageName)) {
      this.showToast(` شهادة ${stageName}`, "info", 2000);
    }
  }

  loadCertImageFromStorage() {
    const savedImg = localStorage.getItem("mzmz_custom_cert_image");
    const certArea = document.getElementById("cert-print-area");
    if (savedImg && certArea) {
      certArea.style.backgroundImage = `url('${savedImg}')`;
    } else if (certArea) {
      certArea.style.backgroundImage = "url('/cert_template_clean_bg.png')";
    }
  }

  async downloadCertAsImage() {
    const certArea = document.getElementById("cert-print-area");
    if (!certArea) return;

    this.showToast(" جاري تجهيز صورة الشهادة عالية الدقة...", "info");

    try {
      if (typeof window.html2canvas === "undefined") {
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";
          script.onload = resolve;
          script.onerror = reject;
          document.head.appendChild(script);
        });
      }

      const canvas = await window.html2canvas(certArea, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: "#fff7ec",
      });

      const studentName = this.currentCertStudent?.name || "شهادة";
      const fileName = `شهادة_${studentName.replace(/\s+/g, "_")}_${(this.currentCertStage || "").replace(/\s+/g, "_")}.png`;

      const link = document.createElement("a");
      link.download = fileName;
      link.href = canvas.toDataURL("image/png");
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      this.showToast(" تم تنزيل الشهادة كصورة عالية الدقة بنجاح!", "success");
    } catch (err) {
      console.error("Error generating certificate image:", err);
      this.showError("حدث خطأ أثناء تنزيل الشهادة كصورة. تحقق من الاتصال بالإنترنت أو استخدم زر الطباعة / PDF.");
    }
  }

  handleCustomCertImage(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      const base64 = e.target.result;
      let stored = true;
      try {
        localStorage.setItem("mzmz_custom_cert_image", base64);
      } catch (err) {
        stored = false;
        console.warn("Could not store image in localStorage due to size limit:", err);
      }
      const certArea = document.getElementById("cert-print-area");
      if (certArea) {
        certArea.style.backgroundImage = `url('${base64}')`;
      }
      this.showToast(
        stored ? " تم حفظ صورتك كخلفية رسمية للشهادة!" : " تم تطبيق الصورة مؤقتاً فقط لأن حجمها كبير جداً للحفظ. استخدم صورة أصغر.",
        stored ? "success" : "info",
      );
    };
    reader.readAsDataURL(file);
  }

  adjustCertFontSize(step) {
    const layer = document.querySelector(".cert-official-dynamic-body");
    if (!layer) return;
    let curr = parseFloat(layer.style.zoom || 1);
    curr += step * 0.05;
    if (curr < 0.6) curr = 0.6;
    if (curr > 1.6) curr = 1.6;
    layer.style.zoom = curr;
  }

  resetCertBg() {
    localStorage.removeItem("mzmz_custom_cert_image");
    const certArea = document.getElementById("cert-print-area");
    if (certArea) {
      certArea.style.backgroundImage = "url('/cert_template_clean_bg.png')";
    }
    const input = document.getElementById("custom-cert-file-input");
    if (input) input.value = "";
    this.showToast("↻ تم إرجاع الإطار الرسمي المعتمد للشهادة.", "info");
  }

  // ===================== كشف الدرجات للنشر =====================

  generateMasterGradesReport() {
    if (!this.currentRegistry || Object.keys(this.currentRegistry).length === 0) {
      this.showError("لا توجد طالبات في السجل لإصدار الكشف.");
      return;
    }

    const stageFilter = document.getElementById("registry-stage-filter")?.value || "";
    const qualFilter = document.getElementById("registry-qual-filter")?.value || "";
    const students = this.getFilteredRegistryStudents();
    students.sort((a, b) => a.name.localeCompare(b.name, "ar"));

    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    setText("mr-stage-info", `المرحلة: ${stageFilter || "جميع المراحل"}`);
    setText("mr-group-info", `الشعبة: ${qualFilter ? "شعبة " + qualFilter : "جميع الشعب"}`);
    setText("mr-date-info", `تاريخ الرصد: ${new Date().toLocaleDateString("ar-EG")}`);
    setText("mr-count-info", `العدد الكلي: ${students.length} طالبة`);

    // عند اختيار مرحلة: عمود لكل مادة. بدون اختيار: ملخص لكل طالبة
    let subjectCols = [];
    if (stageFilter) {
      subjectCols = [...this.getStageSubjects(stageFilter)];
      students.forEach((s) =>
        (s.results ? s.results.subjects : []).forEach((sub) => {
          if (!subjectCols.some((c) => normalizeArabic(c) === normalizeArabic(sub.subject))) subjectCols.push(sub.subject);
        }),
      );
    }

    const th = (t, extra = "") => `<th style="border: 1px solid #cbd5e1; padding: 0.6rem; white-space: nowrap;${extra}">${t}</th>`;
    const thead = document.getElementById("master-report-thead");
    if (thead) {
      thead.innerHTML = `<tr style="background-color: #f0f0f0; font-weight: bold; border-bottom: 2px solid #000;">
        ${th("#")}
        ${th("الاسم الرباعي واللقب", " text-align: right;")}
        ${th("الرقم الحوزوي")}
        ${th(stageFilter ? "الشعبة" : "المرحلة / الشعبة")}
        ${stageFilter ? subjectCols.map((c) => th(escapeHtml(c) + "<br><small>(100)</small>")).join("") : th("المواد المجتازة")}
        ${th("المعدل (100)")}
        ${th("النتيجة")}
      </tr>`;
    }

    const tbody = document.getElementById("master-report-table-body");
    if (!tbody) return;
    const colCount = 6 + (stageFilter ? subjectCols.length : 1);

    if (students.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${colCount}" style="padding: 1.5rem; text-align: center;">لا توجد نتائج مطابقة لهذه التصفية.</td></tr>`;
    } else {
      const td = (content, extra = "") => `<td style="border: 1px solid #cbd5e1; padding: 0.5rem; white-space: nowrap;${extra}">${content}</td>`;
      const overallColor = { pass: "darkgreen", retake: "#b45309", fail: "red", pending: "#4338ca", none: "#475569" };
      tbody.innerHTML = students
        .map((s, idx) => {
          const r = s.results;
          const overall = r ? r.overall : "none";
          let resultText = OVERALL_LABELS[overall];
          if (overall === "pass" && r.average !== null) resultText += ` - ${gradeWord(r.average)}`;
          const subjectCells = stageFilter
            ? subjectCols
                .map((c) => {
                  const sub = r && r.subjects.find((x) => normalizeArabic(x.subject) === normalizeArabic(c));
                  if (!sub || sub.total === null) return td("—");
                  const color = sub.status === "pass" ? "#000" : sub.status === "pending" ? "#4338ca" : "#dc2626";
                  const mark = sub.status === "retake" ? "<br><small>(دور ثانٍ)</small>" : sub.viaSecond ? "<br><small>(د2)</small>" : "";
                  return td(`<span style="color:${color}; font-weight:700;">${formatScore(sub.total)}</span>${mark}`);
                })
                .join("")
            : td(r && r.requiredCount ? `${r.passed} / ${r.requiredCount}` : "—");

          return `
            <tr style="border-bottom: 1px solid #000; background: ${idx % 2 === 0 ? "#fff" : "#f9f9f9"};">
              ${td(idx + 1, " font-weight: bold;")}
              ${td(escapeHtml(`${s.name} ${s.surname || ""}`.trim()), " text-align: right; font-weight: bold;")}
              ${td("#" + escapeHtml(s.hawza_number || "—"))}
              ${td(escapeHtml(stageFilter ? s.qualification || "—" : `${s.stage || "—"} / ${s.qualification ? "شعبة " + s.qualification : "—"}`))}
              ${subjectCells}
              ${td(r && r.average !== null ? formatScore(r.average) : "—", " font-weight: 900; color: #111;")}
              ${td(escapeHtml(resultText), ` font-weight: bold; color: ${overallColor[overall]};`)}
            </tr>
          `;
        })
        .join("");
    }

    const mrInput = document.getElementById("mr-search-input");
    if (mrInput) mrInput.value = "";
    this.filterMasterReport();

    document.body.classList.add("printing-modal");
    document.getElementById("master-report-modal").style.display = "flex";
  }

    setupStudentExamSearch() {
    const searchInput = document.getElementById("student-exam-search-input");
    const clearBtn = document.getElementById("clear-exam-search-btn");
    const tabBtns = document.querySelectorAll(".exam-tab-btn");

    if (searchInput) {
      searchInput.addEventListener("input", () => {
        if (clearBtn) clearBtn.style.display = searchInput.value ? "inline-block" : "none";
        this.filterStudentExams();
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        searchInput.value = "";
        clearBtn.style.display = "none";
        this.filterStudentExams();
        searchInput.focus();
      });
    }

    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        tabBtns.forEach((b) => {
          b.classList.remove("active");
          b.style.background = "var(--card-bg)";
          b.style.color = "var(--text-main)";
        });
        btn.classList.add("active");
        btn.style.background = "var(--primary-color)";
        btn.style.color = "white";
        this.filterStudentExams();
      });
    });
  }

  filterStudentExams() {
    const searchInput = document.getElementById("student-exam-search-input");
    const query = normalizeArabic(searchInput?.value || "");
    const activeTab = document.querySelector(".exam-tab-btn.active")?.dataset?.filter || "all";

    const availContainer = document.getElementById("student-exams-list-container");
    const completedContainer = document.getElementById("completed-exams-list-container");
    const completedHeader = document.querySelector("#student-exams-list-card h3");

    const availCards = availContainer ? Array.from(availContainer.querySelectorAll(".form-card")) : [];
    const completedCards = completedContainer ? Array.from(completedContainer.querySelectorAll(".form-card")) : [];

    let visibleAvail = 0;
    availCards.forEach((card) => {
      const text = normalizeArabic(card.textContent || "");
      const matchesQuery = !query || text.includes(query);
      const matchesTab = activeTab === "all" || activeTab === "active";
      if (matchesQuery && matchesTab) {
        card.style.display = "flex";
        visibleAvail++;
      } else {
        card.style.display = "none";
      }
    });

    let visibleCompleted = 0;
    completedCards.forEach((card) => {
      const text = normalizeArabic(card.textContent || "");
      const matchesQuery = !query || text.includes(query);
      const matchesTab = activeTab === "all" || activeTab === "completed";
      if (matchesQuery && matchesTab) {
        card.style.display = "flex";
        visibleCompleted++;
      } else {
        card.style.display = "none";
      }
    });

    if (completedHeader) {
      completedHeader.style.display = activeTab === "all" || activeTab === "completed" ? "block" : "none";
    }

    let emptyMsg = document.getElementById("exam-search-empty-msg");
    if (visibleAvail === 0 && visibleCompleted === 0 && (availCards.length > 0 || completedCards.length > 0)) {
      if (!emptyMsg) {
        emptyMsg = document.createElement("div");
        emptyMsg.id = "exam-search-empty-msg";
        emptyMsg.style.cssText =
          "text-align: center; padding: 2rem; background: var(--bg-hover); border-radius: var(--radius-sm); border: 1px dashed var(--border-color); color: var(--text-muted); margin: 1rem 0;";
        if (availContainer && availContainer.parentNode) {
          availContainer.parentNode.insertBefore(emptyMsg, availContainer.nextSibling);
        }
      }
      emptyMsg.style.display = "block";
      emptyMsg.innerHTML = `
        <h4 style="margin: 0 0 0.5rem 0; color: var(--text-main);">لا توجد امتحانات مطابقة</h4>
        <p style="margin: 0; font-size: 0.88rem;">لم نجد أي امتحان أو مادة تطابق البحث الحالي.</p>
      `;
    } else if (emptyMsg) {
      emptyMsg.style.display = "none";
    }
  }

  // ===================== وظائف البحث والتصفية الشاملة =====================

  filterPendingStudents() {
    const searchInput = document.getElementById("pending-students-search-input");
    const pendContainer = document.getElementById("pending-requests-container");
    if (!pendContainer) return;
    const query = normalizeArabic(searchInput?.value || "").trim().toLowerCase();
    const digits = toLatinDigits(query);

    const cards = pendContainer.querySelectorAll(".form-card");
    let visibleCount = 0;
    cards.forEach((card) => {
      if (!query) {
        card.style.display = "";
        visibleCount++;
        return;
      }
      const text = normalizeArabic(card.textContent || "").toLowerCase();
      const matches = text.includes(query) || (digits && text.includes(digits));
      card.style.display = matches ? "" : "none";
      if (matches) visibleCount++;
    });

    let noResultsEl = document.getElementById("pending-search-no-results");
    if (visibleCount === 0 && query && cards.length > 0) {
      if (!noResultsEl) {
        noResultsEl = document.createElement("p");
        noResultsEl.id = "pending-search-no-results";
        noResultsEl.className = "text-muted text-center";
        noResultsEl.style.padding = "1.5rem 0";
        pendContainer.appendChild(noResultsEl);
      }
      noResultsEl.textContent = "لا توجد طلبات التحاق تطابق البحث الحالي.";
      noResultsEl.style.display = "block";
    } else if (noResultsEl) {
      noResultsEl.style.display = "none";
    }
  }

  filterApprovedStudents() {
    const searchInput = document.getElementById("approved-students-search-input");
    const tbody = document.getElementById("approved-students-tbody");
    const pager = document.getElementById("approved-students-pagination");
    const heading = document.getElementById("approved-students-heading");
    const allApproved = this._approvedStudentsAll;
    if (!tbody || !Array.isArray(allApproved)) return;

    const rawQuery = searchInput?.value || "";
    const hasQuery = Boolean(rawQuery.trim());
    const matched = hasQuery ? filterAndRankStudents(allApproved, rawQuery) : allApproved;

    if (heading) {
      heading.textContent = hasQuery
        ? `قائمة الطلاب المعتمدين (${matched.length} من أصل ${allApproved.length})`
        : `قائمة الطلاب المعتمدين (${allApproved.length})`;
    }

    if (matched.length === 0) {
      tbody.innerHTML = `<tr id="approved-search-no-results"><td colspan="12" class="text-center text-muted" style="padding: 1.5rem;">لا يوجد طلاب معتمدين يطابقون البحث الحالي.</td></tr>`;
      if (pager) pager.innerHTML = "";
      return;
    }

    const limit = hasQuery ? Math.max(200, this._approvedRenderLimit || 100) : (this._approvedRenderLimit || 100);
    const visible = matched.slice(0, limit);
    const remaining = matched.length - visible.length;

    const stageOptions = this._approvedStageOptionsFn || ((sel) => `<option value="${escapeHtml(sel || "")}" selected>${escapeHtml(sel || "")}</option>`);
    const getSectionOpts = this._approvedSectionOptsFn || ((_st, sel) => `<option value="${escapeHtml(sel || "")}" selected>${escapeHtml(sel || "")}</option>`);
    const promoteTitle = (a) => {
      if (a.canPromote) return `ترقية الطالبة إلى ${a.nextStage}`;
      if (!a.nextStage) return "الطالبة في المرحلة الأخيرة أو مرحلتها غير موجودة في الهيكلية";
      return "غير مؤهلة: " + this.describeResultsProblem(a.results);
    };

    tbody.innerHTML = visible
      .map(
        (a) => `
          <tr data-student-row="${escapeHtml(a.id)}">
            <td>
              <strong>${escapeHtml(a.member_number || a.hawza_number || "-")}</strong>
              <button data-edit-hawza class="btn-secondary" title="تعديل الرقم الحوزوي" style="padding: 0.12rem 0.38rem; font-size: 0.72rem; margin-inline-start: 0.4rem; background: var(--bg-color); border: 1px solid var(--border-color); color: var(--text-color);">✏️</button>
            </td>
            <td>${escapeHtml(a.student_name)} ${escapeHtml(a.surname || "")}</td>
            <td>${escapeHtml(a.student_phone)}</td>
            <td>${escapeHtml(a.province || a.city || "—")}</td>
            <td>${escapeHtml(a.birthdate || "—")}</td>
            <td>${escapeHtml(a.social_status || "—")}</td>
            <td>${escapeHtml(a.study_type || "—")}</td>
            <td>${escapeHtml(a.is_student || "—")}</td>
            <td>
               <div style="display:flex; flex-direction:column; gap:4px;">
                 <select data-edit-stage class="text-input" style="padding:2px 4px; font-size:0.75rem; width:120px;" title="تغيير المرحلة">
                    ${stageOptions(a.stage)}
                 </select>
                 <select data-edit-sec class="text-input" style="padding:2px 4px; font-size:0.75rem; width:120px;" title="تغيير الشعبة">
                    ${getSectionOpts(a.stage, a.qualification)}
                 </select>
                 <button data-save-sec class="btn-primary" style="padding:2px 4px; font-size:0.7rem; width:120px;">💾 حفظ</button>
               </div>
            </td>
            <td>${escapeHtml(new Date(a.created_at).toLocaleDateString("ar"))}</td>
            <td>${this.overallBadge(a.results)}</td>
            <td>
              <div style="display:flex; flex-direction:column; gap:4px;">
                <button data-promote class="btn-primary" style="padding: 0.25rem 0.6rem; font-size: 0.8rem; border: none; background-color: ${a.canPromote ? "#10b981" : "#9ca3af"}; opacity: ${a.canPromote ? "1" : "0.6"}; cursor: ${a.canPromote ? "pointer" : "not-allowed"};" ${a.canPromote ? "" : "disabled"} title="${escapeHtml(promoteTitle(a))}">ترقية</button>
                <button data-delete-student class="btn-danger" style="padding: 0.25rem 0.6rem; font-size: 0.8rem; border: none;">حذف</button>
              </div>
            </td>
          </tr>
        `,
      )
      .join("");

    if (pager) {
      if (remaining > 0) {
        pager.innerHTML = `
          <span class="text-muted" style="font-size:0.82rem;">عرض ${visible.length} من أصل ${matched.length} طالبة (البحث يشمل جميع الـ ${allApproved.length} طالبة)</span>
          <button type="button" data-approved-load-more class="btn-secondary" style="padding:0.4rem 1rem; font-size:0.85rem;">عرض المزيد (+150)</button>
          <button type="button" data-approved-show-all class="btn-secondary" style="padding:0.4rem 1rem; font-size:0.85rem;">عرض الكل (${matched.length})</button>
        `;
      } else {
        pager.innerHTML = `<span class="text-muted" style="font-size:0.8rem;">تم عرض جميع النتائج (${matched.length} طالبة)</span>`;
      }
    }
  }

  filterAdminAttendance() {
    const searchInput = document.getElementById("admin-attendance-search-input");
    const tbody = document.getElementById("admin-attendance-tbody");
    if (!tbody) return;
    const rawQuery = (searchInput?.value || "").trim();

    const dataRows = Array.from(tbody.querySelectorAll("tr")).filter((tr) => {
      if (tr.id === "attendance-search-no-results") return false;
      if (tr.children.length === 1 && tr.children[0].hasAttribute("colspan")) return false;
      return true;
    });

    let visibleCount = 0;
    if (!rawQuery) {
      if (tbody.dataset.reordered === "1") {
        dataRows.sort((a, b) => Number(a.dataset.origIdx || 0) - Number(b.dataset.origIdx || 0));
        const frag = document.createDocumentFragment();
        dataRows.forEach((tr) => {
          tr.style.display = "";
          frag.appendChild(tr);
        });
        tbody.appendChild(frag);
        delete tbody.dataset.reordered;
      } else {
        dataRows.forEach((tr) => {
          tr.style.display = "";
        });
      }
      visibleCount = dataRows.length;
    } else {
      const scored = dataRows.map((tr) => {
        const score = scoreStudentSearchMatch(
          {
            student_name: tr.dataset.name || "",
            member_number: tr.dataset.hawza || "",
            student_phone: tr.dataset.phone || "",
          },
          rawQuery,
          tr.textContent || "",
        );
        return { tr, score, origIdx: Number(tr.dataset.origIdx || 0) };
      });
      scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.origIdx - b.origIdx));
      const frag = document.createDocumentFragment();
      scored.forEach(({ tr, score }) => {
        const matches = score > 0;
        tr.style.display = matches ? "" : "none";
        frag.appendChild(tr);
        if (matches) visibleCount++;
      });
      tbody.appendChild(frag);
      tbody.dataset.reordered = "1";
    }

    let noResultsRow = document.getElementById("attendance-search-no-results");
    if (visibleCount === 0 && rawQuery && dataRows.length > 0) {
      if (!noResultsRow) {
        noResultsRow = document.createElement("tr");
        noResultsRow.id = "attendance-search-no-results";
        noResultsRow.innerHTML = `<td colspan="6" class="text-center text-muted" style="padding: 1.5rem;">لا توجد سجلات حضور تطابق البحث الحالي.</td>`;
        tbody.appendChild(noResultsRow);
      }
      noResultsRow.style.display = "";
    } else if (noResultsRow) {
      noResultsRow.style.display = "none";
    }
  }

  filterAdminSubjects() {
    const searchInput = document.getElementById("admin-subjects-search-input");
    const query = normalizeArabic(searchInput?.value || "").trim().toLowerCase();
    const items = document.querySelectorAll("#admin-subjects-list li");
    items.forEach((li) => {
      if (!query) {
        li.style.display = "flex";
        return;
      }
      const text = normalizeArabic(li.textContent || "").toLowerCase();
      li.style.display = text.includes(query) ? "flex" : "none";
    });
  }

  filterAdminsList() {
    const searchInput = document.getElementById("admin-search-admins-input");
    const container = document.getElementById("admins-list-container");
    if (!container) return;
    const query = normalizeArabic(searchInput?.value || "").trim().toLowerCase();
    const rows = container.querySelectorAll("tbody tr");
    rows.forEach((tr) => {
      if (!query) {
        tr.style.display = "";
        return;
      }
      const text = normalizeArabic(tr.textContent || "").toLowerCase();
      tr.style.display = text.includes(query) ? "" : "none";
    });
  }

  filterMasterReport() {
    const searchInput = document.getElementById("mr-search-input");
    const tbody = document.getElementById("master-report-table-body");
    if (!tbody) return;
    const query = normalizeArabic(searchInput?.value || "").trim().toLowerCase();
    const digits = toLatinDigits(query);

    const rows = tbody.querySelectorAll("tr");
    rows.forEach((tr) => {
      if (tr.children.length === 1 && tr.children[0].hasAttribute("colspan")) return;
      if (!query) {
        tr.style.display = "";
        return;
      }
      const text = normalizeArabic(tr.textContent || "").toLowerCase();
      const matches = text.includes(query) || (digits && text.includes(digits));
      tr.style.display = matches ? "" : "none";
    });
  }

  filterExamDetailsQuestions() {
    const searchInput = document.getElementById("details-questions-search");
    const container = document.getElementById("details-questions-container");
    if (!container) return;
    const query = normalizeArabic(searchInput?.value || "").trim().toLowerCase();

    const cards = container.querySelectorAll(".review-q-card");
    cards.forEach((card) => {
      if (!query) {
        card.style.display = "";
        return;
      }
      const text = normalizeArabic(card.textContent || "").toLowerCase();
      card.style.display = text.includes(query) ? "" : "none";
    });
  }

  setupGlobalSearchListeners() {
    // 1. بحث وتصفية امتحانات المشرف
    const adminExamsInput = document.getElementById("admin-exams-search-input");
    const adminExamsType = document.getElementById("admin-exams-type-filter");
    adminExamsInput?.addEventListener("input", () => this.filterAdminExams());
    adminExamsType?.addEventListener("change", () => this.filterAdminExams());

    // 2. بحث طلبات الالتحاق المعلقة
    const pendingInput = document.getElementById("pending-students-search-input");
    pendingInput?.addEventListener("input", () => this.filterPendingStudents());

    // 3. بحث الأعضاء المعتمدين
    const approvedInput = document.getElementById("approved-students-search-input");
    approvedInput?.addEventListener("input", () => this.filterApprovedStudents());

    // 4. بحث سجل الحضور
    const attendanceInput = document.getElementById("admin-attendance-search-input");
    attendanceInput?.addEventListener("input", () => this.filterAdminAttendance());

    // 5. بحث المواد الدراسية في الهيكلية
    const subjectsInput = document.getElementById("admin-subjects-search-input");
    subjectsInput?.addEventListener("input", () => this.filterAdminSubjects());

    // 6. بحث المشرفين
    const adminsInput = document.getElementById("admin-search-admins-input");
    adminsInput?.addEventListener("input", () => this.filterAdminsList());

    // 7. بحث نتائج الامتحانات
    const resultsInput = document.getElementById("results-search-input");
    resultsInput?.addEventListener("input", () => this.renderFilteredExamResults());

    // 8. بحث السجل العام المجمع (Master Report)
    const mrInput = document.getElementById("mr-search-input");
    mrInput?.addEventListener("input", () => this.filterMasterReport());

    // 9. بحث أسئلة ورقة الإجابة للمراجعة
    const detailsQInput = document.getElementById("details-questions-search");
    detailsQInput?.addEventListener("input", () => this.filterExamDetailsQuestions());
  }

  // ====================================================================
  // APP DOWNLOAD & PWA INSTALLATION
  // ====================================================================
  initAppDownload() {
    let deferredPrompt = null;
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredPrompt = e;
      const pwaBtn = document.getElementById("btn-pwa-install-app");
      if (pwaBtn) pwaBtn.style.display = "inline-block";
    });

    const appsModal = document.getElementById("apps-modal");
    const openAppsModal = (e) => {
      if (e) e.preventDefault();
      if (appsModal) appsModal.style.display = "flex";
    };
    const closeAppsModal = (e) => {
      if (e) e.preventDefault();
      if (appsModal) appsModal.style.display = "none";
    };

    const headerDownloadBtn = document.getElementById("btn-download-app-header");
    if (headerDownloadBtn) headerDownloadBtn.addEventListener("click", openAppsModal);

    const studentBannerDownloadBtn = document.getElementById("btn-open-app-install-student");
    if (studentBannerDownloadBtn) studentBannerDownloadBtn.addEventListener("click", openAppsModal);

    const appsCloseBtn = document.getElementById("apps-close-btn");
    if (appsCloseBtn) appsCloseBtn.addEventListener("click", closeAppsModal);

    const appsWebRunBtn = document.getElementById("apps-web-run");
    if (appsWebRunBtn) appsWebRunBtn.addEventListener("click", closeAppsModal);

    if (appsModal) {
      appsModal.addEventListener("click", (e) => {
        if (e.target === appsModal) closeAppsModal();
      });
    }

    const aboutModal = document.getElementById("about-modal");
    const aboutCloseBtn = document.getElementById("about-close-btn");
    if (aboutCloseBtn && aboutModal) {
      aboutCloseBtn.addEventListener("click", () => {
        aboutModal.style.display = "none";
      });
      aboutModal.addEventListener("click", (e) => {
        if (e.target === aboutModal) aboutModal.style.display = "none";
      });
    }

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (appsModal && appsModal.style.display !== "none") closeAppsModal();
      if (aboutModal && aboutModal.style.display !== "none") aboutModal.style.display = "none";
    });

    const pwaActionBtn = document.getElementById("btn-pwa-install-app");
    if (pwaActionBtn) {
      pwaActionBtn.addEventListener("click", async () => {
        if (deferredPrompt) {
          deferredPrompt.prompt();
          const { outcome } = await deferredPrompt.userChoice;
          if (outcome === "accepted") {
            this.showToast("تم تثبيت التطبيق بنجاح!", "success");
          }
          deferredPrompt = null;
        } else {
          this.showToast(
            "لتثبيت التطبيق: افتحي خيارات المتصفح (⋮) ثم اضغطي 'تثبيت التطبيق' أو 'إضافة للشاشة الرئيسية'.",
            "info",
            5000
          );
        }
      });
    }

    const androidDownloadBtn = document.getElementById("apps-android-download-btn");
    if (androidDownloadBtn) {
      androidDownloadBtn.addEventListener("click", (e) => {
        e.preventDefault();
        const supabase = window.getSupabaseClient();
        if (supabase) {
          const { data } = supabase.storage.from("app_releases").getPublicUrl("hauza-online.apk");
          const dlUrl = data?.publicUrl || "https://github.com/El8dev/hauzaonline-el8/releases/latest";
          window.open(dlUrl, "_blank");
        } else {
          window.open("https://github.com/El8dev/hauzaonline-el8/releases/latest", "_blank");
        }
      });
    }
  }

  // ====================================================================
  // ADMIN LECTURE STUDIO (OPUS @ 24KBPS, MULTI-AUDIO & MULTI-FILE PER LECTURE)
  // ====================================================================
  initAdminLectures() {
    let mediaRecorder = null;
    let audioChunks = [];
    let recordedBlob = null;
    let recordedPreviewUrl = null;
    let recordTimerInterval = null;
    let recordStartTime = 0;
    let recordSeconds = 0;
    let wakeLockSentinel = null;
    let audioQueue = [];
    let attachmentQueue = [];

    const btnRecord = document.getElementById("btn-record-voice-action");
    const timerDisplay = document.getElementById("record-timer-display");
    const btnDiscard = document.getElementById("btn-discard-voice");
    const btnAddRecordingToQueue = document.getElementById("btn-add-recording-to-queue");
    const previewContainer = document.getElementById("recorded-preview-container");
    const voicePreview = document.getElementById("recorded-voice-preview");
    const recordedSizeDisplay = document.getElementById("recorded-file-size");
    const recordMicIcon = document.getElementById("record-mic-icon");
    const recordBtnText = document.getElementById("record-btn-text");
    const uploadAudioInput = document.getElementById("lecture-audio-upload-file");
    const autoCompressCheckbox = document.getElementById("lecture-audio-auto-compress");
    const audioFeedback = document.getElementById("lecture-audio-file-feedback");
    const audioQueueContainer = document.getElementById("lecture-audio-queue-container");
    const btnAddMoreAudio = document.getElementById("btn-add-more-audio");
    const btnClearAudioQueue = document.getElementById("btn-clear-audio-queue");
    const multiModeBox = document.getElementById("lecture-multi-mode-box");
    const multiModeSingleRadio = document.getElementById("lecture-multi-mode-single");
    const multiModeSplitRadio = document.getElementById("lecture-multi-mode-split");
    const pdfInput = document.getElementById("lecture-pdf-upload-file");
    const pdfFeedback = document.getElementById("lecture-pdf-file-feedback");
    const filesQueueContainer = document.getElementById("lecture-files-queue-container");
    const btnClearFilesQueue = document.getElementById("btn-clear-files-queue");
    const titleInput = document.getElementById("lecture-title");
    const titleRequiredMark = document.getElementById("lecture-title-required-mark");
    const uploadStatusBox = document.getElementById("lecture-upload-status");
    const submitBtn = document.getElementById("btn-submit-lecture");

    const getMultiAudioMode = () => (multiModeSplitRadio?.checked ? "split" : "single");

    const requestWakeLock = async () => {
      try {
        if ("wakeLock" in navigator && navigator.wakeLock?.request) {
          wakeLockSentinel = await navigator.wakeLock.request("screen");
        }
      } catch (_) {
        wakeLockSentinel = null;
      }
    };

    const releaseWakeLock = async () => {
      if (!wakeLockSentinel) return;
      try {
        await wakeLockSentinel.release();
      } catch (_) {
      } finally {
        wakeLockSentinel = null;
      }
    };

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && mediaRecorder?.state === "recording") {
        requestWakeLock();
      }
    });

    const updateTimerText = () => {
      if (recordStartTime > 0) {
        recordSeconds = Math.max(0, Math.floor((Date.now() - recordStartTime) / 1000));
      }
      if (timerDisplay) timerDisplay.textContent = formatLectureDuration(recordSeconds);
    };

    const revokePreviewUrl = () => {
      if (recordedPreviewUrl) {
        URL.revokeObjectURL(recordedPreviewUrl);
        recordedPreviewUrl = null;
      }
    };

    const resetRecorder = () => {
      if (recordTimerInterval) {
        clearInterval(recordTimerInterval);
        recordTimerInterval = null;
      }
      if (mediaRecorder && mediaRecorder.state !== "inactive") {
        try { mediaRecorder.stop(); } catch (e) {}
      }
      mediaRecorder = null;
      audioChunks = [];
      recordedBlob = null;
      recordStartTime = 0;
      recordSeconds = 0;
      revokePreviewUrl();
      releaseWakeLock();
      if (recordMicIcon) recordMicIcon.textContent = "🔴";
      if (recordBtnText) recordBtnText.textContent = "بدء تسجيل بصمة صوتية";
      if (btnRecord) btnRecord.classList.remove("recording-pulsing");
      if (timerDisplay) timerDisplay.style.display = "none";
      if (btnDiscard) btnDiscard.style.display = "none";
      if (previewContainer) previewContainer.style.display = "none";
      if (voicePreview) voicePreview.src = "";
      updateSubmitLabel();
    };

    const syncAutoQueueTitles = () => {
      const baseTitle = titleInput?.value?.trim() || "";
      const total = audioQueue.length;
      const mode = getMultiAudioMode();
      audioQueue.forEach((item, idx) => {
        if (!item.customTitle) {
          item.title =
            mode === "split" && total > 1
              ? deriveLectureTitleFromFile(item.file.name, baseTitle, idx, total)
              : deriveAudioPartLabel(item.file.name, idx);
        }
      });
    };

    const updateSubmitLabel = () => {
      if (!submitBtn || submitBtn.disabled) return;
      const audioCount = audioQueue.length + (recordedBlob ? 1 : 0);
      const fileCount = attachmentQueue.length;
      const isSplit = audioCount > 1 && getMultiAudioMode() === "split";

      if (multiModeBox) {
        multiModeBox.style.display = audioCount > 1 ? "flex" : "none";
      }
      if (titleRequiredMark) {
        titleRequiredMark.style.display = isSplit ? "none" : "inline";
      }

      if (isSplit) {
        submitBtn.textContent = `🚀 نشر ${audioCount} محاضرات مستقلة الآن`;
      } else if (audioCount > 1 || fileCount > 1 || (audioCount >= 1 && fileCount >= 1)) {
        const parts = [];
        if (audioCount > 0) parts.push(audioCount === 1 ? "صوتية واحدة" : `${audioCount} صوتيات`);
        if (fileCount > 0) parts.push(fileCount === 1 ? "ملف واحد" : `${fileCount} ملفات`);
        submitBtn.textContent = `🚀 نشر المحاضرة الآن (${parts.join(" + ")})`;
      } else {
        submitBtn.textContent = "🚀 نشر المحاضرة والدرس الآن";
      }
    };

    const renderAudioQueue = () => {
      syncAutoQueueTitles();
      updateSubmitLabel();

      if (btnAddMoreAudio) {
        btnAddMoreAudio.textContent =
          audioQueue.length > 0
            ? `➕ إضافة صوتية أخرى للقائمة (الحالي: ${audioQueue.length})`
            : "➕ اختيار / إضافة صوتية أو عدة صوتيات";
      }
      if (btnClearAudioQueue) btnClearAudioQueue.style.display = audioQueue.length > 0 ? "inline-flex" : "none";

      if (!audioQueueContainer) return;
      if (audioQueue.length === 0) {
        audioQueueContainer.style.display = "none";
        audioQueueContainer.innerHTML = "";
        return;
      }

      const mode = getMultiAudioMode();
      const totalBytes = audioQueue.reduce((acc, it) => acc + (it.file?.size || 0), 0);
      audioQueueContainer.style.display = "flex";
      audioQueueContainer.innerHTML = `
        <div class="lecture-queue-summary">
          <span>🎵 تم تجهيز <strong>${audioQueue.length}</strong> ${audioQueue.length === 1 ? "ملف صوتي" : "ملفات صوتية"}</span>
          <span>الحجم الإجمالي: <strong>${formatLectureSize(totalBytes)}</strong></span>
        </div>
        ${audioQueue.map((item, idx) => `
          <div class="lecture-queue-item" data-queue-id="${item.id}">
            <div class="lecture-queue-item-top">
              <span class="lecture-queue-index">${idx + 1}</span>
              <span class="lecture-queue-filename" title="${escapeHtml(item.file.name)}">${escapeHtml(item.file.name)}</span>
              <span class="lecture-queue-size">${escapeHtml(item.sizeLabel)}</span>
              <button type="button" class="lecture-queue-remove-btn" data-remove-id="${item.id}" title="حذف من القائمة">✕</button>
            </div>
            ${audioQueue.length > 1 ? `
              <input type="text" class="text-input lecture-queue-title-input" data-title-id="${item.id}" value="${escapeHtml(item.title)}" placeholder="${mode === "split" ? `عنوان المحاضرة ${idx + 1}...` : `اسم الصوتية ${idx + 1} داخل المحاضرة (اختياري)...`}">
            ` : ""}
          </div>
        `).join("")}
      `;

      audioQueueContainer.querySelectorAll(".lecture-queue-remove-btn").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          const id = e.currentTarget.dataset.removeId;
          audioQueue = audioQueue.filter((it) => it.id !== id);
          if (audioQueue.length === 0 && audioFeedback) audioFeedback.textContent = "";
          renderAudioQueue();
        });
      });

      audioQueueContainer.querySelectorAll(".lecture-queue-title-input").forEach((inp) => {
        inp.addEventListener("input", (e) => {
          const id = e.currentTarget.dataset.titleId;
          const target = audioQueue.find((it) => it.id === id);
          if (target) {
            target.title = e.currentTarget.value;
            target.customTitle = e.currentTarget.value.trim().length > 0;
          }
        });
      });
    };

    const clearAudioQueue = () => {
      audioQueue = [];
      if (uploadAudioInput) uploadAudioInput.value = "";
      if (audioFeedback) audioFeedback.textContent = "";
      renderAudioQueue();
    };

    const renderFilesQueue = () => {
      updateSubmitLabel();
      if (btnClearFilesQueue) btnClearFilesQueue.style.display = attachmentQueue.length > 0 ? "inline-flex" : "none";

      if (!filesQueueContainer) return;
      if (attachmentQueue.length === 0) {
        filesQueueContainer.style.display = "none";
        filesQueueContainer.innerHTML = "";
        return;
      }

      const totalBytes = attachmentQueue.reduce((acc, it) => acc + (it.file?.size || 0), 0);
      filesQueueContainer.style.display = "flex";
      filesQueueContainer.innerHTML = `
        <div class="lecture-queue-summary">
          <span>📎 تم إرفاق <strong>${attachmentQueue.length}</strong> ${attachmentQueue.length === 1 ? "ملف" : "ملفات"}</span>
          <span>الحجم الإجمالي: <strong>${formatLectureSize(totalBytes)}</strong></span>
        </div>
        ${attachmentQueue.map((item, idx) => `
          <div class="lecture-queue-item" data-file-queue-id="${item.id}">
            <div class="lecture-queue-item-top">
              <span class="lecture-queue-index">${idx + 1}</span>
              <span class="lecture-queue-filename" title="${escapeHtml(item.file.name)}">${getAttachmentIcon(item.file.name, item.resolvedMime)} ${escapeHtml(item.file.name)}</span>
              <span class="lecture-queue-size">${escapeHtml(item.sizeLabel)}</span>
              <button type="button" class="lecture-queue-remove-btn" data-remove-file-id="${item.id}" title="حذف الملف">✕</button>
            </div>
          </div>
        `).join("")}
      `;

      filesQueueContainer.querySelectorAll("[data-remove-file-id]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          const id = e.currentTarget.dataset.removeFileId;
          attachmentQueue = attachmentQueue.filter((it) => it.id !== id);
          if (attachmentQueue.length === 0 && pdfFeedback) pdfFeedback.textContent = "";
          renderFilesQueue();
        });
      });
    };

    const clearFilesQueue = () => {
      attachmentQueue = [];
      if (pdfInput) pdfInput.value = "";
      if (pdfFeedback) pdfFeedback.textContent = "";
      renderFilesQueue();
    };

    const promoteRecordingToQueue = ({ silent = false } = {}) => {
      if (!recordedBlob) return false;
      if (recordedBlob.size > MAX_LECTURE_FILE_BYTES) {
        this.showToast(`حجم التسجيل يتجاوز الحد الأقصى (${MAX_LECTURE_FILE_MB} ميغابايت)`, "error", 5000);
        return false;
      }
      const isMp4 = (recordedBlob.type || "").includes("mp4");
      const ext = isMp4 ? "m4a" : "webm";
      const cleanMime = isMp4 ? "audio/mp4" : "audio/webm";
      const num = audioQueue.length + 1;
      const voiceFile = new File([recordedBlob], `بصمة_صوتية_${num}.${ext}`, { type: cleanMime });
      audioQueue.push({
        id: `aq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file: voiceFile,
        sizeLabel: formatLectureSize(voiceFile.size),
        resolvedMime: cleanMime,
        title: `البصمة الصوتية ${num}`,
        customTitle: true,
        duration: recordSeconds,
        skipCompress: true,
      });
      resetRecorder();
      renderAudioQueue();
      if (!silent) {
        this.showToast(`تمت إضافة البصمة الصوتية للقائمة (الإجمالي الآن: ${audioQueue.length})`, "success", 3000);
      }
      return true;
    };

    if (btnAddRecordingToQueue) {
      btnAddRecordingToQueue.addEventListener("click", () => {
        promoteRecordingToQueue();
      });
    }

    if (btnClearAudioQueue) {
      btnClearAudioQueue.addEventListener("click", () => clearAudioQueue());
    }

    if (btnClearFilesQueue) {
      btnClearFilesQueue.addEventListener("click", () => clearFilesQueue());
    }

    multiModeSingleRadio?.addEventListener("change", () => renderAudioQueue());
    multiModeSplitRadio?.addEventListener("change", () => renderAudioQueue());

    if (titleInput) {
      titleInput.addEventListener("input", () => {
        if (audioQueue.length > 1 && getMultiAudioMode() === "split") {
          syncAutoQueueTitles();
          audioQueue.forEach((item) => {
            if (!item.customTitle && audioQueueContainer) {
              const inp = audioQueueContainer.querySelector(`.lecture-queue-title-input[data-title-id="${item.id}"]`);
              if (inp) inp.value = item.title;
            }
          });
        }
      });
    }

    if (btnDiscard) {
      btnDiscard.addEventListener("click", () => {
        resetRecorder();
        this.showToast("تم إلغاء التسجيل الصوتي", "info");
      });
    }

    if (btnRecord) {
      btnRecord.addEventListener("click", async () => {
        if (mediaRecorder && mediaRecorder.state === "recording") {
          updateTimerText();
          mediaRecorder.stop();
          clearInterval(recordTimerInterval);
          recordTimerInterval = null;
          if (btnRecord) btnRecord.classList.remove("recording-pulsing");
          if (recordMicIcon) recordMicIcon.textContent = "⏹️";
          if (recordBtnText) recordBtnText.textContent = "إعادة التسجيل";
          return;
        }

        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          audioChunks = [];
          recordSeconds = 0;
          recordStartTime = Date.now();
          updateTimerText();
          revokePreviewUrl();

          const mimeType = getSupportedRecorderMimeType(window.MediaRecorder);
          const options = mimeType
            ? { mimeType, audioBitsPerSecond: 24000 }
            : { audioBitsPerSecond: 24000 };

          mediaRecorder = new MediaRecorder(stream, options);

          mediaRecorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) audioChunks.push(e.data);
          };

          stream.getTracks().forEach((track) => {
            track.addEventListener("ended", () => {
              if (mediaRecorder && mediaRecorder.state === "recording") {
                updateTimerText();
                mediaRecorder.stop();
                clearInterval(recordTimerInterval);
                recordTimerInterval = null;
                if (btnRecord) btnRecord.classList.remove("recording-pulsing");
                if (recordMicIcon) recordMicIcon.textContent = "⏹️";
                if (recordBtnText) recordBtnText.textContent = "إعادة التسجيل";
                this.showToast("تم إيقاف التسجيل وحفظه تلقائياً بسبب انقطاع الميكروفون", "info", 4000);
              }
            });
          });

          mediaRecorder.onstop = () => {
            const actualType = mimeType || "audio/webm";
            recordedBlob = new Blob(audioChunks, { type: actualType });
            audioChunks = [];
            recordedPreviewUrl = URL.createObjectURL(recordedBlob);
            if (voicePreview) voicePreview.src = recordedPreviewUrl;
            if (recordedSizeDisplay) {
              recordedSizeDisplay.textContent = `الحجم: ${formatLectureSize(recordedBlob.size)}`;
            }
            if (previewContainer) previewContainer.style.display = "block";
            if (btnDiscard) btnDiscard.style.display = "inline-block";
            updateSubmitLabel();
            releaseWakeLock();
            stream.getTracks().forEach((t) => t.stop());
          };

          mediaRecorder.start(5000);
          requestWakeLock();
          btnRecord.classList.add("recording-pulsing");
          if (recordMicIcon) recordMicIcon.textContent = "⏹️";
          if (recordBtnText) recordBtnText.textContent = "إيقاف وحفظ التسجيل";
          if (timerDisplay) timerDisplay.style.display = "inline-block";
          if (btnDiscard) btnDiscard.style.display = "inline-block";

          recordTimerInterval = setInterval(updateTimerText, 500);
        } catch (err) {
          console.error("Microphone access error:", err);
          releaseWakeLock();
          this.showToast("تعذر الوصول للميكروفون: تأكدي من منح الإذن للمتصفح", "error", 4000);
        }
      });
    }

    const extractAudioDuration = (file) =>
      new Promise((resolve) => {
        const tempUrl = URL.createObjectURL(file);
        const probe = new Audio();
        let settled = false;
        const finish = (secs) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          URL.revokeObjectURL(tempUrl);
          resolve(Number.isFinite(secs) && secs > 0 ? Math.round(secs) : 0);
        };
        const timer = setTimeout(() => finish(0), 3500);
        probe.preload = "metadata";
        probe.onloadedmetadata = () => finish(probe.duration);
        probe.onerror = () => finish(0);
        probe.src = tempUrl;
      });

    const uploadStorageWithRetry = async (supabase, path, blobOrFile, contentType, maxAttempts = 3) => {
      let lastError = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const { error } = await supabase.storage
            .from("lectures_media")
            .upload(path, blobOrFile, { contentType, upsert: true });
          if (!error) return;
          lastError = error;
          const msg = String(error.message || "").toLowerCase();
          const nonRetryable =
            msg.includes("mime type") ||
            msg.includes("exceeded") ||
            msg.includes("maximum allowed size") ||
            msg.includes("payload too large") ||
            msg.includes("permission denied") ||
            msg.includes("row-level security") ||
            error.statusCode === "413" ||
            error.statusCode === "415" ||
            error.statusCode === "403";
          if (nonRetryable || attempt === maxAttempts) throw error;
        } catch (err) {
          lastError = err;
          if (attempt === maxAttempts) throw err;
        }
        await new Promise((r) => setTimeout(r, attempt * 1400));
      }
      throw lastError;
    };

    const setUploadProgress = (visible, text = "", pct = 0, isError = false) => {
      if (!uploadStatusBox) return;
      if (!visible) {
        uploadStatusBox.style.display = "none";
        uploadStatusBox.innerHTML = "";
        return;
      }
      uploadStatusBox.style.display = "block";
      uploadStatusBox.style.background = isError ? "rgba(220, 38, 38, 0.09)" : "rgba(37, 99, 235, 0.08)";
      uploadStatusBox.style.border = `1px solid ${isError ? "rgba(220, 38, 38, 0.35)" : "rgba(37, 99, 235, 0.3)"}`;
      uploadStatusBox.style.color = isError ? "#b91c1c" : "var(--primary-color)";
      uploadStatusBox.innerHTML = `
        <div style="margin-bottom: ${pct > 0 ? "0.45rem" : "0"};">${escapeHtml(text)}</div>
        ${pct > 0 ? `
          <div class="lecture-upload-progress-track">
            <div class="lecture-upload-progress-fill" style="width: ${Math.min(100, Math.max(0, pct))}%;"></div>
          </div>
        ` : ""}
      `;
    };

    // Multi-file Audio selector — ALWAYS appends so mobile single-select pickers can add multiple files cleanly
    if (uploadAudioInput) {
      uploadAudioInput.addEventListener("change", (e) => {
        const picked = Array.from(e.target.files || []);
        if (picked.length === 0) return;

        // Preserve any active voice recording by moving it into the audio queue
        if (recordedBlob) {
          promoteRecordingToQueue({ silent: true });
        }

        const rejected = [];
        let addedCount = 0;
        const allowPreCompression = autoCompressCheckbox ? autoCompressCheckbox.checked : true;

        for (const file of picked) {
          const check = validateLectureFile(file, "audio", { allowPreCompression });
          if (!check.valid) {
            rejected.push(`${file.name}: ${check.error}`);
            continue;
          }
          const alreadyExists = audioQueue.some(
            (it) => it.file.name === file.name && it.file.size === file.size && it.file.lastModified === file.lastModified
          );
          if (alreadyExists) continue;

          audioQueue.push({
            id: `aq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            file,
            sizeLabel: check.sizeLabel,
            resolvedMime: check.resolvedMime || resolveAudioUploadMime(file),
            title: "",
            customTitle: false,
            duration: 0,
            skipCompress: false,
          });
          addedCount += 1;
        }

        uploadAudioInput.value = "";
        renderAudioQueue();

        if (audioFeedback) {
          if (rejected.length > 0 && audioQueue.length > 0) {
            audioFeedback.style.color = "#b45309";
            audioFeedback.textContent = `⚠️ في القائمة الآن ${audioQueue.length} صوتية، ورُفض ${rejected.length}: ${rejected[0]}`;
          } else if (rejected.length > 0) {
            audioFeedback.style.color = "#dc2626";
            audioFeedback.textContent = rejected[0];
          } else if (audioQueue.length === 1) {
            audioFeedback.style.color = "#059669";
            audioFeedback.textContent = `✔️ جاهز: ${audioQueue[0].file.name} (${audioQueue[0].sizeLabel}) — يمكنكِ الضغط على الزر مجدداً لإضافة صوتية ثانية في نفس المحاضرة.`;
          } else if (audioQueue.length > 1) {
            audioFeedback.style.color = "#059669";
            audioFeedback.textContent = `✔️ تم جمع ${audioQueue.length} صوتيات بنجاح${addedCount > 0 ? ` (+${addedCount})` : ""} — اختاري هل تُنشر داخل محاضرة واحدة أو كمحاضرات مستقلة.`;
          } else {
            audioFeedback.textContent = "";
          }
        }
      });
    }

    // Multi-file Attachment selector (PDF, images, Word, PowerPoint, TXT) — ALWAYS appends
    if (pdfInput) {
      pdfInput.addEventListener("change", (e) => {
        const picked = Array.from(e.target.files || []);
        if (picked.length === 0) return;

        const rejected = [];
        let addedCount = 0;
        for (const file of picked) {
          const check = validateLectureFile(file, "attachment");
          if (!check.valid) {
            rejected.push(`${file.name}: ${check.error}`);
            continue;
          }
          const alreadyExists = attachmentQueue.some(
            (it) => it.file.name === file.name && it.file.size === file.size && it.file.lastModified === file.lastModified
          );
          if (alreadyExists) continue;

          attachmentQueue.push({
            id: `fq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            file,
            sizeLabel: check.sizeLabel,
            resolvedMime: check.resolvedMime || resolveAttachmentUploadMime(file),
          });
          addedCount += 1;
        }

        pdfInput.value = "";
        renderFilesQueue();

        if (pdfFeedback) {
          if (rejected.length > 0 && attachmentQueue.length > 0) {
            pdfFeedback.style.color = "#b45309";
            pdfFeedback.textContent = `⚠️ في القائمة الآن ${attachmentQueue.length} ملف، ورُفض ${rejected.length}: ${rejected[0]}`;
          } else if (rejected.length > 0) {
            pdfFeedback.style.color = "#dc2626";
            pdfFeedback.textContent = rejected[0];
          } else if (attachmentQueue.length === 1) {
            pdfFeedback.style.color = "#059669";
            pdfFeedback.textContent = `✔️ جاهز: ${attachmentQueue[0].file.name} (${attachmentQueue[0].sizeLabel}) — يمكنكِ إضافة ملفات أخرى بنفس الطريقة.`;
          } else if (attachmentQueue.length > 1) {
            pdfFeedback.style.color = "#059669";
            pdfFeedback.textContent = `✔️ تم إرفاق ${attachmentQueue.length} ملفات${addedCount > 0 ? ` (+${addedCount})` : ""} داخل المحاضرة.`;
          } else {
            pdfFeedback.textContent = "";
          }
        }
      });
    }

    // Submit Lecture (Single Multi-Media Lecture OR Split Batch Lectures)
    if (submitBtn) {
      submitBtn.addEventListener("click", async () => {
        const stage = document.getElementById("lecture-target-stage")?.value?.trim();
        const section = document.getElementById("lecture-target-section")?.value?.trim() || null;
        const subject = document.getElementById("lecture-subject")?.value?.trim();
        const baseTitle = titleInput?.value?.trim() || "";
        const desc = document.getElementById("lecture-desc")?.value?.trim() || "";

        if (!stage) {
          this.showToast("يرجى اختيار المرحلة الدراسية المستهدفة", "error");
          return;
        }
        if (!subject) {
          this.showToast("يرجى إدخال اسم المادة الدراسية", "error");
          return;
        }

        // Build effective audio list combining queue + any active recorded preview
        const effectiveAudios = [...audioQueue];
        if (recordedBlob) {
          if (recordedBlob.size > MAX_LECTURE_FILE_BYTES) {
            this.showToast(`حجم التسجيل يتجاوز الحد الأقصى (${MAX_LECTURE_FILE_MB} ميغابايت)`, "error", 5000);
            return;
          }
          const isMp4 = (recordedBlob.type || "").includes("mp4");
          const ext = isMp4 ? "m4a" : "webm";
          const cleanMime = isMp4 ? "audio/mp4" : "audio/webm";
          const num = effectiveAudios.length + 1;
          const voiceFile = new File([recordedBlob], `بصمة_صوتية_${num}.${ext}`, { type: cleanMime });
          effectiveAudios.push({
            id: "rec_live",
            file: voiceFile,
            sizeLabel: formatLectureSize(voiceFile.size),
            resolvedMime: cleanMime,
            title: effectiveAudios.length > 0 ? `البصمة الصوتية ${num}` : "",
            customTitle: effectiveAudios.length > 0,
            duration: recordSeconds,
            skipCompress: true,
          });
        }

        if (effectiveAudios.length === 0 && attachmentQueue.length === 0) {
          this.showToast("يرجى تسجيل بصمة صوتية أو اختيار صوتية/صوتيات أو ملفات مرفقة للدرس", "error");
          return;
        }

        const isSplitMode = effectiveAudios.length > 1 && getMultiAudioMode() === "split";
        if (!isSplitMode && !baseTitle) {
          this.showToast("يرجى كتابة عنوان الدرس أو المحاضرة", "error");
          titleInput?.focus();
          return;
        }

        const supabase = window.getSupabaseClient();
        if (!supabase) {
          this.showToast("خطأ: تعذر الاتصال بالسيرفر", "error");
          return;
        }

        this.showLoading();
        submitBtn.disabled = true;
        submitBtn.textContent = isSplitMode
          ? `جاري نشر ${effectiveAudios.length} محاضرات مستقلة...`
          : "جاري رفع الملفات ونشر المحاضرة...";

        const shouldAutoCompress = autoCompressCheckbox ? autoCompressCheckbox.checked : true;
        const rollbackPaths = [];

        try {
          // 1. Upload all attached files (PDF, images, Word, PPT, TXT)
          const uploadedAttachments = [];
          const totalAtts = attachmentQueue.length;
          for (let j = 0; j < totalAtts; j++) {
            const att = attachmentQueue[j];
            const pct = Math.round(((j + 0.5) / Math.max(1, totalAtts + effectiveAudios.length)) * 100);
            setUploadProgress(true, `📎 جاري رفع الملف (${j + 1} من ${totalAtts}): ${att.file.name}...`, Math.max(6, pct));
            const rawExt = (att.file.name.split(".").pop() || "pdf").toLowerCase().replace(/[^a-z0-9]/g, "") || "pdf";
            const storagePath = buildSafeStoragePath("pdf", att.file.name, rawExt, j);
            const uploadMime = resolveAttachmentUploadMime(att.file);
            await uploadStorageWithRetry(supabase, storagePath, att.file, uploadMime);
            rollbackPaths.push(storagePath);
            uploadedAttachments.push({
              path: storagePath,
              name: att.file.name,
              size: att.file.size,
              mime: uploadMime,
            });
          }

          if (!isSplitMode) {
            // 2A. SINGLE LECTURE MODE (supports 0, 1, or MANY audios + 0, 1, or MANY files in ONE lecture)
            const uploadedAudios = [];
            const totalAudios = effectiveAudios.length;
            let totalOriginalBytes = 0;
            let totalFinalBytes = 0;
            let compressedFilesCount = 0;

            for (let i = 0; i < totalAudios; i++) {
              const item = effectiveAudios[i];
              const partLabel =
                totalAudios > 1
                  ? (item.title?.trim() || deriveAudioPartLabel(item.file.name, i))
                  : (item.customTitle && item.title?.trim() ? item.title.trim() : "");
              const displayLabel = partLabel || item.file.name;

              const basePct = ((totalAtts + i) / Math.max(1, totalAtts + totalAudios)) * 90;
              const spanPct = (1 / Math.max(1, totalAtts + totalAudios)) * 90;

              let fileToUpload = item.file;
              let duration = item.duration || (await extractAudioDuration(item.file));
              let compressionNote = "";

              if (shouldAutoCompress && !item.skipCompress) {
                setUploadProgress(
                  true,
                  `🗜️ جاري فحص وضغط الصوتية (${i + 1} من ${totalAudios}): ${displayLabel}...`,
                  Math.round(basePct + spanPct * 0.15)
                );
                const compRes = await compressLectureAudio(item.file, {
                  durationHint: duration,
                  onProgress: (pct) => {
                    setUploadProgress(
                      true,
                      `🗜️ جاري ضغط الصوتية (${i + 1} من ${totalAudios}): ${displayLabel} — ${pct}%`,
                      Math.round(basePct + spanPct * (0.15 + (pct / 100) * 0.45))
                    );
                  },
                });
                fileToUpload = compRes.file;
                if (compRes.duration > 0) duration = compRes.duration;
                if (compRes.compressed) {
                  compressedFilesCount += 1;
                  compressionNote = ` — بعد الضغط: ${formatLectureSize(compRes.finalSize)} (توفير ${compRes.savedPercent}%)`;
                }
              }

              if (fileToUpload.size > MAX_LECTURE_FILE_BYTES) {
                throw new Error(
                  `حجم الملف «${item.file.name}» (${formatLectureSize(fileToUpload.size)}) لا يزال أكبر من الحد الأقصى (${MAX_LECTURE_FILE_MB} ميغابايت).`
                );
              }

              setUploadProgress(
                true,
                `⬆️ جاري رفع الصوتية (${i + 1} من ${totalAudios}): ${displayLabel}${compressionNote || ` (${formatLectureSize(fileToUpload.size)})`}...`,
                Math.round(basePct + spanPct * 0.72)
              );

              const uploadMime = resolveAudioUploadMime(fileToUpload);
              const fallbackExt = uploadMime === "audio/webm" ? "webm" : uploadMime === "audio/mp4" ? "m4a" : "mp3";
              const storagePath = buildSafeStoragePath("audio", fileToUpload.name, fallbackExt, i);
              await uploadStorageWithRetry(supabase, storagePath, fileToUpload, uploadMime);
              rollbackPaths.push(storagePath);

              uploadedAudios.push({
                path: storagePath,
                title: partLabel,
                duration,
                size: fileToUpload.size,
              });
              totalOriginalBytes += item.file.size;
              totalFinalBytes += fileToUpload.size;
            }

            setUploadProgress(true, "💾 جاري حفظ المحاضرة في قاعدة البيانات...", 94);
            const firstAudio = uploadedAudios[0] || null;
            const firstAttachment = uploadedAttachments[0] || null;

            const { error: insErr } = await supabase.from("class_lectures").insert([{
              stage,
              section,
              subject,
              title: baseTitle,
              description: desc,
              audio_path: firstAudio ? firstAudio.path : null,
              audio_duration: firstAudio ? firstAudio.duration : 0,
              audio_size: firstAudio ? firstAudio.size : 0,
              audio_items: uploadedAudios,
              pdf_path: firstAttachment ? firstAttachment.path : null,
              pdf_name: firstAttachment ? firstAttachment.name : null,
              pdf_size: firstAttachment ? firstAttachment.size : 0,
              attachment_items: uploadedAttachments,
              created_by: this.currentUserId || "المشرف",
            }]);
            if (insErr) throw insErr;

            this._adminSelectedLectureSubject = subject;
            setUploadProgress(false);

            let savingsText = "";
            if (compressedFilesCount > 0 && totalOriginalBytes > totalFinalBytes) {
              const savedPct = Math.round(((totalOriginalBytes - totalFinalBytes) / totalOriginalBytes) * 100);
              savingsText = ` • تم ضغط الصوت وتوفير ${savedPct}% (${formatLectureSize(totalOriginalBytes)} ← ${formatLectureSize(totalFinalBytes)})`;
            }
            const summaryBits = [];
            if (uploadedAudios.length > 1) summaryBits.push(`${uploadedAudios.length} صوتيات`);
            if (uploadedAttachments.length > 1) summaryBits.push(`${uploadedAttachments.length} ملفات`);
            const extraSummary = summaryBits.length > 0 ? ` (${summaryBits.join(" و ")})` : "";

            this.showToast(
              `تم نشر المحاضرة بنجاح${extraSummary} لطالبات ${stage}${savingsText}`,
              "success",
              5500
            );
            if (titleInput) titleInput.value = "";
            const descInput = document.getElementById("lecture-desc");
            if (descInput) descInput.value = "";
            clearAudioQueue();
            clearFilesQueue();
            resetRecorder();
            await this.loadAdminLectures();
          } else {
            // 2B. SPLIT MODE: Publish each audio as its own separate lecture
            const total = effectiveAudios.length;
            const failedItems = [];
            let publishedCount = 0;
            let totalOriginalBytes = 0;
            let totalFinalBytes = 0;
            let compressedFilesCount = 0;
            let attachmentsLinked = false;
            const firstAttachment = uploadedAttachments[0] || null;

            for (let i = 0; i < total; i++) {
              const item = effectiveAudios[i];
              const itemTitle = item.title?.trim() || deriveLectureTitleFromFile(item.file.name, baseTitle, i, total);
              const stepBasePct = (i / total) * 100;
              const stepSpanPct = 100 / total;

              try {
                let fileToUpload = item.file;
                let duration = item.duration || (await extractAudioDuration(item.file));
                let compressionNote = "";

                if (shouldAutoCompress && !item.skipCompress) {
                  setUploadProgress(
                    true,
                    `🗜️ جاري فحص وضغط الصوتية (${i + 1} من ${total}): ${itemTitle}...`,
                    Math.round(stepBasePct + stepSpanPct * 0.1)
                  );
                  const compRes = await compressLectureAudio(item.file, {
                    durationHint: duration,
                    onProgress: (pct) => {
                      setUploadProgress(
                        true,
                        `🗜️ جاري ضغط الصوتية (${i + 1} من ${total}): ${itemTitle} — ${pct}%`,
                        Math.round(stepBasePct + stepSpanPct * (0.1 + (pct / 100) * 0.45))
                      );
                    },
                  });
                  fileToUpload = compRes.file;
                  if (compRes.duration > 0) duration = compRes.duration;
                  if (compRes.compressed) {
                    compressedFilesCount += 1;
                    compressionNote = ` — بعد الضغط: ${formatLectureSize(compRes.finalSize)} (توفير ${compRes.savedPercent}%)`;
                  }
                }

                if (fileToUpload.size > MAX_LECTURE_FILE_BYTES) {
                  throw new Error(
                    `حجم الملف (${formatLectureSize(fileToUpload.size)}) لا يزال أكبر من الحد الأقصى (${MAX_LECTURE_FILE_MB} ميغابايت).`
                  );
                }

                setUploadProgress(
                  true,
                  `⬆️ جاري رفع المحاضرة (${i + 1} من ${total}): ${itemTitle}${compressionNote || ` (${formatLectureSize(fileToUpload.size)})`}...`,
                  Math.round(stepBasePct + stepSpanPct * 0.65)
                );

                const uploadMime = resolveAudioUploadMime(fileToUpload);
                const fallbackExt = uploadMime === "audio/webm" ? "webm" : uploadMime === "audio/mp4" ? "m4a" : "mp3";
                const storagePath = buildSafeStoragePath("audio", fileToUpload.name, fallbackExt, i);
                await uploadStorageWithRetry(supabase, storagePath, fileToUpload, uploadMime);

                const attachFilesHere = !attachmentsLinked && uploadedAttachments.length > 0;
                const audioEntry = { path: storagePath, title: "", duration, size: fileToUpload.size };

                const { error: insErr } = await supabase.from("class_lectures").insert([{
                  stage,
                  section,
                  subject,
                  title: itemTitle,
                  description: desc,
                  audio_path: storagePath,
                  audio_duration: duration,
                  audio_size: fileToUpload.size,
                  audio_items: [audioEntry],
                  pdf_path: attachFilesHere && firstAttachment ? firstAttachment.path : null,
                  pdf_name: attachFilesHere && firstAttachment ? firstAttachment.name : null,
                  pdf_size: attachFilesHere && firstAttachment ? firstAttachment.size : 0,
                  attachment_items: attachFilesHere ? uploadedAttachments : [],
                  created_by: this.currentUserId || "المشرف",
                }]);
                if (insErr) {
                  await supabase.storage.from("lectures_media").remove([storagePath]).catch(() => {});
                  throw insErr;
                }

                if (attachFilesHere) attachmentsLinked = true;
                totalOriginalBytes += item.file.size;
                totalFinalBytes += fileToUpload.size;
                publishedCount += 1;
              } catch (itemErr) {
                console.error(`Failed uploading lecture item #${i + 1}:`, itemErr);
                failedItems.push({ item, error: itemErr?.message || String(itemErr) });
              }
            }

            if (publishedCount === 0 && uploadedAttachments.length > 0) {
              await supabase.storage
                .from("lectures_media")
                .remove(uploadedAttachments.map((a) => a.path))
                .catch(() => {});
            }

            if (publishedCount > 0) {
              this._adminSelectedLectureSubject = subject;
            }

            if (failedItems.length === 0) {
              setUploadProgress(false);
              let savingsText = "";
              if (compressedFilesCount > 0 && totalOriginalBytes > totalFinalBytes) {
                const savedPct = Math.round(((totalOriginalBytes - totalFinalBytes) / totalOriginalBytes) * 100);
                savingsText = ` • تم ضغط الصوت وتوفير ${savedPct}% (${formatLectureSize(totalOriginalBytes)} ← ${formatLectureSize(totalFinalBytes)})`;
              }
              this.showToast(
                `تم نشر ${publishedCount} محاضرات مستقلة بنجاح في مادة ${subject} (${stage})${savingsText}`,
                "success",
                5500
              );
              if (titleInput) titleInput.value = "";
              const descInput = document.getElementById("lecture-desc");
              if (descInput) descInput.value = "";
              clearAudioQueue();
              clearFilesQueue();
              resetRecorder();
              await this.loadAdminLectures();
            } else {
              audioQueue = failedItems.map((f) => f.item);
              resetRecorder();
              if (attachmentsLinked) clearFilesQueue();
              renderAudioQueue();
              const summaryMsg =
                publishedCount > 0
                  ? `تم نشر ${publishedCount} محاضرات بنجاح، وفشل رفع ${failedItems.length} (${failedItems[0].item.file.name}: ${failedItems[0].error}). بقيت الملفات الفاشلة فقط في القائمة لإعادة المحاولة.`
                  : `تعذر رفع الملف (${failedItems[0].item.file.name}): ${failedItems[0].error}`;
              setUploadProgress(true, summaryMsg, 0, true);
              this.showToast(summaryMsg, "error", 6500);
              if (publishedCount > 0) await this.loadAdminLectures();
            }
          }
        } catch (e) {
          console.error("Lecture publish error:", e);
          if (rollbackPaths.length > 0 && !isSplitMode) {
            await supabase.storage.from("lectures_media").remove(rollbackPaths).catch(() => {});
          }
          const msg = e?.message || String(e);
          setUploadProgress(true, "خطأ أثناء النشر: " + msg, 0, true);
          this.showToast("خطأ أثناء النشر: " + msg, "error", 5500);
        } finally {
          this.hideLoading();
          submitBtn.disabled = false;
          updateSubmitLabel();
        }
      });
    }

    document.getElementById("btn-refresh-admin-lectures")?.addEventListener("click", () => this.loadAdminLectures());
    document.getElementById("admin-lectures-filter-stage")?.addEventListener("change", () => this.filterAdminLectures());
    document.getElementById("admin-lectures-search-input")?.addEventListener("input", () => this.filterAdminLectures());
    this.initEditLectureModal(uploadStorageWithRetry, extractAudioDuration);
  }

  initEditLectureModal(uploadStorageWithRetry, extractAudioDuration) {
    const modal = document.getElementById("edit-lecture-modal");
    if (!modal || modal.dataset.bound === "1") return;
    modal.dataset.bound = "1";

    this._editLectureState = {
      existingAudios: [],
      newAudios: [],
      existingFiles: [],
      newFiles: [],
      removedPaths: [],
    };

    const closeBtn = document.getElementById("btn-close-edit-lecture-modal");
    const cancelBtn = document.getElementById("btn-cancel-edit-lecture");
    const saveBtn = document.getElementById("btn-save-edit-lecture");
    const pdfInput = document.getElementById("edit-lecture-pdf-file");
    const pdfFeedback = document.getElementById("edit-lecture-pdf-feedback");
    const existingFilesBox = document.getElementById("edit-lecture-existing-files");
    const newFilesBox = document.getElementById("edit-lecture-new-files-queue");
    const audioInput = document.getElementById("edit-lecture-audio-file");
    const audioFeedback = document.getElementById("edit-lecture-audio-feedback");
    const existingAudiosBox = document.getElementById("edit-lecture-existing-audios");
    const newAudiosBox = document.getElementById("edit-lecture-new-audios-queue");
    const autoCompressCb = document.getElementById("edit-lecture-auto-compress");
    const statusBox = document.getElementById("edit-lecture-status");

    const closeModal = () => {
      modal.style.display = "none";
      if (statusBox) {
        statusBox.style.display = "none";
        statusBox.innerHTML = "";
      }
    };

    const setStatus = (visible, text = "", pct = 0, isError = false) => {
      if (!statusBox) return;
      if (!visible) {
        statusBox.style.display = "none";
        statusBox.innerHTML = "";
        return;
      }
      statusBox.style.display = "block";
      statusBox.style.background = isError ? "rgba(220, 38, 38, 0.09)" : "rgba(37, 99, 235, 0.08)";
      statusBox.style.border = `1px solid ${isError ? "rgba(220, 38, 38, 0.35)" : "rgba(37, 99, 235, 0.3)"}`;
      statusBox.style.color = isError ? "#b91c1c" : "var(--primary-color)";
      statusBox.innerHTML = `
        <div style="margin-bottom: ${pct > 0 ? "0.4rem" : "0"};">${escapeHtml(text)}</div>
        ${pct > 0 ? `<div class="lecture-upload-progress-track"><div class="lecture-upload-progress-fill" style="width: ${Math.min(100, Math.max(0, pct))}%;"></div></div>` : ""}
      `;
    };

    this._renderEditLectureMediaLists = () => {
      const st = this._editLectureState;
      const totalAudios = st.existingAudios.length + st.newAudios.length;

      // 1. Existing attachments
      if (existingFilesBox) {
        if (st.existingFiles.length === 0) {
          existingFilesBox.innerHTML = `<div style="font-size: 0.8rem; color: var(--text-muted);">لا توجد ملفات مرفقة حالياً — يمكنكِ إرفاق ملف أو عدة ملفات بالزر أدناه.</div>`;
        } else {
          existingFilesBox.innerHTML = st.existingFiles.map((f, idx) => `
            <div class="lecture-queue-item">
              <div class="lecture-queue-item-top">
                <span class="lecture-queue-index">${idx + 1}</span>
                <span class="lecture-queue-filename" title="${escapeHtml(f.name)}">${getAttachmentIcon(f.name, f.mime)} ${escapeHtml(f.name)}</span>
                <span class="lecture-queue-size">${formatLectureSize(f.size || 0)}</span>
                <button type="button" class="lecture-queue-remove-btn" data-edit-rm-existing-file="${idx}" title="حذف هذا الملف">✕</button>
              </div>
            </div>
          `).join("");
          existingFilesBox.querySelectorAll("[data-edit-rm-existing-file]").forEach((btn) => {
            btn.addEventListener("click", (e) => {
              const i = Number(e.currentTarget.dataset.editRmExistingFile);
              const removed = st.existingFiles.splice(i, 1)[0];
              if (removed?.path) st.removedPaths.push(removed.path);
              this._renderEditLectureMediaLists();
            });
          });
        }
      }

      // 2. Newly queued attachments
      if (newFilesBox) {
        if (st.newFiles.length === 0) {
          newFilesBox.style.display = "none";
          newFilesBox.innerHTML = "";
        } else {
          newFilesBox.style.display = "flex";
          newFilesBox.innerHTML = st.newFiles.map((item, idx) => `
            <div class="lecture-queue-item">
              <div class="lecture-queue-item-top">
                <span class="lecture-queue-index">+${idx + 1}</span>
                <span class="lecture-queue-filename" title="${escapeHtml(item.file.name)}">${getAttachmentIcon(item.file.name, item.resolvedMime)} ${escapeHtml(item.file.name)}</span>
                <span class="lecture-queue-size">${escapeHtml(item.sizeLabel)}</span>
                <button type="button" class="lecture-queue-remove-btn" data-edit-rm-new-file="${item.id}" title="إلغاء إضافة الملف">✕</button>
              </div>
            </div>
          `).join("");
          newFilesBox.querySelectorAll("[data-edit-rm-new-file]").forEach((btn) => {
            btn.addEventListener("click", (e) => {
              const rid = e.currentTarget.dataset.editRmNewFile;
              st.newFiles = st.newFiles.filter((it) => it.id !== rid);
              if (st.newFiles.length === 0 && pdfFeedback) pdfFeedback.textContent = "";
              this._renderEditLectureMediaLists();
            });
          });
        }
      }

      // 3. Existing audio tracks
      if (existingAudiosBox) {
        if (st.existingAudios.length === 0) {
          existingAudiosBox.innerHTML = `<div style="font-size: 0.8rem; color: var(--text-muted);">لا توجد صوتيات محفوظة حالياً — يمكنكِ إضافة صوتية أو عدة صوتيات أدناه.</div>`;
        } else {
          existingAudiosBox.innerHTML = st.existingAudios.map((a, idx) => `
            <div class="lecture-queue-item">
              <div class="lecture-queue-item-top">
                <span class="lecture-queue-index">${idx + 1}</span>
                <span class="lecture-queue-filename">🎙️ ${escapeHtml(a.title || `الصوتية ${idx + 1}`)}${a.duration ? ` • ${formatLectureDuration(a.duration)}` : ""}</span>
                <span class="lecture-queue-size">${formatLectureSize(a.size || 0)}</span>
                <button type="button" class="lecture-queue-remove-btn" data-edit-rm-existing-audio="${idx}" title="حذف هذه الصوتية">✕</button>
              </div>
              ${totalAudios > 1 ? `
                <input type="text" class="text-input lecture-queue-title-input" data-edit-existing-audio-title="${idx}" value="${escapeHtml(a.title || "")}" placeholder="عنوان الصوتية ${idx + 1} (اختياري)...">
              ` : ""}
            </div>
          `).join("");
          existingAudiosBox.querySelectorAll("[data-edit-rm-existing-audio]").forEach((btn) => {
            btn.addEventListener("click", (e) => {
              const i = Number(e.currentTarget.dataset.editRmExistingAudio);
              const removed = st.existingAudios.splice(i, 1)[0];
              if (removed?.path) st.removedPaths.push(removed.path);
              this._renderEditLectureMediaLists();
            });
          });
          existingAudiosBox.querySelectorAll("[data-edit-existing-audio-title]").forEach((inp) => {
            inp.addEventListener("input", (e) => {
              const i = Number(e.currentTarget.dataset.editExistingAudioTitle);
              if (st.existingAudios[i]) st.existingAudios[i].title = e.currentTarget.value;
            });
          });
        }
      }

      // 4. Newly queued audio tracks
      if (newAudiosBox) {
        if (st.newAudios.length === 0) {
          newAudiosBox.style.display = "none";
          newAudiosBox.innerHTML = "";
        } else {
          newAudiosBox.style.display = "flex";
          newAudiosBox.innerHTML = st.newAudios.map((item, idx) => {
            const num = st.existingAudios.length + idx + 1;
            return `
              <div class="lecture-queue-item">
                <div class="lecture-queue-item-top">
                  <span class="lecture-queue-index">+${idx + 1}</span>
                  <span class="lecture-queue-filename" title="${escapeHtml(item.file.name)}">🎙️ ${escapeHtml(item.file.name)}</span>
                  <span class="lecture-queue-size">${escapeHtml(item.sizeLabel)}</span>
                  <button type="button" class="lecture-queue-remove-btn" data-edit-rm-new-audio="${item.id}" title="إلغاء إضافة الصوتية">✕</button>
                </div>
                ${totalAudios > 1 ? `
                  <input type="text" class="text-input lecture-queue-title-input" data-edit-new-audio-title="${item.id}" value="${escapeHtml(item.title)}" placeholder="عنوان الصوتية ${num} (اختياري)...">
                ` : ""}
              </div>
            `;
          }).join("");
          newAudiosBox.querySelectorAll("[data-edit-rm-new-audio]").forEach((btn) => {
            btn.addEventListener("click", (e) => {
              const rid = e.currentTarget.dataset.editRmNewAudio;
              st.newAudios = st.newAudios.filter((it) => it.id !== rid);
              if (st.newAudios.length === 0 && audioFeedback) audioFeedback.textContent = "";
              this._renderEditLectureMediaLists();
            });
          });
          newAudiosBox.querySelectorAll("[data-edit-new-audio-title]").forEach((inp) => {
            inp.addEventListener("input", (e) => {
              const tid = e.currentTarget.dataset.editNewAudioTitle;
              const target = st.newAudios.find((it) => it.id === tid);
              if (target) target.title = e.currentTarget.value;
            });
          });
        }
      }
    };

    closeBtn?.addEventListener("click", closeModal);
    cancelBtn?.addEventListener("click", closeModal);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });

    // Multi-file append in edit modal
    pdfInput?.addEventListener("change", () => {
      const picked = Array.from(pdfInput.files || []);
      if (picked.length === 0) return;
      const st = this._editLectureState;
      const rejected = [];
      for (const f of picked) {
        const check = validateLectureFile(f, "attachment");
        if (!check.valid) {
          rejected.push(`${f.name}: ${check.error}`);
          continue;
        }
        const dup = st.newFiles.some(
          (it) => it.file.name === f.name && it.file.size === f.size && it.file.lastModified === f.lastModified
        );
        if (dup) continue;
        st.newFiles.push({
          id: `ef_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          file: f,
          sizeLabel: check.sizeLabel,
          resolvedMime: check.resolvedMime || resolveAttachmentUploadMime(f),
        });
      }
      pdfInput.value = "";
      this._renderEditLectureMediaLists();
      if (pdfFeedback) {
        if (rejected.length > 0) {
          pdfFeedback.style.color = st.newFiles.length > 0 ? "#b45309" : "#dc2626";
          pdfFeedback.textContent = rejected[0];
        } else if (st.newFiles.length > 0) {
          pdfFeedback.style.color = "#059669";
          pdfFeedback.textContent = `✔️ جاهز لإضافة ${st.newFiles.length} ${st.newFiles.length === 1 ? "ملف جديد" : "ملفات جديدة"} عند الحفظ.`;
        }
      }
    });

    // Multi-audio append in edit modal
    audioInput?.addEventListener("change", () => {
      const picked = Array.from(audioInput.files || []);
      if (picked.length === 0) return;
      const st = this._editLectureState;
      const allowPreCompression = autoCompressCb ? autoCompressCb.checked : true;
      const rejected = [];
      for (const f of picked) {
        const check = validateLectureFile(f, "audio", { allowPreCompression });
        if (!check.valid) {
          rejected.push(`${f.name}: ${check.error}`);
          continue;
        }
        const dup = st.newAudios.some(
          (it) => it.file.name === f.name && it.file.size === f.size && it.file.lastModified === f.lastModified
        );
        if (dup) continue;
        const idx = st.existingAudios.length + st.newAudios.length;
        st.newAudios.push({
          id: `ea_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          file: f,
          sizeLabel: check.sizeLabel,
          resolvedMime: check.resolvedMime || resolveAudioUploadMime(f),
          title: deriveAudioPartLabel(f.name, idx),
        });
      }
      audioInput.value = "";
      this._renderEditLectureMediaLists();
      if (audioFeedback) {
        if (rejected.length > 0) {
          audioFeedback.style.color = st.newAudios.length > 0 ? "#b45309" : "#dc2626";
          audioFeedback.textContent = rejected[0];
        } else if (st.newAudios.length > 0) {
          audioFeedback.style.color = "#059669";
          audioFeedback.textContent = `✔️ جاهز لإضافة ${st.newAudios.length} ${st.newAudios.length === 1 ? "صوتية جديدة" : "صوتيات جديدة"} عند الحفظ.`;
        }
      }
    });

    saveBtn?.addEventListener("click", async () => {
      const id = document.getElementById("edit-lecture-id")?.value?.trim();
      const stage = document.getElementById("edit-lecture-stage")?.value?.trim();
      const section = document.getElementById("edit-lecture-section")?.value?.trim() || null;
      const subject = document.getElementById("edit-lecture-subject")?.value?.trim();
      const title = document.getElementById("edit-lecture-title")?.value?.trim();
      const description = document.getElementById("edit-lecture-desc")?.value?.trim() || "";

      if (!id || !stage || !subject || !title) {
        this.showToast("يرجى تعبئة المرحلة والمادة وعنوان المحاضرة", "error");
        return;
      }

      const supabase = window.getSupabaseClient();
      if (!supabase) {
        this.showToast("خطأ: تعذر الاتصال بالسيرفر", "error");
        return;
      }

      const st = this._editLectureState;
      const newlyUploadedPaths = [];

      saveBtn.disabled = true;
      saveBtn.textContent = "جاري حفظ التعديلات...";
      this.showLoading();

      try {
        // 1. Upload newly added files
        const uploadedNewFiles = [];
        for (let j = 0; j < st.newFiles.length; j++) {
          const item = st.newFiles[j];
          setStatus(true, `📎 جاري رفع الملف (${j + 1} من ${st.newFiles.length}): ${item.file.name}...`, 15 + Math.round(((j + 1) / Math.max(1, st.newFiles.length)) * 20));
          const rawExt = (item.file.name.split(".").pop() || "pdf").toLowerCase().replace(/[^a-z0-9]/g, "") || "pdf";
          const storagePath = buildSafeStoragePath("pdf", item.file.name, rawExt, j);
          const uploadMime = resolveAttachmentUploadMime(item.file);
          await uploadStorageWithRetry(supabase, storagePath, item.file, uploadMime);
          newlyUploadedPaths.push(storagePath);
          uploadedNewFiles.push({
            path: storagePath,
            name: item.file.name,
            size: item.file.size,
            mime: uploadMime,
          });
        }

        // 2. Compress & upload newly added audio tracks
        const uploadedNewAudios = [];
        const shouldAutoCompress = autoCompressCb ? autoCompressCb.checked : true;
        for (let i = 0; i < st.newAudios.length; i++) {
          const item = st.newAudios[i];
          const basePct = 35 + Math.round((i / Math.max(1, st.newAudios.length)) * 50);
          const spanPct = Math.round(50 / Math.max(1, st.newAudios.length));

          let fileToUpload = item.file;
          let duration = await extractAudioDuration(item.file);
          if (shouldAutoCompress) {
            setStatus(true, `🗜️ جاري ضغط الصوتية (${i + 1} من ${st.newAudios.length}): ${item.file.name}...`, basePct);
            const compRes = await compressLectureAudio(item.file, {
              durationHint: duration,
              onProgress: (pct) =>
                setStatus(
                  true,
                  `🗜️ جاري ضغط الصوتية (${i + 1} من ${st.newAudios.length}) — ${pct}%`,
                  basePct + Math.round((pct / 100) * spanPct * 0.65)
                ),
            });
            fileToUpload = compRes.file;
            if (compRes.duration > 0) duration = compRes.duration;
          }
          if (fileToUpload.size > MAX_LECTURE_FILE_BYTES) {
            throw new Error(`حجم الصوت «${item.file.name}» (${formatLectureSize(fileToUpload.size)}) يتجاوز الحد الأقصى (${MAX_LECTURE_FILE_MB} ميغابايت).`);
          }
          setStatus(true, `⬆️ جاري رفع الصوتية (${i + 1} من ${st.newAudios.length}) (${formatLectureSize(fileToUpload.size)})...`, basePct + Math.round(spanPct * 0.8));
          const uploadMime = resolveAudioUploadMime(fileToUpload);
          const fallbackExt = uploadMime === "audio/webm" ? "webm" : uploadMime === "audio/mp4" ? "m4a" : "mp3";
          const audioPath = buildSafeStoragePath("audio", fileToUpload.name, fallbackExt, i);
          await uploadStorageWithRetry(supabase, audioPath, fileToUpload, uploadMime);
          newlyUploadedPaths.push(audioPath);
          uploadedNewAudios.push({
            path: audioPath,
            title: String(item.title || "").trim(),
            duration,
            size: fileToUpload.size,
          });
        }

        const finalAudios = [
          ...st.existingAudios.map((a) => ({
            path: a.path,
            title: String(a.title || "").trim(),
            duration: Number(a.duration) || 0,
            size: Number(a.size) || 0,
          })),
          ...uploadedNewAudios,
        ];
        const finalFiles = [...st.existingFiles, ...uploadedNewFiles];

        const firstAudio = finalAudios[0] || null;
        const firstFile = finalFiles[0] || null;

        const updatePayload = {
          stage,
          section,
          subject,
          title,
          description,
          audio_items: finalAudios,
          audio_path: firstAudio ? firstAudio.path : null,
          audio_duration: firstAudio ? firstAudio.duration : 0,
          audio_size: firstAudio ? firstAudio.size : 0,
          attachment_items: finalFiles,
          pdf_path: firstFile ? firstFile.path : null,
          pdf_name: firstFile ? firstFile.name : null,
          pdf_size: firstFile ? firstFile.size : 0,
          updated_at: new Date().toISOString(),
        };

        setStatus(true, "💾 جاري تحديث بيانات المحاضرة...", 94);
        const { error: updErr } = await supabase
          .from("class_lectures")
          .update(updatePayload)
          .eq("id", id);
        if (updErr) throw updErr;

        // Clean up removed storage files ONLY AFTER DB update succeeds
        const activePaths = new Set([...finalAudios.map((a) => a.path), ...finalFiles.map((f) => f.path)]);
        const pathsToDelete = Array.from(new Set(st.removedPaths)).filter((p) => p && !activePaths.has(p));
        if (pathsToDelete.length > 0) {
          await supabase.storage.from("lectures_media").remove(pathsToDelete).catch(() => {});
        }

        this._adminSelectedLectureSubject = subject;
        closeModal();
        this.showToast("تم حفظ تعديلات المحاضرة بنجاح ✅", "success", 3500);
        await this.loadAdminLectures();
      } catch (err) {
        console.error("Edit lecture error:", err);
        if (newlyUploadedPaths.length > 0) {
          await supabase.storage.from("lectures_media").remove(newlyUploadedPaths).catch(() => {});
        }
        const msg = err?.message || String(err);
        setStatus(true, "تعذر حفظ التعديلات: " + msg, 0, true);
        this.showToast("خطأ أثناء التعديل: " + msg, "error", 5000);
      } finally {
        this.hideLoading();
        saveBtn.disabled = false;
        saveBtn.textContent = "💾 حفظ التعديلات";
      }
    });
  }

  openEditLectureModal(id) {
    const lecture = this._adminLecturesCache?.find((l) => l.id === id);
    const modal = document.getElementById("edit-lecture-modal");
    if (!lecture || !modal) return;

    this._pauseAllLectureAudios();
    document.getElementById("edit-lecture-id").value = lecture.id;
    const stageEl = document.getElementById("edit-lecture-stage");
    if (stageEl) stageEl.value = lecture.stage || "المرحلة الأولى";
    const sectionEl = document.getElementById("edit-lecture-section");
    if (sectionEl) sectionEl.value = lecture.section || "";
    const subjectEl = document.getElementById("edit-lecture-subject");
    if (subjectEl) subjectEl.value = lecture.subject || "";
    const titleEl = document.getElementById("edit-lecture-title");
    if (titleEl) titleEl.value = lecture.title || "";
    const descEl = document.getElementById("edit-lecture-desc");
    if (descEl) descEl.value = lecture.description || "";

    this._editLectureState = {
      existingAudios: getLectureAudioItems(lecture).map((a) => ({ ...a })),
      newAudios: [],
      existingFiles: getLectureAttachmentItems(lecture).map((f) => ({ ...f })),
      newFiles: [],
      removedPaths: [],
    };
    if (typeof this._renderEditLectureMediaLists === "function") {
      this._renderEditLectureMediaLists();
    }

    const pdfInput = document.getElementById("edit-lecture-pdf-file");
    const pdfFb = document.getElementById("edit-lecture-pdf-feedback");
    const audioInput = document.getElementById("edit-lecture-audio-file");
    const audioFb = document.getElementById("edit-lecture-audio-feedback");
    const statusBox = document.getElementById("edit-lecture-status");
    if (pdfInput) pdfInput.value = "";
    if (pdfFb) pdfFb.textContent = "";
    if (audioInput) audioInput.value = "";
    if (audioFb) audioFb.textContent = "";
    if (statusBox) {
      statusBox.style.display = "none";
      statusBox.innerHTML = "";
    }

    modal.style.display = "flex";
  }

  _getLectureSubjectIcon(subject) {
    const s = String(subject || "");
    if (s.includes("فقه")) return "📖";
    if (s.includes("عقائد") || s.includes("عقيدة")) return "🕌";
    if (s.includes("منطق")) return "🧠";
    if (s.includes("أخلاق") || s.includes("اخلاق")) return "🌿";
    if (s.includes("نحو") || s.includes("بلاغة")) return "✍️";
    if (s.includes("قرآن") || s.includes("قران") || s.includes("تلاوة") || s.includes("تفسير") || s.includes("تفسر")) return "📿";
    if (s.includes("سيرة")) return "📜";
    if (s.includes("خطابة")) return "🎙️";
    return "📚";
  }

  async loadAdminLectures() {
    const container = document.getElementById("admin-lectures-list-container");
    if (!container) return;
    const supabase = window.getSupabaseClient();
    if (!supabase) return;

    container.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">جاري تحميل المحاضرات...</p>`;

    try {
      const { data, error } = await supabase
        .from("class_lectures")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;
      this._adminLecturesCache = data || [];
      this.filterAdminLectures();
    } catch (e) {
      console.error("Failed to load admin lectures:", e);
      container.innerHTML = `<p class="text-danger text-center" style="padding: 1rem 0;">تعذر تحميل المحاضرات: ${escapeHtml(e.message || String(e))}</p>`;
    }
  }

  filterAdminLectures() {
    const container = document.getElementById("admin-lectures-list-container");
    const tabsContainer = document.getElementById("admin-lectures-subject-tabs");
    if (!container || !this._adminLecturesCache) return;

    const stageFilter = document.getElementById("admin-lectures-filter-stage")?.value || "";
    const query = document.getElementById("admin-lectures-search-input")?.value?.trim()?.toLowerCase() || "";

    const stageFiltered = this._adminLecturesCache.filter((l) => {
      if (stageFilter && l.stage !== stageFilter) return false;
      return true;
    });

    const groups = groupLecturesBySubject(stageFiltered);
    const availableSubjects = groups.map((g) => g.subject);

    // Default to first subject folder so subjects stay cleanly separated (unless user explicitly picks "all" or searches)
    if (
      this._adminSelectedLectureSubject !== "all" &&
      (!this._adminSelectedLectureSubject || !availableSubjects.includes(this._adminSelectedLectureSubject))
    ) {
      this._adminSelectedLectureSubject = availableSubjects[0] || "all";
    }

    const activeSubject = query ? "all" : this._adminSelectedLectureSubject;

    if (tabsContainer) {
      if (groups.length === 0) {
        tabsContainer.innerHTML = "";
      } else {
        tabsContainer.innerHTML = `
          ${groups.map((g) => `
            <button type="button" class="lecture-subject-pill ${activeSubject === g.subject ? "active" : ""}" data-admin-subject="${escapeHtml(g.subject)}">
              ${this._getLectureSubjectIcon(g.subject)} ${escapeHtml(g.subject)} <span class="lecture-pill-count">${g.count}</span>
            </button>
          `).join("")}
          <button type="button" class="lecture-subject-pill ${activeSubject === "all" ? "active" : ""}" data-admin-subject="all">
            📚 جميع المواد <span class="lecture-pill-count">${stageFiltered.length}</span>
          </button>
        `;

        tabsContainer.querySelectorAll("[data-admin-subject]").forEach((btn) => {
          btn.addEventListener("click", (e) => {
            this._adminSelectedLectureSubject = e.currentTarget.dataset.adminSubject;
            const searchEl = document.getElementById("admin-lectures-search-input");
            if (searchEl && searchEl.value) searchEl.value = "";
            this.filterAdminLectures();
          });
        });
      }
    }

    this._pauseAllLectureAudios();

    const filtered = stageFiltered.filter((l) => {
      const subj = String(l.subject || "").trim() || "مواد عامة";
      if (activeSubject !== "all" && subj !== activeSubject) return false;
      if (query) {
        const t = (l.title || "").toLowerCase();
        const s = subj.toLowerCase();
        const d = (l.description || "").toLowerCase();
        if (!t.includes(query) && !s.includes(query) && !d.includes(query)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      container.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">لا توجد محاضرات تطابق التصفية الحالية.</p>`;
      return;
    }

    container.innerHTML = filtered.map((l) => {
      const createdDate = l.created_at ? new Date(l.created_at).toLocaleDateString("ar-EG") : "";
      const audioItems = getLectureAudioItems(l);
      const attachmentItems = getLectureAttachmentItems(l);
      const totalAudioBytes = audioItems.reduce((s, a) => s + (Number(a.size) || 0), 0);
      const totalFilesBytes = attachmentItems.reduce((s, f) => s + (Number(f.size) || 0), 0);
      const audioMetaHtml =
        audioItems.length === 1
          ? `<span>🎙️ بصمة صوتية (${totalAudioBytes ? formatLectureSize(totalAudioBytes) : "غير محدد"})</span>`
          : audioItems.length > 1
            ? `<span>🎙️ <strong>${audioItems.length} صوتيات</strong> (${formatLectureSize(totalAudioBytes)})</span>`
            : "";
      const filesMetaHtml =
        attachmentItems.length === 1
          ? `<span>${getAttachmentIcon(attachmentItems[0].name, attachmentItems[0].mime)} ${escapeHtml(attachmentItems[0].name)} (${totalFilesBytes ? formatLectureSize(totalFilesBytes) : "غير محدد"})</span>`
          : attachmentItems.length > 1
            ? `<span>📎 <strong>${attachmentItems.length} ملفات مرفقة</strong> (${formatLectureSize(totalFilesBytes)})</span>`
            : "";

      return `
        <div class="lecture-card" data-lecture-id="${l.id}">
          <div class="lecture-card-header">
            <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
              <span class="lecture-subject-tag">${this._getLectureSubjectIcon(l.subject)} ${escapeHtml(l.subject)}</span>
              <span style="font-weight: 800; font-size: 0.95rem; color: var(--text-main);">${escapeHtml(l.title)}</span>
              <span style="font-size: 0.8rem; color: var(--text-muted); background: var(--bg-hover); padding: 2px 8px; border-radius: 10px;">${escapeHtml(l.stage)}${l.section ? ` / شعبة ${escapeHtml(l.section)}` : ""}</span>
            </div>
            <div style="display: flex; align-items: center; gap: 0.4rem; flex-shrink: 0;">
              <button type="button" class="btn-edit-lecture" data-edit-id="${l.id}">تعديل ✏️</button>
              <button type="button" class="btn-danger btn-delete-lecture" data-id="${l.id}" style="padding: 0.3rem 0.75rem; font-size: 0.8rem; border-radius: 6px;">حذف 🗑️</button>
            </div>
          </div>
          ${l.description ? `<p style="font-size: 0.85rem; color: var(--text-muted); margin: 0.4rem 0;">${escapeHtml(l.description)}</p>` : ""}
          <div style="display: flex; gap: 1rem; align-items: center; font-size: 0.8rem; color: var(--text-muted); margin-top: 0.5rem; flex-wrap: wrap;">
            <span>📅 ${createdDate}</span>
            ${audioMetaHtml}
            ${filesMetaHtml}
          </div>
          <div class="admin-lecture-preview-bar">
            <button type="button" class="btn-preview-admin-lecture" data-preview-id="${l.id}">
              👁️ معاينة وسماع المحاضرة كما تظهر للطالبات
            </button>
          </div>
          <div class="admin-lecture-preview-slot" data-preview-slot="${l.id}" style="display: none;"></div>
        </div>
      `;
    }).join("");

    container.querySelectorAll(".btn-edit-lecture").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const id = e.currentTarget.dataset.editId;
        this.openEditLectureModal(id);
      });
    });

    container.querySelectorAll(".btn-preview-admin-lecture").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const button = e.currentTarget;
        const id = button.dataset.previewId;
        const slot = container.querySelector(`.admin-lecture-preview-slot[data-preview-slot="${id}"]`);
        if (!slot) return;

        const isOpen = slot.style.display === "block";
        if (isOpen) {
          slot.querySelectorAll(".voice-hidden-audio").forEach((a) => {
            if (!a.paused) {
              try { a.pause(); } catch (_) {}
            }
          });
          slot.style.display = "none";
          slot.innerHTML = "";
          button.classList.remove("active");
          button.textContent = "👁️ معاينة وسماع المحاضرة كما تظهر للطالبات";
          return;
        }

        const lecture = this._adminLecturesCache?.find((item) => item.id === id);
        if (!lecture) return;

        slot.innerHTML = `
          <div class="admin-student-preview-frame">
            <div class="admin-student-preview-badge">👩‍🎓 معاينة مباشرة كما تراها وتسمعها الطالبات</div>
            ${this._buildStudentLectureCardHtml(lecture, { isPreview: true })}
          </div>
        `;
        slot.style.display = "block";
        button.classList.add("active");
        button.textContent = "✕ إغلاق المعاينة";
        this._bindLectureMediaControls(slot, { trackStudentProgress: false });
      });
    });

    container.querySelectorAll(".btn-delete-lecture").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        const id = e.currentTarget.dataset.id;
        if (!confirm("هل أنت متأكد من رغبتك بحذف هذه المحاضرة؟")) return;
        await this.deleteLecture(id);
      });
    });
  }

  async deleteLecture(id) {
    const supabase = window.getSupabaseClient();
    if (!supabase) return;
    this.showLoading();
    try {
      const lecture = this._adminLecturesCache?.find((l) => l.id === id);
      const storagePaths = collectLectureStoragePaths(lecture);
      const { error } = await supabase.from("class_lectures").delete().eq("id", id);
      if (error) throw error;
      if (storagePaths.length > 0) {
        await supabase.storage.from("lectures_media").remove(storagePaths).catch(() => {});
      }
      this.showToast("تم حذف المحاضرة بنجاح", "success");
      await this.loadAdminLectures();
    } catch (e) {
      this.showToast("خطأ أثناء الحذف: " + (e.message || e), "error");
    } finally {
      this.hideLoading();
    }
  }

  // ====================================================================
  // STUDENT LECTURE HUB (SEPARATE SUBJECT FOLDERS & FULL AUDIO CONTROLS)
  // ====================================================================
  _pauseAllLectureAudios() {
    document.querySelectorAll(".voice-hidden-audio").forEach((audioEl) => {
      if (!audioEl.paused) {
        try { audioEl.pause(); } catch (_) {}
      }
    });
  }

  initStudentLectures() {
    document.getElementById("btn-student-menu-attendance")?.addEventListener("click", () => this.showStudentPortalSection("attendance"));
    document.getElementById("btn-student-menu-exams")?.addEventListener("click", () => this.showStudentPortalSection("exams"));
    document.getElementById("btn-student-menu-lectures")?.addEventListener("click", () => this.showStudentPortalSection("lectures"));
    document.querySelectorAll("[data-back-student-menu]").forEach((b) => b.addEventListener("click", () => this.showStudentPortalSection("menu")));
    const btnExams = document.getElementById("btn-subtab-exams");
    const btnLectures = document.getElementById("btn-subtab-lectures");
    const examsSection = document.getElementById("student-portal-exams-section");
    const lecturesSection = document.getElementById("student-portal-lectures-section");

    if (btnExams && btnLectures) {
      btnExams.addEventListener("click", () => {
        this._pauseAllLectureAudios();
        btnExams.classList.add("active");
        btnExams.style.background = "var(--primary-color)";
        btnExams.style.color = "white";

        btnLectures.classList.remove("active");
        btnLectures.style.background = "transparent";
        btnLectures.style.color = "var(--text-main)";

        if (examsSection) examsSection.style.display = "block";
        if (lecturesSection) lecturesSection.style.display = "none";
      });

      btnLectures.addEventListener("click", async () => {
        btnLectures.classList.add("active");
        btnLectures.style.background = "var(--primary-color)";
        btnLectures.style.color = "white";

        btnExams.classList.remove("active");
        btnExams.style.background = "transparent";
        btnExams.style.color = "var(--text-main)";

        if (examsSection) examsSection.style.display = "none";
        if (lecturesSection) lecturesSection.style.display = "block";

        await this.loadStudentLectures();
      });
    }
  }

  async loadStudentLectures() {
    if (!this.currentStudent) return;
    const container = document.getElementById("student-lectures-container");
    const stagePill = document.getElementById("student-lecture-stage-pill");
    if (!container) return;

    const studentStage = this.currentStudent.stage;
    if (stagePill) stagePill.textContent = studentStage || "المرحلة الدراسية";

    container.innerHTML = `<p class="text-muted text-center" style="padding: 2rem 0;">جاري تحميل المحاضرات الخاصة بمرحلتكِ...</p>`;

    const supabase = window.getSupabaseClient();
    if (!supabase) return;

    try {
      let lectures = [];
      const { data: rpcData, error: rpcErr } = await supabase.rpc("rpc_get_student_lectures", {
        p_member_number: this.currentStudent.memberNumber,
        p_student_name: this.currentStudent.studentName,
      });

      if (!rpcErr && Array.isArray(rpcData)) {
        lectures = rpcData;
      } else {
        const { data: queryData, error: qErr } = await supabase
          .from("class_lectures")
          .select("*")
          .eq("stage", studentStage)
          .order("created_at", { ascending: false });
        if (qErr) throw qErr;
        lectures = queryData || [];
      }

      this._studentLecturesCache = lectures;
      this._studentSelectedSubject = null; // Always start on separate subject folders
      this.renderStudentLectures(lectures);
    } catch (e) {
      console.error("Student lectures fetch failed:", e);
      container.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">لا توجد محاضرات متاحة حالياً لمرحلتكِ الدراسية.</p>`;
    }
  }

  renderStudentLectures(lectures) {
    const container = document.getElementById("student-lectures-container");
    const filtersContainer = document.getElementById("student-lecture-subject-filters");
    if (!container) return;

    this._pauseAllLectureAudios();

    if (!lectures || lectures.length === 0) {
      if (filtersContainer) {
        filtersContainer.style.display = "none";
        filtersContainer.innerHTML = "";
      }
      container.innerHTML = `<p class="text-muted text-center" style="padding: 2rem 0;">لا توجد محاضرات منشورة لمرحلتكِ حالياً.</p>`;
      return;
    }

    const groups = groupLecturesBySubject(lectures);
    const progressMap = loadLectureProgressMap(this.currentStudent);
    const selectedSubject = this._studentSelectedSubject;

    // View 1: Dedicated Subject Folders (Fiqh alone, Aqa'id alone, Mantiq alone...)
    if (!selectedSubject || !groups.some((g) => g.subject === selectedSubject)) {
      this._studentSelectedSubject = null;
      if (filtersContainer) {
        filtersContainer.style.display = "none";
        filtersContainer.innerHTML = "";
      }

      const lastInProgress = findLastInProgressLecture(lectures, progressMap);
      const continueBannerHtml = lastInProgress
        ? `
          <div class="lecture-continue-banner">
            <div>
              <div style="font-size: 0.78rem; font-weight: 800; color: var(--primary-color);">⏱️ متابعة من حيث توقفتِ</div>
              <div style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin-top: 2px;">
                ${this._getLectureSubjectIcon(lastInProgress.lecture.subject)} ${escapeHtml(lastInProgress.lecture.subject)} — ${escapeHtml(lastInProgress.lecture.title)}
              </div>
              <div style="font-size: 0.78rem; color: var(--text-muted); margin-top: 2px;">
                آخر موضع محفوظ: <strong>${formatLectureDuration(lastInProgress.progress.currentTime)}</strong>${lastInProgress.progress.duration > 0 ? ` / ${formatLectureDuration(lastInProgress.progress.duration)}` : ""}
              </div>
            </div>
            <button type="button" class="lecture-continue-btn" id="btn-continue-last-lecture" data-subject="${escapeHtml(lastInProgress.lecture.subject)}" data-lecture-id="${lastInProgress.lecture.id}">
              ▶ إكمال الدرس
            </button>
          </div>
        `
        : "";

      container.innerHTML = `
        ${continueBannerHtml}
        <div class="lecture-folders-intro">
          <span>📂 اختاري المادة الدراسية لتصفّح دروسها بشكل مستقل:</span>
          <input type="text" id="student-lectures-global-search" class="form-control lecture-inline-search" placeholder="🔍 أو ابحثي سريعاً باسم الدرس في كل المواد...">
        </div>
        <div id="student-subject-folders-grid" class="lecture-folders-grid">
          ${groups.map((g) => {
            const latestDate = g.latestAt ? new Date(g.latestAt).toLocaleDateString("ar-EG") : "";
            const stats = getLecturesCompletionStats(g.lectures, progressMap);
            return `
              <button type="button" class="lecture-folder-card" data-open-subject="${escapeHtml(g.subject)}">
                <div class="lecture-folder-top">
                  <span class="lecture-folder-icon">${this._getLectureSubjectIcon(g.subject)}</span>
                  <span class="lecture-folder-count">${g.count} ${g.count === 1 ? "درس" : g.count === 2 ? "درسان" : g.count <= 10 ? "دروس" : "درساً"}</span>
                </div>
                <div class="lecture-folder-title">${escapeHtml(g.subject)}</div>
                <div class="lecture-folder-meta">
                  ${g.audioCount > 0 ? `<span>🎙️ ${g.audioCount} صوتية</span>` : ""}
                  ${g.pdfCount > 0 ? `<span>📎 ${g.pdfCount} ${g.pdfCount === 1 ? "ملف" : "ملفات"}</span>` : ""}
                  ${latestDate ? `<span>📅 ${latestDate}</span>` : ""}
                </div>
                ${stats.completedCount > 0 || stats.inProgressCount > 0 ? `
                  <div class="lecture-folder-progress">
                    <div class="lecture-folder-progress-text">
                      <span>✅ ${stats.completedCount} / ${stats.total} تم الاستماع</span>
                      <span>${stats.percent}%</span>
                    </div>
                    <div class="lecture-folder-progress-track">
                      <div class="lecture-folder-progress-fill" style="width: ${stats.percent}%;"></div>
                    </div>
                  </div>
                ` : ""}
                <div class="lecture-folder-cta">فتح دروس المادة ←</div>
              </button>
            `;
          }).join("")}
        </div>
        <div id="student-global-search-results" style="display: none; flex-direction: column; gap: 1rem;"></div>
      `;

      document.getElementById("btn-continue-last-lecture")?.addEventListener("click", (e) => {
        const subj = e.currentTarget.dataset.subject;
        const lecId = e.currentTarget.dataset.lectureId;
        this._studentSelectedSubject = subj;
        this._scrollToLectureId = lecId;
        this.renderStudentLectures(lectures);
      });

      container.querySelectorAll("[data-open-subject]").forEach((card) => {
        card.addEventListener("click", (e) => {
          this._studentSelectedSubject = e.currentTarget.dataset.openSubject;
          this.renderStudentLectures(lectures);
        });
      });

      const globalSearch = document.getElementById("student-lectures-global-search");
      const foldersGrid = document.getElementById("student-subject-folders-grid");
      const searchResults = document.getElementById("student-global-search-results");
      if (globalSearch && foldersGrid && searchResults) {
        globalSearch.addEventListener("input", () => {
          const q = globalSearch.value.trim().toLowerCase();
          if (!q) {
            this._pauseAllLectureAudios();
            foldersGrid.style.display = "grid";
            searchResults.style.display = "none";
            searchResults.innerHTML = "";
            return;
          }
          const matches = lectures.filter((l) => {
            const t = (l.title || "").toLowerCase();
            const s = (l.subject || "").toLowerCase();
            const d = (l.description || "").toLowerCase();
            return t.includes(q) || s.includes(q) || d.includes(q);
          });
          foldersGrid.style.display = "none";
          searchResults.style.display = "flex";
          if (matches.length === 0) {
            searchResults.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">لا توجد دروس تطابق البحث «${escapeHtml(q)}».</p>`;
          } else {
            this.renderStudentLecturesList(matches, searchResults);
          }
        });
      }
      return;
    }

    // View 2: Inside a specific subject folder
    const currentGroup = groups.find((g) => g.subject === selectedSubject);
    const subjectStats = getLecturesCompletionStats(currentGroup.lectures, progressMap);
    if (filtersContainer) {
      filtersContainer.style.display = "flex";
      filtersContainer.innerHTML = `
        <button type="button" class="lecture-back-btn" id="btn-student-lectures-back">→ العودة للمواد</button>
        ${groups.map((g) => `
          <button type="button" class="lecture-subject-pill ${g.subject === selectedSubject ? "active" : ""}" data-subject="${escapeHtml(g.subject)}">
            ${this._getLectureSubjectIcon(g.subject)} ${escapeHtml(g.subject)} <span class="lecture-pill-count">${g.count}</span>
          </button>
        `).join("")}
      `;

      document.getElementById("btn-student-lectures-back")?.addEventListener("click", () => {
        this._studentSelectedSubject = null;
        this.renderStudentLectures(lectures);
      });

      filtersContainer.querySelectorAll(".lecture-subject-pill").forEach((pill) => {
        pill.addEventListener("click", (e) => {
          this._studentSelectedSubject = e.currentTarget.dataset.subject;
          this.renderStudentLectures(lectures);
        });
      });
    }

    container.innerHTML = `
      <div class="lecture-subject-banner">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; flex-wrap: wrap;">
          <div style="display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap;">
            <span style="font-size: 1.4rem;">${this._getLectureSubjectIcon(currentGroup.subject)}</span>
            <div>
              <div style="font-weight: 800; font-size: 1.05rem; color: var(--primary-color);">دروس مادة ${escapeHtml(currentGroup.subject)}</div>
              <div id="student-subject-completion-text" style="font-size: 0.8rem; color: var(--text-muted);">
                ${currentGroup.count} محاضرة متاحة • ✅ تم الاستماع لـ <strong>${subjectStats.completedCount}</strong> من ${subjectStats.total} (${subjectStats.percent}%)
              </div>
            </div>
          </div>
        </div>
        <input type="text" id="student-subject-lecture-search" class="form-control lecture-inline-search" placeholder="ابحثي داخل دروس ${escapeHtml(currentGroup.subject)}...">
      </div>
      <div id="student-subject-lectures-items" style="display: flex; flex-direction: column; gap: 1rem;"></div>
    `;

    const itemsEl = document.getElementById("student-subject-lectures-items");
    this.renderStudentLecturesList(currentGroup.lectures, itemsEl);

    if (this._scrollToLectureId) {
      const targetCard = itemsEl?.querySelector(`.lecture-card[data-lecture-id="${this._scrollToLectureId}"]`);
      this._scrollToLectureId = null;
      if (targetCard) {
        setTimeout(() => targetCard.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
      }
    }

    const subjectSearch = document.getElementById("student-subject-lecture-search");
    if (subjectSearch && itemsEl) {
      subjectSearch.addEventListener("input", () => {
        const q = subjectSearch.value.trim().toLowerCase();
        const filtered = !q
          ? currentGroup.lectures
          : currentGroup.lectures.filter((l) => {
              const t = (l.title || "").toLowerCase();
              const d = (l.description || "").toLowerCase();
              return t.includes(q) || d.includes(q);
            });
        this._pauseAllLectureAudios();
        if (filtered.length === 0) {
          itemsEl.innerHTML = `<p class="text-muted text-center" style="padding: 1.5rem 0;">لا توجد دروس تطابق البحث في مادة ${escapeHtml(currentGroup.subject)}.</p>`;
        } else {
          this.renderStudentLecturesList(filtered, itemsEl);
        }
      });
    }
  }

  _updateCurrentSubjectCompletionBanner() {
    const el = document.getElementById("student-subject-completion-text");
    if (!el || !this._studentLecturesCache || !this._studentSelectedSubject) return;
    const subjectLectures = this._studentLecturesCache.filter(
      (l) => (String(l.subject || "").trim() || "مواد عامة") === this._studentSelectedSubject
    );
    const stats = getLecturesCompletionStats(subjectLectures, loadLectureProgressMap(this.currentStudent));
    el.innerHTML = `${stats.total} محاضرة متاحة • ✅ تم الاستماع لـ <strong>${stats.completedCount}</strong> من ${stats.total} (${stats.percent}%)`;
  }

  _buildStudentLectureCardHtml(l, { isPreview = false } = {}) {
    const createdDate = l.created_at ? new Date(l.created_at).toLocaleDateString("ar-EG") : "";
    const audioItems = getLectureAudioItems(l);
    const attachmentItems = getLectureAttachmentItems(l);

    const progress = !isPreview ? getLectureProgress(this.currentStudent, l.id) : null;
    const isCompleted = Boolean(progress?.completed);
    const resumeSec = !isPreview ? getResumeSeconds(progress) : 0;

    const playersHtml = audioItems.map((audioItem, idx) => {
      const trackKey = audioItems.length === 1 ? l.id : `${l.id}::${idx}`;
      const trackProgress = !isPreview ? getLectureProgress(this.currentStudent, trackKey) : null;
      const trackCompleted = Boolean(trackProgress?.completed || isCompleted);
      const trackResumeSec = !isPreview ? getResumeSeconds(trackProgress) : 0;
      const trackDur = Number(audioItem.duration) || Number(trackProgress?.duration) || 0;
      const initialPct =
        trackResumeSec > 0 && trackDur > 0
          ? Math.max(0, Math.min(100, (trackResumeSec / trackDur) * 100))
          : 0;
      const trackHeaderHtml =
        audioItems.length > 1
          ? `
            <div class="voice-track-header">
              <span class="voice-track-title">🎙️ الصوتية ${idx + 1}${audioItem.title ? ` — ${escapeHtml(audioItem.title)}` : ""}</span>
              <span class="voice-track-meta">
                ${trackCompleted ? "✅ تم الاستماع" : (trackResumeSec > 0 ? `⏱️ ${formatLectureDuration(trackResumeSec)}` : "")}${trackDur > 0 ? ` • ${formatLectureDuration(trackDur)}` : ""}
              </span>
            </div>
          `
          : "";

      return `
        <div class="custom-voice-player" oncontextmenu="return false;" ondragstart="return false;" data-lecture-id="${l.id}" data-progress-key="${escapeHtml(trackKey)}" data-track-count="${audioItems.length}" data-track-index="${idx}" data-audio-path="${escapeHtml(audioItem.path)}" data-audio-duration="${trackDur}" data-resume-at="${trackResumeSec}" style="${idx > 0 ? "margin-top: 0.65rem;" : ""}">
          ${trackHeaderHtml}
          <div class="voice-controls-row">
            <button type="button" class="voice-play-btn" aria-label="تشغيل المحاضرة" title="تشغيل / إيقاف مؤقت">
              <svg class="icon-play" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
              <svg class="icon-pause" style="display:none;" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>
              <span class="icon-loading voice-spinner" style="display:none;"></span>
            </button>
            <button type="button" class="voice-skip-btn voice-rewind-btn" aria-label="ترجيع 15 ثانية" title="ترجيع ${AUDIO_SKIP_SECONDS} ثانية">
              <span>↺</span><span dir="ltr">-${AUDIO_SKIP_SECONDS}ث</span>
            </button>
            <button type="button" class="voice-skip-btn voice-forward-btn" aria-label="تقديم 15 ثانية" title="تقديم ${AUDIO_SKIP_SECONDS} ثانية">
              <span dir="ltr">+${AUDIO_SKIP_SECONDS}ث</span><span>↻</span>
            </button>
            <div style="flex: 1;"></div>
            <button type="button" class="voice-speed-pill" title="تغيير سرعة الصوت">1x</button>
          </div>
          <div class="voice-progress-box">
            <input type="range" class="voice-seek-slider" min="0" max="1000" value="${Math.round(initialPct * 10)}" step="1" dir="rtl" aria-label="شريط تقديم وترجيع الصوت" style="--progress: ${initialPct}%;">
            <div class="voice-time-row">
              <span class="voice-time-current">${formatLectureDuration(trackResumeSec)}</span>
              <span class="voice-time-total">${trackDur > 0 ? formatLectureDuration(trackDur) : "--:--"}</span>
            </div>
          </div>
          ${idx === audioItems.length - 1 ? `
            <div class="voice-protection-note">
              🔒 بصمة صوتية تعليمية خاصة بحوزة أم البنين - لا يجوز شرعاً أو نظاماً مشاركتها خارج التطبيق
            </div>
          ` : ""}
          <audio class="voice-hidden-audio" preload="none" playsinline controlsList="nodownload noplaybackrate"></audio>
        </div>
      `;
    }).join("");

    const attachmentsHtml =
      attachmentItems.length > 0
        ? `
          <div class="lecture-attachments-list">
            ${attachmentItems.map((att) => `
              <button type="button" class="btn-pdf-attachment" data-pdf-path="${escapeHtml(att.path)}" data-file-name="${escapeHtml(att.name)}">
                ${getAttachmentIcon(att.name, att.mime)} ${escapeHtml(att.name)} <span style="opacity: 0.78; font-size: 0.75rem;">(${formatLectureSize(att.size)})</span>
              </button>
            `).join("")}
          </div>
        `
        : "";

    return `
      <div class="lecture-card ${isCompleted ? "lecture-card-completed" : ""}" data-lecture-id="${l.id}">
        <div class="lecture-card-header">
          <div>
            <div style="display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
              <span class="lecture-subject-tag">${this._getLectureSubjectIcon(l.subject)} ${escapeHtml(l.subject)}</span>
              ${audioItems.length > 1 ? `<span class="lecture-media-count-chip">🎙️ ${audioItems.length} صوتيات</span>` : ""}
              ${attachmentItems.length > 1 ? `<span class="lecture-media-count-chip">📎 ${attachmentItems.length} ملفات</span>` : ""}
            </div>
            <h3 style="margin: 0.4rem 0 0.2rem 0; font-size: 1.05rem; font-weight: 800; color: var(--text-main);">${escapeHtml(l.title)}</h3>
            <span style="font-size: 0.78rem; color: var(--text-muted);">📅 تاريخ النشر: ${createdDate}</span>
          </div>
          ${!isPreview ? `
            <div class="lecture-status-strip">
              <span class="lecture-resume-badge" style="display: ${!isCompleted && resumeSec > 0 ? "inline-flex" : "none"};">
                ⏱️ متابعة من ${formatLectureDuration(resumeSec)}
              </span>
              <button type="button" class="lecture-done-toggle-btn ${isCompleted ? "is-completed" : ""}" data-toggle-done-id="${l.id}" title="تبديل حالة الاستماع للدرس">
                ${isCompleted ? "✅ تم الاستماع" : "☑️ تحديد كمستمع"}
              </button>
            </div>
          ` : ""}
        </div>

        ${l.description ? `<p style="font-size: 0.88rem; color: var(--text-muted); line-height: 1.6; margin: 0.4rem 0 0.8rem 0;">${escapeHtml(l.description)}</p>` : ""}

        ${playersHtml}
        ${attachmentsHtml}
      </div>
    `;
  }

  renderStudentLecturesList(lectures, targetContainer = null) {
    const container = targetContainer || document.getElementById("student-lectures-container");
    if (!container) return;

    container.innerHTML = lectures.map((l) => this._buildStudentLectureCardHtml(l, { isPreview: false })).join("");
    this._bindLectureMediaControls(container, { trackStudentProgress: true });
  }

  _bindLectureMediaControls(container, { trackStudentProgress = false } = {}) {
    if (!container) return;

    const resolveLectureMediaUrl = async (path) => {
      const supabase = window.getSupabaseClient();
      if (!supabase || !path) return "";
      const { data, error } = await supabase.storage
        .from("lectures_media")
        .createSignedUrl(path, LECTURE_SIGNED_URL_TTL);
      if (!error && data?.signedUrl) return data.signedUrl;
      const { data: pubData } = supabase.storage.from("lectures_media").getPublicUrl(path);
      return pubData?.publicUrl || "";
    };

    const syncCardProgressBadges = (cardEl, entry) => {
      if (!cardEl || !entry) return;
      const doneBtn = cardEl.querySelector(".lecture-done-toggle-btn");
      const resumeBadge = cardEl.querySelector(".lecture-resume-badge");
      const completed = Boolean(entry.completed);
      const resumeSec = getResumeSeconds(entry);

      cardEl.classList.toggle("lecture-card-completed", completed);
      if (doneBtn) {
        doneBtn.classList.toggle("is-completed", completed);
        doneBtn.textContent = completed ? "✅ تم الاستماع" : "☑️ تحديد كمستمع";
      }
      if (resumeBadge) {
        if (!completed && resumeSec > 0) {
          resumeBadge.style.display = "inline-flex";
          resumeBadge.textContent = `⏱️ متابعة من ${formatLectureDuration(resumeSec)}`;
        } else {
          resumeBadge.style.display = "none";
        }
      }
      this._updateCurrentSubjectCompletionBanner();
    };

    // Bind manual "تم الاستماع" toggle buttons for students
    if (trackStudentProgress) {
      container.querySelectorAll(".lecture-done-toggle-btn").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          const id = e.currentTarget.dataset.toggleDoneId;
          const cardEl = e.currentTarget.closest(".lecture-card");
          const current = getLectureProgress(this.currentStudent, id);
          const nextEntry = setLectureCompleted(this.currentStudent, id, !current?.completed);
          syncCardProgressBadges(cardEl, nextEntry);
        });
      });
    }

    // Bind protected audio players with rock-solid pause/play, -15s/+15s skip, touch drag scrubbing & auto-resume
    container.querySelectorAll(".custom-voice-player").forEach((playerEl) => {
      const cardEl = playerEl.closest(".lecture-card");
      const lectureId = playerEl.dataset.lectureId || cardEl?.dataset.lectureId || "";
      const progressKey = playerEl.dataset.progressKey || lectureId;
      const trackCount = Math.max(1, Number(playerEl.dataset.trackCount) || 1);
      const trackMetaEl = playerEl.querySelector(".voice-track-meta");
      const playBtn = playerEl.querySelector(".voice-play-btn");
      const playIcon = playerEl.querySelector(".icon-play");
      const pauseIcon = playerEl.querySelector(".icon-pause");
      const loadingIcon = playerEl.querySelector(".icon-loading");
      const rewindBtn = playerEl.querySelector(".voice-rewind-btn");
      const forwardBtn = playerEl.querySelector(".voice-forward-btn");
      const slider = playerEl.querySelector(".voice-seek-slider");
      const currentText = playerEl.querySelector(".voice-time-current");
      const totalText = playerEl.querySelector(".voice-time-total");
      const speedBtn = playerEl.querySelector(".voice-speed-pill");
      const audio = playerEl.querySelector(".voice-hidden-audio");
      const audioPath = playerEl.dataset.audioPath;
      const storedDuration = Number(playerEl.dataset.audioDuration) || 0;

      let isLoaded = false;
      let isLoadingUrl = false;
      let loadPromise = null;
      let wantPlay = false;
      let isSeeking = false;
      let hasRetriedSignedUrl = false;
      let pendingResumeSec = trackStudentProgress ? (Number(playerEl.dataset.resumeAt) || 0) : 0;
      let lastSavedAtMs = 0;
      const speeds = [1, 1.25, 1.5, 2];
      let speedIdx = 0;

      const getEffectiveDuration = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
        try {
          if (audio.seekable && audio.seekable.length > 0) {
            const end = audio.seekable.end(audio.seekable.length - 1);
            if (Number.isFinite(end) && end > 0) return Math.max(end, storedDuration);
          }
        } catch (_) {}
        try {
          if (audio.buffered && audio.buffered.length > 0) {
            const end = audio.buffered.end(audio.buffered.length - 1);
            if (Number.isFinite(end) && end > 0) return Math.max(end, storedDuration);
          }
        } catch (_) {}
        return storedDuration;
      };

      const persistProgress = ({ forceCompleted = false, overrideCurrent = null, throttled = false } = {}) => {
        if (!trackStudentProgress || !lectureId) return;
        const now = Date.now();
        if (throttled && now - lastSavedAtMs < 3000) return;
        lastSavedAtMs = now;
        const cur = overrideCurrent !== null ? overrideCurrent : (Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
        const dur = getEffectiveDuration();
        const entry = saveLecturePlaybackPosition(this.currentStudent, progressKey, cur, dur, { forceCompleted });

        if (trackCount === 1) {
          if (entry) syncCardProgressBadges(cardEl, entry);
          return;
        }

        // Update individual track header badge
        if (trackMetaEl && entry) {
          const trackResume = getResumeSeconds(entry);
          const statusPart = entry.completed
            ? "✅ تم الاستماع"
            : trackResume > 0
              ? `⏱️ ${formatLectureDuration(trackResume)}`
              : "";
          const durPart = dur > 0 ? `${statusPart ? " • " : ""}${formatLectureDuration(dur)}` : "";
          trackMetaEl.textContent = `${statusPart}${durPart}`;
        }

        // Sync parent lecture status (only auto-complete parent once ALL tracks are finished)
        const fullMap = loadLectureProgressMap(this.currentStudent);
        let allDone = true;
        for (let k = 0; k < trackCount; k++) {
          if (!fullMap[`${lectureId}::${k}`]?.completed) {
            allDone = false;
            break;
          }
        }
        const parentEntry = allDone
          ? setLectureCompleted(this.currentStudent, lectureId, true)
          : saveLecturePlaybackPosition(this.currentStudent, lectureId, cur, dur, {
              forceCompleted: false,
              allowAutoComplete: false,
            });
        if (parentEntry) syncCardProgressBadges(cardEl, parentEntry);
      };

      const syncUiState = () => {
        if (!playBtn) return;
        const showLoading = isLoadingUrl && wantPlay;
        const isPlayingNow = !audio.paused && !audio.ended;
        if (loadingIcon) loadingIcon.style.display = showLoading ? "inline-block" : "none";
        if (playIcon) playIcon.style.display = !showLoading && !isPlayingNow ? "block" : "none";
        if (pauseIcon) pauseIcon.style.display = !showLoading && isPlayingNow ? "block" : "none";
        playBtn.setAttribute("aria-label", isPlayingNow ? "إيقاف مؤقت" : "تشغيل المحاضرة");
      };

      const updateProgressDisplay = (overrideCurrent = null) => {
        const dur = getEffectiveDuration();
        const cur = overrideCurrent !== null ? overrideCurrent : (Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
        if (currentText) currentText.textContent = formatLectureDuration(cur);
        if (totalText && dur > 0) totalText.textContent = formatLectureDuration(dur);
        if (slider && dur > 0) {
          const pct = Math.max(0, Math.min(100, (cur / dur) * 100));
          if (overrideCurrent === null) {
            slider.value = String(Math.round(pct * 10));
          }
          slider.style.setProperty("--progress", `${pct}%`);
        }
      };

      const applyPendingResumeIfAny = () => {
        if (pendingResumeSec < 5) return;
        const dur = getEffectiveDuration();
        const target = dur > 0 ? Math.min(Math.max(0, dur - 3), pendingResumeSec) : pendingResumeSec;
        pendingResumeSec = 0;
        if (target >= 5) {
          try { audio.currentTime = target; } catch (_) {}
          updateProgressDisplay(target);
        }
      };

      const ensureLoaded = async () => {
        if (isLoaded && audio.src) return true;
        if (loadPromise) return loadPromise;
        isLoadingUrl = true;
        syncUiState();
        loadPromise = (async () => {
          try {
            const url = await resolveLectureMediaUrl(audioPath);
            if (!url) return false;
            audio.src = url;
            audio.load();
            isLoaded = true;
            return true;
          } finally {
            isLoadingUrl = false;
            loadPromise = null;
            syncUiState();
          }
        })();
        return loadPromise;
      };

      const seekToSeconds = async (targetSec) => {
        pendingResumeSec = 0;
        if (!isLoaded) {
          const ok = await ensureLoaded();
          if (!ok) return;
        }
        const applySeek = () => {
          const dur = getEffectiveDuration();
          const clamped = dur > 0 ? Math.max(0, Math.min(dur, targetSec)) : Math.max(0, targetSec);
          try {
            audio.currentTime = clamped;
          } catch (_) {}
          updateProgressDisplay(clamped);
          persistProgress({ overrideCurrent: clamped });
        };
        if (audio.readyState >= 1) {
          applySeek();
        } else {
          audio.addEventListener("loadedmetadata", applySeek, { once: true });
        }
      };

      speedBtn?.addEventListener("click", () => {
        speedIdx = (speedIdx + 1) % speeds.length;
        const newSpeed = speeds[speedIdx];
        audio.playbackRate = newSpeed;
        speedBtn.textContent = `${newSpeed}x`;
      });

      playBtn?.addEventListener("click", async () => {
        if (!audio.paused || wantPlay) {
          wantPlay = false;
          audio.pause();
          persistProgress();
          syncUiState();
          return;
        }

        document.querySelectorAll(".voice-hidden-audio").forEach((otherAudio) => {
          if (otherAudio !== audio && !otherAudio.paused) {
            otherAudio.pause();
          }
        });

        wantPlay = true;
        syncUiState();

        const ok = await ensureLoaded();
        if (!ok || !wantPlay) {
          if (!ok) {
            wantPlay = false;
            this.showToast("تعذر تحميل رابط الصوت. تحققي من الإنترنت وحاولي مجدداً.", "error");
          }
          syncUiState();
          return;
        }

        if (pendingResumeSec >= 5) {
          if (audio.readyState >= 1) {
            applyPendingResumeIfAny();
          } else {
            audio.addEventListener("loadedmetadata", applyPendingResumeIfAny, { once: true });
          }
        }

        audio.playbackRate = speeds[speedIdx];
        try {
          await audio.play();
        } catch (err) {
          if (err?.name !== "AbortError") {
            wantPlay = false;
            console.error("Audio play failed:", err);
            this.showToast("تعذر تشغيل هذا الملف الصوتي على جهازكِ حالياً.", "error", 4000);
          }
        }
        syncUiState();
      });

      rewindBtn?.addEventListener("click", async () => {
        const baseCur = isLoaded ? audio.currentTime : (pendingResumeSec || 0);
        const target = computeSeekTarget(baseCur, getEffectiveDuration(), -AUDIO_SKIP_SECONDS, storedDuration);
        await seekToSeconds(target);
      });

      forwardBtn?.addEventListener("click", async () => {
        const baseCur = isLoaded ? audio.currentTime : (pendingResumeSec || 0);
        const target = computeSeekTarget(baseCur, getEffectiveDuration(), AUDIO_SKIP_SECONDS, storedDuration);
        await seekToSeconds(target);
      });

      slider?.addEventListener("input", () => {
        isSeeking = true;
        pendingResumeSec = 0;
        const val = Number(slider.value) || 0;
        const pct = Math.max(0, Math.min(100, val / 10));
        slider.style.setProperty("--progress", `${pct}%`);
        const dur = getEffectiveDuration();
        if (dur > 0 && currentText) {
          currentText.textContent = formatLectureDuration((pct / 100) * dur);
        }
      });

      const commitSliderSeek = async (force = false) => {
        if (!force && !isSeeking) return;
        const val = Number(slider?.value) || 0;
        const ratio = Math.max(0, Math.min(1, val / 1000));
        isSeeking = false;
        pendingResumeSec = 0;
        if (!isLoaded) {
          const ok = await ensureLoaded();
          if (!ok) return;
        }
        const applyAfterMeta = () => {
          const dur = getEffectiveDuration();
          if (dur > 0) {
            const target = ratio * dur;
            try { audio.currentTime = target; } catch (_) {}
            updateProgressDisplay(target);
            persistProgress({ overrideCurrent: target });
          }
        };
        if (audio.readyState >= 1) {
          applyAfterMeta();
        } else {
          audio.addEventListener("loadedmetadata", applyAfterMeta, { once: true });
        }
      };

      slider?.addEventListener("change", () => commitSliderSeek(true));
      slider?.addEventListener("pointerup", () => commitSliderSeek(false));
      slider?.addEventListener("touchend", () => commitSliderSeek(false));

      audio.addEventListener("play", () => {
        wantPlay = true;
        syncUiState();
      });
      audio.addEventListener("playing", () => {
        isLoadingUrl = false;
        syncUiState();
      });
      audio.addEventListener("pause", () => {
        wantPlay = false;
        if (isLoaded && !audio.ended) persistProgress();
        syncUiState();
      });
      audio.addEventListener("waiting", () => {
        if (wantPlay && loadingIcon && playIcon && pauseIcon) {
          loadingIcon.style.display = "inline-block";
          playIcon.style.display = "none";
          pauseIcon.style.display = "none";
        }
      });
      audio.addEventListener("canplay", syncUiState);
      audio.addEventListener("loadedmetadata", () => {
        if (pendingResumeSec >= 5 && wantPlay) applyPendingResumeIfAny();
        else if (pendingResumeSec < 5) updateProgressDisplay();
      });
      audio.addEventListener("durationchange", () => {
        if (pendingResumeSec < 5) updateProgressDisplay();
      });
      audio.addEventListener("timeupdate", () => {
        if (!isSeeking) {
          updateProgressDisplay();
          if (!audio.paused && audio.currentTime >= 5) {
            persistProgress({ throttled: true });
          }
        }
      });
      audio.addEventListener("ended", () => {
        wantPlay = false;
        syncUiState();
        if (slider) {
          slider.value = "0";
          slider.style.setProperty("--progress", "0%");
        }
        if (currentText) currentText.textContent = "00:00";
        persistProgress({ forceCompleted: true, overrideCurrent: 0 });
      });

      audio.addEventListener("error", async () => {
        if (!isLoaded || hasRetriedSignedUrl) {
          wantPlay = false;
          isLoadingUrl = false;
          syncUiState();
          return;
        }
        hasRetriedSignedUrl = true;
        const resumeAt = audio.currentTime || 0;
        const freshUrl = await resolveLectureMediaUrl(audioPath);
        if (!freshUrl) {
          wantPlay = false;
          syncUiState();
          return;
        }
        audio.src = freshUrl;
        audio.addEventListener(
          "loadedmetadata",
          () => {
            const dur = getEffectiveDuration();
            if (resumeAt > 0 && dur > 0 && resumeAt < dur) {
              audio.currentTime = resumeAt;
            }
            if (wantPlay) audio.play().catch(() => {});
          },
          { once: true }
        );
      });
    });

    // Bind attachment buttons (PDF, images, Word, PowerPoint, TXT) with signed URL
    container.querySelectorAll(".btn-pdf-attachment").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        const filePath = e.currentTarget.dataset.pdfPath;
        if (!filePath) return;

        this.showToast("جاري فتح الملف المرفق...", "info");
        try {
          const url = await resolveLectureMediaUrl(filePath);
          if (url) window.open(url, "_blank");
        } catch (err) {
          this.showToast("تعذر فتح الملف: " + err.message, "error");
        }
      });
    });
  }
}


// Helpers
function escapeHtml(text) {
  if (text === null || text === undefined) return "";
  return text
    .toString()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// قيمة نصية آمنة داخل onclick="..." (تمنع حقن الشيفرة عبر الأسماء التي يكتبها الزوار)
function jsArg(value) {
  return escapeHtml(JSON.stringify(value === undefined ? null : value));
}

function toLocalDatetimeString(date) {
  const tzoffset = date.getTimezoneOffset() * 60000;
  const localISOTime = new Date(date.getTime() - tzoffset)
    .toISOString()
    .slice(0, 16);
  return localISOTime;
}

function copyTextFallback(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (e) {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

window.copyTextSafe = function (text) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(() => true, () => copyTextFallback(text));
  }
  return Promise.resolve(copyTextFallback(text));
};

window.copyToClipboard = function (text) {
  window.copyTextSafe(text).then((ok) => {
    alert(ok ? " تم نسخ الرابط المباشر للامتحان بنجاح! شاركه مع طلابك الآن." : "تعذر النسخ تلقائياً، انسخ الرابط يدوياً: " + text);
  });
};

document.addEventListener("DOMContentLoaded", () => {
  window.app = new AppViewManager();
});
