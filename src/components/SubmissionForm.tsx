'use client';

import React, { useState, useRef, useCallback, useEffect } from 'react';

type FormStatus = 'idle' | 'uploading' | 'success' | 'error';

interface ValidationErrors {
  reg_code?: string;
  file?: string;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MiB
const ACCEPTED_EXTENSIONS = ['.ppt', '.pptx', '.pdf'];

function parseS3ErrorMessage(responseText: string): string | null {
  if (!responseText) return null;
  const match = responseText.match(/<Message>([^<]+)<\/Message>/i);
  return match?.[1]?.trim() || null;
}

export interface TeamOption {
  reg_code: string;
  team_name: string;
}

export default function SubmissionForm({
  deadlineText,
  initialTeams = [],
}: {
  deadlineText?: string;
  initialTeams?: TeamOption[];
} = {}) {
  const [teams, setTeams] = useState<TeamOption[]>(initialTeams);
  const [teamsLoading, setTeamsLoading] = useState<boolean>(initialTeams.length === 0);
  const [teamsError, setTeamsError] = useState<string>('');
  const [regCode, setRegCode] = useState('');
  const [submittedRegCode, setSubmittedRegCode] = useState('');
  const [submittedTeamName, setSubmittedTeamName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<FormStatus>('idle');
  const [progress, setProgress] = useState(0);
  const [uploadStage, setUploadStage] = useState('');
  const [errors, setErrors] = useState<ValidationErrors>({});
  const [serverError, setServerError] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const statusRef = useRef<FormStatus>(status);
  const regCodeRef = useRef<string>(regCode);
  const lastFetchedAtRef = useRef<number>(0);

  statusRef.current = status;
  regCodeRef.current = regCode;

  const fetchTeams = useCallback(async (opts?: { force?: boolean }) => {
    if (statusRef.current === 'uploading') return;
    const now = Date.now();
    if (!opts?.force && now - lastFetchedAtRef.current < 2000) return;
    lastFetchedAtRef.current = now;

    try {
      const res = await fetch(`/api/submissions/teams?t=${now}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error('Could not refresh team list.');
      }
      const data = (await res.json()) as { teams?: TeamOption[] };
      if (Array.isArray(data.teams)) {
        const nextTeams = data.teams;
        setTeams(nextTeams);
        setTeamsError('');

        // If the currently selected team was removed from the DB, clear selection politely
        const currentSelected = regCodeRef.current;
        if (
          currentSelected &&
          statusRef.current !== 'success' &&
          !nextTeams.some((t) => t.reg_code === currentSelected)
        ) {
          setRegCode('');
          setErrors((prev) => ({
            ...prev,
            reg_code: 'The selected team is no longer available. Please choose your team again.',
          }));
        }
      }
    } catch {
      setTeamsError('Unable to refresh team list automatically. Please reload if a new team is missing.');
    } finally {
      setTeamsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTeams({ force: true });

    const handleFocus = () => {
      void fetchTeams();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void fetchTeams();
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    const pollInterval = setInterval(() => {
      if (document.visibilityState === 'visible' && statusRef.current !== 'uploading') {
        void fetchTeams({ force: true });
      }
    }, 10000);

    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      clearInterval(pollInterval);
      if (xhrRef.current) {
        xhrRef.current.abort();
        xhrRef.current = null;
      }
    };
  }, [fetchTeams]);

  const validateRegCode = (value: string): string | undefined => {
    if (!value.trim()) return 'Please select your team from the dropdown.';
    const normalized = value.trim().toUpperCase().replace(/\s+/g, '-').replace(/-+/g, '-');
    if (!/^[A-Za-z]+-\d{3,}$/.test(normalized) && !/^[A-Za-z]+\d{3,}$/.test(normalized)) {
      return 'Invalid team selection. Please choose a valid team.';
    }
    return undefined;
  };

  const validateFile = (f: File | null): string | undefined => {
    if (!f) return 'Please select a file to upload.';
    const ext = '.' + f.name.split('.').pop()?.toLowerCase();
    if (!ACCEPTED_EXTENSIONS.includes(ext)) return 'Only .ppt, .pptx, and .pdf files are accepted.';
    if (f.size <= 0) return 'Selected file is empty (0 bytes).';
    if (f.size > MAX_FILE_SIZE) return `File size exceeds 25 MB limit (${formatFileSize(f.size)}).`;
    return undefined;
  };

  const handleFileSelect = useCallback((selectedFile: File | null) => {
    if (!selectedFile) return;
    setFile(selectedFile);
    const err = validateFile(selectedFile);
    setErrors((prev) => ({ ...prev, file: err }));
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragOver(false);
      const droppedFile = e.dataTransfer.files[0] || null;
      handleFileSelect(droppedFile);
    },
    [handleFileSelect],
  );

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  }, []);

  const putFileDirect = (
    uploadUrl: string,
    targetFile: File,
    contentType: string
  ): Promise<void> => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhrRef.current = xhr;

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const ratio = event.loaded / event.total;
          const mapped = 4 + Math.round(ratio * 90);
          setProgress(Math.min(94, mapped));
          setUploadStage(
            `Uploading directly to storage… (${formatFileSize(event.loaded)} / ${formatFileSize(event.total)})`
          );
        }
      };

      xhr.onload = () => {
        xhrRef.current = null;
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          const s3Msg = parseS3ErrorMessage(xhr.responseText);
          reject(
            new Error(
              s3Msg
                ? `Storage upload failed (${xhr.status}): ${s3Msg}`
                : `Storage upload failed (HTTP ${xhr.status}). Please try again.`
            )
          );
        }
      };

      xhr.onerror = () => {
        xhrRef.current = null;
        reject(
          new Error(
            'Direct upload to storage failed due to a network or storage CORS error. Please check your internet connection and try again.'
          )
        );
      };

      xhr.onabort = () => {
        xhrRef.current = null;
        reject(new Error('Upload was cancelled.'));
      };

      xhr.open('PUT', uploadUrl, true);
      xhr.setRequestHeader('Content-Type', contentType);
      xhr.send(targetFile);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const regErr = validateRegCode(regCode);
    const fileErr = validateFile(file);
    if (regErr || fileErr) {
      setErrors({ reg_code: regErr, file: fileErr });
      return;
    }

    const selectedFile = file!;
    setErrors({});
    setServerError('');
    setStatus('uploading');
    setProgress(2);
    setUploadStage('Verifying team & preparing secure upload…');

    try {
      let normalizedCode = regCode.trim().toUpperCase().replace(/\s+/g, '-').replace(/-+/g, '-');
      if (/^[A-Za-z]+\d{3,}$/.test(normalizedCode) && !normalizedCode.includes('-')) {
        const match = normalizedCode.match(/^([A-Za-z]+)(\d+)$/);
        if (match) normalizedCode = `${match[1]}-${match[2]}`;
      }

      // 1. Request short-lived presigned Filebase upload URL (JSON metadata only — no file bytes)
      const presignRes = await fetch('/api/submissions/upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reg_code: normalizedCode,
          filename: selectedFile.name,
          contentType: selectedFile.type || 'application/octet-stream',
          size: selectedFile.size,
        }),
      });

      const presignBody = await presignRes.json().catch(() => ({}));
      if (!presignRes.ok) {
        throw new Error(presignBody.error || `Could not authorize upload (${presignRes.status}).`);
      }

      const { uploadUrl, uploadToken, objectKey, contentType, reg_code: verifiedRegCode } = presignBody as {
        uploadUrl: string;
        uploadToken: string;
        objectKey: string;
        contentType: string;
        reg_code: string;
      };

      // 2. PUT raw file directly to Filebase using signed URL with real progress
      setProgress(4);
      setUploadStage('Uploading directly to storage…');
      await putFileDirect(uploadUrl, selectedFile, contentType);

      // 3. Finalize submission in Supabase (server verifies Filebase object & saves metadata)
      setProgress(96);
      setUploadStage('Verifying uploaded file & saving submission…');

      const finalizeRes = await fetch('/api/submissions/finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadToken,
          reg_code: verifiedRegCode || normalizedCode,
          objectKey,
        }),
      });

      const finalizeBody = await finalizeRes.json().catch(() => ({}));
      if (!finalizeRes.ok) {
        throw new Error(finalizeBody.error || `Submission finalization failed (${finalizeRes.status}).`);
      }

      setProgress(100);
      const finalRegCode = finalizeBody.reg_code || verifiedRegCode || normalizedCode;
      const matchedTeam = teams.find((t) => t.reg_code === finalRegCode);
      setSubmittedRegCode(finalRegCode);
      setSubmittedTeamName(matchedTeam?.team_name || '');
      setStatus('success');
    } catch (err: unknown) {
      setProgress(0);
      setUploadStage('');
      setServerError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
      setStatus('error');
    }
  };

  const resetForm = () => {
    if (xhrRef.current) {
      xhrRef.current.abort();
      xhrRef.current = null;
    }
    setRegCode('');
    setSubmittedRegCode('');
    setSubmittedTeamName('');
    setFile(null);
    setStatus('idle');
    setProgress(0);
    setUploadStage('');
    setErrors({});
    setServerError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
    void fetchTeams({ force: true });
  };

  /* ── Success state ────────────────────────────────────────── */
  if (status === 'success') {
    return (
      <div
        className="card"
        style={{
          maxWidth: '580px',
          margin: '40px auto 0',
          padding: '48px 24px',
          textAlign: 'center',
          borderRadius: '16px',
          background: 'var(--surface, #faf7f4)',
        }}
      >
        <div
          style={{
            width: '64px',
            height: '64px',
            borderRadius: '50%',
            background: '#dcfce7',
            display: 'grid',
            placeItems: 'center',
            margin: '0 auto 20px',
          }}
        >
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>
        <h2 style={{ fontSize: '24px', fontWeight: 500, color: 'var(--ink)' }}>
          Submitted Successfully!
        </h2>
        <p style={{ fontSize: '15px', color: 'var(--ink-2, #6a594d)', lineHeight: '1.6', maxWidth: '440px', margin: '16px auto 0' }}>
          Your presentation has been submitted successfully!
        </p>
        <div
          style={{
            margin: '20px auto',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '10px',
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            borderRadius: '10px',
            padding: '12px 20px',
            flexWrap: 'wrap',
            justifyContent: 'center',
          }}
        >
          <span style={{ fontSize: '13px', color: '#6a594d' }}>Team:</span>
          <span style={{ fontSize: '18px', fontWeight: 600, letterSpacing: '0.02em', color: 'var(--ink)' }}>
            {submittedTeamName
              ? `${submittedRegCode || regCode.trim()} - ${submittedTeamName}`
              : submittedRegCode || regCode.trim()}
          </span>
        </div>
        <div style={{ marginTop: '28px' }}>
          <button className="btn-dark" onClick={resetForm} style={{ minWidth: '160px' }}>
            Submit Another
          </button>
        </div>
      </div>
    );
  }

  /* ── Form (idle / uploading / error) ──────────────────────── */
  const isDisabled = status === 'uploading';
  const canSubmit = regCode.trim().length > 0 && file !== null && !isDisabled;

  return (
    <div style={{ maxWidth: '580px', margin: '40px auto 0' }}>
      {/* Server error banner */}
      {status === 'error' && serverError && (
        <div
          className="card"
          style={{
            padding: '14px',
            marginBottom: '20px',
            background: '#fdedec',
            borderColor: '#c8553d',
            color: '#b0412c',
            fontSize: '13px',
            borderRadius: '12px',
          }}
        >
          <strong>Error:</strong> {serverError}
        </div>
      )}

      <form onSubmit={handleSubmit} className="form-card" noValidate style={{ borderRadius: '16px' }}>
        {/* Team Dropdown */}
        <div className={`form-group ${errors.reg_code ? 'has-error' : ''}`}>
          <label htmlFor="reg_code" style={{ fontSize: '12px', textTransform: 'uppercase', letterSpacing: '.08em', color: '#6a594d', display: 'block', marginBottom: '6px' }}>
            Select Your Team
          </label>
          <select
            id="reg_code"
            value={regCode}
            onChange={(e) => {
              setRegCode(e.target.value);
              if (errors.reg_code) {
                setErrors((prev) => ({ ...prev, reg_code: validateRegCode(e.target.value) }));
              }
            }}
            onFocus={() => void fetchTeams()}
            onBlur={() => setErrors((prev) => ({ ...prev, reg_code: validateRegCode(regCode) }))}
            disabled={isDisabled}
            style={{ fontSize: '15px', cursor: isDisabled ? 'not-allowed' : 'pointer' }}
          >
            <option value="">
              {teamsLoading && teams.length === 0
                ? 'Loading registered teams…'
                : teams.length === 0
                ? 'No registered teams found yet'
                : 'Select your team (e.g. TMIT-001 - Team Name)'}
            </option>
            {teams.map((team) => (
              <option key={team.reg_code} value={team.reg_code}>
                {team.reg_code} - {team.team_name}
              </option>
            ))}
          </select>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginTop: '6px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '11.5px', color: '#8a7a6e' }}>
              {teamsError || 'Team list updates automatically when registrations are added or updated.'}
            </span>
          </div>
          {errors.reg_code && <div className="field-error">{errors.reg_code}</div>}
        </div>

        {/* File Upload */}
        <div className={`form-group ${errors.file ? 'has-error' : ''}`} style={{ marginTop: '24px' }}>
          <label style={{ fontSize: '12px', textTransform: 'uppercase', letterSpacing: '.08em', color: '#6a594d', display: 'block', marginBottom: '6px' }}>
            Presentation File
          </label>
          <p style={{ fontSize: '12px', color: '#8a7a6e', marginBottom: '10px' }}>
            Accepted formats: .ppt, .pptx, .pdf — Max 25 MB
          </p>

          <div
            onClick={() => !isDisabled && fileInputRef.current?.click()}
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click(); }}
            aria-label="Upload presentation file"
            style={{
              border: `2px dashed ${isDragOver ? 'var(--accent, #c8553d)' : errors.file ? '#c8553d' : '#ccc1b5'}`,
              borderRadius: '12px',
              padding: file ? '16px 20px' : '36px 20px',
              textAlign: 'center',
              cursor: isDisabled ? 'not-allowed' : 'pointer',
              background: isDragOver ? 'rgba(200,85,61,0.04)' : 'var(--bg, #fff)',
              transition: 'border-color 0.2s, background 0.2s',
              opacity: isDisabled ? 0.6 : 1,
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".ppt,.pptx,.pdf"
              onChange={(e) => handleFileSelect(e.target.files?.[0] || null)}
              disabled={isDisabled}
              style={{ display: 'none' }}
            />

            {file ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '8px',
                      background: 'var(--tint, #f5f0eb)',
                      display: 'grid',
                      placeItems: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--ink, #3b2116)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                      <polyline points="14 2 14 8 20 8" />
                    </svg>
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '14px', fontWeight: 500, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {file.name}
                    </div>
                    <div style={{ fontSize: '12px', color: '#8a7a6e', marginTop: '2px' }}>
                      {formatFileSize(file.size)}
                    </div>
                  </div>
                </div>
                {!isDisabled && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFile(null);
                      setErrors((prev) => ({ ...prev, file: undefined }));
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      color: '#8a7a6e',
                      fontSize: '18px',
                      padding: '4px',
                      lineHeight: 1,
                    }}
                    aria-label="Remove file"
                  >
                    ×
                  </button>
                )}
              </div>
            ) : (
              <>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#8a7a6e" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ marginBottom: '8px' }}>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                <p style={{ fontSize: '14px', color: 'var(--ink)', fontWeight: 500, margin: '0 0 4px' }}>
                  Drag & drop your file here
                </p>
                <p style={{ fontSize: '12px', color: '#8a7a6e', margin: 0 }}>
                  or click to browse
                </p>
              </>
            )}
          </div>
          {errors.file && <div className="field-error">{errors.file}</div>}
        </div>

        {/* Upload progress */}
        {status === 'uploading' && (
          <div style={{ marginTop: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#6a594d', marginBottom: '6px', gap: '8px' }}>
              <span>{uploadStage || 'Uploading…'}</span>
              <span style={{ flexShrink: 0 }}>{Math.round(progress)}%</span>
            </div>
            <div style={{ height: '6px', borderRadius: '3px', background: 'var(--tint, #f5f0eb)', overflow: 'hidden' }}>
              <div
                style={{
                  height: '100%',
                  width: `${Math.min(progress, 100)}%`,
                  borderRadius: '3px',
                  background: 'var(--accent, #c8553d)',
                  transition: 'width 0.15s ease',
                }}
              />
            </div>
          </div>
        )}

        {/* Submission rule & deadline note */}
        <div style={{ marginTop: '20px', padding: '10px 14px', background: 'rgba(0,0,0,0.02)', borderRadius: '8px', border: '1px solid var(--tint)' }}>
          <p style={{ margin: 0, fontSize: '12px', color: '#6a594d', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>ℹ️</span>
            <span>Submissions are strictly limited to <strong>one upload per team</strong>.</span>
          </p>
          {deadlineText && (
            <p style={{ margin: '4px 0 0 20px', fontSize: '11px', color: '#8a7a6e' }}>
              Deadline: {deadlineText}
            </p>
          )}
        </div>

        {/* Submit button */}
        <div style={{ marginTop: '20px' }}>
          <button
            type="submit"
            className="btn-dark"
            disabled={!canSubmit}
            style={{
              width: '100%',
              opacity: canSubmit ? 1 : 0.5,
              cursor: canSubmit ? 'pointer' : 'not-allowed',
            }}
          >
            {status === 'uploading' ? 'Uploading…' : 'Submit Presentation'}
          </button>
        </div>

        {/* Retry hint on error */}
        {status === 'error' && (
          <p style={{ fontSize: '12px', color: '#8a7a6e', textAlign: 'center', marginTop: '12px' }}>
            Fix any issues above and try again.
          </p>
        )}
      </form>
    </div>
  );
}
