import React, { useCallback, useEffect, useState } from 'react';
import type { EmailDeliveryStatus, EmailType, OutboxEmailDetail, OutboxEmailSummary } from '../../shared/types';
import { ApiError, api, formatRelativeTime, maskEmail } from '../api';

interface OutboxTabProps {
  initialSelectedId?: string | null;
}

const EMAIL_TYPE_LABELS: Record<EmailType, string> = {
  initial_alert: 'Initial',
  simulated_alert: 'Simulated',
  daily_digest: 'Daily',
  magic_link: 'Sign-in',
};

function getDeliveryIndicator(status: EmailDeliveryStatus): {
  label: string;
  dotClass: string;
} {
  if (status === 'sent') return { label: 'Sent', dotClass: 'bg-[#15803d]' };
  if (status === 'failed') return { label: 'Failed', dotClass: 'bg-[#b91c1c]' };
  return { label: 'Outbox', dotClass: 'bg-[#71717a]' };
}

export function OutboxTab({ initialSelectedId }: OutboxTabProps) {
  const [emails, setEmails] = useState<OutboxEmailSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);
  const [detail, setDetail] = useState<OutboxEmailDetail | null>(null);
  const [viewMode, setViewMode] = useState<'html' | 'text'>('html');
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadList = useCallback(
    async (preferredId?: string | null) => {
      setLoadingList(true);
      setError(null);
      try {
        const res = await api.getOutbox();
        setEmails(res.emails);
        setSelectedId((prev) => {
          const target = preferredId ?? prev;
          if (target && res.emails.some((e) => e.id === target)) {
            return target;
          }
          return res.emails[0]?.id ?? null;
        });
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load outbox.');
      } finally {
        setLoadingList(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadList(initialSelectedId ?? null);
  }, [initialSelectedId, loadList]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }

    let cancelled = false;
    setLoadingDetail(true);

    api
      .getOutboxDetail(selectedId)
      .then((res) => {
        if (!cancelled) {
          setDetail(res.email);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Unable to load email.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingDetail(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  if (loadingList) {
    return (
      <div className="max-w-5xl mx-auto py-8 text-sm text-[#71717a]">
        Loading…
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      {error && (
        <p role="alert" className="text-sm text-[#b91c1c]">
          {error}
        </p>
      )}

      {emails.length === 0 ? (
        <div className="bg-white border border-[#e4e4e7] rounded-lg p-8 text-center">
          <p className="text-sm text-[#71717a]">No emails in outbox.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4 items-start">
          {/* Email list */}
          <div className="bg-white border border-[#e4e4e7] rounded-lg overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-[#e4e4e7] flex items-center justify-between">
              <h2 className="text-xs font-medium text-[#71717a]">
                Messages ({emails.length})
              </h2>
              <button
                type="button"
                onClick={() => void loadList(selectedId)}
                className="text-xs text-[#71717a] hover:text-[#18181b] cursor-pointer"
              >
                Refresh
              </button>
            </div>
            <ul className="divide-y divide-[#e4e4e7] max-h-[600px] overflow-y-auto">
              {emails.map((item) => {
                const selected = item.id === selectedId;
                const statusInfo = getDeliveryIndicator(item.delivery_status);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      aria-current={selected ? 'true' : undefined}
                      className={`w-full text-left px-3.5 py-3 transition-colors cursor-pointer ${
                        selected ? 'bg-[#f4f4f5]' : 'bg-white hover:bg-[#fafafa]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-[#71717a]">
                        <span className="inline-flex items-center gap-1.5 font-medium text-[#18181b]">
                          <span
                            aria-hidden="true"
                            className={`inline-block w-1.5 h-1.5 rounded-full ${statusInfo.dotClass}`}
                          />
                          {EMAIL_TYPE_LABELS[item.email_type] ?? item.email_type}
                        </span>
                        <span className="tabular-nums shrink-0">
                          {formatRelativeTime(item.created_at)}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-[#18181b] truncate">
                        {item.subject}
                      </p>
                      {item.email_type !== 'magic_link' && (
                        <p className="mt-0.5 text-xs text-[#71717a] tabular-nums">
                          {item.match_count}{' '}
                          {item.match_count === 1 ? 'match' : 'matches'}
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Preview pane */}
          <div className="bg-white border border-[#e4e4e7] rounded-lg overflow-hidden min-h-[420px]">
            {loadingDetail ? (
              <div className="p-6 text-sm text-[#71717a]">Loading…</div>
            ) : detail ? (
              <>
                <div className="p-4 border-b border-[#e4e4e7] space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <h2 className="text-sm font-semibold text-[#18181b] min-w-0">
                      {detail.subject}
                    </h2>
                    <div
                      className="inline-flex p-0.5 bg-[#f4f4f5] border border-[#e4e4e7] rounded-md shrink-0"
                      role="group"
                      aria-label="Email format"
                    >
                      <button
                        type="button"
                        aria-pressed={viewMode === 'html'}
                        onClick={() => setViewMode('html')}
                        className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer transition-colors ${
                          viewMode === 'html'
                            ? 'bg-[#18181b] text-white'
                            : 'text-[#71717a] hover:text-[#18181b]'
                        }`}
                      >
                        HTML
                      </button>
                      <button
                        type="button"
                        aria-pressed={viewMode === 'text'}
                        onClick={() => setViewMode('text')}
                        className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer transition-colors ${
                          viewMode === 'text'
                            ? 'bg-[#18181b] text-white'
                            : 'text-[#71717a] hover:text-[#18181b]'
                        }`}
                      >
                        Plain text
                      </button>
                    </div>
                  </div>

                  <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-[#71717a]">
                    <div className="flex gap-1.5">
                      <dt>To:</dt>
                      <dd className="text-[#18181b]">
                        {maskEmail(detail.recipient_email)}
                      </dd>
                    </div>
                    <div className="flex gap-1.5">
                      <dt>Status:</dt>
                      <dd className="text-[#18181b]">
                        {getDeliveryIndicator(detail.delivery_status).label}
                      </dd>
                    </div>
                    <div className="flex gap-1.5">
                      <dt>Sent:</dt>
                      <dd className="text-[#18181b] tabular-nums">
                        {new Date(detail.created_at).toLocaleString()}
                      </dd>
                    </div>
                  </dl>

                  {detail.delivery_status === 'failed' && detail.error_msg && (
                    <p role="alert" className="text-xs text-[#b91c1c]">
                      {detail.error_msg}
                    </p>
                  )}
                </div>

                {viewMode === 'html' ? (
                  <iframe
                    sandbox=""
                    title="Email preview"
                    srcDoc={detail.html_body}
                    className="w-full h-[560px] bg-white border-0 block"
                  />
                ) : (
                  <pre className="p-4 text-xs leading-relaxed text-[#18181b] bg-[#fafafa] overflow-x-auto whitespace-pre-wrap font-mono min-h-[420px]">
                    {detail.text_body}
                  </pre>
                )}
              </>
            ) : (
              <div className="p-6 text-sm text-[#71717a]">Select a message.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
