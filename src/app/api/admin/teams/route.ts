import { NextRequest, NextResponse } from 'next/server';
import { requireAdminApi } from '@/lib/auth';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { getContent } from '@/lib/content';
import { buildRegistrationSchema } from '@/lib/schema';

export async function GET(req: NextRequest) {
  const auth = await requireAdminApi(req);
  if (auth.error) return auth.error;

  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ error: 'Database unavailable' }, { status: 500 });
  }

  const { searchParams } = new URL(req.url);
  const q = searchParams.get('q')?.trim().toLowerCase() || '';
  const status = searchParams.get('status') || '';
  const track = searchParams.get('track') || '';
  const programme = searchParams.get('programme') || '';
  const sort = searchParams.get('sort') || 'created_at:desc';
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
  const pageSize = Math.min(100, Math.max(10, parseInt(searchParams.get('pageSize') || '25', 10)));

  try {
    // Query teams joined with members
    let query = supabase
      .from('teams')
      .select('*, members(*)', { count: 'exact' });

    if (status) {
      query = query.eq('status', status);
    }
    if (track) {
      query = query.eq('track_key', track);
    }

    const [sortCol, sortDir] = sort.split(':');
    query = query.order(sortCol || 'created_at', { ascending: sortDir === 'asc' });

    const { data: teams, count, error } = await query;

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // In-memory filtering for deep search across members, programme, phone, usn, etc.
    let filtered = teams || [];

    if (programme) {
      filtered = filtered.filter((t) =>
        t.members?.some((m: { programme?: string }) => m.programme === programme)
      );
    }

    if (q) {
      filtered = filtered.filter((t) => {
        const teamMatch =
          t.team_name?.toLowerCase().includes(q) ||
          t.reg_code?.toLowerCase().includes(q) ||
          t.idea_title?.toLowerCase().includes(q);

        const memberMatch = t.members?.some(
          (m: { name?: string; usn?: string; email?: string; phone?: string }) =>
            m.name?.toLowerCase().includes(q) ||
            m.usn?.toLowerCase().includes(q) ||
            m.email?.toLowerCase().includes(q) ||
            m.phone?.includes(q)
        );

        return teamMatch || memberMatch;
      });
    }

    const totalFiltered = filtered.length;
    const startIndex = (page - 1) * pageSize;
    const paginated = filtered.slice(startIndex, startIndex + pageSize);

    return NextResponse.json({
      teams: paginated,
      total: totalFiltered,
      totalDatabase: count || 0,
      page,
      pageSize,
      totalPages: Math.ceil(totalFiltered / pageSize) || 1,
    });
  } catch (err) {
    console.error('Teams query error:', err);
    return NextResponse.json({ error: 'Failed to query teams' }, { status: 500 });
  }
}

function sanitizeText(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
}

// POST: Add team manually by admin
export async function POST(req: NextRequest) {
  const auth = await requireAdminApi(req);
  if (auth.error) return auth.error;

  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ error: 'Database unavailable' }, { status: 500 });
  }

  try {
    const body = await req.json();
    const content = await getContent();
    const schema = buildRegistrationSchema(content, { allowBlockedTracks: true });

    const parseResult = schema.safeParse(body);
    if (!parseResult.success) {
      const fieldErrors: Record<string, string> = {};
      parseResult.error.errors.forEach((err) => {
        const path = err.path.join('.');
        fieldErrors[path] = err.message;
      });
      const firstError = parseResult.error.errors[0]?.message || 'Validation failed';

      return NextResponse.json(
        {
          error: firstError,
          details: fieldErrors,
        },
        { status: 400 }
      );
    }

    const validData = parseResult.data;
    const sanitizedPayload = {
      team_name: sanitizeText(validData.team_name),
      track_key: validData.track_key,
      idea_title: sanitizeText(validData.idea_title),
      problem: sanitizeText(validData.problem),
      solution: sanitizeText(validData.solution),
      uniqueness: sanitizeText(validData.uniqueness),
      impact: sanitizeText(validData.impact),
      members: validData.members.map((m) => ({
        name: sanitizeText(m.name),
        usn: sanitizeText(m.usn).toUpperCase(),
        email: sanitizeText(m.email).toLowerCase(),
        phone: sanitizeText(m.phone),
        role_key: m.role_key,
        programme: m.programme ? sanitizeText(m.programme) : null,
        year: m.year ? sanitizeText(m.year) : null,
        department: m.department ? sanitizeText(m.department) : null,
      })),
    };

    const submissionKey = `manual_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const prefix = content.registration.regIdPrefix || 'TMIT';

    const { data: regCode, error: rpcError } = await supabase.rpc('register_team', {
      payload: sanitizedPayload,
      p_submission_key: submissionKey,
      p_prefix: prefix,
    });

    if (rpcError) {
      const msg = rpcError.message || '';
      if (msg.includes('teams_name_uq') || msg.toLowerCase().includes('team_name')) {
        return NextResponse.json(
          {
            error: 'This team name is already taken. Please choose another name.',
            field: 'team_name',
          },
          { status: 409 }
        );
      }
      if (msg.includes('members_usn_uq') || msg.toLowerCase().includes('usn')) {
        const usns = sanitizedPayload.members.map((m) => m.usn);
        const { data: existing } = await supabase.from('members').select('usn').in('usn', usns);
        let dupIndex = 0;
        if (existing && existing.length > 0) {
          dupIndex = usns.indexOf(existing[0].usn);
        }
        return NextResponse.json(
          {
            error: 'This USN is already registered with another team.',
            field: `members.${dupIndex >= 0 ? dupIndex : 0}.usn`,
          },
          { status: 409 }
        );
      }
      if (msg.includes('members_email_uq') || msg.toLowerCase().includes('email')) {
        const emails = sanitizedPayload.members.map((m) => m.email);
        const { data: existing } = await supabase.from('members').select('email').in('email', emails);
        let dupIndex = 0;
        if (existing && existing.length > 0) {
          dupIndex = emails.indexOf(existing[0].email);
        }
        return NextResponse.json(
          {
            error: 'This email is already registered with another team.',
            field: `members.${dupIndex >= 0 ? dupIndex : 0}.email`,
          },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: rpcError.message }, { status: 400 });
    }

    return NextResponse.json({ regCode }, { status: 201 });
  } catch (err) {
    console.error('Manual team add error:', err);
    return NextResponse.json({ error: 'Failed to add team' }, { status: 500 });
  }
}

