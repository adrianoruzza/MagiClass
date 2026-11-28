import React from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  FolderOpen,
  Loader2,
  ShieldCheck,
  X,
  FileWarning
} from 'lucide-react';
import { formatLastBackupTimestamp } from '../utils/deviceBackup';

export type QuickRestoreModalState =
  | {
      mode: 'confirm';
      folderName: string;
      fileName: string;
      backupTimestamp: string | null;
      lastModified: number;
      integrityStatus: 'verified' | 'legacy_unverified';
      backupJson: any;
      yearsLabels: string[];
      lessonsCount: number;
      notesCount: number;
    }
  | {
      mode: 'corrupted';
      folderName: string;
      fileName: string;
      reason: string;
      hasOlderBackupCandidates: boolean;
    };

interface QuickRestoreConfirmModalProps {
  state: QuickRestoreModalState | null;
  isRestoring: boolean;
  onClose: () => void;
  onConfirmRestore: () => void;
  onOpenBackupManager: () => void;
}

const QuickRestoreConfirmModal: React.FC<QuickRestoreConfirmModalProps> = ({
  state,
  isRestoring,
  onClose,
  onConfirmRestore,
  onOpenBackupManager
}) => {
  if (!state) return null;

  if (state.mode === 'corrupted') {
    return (
      <div
        className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-3 sm:p-4 animate-magi-fade"
        onClick={onClose}
      >
        <div
          className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden animate-magi-scale"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-labelledby="quick-restore-corrupted-title"
        >
          <div className="px-5 py-4 bg-rose-50 border-b border-rose-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                <FileWarning className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 id="quick-restore-corrupted-title" className="text-base font-bold text-rose-950 truncate">
                  Ultimo backup non valido
                </h2>
                <p className="text-xs text-rose-700 truncate">
                  Cartella: {state.folderName}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-rose-700 hover:bg-rose-100 transition-colors cursor-pointer"
              aria-label="Chiudi"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 space-y-3.5 text-sm text-slate-700">
            <p className="leading-relaxed">
              Il file di backup più recente individuato risulta danneggiato o non leggibile:
            </p>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1">
              <div className="font-mono text-xs font-semibold text-slate-900 break-all">
                {state.fileName}
              </div>
              <div className="text-xs text-rose-700 font-medium">
                Motivo: {state.reason}
              </div>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 leading-relaxed">
              Per sicurezza non è stato selezionato automaticamente un altro file e{' '}
              <strong>nessun dato attuale è stato modificato</strong>.
              {state.hasOlderBackupCandidates
                ? ' Puoi aprire la gestione Backup per scegliere manualmente un backup precedente dalla cartella.'
                : ' Puoi aprire la gestione Backup per selezionare un altro file JSON dal dispositivo.'}
            </div>
          </div>

          <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              Annulla
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenBackupManager();
              }}
              className="px-4 py-2 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-4 h-4" />
              Scegli un altro backup
            </button>
          </div>
        </div>
      </div>
    );
  }

  const formattedDate =
    formatLastBackupTimestamp(state.backupTimestamp || new Date(state.lastModified).toISOString()) ||
    new Date(state.lastModified).toLocaleString('it-IT');

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-3 sm:p-4 animate-magi-fade"
      onClick={() => {
        if (!isRestoring) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden animate-magi-scale"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-restore-confirm-title"
      >
        <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
              <ArchiveRestore className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="quick-restore-confirm-title" className="text-base font-bold text-slate-900 truncate">
                Carica ultimo backup
              </h2>
              <p className="text-xs text-slate-500 truncate">
                Cartella: {state.folderName}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isRestoring}
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/70 disabled:opacity-40 transition-colors cursor-pointer"
            aria-label="Chiudi"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-sm text-slate-700">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="font-mono text-xs font-bold text-slate-900 break-all">
                {state.fileName}
              </div>
              {state.integrityStatus === 'verified' && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md shrink-0">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Integro
                </span>
              )}
            </div>

            <div className="text-xs text-slate-600">{formattedDate}</div>

            <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-xs text-slate-700 border-t border-slate-200/80">
              <span>
                <strong>A.S.:</strong> {state.yearsLabels.join(', ') || 'Predefinito'}
              </span>
              <span>
                <strong>Lezioni:</strong> {state.lessonsCount}
              </span>
              <span>
                <strong>Note:</strong> {state.notesCount}
              </span>
            </div>
          </div>

          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 flex items-start gap-2.5 text-xs text-amber-950 leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">
                Il caricamento di questo backup potrebbe sostituire i dati attualmente presenti.
              </p>
              <p className="text-amber-800 mt-1">
                Prima di applicare il ripristino verrà comunque creato automaticamente uno snapshot locale di sicurezza.
              </p>
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isRestoring}
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 transition-colors cursor-pointer"
          >
            Annulla
          </button>
          <button
            type="button"
            disabled={isRestoring}
            onClick={onConfirmRestore}
            className="px-4 py-2 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            {isRestoring ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Ripristino...
              </>
            ) : (
              <>
                <ArchiveRestore className="w-4 h-4" />
                Conferma e ripristina
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default QuickRestoreConfirmModal;
