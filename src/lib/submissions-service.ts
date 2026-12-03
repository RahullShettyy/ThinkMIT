import crypto from 'crypto';
import { getContent, type SiteContent } from '@/lib/content';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import {
  ALLOWED_STORED_MIME_TYPES,
  MAX_FILE_SIZE_BYTES,
  deleteFilebaseObject,
  generateSubmissionPresignedUploadUrl,
  getFilebaseBucket,
  headFilebaseObject,
  validateFileMetadata,
  type FilebaseObjectHead,
} from '@/lib/filebase-server';

export const REG_CODE_PATTERN = /^TMIT-\d{3,}$/;
export const PRESIGNED_URL_TTL_SECONDS = 300; // 5 minutes
export const UPLOAD_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes

export function normalizeRegCode(raw: string): string {
  let normalized = raw.trim().toUpperCase().replace(/\s+/g, '-').replace(/-+/g, '-');
  if (/^[A-Za-z]+\d{3,}$/.test(normalized) && !normalized.includes('-')) {
    const match = normalized.match(/^([A-Za-z]+)(\d+)$/);
    if (match) normalized = `${match[1]}-${match[2]}`;
  }
  return normalized;
}

export interface UploadAuthorizationPayload {
  v: 1;
  jti: string;
  regCode: string;
  bucket: string;
  objectKey: string;
  filename: string;
  expectedSize: number;
  expectedContentType: string;
  iat: number;
  exp: number;
}

export function getUploadSigningSecret(): string {
  const secret =
    process.env.SUBMISSION_UPLOAD_SECRET?.trim() ||
    process.env.FILEBASE_SECRET_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!secret) {
    throw new Error('Server upload signing secret is not configured');
  }
  return secret;
}

export function signUploadAuthorization(
  payload: UploadAuthorizationPayload,
  secret = getUploadSigningSecret()
): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`thinkmit-submission-upload-v1:${payloadB64}`)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyUploadAuthorization(
  token: string,
  secret = getUploadSigningSecret()
): { valid: true; payload: UploadAuthorizationPayload } | { valid: false; error: string } {
  if (!token || typeof token !== 'string') {
    return { valid: false, error: 'Missing upload authorization token.' };
  }

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, error: 'Invalid upload authorization token.' };
  }

  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`thinkmit-submission-upload-v1:${payloadB64}`)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, error: 'Invalid upload authorization signature.' };
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as UploadAuthorizationPayload;
    if (
      parsed?.v !== 1 ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.regCode !== 'string' ||
      typeof parsed.bucket !== 'string' ||
      typeof parsed.objectKey !== 'string' ||
      typeof parsed.filename !== 'string' ||
      typeof parsed.expectedSize !== 'number' ||
      typeof parsed.expectedContentType !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return { valid: false, error: 'Malformed upload authorization payload.' };
    }

    if (!parsed.objectKey.startsWith(`submissions/${parsed.regCode}/`)) {
      return { valid: false, error: 'Upload authorization object key mismatch.' };
    }

    return { valid: true, payload: parsed };
  } catch {
    return { valid: false, error: 'Malformed upload authorization token.' };
  }
}

export interface SubmissionDbTeam {
  id: string;
  reg_code: string;
}

export interface SubmissionTeamOption {
  reg_code: string;
  team_name: string;
}

export interface SubmissionDbRecord {
  reg_code: string;
  filebase_key: string;
  filename: string;
  file_size_bytes: number;
  content_type: string;
}

export interface SubmissionStore {
  listTeams?(): Promise<{ data: SubmissionTeamOption[] | null; error: string | null }>;
  findTeamByRegCode(regCode: string): Promise<{ data: SubmissionDbTeam | null; error: string | null }>;
  findSubmissionByRegCode(
    regCode: string
  ): Promise<{ data: { id: string; filebase_key: string } | null; error: string | null }>;
  findSubmissionByObjectKey(
    objectKey: string
  ): Promise<{ data: { id: string } | null; error: string | null }>;
  insertSubmission(
    record: SubmissionDbRecord
  ): Promise<{ error: { message: string; code?: string } | null }>;
}

