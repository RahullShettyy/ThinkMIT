'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import siteData from '@data';

interface Member {
  id: string;
  name: string;
  usn: string;
  email: string;
  phone: string;
  programme: string;
  branch: string;
  semester: number;
  role: string;
  is_leader: boolean;
}

interface Team {
  id: string;
  reg_code: string;
  team_name: string;
  track_key: string;
  idea_title: string;
  idea_abstract: string;
  status: string;
  score?: number | null;
  internal_notes?: string | null;
  created_at: string;
  members: Member[];
}

interface ManualMemberInput {
  name: string;
  usn: string;
  email: string;
  phone: string;
  role_key: string;
  programme: string;
  year: string;
  department: string;
}

interface ManualTeamInput {
  team_name: string;
  track_key: string;
  members: [ManualMemberInput, ManualMemberInput, ManualMemberInput];
  idea_title: string;
  problem: string;
  solution: string;
  uniqueness: string;
  impact: string;
  consent: boolean;
}

function createInitialManualTeam(): ManualTeamInput {
  const defaultProg = siteData.form.programmeOptions[0] || 'UG – 1st Year';
  const role1 = siteData.roles[0]?.key || 'business';
  const role2 = siteData.roles[1]?.key || 'innovation';
  const role3 = siteData.roles[2]?.key || 'technical';

  const makeMember = (roleKey: string): ManualMemberInput => ({
    name: '',
    usn: '',
    email: '',
    phone: '',
    role_key: roleKey,
    programme: defaultProg,
    year: '',
    department: '',
  });

  return {
    team_name: '',
    track_key: siteData.tracks[0]?.key || 'waste-to-wealth',
    members: [makeMember(role1), makeMember(role2), makeMember(role3)],
    idea_title: '',
    problem: '',
    solution: '',
    uniqueness: '',
    impact: '',
    consent: true,
  };
}

