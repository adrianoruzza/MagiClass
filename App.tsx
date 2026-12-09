
import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';

import ScheduleView from './components/ScheduleView';
import AssignmentModal from './components/AssignmentModal';
import AddLessonModal from './components/AddLessonModal';
import EditLessonModal from './components/EditLessonModal';
import StartDateModal from './components/StartDateModal';
import DayStatusModal from './components/DayStatusModal';
import BackupModal from './components/BackupModal';
import GuideModal from './components/GuideModal';
import EditTimeModal from './components/EditTimeModal';
import RecessModal from './components/RecessModal';
import SubjectManagerModal from './components/SubjectManagerModal';
import MonthPickerModal from './components/MonthPickerModal';
import HoursSettingsModal from './components/HoursSettingsModal';
import SettingsMenuModal from './components/SettingsMenuModal';
import SearchModal from './components/SearchModal';
import TaskDatabaseModal from './components/TaskDatabaseModal';
import RemainingHoursModal from './components/RemainingHoursModal';
import ClassFilterModal from './components/ClassFilterModal';
import ProvisionalScheduleModal from './components/ProvisionalScheduleModal';
import QuickRestoreConfirmModal, { QuickRestoreModalState } from './components/QuickRestoreConfirmModal';

import { INITIAL_SCHEDULE, INITIAL_NOTES, DAYS, DAYS_SIX, TIME_SLOTS as DEFAULT_TIME_SLOTS, DEFAULT_DURATIONS, DEFAULT_SUBJECTS, INITIAL_CLASSES, LAST_BACKUP_STORAGE_KEY, APP_VERSION } from './constants';
import { Lesson, LessonNote, DayOfWeek, SpecialDay, SpecialDayType, Recess, Subject, ClassEntity, SchoolClosure, TaskTemplate, SchoolYear, ProvisionalSchedulePeriod, LinkedSubjectGroup, RepeatMode } from './types';
import { 
  isWeekInProvisionalPeriod, 
  isDateInProvisionalPeriod, 
  getProvisionalPeriodForDate, 
  getMondayFromDateStr,
  getMondayDateStrFromDate,
  getLocalDateString,
  syncProvisionalPeriodsWithSchedule,
  reallocateLessonNotesForPeriods
} from './utils/provisionalSchedule';
import { getMatchingSubjectNames } from './utils/subjectLinks';
import {
  performSelectiveRestore,
  performSafeCompleteBackupRecovery,
  inspectBackupData,
  DetectedYearSummary,
  extractBackupTimestamp
} from './utils/backupRestore';
import { applyLessonRepetition, isDisposizioneLesson } from './utils/repetitionUtils';
import { findNoteIndexForLesson, normalizeNoteDate, hasMeaningfulNoteContent } from './utils/noteLookup';
import {
  LocalAppState,
  LocalDbWriteResult,
  PersistenceStatusInfo,
  initAndLoadLocalDatabase,
  saveAppStateToLocalDb,
  flushAppStateMirrorSync,
  createLocalSnapshot,
  getSnapshotById,
  safeSetLocalStorageItem,
  readAtomicMirrorFromLocalStorage,
  subscribeToCrossTabStateUpdates,
  computeStateContentHash,
  hasUnsavedLocalChanges,
  computeUserDataRichnessScore,
  isLikelyDefaultEmptyState
} from './utils/localDatabase';
import {
  BackupTrackedPreferences,
  computeBackupTrackedHash,
  getLastBackedUpStateHash,
  saveLastBackedUpStateHash,
  saveQuickBackupToLocalFolder,
  getSavedBackupDirectoryStatus,
  findLatestValidBackupInSavedDirectory,
  configureBackupDirectory,
  isFileSystemAccessSupported
} from './utils/deviceBackup';
import {
  ActiveModalScreen,
  ScrollContainerKey,
  ScrollPositionsMap,
  UI_SESSION_SCHEMA_VERSION,
  UiSessionState,
  createUiSessionPersister,
  formatLocalDateString,
  loadLastUiSession,
  reconcileSessionWithAppData
} from './utils/sessionState';

// --- HELPER FUNCTIONS ---

const getMondayDateStr = getMondayDateStrFromDate;
const getLocalDateStr = getLocalDateString;

const safeSetLocalStorage = (key: string, value: string) => {
  const res = safeSetLocalStorageItem(key, value);
  if (!res.ok) {
    console.warn(`LocalStorage write error for ${key}`);
  }
};

const safeReadLsJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed !== undefined && parsed !== null ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
};

const safeReadLsDate = (key: string, fallback: () => Date, atomicIso?: string): Date => {
  if (atomicIso) {
    const d = new Date(atomicIso);
    if (!isNaN(d.getTime())) return d;
  }
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const d = new Date(raw);
      if (!isNaN(d.getTime())) return d;
    }
  } catch {
    // ignore
  }
  return fallback();
};