export interface SubmissionStorageAdapter {
  getBucket(): string;
  createPresignedUpload(params: {
    regCode: string;
    filename: string;
    contentType: string;
    size: number;
    expiresIn: number;
  }): Promise<{
    uploadUrl: string;
    bucket: string;
    objectKey: string;
    filename: string;
    size: number;
    contentType: string;
    expiresIn: number;
  }>;
  headObject(bucket: string, objectKey: string): Promise<FilebaseObjectHead | null>;
  deleteObject(bucket: string, objectKey: string): Promise<void>;
}

export interface SubmissionsConfig {
  isOpen?: boolean;
  deadline?: string | null;
  deadlineLabel?: string;
  closedMessage?: string;
}

export interface SubmissionServiceDeps {
  getContent?: () => Promise<{ submissions?: SubmissionsConfig }>;
  store?: SubmissionStore | null;
  storage?: SubmissionStorageAdapter;
  signingSecret?: string;
  now?: () => number;
}

export type ServiceResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string };

export function createSupabaseSubmissionStore(): SubmissionStore | null {
  const supabase = getSupabaseServerClient();
  if (!supabase) return null;

  return {
    async listTeams() {
      const { data, error } = await supabase
        .from('teams')
        .select('reg_code, team_name')
        .order('reg_code', { ascending: true });

      if (error) {
        return { data: null, error: error.message };
      }
      return { data: (data || []) as SubmissionTeamOption[], error: null };
    },

    async findTeamByRegCode(regCode: string) {
      const { data, error } = await supabase
        .from('teams')
        .select('id, reg_code')
        .eq('reg_code', regCode)
        .maybeSingle();

      if (error) {
        return { data: null, error: error.message };
      }
      return { data: data as SubmissionDbTeam | null, error: null };
    },

    async findSubmissionByRegCode(regCode: string) {
      const { data, error } = await supabase
        .from('submissions')
        .select('id, filebase_key')
        .eq('reg_code', regCode)
        .maybeSingle();

      if (error) {
        return { data: null, error: error.message };
      }
      return { data: data as { id: string; filebase_key: string } | null, error: null };
    },

    async findSubmissionByObjectKey(objectKey: string) {
      const { data, error } = await supabase
        .from('submissions')
        .select('id')
        .eq('filebase_key', objectKey)
        .maybeSingle();

      if (error) {
        return { data: null, error: error.message };
      }
      return { data: data as { id: string } | null, error: null };
    },

    async insertSubmission(record: SubmissionDbRecord) {
      const { error } = await supabase.from('submissions').insert(record);
      if (error) {
        return { error: { message: error.message, code: error.code } };
      }
      return { error: null };
    },
  };
}

export const defaultFilebaseStorageAdapter: SubmissionStorageAdapter = {
  getBucket: () => getFilebaseBucket(),
  createPresignedUpload: (params) => generateSubmissionPresignedUploadUrl(params),
  headObject: (bucket, objectKey) => headFilebaseObject(objectKey, bucket),
  deleteObject: (bucket, objectKey) => deleteFilebaseObject(objectKey, bucket),
};

function checkSubmissionsWindow(
  subsConfig: SubmissionsConfig | undefined,
  nowMs: number
): string | null {
  const isManuallyClosed = subsConfig?.isOpen === false;
  const deadlineTime = subsConfig?.deadline ? new Date(subsConfig.deadline).getTime() : NaN;
  const isPastDeadline = Boolean(subsConfig?.deadline && !Number.isNaN(deadlineTime) && nowMs > deadlineTime);

  if (isManuallyClosed || isPastDeadline) {
    return (
      subsConfig?.closedMessage ||
      'PPT submissions are currently closed. Thank you for your interest.'
    );
  }
  return null;
}

export interface RequestUploadUrlInput {
  reg_code?: unknown;
  filename?: unknown;
  contentType?: unknown;
  size?: unknown;
}

export interface RequestUploadUrlResponse {
  uploadUrl: string;
  uploadToken: string;
  objectKey: string;
  filename: string;
  contentType: string;
  size: number;
  expiresIn: number;
  reg_code: string;
}