export default function RegistrationsAdminPage() {
  const [teams, setTeams] = useState<Team[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters & Pagination
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [track, setTrack] = useState('');
  const [programme, setProgramme] = useState('');
  const [sort, setSort] = useState('created_at:desc');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(25);
  const [totalPages, setTotalPages] = useState(1);
  const [totalRecords, setTotalRecords] = useState(0);

  // Selection
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkStatus, setBulkStatus] = useState('under_review');
  const [isBulkOperating, setIsBulkOperating] = useState(false);

  // Add Team Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [newTeam, setNewTeam] = useState<ManualTeamInput>(() => createInitialManualTeam());
  const [addError, setAddError] = useState('');
  const [addFieldErrors, setAddFieldErrors] = useState<Record<string, string>>({});
  const [isAdding, setIsAdding] = useState(false);
  const addModalScrollRef = React.useRef<HTMLDivElement>(null);

  const fetchTeams = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (status) params.set('status', status);
      if (track) params.set('track', track);
      if (programme) params.set('programme', programme);
      params.set('sort', sort);
      params.set('page', page.toString());
      params.set('pageSize', pageSize.toString());

      const res = await fetch(`/api/admin/teams?${params.toString()}`);
      if (!res.ok) {
        throw new Error('Failed to fetch teams');
      }
      const data = await res.json();
      setTeams(data.teams || []);
      setTotalPages(data.totalPages || 1);
      setTotalRecords(data.total || 0);
      setSelectedIds([]);
    } catch (err: any) {
      setError(err.message || 'Error loading teams');
    } finally {
      setLoading(false);
    }
  }, [query, status, track, programme, sort, page, pageSize]);

  useEffect(() => {
    fetchTeams();
  }, [fetchTeams]);

  // Bulk actions
  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      setSelectedIds(teams.map((t) => t.id));
    } else {
      setSelectedIds([]);
    }
  };

  const handleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleBulkStatusChange = async () => {
    if (selectedIds.length === 0) return;
    try {
      setIsBulkOperating(true);
      const res = await fetch('/api/admin/teams/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'status', teamIds: selectedIds, status: bulkStatus }),
      });
      if (!res.ok) {
        throw new Error('Failed to update status');
      }
      await fetchTeams();
    } catch (err: any) {
      alert(err.message || 'Error updating status');
    } finally {
      setIsBulkOperating(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    if (!confirm(`Are you sure you want to permanently delete ${selectedIds.length} team(s)?`)) {
      return;
    }
    try {
      setIsBulkOperating(true);
      const res = await fetch('/api/admin/teams/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', teamIds: selectedIds }),
      });
      if (!res.ok) {
        throw new Error('Failed to delete teams');
      }
      await fetchTeams();
    } catch (err: any) {
      alert(err.message || 'Error deleting teams');
    } finally {
      setIsBulkOperating(false);
    }
  };

  // Role auto-swap helper for manual registration
  const handleManualRoleSelect = (memberIndex: number, newRoleKey: string) => {
    setNewTeam((prev) => {
      const currentMembers = [...prev.members] as [ManualMemberInput, ManualMemberInput, ManualMemberInput];
      const otherMemberIndex = currentMembers.findIndex(
        (m, idx) => idx !== memberIndex && m.role_key === newRoleKey
      );

      if (otherMemberIndex !== -1) {
        const prevRole = currentMembers[memberIndex].role_key;
        currentMembers[memberIndex] = { ...currentMembers[memberIndex], role_key: newRoleKey };
        currentMembers[otherMemberIndex] = { ...currentMembers[otherMemberIndex], role_key: prevRole };
      } else {
        currentMembers[memberIndex] = { ...currentMembers[memberIndex], role_key: newRoleKey };
      }

      return { ...prev, members: currentMembers };
    });
  };

  // Manual Add Team
  const handleAddTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError('');
    setAddFieldErrors({});
    setIsAdding(true);
    try {
      const res = await fetch('/api/admin/teams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newTeam),
      });

      const data = await res.json();
      if (!res.ok) {
        if (data.details && typeof data.details === 'object') {
          setAddFieldErrors(data.details as Record<string, string>);
        } else if (data.field) {
          setAddFieldErrors({ [data.field]: data.error || 'Invalid value' });
        }
        throw new Error(data.error || 'Failed to add team');
      }

      setShowAddModal(false);
      setNewTeam(createInitialManualTeam());
      setAddFieldErrors({});
      await fetchTeams();
    } catch (err: any) {
      setAddError(err.message || 'Could not register team');
      addModalScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setIsAdding(false);
    }
  };

  // Export settings
  const [exportFormat, setExportFormat] = useState<'team' | 'member'>('team');
  const [exportInternal, setExportInternal] = useState(false);

  const handleExportCSV = (mode: 'all' | 'filtered' | 'selected') => {
    const params = new URLSearchParams();
    params.set('format', exportFormat);
    if (exportInternal) params.set('internal', '1');

    if (mode === 'selected' && selectedIds.length > 0) {
      params.set('ids', selectedIds.join(','));
    } else if (mode === 'filtered') {
      if (status) params.set('status', status);
      if (track) params.set('track', track);
      if (programme) params.set('programme', programme);
      if (query) params.set('q', query);
    }
    window.location.href = `/api/admin/export?${params.toString()}`;
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 600, color: 'var(--ink)' }}>Registrations</h1>
          <p style={{ fontSize: '13px', color: '#6a594d', marginTop: '4px' }}>
            Manage, evaluate, filter and export registered teams ({totalRecords} total).
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          {/* Export Format Selector */}
          <div style={{ display: 'flex', alignItems: 'center', background: 'var(--surface)', borderRadius: '8px', border: '1px solid var(--tint)' }}>
            <select
              aria-label="Export format"
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value as 'team' | 'member')}
              style={{
                border: 'none',
                background: 'transparent',
                padding: '8px 10px',
                fontSize: '13px',
                fontWeight: 500,
                color: 'var(--ink)',
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              <option value="team">Team-wise</option>
              <option value="member">Member-wise</option>
            </select>
          </div>

          {/* Export CSV button */}
          <button
            onClick={() => handleExportCSV(selectedIds.length > 0 ? 'selected' : (query || status || track || programme ? 'filtered' : 'all'))}
            style={{
              padding: '8px 14px',
              borderRadius: '8px',
              border: '1px solid var(--tint)',
              background: 'var(--surface)',
              fontSize: '13px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Export CSV {selectedIds.length > 0 ? `(${selectedIds.length} selected)` : 'All'}
          </button>

          <button
            onClick={() => setShowAddModal(true)}
            className="btn-dark"
            style={{ padding: '8px 16px', fontSize: '13px' }}
          >
            + Add Team Manually
          </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="admin-card" style={{ padding: '16px 20px', marginBottom: '20px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '14px', alignItems: 'center' }}>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#7a6a5d', textTransform: 'uppercase', marginBottom: '4px' }}>
              Search
            </label>
            <input
              type="text"
              placeholder="Team, USN, Name, Email, Phone..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              style={{ width: '100%', padding: '7px 10px', fontSize: '13px', borderRadius: '8px', border: '1px solid var(--tint)' }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#7a6a5d', textTransform: 'uppercase', marginBottom: '4px' }}>
              Status
            </label>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              style={{ width: '100%', padding: '7px 10px', fontSize: '13px', borderRadius: '8px', border: '1px solid var(--tint)', background: 'var(--surface)' }}
            >
              <option value="">All Statuses</option>
              <option value="registered">Registered</option>
              <option value="under_review">Under Review</option>
              <option value="shortlisted">Shortlisted</option>
              <option value="selected">Selected</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#7a6a5d', textTransform: 'uppercase', marginBottom: '4px' }}>
              Domain
            </label>
            <select
              value={track}
              onChange={(e) => {
                setTrack(e.target.value);
                setPage(1);
              }}
              style={{ width: '100%', padding: '7px 10px', fontSize: '13px', borderRadius: '8px', border: '1px solid var(--tint)', background: 'var(--surface)' }}
            >
              <option value="">All Domains</option>
              {siteData.tracks.map((t) => (
                <option key={t.key} value={t.key}>{t.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#7a6a5d', textTransform: 'uppercase', marginBottom: '4px' }}>
              Sort By
            </label>
            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value);
                setPage(1);
              }}
              style={{ width: '100%', padding: '7px 10px', fontSize: '13px', borderRadius: '8px', border: '1px solid var(--tint)', background: 'var(--surface)' }}
            >
              <option value="created_at:desc">Newest First</option>
              <option value="created_at:asc">Oldest First</option>
              <option value="score:desc">Highest Score</option>
              <option value="team_name:asc">Team Name (A-Z)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Bulk Action Toolbar */}
      {selectedIds.length > 0 && (
        <div style={{ background: '#f5f0e9', border: '1px solid var(--tint)', borderRadius: '10px', padding: '12px 18px', marginBottom: '16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--ink)' }}>
            {selectedIds.length} team{selectedIds.length > 1 ? 's' : ''} selected
          </div>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <select
              value={bulkStatus}
              onChange={(e) => setBulkStatus(e.target.value)}
              style={{ padding: '6px 10px', fontSize: '12px', borderRadius: '6px', border: '1px solid var(--tint)', background: 'var(--surface)' }}
            >
              <option value="registered">Set: Registered</option>
              <option value="under_review">Set: Under Review</option>
              <option value="shortlisted">Set: Shortlisted</option>
              <option value="selected">Set: Selected</option>
              <option value="rejected">Set: Rejected</option>
            </select>
            <button
              onClick={handleBulkStatusChange}
              disabled={isBulkOperating}
              style={{ padding: '6px 12px', fontSize: '12px', borderRadius: '6px', border: '1px solid var(--tint)', background: 'var(--surface)', fontWeight: 500, cursor: 'pointer' }}
            >
              Apply Status
            </button>
            <button
              onClick={handleBulkDelete}
              disabled={isBulkOperating}
              style={{ padding: '6px 12px', fontSize: '12px', borderRadius: '6px', border: '1px solid #e53e3e', background: '#fff5f5', color: '#c53030', fontWeight: 500, cursor: 'pointer' }}
            >
              Delete
            </button>
          </div>
        </div>
      )}

      {/* Main Table */}
      <div className="admin-card" style={{ padding: 0 }}>
        {error && (
          <div style={{ padding: '16px', color: '#c53030', background: '#fff5f5' }}>
            {error}
          </div>
        )}

        <div className="admin-table-container" style={{ margin: 0, border: 'none' }}>
          <table className="admin-table">
            <thead>
              <tr>
                <th style={{ width: '40px', textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={teams.length > 0 && selectedIds.length === teams.length}
                    onChange={handleSelectAll}
                  />
                </th>
                <th>Reg ID</th>
                <th>Team Name</th>
                <th>Domain</th>
                <th>Team Leader</th>
                <th>Members</th>
                <th>Status</th>
                <th>Score</th>
                <th>Submitted</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={10} style={{ textAlign: 'center', padding: '36px', color: '#7a6a5d' }}>
                    Loading teams data...
                  </td>
                </tr>
              ) : teams.length > 0 ? (
                teams.map((t) => {
                  const leader = t.members?.find((m) => m.is_leader) || t.members?.[0];
                  return (
                    <tr key={t.id} style={{ background: selectedIds.includes(t.id) ? 'rgba(42, 26, 18, 0.03)' : undefined }}>
                      <td style={{ textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(t.id)}
                          onChange={() => handleSelectOne(t.id)}
                        />
                      </td>
                      <td style={{ fontWeight: 600, fontFamily: 'monospace' }}>
                        {t.reg_code}
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ fontWeight: 600, color: 'var(--ink)' }}>{t.team_name}</span>
                        </div>
                        <div style={{ fontSize: '11px', color: '#7a6a5d', maxWidth: '240px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={t.idea_title}>
                          {t.idea_title}
                        </div>
                      </td>
                      <td style={{ textTransform: 'capitalize' }}>
                        {t.track_key.replace('-', ' ')}
                      </td>
                      <td>
                        {leader ? (
                          <div>
                            <div style={{ fontWeight: 500 }}>{leader.name}</div>
                            <div style={{ fontSize: '11px', color: '#7a6a5d' }}>{leader.email}</div>
                          </div>
                        ) : (
                          <span style={{ color: '#aaa' }}>-</span>
                        )}
                      </td>
                      <td>{t.members?.length || 0}</td>
                      <td>
                        <span className={`badge-status badge-${t.status}`}>
                          {t.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td style={{ fontWeight: 600 }}>
                        {t.score !== null && t.score !== undefined ? `${t.score}/100` : '-'}
                      </td>
                      <td style={{ color: '#7a6a5d', fontSize: '12px' }}>
                        {new Date(t.created_at).toLocaleDateString()}
                      </td>
                      <td>
                        <Link
                          href={`/admin/registrations/${t.id}`}
                          style={{
                            display: 'inline-block',
                            padding: '4px 10px',
                            background: 'var(--surface)',
                            border: '1px solid var(--tint)',
                            borderRadius: '6px',
                            textDecoration: 'none',
                            fontSize: '12px',
                            fontWeight: 500,
                            color: 'var(--ink)',
                          }}
                        >
                          View / Edit
                        </Link>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={10} style={{ textAlign: 'center', padding: '40px', color: '#7a6a5d' }}>
                    No teams found matching current criteria.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination bar */}
        {totalPages > 1 && (
          <div style={{ padding: '16px 20px', borderTop: '1px solid var(--tint)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontSize: '13px', color: '#7a6a5d' }}>
              Page {page} of {totalPages}
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{ padding: '6px 12px', fontSize: '12px', borderRadius: '6px', border: '1px solid var(--tint)', background: 'var(--surface)', cursor: page > 1 ? 'pointer' : 'default', opacity: page > 1 ? 1 : 0.5 }}
              >
                Previous
              </button>
              <button
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                style={{ padding: '6px 12px', fontSize: '12px', borderRadius: '6px', border: '1px solid var(--tint)', background: 'var(--surface)', cursor: page < totalPages ? 'pointer' : 'default', opacity: page < totalPages ? 1 : 0.5 }}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Manual Add Team Modal */}
      {showAddModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'grid', placeItems: 'center', zIndex: 1000, padding: '20px' }}>
          <div
            ref={addModalScrollRef}
            className="card"
            style={{ maxWidth: '820px', width: '100%', maxHeight: '90vh', overflowY: 'auto', padding: '28px 32px' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', paddingBottom: '12px', borderBottom: '1px solid var(--tint)' }}>
              <div>
                <h2 style={{ fontSize: '20px', fontWeight: 600, color: 'var(--ink)' }}>Add Team Manually</h2>
                <p style={{ fontSize: '12.5px', color: '#6a594d', marginTop: '2px' }}>
                  Includes all 4 participant registration sections (Team &amp; Domain, Team Members, Your Idea, Confirmation).
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowAddModal(false);
                  setAddError('');
                  setAddFieldErrors({});
                }}
                style={{ background: 'transparent', border: 'none', fontSize: '20px', cursor: 'pointer', padding: '4px 8px' }}
                aria-label="Close modal"
              >
                ✕
              </button>
            </div>

            {addError && (
              <div style={{ padding: '12px 14px', background: '#fff5f5', border: '1px solid #feb2b2', color: '#c53030', borderRadius: '8px', marginBottom: '18px', fontSize: '13px' }}>
                <strong>Error:</strong> {addError}
              </div>
            )}

            <form onSubmit={handleAddTeam}>
              {/* SECTION 1: Team & Domain */}
              <div style={{ padding: '18px', borderRadius: '12px', border: '1px solid var(--tint)', background: 'rgba(255,255,255,0.45)', marginBottom: '20px' }}>
                <h3 style={{ fontSize: '15px', fontWeight: 600, color: 'var(--ink)', marginBottom: '14px' }}>
                  1. Team Name &amp; Domain of Interest
                </h3>

                <div className={`form-group ${addFieldErrors.team_name ? 'has-error' : ''}`} style={{ marginBottom: '14px' }}>
                  <label>{siteData.form.team.teamName.label} *</label>
                  <input
                    type="text"
                    required
                    placeholder={siteData.form.team.teamName.placeholder}
                    value={newTeam.team_name}
                    onChange={(e) => setNewTeam({ ...newTeam, team_name: e.target.value })}
                  />
                  {addFieldErrors.team_name && <div className="field-error">{addFieldErrors.team_name}</div>}
                </div>

                <div className={`form-group ${addFieldErrors.track_key ? 'has-error' : ''}`} style={{ marginBottom: 0 }}>
                  <label>{siteData.form.team.track.label} *</label>
                  <select
                    value={newTeam.track_key}
                    onChange={(e) => setNewTeam({ ...newTeam, track_key: e.target.value })}
                    style={{ width: '100%', padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--tint)', background: 'var(--surface)' }}
                  >
                    {siteData.tracks.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.name}{t.key === 'smart-campus' ? ' (Admin Override)' : ''}
                      </option>
                    ))}
                  </select>
                  {addFieldErrors.track_key && <div className="field-error">{addFieldErrors.track_key}</div>}
                </div>
              </div>

              {/* SECTION 2: Team Members (Exactly 3) */}
              <div style={{ padding: '18px', borderRadius: '12px', border: '1px solid var(--tint)', background: 'rgba(255,255,255,0.45)', marginBottom: '20px' }}>
                <h3 style={{ fontSize: '15px', fontWeight: 600, color: 'var(--ink)', marginBottom: '6px' }}>
                  2. Team Members (Exactly 3)
                </h3>
                <p style={{ fontSize: '12px', color: '#6a594d', marginBottom: '14px' }}>
                  Member 1 is the Team Leader. Each member must hold one distinct presentation role (Business, Innovation, or Technical).
                </p>

                {newTeam.members.map((m, idx) => (
                  <div key={idx} style={{ background: '#f8f5f0', border: '1px solid rgba(59,33,22,0.08)', padding: '16px', borderRadius: '12px', marginBottom: idx < 2 ? '14px' : 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                      <strong style={{ fontSize: '13.5px', color: 'var(--ink)' }}>
                        {siteData.form.memberTitles[idx] || `Member ${idx + 1}`}
                      </strong>
                      {idx === 0 && (
                        <span className="leader-pill" style={{ fontSize: '10px', padding: '3px 8px' }}>
                          Team Leader
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px' }}>
                      <div className={`form-group ${addFieldErrors[`members.${idx}.name`] ? 'has-error' : ''}`} style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '11px' }}>{siteData.form.member.name.label} *</label>
                        <input
                          type="text"
                          placeholder={siteData.form.member.name.placeholder}
                          required
                          value={m.name}
                          onChange={(e) => {
                            const copy = [...newTeam.members] as [ManualMemberInput, ManualMemberInput, ManualMemberInput];
                            copy[idx] = { ...copy[idx], name: e.target.value };
                            setNewTeam({ ...newTeam, members: copy });
                          }}
                        />
                        {addFieldErrors[`members.${idx}.name`] && <div className="field-error">{addFieldErrors[`members.${idx}.name`]}</div>}
                      </div>

                      <div className={`form-group ${addFieldErrors[`members.${idx}.usn`] ? 'has-error' : ''}`} style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '11px' }}>{siteData.form.member.usn.label} *</label>
                        <input
                          type="text"
                          placeholder={siteData.form.member.usn.placeholder}
                          required
                          maxLength={m.usn.trim().toUpperCase().startsWith('4MH') ? 10 : 12}
                          value={m.usn}
                          onChange={(e) => {
                            const copy = [...newTeam.members] as [ManualMemberInput, ManualMemberInput, ManualMemberInput];
                            copy[idx] = { ...copy[idx], usn: e.target.value.toUpperCase() };
                            setNewTeam({ ...newTeam, members: copy });
                          }}
                        />
                        {addFieldErrors[`members.${idx}.usn`] && <div className="field-error">{addFieldErrors[`members.${idx}.usn`]}</div>}
                      </div>

                      <div className={`form-group ${addFieldErrors[`members.${idx}.email`] ? 'has-error' : ''}`} style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '11px' }}>{siteData.form.member.email.label} *</label>
                        <input
                          type="email"
                          placeholder={siteData.form.member.email.placeholder}
                          required
                          value={m.email}
                          onChange={(e) => {
                            const copy = [...newTeam.members] as [ManualMemberInput, ManualMemberInput, ManualMemberInput];
                            copy[idx] = { ...copy[idx], email: e.target.value.toLowerCase() };
                            setNewTeam({ ...newTeam, members: copy });
                          }}
                        />
                        {addFieldErrors[`members.${idx}.email`] && <div className="field-error">{addFieldErrors[`members.${idx}.email`]}</div>}
                      </div>

                      <div className={`form-group ${addFieldErrors[`members.${idx}.phone`] ? 'has-error' : ''}`} style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '11px' }}>{siteData.form.member.phone.label} *</label>
                        <input
                          type="tel"
                          placeholder={siteData.form.member.phone.placeholder}
                          required
                          value={m.phone}
                          onChange={(e) => {
                            const copy = [...newTeam.members] as [ManualMemberInput, ManualMemberInput, ManualMemberInput];
                            copy[idx] = { ...copy[idx], phone: e.target.value };
                            setNewTeam({ ...newTeam, members: copy });
                          }}
                        />
                        {addFieldErrors[`members.${idx}.phone`] && <div className="field-error">{addFieldErrors[`members.${idx}.phone`]}</div>}
                      </div>

                      {siteData.form.member.programme?.enabled && (
                        <div className={`form-group ${addFieldErrors[`members.${idx}.programme`] ? 'has-error' : ''}`} style={{ marginBottom: 0 }}>
                          <label style={{ fontSize: '11px' }}>{siteData.form.member.programme.label} *</label>
                          <select
                            value={m.programme}
                            onChange={(e) => {
                              const copy = [...newTeam.members] as [ManualMemberInput, ManualMemberInput, ManualMemberInput];
                              copy[idx] = { ...copy[idx], programme: e.target.value };
                              setNewTeam({ ...newTeam, members: copy });
                            }}
                          >
                            {siteData.form.programmeOptions.map((opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                          {addFieldErrors[`members.${idx}.programme`] && <div className="field-error">{addFieldErrors[`members.${idx}.programme`]}</div>}
                        </div>
                      )}

                      {siteData.form.member.year?.enabled && (
                        <div className={`form-group ${addFieldErrors[`members.${idx}.year`] ? 'has-error' : ''}`} style={{ marginBottom: 0 }}>
                          <label style={{ fontSize: '11px' }}>{siteData.form.member.year.label} *</label>
                          <input
                            type="text"
                            placeholder={siteData.form.member.year.placeholder}
                            required
                            value={m.year}
                            onChange={(e) => {
                              const copy = [...newTeam.members] as [ManualMemberInput, ManualMemberInput, ManualMemberInput];
                              copy[idx] = { ...copy[idx], year: e.target.value };
                              setNewTeam({ ...newTeam, members: copy });
                            }}
                          />
                          {addFieldErrors[`members.${idx}.year`] && <div className="field-error">{addFieldErrors[`members.${idx}.year`]}</div>}
                        </div>
                      )}

                      {siteData.form.member.department?.enabled && (
                        <div className={`form-group ${addFieldErrors[`members.${idx}.department`] ? 'has-error' : ''}`} style={{ marginBottom: 0 }}>
                          <label style={{ fontSize: '11px' }}>{siteData.form.member.department.label} *</label>
                          <input
                            type="text"
                            placeholder={siteData.form.member.department.placeholder}
                            required
                            value={m.department}
                            onChange={(e) => {
                              const copy = [...newTeam.members] as [ManualMemberInput, ManualMemberInput, ManualMemberInput];
                              copy[idx] = { ...copy[idx], department: e.target.value };
                              setNewTeam({ ...newTeam, members: copy });
                            }}
                          />
                          {addFieldErrors[`members.${idx}.department`] && <div className="field-error">{addFieldErrors[`members.${idx}.department`]}</div>}
                        </div>
                      )}
                    </div>

                    <div style={{ marginTop: '12px' }}>
                      <label style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.06em', color: '#6a594d', display: 'block', marginBottom: '6px' }}>
                        {siteData.form.member.role.label} (Select 1 of 3 Roles) *
                      </label>
                      <div className="stream-pills">
                        {siteData.roles.map((r) => {
                          const isSelected = m.role_key === r.key;
                          return (
                            <button
                              key={r.key}
                              type="button"
                              className={`stream-pill ${isSelected ? 'active' : ''}`}
                              onClick={() => handleManualRoleSelect(idx, r.key)}
                            >
                              {r.label}
                            </button>
                          );
                        })}
                      </div>
                      {addFieldErrors[`members.${idx}.role_key`] && <div className="field-error">{addFieldErrors[`members.${idx}.role_key`]}</div>}
                    </div>
                  </div>
                ))}
              </div>

              {/* SECTION 3: Your Campus Idea */}
              <div style={{ padding: '18px', borderRadius: '12px', border: '1px solid var(--tint)', background: 'rgba(255,255,255,0.45)', marginBottom: '20px' }}>
                <h3 style={{ fontSize: '15px', fontWeight: 600, color: 'var(--ink)', marginBottom: '14px' }}>
                  3. Your Campus Idea
                </h3>

                <div className={`form-group ${addFieldErrors.idea_title ? 'has-error' : ''}`} style={{ marginBottom: '14px' }}>
                  <label>{siteData.form.idea.title.label} *</label>
                  <input
                    type="text"
                    required
                    placeholder={siteData.form.idea.title.placeholder}
                    value={newTeam.idea_title}
                    onChange={(e) => setNewTeam({ ...newTeam, idea_title: e.target.value })}
                  />
                  <div className={`char-count ${newTeam.idea_title.length > siteData.registration.ideaLimits.titleMax * 0.9 ? 'near-limit' : ''}`}>
                    {newTeam.idea_title.length} / {siteData.registration.ideaLimits.titleMax}
                  </div>
                  {addFieldErrors.idea_title && <div className="field-error">{addFieldErrors.idea_title}</div>}
                </div>

                <div className={`form-group ${addFieldErrors.problem ? 'has-error' : ''}`} style={{ marginBottom: '14px' }}>
                  <label>{siteData.form.idea.problem.label} *</label>
                  <textarea
                    rows={3}
                    required
                    placeholder={siteData.form.idea.problem.placeholder}
                    value={newTeam.problem}
                    onChange={(e) => setNewTeam({ ...newTeam, problem: e.target.value })}
                  />
                  <div className={`char-count ${newTeam.problem.length > siteData.registration.ideaLimits.problemMax * 0.9 ? 'near-limit' : ''}`}>
                    {newTeam.problem.length} / {siteData.registration.ideaLimits.problemMax}
                  </div>
                  {addFieldErrors.problem && <div className="field-error">{addFieldErrors.problem}</div>}
                </div>

                <div className={`form-group ${addFieldErrors.solution ? 'has-error' : ''}`} style={{ marginBottom: '14px' }}>
                  <label>{siteData.form.idea.solution.label} *</label>
                  <textarea
                    rows={3}
                    required
                    placeholder={siteData.form.idea.solution.placeholder}
                    value={newTeam.solution}
                    onChange={(e) => setNewTeam({ ...newTeam, solution: e.target.value })}
                  />
                  <div className={`char-count ${newTeam.solution.length > siteData.registration.ideaLimits.solutionMax * 0.9 ? 'near-limit' : ''}`}>
                    {newTeam.solution.length} / {siteData.registration.ideaLimits.solutionMax}
                  </div>
                  {addFieldErrors.solution && <div className="field-error">{addFieldErrors.solution}</div>}
                </div>

                <div className={`form-group ${addFieldErrors.uniqueness ? 'has-error' : ''}`} style={{ marginBottom: '14px' }}>
                  <label>{siteData.form.idea.uniqueness.label} *</label>
                  <textarea
                    rows={3}
                    required
                    placeholder={siteData.form.idea.uniqueness.placeholder}
                    value={newTeam.uniqueness}
                    onChange={(e) => setNewTeam({ ...newTeam, uniqueness: e.target.value })}
                  />
                  <div className={`char-count ${newTeam.uniqueness.length > siteData.registration.ideaLimits.uniquenessMax * 0.9 ? 'near-limit' : ''}`}>
                    {newTeam.uniqueness.length} / {siteData.registration.ideaLimits.uniquenessMax}
                  </div>
                  {addFieldErrors.uniqueness && <div className="field-error">{addFieldErrors.uniqueness}</div>}
                </div>

                <div className={`form-group ${addFieldErrors.impact ? 'has-error' : ''}`} style={{ marginBottom: 0 }}>
                  <label>{siteData.form.idea.impact.label} *</label>
                  <textarea
                    rows={3}
                    required
                    placeholder={siteData.form.idea.impact.placeholder}
                    value={newTeam.impact}
                    onChange={(e) => setNewTeam({ ...newTeam, impact: e.target.value })}
                  />
                  <div className={`char-count ${newTeam.impact.length > siteData.registration.ideaLimits.impactMax * 0.9 ? 'near-limit' : ''}`}>
                    {newTeam.impact.length} / {siteData.registration.ideaLimits.impactMax}
                  </div>
                  {addFieldErrors.impact && <div className="field-error">{addFieldErrors.impact}</div>}
                </div>
              </div>

              {/* SECTION 4: Review & Confirmation */}
              <div style={{ padding: '18px', borderRadius: '12px', border: '1px solid var(--tint)', background: 'rgba(255,255,255,0.45)', marginBottom: '20px' }}>
                <h3 style={{ fontSize: '15px', fontWeight: 600, color: 'var(--ink)', marginBottom: '10px' }}>
                  4. Review &amp; Confirmation
                </h3>
                <div style={{ fontSize: '12.5px', color: '#5b4a3f', marginBottom: '12px', lineHeight: '1.5' }}>
                  <strong>Team:</strong> {newTeam.team_name || '—'} &bull;{' '}
                  <strong>Domain:</strong> {siteData.tracks.find((t) => t.key === newTeam.track_key)?.name || newTeam.track_key} &bull;{' '}
                  <strong>Idea:</strong> {newTeam.idea_title || '—'}
                </div>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', fontSize: '12.5px', color: '#5b4a3f', lineHeight: '1.5' }}>
                  <input
                    type="checkbox"
                    checked={newTeam.consent}
                    onChange={(e) => setNewTeam({ ...newTeam, consent: e.target.checked })}
                    style={{ marginTop: '3px', width: '16px', height: '16px', flexShrink: 0 }}
                  />
                  <span>{siteData.registration.consentText}</span>
                </label>
                {addFieldErrors.consent && <div className="field-error">{addFieldErrors.consent}</div>}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--tint)' }}>
                <button
                  type="button"
                  onClick={() => {
                    setShowAddModal(false);
                    setAddError('');
                    setAddFieldErrors({});
                  }}
                  style={{ padding: '8px 16px', borderRadius: '8px', border: '1px solid var(--tint)', background: 'transparent', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-dark"
                  disabled={isAdding}
                  style={{ padding: '8px 22px' }}
                >
                  {isAdding ? 'Adding...' : 'Save Team'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

