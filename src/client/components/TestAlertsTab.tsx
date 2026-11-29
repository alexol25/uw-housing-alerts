import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { SourceHealthItem } from '../../shared/types';
import {
  ApiError,
  type SourcesHealthResponse,
  type TestStatusResponse,
  api,
  formatRelativeTime,
} from '../api';

interface TestAlertsTabProps {
  onOpenOutboxEmail: (outboxId: string) => void;
}

type ActionKey = 'initial' | 'simulate' | 'scrape' | 'reset' | 'batch' | null;

function getSourceStatusInfo(source: SourceHealthItem): {
  label: string;
  dotClass: string;
} {
  if (!source.enabled) {
    return { label: 'Disabled', dotClass: 'bg-[#a1a1aa]' };
  }
  const recent = source.recent_run;
  if (!recent) {
    return { label: 'Idle', dotClass: 'bg-[#d4d4d8]' };
  }
  if (recent.status === 'error' || source.consecutive_failures >= 2) {
    return { label: 'Error', dotClass: 'bg-[#b91c1c]' };
  }
  if (recent.status === 'anomaly_zero' || recent.status === 'warning') {
    return { label: 'Warning', dotClass: 'bg-[#a16207]' };
  }
  return { label: 'OK', dotClass: 'bg-[#15803d]' };
}

