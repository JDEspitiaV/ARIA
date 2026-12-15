import React, { useState } from 'react';
import {
  FileText,
  Image as ImageIcon,
  Video,
  Link2,
  X,
  Upload,
  AlertTriangle,
  Plus
} from 'lucide-react';
import { AttachedFile } from '../types';
import {
  compressImage,
  dataUrlToFile,
  isImageAlreadyCompressed,
  markImageCompressed
} from '../lib/imageCompression';

export type AttachmentTabKey = 'documents' | 'images' | 'videos' | 'links';

export interface AttachmentTabsProps {
  files: File[];
  driveFiles?: AttachedFile[];
  onAddFiles: (selected: File[]) => void;
  onRemoveFile: (index: number) => void;
  onAddDriveLink: (url: string, label?: string) => void;
  onRemoveDriveFile?: (index: number) => void;
  onOpenGooglePicker?: () => void;
  isOpeningPicker?: boolean;
  isDisabled?: boolean;
  onClose?: () => void;
}

function classifyLocalFile(file: File): 'documents' | 'images' | 'videos' {
  const mime = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  if (mime.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/.test(name)) {
    return 'videos';
  }
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|heic)$/.test(name)) {
    return 'images';
  }
  return 'documents';
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const AttachmentTabs: React.FC<AttachmentTabsProps> = ({
  files,
  driveFiles = [],
  onAddFiles,
  onRemoveFile,
  onAddDriveLink,
  onRemoveDriveFile,
  onOpenGooglePicker,
  isOpeningPicker = false,
  isDisabled = false,
  onClose
}) => {
  const [activeTab, setActiveTab] = useState<AttachmentTabKey>('documents');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  const indexedDocuments = files
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => classifyLocalFile(file) === 'documents');
  const indexedImages = files
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => classifyLocalFile(file) === 'images');
  const indexedVideos = files
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => classifyLocalFile(file) === 'videos');

  const compressSelectedImages = async (selected: File[]): Promise<File[]> => {
    return Promise.all(
      selected.map(async (file) => {
        const mime = (file.type || '').toLowerCase();
        const isGif = mime === 'image/gif' || /\.gif$/i.test(file.name);
        const isImage = !isGif && (mime.startsWith('image/') || /\.(jpe?g|png|webp|bmp|heic|heif|avif)$/i.test(file.name));
        if (!isImage || isImageAlreadyCompressed(file)) {
          return file;
        }
        try {
          const compressedBase64 = await compressImage(file, {
            maxWidth: 1024,
            maxHeight: 1024,
            quality: 0.7
          });
          const compressedFile = dataUrlToFile(compressedBase64, file.name, file.type || 'image/jpeg');
          markImageCompressed(compressedFile);
          return compressedFile;
        } catch (err) {
          console.warn(`[AttachmentTabs] Image compression failed for "${file.name}", falling back to original file:`, err);
          return file;
        }
      })
    );
  };

  const handleInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const rawFiles = Array.from(e.target.files);
    e.target.value = '';
    const processedFiles = await compressSelectedImages(rawFiles);
    onAddFiles(processedFiles);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    if (isDisabled || !e.dataTransfer?.files || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rawFiles = Array.from(e.dataTransfer.files);
    const processedFiles = await compressSelectedImages(rawFiles);
    onAddFiles(processedFiles);
  };

  const handleSubmitLink = () => {
    const trimmed = linkUrl.trim();
    if (!trimmed) return;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setLinkError('Solo se permiten enlaces http:// o https:// válidos.');
        return;
      }
      setLinkError(null);
      onAddDriveLink(parsed.toString(), parsed.hostname + parsed.pathname.slice(0, 40));
      setLinkUrl('');
    } catch {
      setLinkError('Ingresa una URL válida (ej. https://drive.google.com/...).');
    }
  };

  const renderLocalFileList = (items: Array<{ file: File; index: number }>, emptyLabel: string) => {
    if (items.length === 0) {
      return <p className="text-[11px] text-zinc-500 py-1.5">{emptyLabel}</p>;
    }
    return (
      <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
        {items.map(({ file, index }) => (
          <div
            key={`${file.name}-${index}`}
            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs"
          >
            <div className="flex items-center gap-2 min-w-0">
              {classifyLocalFile(file) === 'images' ? (
                <ImageIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : classifyLocalFile(file) === 'videos' ? (
                <Video className="w-3.5 h-3.5 text-purple-400 shrink-0" />
              ) : (
                <FileText className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              )}
              <span className="truncate text-zinc-200">{file.name}</span>
              <span className="text-[10px] text-zinc-500 shrink-0">({formatFileSize(file.size)})</span>
            </div>
            <button
              type="button"
              onClick={() => onRemoveFile(index)}
              className="p-0.5 text-zinc-500 hover:text-rose-400 transition-colors shrink-0 cursor-pointer"
              title="Eliminar archivo"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    );
  };

  const tabs: Array<{
    key: AttachmentTabKey;
    label: string;
    count: number;
    icon: React.ReactNode;
  }> = [
    {
      key: 'documents',
      label: 'Documentos',
      count: indexedDocuments.length,
      icon: <FileText className="w-3.5 h-3.5" />
    },
    {
      key: 'images',
      label: 'Imágenes',
      count: indexedImages.length,
      icon: <ImageIcon className="w-3.5 h-3.5" />
    },
    {
      key: 'videos',
      label: 'Videos',
      count: indexedVideos.length,
      icon: <Video className="w-3.5 h-3.5" />
    },
    {
      key: 'links',
      label: 'Enlaces',
      count: driveFiles.length,
      icon: <Link2 className="w-3.5 h-3.5" />
    }
  ];

  return (
    <div
      className="mb-2 p-3 rounded-xl bg-zinc-900 border border-zinc-800 shadow-lg font-mono text-xs space-y-2.5"
      onDragOver={(e) => {
        if (!isDisabled) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onDrop={handleDrop}
    >
      {/* Header + Tab Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-zinc-800">
        <div className="flex flex-wrap gap-1.5">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`px-2.5 py-1 rounded-lg flex items-center gap-1.5 border transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-bold'
                    : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:bg-zinc-800'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                    isActive
                      ? 'bg-zinc-950/20 text-zinc-950'
                      : 'bg-zinc-800 text-zinc-300'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
            title="Cerrar panel de adjuntos"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Active Tab Content */}
      {activeTab === 'documents' && (
        <div className="space-y-2">
          <label
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-cyan-300 font-semibold transition-colors ${
              isDisabled ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Subir Documentos (.pdf, .docx, .xlsx, .csv, .txt, .rtf, .html, .md, .json)</span>
            <input
              type="file"
              multiple
              disabled={isDisabled}
              className="hidden"
              accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.rtf,.html,.htm,.md,.json"
              onChange={handleInputChange}
            />
          </label>
          {renderLocalFileList(indexedDocuments, 'No hay documentos adjuntos en esta categoría.')}
        </div>
      )}

      {activeTab === 'images' && (
        <div className="space-y-2">
          <label
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-emerald-300 font-semibold transition-colors ${
              isDisabled ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Subir Imágenes (.png, .jpg, .jpeg, .webp, .gif, .heic)</span>
            <input
              type="file"
              multiple
              disabled={isDisabled}
              className="hidden"
              accept=".png,.jpg,.jpeg,.webp,.gif,.heic"
              onChange={handleInputChange}
            />
          </label>
          {renderLocalFileList(indexedImages, 'No hay imágenes adjuntas en esta categoría.')}
        </div>
      )}

      {activeTab === 'videos' && (
        <div className="space-y-2">
          <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-red-950/60 border border-red-500/50 text-red-200 text-[11px]">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>
              Máx. 20MB por video. Para archivos mayores, usa la pestaña Enlaces (Google Drive).
            </span>
          </div>
          <label
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-purple-300 font-semibold transition-colors ${
              isDisabled ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Subir Videos (.mp4, .mov, .webm, .m4v)</span>
            <input
              type="file"
              multiple
              disabled={isDisabled}
              className="hidden"
              accept=".mp4,.mov,.webm,.m4v"
              onChange={handleInputChange}
            />
          </label>
          {renderLocalFileList(indexedVideos, 'No hay videos adjuntos en esta categoría.')}
        </div>
      )}

      {activeTab === 'links' && (
        <div className="space-y-2">
          <div className="flex flex-col sm:flex-row gap-2">
            {onOpenGooglePicker && (
              <button
                type="button"
                onClick={onOpenGooglePicker}
                disabled={isDisabled || isOpeningPicker}
                className="px-3 py-1.5 rounded-lg bg-blue-950/60 hover:bg-blue-900/60 border border-blue-500/40 text-blue-300 font-semibold flex items-center justify-center gap-2 shrink-0 disabled:opacity-50 cursor-pointer"
              >
                <svg className={`w-3.5 h-3.5 ${isOpeningPicker ? 'animate-spin' : ''}`} viewBox="0 0 24 24" fill="none">
                  <path d="M8.27 4.5l5.5 9.5-2.75 4.75L5.52 9.25 8.27 4.5z" fill="#4285F4" />
                  <path d="M15.73 4.5h5.5l-5.5 9.5h-5.5l5.5-9.5z" fill="#FBBC05" />
                  <path d="M2.75 18.75l2.77-4.75h11l-2.77 4.75H2.75z" fill="#34A853" />
                </svg>
                <span>Google Drive Picker</span>
              </button>
            )}
            <div className="flex flex-1 gap-1.5">
              <input
                type="url"
                value={linkUrl}
                disabled={isDisabled}
                onChange={(e) => setLinkUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSubmitLink();
                  }
                }}
                placeholder="https://drive.google.com/file/d/..."
                className="flex-1 min-w-0 bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={handleSubmitLink}
                disabled={isDisabled || !linkUrl.trim()}
                className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold flex items-center gap-1 shrink-0 disabled:opacity-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Agregar</span>
              </button>
            </div>
          </div>
          {linkError && <p className="text-[11px] text-rose-400">{linkError}</p>}

          {driveFiles.length === 0 ? (
            <p className="text-[11px] text-zinc-500 py-1.5">No hay enlaces adjuntos.</p>
          ) : (
            <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
              {driveFiles.map((df, idx) => (
                <div
                  key={`${df.url}-${idx}`}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-blue-950/30 border border-blue-600/40 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Link2 className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                    <span className="truncate text-zinc-200">{df.name}</span>
                    {df.size ? (
                      <span className="text-[10px] text-zinc-500 shrink-0">({formatFileSize(df.size)})</span>
                    ) : null}
                  </div>
                  {onRemoveDriveFile && (
                    <button
                      type="button"
                      onClick={() => onRemoveDriveFile(idx)}
                      className="p-0.5 text-zinc-500 hover:text-rose-400 transition-colors shrink-0 cursor-pointer"
                      title="Eliminar enlace"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