const escapeHtml = (input: string): string => {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const findTargetNoteIndex = (
  notes: LessonNote[], 
  lessonId: string, 
  dateStr: string, 
  _className?: string, 
  _subject?: string,
  targetHour?: number,
  scheduleList?: Lesson[],
  subjectsList?: Subject[],
  linkedGroupsList?: LinkedSubjectGroup[]
): number => {
  return findNoteIndexForLesson(
    notes,
    lessonId,
    dateStr,
    { className: _className, subject: _subject, hour: targetHour },
    scheduleList,
    subjectsList,
    linkedGroupsList
  );
};

const timeToMinutes = (timeStr: string) => {
    if (!timeStr) return 0;
    const [hours, minutes] = timeStr.split(':').map(Number);
    return (hours || 0) * 60 + (minutes || 0);
};

const minutesToTime = (minutes: number) => {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
};

const getSmartInitialDate = () => {
    const d = new Date();
    const day = d.getDay(); 
    const isSixDay = localStorage.getItem('techdraw_is_six_day') === 'true';

    if (day === 0) {
        d.setDate(d.getDate() + 1);
        return d;
    }

    if (day === 6 && !isSixDay) {
        d.setDate(d.getDate() + 2);
        return d;
    }

    return d;
};

// Snapshot completo dello stato per Undo/Redo
interface AppStateSnapshot {
  schedule: Lesson[];
  lessonNotes: LessonNote[];
  specialDays: SpecialDay[];
  schoolClosures: SchoolClosure[];
  timeSlots: Record<number, string>;
  recesses: Recess[];
  subjects: Subject[];
  classes: ClassEntity[];
  durations: Record<number, number>;
  maxHours: number;
  schoolStartDate: string; // ISO String
  schoolEndDate: string; // ISO String
  semesterSplitDate: string; // ISO String
  isSixDayWeek: boolean;
  schoolYears?: SchoolYear[];
  taskTemplates: TaskTemplate[];
  provisionalPeriods?: ProvisionalSchedulePeriod[];
  linkedSubjectGroups?: LinkedSubjectGroup[];
}

const App: React.FC = () => {
  const [currentDate, setCurrentDate] = useState(getSmartInitialDate());

  // --- APP STATE (lettura sicura da specchio atomico -> chiavi legacy -> valori predefiniti) ---
  const initialAtomicDataRef = useRef<LocalAppState | null>(null);
  if (initialAtomicDataRef.current === null) {
    initialAtomicDataRef.current = readAtomicMirrorFromLocalStorage()?.data || null;
  }
  const bootAtomic = initialAtomicDataRef.current;

  const [schedule, setSchedule] = useState<Lesson[]>(() => {
     if (bootAtomic?.schedule) return bootAtomic.schedule;
     const saved = safeReadLsJson<Lesson[] | null>('techdraw_schedule', null);
     if (saved) return saved;
     const todayMonday = getMondayDateStr(new Date());
     return INITIAL_SCHEDULE.map(l => ({ ...l, weekStart: todayMonday }));
  });

  const [lessonNotes, setLessonNotes] = useState<LessonNote[]>(() => {
    if (bootAtomic?.lessonNotes) return bootAtomic.lessonNotes;
    return safeReadLsJson<LessonNote[]>('techdraw_notes', INITIAL_NOTES);
  });

  const [specialDays, setSpecialDays] = useState<SpecialDay[]>(() => {
    if (bootAtomic?.specialDays) return bootAtomic.specialDays;
    return safeReadLsJson<SpecialDay[]>('techdraw_special_days', []);
  });

  const [schoolClosures, setSchoolClosures] = useState<SchoolClosure[]>(() => {
    if (bootAtomic?.schoolClosures) return bootAtomic.schoolClosures;
    return safeReadLsJson<SchoolClosure[]>('techdraw_closures', []);
  });

  const [schoolYears, setSchoolYears] = useState<SchoolYear[]>(() => {
    if (bootAtomic?.schoolYears) return bootAtomic.schoolYears;
    return safeReadLsJson<SchoolYear[]>('techdraw_school_years', []);
  });

  const [timeSlots, setTimeSlots] = useState<Record<number, string>>(() => {
    if (bootAtomic?.timeSlots && Object.keys(bootAtomic.timeSlots).length > 0) return bootAtomic.timeSlots;
    return safeReadLsJson<Record<number, string>>('techdraw_time_slots', DEFAULT_TIME_SLOTS);
  });

  const [durations, setDurations] = useState<Record<number, number>>(() => {
    if (bootAtomic?.durations && Object.keys(bootAtomic.durations).length > 0) return bootAtomic.durations;
    return safeReadLsJson<Record<number, number>>('techdraw_durations', DEFAULT_DURATIONS);
  });

  const [recesses, setRecesses] = useState<Recess[]>(() => {
    if (bootAtomic?.recesses) return bootAtomic.recesses;
    return safeReadLsJson<Recess[]>('techdraw_recesses', [
      { id: 'r1', afterHour: 2, duration: 10 },
      { id: 'r2', afterHour: 4, duration: 10 }
    ]);
  });

  const [subjects, setSubjects] = useState<Subject[]>(() => {
    if (bootAtomic?.subjects) return bootAtomic.subjects;
    return safeReadLsJson<Subject[]>('techdraw_subjects', DEFAULT_SUBJECTS);
  });

  const [classes, setClasses] = useState<ClassEntity[]>(() => {
    if (bootAtomic?.classes) return bootAtomic.classes;
    return safeReadLsJson<ClassEntity[]>('techdraw_classes', INITIAL_CLASSES);
  });

  const [taskTemplates, setTaskTemplates] = useState<TaskTemplate[]>(() => {
    if (bootAtomic?.taskTemplates) return bootAtomic.taskTemplates;
    return safeReadLsJson<TaskTemplate[]>('techdraw_task_templates', []);
  });

  const [provisionalPeriods, setProvisionalPeriods] = useState<ProvisionalSchedulePeriod[]>(() => {
    if (bootAtomic?.provisionalPeriods) return bootAtomic.provisionalPeriods;
    return safeReadLsJson<ProvisionalSchedulePeriod[]>('techdraw_provisional_periods', []);
  });

  const [linkedSubjectGroups, setLinkedSubjectGroups] = useState<LinkedSubjectGroup[]>(() => {
    if (bootAtomic?.linkedSubjectGroups) return bootAtomic.linkedSubjectGroups;
    return safeReadLsJson<LinkedSubjectGroup[]>('techdraw_linked_subject_groups', []);
  });
  
  const [schoolStartDate, setSchoolStartDate] = useState<Date>(() =>
    safeReadLsDate(
      'techdraw_start_date',
      () => {
        const d = new Date();
        if (d.getMonth() < 7) d.setFullYear(d.getFullYear() - 1);
        d.setMonth(8); // September
        d.setDate(11);
        d.setHours(12, 0, 0, 0);
        return d;
      },
      bootAtomic?.schoolStartDate
    )
  );

  const [schoolEndDate, setSchoolEndDate] = useState<Date>(() =>
    safeReadLsDate(
      'techdraw_end_date',
      () => {
        const d = new Date(schoolStartDate);
        d.setFullYear(d.getFullYear() + 1);
        d.setMonth(5); // June
        d.setDate(15);
        d.setHours(12, 0, 0, 0);
        return d;
      },
      bootAtomic?.schoolEndDate
    )
  );

  const [semesterSplitDate, setSemesterSplitDate] = useState<Date>(() =>
    safeReadLsDate(
      'techdraw_semester_split',
      () => {
        const d = new Date();
        const currentMonth = new Date().getMonth();
        const yearOffset = currentMonth > 7 ? 1 : 0;
        d.setFullYear(new Date().getFullYear() + yearOffset);
        d.setMonth(0); // January
        d.setDate(31);
        d.setHours(12, 0, 0, 0);
        return d;
      },
      bootAtomic?.semesterSplitDate
    )
  );

  const [isSixDayWeek, setIsSixDayWeek] = useState<boolean>(() => {
      if (bootAtomic?.isSixDayWeek !== undefined) return Boolean(bootAtomic.isSixDayWeek);
      try {
        return localStorage.getItem('techdraw_is_six_day') === 'true';
      } catch {
        return false;
      }
  });

  const [maxHours, setMaxHours] = useState<number>(() => {
      if (bootAtomic?.maxHours && Number.isFinite(bootAtomic.maxHours)) return bootAtomic.maxHours;
      try {
        const saved = localStorage.getItem('techdraw_max_hours');
        const parsed = saved ? parseInt(saved, 10) : NaN;
        return Number.isFinite(parsed) && parsed >= 1 && parsed <= 12 ? parsed : 7;
      } catch {
        return 7;
      }
  });

  const visibleDays = useMemo(() => isSixDayWeek ? DAYS_SIX : DAYS, [isSixDayWeek]);

  // --- IN-APP TOAST NOTIFICATION ---
  interface ToastNotification {
    id: string;
    message: string;
    type: 'info' | 'success' | 'warning' | 'error';
    actionLabel?: string;
    onAction?: () => void;
    durationMs?: number;
  }
  const [toast, setToast] = useState<ToastNotification | null>(null);
  const [isQuickBackupSaving, setIsQuickBackupSaving] = useState(false);

  const showToast = useCallback((
    message: string,
    type: 'info' | 'success' | 'warning' | 'error' = 'info',
    options?: { actionLabel?: string; onAction?: () => void; durationMs?: number }
  ) => {
    setToast({
      id: crypto.randomUUID(),
      message,
      type,
      actionLabel: options?.actionLabel,
      onAction: options?.onAction,
      durationMs: options?.durationMs
    });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => {
      setToast(null);
    }, toast.durationMs ?? (toast.actionLabel ? 9000 : 4500));
    return () => clearTimeout(t);
  }, [toast]);

  // --- UNDO/REDO LOGIC ---
  const [history, setHistory] = useState<AppStateSnapshot[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const historyIndexRef = useRef(-1);
  const isNavigatingHistoryRef = useRef(false);
  const lastSnapshotStrRef = useRef<string>('');

  const createSnapshot = useCallback((): AppStateSnapshot => {
      return JSON.parse(JSON.stringify({
          schedule,
          lessonNotes,
          specialDays,
          schoolClosures,
          timeSlots,
          recesses,
          subjects,
          classes,
          durations,
          maxHours,
          schoolStartDate: schoolStartDate.toISOString(),
          schoolEndDate: schoolEndDate.toISOString(),
          semesterSplitDate: semesterSplitDate.toISOString(),
          isSixDayWeek,
          schoolYears,
          taskTemplates,
          provisionalPeriods,
          linkedSubjectGroups
      }));
  }, [schedule, lessonNotes, specialDays, schoolClosures, timeSlots, recesses, subjects, classes, durations, maxHours, schoolStartDate, schoolEndDate, semesterSplitDate, isSixDayWeek, schoolYears, taskTemplates, provisionalPeriods, linkedSubjectGroups]);

  useEffect(() => {
    if (isNavigatingHistoryRef.current || !isLocalDbReadyRef.current) return;
    const timer = setTimeout(() => {
        if (isNavigatingHistoryRef.current || !isLocalDbReadyRef.current) return;
        const snapshot = createSnapshot();
        const snapStr = JSON.stringify(snapshot);
        if (lastSnapshotStrRef.current === snapStr) return;
        lastSnapshotStrRef.current = snapStr;

        setHistory(prev => {
            const currentIdx = historyIndexRef.current;
            const newHistory = prev.slice(0, currentIdx + 1);
            newHistory.push(snapshot);
            if (newHistory.length > 50) return newHistory.slice(newHistory.length - 50);
            return newHistory;
        });
        setHistoryIndex(prev => {
            const next = Math.min(prev + 1, 49);
            historyIndexRef.current = next;
            return next;
        });
    }, 1000); 
    return () => clearTimeout(timer);
  }, [schedule, lessonNotes, specialDays, schoolClosures, timeSlots, durations, recesses, subjects, classes, maxHours, schoolStartDate, schoolEndDate, semesterSplitDate, isSixDayWeek, schoolYears, taskTemplates, provisionalPeriods, linkedSubjectGroups]);

  const applySnapshot = useCallback((snapshot: AppStateSnapshot) => {
      isNavigatingHistoryRef.current = true;
      lastSnapshotStrRef.current = JSON.stringify(snapshot);
      const nextStartDate = new Date(snapshot.schoolStartDate);
      const nextEndDate = snapshot.schoolEndDate ? new Date(snapshot.schoolEndDate) : null;
      const nextSplitDate = new Date(snapshot.semesterSplitDate);

      setSchedule(snapshot.schedule);
      setLessonNotes(snapshot.lessonNotes);
      setSpecialDays(snapshot.specialDays);
      setSchoolClosures(snapshot.schoolClosures || []);
      setTimeSlots(snapshot.timeSlots);
      setRecesses(snapshot.recesses);
      setSubjects(snapshot.subjects);
      setClasses(snapshot.classes);
      setDurations(snapshot.durations);
      setMaxHours(snapshot.maxHours);
      setTaskTemplates(snapshot.taskTemplates || []);
      if (snapshot.schoolYears) setSchoolYears(snapshot.schoolYears);
      if (snapshot.provisionalPeriods) setProvisionalPeriods(snapshot.provisionalPeriods);
      if (snapshot.linkedSubjectGroups) setLinkedSubjectGroups(snapshot.linkedSubjectGroups);
      setSchoolStartDate(nextStartDate);
      if (nextEndDate) setSchoolEndDate(nextEndDate);
      setSemesterSplitDate(nextSplitDate);
      setIsSixDayWeek(snapshot.isSixDayWeek);

      // Persiste immediatamente nel database locale anche le operazioni di Annulla / Ripristina
      persistLocalChangesRef.current({
        schedule: snapshot.schedule,
        lessonNotes: snapshot.lessonNotes,
        specialDays: snapshot.specialDays,
        schoolClosures: snapshot.schoolClosures || [],
        timeSlots: snapshot.timeSlots,
        recesses: snapshot.recesses,
        subjects: snapshot.subjects,
        classes: snapshot.classes,
        durations: snapshot.durations,
        maxHours: snapshot.maxHours,
        taskTemplates: snapshot.taskTemplates || [],
        ...(snapshot.schoolYears ? { schoolYears: snapshot.schoolYears } : {}),
        ...(snapshot.provisionalPeriods ? { provisionalPeriods: snapshot.provisionalPeriods } : {}),
        ...(snapshot.linkedSubjectGroups ? { linkedSubjectGroups: snapshot.linkedSubjectGroups } : {}),
        schoolStartDate: nextStartDate.toISOString(),
        ...(nextEndDate ? { schoolEndDate: nextEndDate.toISOString() } : {}),
        semesterSplitDate: nextSplitDate.toISOString(),
        isSixDayWeek: snapshot.isSixDayWeek
      });

      setTimeout(() => { isNavigatingHistoryRef.current = false; }, 120);
  }, []);

  const handleUndo = () => {
    if (historyIndex > 0) {
      const prevIndex = historyIndex - 1;
      const snapshotToRestore = history[prevIndex];
      applySnapshot(snapshotToRestore);
      setHistoryIndex(prevIndex);
      historyIndexRef.current = prevIndex;
    }
  };

  const handleRedo = () => {
    if (historyIndex < history.length - 1) {
      const nextIndex = historyIndex + 1;
      const snapshotToRestore = history[nextIndex];
      applySnapshot(snapshotToRestore);
      setHistoryIndex(nextIndex);
      historyIndexRef.current = nextIndex;
    }
  };

  // --- WEEK COUNTING LOGIC ---
  const getWeekNumberFormatted = useCallback(() => {
    const start = new Date(schoolStartDate);
    start.setHours(12, 0, 0, 0);
    
    // Iniziamo dal lunedì della settimana di inizio
    const startMonday = new Date(start);
    const day = startMonday.getDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    startMonday.setDate(startMonday.getDate() + diffToMon);

    const targetDate = new Date(currentDate);
    targetDate.setHours(12, 0, 0, 0);
    const targetMonday = new Date(targetDate);
    const targetDay = targetMonday.getDay();
    const diffToMonTarget = targetDay === 0 ? -6 : 1 - targetDay;
    targetMonday.setDate(targetMonday.getDate() + diffToMonTarget);

    // Fine anno scolastico stimata (es. metà giugno del prossimo anno o anno corrente)
    const endOfYear = new Date(startMonday);
    endOfYear.setMonth(endOfYear.getMonth() + 9);
    endOfYear.setDate(15); 

    let totalEffectiveWeeks = 0;
    let currentWeekEffectiveIndex = -1;

    let weekCursor = new Date(startMonday);
    let weekCounter = 0;

    while (weekCursor <= endOfYear) {
        // Controlla se questa settimana è interamente chiusa
        let isFullyClosed = true;
        for (let i = 0; i < visibleDays.length; i++) {
            const dayToCheck = new Date(weekCursor);
            dayToCheck.setDate(dayToCheck.getDate() + i);
            const dateStr = getLocalDateStr(dayToCheck);
            const isClosed = specialDays.some(sd => sd.date === dateStr && sd.type === 'SCHOOL_CLOSED');
            if (!isClosed) {
                isFullyClosed = false;
                break;
            }
        }

        if (!isFullyClosed) {
            totalEffectiveWeeks++;
            if (weekCursor.getTime() === targetMonday.getTime()) {
                currentWeekEffectiveIndex = totalEffectiveWeeks;
            }
        } else {
             if (weekCursor.getTime() === targetMonday.getTime()) {
                currentWeekEffectiveIndex = -1; // Siamo in una settimana chiusa
            }
        }

        weekCursor.setDate(weekCursor.getDate() + 7);
        weekCounter++;
        if (weekCounter > 52) break; // Sicurezza
    }

    if (currentWeekEffectiveIndex === -1) return "-";
    return `${currentWeekEffectiveIndex} / ${totalEffectiveWeeks}`;
  }, [schoolStartDate, currentDate, specialDays, visibleDays]);

  // --- HIGHLIGHT STATE ---
  const [highlightedLessonId, setHighlightedLessonId] = useState<string | null>(null);

  // --- INSTALL PROMPT STATE ---
  const [installPrompt, setInstallPrompt] = useState<any>(null);

  useEffect(() => {
    const handler = (e: any) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => { window.removeEventListener('beforeinstallprompt', handler); };
  }, []);

  const recalculateScheduleChain = (currentDurations: Record<number, number>, currentRecesses: Recess[], firstHourStartMin: number) => {
      const newSlots: Record<number, string> = {};
      let currentStartMin = firstHourStartMin;
      for (let h = 1; h <= 12; h++) {
          const prevRecess = currentRecesses.find(r => r.afterHour === h - 1);
          if (prevRecess) currentStartMin += prevRecess.duration;
          const duration = currentDurations[h] || 60; 
          const endMin = currentStartMin + duration;
          newSlots[h] = `${minutesToTime(currentStartMin)} - ${minutesToTime(endMin)}`;
          currentStartMin = endMin;
      }
      return newSlots;
  };

  // --- PERSISTENZA LOCALE INDEXEDDB (100% OFFLINE / AUTONOMA) ---
  const computeStateSnapshot = (
    sched: any, notes: any, spDays: any, closures: any, slots: any, durs: any, recs: any,
    subjs: any, cls: any, tTemplates: any, provPeriods: any, linkedGroups: any,
    startDate: any, endDate: any, splitDate: any, isSixDay: any, hours: any, years: any
  ): string => {
    return JSON.stringify({
      schedule: sched || [],
      lessonNotes: notes || [],
      specialDays: spDays || [],
      schoolClosures: closures || [],
      timeSlots: slots || {},
      durations: durs || {},
      recesses: recs || [],
      subjects: subjs || [],
      classes: cls || [],
      taskTemplates: tTemplates || [],
      provisionalPeriods: provPeriods || [],
      linkedSubjectGroups: linkedGroups || [],
      schoolStartDate: typeof startDate === 'string' ? startDate : (startDate?.toISOString?.() || ''),
      schoolEndDate: typeof endDate === 'string' ? endDate : (endDate?.toISOString?.() || ''),
      semesterSplitDate: typeof splitDate === 'string' ? splitDate : (splitDate?.toISOString?.() || ''),
      isSixDayWeek: Boolean(isSixDay),
      maxHours: Number(hours) || 7,
      schoolYears: years || []
    });
  };

  const computeStateSnapshotFromLocalState = (s: LocalAppState): string => {
    return computeStateSnapshot(
      s.schedule,
      s.lessonNotes,
      s.specialDays,
      s.schoolClosures,
      s.timeSlots,
      s.durations,
      s.recesses,
      s.subjects,
      s.classes,
      s.taskTemplates,
      s.provisionalPeriods,
      s.linkedSubjectGroups,
      s.schoolStartDate,
      s.schoolEndDate,
      s.semesterSplitDate,
      s.isSixDayWeek,
      s.maxHours,
      s.schoolYears
    );
  };

  const [isInitialDbHydrated, setIsInitialDbHydrated] = useState(false);
  const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatusInfo>({
    phase: 'loading',
    revision: 0,
    lastSavedAt: null,
    storageEngine: 'indexeddb',
    pendingWrites: 0
  });
  const [pendingBackupFolderRecovery, setPendingBackupFolderRecovery] = useState<{
    folderName: string;
    reason: 'empty_db' | 'available_folder';
  } | null>(null);
  const [isAutoRecoveringBackup, setIsAutoRecoveringBackup] = useState(false);
  const [isQuickRestoreLoading, setIsQuickRestoreLoading] = useState(false);
  const [quickRestoreModalState, setQuickRestoreModalState] = useState<QuickRestoreModalState | null>(null);
  const [hasUnsavedDraftEdits, setHasUnsavedDraftEdits] = useState(false);
  const [uiPrefsPersistence, setUiPrefsPersistence] = useState<{ pending: boolean; error: boolean }>({
    pending: false,
    error: false
  });

  const dirtyDraftSourcesRef = useRef<Set<string>>(new Set());
  const setDraftSourceDirty = useCallback((source: string, isDirty: boolean) => {
    const sources = dirtyDraftSourcesRef.current;
    const hadSource = sources.has(source);
    if (isDirty && !hadSource) {
      sources.add(source);
      setHasUnsavedDraftEdits(sources.size > 0);
    } else if (!isDirty && hadSource) {
      sources.delete(source);
      setHasUnsavedDraftEdits(sources.size > 0);
    }
  }, []);

  const draftDirtyHandlers = useMemo(
    () => ({
      assignment: (dirty: boolean) => setDraftSourceDirty('assignment', dirty),
      editLesson: (dirty: boolean) => setDraftSourceDirty('editLesson', dirty),
      startDate: (dirty: boolean) => setDraftSourceDirty('startDate', dirty),
      editTime: (dirty: boolean) => setDraftSourceDirty('editTime', dirty),
      recess: (dirty: boolean) => setDraftSourceDirty('recess', dirty),
      subjects: (dirty: boolean) => setDraftSourceDirty('subjects', dirty),
      hours: (dirty: boolean) => setDraftSourceDirty('hours', dirty),
      taskDatabase: (dirty: boolean) => setDraftSourceDirty('taskDatabase', dirty),
      provisional: (dirty: boolean) => setDraftSourceDirty('provisional', dirty)
    }),
    [setDraftSourceDirty]
  );

  const isHydratingFromDbRef = useRef(false);
  const isLocalDbReadyRef = useRef(false);
  const lastSavedStateSnapshotRef = useRef<string>('');
  const latestDesiredHashRef = useRef<string | null>(null);
  const confirmedPersistedHashRef = useRef<string | null>(null);
  const writeSeqCounterRef = useRef<number>(0);
  const latestDesiredWriteSeqRef = useRef<number>(0);
  const confirmedWriteSeqRef = useRef<number>(0);
  const lastStorageErrorToastRef = useRef<number>(0);
  const pendingWritesCountRef = useRef<number>(0);
  const latestAppStateRef = useRef<LocalAppState | null>(null);
  const persistLocalChangesRef = useRef<(partialData: Partial<LocalAppState>) => void>(() => {});
  const autoRecoverLatestBackupRef = useRef<(opts?: {
    silentIfAlreadyUpToDate?: boolean;
    requestPermission?: boolean;
    allowPickIfNoFolder?: boolean;
    onlyIfRicherOrEmpty?: boolean;
  }) => Promise<{ ok: boolean; fileName?: string; folderName?: string; message: string }>>(async () => ({
    ok: false,
    message: 'Recupero non ancora inizializzato.'
  }));

  const showToastRef = useRef(showToast);
  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);

  const buildCurrentLocalAppState = useCallback((overrides?: Partial<LocalAppState>): LocalAppState => {
    return {
      schedule: overrides?.schedule ?? schedule,
      lessonNotes: overrides?.lessonNotes ?? lessonNotes,
      specialDays: overrides?.specialDays ?? specialDays,
      schoolClosures: overrides?.schoolClosures ?? schoolClosures,
      schoolYears: overrides?.schoolYears ?? schoolYears,
      timeSlots: overrides?.timeSlots ?? timeSlots,
      durations: overrides?.durations ?? durations,
      recesses: overrides?.recesses ?? recesses,
      subjects: overrides?.subjects ?? subjects,
      classes: overrides?.classes ?? classes,
      taskTemplates: overrides?.taskTemplates ?? taskTemplates,
      provisionalPeriods: overrides?.provisionalPeriods ?? provisionalPeriods,
      linkedSubjectGroups: overrides?.linkedSubjectGroups ?? linkedSubjectGroups,
      schoolStartDate: overrides?.schoolStartDate ?? (typeof schoolStartDate === 'string' ? schoolStartDate : schoolStartDate.toISOString()),
      schoolEndDate: overrides?.schoolEndDate ?? (typeof schoolEndDate === 'string' ? schoolEndDate : schoolEndDate.toISOString()),
      semesterSplitDate: overrides?.semesterSplitDate ?? (typeof semesterSplitDate === 'string' ? semesterSplitDate : semesterSplitDate.toISOString()),
      isSixDayWeek: overrides?.isSixDayWeek ?? isSixDayWeek,
      maxHours: overrides?.maxHours ?? maxHours,
      timeSettingsUpdatedAt: overrides?.timeSettingsUpdatedAt ?? (localStorage.getItem('magiclass_time_settings_updated_at') || undefined)
    };
  }, [
    schedule, lessonNotes, specialDays, schoolClosures, schoolYears,
    timeSlots, durations, recesses, subjects, classes, taskTemplates,
    provisionalPeriods, linkedSubjectGroups, schoolStartDate, schoolEndDate,
    semesterSplitDate, isSixDayWeek, maxHours
  ]);

  const buildCurrentLocalAppStateRef = useRef(buildCurrentLocalAppState);
  useEffect(() => {
    buildCurrentLocalAppStateRef.current = buildCurrentLocalAppState;
  }, [buildCurrentLocalAppState]);

  const reportStorageError = useCallback((message?: string) => {
    const now = Date.now();
    if (now - lastStorageErrorToastRef.current < 5000) return;
    lastStorageErrorToastRef.current = now;
    showToastRef.current(
      message || 'Errore nel salvataggio locale dei dati. Effettua un backup su disco.',
      'error'
    );
  }, []);

  const persistStateAndTrack = useCallback(
    (stateToSave: LocalAppState, options?: { silentErrorToast?: boolean }): Promise<LocalDbWriteResult> => {
      const desiredHash = computeStateContentHash(stateToSave);
      const writeSeq = ++writeSeqCounterRef.current;
      latestAppStateRef.current = stateToSave;
      latestDesiredHashRef.current = desiredHash;
      latestDesiredWriteSeqRef.current = writeSeq;
      lastSavedStateSnapshotRef.current = computeStateSnapshotFromLocalState(stateToSave);

      pendingWritesCountRef.current += 1;
      setPersistenceStatus((prev) => ({
        ...prev,
        phase: 'saving',
        pendingWrites: pendingWritesCountRef.current,
        latestContentHash: desiredHash,
        persistedContentHash: confirmedPersistedHashRef.current,
        hasUnsavedChanges: true,
        errorMessage: undefined
      }));

      return saveAppStateToLocalDb(stateToSave)
        .then((res) => {
          pendingWritesCountRef.current = Math.max(0, pendingWritesCountRef.current - 1);

          if (res.superseded) {
            // Una scrittura superata non conferma mai il completamento: resta bianca finché
            // tutte le scritture successive non sono terminate e verificate.
            const allSynced =
              pendingWritesCountRef.current === 0 &&
              confirmedWriteSeqRef.current === latestDesiredWriteSeqRef.current &&
              confirmedPersistedHashRef.current !== null &&
              confirmedPersistedHashRef.current === latestDesiredHashRef.current;
            setPersistenceStatus((prev) => ({
              ...prev,
              phase: pendingWritesCountRef.current > 0 ? 'saving' : allSynced ? 'saved' : prev.phase,
              pendingWrites: pendingWritesCountRef.current,
              latestContentHash: latestDesiredHashRef.current,
              persistedContentHash: confirmedPersistedHashRef.current,
              hasUnsavedChanges: !allSynced
            }));
            return res;
          }

          if (!res.ok || !res.verified) {
            setPersistenceStatus((prev) => ({
              ...prev,
              phase: 'error',
              revision: res.revision || prev.revision,
              storageEngine: res.storageEngine,
              pendingWrites: pendingWritesCountRef.current,
              latestContentHash: latestDesiredHashRef.current,
              persistedContentHash: confirmedPersistedHashRef.current,
              hasUnsavedChanges: true,
              errorMessage: res.errorMessage || 'Salvataggio nel database locale non confermato.'
            }));
            if (!options?.silentErrorToast) {
              reportStorageError(res.errorMessage);
            }
            return res;
          }

          const confirmedHash = res.contentHash || desiredHash;
          if (writeSeq >= confirmedWriteSeqRef.current) {
            confirmedWriteSeqRef.current = writeSeq;
            confirmedPersistedHashRef.current = confirmedHash;
          }

          // Torna grigio chiaro ESCLUSIVAMENTE quando TUTTE le scritture in coda sono terminate,
          // la sequenza confermata coincide con l'ultima modifica richiesta e l'hash riletto dal DB coincide.
          const allPersisted =
            pendingWritesCountRef.current === 0 &&
            confirmedWriteSeqRef.current === latestDesiredWriteSeqRef.current &&
            latestDesiredHashRef.current !== null &&
            confirmedPersistedHashRef.current === latestDesiredHashRef.current;

          setPersistenceStatus((prev) => ({
            ...prev,
            phase: allPersisted ? 'saved' : 'saving',
            revision: Math.max(prev.revision, res.revision || 0),
            lastSavedAt: res.updatedAt || new Date().toISOString(),
            storageEngine: res.storageEngine,
            pendingWrites: pendingWritesCountRef.current,
            latestContentHash: latestDesiredHashRef.current,
            persistedContentHash: confirmedPersistedHashRef.current,
            hasUnsavedChanges: !allPersisted,
            errorMessage: allPersisted ? undefined : prev.errorMessage
          }));
          return res;
        })
        .catch((err: any) => {
          pendingWritesCountRef.current = Math.max(0, pendingWritesCountRef.current - 1);
          const msg = err?.message || 'Errore imprevisto durante il salvataggio locale.';
          setPersistenceStatus((prev) => ({
            ...prev,
            phase: 'error',
            pendingWrites: pendingWritesCountRef.current,
            latestContentHash: latestDesiredHashRef.current,
            persistedContentHash: confirmedPersistedHashRef.current,
            hasUnsavedChanges: true,
            errorMessage: msg
          }));
          if (!options?.silentErrorToast) {
            reportStorageError(msg);
          }
          return {
            ok: false,
            verified: false,
            persistedInIndexedDb: false,
            persistedInLocalStorage: false,
            storageEngine: 'indexeddb',
            errorCode: 'WRITE_FAILED',
            errorMessage: msg
          } as LocalDbWriteResult;
        });
    },
    [reportStorageError]
  );

  const commitLocalStateSave = useCallback((stateToSave: LocalAppState) => {
    void persistStateAndTrack(stateToSave);
  }, [persistStateAndTrack]);

  const handleRetryPersistenceSave = useCallback(() => {
    if (!isLocalDbReadyRef.current) return;
    const snapshot = latestAppStateRef.current || buildCurrentLocalAppStateRef.current();
    commitLocalStateSave(snapshot);
  }, [commitLocalStateSave]);

  const applyLocalAppStateToReact = useCallback((loaded: LocalAppState, options?: { resetHistory?: boolean }) => {
    isHydratingFromDbRef.current = true;
    isNavigatingHistoryRef.current = true;
    latestAppStateRef.current = loaded;

    if (loaded.classes !== undefined) setClasses(loaded.classes);
    if (loaded.schedule !== undefined) setSchedule(loaded.schedule);
    if (loaded.provisionalPeriods !== undefined) setProvisionalPeriods(loaded.provisionalPeriods);
    if (loaded.lessonNotes !== undefined) setLessonNotes(loaded.lessonNotes);
    if (loaded.specialDays !== undefined) setSpecialDays(loaded.specialDays);
    if (loaded.schoolClosures !== undefined) setSchoolClosures(loaded.schoolClosures);
    if (loaded.timeSlots && Object.keys(loaded.timeSlots).length > 0) setTimeSlots(loaded.timeSlots);
    if (loaded.durations && Object.keys(loaded.durations).length > 0) setDurations(loaded.durations);
    if (loaded.recesses !== undefined) setRecesses(loaded.recesses);
    if (loaded.subjects !== undefined) setSubjects(loaded.subjects);
    if (loaded.taskTemplates !== undefined) setTaskTemplates(loaded.taskTemplates);
    if (loaded.schoolYears !== undefined) setSchoolYears(loaded.schoolYears);
    if (loaded.linkedSubjectGroups !== undefined) setLinkedSubjectGroups(loaded.linkedSubjectGroups);
    if (loaded.schoolStartDate) {
      const d = new Date(loaded.schoolStartDate);
      if (!isNaN(d.getTime())) setSchoolStartDate(d);
    }
    if (loaded.schoolEndDate) {
      const d = new Date(loaded.schoolEndDate);
      if (!isNaN(d.getTime())) setSchoolEndDate(d);
    }
    if (loaded.semesterSplitDate) {
      const d = new Date(loaded.semesterSplitDate);
      if (!isNaN(d.getTime())) setSemesterSplitDate(d);
    }
    if (loaded.isSixDayWeek !== undefined) setIsSixDayWeek(loaded.isSixDayWeek);
    if (loaded.maxHours !== undefined) setMaxHours(loaded.maxHours);
    if (loaded.timeSettingsUpdatedAt) {
      safeSetLocalStorage('magiclass_time_settings_updated_at', loaded.timeSettingsUpdatedAt);
    }

    lastSavedStateSnapshotRef.current = computeStateSnapshotFromLocalState(loaded);

    if (options?.resetHistory) {
      const baselineHistorySnapshot: AppStateSnapshot = JSON.parse(JSON.stringify({
        schedule: loaded.schedule || [],
        lessonNotes: loaded.lessonNotes || [],
        specialDays: loaded.specialDays || [],
        schoolClosures: loaded.schoolClosures || [],
        timeSlots: loaded.timeSlots || DEFAULT_TIME_SLOTS,
        recesses: loaded.recesses || [],
        subjects: loaded.subjects || [],
        classes: loaded.classes || [],
        durations: loaded.durations || DEFAULT_DURATIONS,
        maxHours: loaded.maxHours || 7,
        schoolStartDate: loaded.schoolStartDate,
        schoolEndDate: loaded.schoolEndDate,
        semesterSplitDate: loaded.semesterSplitDate,
        isSixDayWeek: Boolean(loaded.isSixDayWeek),
        schoolYears: loaded.schoolYears || [],
        taskTemplates: loaded.taskTemplates || [],
        provisionalPeriods: loaded.provisionalPeriods || [],
        linkedSubjectGroups: loaded.linkedSubjectGroups || []
      }));
      lastSnapshotStrRef.current = JSON.stringify(baselineHistorySnapshot);
      setHistory([baselineHistorySnapshot]);
      setHistoryIndex(0);
      historyIndexRef.current = 0;
    }

    // Rilascio della guardia storia dopo il commit React; la guardia `isHydratingFromDbRef`
    // viene azzerata dal primo pass del persistence effect dopo `isInitialDbHydrated === true`.
    queueMicrotask(() => {
      isNavigatingHistoryRef.current = false;
    });
  }, []);

  const applyRestoredUiSessionRef = useRef<(rawSession: UiSessionState, loadedData: LocalAppState) => UiSessionState>((s) => s);
  const isSessionRestoredRef = useRef(false);

  // Inizializzazione database locale IndexedDB + recupero automatico + verifica cartella backup + ripristino sessione UI
  useEffect(() => {
    let cancelled = false;
    const initialSnapshotState = buildCurrentLocalAppStateRef.current();

    initAndLoadLocalDatabase(initialSnapshotState)
      .then(async (result) => {
        if (cancelled) return;
        const resolvedData: LocalAppState =
          result.record && result.record.data ? result.record.data : initialSnapshotState;

        latestAppStateRef.current = resolvedData;
        applyLocalAppStateToReact(resolvedData, { resetHistory: true });

        const resolvedHash =
          result.record?.contentHash || computeStateContentHash(resolvedData);
        const initSeq = ++writeSeqCounterRef.current;
        latestDesiredHashRef.current = resolvedHash;
        latestDesiredWriteSeqRef.current = initSeq;

        if (result.storageEngine === 'indexeddb' && result.record) {
          confirmedPersistedHashRef.current = resolvedHash;
          confirmedWriteSeqRef.current = initSeq;
          setPersistenceStatus({
            phase: 'saved',
            revision: result.record.revision || 1,
            lastSavedAt: result.record.updatedAt || new Date().toISOString(),
            storageEngine: 'indexeddb',
            pendingWrites: 0,
            latestContentHash: resolvedHash,
            persistedContentHash: resolvedHash,
            hasUnsavedChanges: false
          });
        } else {
          confirmedPersistedHashRef.current = null;
          setPersistenceStatus({
            phase: 'error',
            revision: result.record?.revision || 0,
            lastSavedAt: result.record?.updatedAt || null,
            storageEngine: result.storageEngine,
            pendingWrites: 0,
            latestContentHash: resolvedHash,
            persistedContentHash: null,
            hasUnsavedChanges: true,
            errorMessage: result.warningMessage || 'Database locale IndexedDB non disponibile.'
          });
        }

        if (result.recoveredNewerMirror) {
          showToastRef.current(
            'Dati recenti recuperati automaticamente dallo specchio locale di sicurezza e consolidati nel database.',
            'success',
            { durationMs: 6500 }
          );
        } else if (result.warningMessage) {
          showToastRef.current(result.warningMessage, 'warning');
        }

        // Ripristino automatico dell'ultima sessione UI dopo il caricamento dei dati didattici
        try {
          const lastSession = await loadLastUiSession();
          if (!cancelled && lastSession) {
            const reconciledSession = applyRestoredUiSessionRef.current(lastSession, resolvedData);
            sessionPersisterRef.current.seedPersistedState(reconciledSession);
          } else if (!cancelled) {
            sessionPersisterRef.current.seedPersistedState(buildCurrentUiSessionStateRef.current());
          }
        } catch (sessionErr) {
          console.warn('Avviso ripristino sessione UI:', sessionErr);
        } finally {
          if (!cancelled) {
            isLocalDbReadyRef.current = true;
            isSessionRestoredRef.current = true;
            setIsInitialDbHydrated(true);
          }
        }

        // Verifica automatica della cartella di backup già configurata in MagiClass (senza creare nuove cartelle)
        try {
          const folderStatus = await getSavedBackupDirectoryStatus();
          if (!cancelled && folderStatus.hasSavedFolder && folderStatus.folderName) {
            if (folderStatus.permissionState === 'granted') {
              await autoRecoverLatestBackupRef.current({
                silentIfAlreadyUpToDate: true,
                requestPermission: false,
                allowPickIfNoFolder: false,
                onlyIfRicherOrEmpty: true
              });
            } else if (result.isFreshOrEmptyDatabase || isLikelyDefaultEmptyState(resolvedData)) {
              setPendingBackupFolderRecovery({
                folderName: folderStatus.folderName,
                reason: 'empty_db'
              });
            }
          }
        } catch (folderErr) {
          console.warn('Avviso controllo automatico cartella backup:', folderErr);
        }
      })
      .catch(async (err) => {
        if (cancelled) return;
        console.warn('Avviso avvio database locale:', err);
        const fallbackHash = computeStateContentHash(initialSnapshotState);
        latestAppStateRef.current = initialSnapshotState;
        latestDesiredHashRef.current = fallbackHash;
        confirmedPersistedHashRef.current = null;
        lastSavedStateSnapshotRef.current = computeStateSnapshotFromLocalState(initialSnapshotState);
        setPersistenceStatus({
          phase: 'error',
          revision: 0,
          lastSavedAt: null,
          storageEngine: 'localstorage_fallback',
          pendingWrites: 0,
          latestContentHash: fallbackHash,
          persistedContentHash: null,
          hasUnsavedChanges: true,
          errorMessage: err?.message || 'Errore di apertura del database locale IndexedDB.'
        });
        try {
          const lastSession = await loadLastUiSession();
          if (!cancelled && lastSession) {
            const reconciledSession = applyRestoredUiSessionRef.current(lastSession, initialSnapshotState);
            sessionPersisterRef.current.seedPersistedState(reconciledSession);
          } else if (!cancelled) {
            sessionPersisterRef.current.seedPersistedState(buildCurrentUiSessionStateRef.current());
          }
        } catch {
          // fallback silenzioso ai valori predefiniti
        } finally {
          if (!cancelled) {
            isLocalDbReadyRef.current = true;
            isSessionRestoredRef.current = true;
            setIsInitialDbHydrated(true);
          }
        }
      });

    return () => {
      cancelled = true;
    };
  }, [applyLocalAppStateToReact]);

  // Sincronizzazione locale tra più schede aperte sullo stesso browser (evita sovrascritture tra tab)
  useEffect(() => {
    if (!isInitialDbHydrated) return;
    return subscribeToCrossTabStateUpdates((remoteRecord) => {
      if (!remoteRecord || !remoteRecord.data) return;
      // Non sovrascrivere mai modifiche locali in attesa o non ancora confermate in questa scheda
      if (
        pendingWritesCountRef.current > 0 ||
        dirtyDraftSourcesRef.current.size > 0 ||
        (latestDesiredHashRef.current !== null &&
          confirmedPersistedHashRef.current !== latestDesiredHashRef.current)
      ) {
        return;
      }
      const remoteSnap = computeStateSnapshotFromLocalState(remoteRecord.data);
      if (remoteSnap !== lastSavedStateSnapshotRef.current) {
        const remoteHash = remoteRecord.contentHash || computeStateContentHash(remoteRecord.data);
        const syncSeq = ++writeSeqCounterRef.current;
        latestDesiredHashRef.current = remoteHash;
        confirmedPersistedHashRef.current = remoteHash;
        latestDesiredWriteSeqRef.current = syncSeq;
        confirmedWriteSeqRef.current = syncSeq;
        applyLocalAppStateToReact(remoteRecord.data);
        setPersistenceStatus((prev) => ({
          phase: 'saved',
          revision: Math.max(prev.revision, remoteRecord.revision || 0),
          lastSavedAt: remoteRecord.updatedAt || new Date().toISOString(),
          storageEngine: prev.storageEngine,
          pendingWrites: 0,
          latestContentHash: remoteHash,
          persistedContentHash: remoteHash,
          hasUnsavedChanges: false
        }));
      }
    });
  }, [isInitialDbHydrated, applyLocalAppStateToReact]);

  // Persistenza automatica atomica su IndexedDB + copia speculare sincronizzata localStorage
  // Attiva SOLO dopo il completamento dell'idratazione iniziale dal database locale
  useEffect(() => {
    if (!isLocalDbReadyRef.current || !isInitialDbHydrated) {
      return;
    }

    const stateSnapshot = computeStateSnapshot(
      schedule, lessonNotes, specialDays, schoolClosures, timeSlots, durations, recesses,
      subjects, classes, taskTemplates, provisionalPeriods, linkedSubjectGroups,
      schoolStartDate, schoolEndDate, semesterSplitDate, isSixDayWeek, maxHours, schoolYears
    );

    if (isHydratingFromDbRef.current) {
      lastSavedStateSnapshotRef.current = stateSnapshot;
      isHydratingFromDbRef.current = false;
      return;
    }

    if (!lastSavedStateSnapshotRef.current) {
      lastSavedStateSnapshotRef.current = stateSnapshot;
      return;
    }

    if (stateSnapshot !== lastSavedStateSnapshotRef.current) {
      const fullState = buildCurrentLocalAppState();
      commitLocalStateSave(fullState);
    }
  }, [
    isInitialDbHydrated,
    schedule, lessonNotes, specialDays, schoolClosures, timeSlots, durations, recesses,
    subjects, classes, taskTemplates, provisionalPeriods, linkedSubjectGroups,
    schoolStartDate, schoolEndDate, semesterSplitDate, isSixDayWeek, maxHours, schoolYears,
    buildCurrentLocalAppState, commitLocalStateSave
  ]);

  const persistLocalChanges = useCallback((partialData: Partial<LocalAppState>) => {
    if (!isLocalDbReadyRef.current) {
      return;
    }
    const baseState = latestAppStateRef.current || buildCurrentLocalAppStateRef.current();
    const mergedState: LocalAppState = {
      ...baseState,
      ...partialData
    };
    commitLocalStateSave(mergedState);
  }, [commitLocalStateSave]);

  useEffect(() => {
    persistLocalChangesRef.current = persistLocalChanges;
  }, [persistLocalChanges]);

  useEffect(() => {
    if (!isLocalDbReadyRef.current || !isInitialDbHydrated) return;
    if (schoolYears.length === 0 && schoolStartDate) {
      const yearLabel = `${schoolStartDate.getFullYear()}/${schoolStartDate.getFullYear() + 1}`;
      const initialYear: SchoolYear = {
        id: crypto.randomUUID(),
        label: yearLabel,
        startDate: getLocalDateStr(schoolStartDate),
        endDate: getLocalDateStr(schoolEndDate),
        splitDate: getLocalDateStr(semesterSplitDate),
        isSixDayWeek: isSixDayWeek,
        closures: schoolClosures
      };
      setSchoolYears([initialYear]);
      persistLocalChanges({ schoolYears: [initialYear] });
    }
  }, [isInitialDbHydrated, schoolYears.length, schoolStartDate, schoolEndDate, semesterSplitDate, isSixDayWeek, schoolClosures, persistLocalChanges]);

  useEffect(() => {
    if (!isLocalDbReadyRef.current || !isInitialDbHydrated) return;
    const dateStr = getLocalDateStr(currentDate);
    const year = schoolYears.find(y => dateStr >= y.startDate && dateStr <= y.endDate);
    if (year) {
      const newStart = new Date(year.startDate); newStart.setHours(12, 0, 0, 0);
      const newEnd = new Date(year.endDate); newEnd.setHours(12, 0, 0, 0);
      const newSplit = new Date(year.splitDate); newSplit.setHours(12, 0, 0, 0);
      
      if (schoolStartDate.getTime() !== newStart.getTime()) setSchoolStartDate(newStart);
      if (schoolEndDate.getTime() !== newEnd.getTime()) setSchoolEndDate(newEnd);
      if (semesterSplitDate.getTime() !== newSplit.getTime()) setSemesterSplitDate(newSplit);
      if (isSixDayWeek !== year.isSixDayWeek) setIsSixDayWeek(year.isSixDayWeek);
      if (JSON.stringify(schoolClosures) !== JSON.stringify(year.closures)) setSchoolClosures(year.closures);
    }
  }, [isInitialDbHydrated, currentDate, schoolYears]);

  useEffect(() => {
    if (!isLocalDbReadyRef.current || !isInitialDbHydrated) return;
    if (provisionalPeriods && provisionalPeriods.length > 0) {
      const ensured = syncProvisionalPeriodsWithSchedule(schedule, provisionalPeriods, schoolYears);
      const reallocatedNotes = reallocateLessonNotesForPeriods(
        lessonNotes,
        schedule,
        ensured,
        provisionalPeriods,
        provisionalPeriods,
        schoolYears,
        visibleDays,
        maxHours
      );

      let changed = false;
      const dataToPersist: Partial<LocalAppState> = {};
      if (ensured !== schedule) {
        setSchedule(ensured);
        dataToPersist.schedule = ensured;
        changed = true;
      }
      if (reallocatedNotes !== lessonNotes && JSON.stringify(reallocatedNotes) !== JSON.stringify(lessonNotes)) {
        setLessonNotes(reallocatedNotes);
        dataToPersist.lessonNotes = reallocatedNotes;
        changed = true;
      }
      if (changed && !isHydratingFromDbRef.current) {
        persistLocalChanges(dataToPersist);
      }
    }
  }, [isInitialDbHydrated, provisionalPeriods, schoolYears]);

  const [isRecessModalOpen, setIsRecessModalOpen] = useState(false);
  const [selectedLesson, setSelectedLesson] = useState<{ lesson: Lesson, dateStr: string } | null>(null);
  const [isAssignmentModalOpen, setIsAssignmentModalOpen] = useState(false);
  const [isAddLessonModalOpen, setIsAddLessonModalOpen] = useState(false);
  const [addLessonSlot, setAddLessonSlot] = useState<{ day: DayOfWeek, hour: number, dateStr?: string } | null>(null);
  const [isStartDateModalOpen, setIsStartDateModalOpen] = useState(false);
  const [isDayStatusModalOpen, setIsDayStatusModalOpen] = useState(false);
  const [selectedDayStatusDate, setSelectedDayStatusDate] = useState<Date | null>(null);
  const [isBackupModalOpen, setIsBackupModalOpen] = useState(false);
  const [isGuideModalOpen, setIsGuideModalOpen] = useState(false);
  const [isEditTimeModalOpen, setIsEditTimeModalOpen] = useState(false);
  const [editingTimeHour, setEditingTimeHour] = useState<number | null>(null);
  const [isSubjectManagerOpen, setIsSubjectManagerOpen] = useState(false);
  const [isMonthPickerOpen, setIsMonthPickerOpen] = useState(false);
  const [isHoursSettingsModalOpen, setIsHoursSettingsModalOpen] = useState(false);
  const [isSettingsMenuOpen, setIsSettingsMenuOpen] = useState(false);
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
  const [isTaskDatabaseModalOpen, setIsTaskDatabaseModalOpen] = useState(false);
  const [isRemainingHoursModalOpen, setIsRemainingHoursModalOpen] = useState(false);
  const [isClassFilterModalOpen, setIsClassFilterModalOpen] = useState(false);
  const [isProvisionalScheduleModalOpen, setIsProvisionalScheduleModalOpen] = useState(false);
  const [focusClass, setFocusClass] = useState<string | null>(null);
  const [lastBackupTime, setLastBackupTime] = useState<string | null>(() => {
    return localStorage.getItem(LAST_BACKUP_STORAGE_KEY) ||
           localStorage.getItem('techdraw_last_backup_time') ||
           null;
  });

  // --- RIPRISTINO AUTOMATICO E PERSISTENZA STATO SESSIONE UI ---
  const [sessionRestoreRevision, setSessionRestoreRevision] = useState(0);
  const [restoredMobileWeekView, setRestoredMobileWeekView] = useState(false);
  const [restoredActiveMobileTab, setRestoredActiveMobileTab] = useState<number>(() => {
    const d = new Date().getDay();
    return d >= 1 && d <= 5 ? d - 1 : 0;
  });
  const [restoredSearchQuery, setRestoredSearchQuery] = useState('');
  const [restoredSearchSelectedClass, setRestoredSearchSelectedClass] = useState('all');
  const [restoredRemainingHoursYearId, setRestoredRemainingHoursYearId] = useState<string | null>(null);
  const [restoredExpandedTaskTemplateId, setRestoredExpandedTaskTemplateId] = useState<string | null>(null);
  const [restoredGuideOpenSections, setRestoredGuideOpenSections] = useState<Record<string, boolean>>({
    'registro-classi': true,
    'collegamento-materie': true
  });
  const [restoredGuideSearchQuery, setRestoredGuideSearchQuery] = useState('');
  const [restoredScrollPositions, setRestoredScrollPositions] = useState<ScrollPositionsMap>({});

  const liveMobileWeekViewRef = useRef(false);
  const liveActiveMobileTabRef = useRef(restoredActiveMobileTab);
  const liveSearchQueryRef = useRef('');
  const liveSearchSelectedClassRef = useRef('all');
  const liveRemainingHoursYearIdRef = useRef<string | null>(null);
  const liveExpandedTaskTemplateIdRef = useRef<string | null>(null);
  const liveGuideOpenSectionsRef = useRef<Record<string, boolean>>({
    'registro-classi': true,
    'collegamento-materie': true
  });
  const liveGuideSearchQueryRef = useRef('');
  const liveScrollPositionsRef = useRef<ScrollPositionsMap>({});
  const sessionPersisterRef = useRef(
    createUiSessionPersister({
      debounceMs: 350,
      onPreferencesPersistenceChange: (status) => {
        setUiPrefsPersistence(status);
      }
    })
  );

  const [lastBackedUpHash, setLastBackedUpHash] = useState<string | null>(() => getLastBackedUpStateHash());
  const [trackedPrefsVersion, setTrackedPrefsVersion] = useState<number>(0);
  const pendingBackupModalExportHashRef = useRef<string | null>(null);

  const getCurrentBackupTrackedPrefs = useCallback((): BackupTrackedPreferences => ({
    focusClass,
    isMobileWeekView: liveMobileWeekViewRef.current,
    remainingHoursYearId: liveRemainingHoursYearIdRef.current,
    guideOpenSections: { ...liveGuideOpenSectionsRef.current }
  }), [focusClass]);

  const markStateAsBackedUp = useCallback((backedUpHash: string) => {
    saveLastBackedUpStateHash(backedUpHash);
    setLastBackedUpHash(backedUpHash);
  }, []);

  const currentTrackedBackupHash = useMemo(() => {
    const liveState = buildCurrentLocalAppState();
    return computeBackupTrackedHash(liveState, {
      focusClass,
      isMobileWeekView: liveMobileWeekViewRef.current,
      remainingHoursYearId: liveRemainingHoursYearIdRef.current,
      guideOpenSections: { ...liveGuideOpenSectionsRef.current }
    });
  }, [buildCurrentLocalAppState, focusClass, trackedPrefsVersion]);

  // Al primo avvio senza hash di backup memorizzato, imposta la baseline sullo stato
  // idratato iniziale così all'apertura senza modifiche l'icona del floppy è grigio chiaro.
  useEffect(() => {
    if (!isInitialDbHydrated || schoolYears.length === 0) return;
    if (lastBackedUpHash === null) {
      markStateAsBackedUp(currentTrackedBackupHash);
    }
  }, [isInitialDbHydrated, schoolYears.length, lastBackedUpHash, currentTrackedBackupHash, markStateAsBackedUp]);

  const hasPendingBackupChanges = Boolean(
    isInitialDbHydrated &&
    lastBackedUpHash !== null &&
    currentTrackedBackupHash !== lastBackedUpHash
  );

  const hasUnsavedChanges = useMemo(
    () =>
      hasPendingBackupChanges ||
      hasUnsavedLocalChanges(persistenceStatus, {
        hasUnsavedDraft: hasUnsavedDraftEdits,
        hasPendingPreferences: uiPrefsPersistence.pending,
        hasPreferencesError: uiPrefsPersistence.error
      }),
    [hasPendingBackupChanges, persistenceStatus, hasUnsavedDraftEdits, uiPrefsPersistence]
  );

  const currentActiveScreen: ActiveModalScreen = useMemo(() => {
    if (isAssignmentModalOpen && selectedLesson) return 'assignment';
    if (isSearchModalOpen) return 'search';
    if (isRemainingHoursModalOpen) return 'remaining_hours';
    if (isClassFilterModalOpen) return 'class_filter';
    if (isTaskDatabaseModalOpen) return 'task_database';
    if (isGuideModalOpen) return 'guide';
    if (isBackupModalOpen) return 'backup';
    if (isSubjectManagerOpen) return 'subjects';
    if (isStartDateModalOpen) return 'start_date';
    if (isRecessModalOpen) return 'recess';
    if (isHoursSettingsModalOpen) return 'hours_settings';
    if (isProvisionalScheduleModalOpen) return 'provisional_schedule';
    if (isMonthPickerOpen) return 'month_picker';
    if (isDayStatusModalOpen && selectedDayStatusDate) return 'day_status';
    if (isSettingsMenuOpen) return 'settings';
    return 'schedule';
  }, [
    isAssignmentModalOpen, selectedLesson, isSearchModalOpen, isRemainingHoursModalOpen,
    isClassFilterModalOpen, isTaskDatabaseModalOpen, isGuideModalOpen, isBackupModalOpen,
    isSubjectManagerOpen, isStartDateModalOpen, isRecessModalOpen, isHoursSettingsModalOpen,
    isProvisionalScheduleModalOpen, isMonthPickerOpen, isDayStatusModalOpen, selectedDayStatusDate,
    isSettingsMenuOpen
  ]);

  const buildCurrentUiSessionState = useCallback((): UiSessionState => {
    return {
      schemaVersion: UI_SESSION_SCHEMA_VERSION,
      updatedAt: Date.now(),
      activeScreen: currentActiveScreen,
      currentDateStr: formatLocalDateString(currentDate),
      focusClass,
      selectedLessonRef: selectedLesson
        ? {
            lessonId: selectedLesson.lesson.id,
            dateStr: selectedLesson.dateStr,
            className: selectedLesson.lesson.className,
            subject: selectedLesson.lesson.subject,
            day: selectedLesson.lesson.day,
            hour: selectedLesson.lesson.hour
          }
        : null,
      highlightedLessonId,
      selectedDayStatusDateStr: selectedDayStatusDate ? formatLocalDateString(selectedDayStatusDate) : null,
      isMobileWeekView: liveMobileWeekViewRef.current,
      activeMobileTab: liveActiveMobileTabRef.current,
      searchQuery: liveSearchQueryRef.current,
      searchSelectedClass: liveSearchSelectedClassRef.current,
      remainingHoursYearId: liveRemainingHoursYearIdRef.current,
      expandedTaskTemplateId: liveExpandedTaskTemplateIdRef.current,
      guideOpenSections: { ...liveGuideOpenSectionsRef.current },
      guideSearchQuery: liveGuideSearchQueryRef.current,
      scrollPositions: { ...liveScrollPositionsRef.current }
    };
  }, [
    currentActiveScreen,
    currentDate,
    focusClass,
    selectedLesson,
    highlightedLessonId,
    selectedDayStatusDate
  ]);

  const buildCurrentUiSessionStateRef = useRef(buildCurrentUiSessionState);
  useEffect(() => {
    buildCurrentUiSessionStateRef.current = buildCurrentUiSessionState;
  }, [buildCurrentUiSessionState]);

  const scheduleCurrentSessionSave = useCallback(() => {
    if (!isSessionRestoredRef.current) return;
    sessionPersisterRef.current.scheduleSave(buildCurrentUiSessionStateRef.current());
  }, []);

  applyRestoredUiSessionRef.current = (rawSession: UiSessionState, loadedData: LocalAppState) => {
    const resolvedDays = loadedData.isSixDayWeek ? DAYS_SIX : DAYS;
    const reconciled = reconcileSessionWithAppData(rawSession, {
      schedule: loadedData.schedule || [],
      classes: loadedData.classes || [],
      schoolYears: loadedData.schoolYears || [],
      taskTemplates: loadedData.taskTemplates || [],
      visibleDays: resolvedDays
    });
    const s = reconciled.session;

    if (reconciled.resolvedCurrentDate) {
      setCurrentDate(reconciled.resolvedCurrentDate);
    }
    setFocusClass(s.focusClass);
    setHighlightedLessonId(s.highlightedLessonId);
    if (reconciled.resolvedLesson) {
      setSelectedLesson(reconciled.resolvedLesson);
    } else {
      setSelectedLesson(null);
    }
    if (reconciled.resolvedDayStatusDate) {
      setSelectedDayStatusDate(reconciled.resolvedDayStatusDate);
    } else {
      setSelectedDayStatusDate(null);
    }

    // Ripristina l'eventuale schermata / modale aperta al momento della chiusura
    setIsAssignmentModalOpen(s.activeScreen === 'assignment' && Boolean(reconciled.resolvedLesson));
    setIsSettingsMenuOpen(s.activeScreen === 'settings');
    setIsSearchModalOpen(s.activeScreen === 'search');
    setIsRemainingHoursModalOpen(s.activeScreen === 'remaining_hours');
    setIsClassFilterModalOpen(s.activeScreen === 'class_filter');
    setIsTaskDatabaseModalOpen(s.activeScreen === 'task_database');
    setIsGuideModalOpen(s.activeScreen === 'guide');
    setIsBackupModalOpen(s.activeScreen === 'backup');
    setIsSubjectManagerOpen(s.activeScreen === 'subjects');
    setIsStartDateModalOpen(s.activeScreen === 'start_date');
    setIsRecessModalOpen(s.activeScreen === 'recess');
    setIsHoursSettingsModalOpen(s.activeScreen === 'hours_settings');
    setIsProvisionalScheduleModalOpen(s.activeScreen === 'provisional_schedule');
    setIsMonthPickerOpen(s.activeScreen === 'month_picker');
    setIsDayStatusModalOpen(s.activeScreen === 'day_status' && Boolean(reconciled.resolvedDayStatusDate));

    // Ripristina preferenze UI, filtri, pannelli espansi e posizioni di scorrimento
    liveMobileWeekViewRef.current = s.isMobileWeekView;
    liveActiveMobileTabRef.current = s.activeMobileTab;
    liveSearchQueryRef.current = s.searchQuery;
    liveSearchSelectedClassRef.current = s.searchSelectedClass;
    liveRemainingHoursYearIdRef.current = s.remainingHoursYearId;
    liveExpandedTaskTemplateIdRef.current = s.expandedTaskTemplateId;
    liveGuideOpenSectionsRef.current = { ...s.guideOpenSections };
    liveGuideSearchQueryRef.current = s.guideSearchQuery;
    liveScrollPositionsRef.current = { ...s.scrollPositions };

    setRestoredMobileWeekView(s.isMobileWeekView);
    setRestoredActiveMobileTab(s.activeMobileTab);
    setRestoredSearchQuery(s.searchQuery);
    setRestoredSearchSelectedClass(s.searchSelectedClass);
    setRestoredRemainingHoursYearId(s.remainingHoursYearId);
    setRestoredExpandedTaskTemplateId(s.expandedTaskTemplateId);
    setRestoredGuideOpenSections({ ...s.guideOpenSections });
    setRestoredGuideSearchQuery(s.guideSearchQuery);
    setRestoredScrollPositions({ ...s.scrollPositions });
    setTrackedPrefsVersion((v) => v + 1);
    setSessionRestoreRevision((prev) => prev + 1);
    return s;
  };

  // Salvataggio automatico debounced al variare dello stato UI principale
  useEffect(() => {
    if (!isSessionRestoredRef.current) return;
    sessionPersisterRef.current.scheduleSave(buildCurrentUiSessionState());
  }, [buildCurrentUiSessionState]);

  // Flush sincrono su chiusura scheda, refresh, cambio visibilità o chiusura browser
  useEffect(() => {
    const flushAllStateOnExit = () => {
      if (isLocalDbReadyRef.current && latestAppStateRef.current) {
        flushAppStateMirrorSync(latestAppStateRef.current);
      }
      if (isSessionRestoredRef.current) {
        sessionPersisterRef.current.flushNow(buildCurrentUiSessionStateRef.current());
      }
    };
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      flushAllStateOnExit();
      const hasUnconfirmedData =
        pendingWritesCountRef.current > 0 ||
        (latestDesiredHashRef.current !== null &&
          confirmedPersistedHashRef.current !== latestDesiredHashRef.current);
      if (hasUnconfirmedData) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushAllStateOnExit();
      }
    };

    window.addEventListener('pagehide', flushAllStateOnExit);
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('pagehide', flushAllStateOnExit);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      sessionPersisterRef.current.cancel();
    };
  }, []);

  const handleScheduleUiViewChange = useCallback((view: { isMobileWeekView: boolean; activeMobileTab: number }) => {
    const mobileViewChanged = liveMobileWeekViewRef.current !== view.isMobileWeekView;
    liveMobileWeekViewRef.current = view.isMobileWeekView;
    liveActiveMobileTabRef.current = view.activeMobileTab;
    if (mobileViewChanged) {
      setTrackedPrefsVersion((v) => v + 1);
    }
    scheduleCurrentSessionSave();
  }, [scheduleCurrentSessionSave]);

  const handleScrollPositionChange = useCallback((key: ScrollContainerKey, scrollTop: number) => {
    liveScrollPositionsRef.current[key] = Math.max(0, Math.round(scrollTop));
    scheduleCurrentSessionSave();
  }, [scheduleCurrentSessionSave]);

  const handleSearchFilterChange = useCallback((filters: { query: string; selectedClass: string }) => {
    liveSearchQueryRef.current = filters.query;
    liveSearchSelectedClassRef.current = filters.selectedClass;
    scheduleCurrentSessionSave();
  }, [scheduleCurrentSessionSave]);

  const handleGuideStateChange = useCallback((guideState: { openSections: Record<string, boolean>; searchQuery: string }) => {
    const prevSectionsJson = JSON.stringify(liveGuideOpenSectionsRef.current);
    const nextSectionsJson = JSON.stringify(guideState.openSections);
    liveGuideOpenSectionsRef.current = { ...guideState.openSections };
    liveGuideSearchQueryRef.current = guideState.searchQuery;
    if (prevSectionsJson !== nextSectionsJson) {
      setTrackedPrefsVersion((v) => v + 1);
    }
    scheduleCurrentSessionSave();
  }, [scheduleCurrentSessionSave]);

  const handleRemainingHoursYearChange = useCallback((yearId: string) => {
    const normalized = yearId || null;
    const changed = liveRemainingHoursYearIdRef.current !== normalized;
    liveRemainingHoursYearIdRef.current = normalized;
    setRestoredRemainingHoursYearId(normalized);
    if (changed) {
      setTrackedPrefsVersion((v) => v + 1);
    }
    scheduleCurrentSessionSave();
  }, [scheduleCurrentSessionSave]);

  const handleExpandedTaskTemplateChange = useCallback((templateId: string | null) => {
    liveExpandedTaskTemplateIdRef.current = templateId;
    setRestoredExpandedTaskTemplateId(templateId);
    scheduleCurrentSessionSave();
  }, [scheduleCurrentSessionSave]);

  const handleSearchScrollChange = useCallback((top: number) => {
    handleScrollPositionChange('searchModal', top);
  }, [handleScrollPositionChange]);

  const handleRemainingHoursScrollChange = useCallback((top: number) => {
    handleScrollPositionChange('remainingHoursModal', top);
  }, [handleScrollPositionChange]);

  const handleGuideScrollChange = useCallback((top: number) => {
    handleScrollPositionChange('guideModal', top);
  }, [handleScrollPositionChange]);

  const handleDayHeaderClick = (date: Date) => { setSelectedDayStatusDate(date); setIsDayStatusModalOpen(true); };

  const resolveLessonForDateAndSlot = useCallback((day: DayOfWeek, hour: number, date: Date, currentSchedule: Lesson[] = schedule): Lesson | null => {
    const dateStr = getLocalDateStr(date);
    const yearForDate = schoolYears.find(y => dateStr >= y.startDate && dateStr <= y.endDate) || schoolYears[0];
    if (!yearForDate) return null;

    const mondayDateStr = getMondayDateStr(date);
    const isProvisional = isDateInProvisionalPeriod(dateStr, provisionalPeriods);

    if (isProvisional) {
      const provLesson = currentSchedule.find(l => 
        l.isProvisional && 
        l.weekStart === mondayDateStr && 
        l.day === day && 
        l.hour === hour && 
        (l.schoolYearId === yearForDate.id || (!l.schoolYearId && yearForDate.id === schoolYears[0]?.id))
      );
      if (provLesson) {
        if (provLesson.isDeleted || !provLesson.className) return null;
        return provLesson;
      }
      const periodForDate = getProvisionalPeriodForDate(dateStr, provisionalPeriods);
      if (periodForDate) {
        const periodLesson = currentSchedule.find(l =>
          l.isProvisional &&
          l.periodId === periodForDate.id &&
          l.day === day &&
          l.hour === hour &&
          (l.schoolYearId === yearForDate.id || (!l.schoolYearId && yearForDate.id === schoolYears[0]?.id))
        );
        if (periodLesson) {
          if (periodLesson.isDeleted || !periodLesson.className) return null;
          return periodLesson;
        }
      }
    }

    // 1. Look for week-specific definitive lesson (e.g. weekStart === mondayDateStr)
    const weekSpecific = currentSchedule.find(l => 
      !l.isProvisional && 
      !l.isDeleted &&
      l.weekStart === mondayDateStr &&
      l.day === day && 
      l.hour === hour && 
      (l.schoolYearId === yearForDate.id || (!l.schoolYearId && yearForDate.id === schoolYears[0]?.id))
    );
    if (weekSpecific) {
      if (weekSpecific.isDeleted || !weekSpecific.className) return null;
      return weekSpecific;
    }

    // 2. Fallback to base definitive lesson (lessons without weekStart)
    const baseLesson = currentSchedule.find(l => 
      !l.isProvisional && 
      !l.isDeleted &&
      !l.weekStart &&
      l.day === day && 
      l.hour === hour && 
      (l.schoolYearId === yearForDate.id || (!l.schoolYearId && yearForDate.id === schoolYears[0]?.id))
    );
    return baseLesson || null;
  }, [schedule, schoolYears, provisionalPeriods, isSixDayWeek]);

  const addLinesWithoutDuplicates = (existingText: string | undefined | null, linesToAdd: string | undefined | null) => {
    if (!linesToAdd) return existingText || '';
    const currentLines = (existingText || '').replace(/\r/g, '').split('\n').filter(l => l.trim().length > 0);
    const cleanExisting = new Set(currentLines.map(l => l.replace(/\{[VXO]\}/g, '').trim()));
    const toAdd = (linesToAdd || '').replace(/\r/g, '').split('\n').filter(l => l.trim().length > 0);
    const result = [...currentLines];
    toAdd.forEach(line => {
      const clean = line.replace(/\{[VXO]\}/g, '').trim();
      if (clean.length > 0 && !cleanExisting.has(clean)) {
        result.push(line);
        cleanExisting.add(clean);
      }
    });
    return result.join('\n');
  };

  const findNextValidLesson = (
    startDateStr: string, 
    className: string, 
    subject: string, 
    scheduleList: Lesson[] = schedule, 
    specialDaysList: SpecialDay[] = specialDays, 
    notesList: LessonNote[] = lessonNotes, 
    _activeDaysList: DayOfWeek[] = visibleDays, 
    skipSameDay: boolean = false
  ) => {
    const [y, m, d] = startDateStr.split('-').map(Number);
    let current = new Date(y, m - 1, d, 12, 0, 0); 
    if (skipSameDay) current.setDate(current.getDate() + 1);

    // Tipologie di giornate speciali che bloccano completamente l'attività
    const BLOCKING_DAY_TYPES = ['ASSEMBLY', 'PERMISSION', 'SICK', 'SCHOOL_CLOSED', 'TRIP'];

    // Tipologie di note/lezioni incompatibili con l'assegnazione o lo spostamento di compiti:
    // Eventi di scuola/classe: assemblea, lezione saltata, gita
    // Verifiche e prove: compito scritto, compito pratico, compito di teoria/interrogazione
    // NOTA: "Consegna elaborati" è considerata data DISPONIBILE e i compiti possono esservi regolarmente assegnati.
    const INCOMPATIBLE_LESSON_TYPES = [
      'assembly',
      'skipped_lesson',
      'trip',
      'written_exam',
      'practical_exam',
      'oral_exam'
    ];

    // Pattern testuale che rileva compiti in classe, verifiche, prove d'esame, interrogazioni programmate
    // (esclusa "Consegna elaborati", che è data valida e disponibile per i compiti)
    const EXAM_OR_BLOCKING_PATTERN = /(COMPITO\s+IN\s+CLASSE|VERIFICA|COMPITO\s+SCRITTO|COMPITO\s+PRATICO|COMPITO\s+(DI\s+)?TEORIA|INTERROGAZIONE\s+PROGRAMMATA|PROVA\s+(SCRITTA|ORALE|PRATICA|D'ESAME|DI\s+RECUPERO|COMUNE)|TEST\s+(SCRITTO|PRATICO|ORALE|DI\s+VERIFICA)|SIMULAZIONE)/i;
    
    const matchingSubjectNames = getMatchingSubjectNames(subject, subjects, linkedSubjectGroups)
      .map(n => n.trim().toLowerCase());

    const cleanTargetClass = (className || '').replace(/\s+/g, '').toUpperCase();

    // Funzione helper per verificare se una nota è incompatibile (esame/verifica/evento)
    const isNoteIncompatible = (note: LessonNote | undefined): boolean => {
      if (!note) return false;
      if (note.type && INCOMPATIBLE_LESSON_TYPES.includes(note.type as any)) return true;
      const allText = `${note.toDo || ''} ${note.toCheck || ''} ${note.misc || ''}`;
      if (EXAM_OR_BLOCKING_PATTERN.test(allText)) return true;
      return false;
    };

    for (let i = 0; i < 365; i++) {
        const dateStr = getLocalDateStr(current);

        // 1. Verifica anno scolastico di appartenenza
        const yearForDate = schoolYears.find(y => dateStr >= y.startDate && dateStr <= y.endDate);
        if (!yearForDate) {
          current.setDate(current.getDate() + 1);
          continue;
        }

        // 2. Verifica chiusure scolastiche (vacanze natalizie, pasquali, ponti)
        const effectiveClosures = (yearForDate.closures && yearForDate.closures.length > 0) 
          ? yearForDate.closures 
          : schoolClosures;
        const isClosure = effectiveClosures.some(sc => dateStr >= sc.startDate && dateStr <= sc.endDate);
        if (isClosure) {
          current.setDate(current.getDate() + 1);
          continue;
        }

        // 3. Verifica eventi speciali della giornata (malattia, permesso, assemblea d'istituto, chiusura straordinaria, gita)
        const specialDay = specialDaysList.find(sd => sd.date === dateStr);
        const isBlockingDay = specialDay && BLOCKING_DAY_TYPES.includes(specialDay.type as any);
        if (isBlockingDay) {
          current.setDate(current.getDate() + 1);
          continue;
        }

        // 4. Verifica giorno della settimana e se fa parte dei giorni attivi (settimana a 5 o 6 giorni)
        const dayIndex = current.getDay(); 
        const dayMap = [null, DayOfWeek.LUN, DayOfWeek.MAR, DayOfWeek.MER, DayOfWeek.GIO, DayOfWeek.VEN, DayOfWeek.SAB];
        const dayName = dayMap[dayIndex];
        const isSixDay = yearForDate.isSixDayWeek ?? isSixDayWeek;
        const allowedDays = isSixDay ? DAYS_SIX : DAYS;

        if (dayName && allowedDays.includes(dayName)) {
            const dailyLessons: Lesson[] = [];
            for (let h = 1; h <= maxHours; h++) {
                const l = resolveLessonForDateAndSlot(dayName, h, current, scheduleList);
                if (l && (l.className || '').replace(/\s+/g, '').toUpperCase() === cleanTargetClass) {
                    dailyLessons.push(l);
                }
            }
            dailyLessons.sort((a, b) => a.hour - b.hour);
            
            // Lezioni candidate che corrispondono alla classe e alla materia (o materie collegate)
            const candidateLessons = dailyLessons.filter(l => {
                if (!l.className || l.className === 'BUCO' || l.className === 'DISP' || isDisposizioneLesson(l)) return false;
                if (!l.subject) return true;
                if (!subject) return true;
                return matchingSubjectNames.includes(l.subject.trim().toLowerCase());
            });

            if (candidateLessons.length > 0) {
                // Verifichiamo se in questa data c'è già una verifica / compito in classe / evento per questa classe e materia
                const dayNotesForClassAndSubject = notesList.filter(n => {
                    if (n.date !== dateStr) return false;
                    const nClass = (n.className || '').replace(/\s+/g, '').toUpperCase();
                    if (nClass && nClass === cleanTargetClass) {
                        const nSubj = (n.subject || '').trim().toLowerCase();
                        if (!nSubj || !subject || matchingSubjectNames.includes(nSubj)) return true;
                    }
                    return candidateLessons.some(cl => cl.id === n.lessonId);
                });

                const isDayOccupiedByExam = dayNotesForClassAndSubject.some(n => isNoteIncompatible(n));
                if (isDayOccupiedByExam) {
                    // Questa data è occupata da un compito in classe, verifica o evento particolare: saltiamo al giorno successivo!
                    current.setDate(current.getDate() + 1);
                    continue;
                }

                // Cerchiamo la prima lezione libera tra quelle candidate
                for (const targetLesson of candidateLessons) {
                    const lessonNote = notesList.find(n => n.lessonId === targetLesson.id && n.date === dateStr);
                    if (!isNoteIncompatible(lessonNote)) {
                        return { lesson: targetLesson, dateStr };
                    }
                }
            }
        }
        current.setDate(current.getDate() + 1);
    }
    return null;
  };

  const removeText = (original: string | undefined | null, toRemove: string) => {
      if (!original) return '';
      if (!toRemove) return original;
      const linesOriginal = original.replace(/\r/g, '').split('\n');
      const linesToRemove = toRemove.replace(/\r/g, '').split('\n');
      const filtered = linesOriginal.filter(line => {
          const cleanLine = line.replace(/\{[VXO]\}/g, '').trim();
          return cleanLine.length > 0 && !linesToRemove.some(r => r.replace(/\{[VXO]\}/g, '').trim() === cleanLine);
      });
      return filtered.join('\n').trim();
  };

  // Fonte autorevole dello stato corrente per evitare sovrascritture da closure React obsolete
  // quando più mutazioni avvengono nello stesso tick (es. propagazione + salvataggio nota in AssignmentModal).
  const getAuthState = (): LocalAppState => latestAppStateRef.current || buildCurrentLocalAppStateRef.current();

  const handleSaveDayStatus = (type: SpecialDayType | null) => {
    if (!selectedDayStatusDate) return;
    const auth = getAuthState();
    const dateStr = getLocalDateStr(selectedDayStatusDate);
    
    // Calcoliamo i nuovi giorni speciali prima della ricerca della lezione successiva
    let newSpecialDays = auth.specialDays.filter(sd => sd.date !== dateStr);
    if (type) newSpecialDays.push({ date: dateStr, type });

    // Creiamo una copia profonda delle note per evitare problemi di stato asincrono
    let notesToUpdate = auth.lessonNotes.map(note => ({...note}));
    let contentMoved = false;

    if (type && type !== null) {
        const dayName = [null, DayOfWeek.LUN, DayOfWeek.MAR, DayOfWeek.MER, DayOfWeek.GIO, DayOfWeek.VEN, DayOfWeek.SAB][selectedDayStatusDate.getDay()];
        if (dayName) {
            const dayLessons: Lesson[] = [];
            for (let h = 1; h <= auth.maxHours; h++) {
                const l = resolveLessonForDateAndSlot(dayName, h, selectedDayStatusDate, auth.schedule);
                if (l) dayLessons.push(l);
            }
            dayLessons.sort((a, b) => a.hour - b.hour);
            
            dayLessons.forEach(sourceLesson => {
                 const sourceNoteIndex = findTargetNoteIndex(notesToUpdate, sourceLesson.id, dateStr, sourceLesson.className, sourceLesson.subject, sourceLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
                 if (sourceNoteIndex >= 0) {
                     const note = { ...notesToUpdate[sourceNoteIndex] };
                     if (note.toCheck || note.toDo || note.misc) {
                        // Passiamo newSpecialDays e notesToUpdate alla funzione di ricerca per riflettere lo stato aggiornato
                        const next = findNextValidLesson(dateStr, sourceLesson.className, sourceLesson.subject, auth.schedule, newSpecialDays, notesToUpdate, visibleDays, true);
                        if (next) {
                            const { lesson: targetLesson, dateStr: targetDateStr } = next;
                            const targetNoteIndex = findTargetNoteIndex(notesToUpdate, targetLesson.id, targetDateStr, targetLesson.className, targetLesson.subject, targetLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
                            
                            let targetNote: LessonNote;
                            if (targetNoteIndex >= 0) {
                                targetNote = { ...notesToUpdate[targetNoteIndex], hour: targetLesson.hour };
                            } else {
                                targetNote = { lessonId: targetLesson.id, date: targetDateStr, hour: targetLesson.hour, className: targetLesson.className, subject: targetLesson.subject, toCheck: '', checkStatus: 'pending', toDo: '', doStatus: 'pending', misc: '', miscStatus: 'pending', type: 'lesson', reSynced: false };
                            }

                            targetNote.toCheck = addLinesWithoutDuplicates(targetNote.toCheck, note.toCheck);
                            targetNote.toDo = addLinesWithoutDuplicates(targetNote.toDo, note.toDo);
                            targetNote.misc = addLinesWithoutDuplicates(targetNote.misc, note.misc);
                            targetNote.reSynced = false;
                            
                            if (targetNoteIndex >= 0) {
                                notesToUpdate[targetNoteIndex] = targetNote;
                            } else {
                                notesToUpdate.push(targetNote);
                            }

                            note.toCheck = ''; note.toDo = ''; note.misc = '';
                            notesToUpdate[sourceNoteIndex] = note;
                            contentMoved = true;
                        }
                     }
                 }
            });
        }
    }
    
    // IMPORTANTE: Aggiorniamo lo stato e persistiamo nel database locale con i NUOVI dati
    setSpecialDays(newSpecialDays);
    setLessonNotes(notesToUpdate);
    
    persistLocalChanges({ 
        specialDays: newSpecialDays, 
        lessonNotes: notesToUpdate 
    });

    if (contentMoved) { 
        showToast('Tutti i compiti del giorno sono stati spostati alla prima data utile.', 'success'); 
    }
  };

  const handleNavigate = (direction: 'prev' | 'next' | 'today') => {
    const newDate = new Date(currentDate);
    if (direction === 'today') setCurrentDate(new Date());
    else if (direction === 'next') {
      const currentDay = newDate.getDay();
      const diffToMonday = currentDay === 0 ? 1 : 1 - currentDay;
      newDate.setDate(newDate.getDate() + diffToMonday + 7);
      setCurrentDate(newDate);
    } else {
      const currentDay = newDate.getDay();
      const targetDay = isSixDayWeek ? 6 : 5; 
      const diffToTarget = currentDay === 0 ? (targetDay - 7) : (targetDay - currentDay);
      newDate.setDate(newDate.getDate() + diffToTarget - 7);
      setCurrentDate(newDate);
    }
  };

  const handleSelectMonth = (date: Date) => { setCurrentDate(date); };
  const handleLessonClick = (lesson: Lesson, dateStr: string) => { 
    const mondayDateStr = getMondayFromDateStr(dateStr);
    const enrichedLesson = (isDisposizioneLesson(lesson) && !lesson.weekStart)
      ? { ...lesson, weekStart: mondayDateStr, repeatMode: lesson.repeatMode || 'weekly' }
      : lesson;
    setSelectedLesson({ lesson: enrichedLesson, dateStr }); 
    setIsAssignmentModalOpen(true); 
  };
  const handleEmptySlotClick = (day: DayOfWeek, hour: number, dateStr?: string) => { 
    setSelectedLesson(null);
    setAddLessonSlot({ day, hour, dateStr }); 
    setIsAddLessonModalOpen(true); 
  };

  const activeSchoolYear = useMemo(() => {
    const dateStr = getLocalDateStr(currentDate);
    return schoolYears.find(y => dateStr >= y.startDate && dateStr <= y.endDate) || schoolYears[0];
  }, [currentDate, schoolYears]);

  const filteredSchedule = useMemo(() => {
    const dateStr = getLocalDateStr(currentDate);
    const yearForDate = schoolYears.find(y => dateStr >= y.startDate && dateStr <= y.endDate);
    
    if (!yearForDate) return [];
    
    return schedule.filter(l => {
        if (l.schoolYearId) return l.schoolYearId === yearForDate.id;
        // Se non ha ID, lo associamo al primo anno scolastico definito
        return yearForDate.id === schoolYears[0]?.id;
    });
  }, [schedule, currentDate, schoolYears]);

  const activeClasses = useMemo(() => {
    if (!activeSchoolYear) return classes;
    const yearClasses = classes.filter(c => c.schoolYearId === activeSchoolYear.id);
    if (yearClasses.length > 0) return yearClasses;
    const unassigned = classes.filter(c => !c.schoolYearId);
    return unassigned.length > 0 ? unassigned : classes;
  }, [classes, activeSchoolYear]);

  const activeSubjects = useMemo(() => {
    if (!activeSchoolYear) return subjects;
    const yearSubjects = subjects.filter(s => s.schoolYearId === activeSchoolYear.id);
    if (yearSubjects.length > 0) return yearSubjects;
    const unassigned = subjects.filter(s => !s.schoolYearId);
    return unassigned.length > 0 ? unassigned : subjects;
  }, [subjects, activeSchoolYear]);

  const handleAddLesson = (className: string, subject: string, room: string, repeatMode?: RepeatMode) => {
    if (addLessonSlot && activeSchoolYear) {
      const auth = getAuthState();
      const targetDateStr = addLessonSlot.dateStr || getLocalDateStr(currentDate);
      const mondayDateStr = getMondayFromDateStr(targetDateStr);
      const isProvisional = isWeekInProvisionalPeriod(mondayDateStr, auth.provisionalPeriods, auth.isSixDayWeek) || isDateInProvisionalPeriod(targetDateStr, auth.provisionalPeriods);
      const isDisposiz = isDisposizioneLesson({ className } as Lesson);

      if (isProvisional) {
        const newLesson: Lesson = { 
          id: crypto.randomUUID(), 
          day: addLessonSlot.day, 
          hour: addLessonSlot.hour, 
          className, 
          subject, 
          room, 
          weekStart: mondayDateStr,
          schoolYearId: activeSchoolYear.id,
          isProvisional: true,
          ...(isDisposiz ? { repeatMode: repeatMode || 'none' } : {})
        };
        const cleanSchedule = auth.schedule.filter(l => 
          !(l.isProvisional && l.weekStart === mondayDateStr && (l.schoolYearId === activeSchoolYear.id || (!l.schoolYearId && activeSchoolYear.id === auth.schoolYears[0]?.id)) && l.day === addLessonSlot.day && l.hour === addLessonSlot.hour)
        );
        let newSchedule = [...cleanSchedule, newLesson];
        if (isDisposiz && (repeatMode === 'weekly' || repeatMode === 'biweekly')) {
          const res = applyLessonRepetition(newLesson, targetDateStr, repeatMode, newSchedule, activeSchoolYear, auth.specialDays, auth.schoolClosures);
          newSchedule = res.updatedSchedule;
        }
        setSchedule(newSchedule);
        setIsAddLessonModalOpen(false);
        setAddLessonSlot(null);
        persistLocalChanges({ schedule: newSchedule });
      } else {
        const newLesson: Lesson = { 
          id: crypto.randomUUID(), 
          day: addLessonSlot.day, 
          hour: addLessonSlot.hour, 
          className, 
          subject, 
          room, 
          schoolYearId: activeSchoolYear.id,
          isProvisional: false,
          ...(isDisposiz ? {
            weekStart: mondayDateStr,
            repeatMode: repeatMode || 'none',
          } : {})
        };
        const cleanSchedule = auth.schedule.filter(l => 
          !(
            !l.isProvisional &&
            (l.schoolYearId === activeSchoolYear.id || (!l.schoolYearId && activeSchoolYear.id === auth.schoolYears[0]?.id)) &&
            l.day === addLessonSlot.day &&
            l.hour === addLessonSlot.hour &&
            (!l.weekStart || l.weekStart === mondayDateStr)
          )
        );
        let newSchedule = [...cleanSchedule, newLesson];
        if (isDisposiz && (repeatMode === 'weekly' || repeatMode === 'biweekly')) {
          const res = applyLessonRepetition(newLesson, targetDateStr, repeatMode, newSchedule, activeSchoolYear, auth.specialDays, auth.schoolClosures);
          newSchedule = res.updatedSchedule;
        }
        setSchedule(newSchedule);
        setIsAddLessonModalOpen(false);
        setAddLessonSlot(null);
        persistLocalChanges({ schedule: newSchedule });
      }
    }
  };

  const handleDeleteLesson = (id: string, dateStrOverride?: string) => {
    const auth = getAuthState();
    const targetDateStr = dateStrOverride || selectedLesson?.dateStr || getLocalDateStr(currentDate);
    const mondayDateStr = getMondayFromDateStr(targetDateStr);
    const isProvisional = isWeekInProvisionalPeriod(mondayDateStr, auth.provisionalPeriods, auth.isSixDayWeek) || isDateInProvisionalPeriod(targetDateStr, auth.provisionalPeriods);
    const existingLesson = auth.schedule.find(l => l.id === id);

    if (isProvisional && existingLesson && activeSchoolYear) {
      const tombstone: Lesson = {
        id: crypto.randomUUID(),
        day: existingLesson.day,
        hour: existingLesson.hour,
        className: '',
        subject: '',
        room: '',
        weekStart: mondayDateStr,
        schoolYearId: existingLesson.schoolYearId || activeSchoolYear.id,
        isProvisional: true,
        isDeleted: true
      };

      const isProvForThisWeek = existingLesson.isProvisional && existingLesson.weekStart === mondayDateStr;

      const cleanSchedule = auth.schedule.filter(l => {
        if (isProvForThisWeek && l.id === id) return false;
        if (l.isProvisional && l.weekStart === mondayDateStr && (l.schoolYearId === tombstone.schoolYearId || (!l.schoolYearId && tombstone.schoolYearId === auth.schoolYears[0]?.id)) && l.day === tombstone.day && l.hour === tombstone.hour) {
          return false;
        }
        return true;
      });
      const newSchedule = [...cleanSchedule, tombstone];
      setSchedule(newSchedule);
      persistLocalChanges({ schedule: newSchedule });
    } else {
      const newSchedule = auth.schedule.filter(l => !(l.id === id && !l.isProvisional));
      setSchedule(newSchedule);
      persistLocalChanges({ schedule: newSchedule });
    }
  };

  const handleSwapLessons = (sourceLessonId: string, targetDay: DayOfWeek, targetHour: number, sourceDateStr?: string, targetDateStr?: string) => {
      const auth = getAuthState();
      const sourceLesson = auth.schedule.find(l => l.id === sourceLessonId);
      if (!sourceLesson || !activeSchoolYear) return;

      const effectiveSourceDateStr = sourceDateStr || targetDateStr || getLocalDateStr(currentDate);
      const effectiveTargetDateStr = targetDateStr || sourceDateStr || effectiveSourceDateStr;

      if (sourceLesson.day === targetDay && sourceLesson.hour === targetHour && effectiveSourceDateStr === effectiveTargetDateStr) {
          return;
      }

      const mondayDateStr = getMondayFromDateStr(effectiveSourceDateStr);
      const targetMondayDateStr = getMondayFromDateStr(effectiveTargetDateStr);

      const isProvisional = Boolean(
        sourceLesson.isProvisional ||
        isWeekInProvisionalPeriod(mondayDateStr, auth.provisionalPeriods, auth.isSixDayWeek) ||
        isWeekInProvisionalPeriod(targetMondayDateStr, auth.provisionalPeriods, auth.isSixDayWeek) ||
        isDateInProvisionalPeriod(effectiveSourceDateStr, auth.provisionalPeriods) ||
        isDateInProvisionalPeriod(effectiveTargetDateStr, auth.provisionalPeriods)
      );

      if (isProvisional) {
        const [ty, tm, td] = effectiveTargetDateStr.split('-').map(Number);
        const targetDate = new Date(ty, tm - 1, td, 12, 0, 0);
        const targetLesson = resolveLessonForDateAndSlot(targetDay, targetHour, targetDate, auth.schedule);

        let newSchedule = auth.schedule.filter(l => {
          if (
            l.isProvisional &&
            l.weekStart === mondayDateStr &&
            (l.schoolYearId === activeSchoolYear.id || (!l.schoolYearId && activeSchoolYear.id === auth.schoolYears[0]?.id))
          ) {
            if ((l.day === sourceLesson.day && l.hour === sourceLesson.hour) || (l.day === targetDay && l.hour === targetHour)) {
              return false;
            }
            if (l.id === sourceLessonId || (targetLesson && l.id === targetLesson.id)) {
              return false;
            }
          }
          return true;
        });

        const newTargetProvId = crypto.randomUUID();
        const newTargetProv: Lesson = {
          id: newTargetProvId,
          day: targetDay,
          hour: targetHour,
          className: sourceLesson.className,
          subject: sourceLesson.subject,
          room: sourceLesson.room,
          weekStart: mondayDateStr,
          schoolYearId: sourceLesson.schoolYearId || activeSchoolYear.id,
          isProvisional: true,
          isDeleted: false
        };
        newSchedule.push(newTargetProv);

        let newSourceProv: Lesson | null = null;
        if (targetLesson && targetLesson.className && !targetLesson.isDeleted) {
          const newSourceProvId = crypto.randomUUID();
          newSourceProv = {
            id: newSourceProvId,
            day: sourceLesson.day,
            hour: sourceLesson.hour,
            className: targetLesson.className,
            subject: targetLesson.subject,
            room: targetLesson.room,
            weekStart: mondayDateStr,
            schoolYearId: targetLesson.schoolYearId || activeSchoolYear.id,
            isProvisional: true,
            isDeleted: false
          };
          newSchedule.push(newSourceProv);
        } else {
          newSchedule.push({
            id: crypto.randomUUID(),
            day: sourceLesson.day,
            hour: sourceLesson.hour,
            className: '',
            subject: '',
            room: '',
            weekStart: mondayDateStr,
            schoolYearId: activeSchoolYear.id,
            isProvisional: true,
            isDeleted: true
          });
        }

        let newNotes = auth.lessonNotes.map(note => {
          if (note.lessonId === sourceLessonId && note.date === effectiveSourceDateStr) {
            return {
              ...note,
              lessonId: newTargetProv.id,
              date: effectiveTargetDateStr,
              hour: targetHour,
              className: sourceLesson.className,
              subject: sourceLesson.subject
            };
          }
          if (targetLesson && note.lessonId === targetLesson.id && note.date === effectiveTargetDateStr) {
            if (newSourceProv) {
              return {
                ...note,
                lessonId: newSourceProv.id,
                date: effectiveSourceDateStr,
                hour: sourceLesson.hour,
                className: targetLesson.className,
                subject: targetLesson.subject
              };
            }
          }
          return note;
        });

        setSchedule(newSchedule);
        setLessonNotes(newNotes);
        persistLocalChanges({ schedule: newSchedule, lessonNotes: newNotes });

        if (selectedLesson && selectedLesson.lesson.id === sourceLessonId && selectedLesson.dateStr === effectiveSourceDateStr) {
          setSelectedLesson({ lesson: newTargetProv, dateStr: effectiveTargetDateStr });
        }
      } else {
        const targetLesson = auth.schedule.find(
          l => !l.isProvisional &&
               !l.isDeleted &&
               (l.schoolYearId === activeSchoolYear.id || (!l.schoolYearId && activeSchoolYear.id === auth.schoolYears[0]?.id)) &&
               l.day === targetDay &&
               l.hour === targetHour
        );

        let newSchedule = auth.schedule.filter(l => l.id !== sourceLessonId);
        if (targetLesson) {
          newSchedule = newSchedule.filter(l => l.id !== targetLesson.id);
          newSchedule.push({
            ...targetLesson,
            day: sourceLesson.day,
            hour: sourceLesson.hour
          });
        }
        newSchedule.push({
          ...sourceLesson,
          day: targetDay,
          hour: targetHour
        });

        const newNotes = auth.lessonNotes.map(note => {
          if (note.lessonId === sourceLessonId && note.date === effectiveSourceDateStr) {
            return {
              ...note,
              date: effectiveTargetDateStr,
              hour: targetHour,
              className: sourceLesson.className,
              subject: sourceLesson.subject
            };
          }
          if (targetLesson && note.lessonId === targetLesson.id && note.date === effectiveTargetDateStr) {
            return {
              ...note,
              date: effectiveSourceDateStr,
              hour: sourceLesson.hour,
              className: targetLesson.className,
              subject: targetLesson.subject
            };
          }
          return note;
        });

        setSchedule(newSchedule);
        setLessonNotes(newNotes);
        persistLocalChanges({ schedule: newSchedule, lessonNotes: newNotes });

        if (selectedLesson && selectedLesson.lesson.id === sourceLessonId && selectedLesson.dateStr === effectiveSourceDateStr) {
          setSelectedLesson({
            lesson: { ...sourceLesson, day: targetDay, hour: targetHour },
            dateStr: effectiveTargetDateStr
          });
        }
      }
  };

  const handleEditLesson = (lessonId: string, className: string, subject: string, room: string, dateStrOverride?: string, repeatMode?: RepeatMode) => {
    const auth = getAuthState();
    const targetDateStr = dateStrOverride || selectedLesson?.dateStr || getLocalDateStr(currentDate);
    const mondayDateStr = getMondayFromDateStr(targetDateStr);
    const isProvisional = isWeekInProvisionalPeriod(mondayDateStr, auth.provisionalPeriods, auth.isSixDayWeek) || isDateInProvisionalPeriod(targetDateStr, auth.provisionalPeriods);
    const existingLesson = auth.schedule.find(l => l.id === lessonId);
    const isDisposiz = className === 'A DISPOSIZIONE';

    if (isProvisional && existingLesson) {
      if (existingLesson.isProvisional && existingLesson.weekStart === mondayDateStr) {
        let newSchedule = auth.schedule.map(l => l.id === lessonId ? { ...l, className, subject, room, isDeleted: false, ...(isDisposiz && repeatMode ? { repeatMode } : {}) } : l);
        let updatedLesson: Lesson = { ...existingLesson, className, subject, room, isDeleted: false, ...(isDisposiz && repeatMode ? { repeatMode } : {}) };
        if (isDisposiz && repeatMode && activeSchoolYear) {
          const res = applyLessonRepetition(updatedLesson, targetDateStr, repeatMode, newSchedule, activeSchoolYear, auth.specialDays, auth.schoolClosures);
          newSchedule = res.updatedSchedule;
          updatedLesson = res.updatedLesson;
        }
        setSchedule(newSchedule);
        persistLocalChanges({ schedule: newSchedule });
        if (selectedLesson && selectedLesson.lesson.id === lessonId) {
          setSelectedLesson({ ...selectedLesson, lesson: updatedLesson });
        }
      } else {
        const provLessonId = crypto.randomUUID();
        let provLesson: Lesson = {
          id: provLessonId,
          day: existingLesson.day,
          hour: existingLesson.hour,
          className,
          subject,
          room,
          weekStart: mondayDateStr,
          schoolYearId: existingLesson.schoolYearId || activeSchoolYear?.id,
          isProvisional: true,
          isDeleted: false,
          ...(isDisposiz ? { repeatMode: repeatMode || 'none' } : {})
        };
        const cleanSchedule = auth.schedule.filter(l => 
          !(l.isProvisional && l.weekStart === mondayDateStr && (l.schoolYearId === provLesson.schoolYearId || (!l.schoolYearId && provLesson.schoolYearId === auth.schoolYears[0]?.id)) && l.day === provLesson.day && l.hour === provLesson.hour)
        );
        let newSchedule = [...cleanSchedule, provLesson];
        if (isDisposiz && repeatMode && activeSchoolYear) {
          const res = applyLessonRepetition(provLesson, targetDateStr, repeatMode, newSchedule, activeSchoolYear, auth.specialDays, auth.schoolClosures);
          newSchedule = res.updatedSchedule;
          provLesson = res.updatedLesson;
        }

        let newNotes = auth.lessonNotes;
        if (targetDateStr) {
          newNotes = auth.lessonNotes.map(n => {
            if (n.lessonId === lessonId && n.date === targetDateStr) {
              return { ...n, lessonId: provLessonId, hour: provLesson.hour, className, subject };
            }
            return n;
          });
          setLessonNotes(newNotes);
        }

        setSchedule(newSchedule);
        persistLocalChanges({ schedule: newSchedule, ...(newNotes !== auth.lessonNotes ? { lessonNotes: newNotes } : {}) });
        if (selectedLesson) {
          setSelectedLesson({ ...selectedLesson, lesson: provLesson, dateStr: targetDateStr });
        }
      }
    } else {
      let updatedTargetLesson: Lesson | undefined;
      let newSchedule = auth.schedule.map(l => {
        if (!l.isProvisional && l.id === lessonId) {
          const updated: Lesson = { 
            ...l, 
            className, 
            subject, 
            room,
            ...(isDisposiz ? { weekStart: l.weekStart || mondayDateStr, repeatMode: repeatMode || l.repeatMode || 'none' } : {})
          };
          updatedTargetLesson = updated;
          return updated;
        }
        return l;
      });

      if (isDisposiz && repeatMode && updatedTargetLesson && activeSchoolYear) {
        const res = applyLessonRepetition(updatedTargetLesson, targetDateStr, repeatMode, newSchedule, activeSchoolYear, auth.specialDays, auth.schoolClosures);
        newSchedule = res.updatedSchedule;
        updatedTargetLesson = res.updatedLesson;
      }

      setSchedule(newSchedule);
      persistLocalChanges({ schedule: newSchedule });
      if (selectedLesson && selectedLesson.lesson.id === lessonId) {
        setSelectedLesson({ ...selectedLesson, lesson: updatedTargetLesson || { ...selectedLesson.lesson, className, subject, room } });
      }
    }
  };

  const handleUpdateLessonRepeatMode = (lesson: Lesson, mode: RepeatMode, dateStr: string) => {
    if (!activeSchoolYear) return;
    const auth = getAuthState();
    const { updatedSchedule, updatedLesson } = applyLessonRepetition(
      lesson,
      dateStr,
      mode,
      auth.schedule,
      activeSchoolYear,
      auth.specialDays,
      auth.schoolClosures
    );
    setSchedule(updatedSchedule);
    if (selectedLesson && selectedLesson.lesson.id === lesson.id) {
      setSelectedLesson({ ...selectedLesson, lesson: updatedLesson });
    }
    persistLocalChanges({ schedule: updatedSchedule });

    if (mode === 'weekly') {
      showToast("Ripetizione impostata: ogni settimana fino al termine delle lezioni", "success");
    } else if (mode === 'biweekly') {
      showToast("Ripetizione impostata: a settimane alterne fino al termine delle lezioni", "success");
    } else {
      showToast("Ripetizione rimossa: l'ora rimane limitata a questa settimana", "info");
    }
  };

  const handleSaveNote = (note: LessonNote) => {
    const auth = getAuthState();
    const lesson = auth.schedule.find(l => l.id === note.lessonId);
    const normalizedDate = normalizeNoteDate(note.date);
    const enrichedNote: LessonNote = {
      ...note,
      date: normalizedDate,
      hour: note.hour ?? lesson?.hour,
      className: note.className || lesson?.className || '',
      subject: note.subject || lesson?.subject || ''
    };
    const existingIndex = findTargetNoteIndex(
      auth.lessonNotes,
      enrichedNote.lessonId,
      enrichedNote.date,
      enrichedNote.className,
      enrichedNote.subject,
      enrichedNote.hour,
      auth.schedule,
      auth.subjects,
      auth.linkedSubjectGroups
    );
    let newNotes = [...auth.lessonNotes];
    if (existingIndex >= 0) {
      newNotes[existingIndex] = enrichedNote;
      newNotes = newNotes.filter((n, idx) => {
        if (idx === existingIndex) return true;
        if (
          n.lessonId === enrichedNote.lessonId &&
          normalizeNoteDate(n.date) === enrichedNote.date &&
          !hasMeaningfulNoteContent(n)
        ) {
          return false;
        }
        return true;
      });
    } else {
      newNotes.push(enrichedNote);
    }
    setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
  };

  const handleUpdateNoteStatus = (lessonId: string, dateStr: string, field: 'toCheck' | 'toDo' | 'misc', text: string, newStatus: 'done' | 'not_done' | 'pending' | 'none') => {
      const auth = getAuthState();
      let newNotes = [...auth.lessonNotes];
      const sourceLesson = auth.schedule.find(l => l.id === lessonId);
      const existingNoteIndex = findTargetNoteIndex(newNotes, lessonId, dateStr, sourceLesson?.className, sourceLesson?.subject, sourceLesson?.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
      if (existingNoteIndex === -1) return;
      const currentNote = { ...newNotes[existingNoteIndex] };
      const lines = (currentNote[field] || '').split('\n');
      const updatedLines = lines.map(line => {
          const cleanLine = line.replace(/\{[VXO]\}/g, '').trim();
          if (cleanLine === text) {
              if (newStatus === 'done') return `{V} ${cleanLine}`;
              if (newStatus === 'not_done') return `{X} ${cleanLine}`;
              if (newStatus === 'pending') return `{O} ${cleanLine}`;
              return cleanLine;
          }
          return line;
      });
      currentNote[field] = updatedLines.join('\n');

      const sourceClassName = sourceLesson?.className || currentNote.className;
      const sourceSubject = sourceLesson?.subject || currentNote.subject || '';

      if (sourceLesson?.hour && !currentNote.hour) currentNote.hour = sourceLesson.hour;
      if (sourceClassName && !currentNote.className) currentNote.className = sourceClassName;
      if (sourceSubject && !currentNote.subject) currentNote.subject = sourceSubject;
      newNotes[existingNoteIndex] = currentNote;

      if (sourceClassName) {
          const next = findNextValidLesson(dateStr, sourceClassName, sourceSubject, auth.schedule, auth.specialDays, newNotes, visibleDays, true);
          if (next) {
              const { lesson: targetLesson, dateStr: targetDateStr } = next;
              const targetNoteIndex = findTargetNoteIndex(newNotes, targetLesson.id, targetDateStr, targetLesson.className, targetLesson.subject, targetLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
              let targetNote = targetNoteIndex >= 0 ? { ...newNotes[targetNoteIndex] } : { lessonId: targetLesson.id, date: targetDateStr, hour: targetLesson.hour, toCheck: '', checkStatus: 'pending', toDo: '', doStatus: 'pending', misc: '', miscStatus: 'pending', type: 'lesson' } as LessonNote;
              
              targetNote.lessonId = targetLesson.id;
              targetNote.date = targetDateStr;
              targetNote.hour = targetLesson.hour;
              targetNote.className = targetLesson.className;
              targetNote.subject = targetLesson.subject;

              targetNote.toCheck = removeText(targetNote.toCheck, text);
              targetNote.toDo = removeText(targetNote.toDo, text);
              targetNote.misc = removeText(targetNote.misc, text);
              if (newStatus !== 'none') {
                  if (field === 'toDo') {
                      if (newStatus === 'done') {
                          targetNote.toCheck = addLinesWithoutDuplicates(targetNote.toCheck, text);
                          targetNote.reSynced = false;
                      } else {
                          targetNote.toDo = addLinesWithoutDuplicates(targetNote.toDo, text);
                      }
                  } else if (field === 'toCheck') {
                      if (newStatus !== 'done') {
                          targetNote.toCheck = addLinesWithoutDuplicates(targetNote.toCheck, text);
                      }
                  } else if (field === 'misc') {
                      if (newStatus !== 'done') {
                          targetNote.misc = addLinesWithoutDuplicates(targetNote.misc, text);
                      }
                  }
              }
              if (targetNoteIndex >= 0) newNotes[targetNoteIndex] = targetNote;
              else if (newStatus !== 'none' || targetNote.toCheck || targetNote.toDo || targetNote.misc) newNotes.push(targetNote);

              if (newStatus === 'pending' || newStatus === 'not_done') {
                  const [ty, tm, td] = targetDateStr.split('-');
                  const statusLabel = newStatus === 'pending' ? 'Da finire' : 'Non fatto';
                  showToast(`${statusLabel}: spostato al ${td}/${tm}/${ty}`, 'info');
              }
          }
      }
      setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
  };

  const handleToggleREStatus = (lessonId: string, dateStr: string) => {
      const auth = getAuthState();
      let newNotes = [...auth.lessonNotes];
      const lesson = auth.schedule.find(s => s.id === lessonId);
      const index = findTargetNoteIndex(newNotes, lessonId, dateStr, lesson?.className, lesson?.subject, lesson?.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
      if (index >= 0) {
          newNotes[index] = { ...newNotes[index], reSynced: !newNotes[index].reSynced };
      } else {
          newNotes.push({
              lessonId,
              date: dateStr,
              hour: lesson?.hour,
              className: lesson?.className || '',
              subject: lesson?.subject || '',
              toCheck: '',
              checkStatus: 'pending',
              toDo: '',
              doStatus: 'pending',
              misc: '',
              miscStatus: 'pending',
              type: 'lesson',
              reSynced: true
          });
      }
      setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
  };

  const handleToggleVotoStatus = (lessonId: string, dateStr: string) => {
    const auth = getAuthState();
    let newNotes = [...auth.lessonNotes];
    const lesson = auth.schedule.find(s => s.id === lessonId);
    const index = findTargetNoteIndex(newNotes, lessonId, dateStr, lesson?.className, lesson?.subject, lesson?.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
    if (index >= 0) {
      newNotes[index] = { ...newNotes[index], votoSynced: !newNotes[index].votoSynced };
    } else {
      newNotes.push({
          lessonId,
          date: dateStr,
          hour: lesson?.hour,
          className: lesson?.className || '',
          subject: lesson?.subject || '',
          toCheck: '',
          checkStatus: 'pending',
          toDo: '',
          doStatus: 'pending',
          misc: '',
          miscStatus: 'pending',
          type: 'lesson',
          votoSynced: true
      });
    }
    setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
  };

  const handleMoveNoteItem = (lessonId: string, dateStr: string, field: 'toCheck' | 'toDo' | 'misc', text: string) => {
      const auth = getAuthState();
      const sourceLesson = auth.schedule.find(l => l.id === lessonId);
      const sourceNoteIndex = findTargetNoteIndex(auth.lessonNotes, lessonId, dateStr, sourceLesson?.className, sourceLesson?.subject, sourceLesson?.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
      const sourceNote = sourceNoteIndex >= 0 ? auth.lessonNotes[sourceNoteIndex] : undefined;
      const className = sourceLesson?.className || sourceNote?.className;
      const subject = sourceLesson?.subject || sourceNote?.subject || '';
      if (!className) return;

      const next = findNextValidLesson(dateStr, className, subject, auth.schedule, auth.specialDays, auth.lessonNotes, visibleDays, true);
      if (next) {
          const { lesson: targetLesson, dateStr: targetDateStr } = next;
          let newNotes = [...auth.lessonNotes];
          if (sourceNoteIndex !== -1) {
              const updatedSource = { ...newNotes[sourceNoteIndex] };
              updatedSource[field] = removeText(updatedSource[field], text);
              newNotes[sourceNoteIndex] = updatedSource;
          }
          const targetNoteIndex = findTargetNoteIndex(newNotes, targetLesson.id, targetDateStr, targetLesson.className, targetLesson.subject, targetLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
          if (targetNoteIndex >= 0) {
              const targetNote = { ...newNotes[targetNoteIndex] };
              targetNote.lessonId = targetLesson.id;
              targetNote.date = targetDateStr;
              targetNote.hour = targetLesson.hour;
              targetNote.className = targetLesson.className;
              targetNote.subject = targetLesson.subject;
              targetNote.toCheck = removeText(targetNote.toCheck, text);
              targetNote.toDo = removeText(targetNote.toDo, text);
              targetNote.misc = removeText(targetNote.misc, text);
              targetNote[field] = addLinesWithoutDuplicates(targetNote[field], text);
              targetNote.reSynced = false; 
              newNotes[targetNoteIndex] = targetNote;
          } else {
              newNotes.push({ lessonId: targetLesson.id, date: targetDateStr, hour: targetLesson.hour, className: targetLesson.className, subject: targetLesson.subject, toCheck: field === 'toCheck' ? text : '', checkStatus: 'pending', toDo: field === 'toDo' ? text : '', doStatus: 'pending', misc: field === 'misc' ? text : '', miscStatus: 'pending', type: 'lesson', reSynced: false });
          }
          setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
          const [ty, tm, td] = targetDateStr.split('-');
          showToast(`Compito spostato al ${td}/${tm}/${ty}`, 'success');
      } else {
        showToast("Nessuna lezione futura valida trovata.", 'warning');
      }
  };

  const handlePropagateContent = (sourceLessonId: string, sourceDateStr: string, field: 'toCheck' | 'toDo' | 'misc', content: string) => {
      const auth = getAuthState();
      const sourceLesson = auth.schedule.find(l => l.id === sourceLessonId);
      const sourceNoteIdx = findTargetNoteIndex(auth.lessonNotes, sourceLessonId, sourceDateStr, sourceLesson?.className, sourceLesson?.subject, sourceLesson?.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
      const sourceNote = sourceNoteIdx >= 0 ? auth.lessonNotes[sourceNoteIdx] : undefined;
      const className = sourceLesson?.className || sourceNote?.className;
      const subject = sourceLesson?.subject || sourceNote?.subject || '';
      if (!className) return;

      const next = findNextValidLesson(sourceDateStr, className, subject, auth.schedule, auth.specialDays, auth.lessonNotes, visibleDays, true);
      if (next) {
          const { lesson: targetLesson, dateStr: targetDateStr } = next;
          const existingNoteIndex = findTargetNoteIndex(auth.lessonNotes, targetLesson.id, targetDateStr, targetLesson.className, targetLesson.subject, targetLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
          let newNotes = [...auth.lessonNotes];
          if (existingNoteIndex >= 0) {
              const updatedNote = { ...newNotes[existingNoteIndex] };
              updatedNote.lessonId = targetLesson.id;
              updatedNote.date = targetDateStr;
              updatedNote.hour = targetLesson.hour;
              updatedNote.className = targetLesson.className;
              updatedNote.subject = targetLesson.subject;
              updatedNote[field] = addLinesWithoutDuplicates(updatedNote[field], content);
              updatedNote.reSynced = false; newNotes[existingNoteIndex] = updatedNote;
          } else {
              newNotes.push({ lessonId: targetLesson.id, date: targetDateStr, hour: targetLesson.hour, className: targetLesson.className, subject: targetLesson.subject, toCheck: field === 'toCheck' ? content : '', checkStatus: 'pending', toDo: field === 'toDo' ? content : '', doStatus: 'pending', misc: field === 'misc' ? content : '', miscStatus: 'pending', type: 'lesson', reSynced: false });
          }
          setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
      }
  };
  
  const handleMoveAllLessonContent = (sourceLessonId: string, sourceDateStr: string, content: { toCheck: string, toDo: string, misc: string }): boolean => {
      const auth = getAuthState();
      const sourceLesson = auth.schedule.find(l => l.id === sourceLessonId);
      const sourceNoteIdx = findTargetNoteIndex(auth.lessonNotes, sourceLessonId, sourceDateStr, sourceLesson?.className, sourceLesson?.subject, sourceLesson?.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
      const sourceNote = sourceNoteIdx >= 0 ? auth.lessonNotes[sourceNoteIdx] : undefined;
      const className = sourceLesson?.className || sourceNote?.className;
      const subject = sourceLesson?.subject || sourceNote?.subject || '';
      if (!className) return false;

      const next = findNextValidLesson(sourceDateStr, className, subject, auth.schedule, auth.specialDays, auth.lessonNotes, visibleDays, true);
      if (next) {
          const { lesson: targetLesson, dateStr: targetDateStr } = next;
          const existingNoteIndex = findTargetNoteIndex(auth.lessonNotes, targetLesson.id, targetDateStr, targetLesson.className, targetLesson.subject, targetLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
          let newNotes = [...auth.lessonNotes];
          if (existingNoteIndex >= 0) {
              const note = { ...newNotes[existingNoteIndex] };
              note.lessonId = targetLesson.id;
              note.date = targetDateStr;
              note.hour = targetLesson.hour;
              note.className = targetLesson.className;
              note.subject = targetLesson.subject;
              if (content.toCheck) note.toCheck = addLinesWithoutDuplicates(note.toCheck, content.toCheck);
              if (content.toDo) note.toDo = addLinesWithoutDuplicates(note.toDo, content.toDo);
              if (content.misc) note.misc = addLinesWithoutDuplicates(note.misc, content.misc);
              note.reSynced = false; newNotes[existingNoteIndex] = note;
          } else {
              newNotes.push({ lessonId: targetLesson.id, date: targetDateStr, hour: targetLesson.hour, className: targetLesson.className, subject: targetLesson.subject, toCheck: content.toCheck, checkStatus: 'pending', toDo: content.toDo, doStatus: 'pending', misc: content.misc, miscStatus: 'pending', type: 'lesson', reSynced: false });
          }
          setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
          return true;
      }
      return false;
  };

  const handleRestoreContentFromNext = (sourceLessonId: string, sourceDateStr: string, content: { toCheck: string, toDo: string, misc: string }): void => {
      const auth = getAuthState();
      const sourceLesson = auth.schedule.find(l => l.id === sourceLessonId);
      const sourceNoteIdx = findTargetNoteIndex(auth.lessonNotes, sourceLessonId, sourceDateStr, sourceLesson?.className, sourceLesson?.subject, sourceLesson?.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
      const sourceNote = sourceNoteIdx >= 0 ? auth.lessonNotes[sourceNoteIdx] : undefined;
      const className = sourceLesson?.className || sourceNote?.className;
      const subject = sourceLesson?.subject || sourceNote?.subject || '';
      if (!className) return;

      const next = findNextValidLesson(sourceDateStr, className, subject, auth.schedule, auth.specialDays, auth.lessonNotes, visibleDays, true);
      if (next) {
          const { lesson: targetLesson, dateStr: targetDateStr } = next;
          const existingNoteIndex = findTargetNoteIndex(auth.lessonNotes, targetLesson.id, targetDateStr, targetLesson.className, targetLesson.subject, targetLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
          if (existingNoteIndex >= 0) {
              let newNotes = [...auth.lessonNotes];
              const note = { ...newNotes[existingNoteIndex] };
              if (content.toCheck) note.toCheck = removeText(note.toCheck, content.toCheck);
              if (content.toDo) note.toDo = removeText(note.toDo, content.toDo);
              if (content.misc) note.misc = removeText(note.misc, content.misc);
              newNotes[existingNoteIndex] = note;
              setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
          }
      }
  };

  const handleMoveToNextDay = (sourceLessonId: string, sourceDateStr: string, field: 'toCheck' | 'toDo' | 'misc', content: string) => {
      const auth = getAuthState();
      const sourceLesson = auth.schedule.find(l => l.id === sourceLessonId);
      const sourceNoteIdx = findTargetNoteIndex(auth.lessonNotes, sourceLessonId, sourceDateStr, sourceLesson?.className, sourceLesson?.subject, sourceLesson?.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
      const sourceNote = sourceNoteIdx >= 0 ? auth.lessonNotes[sourceNoteIdx] : undefined;
      const className = sourceLesson?.className || sourceNote?.className;
      const subject = sourceLesson?.subject || sourceNote?.subject || '';
      if (!className) return false;

      const next = findNextValidLesson(sourceDateStr, className, subject, auth.schedule, auth.specialDays, auth.lessonNotes, visibleDays, true);
      if (next) {
          const { lesson: targetLesson, dateStr: targetDateStr } = next;
          const existingNoteIndex = findTargetNoteIndex(auth.lessonNotes, targetLesson.id, targetDateStr, targetLesson.className, targetLesson.subject, targetLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
          let newNotes = [...auth.lessonNotes];
          if (existingNoteIndex >= 0) {
              const note = { ...newNotes[existingNoteIndex] };
              note.lessonId = targetLesson.id;
              note.date = targetDateStr;
              note.hour = targetLesson.hour;
              note.className = targetLesson.className;
              note.subject = targetLesson.subject;
              note.toCheck = removeText(note.toCheck, content);
              note.toDo = removeText(note.toDo, content);
              note.misc = removeText(note.misc, content);
              note[field] = addLinesWithoutDuplicates(note[field], content);
              note.reSynced = false; newNotes[existingNoteIndex] = note;
          } else {
              newNotes.push({ lessonId: targetLesson.id, date: targetDateStr, hour: targetLesson.hour, className: targetLesson.className, subject: targetLesson.subject, toCheck: field === 'toCheck' ? content : '', checkStatus: 'pending', toDo: field === 'toDo' ? content : '', doStatus: 'pending', misc: field === 'misc' ? content : '', miscStatus: 'pending', type: 'lesson', reSynced: false });
          }
          setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
          return true; 
      }
      return false;
  };

  const handleRemovePropagated = (sourceLessonId: string, sourceDateStr: string, content: string) => {
    const auth = getAuthState();
    const sourceLesson = auth.schedule.find(l => l.id === sourceLessonId);
    const sourceNoteIdx = findTargetNoteIndex(auth.lessonNotes, sourceLessonId, sourceDateStr, sourceLesson?.className, sourceLesson?.subject, sourceLesson?.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
    const sourceNote = sourceNoteIdx >= 0 ? auth.lessonNotes[sourceNoteIdx] : undefined;
    const className = sourceLesson?.className || sourceNote?.className;
    const subject = sourceLesson?.subject || sourceNote?.subject || '';
    if (!className) return;

    const next = findNextValidLesson(sourceDateStr, className, subject, auth.schedule, auth.specialDays, auth.lessonNotes, visibleDays, true);
    if (next) {
        const { lesson: targetLesson, dateStr: targetDateStr } = next;
        const existingNoteIndex = findTargetNoteIndex(auth.lessonNotes, targetLesson.id, targetDateStr, targetLesson.className, targetLesson.subject, targetLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
        if (existingNoteIndex === -1) return;
        let newNotes = [...auth.lessonNotes];
        const note = { ...newNotes[existingNoteIndex] };
        note.toCheck = removeText(note.toCheck, content);
        note.toDo = removeText(note.toDo, content);
        note.misc = removeText(note.misc, content);
        newNotes[existingNoteIndex] = note;
        setLessonNotes(newNotes); persistLocalChanges({ lessonNotes: newNotes });
    }
  };

  const handleCopyPreviousWeek = () => { 
    if (confirm("Vuoi ripristinare l'orario predefinito per questo anno scolastico?")) { 
        if (!activeSchoolYear) return;
        const auth = getAuthState();
        const resetScheduleForYear = INITIAL_SCHEDULE.map(l => ({ 
            ...l, 
            id: crypto.randomUUID(), 
            schoolYearId: activeSchoolYear.id 
        }));
        const otherYearsSchedule = auth.schedule.filter(l => l.schoolYearId !== activeSchoolYear.id);
        const newSchedule = [...otherYearsSchedule, ...resetScheduleForYear];
        setSchedule(newSchedule); 
        persistLocalChanges({ schedule: newSchedule }); 
    } 
  };
  
  const handleSaveStartDate = (newYears: SchoolYear[]) => {
    const auth = getAuthState();
    setSchoolYears(newYears);
    
    // Update active settings for current date
    const dateStr = getLocalDateStr(currentDate);
    const activeYear = newYears.find(y => dateStr >= y.startDate && dateStr <= y.endDate) || newYears[0];
    
    if (activeYear) {
        setSchoolStartDate(new Date(activeYear.startDate));
        setSchoolEndDate(new Date(activeYear.endDate));
        setSemesterSplitDate(new Date(activeYear.splitDate));
        setIsSixDayWeek(activeYear.isSixDayWeek);
        setSchoolClosures(activeYear.closures);
    }

    // Rigenera specialDays di tipo SCHOOL_CLOSED basandosi su TUTTE le chiusure di TUTTI gli anni
    let updatedSpecialDays = auth.specialDays.filter(sd => sd.type !== 'SCHOOL_CLOSED');
    newYears.forEach(year => {
        year.closures.forEach((closure: SchoolClosure) => {
            let current = new Date(closure.startDate);
            const end = new Date(closure.endDate);
            while (current <= end) {
                const ds = getLocalDateStr(current);
                if (!updatedSpecialDays.find(sd => sd.date === ds)) {
                    updatedSpecialDays.push({ date: ds, type: 'SCHOOL_CLOSED' });
                }
                current.setDate(current.getDate() + 1);
            }
        });
    });

    setSpecialDays(updatedSpecialDays);
    setIsStartDateModalOpen(false);
    persistLocalChanges({
        schoolYears: newYears,
        specialDays: updatedSpecialDays,
        ...(activeYear ? {
          schoolStartDate: new Date(activeYear.startDate).toISOString(),
          schoolEndDate: new Date(activeYear.endDate).toISOString(),
          semesterSplitDate: new Date(activeYear.splitDate).toISOString(),
          isSixDayWeek: activeYear.isSixDayWeek,
          schoolClosures: activeYear.closures
        } : {})
    });
  };

  const activeProvisionalPeriodForCurrentDate = useMemo(() => {
    const currDateStr = getLocalDateStr(currentDate);
    return getProvisionalPeriodForDate(currDateStr, provisionalPeriods);
  }, [currentDate, provisionalPeriods]);

  const handleSaveTimeSlot = (hour: number, newLabel: string) => {
      const auth = getAuthState();
      const nowIso = new Date().toISOString();
      if (activeProvisionalPeriodForCurrentDate) {
        const updatedPeriods = auth.provisionalPeriods.map(p => {
          if (p.id === activeProvisionalPeriodForCurrentDate.id) {
            const currentSlots = p.timeSlots ? { ...p.timeSlots } : { ...auth.timeSlots };
            return {
              ...p,
              updatedAt: nowIso,
              timeSlots: {
                ...currentSlots,
                [hour]: newLabel,
              },
            };
          }
          return p;
        });
        setProvisionalPeriods(updatedPeriods);
        setIsEditTimeModalOpen(false);
        persistLocalChanges({ provisionalPeriods: updatedPeriods, timeSettingsUpdatedAt: nowIso });
        return;
      }

      const [startStr, endStr] = newLabel.split('-').map(s => s.trim());
      const newDuration = timeToMinutes(endStr) - timeToMinutes(startStr);
      const updatedDurations = { ...auth.durations, [hour]: newDuration };
      setDurations(updatedDurations);
      const firstHourStartMin = timeToMinutes((auth.timeSlots[1] || DEFAULT_TIME_SLOTS[1] || '08:00 - 09:00').split('-')[0].trim());
      const newTimeSlots = recalculateScheduleChain(updatedDurations, auth.recesses, hour === 1 ? timeToMinutes(startStr) : firstHourStartMin);
      setTimeSlots(newTimeSlots);
      setIsEditTimeModalOpen(false);
      persistLocalChanges({ timeSlots: newTimeSlots, durations: updatedDurations, timeSettingsUpdatedAt: nowIso });
  };

  const handleSaveRecesses = (newRecesses: Recess[]) => {
      const auth = getAuthState();
      const nowIso = new Date().toISOString();
      setRecesses(newRecesses); setIsRecessModalOpen(false);
      const firstHourStartMin = timeToMinutes((auth.timeSlots[1] || DEFAULT_TIME_SLOTS[1] || '08:00 - 09:00').split('-')[0].trim());
      const newTimeSlots = recalculateScheduleChain(auth.durations, newRecesses, firstHourStartMin);
      setTimeSlots(newTimeSlots);
      persistLocalChanges({ recesses: newRecesses, timeSlots: newTimeSlots, timeSettingsUpdatedAt: nowIso });
  };

  const handleSaveSubjects = (newSubjects: Subject[]) => {
    const auth = getAuthState();
    if (!activeSchoolYear) {
      setSubjects(newSubjects);
      persistLocalChanges({ subjects: newSubjects });
      return;
    }
    const tagged = newSubjects.map(s => ({
      ...s,
      schoolYearId: activeSchoolYear.id
    }));
    const otherYearsSubjects = auth.subjects.filter(s => s.schoolYearId && s.schoolYearId !== activeSchoolYear.id);
    const combined = [...otherYearsSubjects, ...tagged];
    setSubjects(combined);
    persistLocalChanges({ subjects: combined });
  };

  const handleSaveClasses = (newClasses: ClassEntity[]) => {
    const auth = getAuthState();
    if (!activeSchoolYear) {
      setClasses(newClasses);
      persistLocalChanges({ classes: newClasses });
      return;
    }
    const tagged = newClasses.map(c => ({
      ...c,
      schoolYearId: activeSchoolYear.id
    }));
    const otherYearsClasses = auth.classes.filter(c => c.schoolYearId && c.schoolYearId !== activeSchoolYear.id);
    const combined = [...otherYearsClasses, ...tagged];
    setClasses(combined);
    persistLocalChanges({ classes: combined });
  };

  const handleSaveLinkedSubjectGroups = (newGroups: LinkedSubjectGroup[]) => { 
    setLinkedSubjectGroups(newGroups); 
    persistLocalChanges({ linkedSubjectGroups: newGroups }); 
  };

  const handleSaveMaxHours = (newMax: number) => {
      const auth = getAuthState();
      const nowIso = new Date().toISOString();
      setMaxHours(newMax);
      const updatedTimeSlots = { ...auth.timeSlots };
      const updatedDurations = { ...auth.durations };
      let changed = false;
      for(let i=1; i<=newMax; i++) {
          if (!updatedTimeSlots[i]) { updatedTimeSlots[i] = DEFAULT_TIME_SLOTS[i] || "00:00 - 00:00"; changed = true; }
          if (!updatedDurations[i]) { updatedDurations[i] = DEFAULT_DURATIONS[i] || 60; changed = true; }
      }
      if (changed) { setTimeSlots(updatedTimeSlots); setDurations(updatedDurations); }
      persistLocalChanges({
        maxHours: newMax,
        timeSlots: changed ? updatedTimeSlots : auth.timeSlots,
        durations: changed ? updatedDurations : auth.durations,
        timeSettingsUpdatedAt: nowIso
      });
  };

  const handleSaveTaskTemplates = (newTemplates: TaskTemplate[]) => {
      const auth = getAuthState();
      if (JSON.stringify(newTemplates) === JSON.stringify(auth.taskTemplates)) return;
      setTaskTemplates(newTemplates);
      persistLocalChanges({ taskTemplates: newTemplates });
  };

  const handleSaveProvisionalPeriods = (newPeriods: ProvisionalSchedulePeriod[]) => {
      const auth = getAuthState();
      const nowIso = new Date().toISOString();
      const stampedPeriods = newPeriods.map(np => {
        const prev = auth.provisionalPeriods.find(op => op.id === np.id);
        const isModified = !prev || JSON.stringify(prev) !== JSON.stringify(np);
        return isModified ? { ...np, updatedAt: nowIso } : np;
      });
      setProvisionalPeriods(stampedPeriods);
      const updatedSchedule = syncProvisionalPeriodsWithSchedule(auth.schedule, stampedPeriods, auth.schoolYears);
      const reallocatedNotes = reallocateLessonNotesForPeriods(
        auth.lessonNotes,
        auth.schedule,
        updatedSchedule,
        auth.provisionalPeriods,
        stampedPeriods,
        auth.schoolYears,
        visibleDays,
        auth.maxHours
      );
      setSchedule(updatedSchedule);
      setLessonNotes(reallocatedNotes);
      persistLocalChanges({
        provisionalPeriods: stampedPeriods,
        schedule: updatedSchedule,
        lessonNotes: reallocatedNotes,
        timeSettingsUpdatedAt: nowIso
      });
  };

  const getFullBackupPayload = useCallback(() => {
    const effectiveYears: SchoolYear[] = schoolYears.length > 0 ? schoolYears : [{
      id: crypto.randomUUID(),
      label: `${schoolStartDate.getFullYear()}/${schoolStartDate.getFullYear() + 1}`,
      startDate: getLocalDateStr(schoolStartDate),
      endDate: getLocalDateStr(schoolEndDate),
      splitDate: getLocalDateStr(semesterSplitDate),
      isSixDayWeek: isSixDayWeek,
      closures: schoolClosures
    }];

    // Individuazione automatica dell'anno scolastico in corso secondo le regole dell'app
    const currentDateStr = getLocalDateStr(currentDate);
    const selectedYear = effectiveYears.find(y => currentDateStr >= y.startDate && currentDateStr <= y.endDate)
      || activeSchoolYear 
      || effectiveYears[0];

    // Filtra esclusivamente i dati operativi appartenenti all'anno scolastico in corso
    const filteredSchedule = schedule.filter(l => {
      if (l.schoolYearId) return l.schoolYearId === selectedYear.id;
      return selectedYear.id === effectiveYears[0]?.id;
    });

    const filteredLessonNotes = lessonNotes.filter(note => {
      if (!note.date) return false;
      return note.date >= selectedYear.startDate && note.date <= selectedYear.endDate;
    });

    const filteredSpecialDays = specialDays.filter(sd => {
      return sd.date >= selectedYear.startDate && sd.date <= selectedYear.endDate;
    });

    const filteredClosures = selectedYear.closures || [];

    const filteredProvisionalPeriods = (provisionalPeriods || []).filter(p => {
      return p.startDate <= selectedYear.endDate && p.endDate >= selectedYear.startDate;
    });

    const yearStartDate = new Date(selectedYear.startDate);
    yearStartDate.setHours(12, 0, 0, 0);
    const yearEndDate = new Date(selectedYear.endDate);
    yearEndDate.setHours(12, 0, 0, 0);
    const yearSplitDate = new Date(selectedYear.splitDate);
    yearSplitDate.setHours(12, 0, 0, 0);

    // Recupero dell'intero database compiti da Impostazioni -> Database compiti (inclusi i non assegnati)
    let allTaskTemplates = taskTemplates;
    if (!allTaskTemplates || allTaskTemplates.length === 0) {
      try {
        const rawSaved = localStorage.getItem('techdraw_task_templates');
        if (rawSaved) allTaskTemplates = JSON.parse(rawSaved);
      } catch (e) {
        console.warn('Errore lettura techdraw_task_templates:', e);
      }
    }

    const exportedTimeSlots: Record<number, string> = JSON.parse(JSON.stringify(timeSlots || {}));
    const exportedDurations: Record<number, number> = JSON.parse(JSON.stringify(durations || {}));
    const exportedRecesses: Recess[] = JSON.parse(JSON.stringify(recesses || []));
    const exportedProvisionalPeriods: ProvisionalSchedulePeriod[] = JSON.parse(JSON.stringify(filteredProvisionalPeriods || []));
    const exportedSelectedYear: SchoolYear = {
      ...selectedYear,
      timeSlots: exportedTimeSlots,
      durations: exportedDurations,
      recesses: exportedRecesses,
      maxHours
    };

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const localIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    return {
      exportedAt: localIso,
      createdAt: localIso,
      appVersion: APP_VERSION,
      schedule: filteredSchedule,
      lessonNotes: filteredLessonNotes,
      specialDays: filteredSpecialDays,
      schoolClosures: filteredClosures,
      timeSlots: exportedTimeSlots,
      recesses: exportedRecesses,
      subjects: activeSubjects,
      classes: activeClasses,
      schoolStartDate: yearStartDate.toISOString(),
      schoolEndDate: yearEndDate.toISOString(),
      semesterSplitDate: yearSplitDate.toISOString(),
      isSixDayWeek: selectedYear.isSixDayWeek,
      durations: exportedDurations,
      maxHours,
      timeSettingsUpdatedAt: localStorage.getItem('magiclass_time_settings_updated_at') || undefined,
      // Database compiti completo (fonte ufficiale da Impostazioni -> Database compiti)
      taskTemplates: allTaskTemplates || [],
      schoolYears: [exportedSelectedYear],
      provisionalPeriods: exportedProvisionalPeriods,
      linkedSubjectGroups: linkedSubjectGroups || []
    };
  }, [schoolYears, schoolStartDate, schoolEndDate, semesterSplitDate, isSixDayWeek, schoolClosures, activeSchoolYear, schedule, lessonNotes, specialDays, provisionalPeriods, timeSlots, recesses, activeSubjects, activeClasses, durations, maxHours, taskTemplates, linkedSubjectGroups, currentDate]);

  // Payload completo di TUTTI i dati, anni scolastici, impostazioni e stato attuale (per il tasto Floppy)
  const getCompleteAppBackupPayload = useCallback((sourceState?: LocalAppState) => {
    const state = sourceState || buildCurrentLocalAppStateRef.current();
    const parseIsoToDate = (isoOrDate: string | Date, fallback: Date): Date => {
      if (isoOrDate instanceof Date && !isNaN(isoOrDate.getTime())) return isoOrDate;
      const d = new Date(isoOrDate);
      return isNaN(d.getTime()) ? fallback : d;
    };

    const startDateObj = parseIsoToDate(state.schoolStartDate, schoolStartDate);
    const endDateObj = parseIsoToDate(state.schoolEndDate, schoolEndDate);
    const splitDateObj = parseIsoToDate(state.semesterSplitDate, semesterSplitDate);
    const stateSchoolYears = state.schoolYears || [];
    const stateClosures = state.schoolClosures || [];

    const effectiveYears: SchoolYear[] = stateSchoolYears.length > 0 ? stateSchoolYears : [{
      id: crypto.randomUUID(),
      label: `${startDateObj.getFullYear()}/${startDateObj.getFullYear() + 1}`,
      startDate: getLocalDateStr(startDateObj),
      endDate: getLocalDateStr(endDateObj),
      splitDate: getLocalDateStr(splitDateObj),
      isSixDayWeek: Boolean(state.isSixDayWeek),
      closures: stateClosures
    }];

    const currentDateStr = getLocalDateStr(currentDate);
    const activeYear = effectiveYears.find(y => currentDateStr >= y.startDate && currentDateStr <= y.endDate)
      || activeSchoolYear
      || effectiveYears[0];

    const exportedTimeSlots: Record<number, string> = JSON.parse(JSON.stringify(state.timeSlots || {}));
    const exportedDurations: Record<number, number> = JSON.parse(JSON.stringify(state.durations || {}));
    const exportedRecesses: Recess[] = JSON.parse(JSON.stringify(state.recesses || []));

    const normalizedYears: SchoolYear[] = effectiveYears.map(y =>
      y.id === activeYear.id
        ? {
            ...y,
            timeSlots: exportedTimeSlots,
            durations: exportedDurations,
            recesses: exportedRecesses,
            maxHours: state.maxHours
          }
        : y
    );

    let allTaskTemplates = state.taskTemplates;
    if (!allTaskTemplates || allTaskTemplates.length === 0) {
      try {
        const rawSaved = localStorage.getItem('techdraw_task_templates');
        if (rawSaved) allTaskTemplates = JSON.parse(rawSaved);
      } catch (e) {
        console.warn('Errore lettura techdraw_task_templates:', e);
      }
    }

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const localIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

    return {
      exportedAt: localIso,
      createdAt: localIso,
      appVersion: APP_VERSION,
      schedule: JSON.parse(JSON.stringify(state.schedule || [])),
      lessonNotes: JSON.parse(JSON.stringify(state.lessonNotes || [])),
      specialDays: JSON.parse(JSON.stringify(state.specialDays || [])),
      schoolClosures: JSON.parse(JSON.stringify(stateClosures)),
      timeSlots: exportedTimeSlots,
      recesses: exportedRecesses,
      subjects: JSON.parse(JSON.stringify(state.subjects || [])),
      classes: JSON.parse(JSON.stringify(state.classes || [])),
      schoolStartDate: startDateObj.toISOString(),
      schoolEndDate: endDateObj.toISOString(),
      semesterSplitDate: splitDateObj.toISOString(),
      isSixDayWeek: Boolean(state.isSixDayWeek),
      durations: exportedDurations,
      maxHours: state.maxHours,
      timeSettingsUpdatedAt: state.timeSettingsUpdatedAt || localStorage.getItem('magiclass_time_settings_updated_at') || undefined,
      taskTemplates: JSON.parse(JSON.stringify(allTaskTemplates || [])),
      schoolYears: JSON.parse(JSON.stringify(normalizedYears)),
      provisionalPeriods: JSON.parse(JSON.stringify(state.provisionalPeriods || [])),
      linkedSubjectGroups: JSON.parse(JSON.stringify(state.linkedSubjectGroups || []))
    };
  }, [schoolStartDate, schoolEndDate, semesterSplitDate, activeSchoolYear, currentDate]);

  const handleQuickBackup = useCallback(async (forcePickFolder: boolean = false) => {
    if (isQuickBackupSaving) return;
    setIsQuickBackupSaving(true);
    try {
      const liveState = buildCurrentLocalAppStateRef.current();
      const livePrefs = getCurrentBackupTrackedPrefs();
      const snapshotHashAtStart = computeBackupTrackedHash(liveState, livePrefs);
      const payload = getCompleteAppBackupPayload(liveState);
      const result = await saveQuickBackupToLocalFolder(payload, { forcePickFolder });

      if (result.status === 'saved' && result.verified) {
        markStateAsBackedUp(snapshotHashAtStart);
        if (result.savedAtIso) setLastBackupTime(result.savedAtIso);
        showToast(result.message, 'success', { durationMs: 5000 });
      } else if (result.status === 'fallback_download' && result.verified) {
        markStateAsBackedUp(snapshotHashAtStart);
        if (result.savedAtIso) setLastBackupTime(result.savedAtIso);
        showToast(result.message, 'warning', { durationMs: 7500 });
      } else if (result.status === 'permission_revoked' || result.status === 'folder_unavailable') {
        showToast(result.message, 'error', {
          actionLabel: 'Scegli cartella',
          onAction: () => {
            setToast(null);
            void handleQuickBackup(true);
          },
          durationMs: 10000
        });
      } else if (result.status === 'cancelled') {
        showToast(result.message, 'info', { durationMs: 3000 });
      } else {
        showToast(result.message, 'error', { durationMs: 7000 });
      }
    } catch (err: any) {
      showToast(`Errore imprevisto durante il backup: ${err?.message || String(err)}`, 'error', { durationMs: 7000 });
    } finally {
      setIsQuickBackupSaving(false);
    }
  }, [isQuickBackupSaving, getCurrentBackupTrackedPrefs, getCompleteAppBackupPayload, markStateAsBackedUp, showToast]);

  const handleSelectiveRestore = async (
    backupJson: any, 
    targetYearSummary: DetectedYearSummary, 
    navigateToRestoredYear?: boolean,
    fileName?: string
  ) => {
    // 1. Crea snapshot automatico di sicurezza dello stato corrente prima di qualsiasi modifica
    const previousState = getAuthState();
    const safetySnapshot = await createLocalSnapshot(
      previousState,
      'pre_restore',
      `Stato pre-ripristino A.S. ${targetYearSummary.label}`
    );

    try {
      const result = performSelectiveRestore({
        backupJson,
        targetYearSummary,
        currentState: {
          schoolYears: previousState.schoolYears,
          schedule: previousState.schedule,
          lessonNotes: previousState.lessonNotes,
          specialDays: previousState.specialDays,
          schoolClosures: previousState.schoolClosures,
          provisionalPeriods: previousState.provisionalPeriods,
          classes: previousState.classes,
          subjects: previousState.subjects,
          taskTemplates: previousState.taskTemplates,
          linkedSubjectGroups: previousState.linkedSubjectGroups,
          timeSlots: previousState.timeSlots,
          durations: previousState.durations,
          recesses: previousState.recesses,
          maxHours: previousState.maxHours,
          currentDate
        }
      });

      const restoredYearRecord =
        result.newState.schoolYears.find(
          (y) => y.label === targetYearSummary.label || (y.startDate === targetYearSummary.startDate && y.endDate === targetYearSummary.endDate)
        ) || result.newState.schoolYears[0];

      const parseDateIsoMidday = (dateStr?: string, fallback?: string): string => {
        if (!dateStr) return fallback || new Date().toISOString();
        const parts = dateStr.split('-').map(Number);
        if (parts.length === 3 && !parts.some(isNaN)) {
          return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0).toISOString();
        }
        const parsed = new Date(dateStr);
        return isNaN(parsed.getTime()) ? (fallback || new Date().toISOString()) : parsed.toISOString();
      };

      const nextTimeSettingsUpdatedAt = new Date().toISOString();
      const fullRestoredState: LocalAppState = {
        ...previousState,
        schoolYears: result.newState.schoolYears,
        schedule: result.newState.schedule,
        lessonNotes: result.newState.lessonNotes,
        specialDays: result.newState.specialDays,
        schoolClosures: result.newState.schoolClosures,
        provisionalPeriods: result.newState.provisionalPeriods,
        classes: result.newState.classes,
        subjects: result.newState.subjects,
        taskTemplates: result.newState.taskTemplates,
        linkedSubjectGroups: result.newState.linkedSubjectGroups,
        timeSlots: result.newState.timeSlots && Object.keys(result.newState.timeSlots).length > 0 ? result.newState.timeSlots : previousState.timeSlots,
        durations: result.newState.durations && Object.keys(result.newState.durations).length > 0 ? result.newState.durations : previousState.durations,
        recesses: result.newState.recesses !== undefined ? result.newState.recesses : previousState.recesses,
        maxHours: result.newState.maxHours || previousState.maxHours,
        schoolStartDate: restoredYearRecord?.startDate
          ? parseDateIsoMidday(restoredYearRecord.startDate, previousState.schoolStartDate)
          : previousState.schoolStartDate,
        schoolEndDate: restoredYearRecord?.endDate
          ? parseDateIsoMidday(restoredYearRecord.endDate, previousState.schoolEndDate)
          : previousState.schoolEndDate,
        semesterSplitDate: restoredYearRecord?.splitDate
          ? parseDateIsoMidday(restoredYearRecord.splitDate, previousState.semesterSplitDate)
          : previousState.semesterSplitDate,
        isSixDayWeek: restoredYearRecord ? Boolean(restoredYearRecord.isSixDayWeek) : previousState.isSixDayWeek,
        timeSettingsUpdatedAt: nextTimeSettingsUpdatedAt
      };

      // 2. Scrittura atomica su IndexedDB tracciata dal sistema unificato prima di confermare
      const writeResult = await persistStateAndTrack(fullRestoredState, { silentErrorToast: true });
      if (!writeResult.ok || !writeResult.verified) {
        throw new Error(writeResult.errorMessage || 'Scrittura database locale fallita durante il ripristino.');
      }

      applyLocalAppStateToReact(fullRestoredState, { resetHistory: true });

      if (navigateToRestoredYear) {
        const [y, m, d] = targetYearSummary.startDate.split('-').map(Number);
        const targetDate = new Date(y, m - 1, d, 12, 0, 0);
        setCurrentDate(targetDate);
      }

      const extractedTimestamp = extractBackupTimestamp(backupJson, fileName);
      const finalBackupTimestamp = extractedTimestamp || new Date().toISOString();
      safeSetLocalStorage(LAST_BACKUP_STORAGE_KEY, finalBackupTimestamp);
      safeSetLocalStorage('magiclass_last_backup_source', 'restore');
      safeSetLocalStorage('magiclass_last_restored_backup_time', finalBackupTimestamp);
      setLastBackupTime(finalBackupTimestamp);
      markStateAsBackedUp(computeBackupTrackedHash(fullRestoredState, getCurrentBackupTrackedPrefs()));
      setPendingBackupFolderRecovery(null);

      return result;
    } catch (err) {
      // Rollback automatico allo snapshot pre-ripristino in caso di errore
      if (safetySnapshot && safetySnapshot.data) {
        await persistStateAndTrack(safetySnapshot.data, { silentErrorToast: true });
        applyLocalAppStateToReact(safetySnapshot.data, { resetHistory: true });
      }
      throw err;
    }
  };

  // Procedura unificata di ripristino completo con snapshot di sicurezza e rollback automatico
  const applyRecoveredBackupPayload = useCallback(async (params: {
    backupJson: any;
    fileName: string;
    folderName: string;
    lastModified: number;
    backupTimestamp?: string | null;
    preserveLocalMissingEntries: boolean;
    sourceTag: 'auto_recovery' | 'quick_restore';
    skippedInvalidCount?: number;
    precomputedRecovery?: ReturnType<typeof performSafeCompleteBackupRecovery>;
  }): Promise<{ ok: boolean; fileName: string; folderName: string; message: string }> => {
    const {
      backupJson,
      fileName,
      folderName,
      lastModified,
      backupTimestamp,
      preserveLocalMissingEntries,
      sourceTag,
      skippedInvalidCount = 0,
      precomputedRecovery
    } = params;

    const previousState = getAuthState();
    const backupSignature = `${fileName}|${lastModified}`;
    const candidateRecovery =
      precomputedRecovery ||
      performSafeCompleteBackupRecovery({
        backupJson,
        fileName,
        currentState: {
          ...previousState,
          currentDate
        },
        preserveLocalMissingEntries
      });
    const recoveredState: LocalAppState = candidateRecovery.newState;

    // 1. Proteggi sempre lo stato corrente tramite snapshot pre_restore prima di qualsiasi scrittura
    const safetySnapshot = await createLocalSnapshot(
      previousState,
      'pre_restore',
      `Stato pre-ripristino da ${fileName}`
    );

    try {
      // 2. Scrivi e verifica in IndexedDB + specchio atomico localStorage tramite il tracker unificato
      const writeResult = await persistStateAndTrack(recoveredState, { silentErrorToast: true });
      if (!writeResult.ok || !writeResult.verified) {
        throw new Error(writeResult.errorMessage || 'Scrittura database locale fallita durante il ripristino.');
      }

      applyLocalAppStateToReact(recoveredState, { resetHistory: true });

      const activeRecoveredYear =
        recoveredState.schoolYears.find(
          (y) => getLocalDateStr(currentDate) >= y.startDate && getLocalDateStr(currentDate) <= y.endDate
        ) || recoveredState.schoolYears[recoveredState.schoolYears.length - 1];
      if (activeRecoveredYear?.startDate) {
        const curStr = getLocalDateStr(currentDate);
        if (curStr < activeRecoveredYear.startDate || curStr > activeRecoveredYear.endDate) {
          const [y, m, d] = activeRecoveredYear.startDate.split('-').map(Number);
          if (y && m && d) {
            setCurrentDate(new Date(y, m - 1, d, 12, 0, 0));
          }
        }
      }

      const extractedTimestamp =
        backupTimestamp ||
        extractBackupTimestamp(backupJson, fileName) ||
        new Date(lastModified).toISOString();
      safeSetLocalStorage(LAST_BACKUP_STORAGE_KEY, extractedTimestamp);
      safeSetLocalStorage('magiclass_last_backup_source', sourceTag);
      safeSetLocalStorage('magiclass_last_restored_backup_time', extractedTimestamp);
      safeSetLocalStorage('magiclass_last_auto_recovered_backup_sig', backupSignature);
      setLastBackupTime(extractedTimestamp);
      if (
        candidateRecovery.stats.preservedLocalNotesCount === 0 &&
        candidateRecovery.stats.preservedLocalTemplatesCount === 0
      ) {
        markStateAsBackedUp(computeBackupTrackedHash(recoveredState, getCurrentBackupTrackedPrefs()));
      }
      setPendingBackupFolderRecovery(null);

      const preservedParts: string[] = [];
      if (candidateRecovery.stats.preservedLocalNotesCount > 0) {
        preservedParts.push(`${candidateRecovery.stats.preservedLocalNotesCount} note locali protette`);
      }
      if (candidateRecovery.stats.preservedLocalTemplatesCount > 0) {
        preservedParts.push(`${candidateRecovery.stats.preservedLocalTemplatesCount} attività locali protette`);
      }
      const preservedSuffix = preservedParts.length > 0 ? ` (${preservedParts.join(', ')})` : '';
      const skippedSuffix =
        skippedInvalidCount > 0
          ? ` • ${skippedInvalidCount} file non validi ignorati`
          : '';

      const totalNotesAfter = recoveredState.lessonNotes.length;
      const totalLessonsAfter = recoveredState.schedule.length;
      const successMsg = `Backup "${fileName}" ripristinato da "${folderName}" (${totalLessonsAfter} lezioni, ${totalNotesAfter} note)${preservedSuffix}${skippedSuffix}.`;
      showToastRef.current(successMsg, 'success', { durationMs: 8500 });

      return {
        ok: true,
        fileName,
        folderName,
        message: successMsg
      };
    } catch (writeErr: any) {
      if (safetySnapshot && safetySnapshot.data) {
        await persistStateAndTrack(safetySnapshot.data, { silentErrorToast: true });
        applyLocalAppStateToReact(safetySnapshot.data, { resetHistory: true });
      }
      const errMsg = `Errore durante il ripristino da "${fileName}": ${writeErr?.message || String(writeErr)}. Lo stato precedente è stato preservato.`;
      showToastRef.current(errMsg, 'error', { durationMs: 8500 });
      return { ok: false, fileName, folderName, message: errMsg };
    }
  }, [getAuthState, applyLocalAppStateToReact, currentDate, persistStateAndTrack, markStateAsBackedUp, getCurrentBackupTrackedPrefs]);

  const handleRecoverLatestFromConfiguredFolder = useCallback(async (opts?: {
    silentIfAlreadyUpToDate?: boolean;
    requestPermission?: boolean;
    allowPickIfNoFolder?: boolean;
    onlyIfRicherOrEmpty?: boolean;
  }): Promise<{ ok: boolean; fileName?: string; folderName?: string; message: string }> => {
    const requestPermission = opts?.requestPermission ?? true;
    const allowPickIfNoFolder = opts?.allowPickIfNoFolder ?? false;
    const silentIfAlreadyUpToDate = opts?.silentIfAlreadyUpToDate ?? false;
    const onlyIfRicherOrEmpty = opts?.onlyIfRicherOrEmpty ?? false;

    if (isAutoRecoveringBackup) {
      return { ok: false, message: 'Recupero automatico già in corso...' };
    }

    setIsAutoRecoveringBackup(true);
    try {
      let discovery = await findLatestValidBackupInSavedDirectory({ requestPermission });

      if ((discovery.status === 'no_folder' || discovery.status === 'folder_unavailable') && allowPickIfNoFolder) {
        const picked = await configureBackupDirectory();
        if (!picked) {
          return { ok: false, message: 'Selezione della cartella di backup annullata.' };
        }
        discovery = await findLatestValidBackupInSavedDirectory({ requestPermission: true });
      }

      if (discovery.status !== 'found' || !discovery.backupJson || !discovery.fileName) {
        if (discovery.status === 'needs_permission' && discovery.folderName) {
          setPendingBackupFolderRecovery({
            folderName: discovery.folderName,
            reason: 'available_folder'
          });
        }
        const fallbackMsg = discovery.message || 'Nessun backup valido trovato nella cartella configurata.';
        if (!silentIfAlreadyUpToDate) {
          showToastRef.current(
            fallbackMsg,
            discovery.status === 'needs_permission' ? 'warning' : 'error',
            { durationMs: 7000 }
          );
        }
        return {
          ok: false,
          folderName: discovery.folderName,
          message: fallbackMsg
        };
      }

      const fileName = discovery.fileName;
      const backupJson = discovery.backupJson;
      const lastModified = discovery.lastModified || Date.now();
      const folderName = discovery.folderName || 'cartella backup';
      const backupSignature = `${fileName}|${lastModified}`;
      const lastRecoveredSig = localStorage.getItem('magiclass_last_auto_recovered_backup_sig') || '';

      const previousState = getAuthState();
      const currentRichness = computeUserDataRichnessScore(previousState);
      const currentIsEmpty = isLikelyDefaultEmptyState(previousState);

      const candidateRecovery = performSafeCompleteBackupRecovery({
        backupJson,
        fileName,
        currentState: {
          ...previousState,
          currentDate
        },
        preserveLocalMissingEntries: true
      });
      const candidateRichness = computeUserDataRichnessScore(candidateRecovery.newState);

      if (onlyIfRicherOrEmpty) {
        if (lastRecoveredSig === backupSignature) {
          return {
            ok: true,
            fileName,
            folderName,
            message: `Ultimo backup "${fileName}" già applicato.`
          };
        }
        if (!currentIsEmpty && candidateRichness <= currentRichness) {
          return {
            ok: true,
            fileName,
            folderName,
            message: `I dati locali correnti sono già aggiornati rispetto a "${fileName}".`
          };
        }
      }

      return await applyRecoveredBackupPayload({
        backupJson,
        fileName,
        folderName,
        lastModified,
        backupTimestamp: discovery.backupTimestamp,
        preserveLocalMissingEntries: true,
        sourceTag: 'auto_recovery',
        skippedInvalidCount: discovery.skippedInvalidFiles?.length || 0,
        precomputedRecovery: candidateRecovery
      });
    } finally {
      setIsAutoRecoveringBackup(false);
    }
  }, [isAutoRecoveringBackup, getAuthState, currentDate, applyRecoveredBackupPayload]);

  autoRecoverLatestBackupRef.current = handleRecoverLatestFromConfiguredFolder;

  // Scorciatoia barra superiore: individua e valida l'ultimo backup nella cartella configurata
  // (senza selezionare automaticamente un file diverso se il più recente è danneggiato) e chiede conferma
  const handleQuickRestoreClick = useCallback(async () => {
    if (isQuickRestoreLoading || isAutoRecoveringBackup) return;

    setIsQuickRestoreLoading(true);
    try {
      if (!isFileSystemAccessSupported()) {
        setIsBackupModalOpen(true);
        showToastRef.current(
          'Questo browser non consente la lettura diretta della cartella di backup: seleziona il file JSON dalla finestra Backup.',
          'info',
          { durationMs: 6500 }
        );
        return;
      }

      let discovery = await findLatestValidBackupInSavedDirectory({
        requestPermission: true,
        strictNewestOnly: true
      });

      if (discovery.status === 'no_folder' || discovery.status === 'folder_unavailable') {
        try {
          const pickedFolder = await configureBackupDirectory();
          if (!pickedFolder) {
            showToastRef.current('Selezione della cartella di backup annullata.', 'info', { durationMs: 3500 });
            return;
          }
          discovery = await findLatestValidBackupInSavedDirectory({
            requestPermission: true,
            strictNewestOnly: true
          });
        } catch (pickErr: any) {
          showToastRef.current(
            `Impossibile accedere alla cartella di backup: ${pickErr?.message || String(pickErr)}`,
            'error',
            { durationMs: 7000 }
          );
          return;
        }
      }

      if (discovery.status === 'needs_permission') {
        showToastRef.current(
          discovery.message || 'Autorizzazione alla cartella di backup necessaria per leggere l\'ultimo file.',
          'warning',
          {
            actionLabel: 'Autorizza cartella',
            onAction: () => {
              setToast(null);
              void handleQuickRestoreClick();
            },
            durationMs: 9000
          }
        );
        return;
      }

      if (discovery.status === 'newest_corrupted') {
        setQuickRestoreModalState({
          mode: 'corrupted',
          folderName: discovery.folderName || 'cartella backup',
          fileName: discovery.corruptedFileName || discovery.fileName || 'File sconosciuto',
          reason: discovery.corruptedReason || 'file danneggiato o non leggibile',
          hasOlderBackupCandidates: Boolean(discovery.hasOlderBackupCandidates)
        });
        return;
      }

      if (discovery.status !== 'found' || !discovery.backupJson || !discovery.fileName) {
        showToastRef.current(
          discovery.message || 'Nessun file di backup trovato nella cartella configurata.',
          'warning',
          {
            actionLabel: 'Apri Backup',
            onAction: () => {
              setToast(null);
              setIsBackupModalOpen(true);
            },
            durationMs: 8000
          }
        );
        return;
      }

      const previousState = getAuthState();
      const inspection = inspectBackupData(
        discovery.backupJson,
        previousState.schoolYears,
        currentDate,
        discovery.fileName
      );

      if (!inspection.isValid || inspection.detectedYears.length === 0) {
        setQuickRestoreModalState({
          mode: 'corrupted',
          folderName: discovery.folderName || 'cartella backup',
          fileName: discovery.fileName,
          reason: inspection.errorMessage || 'struttura del backup non valida o priva di anni scolastici',
          hasOlderBackupCandidates: true
        });
        return;
      }

      const totalLessons = inspection.detectedYears.reduce((sum, y) => sum + (y.lessonsCount || 0), 0);
      const totalNotes = inspection.detectedYears.reduce((sum, y) => sum + (y.notesCount || 0), 0);

      setQuickRestoreModalState({
        mode: 'confirm',
        folderName: discovery.folderName || 'cartella backup',
        fileName: discovery.fileName,
        backupTimestamp: discovery.backupTimestamp || inspection.backupTimestamp || null,
        lastModified: discovery.lastModified || Date.now(),
        integrityStatus: discovery.integrityStatus || 'legacy_unverified',
        backupJson: discovery.backupJson,
        yearsLabels: inspection.detectedYears.map((y) => y.label),
        lessonsCount: totalLessons,
        notesCount: totalNotes
      });
    } catch (err: any) {
      showToastRef.current(
        `Errore durante la ricerca dell'ultimo backup: ${err?.message || String(err)}`,
        'error',
        { durationMs: 7500 }
      );
    } finally {
      setIsQuickRestoreLoading(false);
    }
  }, [isQuickRestoreLoading, isAutoRecoveringBackup, getAuthState, currentDate]);

  const handleConfirmQuickRestore = useCallback(async () => {
    if (!quickRestoreModalState || quickRestoreModalState.mode !== 'confirm' || isAutoRecoveringBackup) {
      return;
    }

    setIsAutoRecoveringBackup(true);
    try {
      const result = await applyRecoveredBackupPayload({
        backupJson: quickRestoreModalState.backupJson,
        fileName: quickRestoreModalState.fileName,
        folderName: quickRestoreModalState.folderName,
        lastModified: quickRestoreModalState.lastModified,
        backupTimestamp: quickRestoreModalState.backupTimestamp,
        preserveLocalMissingEntries: false,
        sourceTag: 'quick_restore'
      });
      if (result.ok) {
        setQuickRestoreModalState(null);
      }
    } finally {
      setIsAutoRecoveringBackup(false);
    }
  }, [quickRestoreModalState, isAutoRecoveringBackup, applyRecoveredBackupPayload]);

  const handleRollbackToSnapshot = async (snapshotId: string): Promise<boolean> => {
    const snap = await getSnapshotById(snapshotId);
    if (!snap || !snap.data) {
      throw new Error('Snapshot di sicurezza non trovato.');
    }
    const writeResult = await persistStateAndTrack(snap.data, { silentErrorToast: true });
    if (!writeResult.ok || !writeResult.verified) {
      throw new Error(writeResult.errorMessage || 'Impossibile ripristinare lo snapshot precedente.');
    }
    applyLocalAppStateToReact(snap.data, { resetHistory: true });
    showToast('Stato precedente al ripristino recuperato correttamente.', 'success');
    return true;
  };

  const handleExportTasks = (format: 'txt' | 'doc', targetYearId?: string) => {
      const effectiveYears: SchoolYear[] = schoolYears.length > 0 ? schoolYears : [{
        id: crypto.randomUUID(),
        label: `${schoolStartDate.getFullYear()}/${schoolStartDate.getFullYear() + 1}`,
        startDate: getLocalDateStr(schoolStartDate),
        endDate: getLocalDateStr(schoolEndDate),
        splitDate: getLocalDateStr(semesterSplitDate),
        isSixDayWeek: isSixDayWeek,
        closures: schoolClosures
      }];

      const selectedYear = effectiveYears.find(y => y.id === targetYearId) || activeSchoolYear || effectiveYears[0];
      const cleanLine = (txt: string) => txt.replace(/\{[VXO]\}/g, '').trim();
      const exportDate = new Date().toLocaleDateString('it-IT');

      interface ExportNoteItem {
        note: LessonNote;
        lesson: Lesson;
        subjectName: string;
      }
      const classMap: Record<string, ExportNoteItem[]> = {};

      const resolveSubjectName = (lesson: Lesson): string => {
        if (lesson.subject && lesson.subject.trim()) {
          const subById = subjects.find(s => s.id === lesson.subject);
          if (subById && subById.name) return subById.name;
          return lesson.subject.trim();
        }
        if (classes && classes.length > 0) {
          const cls = classes.find(c => c.name === lesson.className);
          if (cls && cls.subjectIds && cls.subjectIds.length > 0) {
            const sub = subjects.find(s => s.id === cls.subjectIds![0]);
            if (sub && sub.name) return sub.name;
          }
        }
        return '';
      };

      // Filtra ESCLUSIVAMENTE le note appartenenti all'intervallo dell'anno scolastico selezionato
      const yearNotes = lessonNotes.filter(note => {
        if (!note.date) return false;
        return note.date >= selectedYear.startDate && note.date <= selectedYear.endDate;
      });

      yearNotes.forEach(note => {
          let lesson = schedule.find(l => l.id === note.lessonId && (l.schoolYearId === selectedYear.id || (!l.schoolYearId && selectedYear.id === effectiveYears[0]?.id)));
          if (!lesson) {
            const candidate = schedule.find(l => l.id === note.lessonId);
            if (candidate && (!candidate.schoolYearId || candidate.schoolYearId === selectedYear.id)) {
              lesson = candidate;
            }
          }
          if (!lesson) {
            lesson = schedule.find(l => l.id === note.lessonId);
          }
          if (lesson) {
              if (!classMap[lesson.className]) classMap[lesson.className] = [];
              const subjectName = resolveSubjectName(lesson);
              classMap[lesson.className].push({
                note,
                lesson,
                subjectName
              });
          }
      });

      const safeYearLabel = selectedYear.label.replace(/[^a-zA-Z0-9_-]/g, '-');
      if (format === 'txt') {
          let content = `MAGIDARIO - RIEPILOGO COMPITI (A.S. ${selectedYear.label})\nEsportato il: ${exportDate}\n\n`;
          const classNames = Object.keys(classMap).sort();
          if (classNames.length === 0) {
              content += `Nessuna lezione o nota presente per l'A.S. ${selectedYear.label}.\n`;
          } else {
              classNames.forEach(cls => {
                  content += `CLASSE: ${cls}\n==========================================\n`;
                  classMap[cls].sort((a,b) => {
                      const timeDiff = new Date(a.note.date).getTime() - new Date(b.note.date).getTime();
                      if (timeDiff !== 0) return timeDiff;
                      return (a.lesson.hour || 0) - (b.lesson.hour || 0);
                  }).forEach(({ note, subjectName }) => {
                      const dateFormatted = note.date.includes('-')
                          ? note.date.split('-').reverse().join('/')
                          : new Date(note.date).toLocaleDateString('it-IT');
                      const headerText = subjectName ? `${dateFormatted} – ${subjectName}` : dateFormatted;
                      content += `\nData: ${headerText}\n`;
                      if (note.toCheck && note.toCheck.split('\n').some(l => cleanLine(l).length > 0)) {
                          content += `  [CONTROLLARE]:\n    ${note.toCheck.split('\n').map(cleanLine).filter(Boolean).join('\n    ')}\n`;
                      }
                      if (note.toDo && note.toDo.split('\n').some(l => cleanLine(l).length > 0)) {
                          content += `  [DA FARE]:\n    ${note.toDo.split('\n').map(cleanLine).filter(Boolean).join('\n    ')}\n`;
                      }
                      if (note.misc && note.misc.split('\n').some(l => cleanLine(l).length > 0)) {
                          content += `  [VARIE]:\n    ${note.misc.split('\n').map(cleanLine).filter(Boolean).join('\n    ')}\n`;
                      }
                  });
                  content += `\n\n`;
              });
          }
          const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a'); 
          a.href = url; 
          a.download = `compiti_magiclass_AS_${safeYearLabel}_${getLocalDateStr(new Date())}.txt`; 
          a.click(); 
          URL.revokeObjectURL(url);
      } else {
          let html = `<html><head><meta charset='utf-8'><title>Riepilogo Compiti MagiClass - A.S. ${escapeHtml(selectedYear.label)}</title><style>body { font-family: 'Segoe UI', Arial, sans-serif; line-height: 1.5; color: #333; } h1 { color: #810027; text-align: center; border-bottom: 2px solid #810027; padding-bottom: 10px; } .class-section { margin-top: 30px; } .class-title { background: #f8fafc; padding: 10px; border-left: 5px solid #810027; font-size: 18pt; font-weight: bold; } .note-date { font-weight: bold; color: #475569; margin-top: 15px; font-size: 13pt; text-decoration: underline; } .task-block { margin-left: 20px; margin-top: 5px; } .label { font-weight: bold; text-transform: uppercase; font-size: 9pt; } .label-check { color: #b45309; } .label-do { color: #1d4ed8; } .label-misc { color: #6d28d9; } ul { margin-top: 2px; margin-bottom: 5px; }</style></head><body><h1>RIEPILOGO COMPITI E ATTIVITÀ</h1><p style='text-align:center'><b>Anno Scolastico ${escapeHtml(selectedYear.label)}</b><br><i>Generato il ${escapeHtml(exportDate)} da MagiClass</i></p>`;
          const classNames = Object.keys(classMap).sort();
          if (classNames.length === 0) {
              html += `<p style='text-align:center;color:#64748b;margin-top:40px;'><i>Nessuna lezione o nota presente per l'A.S. ${escapeHtml(selectedYear.label)}.</i></p>`;
          } else {
              classNames.forEach(cls => {
                  html += `<div class="class-section"><div class="class-title">CLASSE: ${escapeHtml(cls)}</div>`;
                  classMap[cls].sort((a,b) => {
                      const timeDiff = new Date(a.note.date).getTime() - new Date(b.note.date).getTime();
                      if (timeDiff !== 0) return timeDiff;
                      return (a.lesson.hour || 0) - (b.lesson.hour || 0);
                  }).forEach(({ note, subjectName }) => {
                      const dateFormatted = note.date.includes('-')
                          ? note.date.split('-').reverse().join('/')
                          : new Date(note.date).toLocaleDateString('it-IT');
                      const headerText = subjectName ? `${dateFormatted} – ${subjectName}` : dateFormatted;
                      html += `<div class="note-date">${escapeHtml(headerText)}</div>`;
                      
                      const hasToCheck = note.toCheck && note.toCheck.split('\n').some(l => cleanLine(l).length > 0);
                      if (hasToCheck) { 
                          html += `<div class="task-block"><span class="label label-check">[Controllare]</span><ul>`; 
                          note.toCheck.split('\n').forEach(l => { 
                              const c = cleanLine(l);
                              if (c) html += `<li>${escapeHtml(c)}</li>`; 
                          }); 
                          html += `</ul></div>`; 
                      }
                      
                      const hasToDo = note.toDo && note.toDo.split('\n').some(l => cleanLine(l).length > 0);
                      if (hasToDo) { 
                          html += `<div class="task-block"><span class="label label-do">[Da Fare]</span><ul>`; 
                          note.toDo.split('\n').forEach(l => { 
                              const c = cleanLine(l);
                              if (c) html += `<li>${escapeHtml(c)}</li>`; 
                          }); 
                          html += `</ul></div>`; 
                      }
                      
                      const hasMisc = note.misc && note.misc.split('\n').some(l => cleanLine(l).length > 0);
                      if (hasMisc) { 
                          html += `<div class="task-block"><span class="label label-misc">[Varie]</span><ul>`; 
                          note.misc.split('\n').forEach(l => { 
                              const c = cleanLine(l);
                              if (c) html += `<li>${escapeHtml(c)}</li>`; 
                          }); 
                          html += `</ul></div>`; 
                      }
                  });
                  html += `</div>`;
              });
          }
          html += `</body></html>`;
          const blob = new Blob([html], { type: 'application/msword' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a'); 
          a.href = url; 
          a.download = `compiti_magiclass_AS_${safeYearLabel}_${getLocalDateStr(new Date())}.doc`; 
          a.click(); 
          URL.revokeObjectURL(url);
      }
  };

  const handleGoToNote = (dateStr: string, lessonId: string) => {
      const targetDate = new Date(dateStr); targetDate.setHours(12, 0, 0, 0); setCurrentDate(targetDate); setHighlightedLessonId(lessonId); setIsSearchModalOpen(false); setTimeout(() => setHighlightedLessonId(null), 5000);
  };

  if (!isInitialDbHydrated) {
    return (
      <div className="h-[100dvh] w-screen bg-slate-50 flex flex-col items-center justify-center gap-3 text-slate-700 select-none">
        <div className="w-10 h-10 rounded-full border-4 border-slate-200 border-t-indigo-600 animate-spin" />
        <p className="text-sm font-semibold tracking-tight text-slate-600">
          Caricamento dati locali di MagiClass...
        </p>
      </div>
    );
  }

  return (
    <div className="h-[100dvh] w-screen bg-slate-50 flex flex-col text-slate-900">
      {pendingBackupFolderRecovery && (
        <div className="shrink-0 bg-emerald-50 border-b border-emerald-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950 z-40">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
            <span className="font-semibold">
              Cartella backup "{pendingBackupFolderRecovery.folderName}" trovata:
            </span>
            <span className="text-emerald-800 truncate">
              autorizza la lettura per recuperare automaticamente l&apos;ultimo backup valido proteggendo i dati locali.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isAutoRecoveringBackup}
              onClick={() => {
                void handleRecoverLatestFromConfiguredFolder({
                  requestPermission: true,
                  allowPickIfNoFolder: false,
                  onlyIfRicherOrEmpty: false
                });
              }}
              className="px-3 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold transition-colors cursor-pointer"
            >
              {isAutoRecoveringBackup ? 'Recupero in corso...' : 'Recupera ultimo backup'}
            </button>
            <button
              type="button"
              onClick={() => setPendingBackupFolderRecovery(null)}
              aria-label="Chiudi avviso recupero backup"
              className="px-2 py-1 rounded-md text-emerald-800 hover:bg-emerald-100 font-semibold transition-colors cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>
      )}
      <ScheduleView 
        schedule={filteredSchedule} provisionalPeriods={provisionalPeriods} lessonNotes={lessonNotes} currentDate={currentDate} schoolStartDate={schoolStartDate} schoolEndDate={schoolEndDate} schoolYears={schoolYears} semesterSplitDate={semesterSplitDate} specialDays={specialDays} timeSlots={timeSlots} recesses={recesses} subjects={activeSubjects} classes={activeClasses} activeDays={visibleDays} maxHours={maxHours} highlightedLessonId={highlightedLessonId}
        focusClass={focusClass}
        weekCount={getWeekNumberFormatted()}
        lastBackupTime={lastBackupTime}
        onLessonClick={handleLessonClick} onEmptySlotClick={handleEmptySlotClick} onNavigate={handleNavigate} onOpenStartDateModal={() => setIsStartDateModalOpen(true)} onCopyPreviousWeek={handleCopyPreviousWeek} onDayHeaderClick={handleDayHeaderClick} onUndo={handleUndo} canUndo={historyIndex > 0} onRedo={handleRedo} canRedo={historyIndex < history.length - 1} onOpenBackup={() => setIsBackupModalOpen(true)} onOpenGuide={() => setIsGuideModalOpen(true)} onTimeSlotClick={(hour) => { setEditingTimeHour(hour); setIsEditTimeModalOpen(true); }} onOpenRecessModal={() => setIsRecessModalOpen(true)} onOpenMonthPicker={() => setIsMonthPickerOpen(true)} onOpenSettings={() => setIsSettingsMenuOpen(true)}
        onOpenSearch={() => setIsSearchModalOpen(true)}
        onOpenRemainingHours={() => setIsRemainingHoursModalOpen(true)}
        onOpenClassFilter={() => setIsClassFilterModalOpen(true)}
        onSwapLessons={handleSwapLessons} onUpdateNoteStatus={handleUpdateNoteStatus} onMoveNoteItem={handleMoveNoteItem}
        onToggleREStatus={handleToggleREStatus}
        onToggleVotoStatus={handleToggleVotoStatus}
        onQuickBackup={() => { void handleQuickBackup(false); }}
        isQuickBackupSaving={isQuickBackupSaving}
        onQuickRestoreLatest={() => { void handleQuickRestoreClick(); }}
        isQuickRestoreLoading={isQuickRestoreLoading}
        hasUnsavedChanges={hasUnsavedChanges}
        persistenceStatus={persistenceStatus}
        onRetryPersistenceSave={handleRetryPersistenceSave}
        initialMobileWeekView={restoredMobileWeekView}
        initialActiveMobileTab={restoredActiveMobileTab}
        sessionRestoreKey={sessionRestoreRevision}
        initialMobileScrollTop={restoredScrollPositions.scheduleMobileDay || 0}
        initialDesktopScrollTop={restoredScrollPositions.scheduleDesktopGrid || 0}
        onUiViewChange={handleScheduleUiViewChange}
        onScrollPositionChange={handleScrollPositionChange}
      />
      {isAssignmentModalOpen && selectedLesson && (
        <AssignmentModal
          lesson={selectedLesson.lesson} 
          dateStr={selectedLesson.dateStr} 
          isOpen={isAssignmentModalOpen} 
          onClose={() => { if (selectedLesson) { setHighlightedLessonId(selectedLesson.lesson.id); setTimeout(() => setHighlightedLessonId(null), 5000); } setIsAssignmentModalOpen(false); }}
          note={(() => {
            const idx = findTargetNoteIndex(lessonNotes, selectedLesson.lesson.id, selectedLesson.dateStr, selectedLesson.lesson.className, selectedLesson.lesson.subject, selectedLesson.lesson.hour, schedule, subjects, linkedSubjectGroups);
            return idx >= 0 ? lessonNotes[idx] : undefined;
          })()} 
          allNotes={lessonNotes} 
          taskTemplates={taskTemplates} 
          onSaveNote={handleSaveNote} 
          onDeleteLesson={handleDeleteLesson} 
          onPropagate={handlePropagateContent} 
          onMoveToNextDay={handleMoveToNextDay} 
          onMoveAllToNext={handleMoveAllLessonContent} 
          onMoveNoteItem={handleMoveNoteItem} 
          onRemovePropagated={handleRemovePropagated} 
          onRestoreFromNext={handleRestoreContentFromNext} 
          onEdit={() => { setIsAssignmentModalOpen(false); setTimeout(() => setIsAddLessonModalOpen(true), 100); }}
          students={activeClasses.find(c => c.name.replace(/\s+/g, '').toUpperCase() === selectedLesson.lesson.className.replace(/\s+/g, '').toUpperCase())?.students || []}
          onAddRecoveryNote={(absentNames, examType) => {
            const auth = getAuthState();
            const next = findNextValidLesson(selectedLesson.dateStr, selectedLesson.lesson.className, selectedLesson.lesson.subject, auth.schedule, auth.specialDays, auth.lessonNotes, visibleDays, true);
            if (next) {
              const { lesson: targetLesson, dateStr: targetDateStr } = next;
              
              let recoveryText = "";
              if (examType === 'submission_submission') {
                  recoveryText = `ASSENTI CONSEGNA: ${absentNames.join(', ')}`;
              } else {
                  const typeLabel = examType === 'practical_exam' ? 'PRATICO' : examType === 'oral_exam' ? 'TEORIA' : 'SCRITTO';
                  recoveryText = `RECUPERO ${typeLabel}: ${absentNames.join(', ')}`;
              }
              
              let newNotes = [...auth.lessonNotes];
              const targetNoteIndex = findTargetNoteIndex(newNotes, targetLesson.id, targetDateStr, targetLesson.className, targetLesson.subject, targetLesson.hour, auth.schedule, auth.subjects, auth.linkedSubjectGroups);
              
              let targetNote: LessonNote;
              if (targetNoteIndex >= 0) {
                targetNote = { ...newNotes[targetNoteIndex] };
                targetNote.lessonId = targetLesson.id;
                targetNote.date = targetDateStr;
                targetNote.hour = targetLesson.hour;
                targetNote.className = targetLesson.className;
                targetNote.subject = targetLesson.subject;
                targetNote.misc = (targetNote.misc ? targetNote.misc + '\n' : '') + recoveryText;
              } else {
                targetNote = {
                  lessonId: targetLesson.id,
                  date: targetDateStr,
                  hour: targetLesson.hour,
                  className: targetLesson.className,
                  subject: targetLesson.subject,
                  toCheck: '', checkStatus: 'pending',
                  toDo: '', doStatus: 'pending',
                  misc: recoveryText, miscStatus: 'pending',
                  type: 'lesson'
                };
              }
              
              if (targetNoteIndex >= 0) newNotes[targetNoteIndex] = targetNote;
              else newNotes.push(targetNote);
              
              setLessonNotes(newNotes);
              persistLocalChanges({ lessonNotes: newNotes });
              showToast(`Recupero registrato per la prossima lezione del ${new Date(targetDateStr).toLocaleDateString('it-IT')}`, 'success');
            } else {
              showToast("Nessuna lezione futura trovata per programmare il recupero.", 'warning');
            }
          }}
          onUpdateRepeatMode={handleUpdateLessonRepeatMode}
          onDraftDirtyChange={draftDirtyHandlers.assignment}
        />
      )}
      {isAddLessonModalOpen && (selectedLesson && !addLessonSlot ? (
               <EditLessonModal isOpen={isAddLessonModalOpen} onClose={() => { setIsAddLessonModalOpen(false); setSelectedLesson(null); }} lesson={selectedLesson.lesson} dateStr={selectedLesson.dateStr} subjects={activeSubjects} classes={activeClasses} onSave={handleEditLesson} onDraftDirtyChange={draftDirtyHandlers.editLesson} />
          ) : (
              <AddLessonModal isOpen={isAddLessonModalOpen} onClose={() => { setIsAddLessonModalOpen(false); setAddLessonSlot(null); }} day={addLessonSlot?.day || null} hour={addLessonSlot?.hour || null} subjects={activeSubjects} classes={activeClasses} onSave={handleAddLesson} />
          )
      )}
      <StartDateModal isOpen={isStartDateModalOpen} onClose={() => setIsStartDateModalOpen(false)} onBack={() => { setIsStartDateModalOpen(false); setIsSettingsMenuOpen(true); }} schoolYears={schoolYears} currentDate={currentDate} onSave={handleSaveStartDate} onDraftDirtyChange={draftDirtyHandlers.startDate} />
      <DayStatusModal isOpen={isDayStatusModalOpen} onClose={() => setIsDayStatusModalOpen(false)} date={selectedDayStatusDate || new Date()} currentStatus={specialDays.find(sd => sd.date === getLocalDateStr(selectedDayStatusDate || new Date()))?.type || null} onSave={handleSaveDayStatus} />
      <QuickRestoreConfirmModal
        state={quickRestoreModalState}
        isRestoring={isAutoRecoveringBackup}
        onClose={() => setQuickRestoreModalState(null)}
        onConfirmRestore={() => { void handleConfirmQuickRestore(); }}
        onOpenBackupManager={() => setIsBackupModalOpen(true)}
      />
      <BackupModal 
        isOpen={isBackupModalOpen} 
        onClose={() => setIsBackupModalOpen(false)} 
        onExportTasks={handleExportTasks}
        onSelectiveRestore={handleSelectiveRestore}
        onRecoverLatestFromFolder={() =>
          handleRecoverLatestFromConfiguredFolder({
            requestPermission: true,
            allowPickIfNoFolder: true,
            onlyIfRicherOrEmpty: false
          })
        }
        onRollbackToSnapshot={handleRollbackToSnapshot}
        getBackupPayload={() => {
          const liveState = buildCurrentLocalAppStateRef.current();
          pendingBackupModalExportHashRef.current = computeBackupTrackedHash(
            liveState,
            getCurrentBackupTrackedPrefs()
          );
          return getFullBackupPayload();
        }}
        schoolYears={schoolYears}
        currentDate={currentDate}
        onNavigateToDate={(targetDate) => setCurrentDate(targetDate)}
        onBackupSuccess={(timestamp) => {
          setLastBackupTime(timestamp);
          if (pendingBackupModalExportHashRef.current) {
            markStateAsBackedUp(pendingBackupModalExportHashRef.current);
            pendingBackupModalExportHashRef.current = null;
          }
        }}
      />
      <GuideModal
        isOpen={isGuideModalOpen}
        onClose={() => setIsGuideModalOpen(false)}
        onBack={() => { setIsGuideModalOpen(false); setIsSettingsMenuOpen(true); }}
        installPrompt={installPrompt}
        initialOpenSections={restoredGuideOpenSections}
        initialSearchQuery={restoredGuideSearchQuery}
        initialScrollTop={restoredScrollPositions.guideModal || 0}
        sessionRestoreKey={sessionRestoreRevision}
        onGuideStateChange={handleGuideStateChange}
        onScrollPositionChange={handleGuideScrollChange}
      />
      {isEditTimeModalOpen && editingTimeHour !== null && (
        <EditTimeModal
          isOpen={isEditTimeModalOpen}
          onClose={() => setIsEditTimeModalOpen(false)}
          hour={editingTimeHour}
          currentLabel={
            (activeProvisionalPeriodForCurrentDate?.timeSlots && activeProvisionalPeriodForCurrentDate.timeSlots[editingTimeHour]) ||
            timeSlots[editingTimeHour]
          }
          onSave={handleSaveTimeSlot}
          periodInfo={
            activeProvisionalPeriodForCurrentDate
              ? {
                  id: activeProvisionalPeriodForCurrentDate.id,
                  label: activeProvisionalPeriodForCurrentDate.label,
                  startDate: activeProvisionalPeriodForCurrentDate.startDate,
                  endDate: activeProvisionalPeriodForCurrentDate.endDate,
                }
              : undefined
          }
          associatedRecess={recesses.find(r => r.associatedHour === editingTimeHour) || null}
          onDraftDirtyChange={draftDirtyHandlers.editTime}
        />
      )}
      <RecessModal 
        isOpen={isRecessModalOpen} 
        onClose={() => setIsRecessModalOpen(false)} 
        onBack={() => { setIsRecessModalOpen(false); setIsSettingsMenuOpen(true); }} 
        recesses={recesses} 
        maxHours={maxHours} 
        durations={durations}
        timeSlots={timeSlots}
        onSave={handleSaveRecesses} 
        onDraftDirtyChange={draftDirtyHandlers.recess}
      />
      <SubjectManagerModal 
        isOpen={isSubjectManagerOpen} 
        onClose={() => setIsSubjectManagerOpen(false)} 
        onBack={() => { setIsSubjectManagerOpen(false); setIsSettingsMenuOpen(true); }} 
        subjects={activeSubjects} 
        onSave={handleSaveSubjects} 
        classes={activeClasses} 
        onSaveClasses={handleSaveClasses}
        linkedSubjectGroups={linkedSubjectGroups}
        onSaveLinkedSubjectGroups={handleSaveLinkedSubjectGroups}
        onDraftDirtyChange={draftDirtyHandlers.subjects}
      />
      <MonthPickerModal isOpen={isMonthPickerOpen} onClose={() => setIsMonthPickerOpen(false)} currentDate={currentDate} onSelectDate={handleSelectMonth} schoolYears={schoolYears} />
      <HoursSettingsModal isOpen={isHoursSettingsModalOpen} onClose={() => setIsHoursSettingsModalOpen(false)} onBack={() => { setIsHoursSettingsModalOpen(false); setIsSettingsMenuOpen(true); }} currentMaxHours={maxHours} onSave={handleSaveMaxHours} onDraftDirtyChange={draftDirtyHandlers.hours} />
      <TaskDatabaseModal
        isOpen={isTaskDatabaseModalOpen}
        onClose={() => setIsTaskDatabaseModalOpen(false)}
        onBack={() => { setIsTaskDatabaseModalOpen(false); setIsSettingsMenuOpen(true); }}
        templates={taskTemplates}
        classes={activeClasses}
        onSave={handleSaveTaskTemplates}
        initialExpandedTemplateId={restoredExpandedTaskTemplateId}
        initialScrollTop={restoredScrollPositions.taskDatabaseModal || 0}
        initialExpandedScrollTop={restoredScrollPositions.taskDatabaseExpanded || 0}
        sessionRestoreKey={sessionRestoreRevision}
        onExpandedTemplateChange={handleExpandedTaskTemplateChange}
        onScrollPositionChange={handleScrollPositionChange}
        onDraftDirtyChange={draftDirtyHandlers.taskDatabase}
      />
      <SettingsMenuModal 
        isOpen={isSettingsMenuOpen} 
        onClose={() => setIsSettingsMenuOpen(false)} 
        onOpenSubjects={() => setIsSubjectManagerOpen(true)} 
        onOpenHours={() => setIsHoursSettingsModalOpen(true)} 
        onOpenCalendar={() => setIsStartDateModalOpen(true)} 
        onOpenRecess={() => setIsRecessModalOpen(true)} 
        onOpenGuide={() => setIsGuideModalOpen(true)} 
        onOpenTaskDatabase={() => setIsTaskDatabaseModalOpen(true)} 
        onOpenProvisionalSchedule={() => setIsProvisionalScheduleModalOpen(true)} 
        onOpenBackup={() => setIsBackupModalOpen(true)}
        installPrompt={installPrompt}
        onInstalled={() => setInstallPrompt(null)}
      />
      <ProvisionalScheduleModal 
        isOpen={isProvisionalScheduleModalOpen} 
        onClose={() => setIsProvisionalScheduleModalOpen(false)} 
        onBack={() => { setIsProvisionalScheduleModalOpen(false); setIsSettingsMenuOpen(true); }} 
        provisionalPeriods={provisionalPeriods} 
        currentDate={currentDate} 
        onSave={handleSaveProvisionalPeriods} 
        defaultTimeSlots={timeSlots}
        maxHours={maxHours}
        onDraftDirtyChange={draftDirtyHandlers.provisional}
      />
      <SearchModal
        isOpen={isSearchModalOpen}
        onClose={() => setIsSearchModalOpen(false)}
        notes={lessonNotes}
        schedule={schedule}
        classes={activeClasses}
        onGoToNote={handleGoToNote}
        initialQuery={restoredSearchQuery}
        initialSelectedClass={restoredSearchSelectedClass}
        initialScrollTop={restoredScrollPositions.searchModal || 0}
        sessionRestoreKey={sessionRestoreRevision}
        onFilterChange={handleSearchFilterChange}
        onScrollPositionChange={handleSearchScrollChange}
      />
      <RemainingHoursModal 
        isOpen={isRemainingHoursModalOpen} 
        onClose={() => setIsRemainingHoursModalOpen(false)} 
        schoolYears={schoolYears.length > 0 ? schoolYears : [{
          id: 'default-year',
          label: `${schoolStartDate.getFullYear()}/${schoolStartDate.getFullYear() + 1}`,
          startDate: getLocalDateStr(schoolStartDate),
          endDate: getLocalDateStr(schoolEndDate),
          splitDate: getLocalDateStr(semesterSplitDate),
          isSixDayWeek: isSixDayWeek,
          closures: schoolClosures
        }]}
        schedule={schedule}
        lessonNotes={lessonNotes}
        specialDays={specialDays}
        schoolClosures={schoolClosures}
        timeSlots={timeSlots}
        provisionalPeriods={provisionalPeriods}
        maxHours={maxHours}
        initialSchoolYearId={activeSchoolYear?.id}
        restoredSelectedYearId={restoredRemainingHoursYearId}
        initialScrollTop={restoredScrollPositions.remainingHoursModal || 0}
        sessionRestoreKey={sessionRestoreRevision}
        onSelectedYearChange={handleRemainingHoursYearChange}
        onScrollPositionChange={handleRemainingHoursScrollChange}
        classes={activeClasses}
        schoolEndDate={schoolEndDate}
      />
      <ClassFilterModal
        isOpen={isClassFilterModalOpen}
        onClose={() => setIsClassFilterModalOpen(false)}
        classes={activeClasses}
        selectedClass={focusClass}
        onSelect={setFocusClass}
      />
      {toast && (
        <div 
          className={`fixed top-4 left-1/2 -translate-x-1/2 z-[999] px-4 py-2.5 rounded-2xl shadow-xl flex items-center gap-3 font-semibold text-sm backdrop-blur-md animate-magi-slide-down transition-all max-w-[92vw] ${
            toast.type === 'success' ? 'bg-emerald-800 text-white border border-emerald-700' :
            toast.type === 'warning' ? 'bg-amber-800 text-white border border-amber-700' :
            toast.type === 'error' ? 'bg-rose-800 text-white border border-rose-700' :
            'bg-slate-900 text-white border border-slate-700'
          }`}
          onClick={() => setToast(null)}
          role="alert"
        >
          <span>{toast.message}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                toast.onAction?.();
              }}
              className="px-3 py-1 bg-white text-slate-900 hover:bg-slate-100 rounded-xl text-xs font-black shrink-0 shadow-sm transition-colors"
            >
              {toast.actionLabel}
            </button>
          )}
          <button 
            onClick={(e) => { e.stopPropagation(); setToast(null); }}
            className="p-1 hover:bg-white/20 rounded-full transition-colors ml-1 text-white/80 hover:text-white shrink-0"
            aria-label="Chiudi notifica"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
};

export default App;