export async function requestSubmissionUploadUrl(
  input: RequestUploadUrlInput,
  deps: SubmissionServiceDeps = {}
): Promise<ServiceResult<RequestUploadUrlResponse>> {
  const nowFn = deps.now || Date.now;
  const nowMs = nowFn();

  if (!input.reg_code || typeof input.reg_code !== 'string' || !input.reg_code.trim()) {
    return { ok: false, status: 400, error: 'Missing required field: reg_code' };
  }

  const regCode = normalizeRegCode(input.reg_code);
  if (!REG_CODE_PATTERN.test(regCode)) {
    return {
      ok: false,
      status: 400,
      error: 'Invalid reg_code format. Expected format: TMIT-XXX (e.g. TMIT-001 or TMIT 001)',
    };
  }

  if (!input.filename || typeof input.filename !== 'string' || !input.filename.trim()) {
    return { ok: false, status: 400, error: 'Missing or invalid filename.' };
  }

  if (typeof input.size !== 'number' || !Number.isFinite(input.size) || input.size <= 0) {
    return { ok: false, status: 400, error: 'Invalid file size.' };
  }

  if (input.size > MAX_FILE_SIZE_BYTES) {
    return {
      ok: false,
      status: 400,
      error: `File is too large (${(input.size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed size is 25 MB.`,
    };
  }

  const contentTypeStr =
    typeof input.contentType === 'string' && input.contentType.trim()
      ? input.contentType
      : 'application/octet-stream';

  const validation = validateFileMetadata(input.filename, contentTypeStr, input.size);
  if (!validation.valid) {
    return { ok: false, status: 400, error: validation.error || 'Invalid file metadata.' };
  }

  const loadContent = deps.getContent || getContent;
  const content = await loadContent();
  const closedError = checkSubmissionsWindow(content.submissions, nowMs);
  if (closedError) {
    return { ok: false, status: 403, error: closedError };
  }

  const store = deps.store === undefined ? createSupabaseSubmissionStore() : deps.store;
  if (!store) {
    return { ok: false, status: 500, error: 'Database unavailable' };
  }

  const { data: team, error: teamError } = await store.findTeamByRegCode(regCode);
  if (teamError) {
    return { ok: false, status: 500, error: 'Failed to verify registration code.' };
  }
  if (!team) {
    return {
      ok: false,
      status: 404,
      error: 'Registration code not found. Please check your reg_code (e.g. TMIT-001) and try again.',
    };
  }

  const { data: existingSubmission, error: existingError } = await store.findSubmissionByRegCode(regCode);
  if (existingError) {
    return { ok: false, status: 500, error: 'Failed to verify existing submissions.' };
  }
  if (existingSubmission) {
    return {
      ok: false,
      status: 409,
      error: `A presentation has already been submitted for team ${regCode}. Submissions are limited to one per team.`,
    };
  }

  const storage = deps.storage || defaultFilebaseStorageAdapter;
  const presign = await storage.createPresignedUpload({
    regCode,
    filename: input.filename,
    contentType: contentTypeStr,
    size: input.size,
    expiresIn: PRESIGNED_URL_TTL_SECONDS,
  });

  const secret = deps.signingSecret || getUploadSigningSecret();
  const uploadToken = signUploadAuthorization(
    {
      v: 1,
      jti: crypto.randomUUID(),
      regCode,
      bucket: presign.bucket,
      objectKey: presign.objectKey,
      filename: presign.filename,
      expectedSize: input.size,
      expectedContentType: presign.contentType,
      iat: nowMs,
      exp: nowMs + UPLOAD_TOKEN_TTL_MS,
    },
    secret
  );

  return {
    ok: true,
    status: 200,
    data: {
      uploadUrl: presign.uploadUrl,
      uploadToken,
      objectKey: presign.objectKey,
      filename: presign.filename,
      contentType: presign.contentType,
      size: input.size,
      expiresIn: presign.expiresIn,
      reg_code: regCode,
    },
  };
}

export interface FinalizeSubmissionInput {
  uploadToken?: unknown;
  reg_code?: unknown;
  objectKey?: unknown;
}

export interface FinalizeSubmissionResponse {
  success: true;
  reg_code: string;
  filename: string;
  file_size_bytes: number;
  content_type: string;
}