export function TestAlertsTab({ onOpenOutboxEmail }: TestAlertsTabProps) {
  const batchSelectId = useId();
  const clearOutboxId = useId();

  const [status, setStatus] = useState<TestStatusResponse | null>(null);
  const [sourcesData, setSourcesData] = useState<SourcesHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<ActionKey>(null);
  const [scrapeProgress, setScrapeProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [clearOutboxOnReset, setClearOutboxOnReset] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError?: boolean;
    outboxId?: string;
  } | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [statusRes, sourcesRes] = await Promise.all([
        api.getTestStatus(),
        api.getSourcesHealth(),
      ]);
      setStatus(statusRes);
      setSourcesData(sourcesRes);
    } catch (err) {
      setFeedback({
        text: err instanceof ApiError ? err.message : 'Unable to load test status.',
        isError: true,
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleBatchSizeChange = async (nextSize: number) => {
    setBusyAction('batch');
    setFeedback(null);
    try {
      const res = await api.updateTestSettings({ staged_batch_size: nextSize });
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              stagedBatchSize: res.stagedBatchSize,
              stagedTestingEnabled: res.stagedTestingEnabled,
              pool: res.pool,
            }
          : prev,
      );
    } catch (err) {
      setFeedback({
        text: err instanceof ApiError ? err.message : 'Unable to update batch size.',
        isError: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendInitial = async () => {
    setBusyAction('initial');
    setFeedback(null);
    try {
      const res = await api.sendInitialAlert(status?.stagedBatchSize);
      setFeedback({
        text: res.sent
          ? `Sent ${res.sentCount} initial ${res.sentCount === 1 ? 'match' : 'matches'} (${res.heldBackCount} staged).`
          : res.message,
        outboxId: res.outboxId,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        text: err instanceof ApiError ? err.message : 'Failed to send initial alert.',
        isError: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateNew = async () => {
    setBusyAction('simulate');
    setFeedback(null);
    try {
      const res = await api.simulateNewListings(status?.stagedBatchSize);
      setFeedback({
        text: res.sent
          ? `Sent ${res.sentCount} simulated ${res.sentCount === 1 ? 'match' : 'matches'} (${res.heldBackCount} remaining).`
          : 'No remaining staged matches — email suppressed.',
        outboxId: res.outboxId,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        text: err instanceof ApiError ? err.message : 'Failed to simulate listings.',
        isError: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunScrape = async () => {
    setBusyAction('scrape');
    setFeedback(null);

    const enabledSources = (sourcesData?.sources ?? []).filter((s) => s.enabled);

    try {
      if (enabledSources.length === 0) {
        const res = await api.runScrape({ mode: 'inline' });
        if (!mountedRef.current) return;
        const totalValid = res.results.reduce((acc, r) => acc + r.valid, 0);
        const totalNew = res.results.reduce((acc, r) => acc + r.newCount, 0);
        const errCount = res.results.filter((r) => r.status === 'error').length;
        setFeedback({
          text: `Scraped ${res.results.length} sources · ${totalValid} valid, ${totalNew} new${errCount > 0 ? `, ${errCount} errors` : ''}.`,
        });
        await loadAll();
        return;
      }

      let totalValid = 0;
      let totalNew = 0;
      let errCount = 0;
      let completedCount = 0;

      for (let i = 0; i < enabledSources.length; i += 1) {
        if (!mountedRef.current) return;
        const src = enabledSources[i]!;
        setScrapeProgress({ current: i + 1, total: enabledSources.length });

        try {
          const res = await api.runScrape({ sourceId: src.id, mode: 'inline' });
          for (const outcome of res.results) {
            totalValid += outcome.valid;
            totalNew += outcome.newCount;
            if (outcome.status === 'error') errCount += 1;
          }
          completedCount += 1;
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            throw err;
          }
          errCount += 1;
          completedCount += 1;
        }

        if (!mountedRef.current) return;
        try {
          const freshHealth = await api.getSourcesHealth();
          if (mountedRef.current) {
            setSourcesData(freshHealth);
          }
        } catch {
          // Final loadAll refreshes full telemetry
        }
      }

      if (!mountedRef.current) return;
      setFeedback({
        text: `Scraped ${completedCount} sources · ${totalValid} valid, ${totalNew} new${errCount > 0 ? `, ${errCount} errors` : ''}.`,
        isError: errCount === completedCount && completedCount > 0,
      });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setFeedback({
        text: err instanceof ApiError ? err.message : 'Live scrape failed.',
        isError: true,
      });
    } finally {
      if (mountedRef.current) {
        setScrapeProgress(null);
        setBusyAction(null);
      }
    }
  };

  const handleConfirmReset = async () => {
    setBusyAction('reset');
    setFeedback(null);
    try {
      const res = await api.resetAlerts(clearOutboxOnReset);
      setConfirmReset(false);
      setClearOutboxOnReset(false);
      setStatus((prev) => (prev ? { ...prev, pool: res.pool } : prev));
      setFeedback({
        text: `Cleared ${res.clearedNotifications} sent alerts${res.clearedOutbox > 0 ? ` and ${res.clearedOutbox} outbox emails` : ''}.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        text: err instanceof ApiError ? err.message : 'Reset failed.',
        isError: true,
      });
    } finally {
      setBusyAction(null);
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto py-8 text-sm text-[#71717a]">
        Loading…
      </div>
    );
  }

  const pool = status?.pool;
  const disabled = busyAction !== null;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Compact numeric strip + Batch size */}
      <section className="bg-white border border-[#e4e4e7] rounded-lg grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#e4e4e7]">
        <div className="p-4">
          <p className="text-xs text-[#71717a]">Matches</p>
          <p className="mt-1 text-xl font-semibold text-[#18181b] tabular-nums">
            {pool?.totalMatches ?? 0}
          </p>
        </div>

        <div className="p-4">
          <p className="text-xs text-[#71717a]">Sent</p>
          <p className="mt-1 text-xl font-semibold text-[#18181b] tabular-nums">
            {pool?.alreadySentCount ?? 0}
          </p>
        </div>

        <div className="p-4">
          <p className="text-xs text-[#71717a]">Staged</p>
          <p className="mt-1 text-xl font-semibold text-[#18181b] tabular-nums">
            {pool?.remainingUnsentCount ?? 0}
          </p>
        </div>

        <div className="p-4 flex flex-col justify-between">
          <label htmlFor={batchSelectId} className="text-xs text-[#71717a]">
            Batch size
          </label>
          <select
            id={batchSelectId}
            name="staged_batch_size"
            value={status?.stagedBatchSize ?? 3}
            disabled={disabled}
            onChange={(e) => void handleBatchSizeChange(Number(e.target.value))}
            className="mt-1 w-full min-h-[36px] px-2.5 py-1 text-base sm:text-sm font-medium bg-white text-[#18181b] border border-[#d4d4d8] rounded-md"
          >
            {Array.from({ length: 10 }, (_, idx) => idx + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Action buttons + inline feedback */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={disabled}
            onClick={() => void handleSendInitial()}
            className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-[#18181b] hover:bg-[#27272a] disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {busyAction === 'initial' ? 'Sending…' : 'Send Initial Alert'}
          </button>

          <button
            type="button"
            disabled={disabled}
            onClick={() => void handleSimulateNew()}
            className="min-h-[40px] px-4 py-2 text-sm font-medium text-[#18181b] bg-white hover:bg-[#f4f4f5] border border-[#d4d4d8] disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {busyAction === 'simulate' ? 'Simulating…' : 'Simulate New Listings'}
          </button>

          <button
            type="button"
            disabled={disabled}
            onClick={() => void handleRunScrape()}
            className="min-h-[40px] px-4 py-2 text-sm font-medium text-[#18181b] bg-white hover:bg-[#f4f4f5] border border-[#d4d4d8] disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed tabular-nums"
          >
            {busyAction === 'scrape'
              ? scrapeProgress
                ? `Scraping ${scrapeProgress.current}/${scrapeProgress.total}…`
                : 'Scraping…'
              : 'Run Live Scrape'}
          </button>

          <button
            type="button"
            disabled={disabled}
            onClick={() => setConfirmReset((v) => !v)}
            className="min-h-[40px] px-3.5 py-2 text-sm text-[#71717a] hover:text-[#18181b] hover:bg-[#f4f4f5] border border-[#e4e4e7] disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed sm:ml-auto"
          >
            Reset Alerts
          </button>
        </div>

        {/* Inline reset confirmation (no native window.confirm) */}
        {confirmReset && (
          <div className="p-3 bg-white border border-[#d4d4d8] rounded-md flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              <span className="text-sm text-[#18181b]">Reset sent alert history?</span>
              <label
                htmlFor={clearOutboxId}
                className="inline-flex items-center gap-2 text-xs text-[#71717a] cursor-pointer"
              >
                <input
                  id={clearOutboxId}
                  type="checkbox"
                  checked={clearOutboxOnReset}
                  onChange={(e) => setClearOutboxOnReset(e.target.checked)}
                  className="h-4 w-4 accent-[#18181b]"
                />
                Also clear outbox
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={disabled}
                onClick={() => setConfirmReset(false)}
                className="min-h-[34px] px-3 text-xs text-[#71717a] hover:text-[#18181b] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => void handleConfirmReset()}
                className="min-h-[34px] px-3 text-xs font-medium text-white bg-[#18181b] hover:bg-[#27272a] rounded cursor-pointer"
              >
                {busyAction === 'reset' ? 'Resetting…' : 'Confirm'}
              </button>
            </div>
          </div>
        )}

        {/* Minimal inline feedback line */}
        {feedback && (
          <div
            role={feedback.isError ? 'alert' : 'status'}
            aria-live={feedback.isError ? 'assertive' : 'polite'}
            className="px-3.5 py-2.5 bg-white border border-[#e4e4e7] rounded-md flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <span className={feedback.isError ? 'text-[#b91c1c]' : 'text-[#18181b]'}>
              {feedback.text}
            </span>
            {feedback.outboxId && (
              <button
                type="button"
                onClick={() => onOpenOutboxEmail(feedback.outboxId!)}
                className="text-sm font-medium text-[#18181b] underline underline-offset-4 hover:text-[#71717a] cursor-pointer"
              >
                View in Outbox
              </button>
            )}
          </div>
        )}
      </section>

      {/* Sources table */}
      <section className="bg-white border border-[#e4e4e7] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[#e4e4e7] flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-[#18181b]">Sources</h2>
          {sourcesData && (
            <span className="text-xs text-[#71717a] tabular-nums">
              {sourcesData.totals.activeListings} active · {sourcesData.totals.wholeUnit}{' '}
              whole, {sourcesData.totals.perBed} per-bed
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <caption className="visually-hidden">UW housing direct source health</caption>
            <thead>
              <tr className="border-b border-[#e4e4e7] bg-[#fafafa] text-xs font-medium text-[#71717a]">
                <th scope="col" className="py-2.5 px-4 font-medium">
                  Source
                </th>
                <th scope="col" className="py-2.5 px-4 font-medium">
                  Status
                </th>
                <th scope="col" className="py-2.5 px-4 font-medium text-right">
                  Active
                </th>
                <th scope="col" className="py-2.5 px-4 font-medium text-right">
                  Last run
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e4e4e7]">
              {(sourcesData?.sources ?? []).map((src) => {
                const info = getSourceStatusInfo(src);
                return (
                  <tr key={src.id} className="hover:bg-[#fafafa]">
                    <th scope="row" className="py-2.5 px-4 font-normal text-[#18181b]">
                      {src.name}
                    </th>
                    <td className="py-2.5 px-4 text-[#71717a]">
                      <span className="inline-flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={`inline-block w-1.5 h-1.5 rounded-full ${info.dotClass}`}
                        />
                        <span>{info.label}</span>
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-[#18181b]">
                      {src.active_listings_count}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-[#71717a]">
                      {formatRelativeTime(src.last_run_at)}
                    </td>
                  </tr>
                );
              })}
              {sourcesData && sourcesData.sources.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-6 px-4 text-center text-[#71717a]">
                    No sources configured.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
