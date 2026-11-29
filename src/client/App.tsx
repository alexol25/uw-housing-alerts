import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutedBuilding, SavedCriteria } from '../shared/types';
import {
  type AppConfig,
  type AuthUser,
  ApiError,
  api,
  maskEmail,
  setCsrfToken,
  setUnauthorizedHandler,
} from './api';
import { CriteriaTab } from './components/CriteriaTab';
import { OutboxTab } from './components/OutboxTab';
import { SignInView } from './components/SignInView';
import { TestAlertsTab } from './components/TestAlertsTab';

type TabId = 'criteria' | 'test' | 'outbox';

const TAB_TITLES: Record<TabId, string> = {
  criteria: 'Criteria · UW Housing Alerts',
  test: 'Test Alerts · UW Housing Alerts',
  outbox: 'Outbox · UW Housing Alerts',
};

export function App() {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [criteria, setCriteria] = useState<SavedCriteria | null>(null);
  const [mutedBuildings, setMutedBuildings] = useState<MutedBuilding[]>([]);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('criteria');
  const [outboxFocusId, setOutboxFocusId] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

  const clearClientSession = useCallback((notice?: string) => {
    setCsrfToken(null);
    setUser(null);
    setCriteria(null);
    setMutedBuildings([]);
    setOutboxFocusId(null);
    if (notice) setAuthNotice(notice);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearClientSession('Session expired. Sign in again.');
    });
    return () => setUnauthorizedHandler(null);
  }, [clearClientSession]);

  useEffect(() => {
    let cancelled = false;

    const loadSession = async () => {
      try {
        const res = await api.getMe();
        if (cancelled) return;
        setConfig(res.config);
        if (res.authenticated && res.user && res.criteria) {
          setCsrfToken(res.csrfToken);
          setUser(res.user);
          setCriteria(res.criteria);
          setMutedBuildings(res.mutedBuildings ?? []);
          setAuthNotice(null);
        } else {
          setCsrfToken(null);
          setUser(null);
          setCriteria(null);
          setMutedBuildings([]);
        }
      } catch {
        if (!cancelled) {
          setUser(null);
          setCriteria(null);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          if (window.location.search.includes('verified=1')) {
            window.history.replaceState({}, '', window.location.pathname);
          }
        }
      }
    };

    void loadSession();
    return () => {
      cancelled = true;
    };
  }, []);

  const tabs = useMemo(() => {
    const list: { id: TabId; label: string }[] = [{ id: 'criteria', label: 'Criteria' }];
    if (config?.testControlsEnabled !== false) {
      list.push({ id: 'test', label: 'Test Alerts' });
    }
    list.push({ id: 'outbox', label: 'Outbox' });
    return list;
  }, [config?.testControlsEnabled]);

  useEffect(() => {
    if (!user) {
      document.title = 'Sign In · UW Housing Alerts';
    } else {
      document.title = TAB_TITLES[activeTab];
    }
  }, [user, activeTab]);

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = tabs.length - 1;

    if (nextIndex !== null) {
      e.preventDefault();
      const nextTab = tabs[nextIndex];
      if (nextTab) {
        setActiveTab(nextTab.id);
        tabRefs.current[nextTab.id]?.focus();
      }
    }
  };

  const handleResume = async () => {
    setResuming(true);
    try {
      const res = await api.resumeAccount();
      setUser((prev) => (prev ? { ...prev, status: res.status } : prev));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearClientSession('Session expired. Sign in again.');
      }
    } finally {
      setResuming(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await api.logout();
    } catch {
      // Proceed with local session cleanup regardless of network result
    } finally {
      clearClientSession();
      window.location.replace('/');
    }
  };

  const handleOpenOutboxEmail = useCallback((outboxId: string) => {
    setOutboxFocusId(outboxId);
    setActiveTab('outbox');
  }, []);

  if (loading) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-[#fafafa]">
        <p className="text-sm text-[#71717a]">Loading…</p>
      </main>
    );
  }

  if (!user || !criteria) {
    return <SignInView initialNotice={authNotice} />;
  }

  const isPaused = user.status === 'paused' || user.status === 'unsubscribed';

  return (
    <div className="min-h-screen bg-[#fafafa] text-[#18181b] flex flex-col">
      <a
        href="#content"
        className="visually-hidden fixed top-2 left-2 z-50 px-3 py-2 text-sm font-medium bg-[#18181b] text-white rounded-md"
      >
        Skip to content
      </a>

      <header className="bg-white border-b border-[#e4e4e7]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-2.5 sm:py-0">
          <div className="sm:h-14 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
            <h1 className="text-sm font-semibold tracking-tight text-[#18181b] shrink-0">
              UW Housing Alerts
            </h1>

            <div className="flex items-center gap-3 min-w-0 sm:order-3">
              <span className="text-xs text-[#71717a] truncate max-w-[150px] sm:max-w-[200px]">
                {maskEmail(user.email)}
              </span>
              <button
                type="button"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
                className="text-xs font-medium text-[#18181b] hover:text-[#71717a] transition-colors shrink-0 cursor-pointer disabled:opacity-50"
              >
                {signingOut ? 'Signing out…' : 'Sign out'}
              </button>
            </div>

            <nav aria-label="Primary" className="w-full sm:w-auto sm:order-2">
              <div
                role="tablist"
                aria-label="Sections"
                className="flex items-center gap-1"
              >
                {tabs.map((tab, idx) => {
                  const selected = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        tabRefs.current[tab.id] = el;
                      }}
                      id={`tab-${tab.id}`}
                      role="tab"
                      type="button"
                      aria-selected={selected}
                      aria-controls={`panel-${tab.id}`}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => setActiveTab(tab.id)}
                      onKeyDown={(e) => handleTabKeyDown(e, idx)}
                      className={`flex-1 sm:flex-none min-h-[36px] sm:min-h-[34px] px-2 sm:px-3 py-1.5 text-sm rounded-md transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[#f4f4f5] text-[#18181b] font-medium'
                          : 'text-[#71717a] hover:text-[#18181b]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </nav>
          </div>
        </div>
      </header>

      {isPaused && (
        <div
          role="status"
          className="bg-[#f4f4f5] border-b border-[#e4e4e7]"
        >
          <div className="max-w-5xl mx-auto px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3">
            <span className="text-sm text-[#18181b]">Paused</span>
            <button
              type="button"
              disabled={resuming}
              onClick={() => void handleResume()}
              className="min-h-[32px] px-3 py-1 text-xs font-medium text-white bg-[#18181b] hover:bg-[#27272a] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
            >
              {resuming ? 'Resuming…' : 'Resume'}
            </button>
          </div>
        </div>
      )}

      <main
        id="content"
        tabIndex={-1}
        className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-6"
      >
        {activeTab === 'criteria' && (
          <div
            id="panel-criteria"
            role="tabpanel"
            aria-labelledby="tab-criteria"
          >
            <CriteriaTab
              initialCriteria={criteria}
              mutedBuildings={mutedBuildings}
              onSaved={(updated, _preview, nextMuted) => {
                setCriteria(updated);
                setMutedBuildings(nextMuted);
              }}
              onMutedBuildingsChange={(nextIds, nextMuted) => {
                setMutedBuildings(nextMuted);
                setCriteria((prev) =>
                  prev ? { ...prev, muted_building_ids: nextIds } : prev,
                );
              }}
            />
          </div>
        )}

        {activeTab === 'test' && (
          <div
            id="panel-test"
            role="tabpanel"
            aria-labelledby="tab-test"
          >
            <TestAlertsTab onOpenOutboxEmail={handleOpenOutboxEmail} />
          </div>
        )}

        {activeTab === 'outbox' && (
          <div
            id="panel-outbox"
            role="tabpanel"
            aria-labelledby="tab-outbox"
          >
            <OutboxTab initialSelectedId={outboxFocusId} />
          </div>
        )}
      </main>
    </div>
  );
}