export async function finalizeSubmission(
  input: FinalizeSubmissionInput,
  deps: SubmissionServiceDeps = {}
): Promise<ServiceResult<FinalizeSubmissionResponse>> {
  const nowFn = deps.now || Date.now;
  const nowMs = nowFn();

  if (!input.uploadToken || typeof input.uploadToken !== 'string') {
    return { ok: false, status: 400, error: 'Missing required field: uploadToken' };
  }

  const secret = deps.signingSecret || getUploadSigningSecret();
  const verified = verifyUploadAuthorization(input.uploadToken, secret);
  if (!verified.valid) {
    return { ok: false, status: 403, error: verified.error };
  }

  const payload = verified.payload;

  // If client supplied reg_code or objectKey, ensure they match the signed token
  if (input.reg_code !== undefined) {
    if (typeof input.reg_code !== 'string' || normalizeRegCode(input.reg_code) !== payload.regCode) {
      return { ok: false, status: 400, error: 'Registration code does not match upload authorization.' };
    }
  }
  if (input.objectKey !== undefined) {
    if (typeof input.objectKey !== 'string' || input.objectKey !== payload.objectKey) {
      return { ok: false, status: 400, error: 'Object key does not match upload authorization.' };
    }
  }

  const storage = deps.storage || defaultFilebaseStorageAdapter;
  const expectedBucket = storage.getBucket();
  if (payload.bucket !== expectedBucket || !payload.objectKey.startsWith(`submissions/${payload.regCode}/`)) {
    return { ok: false, status: 403, error: 'Upload authorization bucket or key is invalid.' };
  }

  const store = deps.store === undefined ? createSupabaseSubmissionStore() : deps.store;

  const safeCleanupOrphan = async (reason: string) => {
    if (!store) return; // Cannot verify ownership safely without DB
    try {
      const { data: referencedRow, error: checkErr } = await store.findSubmissionByObjectKey(payload.objectKey);
      if (checkErr) {
        console.warn(`[Submission Cleanup] Skipping cleanup (${reason}) because DB ownership check failed:`, checkErr);
        return;
      }
      if (referencedRow) {
        console.info(`[Submission Cleanup] Skipping cleanup (${reason}) because ${payload.objectKey} is already linked in DB.`);
        return;
      }
      await storage.deleteObject(payload.bucket, payload.objectKey);
      console.log(`[Submission Cleanup] Removed orphaned object ${payload.bucket}/${payload.objectKey} (${reason})`);
    } catch (cleanupErr) {
      console.warn(`[Submission Cleanup] Failed to remove ${payload.objectKey} (${reason}):`, cleanupErr);
    }
  };

  if (nowMs > payload.exp) {
    await safeCleanupOrphan('expired_upload_token');
    return {
      ok: false,
      status: 400,
      error: 'Upload authorization expired. Please upload your file again.',
    };
  }

  const loadContent = deps.getContent || getContent;
  const content = await loadContent();
  const closedError = checkSubmissionsWindow(content.submissions, nowMs);
  if (closedError) {
    await safeCleanupOrphan('submissions_closed');
    return { ok: false, status: 403, error: closedError };
  }

  if (!store) {
    return { ok: false, status: 500, error: 'Database unavailable' };
  }

  // Verify team exists
  const { data: team, error: teamError } = await store.findTeamByRegCode(payload.regCode);
  if (teamError) {
    await safeCleanupOrphan('team_lookup_error');
    return { ok: false, status: 500, error: 'Failed to verify registration code.' };
  }
  if (!team) {
    await safeCleanupOrphan('team_not_found');
    return {
      ok: false,
      status: 404,
      error: 'Registration code not found. Please check your reg_code (e.g. TMIT-001) and try again.',
    };
  }

  // Check if a submission already exists before inspecting/inserting
  const { data: existingSubmission, error: existingError } = await store.findSubmissionByRegCode(payload.regCode);
  if (existingError) {
    await safeCleanupOrphan('existing_check_error');
    return { ok: false, status: 500, error: 'Failed to verify existing submissions.' };
  }
  if (existingSubmission) {
    if (existingSubmission.filebase_key !== payload.objectKey) {
      await safeCleanupOrphan('duplicate_team_submission');
    }
    return {
      ok: false,
      status: 409,
      error: `A presentation has already been submitted for team ${payload.regCode}. Submissions are limited to one per team.`,
    };
  }

  // Inspect actual stored object in Filebase (never trust client-supplied size/type)
  let head: FilebaseObjectHead | null;
  try {
    head = await storage.headObject(payload.bucket, payload.objectKey);
  } catch (err) {
    console.error('[Submission Finalize] HeadObject failed:', err);
    return { ok: false, status: 502, error: 'Failed to verify uploaded file in storage. Please try again.' };
  }

  if (!head) {
    return {
      ok: false,
      status: 400,
      error: 'Uploaded file was not found in storage. Please upload your file again.',
    };
  }

  const actualSize = head.size;
  if (
    actualSize === null ||
    !Number.isFinite(actualSize) ||
    actualSize <= 0 ||
    actualSize > MAX_FILE_SIZE_BYTES
  ) {
    await safeCleanupOrphan('invalid_or_oversized_stored_object');
    return {
      ok: false,
      status: 400,
      error: 'Uploaded file is invalid or exceeds the 25 MB limit.',
    };
  }

  if (actualSize !== payload.expectedSize) {
    await safeCleanupOrphan('stored_size_mismatch');
    return {
      ok: false,
      status: 400,
      error: 'Uploaded file size does not match the authorized upload.',
    };
  }

  const actualContentType = (head.contentType || '').toLowerCase().split(';')[0].trim();
  if (
    !actualContentType ||
    !ALLOWED_STORED_MIME_TYPES.includes(actualContentType) ||
    actualContentType !== payload.expectedContentType
  ) {
    await safeCleanupOrphan('stored_content_type_mismatch');
    return {
      ok: false,
      status: 400,
      error: 'Uploaded file type is invalid or does not match the authorized file type.',
    };
  }

  // Insert submission row in Supabase (unique constraint on reg_code guards concurrent races)
  const { error: insertError } = await store.insertSubmission({
    reg_code: payload.regCode,
    filebase_key: payload.objectKey,
    filename: payload.filename,
    file_size_bytes: actualSize,
    content_type: actualContentType,
  });

  if (insertError) {
    console.error('[Submission Finalize] DB insert error:', insertError.message);
    await safeCleanupOrphan('db_insert_error');

    const isUniqueViolation =
      insertError.code === '23505' ||
      /duplicate key|unique constraint|submissions_reg_code_key/i.test(insertError.message);

    if (isUniqueViolation) {
      return {
        ok: false,
        status: 409,
        error: `A presentation has already been submitted for team ${payload.regCode}. Submissions are limited to one per team.`,
      };
    }

    return {
      ok: false,
      status: 500,
      error: 'Failed to record submission. Please try again.',
    };
  }

  return {
    ok: true,
    status: 201,
    data: {
      success: true,
      reg_code: payload.regCode,
      filename: payload.filename,
      file_size_bytes: actualSize,
      content_type: actualContentType,
    },
  };
}

function compareRegCodes(a: string, b: string): number {
  const numA = a.match(/-(\d+)$/);
  const numB = b.match(/-(\d+)$/);
  if (numA && numB) {
    const diff = Number(numA[1]) - Number(numB[1]);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

export async function listSubmissionTeams(
  deps: SubmissionServiceDeps = {}
): Promise<ServiceResult<{ teams: SubmissionTeamOption[] }>> {
  const store = deps.store === undefined ? createSupabaseSubmissionStore() : deps.store;
  if (!store || !store.listTeams) {
    return { ok: false, status: 500, error: 'Database unavailable' };
  }

  const { data, error } = await store.listTeams();
  if (error) {
    return { ok: false, status: 500, error: 'Failed to load registered teams.' };
  }

  const teams = (data || [])
    .filter((t) => Boolean(t?.reg_code && t?.team_name))
    .map((t) => ({
      reg_code: normalizeRegCode(String(t.reg_code)),
      team_name: String(t.team_name).trim(),
    }))
    .sort((a, b) => compareRegCodes(a.reg_code, b.reg_code));

  return {
    ok: true,
    status: 200,
    data: { teams },
  };
}
