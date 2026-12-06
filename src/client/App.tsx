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
import { BrowseTab } from './components/BrowseTab';
import { CriteriaTab } from './components/CriteriaTab';
import { OutboxTab } from './components/OutboxTab';
import { SignInView } from './components/SignInView';
import { TestAlertsTab } from './components/TestAlertsTab';

type TabId = 'browse' | 'criteria' | 'test' | 'outbox';

const TAB_TITLES: Record<TabId, string> = {
  browse: 'Browse · UW Housing Alerts',
  criteria: 'New Housing Alert · UW Housing Alerts',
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
  const [showSignIn, setShowSignIn] = useState(false);
  const [outboxFocusId, setOutboxFocusId] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

  const clearClientSession = useCallback((notice?: string) => {
    setCsrfToken(null);
    setUser(null);
    setCriteria(null);
    setMutedBuildings([]);
    setOutboxFocusId(null);
    setAuthNotice(notice ?? null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearClientSession('Session expired. Sign in again.');
      setShowSignIn(true);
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
          setShowSignIn(false);
          setActiveTab('criteria');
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
          setMutedBuildings([]);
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

  const testControlsEnabled = config?.testControlsEnabled === true;

  const tabs = useMemo(() => {
    const list: { id: TabId; label: string }[] = [
      { id: 'browse', label: 'Browse' },
      { id: 'criteria', label: 'New Housing Alert' },
    ];
    if (testControlsEnabled) {
      list.push({ id: 'test', label: 'Test Alerts' });
    }
    list.push({ id: 'outbox', label: 'Outbox' });
    return list;
  }, [testControlsEnabled]);

  const resolvedTab: TabId =
    activeTab === 'test' && !testControlsEnabled ? 'criteria' : activeTab;

  useEffect(() => {
    if (activeTab === 'test' && !testControlsEnabled) {
      setActiveTab('criteria');
    }
  }, [activeTab, testControlsEnabled]);

  useEffect(() => {
    if (!user) {
      document.title = showSignIn
        ? 'Sign In · UW Housing Alerts'
        : 'Browse · UW Housing Alerts';
    } else {
      document.title = TAB_TITLES[resolvedTab];
    }
  }, [user, resolvedTab, showSignIn]);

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
    setStatusBusy(true);
    try {
      const res = await api.resumeAccount();
      setUser(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearClientSession('Session expired. Sign in again.');
        setShowSignIn(true);
      }
    } finally {
      setStatusBusy(false);
    }
  };

  const handleResubscribe = async () => {
    setStatusBusy(true);
    try {
      const res = await api.resubscribeAccount();
      setUser(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearClientSession('Session expired. Sign in again.');
        setShowSignIn(true);
      }
    } finally {
      setStatusBusy(false);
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

  const handleAccountDeleted = useCallback(() => {
    clearClientSession();
    setShowSignIn(false);
  }, [clearClientSession]);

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

  // Unauthenticated view: land directly on Browse, with 1-click Sign in
  if (!user || !criteria) {
    if (showSignIn) {
      return (
        <SignInView
          initialNotice={authNotice}
          onBrowseListings={() => {
            setAuthNotice(null);
            setShowSignIn(false);
          }}
        />
      );
    }

    return (
      <div className="min-h-screen bg-[#fafafa] text-[#18181b] flex flex-col">
        <a
          href="#content"
          className="visually-hidden fixed top-2 left-2 z-50 px-3 py-2 text-sm font-medium bg-[#18181b] text-white rounded-md"
        >
          Skip to content
        </a>

        <header className="bg-white border-b border-[#e4e4e7]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
            <h1 className="text-sm font-semibold tracking-tight text-[#18181b]">
              UW Housing Alerts
            </h1>

            <button
              type="button"
              onClick={() => setShowSignIn(true)}
              className="min-h-[34px] px-3.5 py-1.5 text-xs font-medium text-white bg-[#18181b] hover:bg-[#27272a] rounded-md transition-colors cursor-pointer"
            >
              Sign in
            </button>
          </div>
        </header>

        <main
          id="content"
          tabIndex={-1}
          className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-6"
        >
          <BrowseTab mapTilesConfigured={config?.mapTilesConfigured} />
        </main>
      </div>
    );
  }

  const isUnsubscribed = user.unsubscribed || user.status === 'unsubscribed';
  const isPaused = !isUnsubscribed && (user.paused || user.status === 'paused');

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
                  const selected = resolvedTab === tab.id;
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
                      className={`flex-1 sm:flex-none min-h-[36px] sm:min-h-[34px] px-2 sm:px-3 py-1.5 text-xs sm:text-sm rounded-md transition-colors cursor-pointer whitespace-nowrap ${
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

      {isUnsubscribed && (
        <div role="status" className="bg-[#f4f4f5] border-b border-[#e4e4e7]">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3">
            <span className="text-sm text-[#18181b]">Subscription canceled</span>
            <button
              type="button"
              disabled={statusBusy}
              onClick={() => void handleResubscribe()}
              className="min-h-[32px] px-3 py-1 text-xs font-medium text-white bg-[#18181b] hover:bg-[#27272a] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
            >
              {statusBusy ? 'Resubscribing…' : 'Resubscribe'}
            </button>
          </div>
        </div>
      )}

      {isPaused && (
        <div role="status" className="bg-[#f4f4f5] border-b border-[#e4e4e7]">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3">
            <span className="text-sm text-[#18181b]">Paused</span>
            <button
              type="button"
              disabled={statusBusy}
              onClick={() => void handleResume()}
              className="min-h-[32px] px-3 py-1 text-xs font-medium text-white bg-[#18181b] hover:bg-[#27272a] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
            >
              {statusBusy ? 'Resuming…' : 'Resume'}
            </button>
          </div>
        </div>
      )}

      <main
        id="content"
        tabIndex={-1}
        className={`flex-1 w-full mx-auto px-4 sm:px-6 py-6 ${
          resolvedTab === 'browse' ? 'max-w-6xl' : 'max-w-5xl'
        }`}
      >
        {resolvedTab === 'browse' && (
          <div id="panel-browse" role="tabpanel" aria-labelledby="tab-browse">
            <BrowseTab mapTilesConfigured={config?.mapTilesConfigured} />
          </div>
        )}

        {resolvedTab === 'criteria' && (
          <div id="panel-criteria" role="tabpanel" aria-labelledby="tab-criteria">
            <CriteriaTab
              initialCriteria={criteria}
              mutedBuildings={mutedBuildings}
              userStatus={user.status}
              testControlsEnabled={testControlsEnabled}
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
              onUserUpdated={(updatedUser) => setUser(updatedUser)}
              onAccountDeleted={handleAccountDeleted}
            />
          </div>
        )}

        {resolvedTab === 'test' && testControlsEnabled && (
          <div id="panel-test" role="tabpanel" aria-labelledby="tab-test">
            <TestAlertsTab onOpenOutboxEmail={handleOpenOutboxEmail} />
          </div>
        )}

        {resolvedTab === 'outbox' && (
          <div id="panel-outbox" role="tabpanel" aria-labelledby="tab-outbox">
            <OutboxTab initialSelectedId={outboxFocusId} />
          </div>
        )}
      </main>
    </div>
  );
}
