import assert from 'node:assert/strict';
import { S3Client } from '@aws-sdk/client-s3';
import { NextRequest } from 'next/server';
import {
  MAX_FILE_SIZE_BYTES,
  generateSubmissionPresignedUploadUrl,
  type FilebaseObjectHead,
} from '@/lib/filebase-server';
import {
  finalizeSubmission,
  listSubmissionTeams,
  requestSubmissionUploadUrl,
  type SubmissionDbRecord,
  type SubmissionServiceDeps,
  type SubmissionStorageAdapter,
  type SubmissionStore,
} from '@/lib/submissions-service';
import { POST as legacySubmissionsPost } from '@/app/api/submissions/route';
import { POST as uploadUrlPost } from '@/app/api/submissions/upload-url/route';
import { POST as finalizePost } from '@/app/api/submissions/finalize/route';

const TEST_BUCKET = 'thinkmit-upload';
const TEST_SECRET = 'test-signing-secret-do-not-use-in-prod-123456';

interface StoredObject {
  size: number;
  contentType: string;
}

function createFakeEnvironment(options?: {
  open?: boolean;
  deadline?: string | null;
  forceInsertError?: { message: string; code?: string } | null;
  forceObjectLookupError?: string | null;
}) {
  const teams = new Map<string, { id: string; reg_code: string; team_name: string }>([
    ['TMIT-001', { id: 'team-uuid-1', reg_code: 'TMIT-001', team_name: 'Superman' }],
    ['TMIT-002', { id: 'team-uuid-2', reg_code: 'TMIT-002', team_name: 'Campus Builders' }],
  ]);

  const submissionsByRegCode = new Map<string, SubmissionDbRecord & { id: string }>();
  const submissionsByKey = new Map<string, SubmissionDbRecord & { id: string }>();
  const s3Objects = new Map<string, StoredObject>();
  const deletedKeys: string[] = [];

  let insertCount = 0;
  let submissionsOpen = options?.open ?? true;
  let deadline = options?.deadline ?? null;
  let forceInsertError = options?.forceInsertError ?? null;
  let forceObjectLookupError = options?.forceObjectLookupError ?? null;

  const dummyS3 = new S3Client({
    endpoint: 'https://s3.filebase.io',
    region: 'us-east-1',
    credentials: {
      accessKeyId: 'TEST_ACCESS_KEY',
      secretAccessKey: 'TEST_SECRET_KEY_VALUE',
    },
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

  const store: SubmissionStore = {
    async listTeams() {
      return {
        data: Array.from(teams.values()).map((t) => ({
          reg_code: t.reg_code,
          team_name: t.team_name,
        })),
        error: null,
      };
    },
    async findTeamByRegCode(regCode) {
      return { data: teams.get(regCode) || null, error: null };
    },
    async findSubmissionByRegCode(regCode) {
      const row = submissionsByRegCode.get(regCode);
      return {
        data: row ? { id: row.id, filebase_key: row.filebase_key } : null,
        error: null,
      };
    },
    async findSubmissionByObjectKey(objectKey) {
      if (forceObjectLookupError) {
        return { data: null, error: forceObjectLookupError };
      }
      const row = submissionsByKey.get(objectKey);
      return { data: row ? { id: row.id } : null, error: null };
    },
    async insertSubmission(record) {
      if (forceInsertError) {
        return { error: forceInsertError };
      }
      // Simulate Postgres unique(reg_code) constraint even under concurrent async yields
      if (submissionsByRegCode.has(record.reg_code)) {
        return {
          error: {
            code: '23505',
            message: 'duplicate key value violates unique constraint "submissions_reg_code_key"',
          },
        };
      }
      insertCount += 1;
      const saved = { ...record, id: `sub-${insertCount}` };
      submissionsByRegCode.set(record.reg_code, saved);
      submissionsByKey.set(record.filebase_key, saved);
      return { error: null };
    },
  };

  const storage: SubmissionStorageAdapter = {
    getBucket: () => TEST_BUCKET,
    async createPresignedUpload(params) {
      return generateSubmissionPresignedUploadUrl({
        ...params,
        bucket: TEST_BUCKET,
        s3Client: dummyS3,
      });
    },
    async headObject(_bucket, objectKey): Promise<FilebaseObjectHead | null> {
      const obj = s3Objects.get(objectKey);
      if (!obj) return null;
      return {
        size: obj.size,
        contentType: obj.contentType,
        eTag: '"etag-mock"',
      };
    },
    async deleteObject(_bucket, objectKey) {
      deletedKeys.push(objectKey);
      s3Objects.delete(objectKey);
    },
  };

  const deps: SubmissionServiceDeps = {
    getContent: async () => ({
      submissions: {
        isOpen: submissionsOpen,
        deadline,
        deadlineLabel: '',
        closedMessage: 'PPT submissions are currently closed.',
      },
    }),
    store,
    storage,
    signingSecret: TEST_SECRET,
  };

  return {
    deps,
    teams,
    s3Objects,
    deletedKeys,
    submissionsByRegCode,
    submissionsByKey,
    setOpen(open: boolean) {
      submissionsOpen = open;
    },
    setDeadline(d: string | null) {
      deadline = d;
    },
    setForceInsertError(err: { message: string; code?: string } | null) {
      forceInsertError = err;
    },
    setForceObjectLookupError(err: string | null) {
      forceObjectLookupError = err;
    },
  };
}

async function runTests() {
  console.log('Running direct-upload submissions tests...\n');

  // 1. Successful upload & finalization of large (20 MiB) file + reg_code normalization
  {
    const env = createFakeEnvironment();
    const twentyMiB = 20 * 1024 * 1024;
    const presignRes = await requestSubmissionUploadUrl(
      {
        reg_code: ' tmit 001 ',
        filename: '../weird path/Final Pitch Deck!!.pptx',
        contentType: 'application/octet-stream', // Browser fallback MIME
        size: twentyMiB,
      },
      env.deps
    );

    assert.equal(presignRes.ok, true, 'Expected 20 MiB presign to succeed');
    if (!presignRes.ok) throw new Error('unreachable');

    assert.equal(presignRes.status, 200);
    assert.equal(presignRes.data.reg_code, 'TMIT-001');
    assert.equal(presignRes.data.filename, 'Final-Pitch-Deck.pptx');
    assert.equal(
      presignRes.data.contentType,
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
    assert.match(presignRes.data.objectKey, /^submissions\/TMIT-001\/\d+-[a-f0-9]+-Final-Pitch-Deck\.pptx$/);
    assert.ok(!presignRes.data.uploadUrl.includes('TEST_SECRET_KEY_VALUE'), 'Secret must never leak in URL');

    const parsedUrl = new URL(presignRes.data.uploadUrl);
    assert.equal(parsedUrl.origin, 'https://s3.filebase.io');
    assert.equal(parsedUrl.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(parsedUrl.searchParams.get('X-Amz-SignedHeaders'), 'content-type;host');

    // Simulate direct browser PUT to Filebase
    env.s3Objects.set(presignRes.data.objectKey, {
      size: twentyMiB,
      contentType: presignRes.data.contentType,
    });

    const finalizeRes = await finalizeSubmission(
      {
        uploadToken: presignRes.data.uploadToken,
        reg_code: 'TMIT-001',
        objectKey: presignRes.data.objectKey,
      },
      env.deps
    );

    assert.equal(finalizeRes.ok, true, 'Expected finalize to succeed');
    if (!finalizeRes.ok) throw new Error('unreachable');
    assert.equal(finalizeRes.status, 201);
    assert.equal(finalizeRes.data.reg_code, 'TMIT-001');
    assert.equal(finalizeRes.data.file_size_bytes, twentyMiB);

    const saved = env.submissionsByRegCode.get('TMIT-001');
    assert.ok(saved, 'Submission row should exist in DB');
    assert.equal(saved.filebase_key, presignRes.data.objectKey);
    assert.equal(saved.filename, 'Final-Pitch-Deck.pptx');
    assert.equal(saved.file_size_bytes, twentyMiB);
    assert.equal(env.deletedKeys.length, 0);
    console.log('✓ 1. Successful 20 MiB direct upload, presign URL, and finalization');
  }

  // 2. Invalid & oversized files rejected at presign AND verified via HeadObject at finalize
  {
    const env = createFakeEnvironment();

    // Exact 25 MiB passes presign
    const exactLimit = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'exact25.pdf',
        contentType: 'application/pdf',
        size: MAX_FILE_SIZE_BYTES,
      },
      env.deps
    );
    assert.equal(exactLimit.ok, true, 'Exact 25 MiB should be allowed');

    // 25 MiB + 1 byte rejected at presign
    const overLimit = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'too-big.pdf',
        contentType: 'application/pdf',
        size: MAX_FILE_SIZE_BYTES + 1,
      },
      env.deps
    );
    assert.equal(overLimit.ok, false);
    assert.equal(overLimit.status, 400);

    // Invalid extension rejected
    const badExt = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'payload.exe',
        contentType: 'application/octet-stream',
        size: 1024,
      },
      env.deps
    );
    assert.equal(badExt.ok, false);
    assert.equal(badExt.status, 400);

    // Invalid MIME rejected
    const badMime = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'deck.pdf',
        contentType: 'text/plain',
        size: 1024,
      },
      env.deps
    );
    assert.equal(badMime.ok, false);
    assert.equal(badMime.status, 400);

    // Zero-byte file rejected
    const zeroSize = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'empty.pdf',
        contentType: 'application/pdf',
        size: 0,
      },
      env.deps
    );
    assert.equal(zeroSize.ok, false);
    assert.equal(zeroSize.status, 400);

    // Unknown team rejected with 404
    const missingTeam = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-999',
        filename: 'deck.pdf',
        contentType: 'application/pdf',
        size: 1024,
      },
      env.deps
    );
    assert.equal(missingTeam.ok, false);
    assert.equal(missingTeam.status, 404);

    // Client lies in presign (declares 1024 bytes), then uploads 26 MiB to Filebase -> caught by HeadObject & cleaned up!
    const spoofedPresign = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'spoof.pdf',
        contentType: 'application/pdf',
        size: 1024,
      },
      env.deps
    );
    assert.equal(spoofedPresign.ok, true);
    if (!spoofedPresign.ok) throw new Error('unreachable');

    env.s3Objects.set(spoofedPresign.data.objectKey, {
      size: 26 * 1024 * 1024,
      contentType: 'application/pdf',
    });

    const finalizeOversized = await finalizeSubmission(
      { uploadToken: spoofedPresign.data.uploadToken },
      env.deps
    );
    assert.equal(finalizeOversized.ok, false);
    assert.equal(finalizeOversized.status, 400);
    assert.equal(env.s3Objects.has(spoofedPresign.data.objectKey), false, 'Oversized object must be cleaned up');
    assert.ok(env.deletedKeys.includes(spoofedPresign.data.objectKey));

    // Wrong stored Content-Type caught by HeadObject & cleaned up!
    const typeSpoofPresign = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'wrongtype.pdf',
        contentType: 'application/pdf',
        size: 2048,
      },
      env.deps
    );
    assert.equal(typeSpoofPresign.ok, true);
    if (!typeSpoofPresign.ok) throw new Error('unreachable');

    env.s3Objects.set(typeSpoofPresign.data.objectKey, {
      size: 2048,
      contentType: 'text/html',
    });

    const finalizeWrongType = await finalizeSubmission(
      { uploadToken: typeSpoofPresign.data.uploadToken },
      env.deps
    );
    assert.equal(finalizeWrongType.ok, false);
    assert.equal(finalizeWrongType.status, 400);
    assert.equal(env.s3Objects.has(typeSpoofPresign.data.objectKey), false, 'Wrong-type object must be cleaned up');

    // Tampered uploadToken rejected with 403 and does not delete anything
    const tampered = await finalizeSubmission(
      { uploadToken: typeSpoofPresign.data.uploadToken.slice(0, -4) + 'XXXX' },
      env.deps
    );
    assert.equal(tampered.ok, false);
    assert.equal(tampered.status, 403);

    // Legacy multipart /api/submissions endpoint returns 400 (no proxy buffering)
    const legacyReq = new NextRequest('http://localhost:3000/api/submissions', { method: 'POST' });
    const legacyRes = await legacySubmissionsPost();
    assert.equal(legacyRes.status, 400);
    void legacyReq;

    console.log('✓ 2. Invalid/oversized files rejected at presign & finalize, and tampered objects cleaned up');
  }

  // 3. Closed submissions (manually closed & past deadline, including closing mid-upload)
  {
    const env = createFakeEnvironment({ open: false });
    const closedPresign = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'deck.pptx',
        contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        size: 1024,
      },
      env.deps
    );
    assert.equal(closedPresign.ok, false);
    assert.equal(closedPresign.status, 403);

    // Past deadline
    const pastEnv = createFakeEnvironment({
      open: true,
      deadline: new Date(Date.now() - 60_000).toISOString(),
    });
    const pastPresign = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'deck.pptx',
        contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        size: 1024,
      },
      pastEnv.deps
    );
    assert.equal(pastPresign.ok, false);
    assert.equal(pastPresign.status, 403);

    // Closes after presign/PUT before finalize -> rejected with 403 and orphan cleaned up
    const midEnv = createFakeEnvironment({ open: true });
    const openPresign = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'deck.pptx',
        contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        size: 4096,
      },
      midEnv.deps
    );
    assert.equal(openPresign.ok, true);
    if (!openPresign.ok) throw new Error('unreachable');

    midEnv.s3Objects.set(openPresign.data.objectKey, {
      size: 4096,
      contentType: openPresign.data.contentType,
    });
    midEnv.setOpen(false);

    const finalizeWhileClosed = await finalizeSubmission(
      { uploadToken: openPresign.data.uploadToken },
      midEnv.deps
    );
    assert.equal(finalizeWhileClosed.ok, false);
    assert.equal(finalizeWhileClosed.status, 403);
    assert.equal(midEnv.s3Objects.has(openPresign.data.objectKey), false, 'Closed-window orphan must be deleted');
    console.log('✓ 3. Closed submissions & past deadline rejected and orphaned objects cleaned up');
  }

  // 4. Duplicate & concurrent submissions preserve 1-per-team rule and do not delete winner object
  {
    const env = createFakeEnvironment();

    // Two concurrent presign requests before any DB row exists
    const [p1, p2] = await Promise.all([
      requestSubmissionUploadUrl(
        {
          reg_code: 'TMIT-001',
          filename: 'deck.pptx',
          contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          size: 5000,
        },
        env.deps
      ),
      requestSubmissionUploadUrl(
        {
          reg_code: 'TMIT-001',
          filename: 'deck.pptx',
          contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          size: 6000,
        },
        env.deps
      ),
    ]);

    assert.equal(p1.ok, true);
    assert.equal(p2.ok, true);
    if (!p1.ok || !p2.ok) throw new Error('unreachable');
    assert.notEqual(p1.data.objectKey, p2.data.objectKey, 'Concurrent presigns must get unique keys');

    env.s3Objects.set(p1.data.objectKey, { size: 5000, contentType: p1.data.contentType });
    env.s3Objects.set(p2.data.objectKey, { size: 6000, contentType: p2.data.contentType });

    // Simulate concurrent finalizations (racing past initial SELECT, resolved by unique(reg_code) at insert)
    const [f1, f2] = await Promise.all([
      finalizeSubmission({ uploadToken: p1.data.uploadToken }, env.deps),
      finalizeSubmission({ uploadToken: p2.data.uploadToken }, env.deps),
    ]);

    const successes = [f1, f2].filter((r) => r.ok);
    const conflicts = [f1, f2].filter((r) => !r.ok);
    assert.equal(successes.length, 1, 'Exactly one concurrent submission must succeed');
    assert.equal(conflicts.length, 1, 'Exactly one concurrent submission must get 409');
    assert.equal(conflicts[0].status, 409);

    const winnerKey = env.submissionsByRegCode.get('TMIT-001')?.filebase_key;
    assert.ok(winnerKey);
    assert.equal(env.s3Objects.has(winnerKey), true, 'Winner S3 object must remain in Filebase');

    const loserKey = winnerKey === p1.data.objectKey ? p2.data.objectKey : p1.data.objectKey;
    assert.equal(env.s3Objects.has(loserKey), false, 'Loser orphan S3 object must be deleted');

    // Retrying finalize with the WINNER's token must return 409 and MUST NOT delete winner's Filebase object!
    const winnerToken = winnerKey === p1.data.objectKey ? p1.data.uploadToken : p2.data.uploadToken;
    const replayWinner = await finalizeSubmission({ uploadToken: winnerToken }, env.deps);
    assert.equal(replayWinner.ok, false);
    assert.equal(replayWinner.status, 409);
    assert.equal(env.s3Objects.has(winnerKey), true, 'Replaying winner token must NOT delete winner object');

    // Subsequent presign request for TMIT-001 must fail immediately with 409
    const duplicatePresign = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-001',
        filename: 'another.pptx',
        contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        size: 1024,
      },
      env.deps
    );
    assert.equal(duplicatePresign.ok, false);
    assert.equal(duplicatePresign.status, 409);

    console.log('✓ 4. Concurrent & duplicate submissions enforce one-per-team and preserve winner object');
  }

  // 5. Cleanup when finalization DB insert fails (and skipping cleanup when ownership check is unsafe)
  {
    const env = createFakeEnvironment();
    const presign = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-002',
        filename: 'pitch.pdf',
        contentType: 'application/pdf',
        size: 8192,
      },
      env.deps
    );
    assert.equal(presign.ok, true);
    if (!presign.ok) throw new Error('unreachable');

    env.s3Objects.set(presign.data.objectKey, { size: 8192, contentType: 'application/pdf' });
    env.setForceInsertError({ message: 'connection reset by peer' });

    const failedFinalize = await finalizeSubmission({ uploadToken: presign.data.uploadToken }, env.deps);
    assert.equal(failedFinalize.ok, false);
    assert.equal(failedFinalize.status, 500);
    assert.equal(env.s3Objects.has(presign.data.objectKey), false, 'Orphaned object deleted after DB insert failure');

    // Safety check: if DB ownership lookup fails during cleanup, skip deletion rather than risking live object
    const unsafeEnv = createFakeEnvironment();
    const pUnsafe = await requestSubmissionUploadUrl(
      {
        reg_code: 'TMIT-002',
        filename: 'pitch2.pdf',
        contentType: 'application/pdf',
        size: 4096,
      },
      unsafeEnv.deps
    );
    assert.equal(pUnsafe.ok, true);
    if (!pUnsafe.ok) throw new Error('unreachable');

    unsafeEnv.s3Objects.set(pUnsafe.data.objectKey, { size: 4096, contentType: 'application/pdf' });
    unsafeEnv.setForceInsertError({ message: 'timeout' });
    unsafeEnv.setForceObjectLookupError('database unreachable');

    const unsafeFail = await finalizeSubmission({ uploadToken: pUnsafe.data.uploadToken }, unsafeEnv.deps);
    assert.equal(unsafeFail.ok, false);
    assert.equal(unsafeFail.status, 500);
    assert.equal(
      unsafeEnv.s3Objects.has(pUnsafe.data.objectKey),
      true,
      'Must skip cleanup when ownership check errors'
    );

    console.log('✓ 5. Orphan cleanup runs on finalization failure and skips when DB ownership is uncertain');
  }

  // 6. Route handlers reject malformed JSON / missing fields cleanly
  {
    const badPresignReq = new NextRequest('http://localhost:3000/api/submissions/upload-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
      body: '{bad-json',
    });
    const badPresignRes = await uploadUrlPost(badPresignReq);
    assert.equal(badPresignRes.status, 400);

    const missingCodeReq = new NextRequest('http://localhost:3000/api/submissions/upload-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.2' },
      body: JSON.stringify({ filename: 'deck.pdf', size: 1024 }),
    });
    const missingCodeRes = await uploadUrlPost(missingCodeReq);
    assert.equal(missingCodeRes.status, 400);

    const badFinalizeReq = new NextRequest('http://localhost:3000/api/submissions/finalize', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.3' },
      body: JSON.stringify({ reg_code: 'TMIT-001' }),
    });
    const badFinalizeRes = await finalizePost(badFinalizeReq);
    assert.equal(badFinalizeRes.status, 400);

    console.log('✓ 6. API route handlers validate JSON payloads cleanly');
  }

  // 7. Team dropdown list reflects added/altered/deleted teams and sorts numerically
  {
    const env = createFakeEnvironment();
    env.teams.set('TMIT-1000', { id: 'team-1000', reg_code: 'TMIT-1000', team_name: 'Millennium' });
    env.teams.set('TMIT-010', { id: 'team-10', reg_code: 'TMIT-010', team_name: 'Deca' });

    const initialList = await listSubmissionTeams(env.deps);
    assert.equal(initialList.ok, true);
    if (!initialList.ok) throw new Error('unreachable');
    assert.deepEqual(
      initialList.data.teams.map((t) => `${t.reg_code} - ${t.team_name}`),
      [
        'TMIT-001 - Superman',
        'TMIT-002 - Campus Builders',
        'TMIT-010 - Deca',
        'TMIT-1000 - Millennium',
      ]
    );

    // Alter team name and delete TMIT-002
    env.teams.set('TMIT-001', { id: 'team-uuid-1', reg_code: 'TMIT-001', team_name: 'Superman Prime' });
    env.teams.delete('TMIT-002');
    env.teams.set('TMIT-003', { id: 'team-3', reg_code: 'TMIT-003', team_name: 'Green Sparks' });

    const updatedList = await listSubmissionTeams(env.deps);
    assert.equal(updatedList.ok, true);
    if (!updatedList.ok) throw new Error('unreachable');
    assert.deepEqual(
      updatedList.data.teams.map((t) => `${t.reg_code} - ${t.team_name}`),
      [
        'TMIT-001 - Superman Prime',
        'TMIT-003 - Green Sparks',
        'TMIT-010 - Deca',
        'TMIT-1000 - Millennium',
      ]
    );
    // Ensure only reg_code and team_name keys are exposed
    for (const item of updatedList.data.teams) {
      assert.deepEqual(Object.keys(item).sort(), ['reg_code', 'team_name']);
    }

    console.log('✓ 7. Team dropdown list reflects added/altered/deleted teams and sorts numerically');
  }

  console.log('\nAll direct-upload submissions tests passed!');
}

runTests().catch((err) => {
  console.error('\nTEST FAILURE:', err);
  process.exit(1);
});
