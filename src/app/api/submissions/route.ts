import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json(
    {
      error:
        'Direct upload to storage is required. Request an upload URL from /api/submissions/upload-url and finalize via /api/submissions/finalize.',
    },
    { status: 400 }
  );
}
