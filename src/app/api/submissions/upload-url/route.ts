import { NextRequest, NextResponse } from 'next/server';
import { requestSubmissionUploadUrl } from '@/lib/submissions-service';

// In-memory rate limiter: max 15 requests per minute per IP
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const record = rateLimitMap.get(ip);

  if (!record || now > record.resetAt) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + 60 * 1000 });
    return true;
  }

  if (record.count >= 15) {
    return false;
  }

  record.count += 1;
  return true;
}

export async function POST(req: NextRequest) {
  try {
    const ip =
      req.headers.get('x-forwarded-for')?.split(',')[0].trim() || '127.0.0.1';

    if (!checkRateLimit(ip)) {
      return NextResponse.json(
        { error: 'Too many requests. Please wait a minute and try again.' },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Invalid request body. Expected JSON.' },
        { status: 400 }
      );
    }

    const result = await requestSubmissionUploadUrl({
      reg_code: (body as Record<string, unknown>).reg_code,
      filename: (body as Record<string, unknown>).filename,
      contentType: (body as Record<string, unknown>).contentType,
      size: (body as Record<string, unknown>).size,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json(result.data, { status: result.status });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Failed to prepare upload URL.';
    console.error('[API /submissions/upload-url] Error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
