import { NextResponse } from 'next/server';
import { listSubmissionTeams } from '@/lib/submissions-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  try {
    const result = await listSubmissionTeams();
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json(result.data, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      },
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Failed to fetch registered teams.';
    console.error('[API /submissions/teams] Error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
