import React, { useId, useState } from 'react';
import { ApiError, api, getSafeSameOriginVerifyUrl, maskEmail } from '../api';

interface SignInViewProps {
  initialNotice?: string | null;
  onBrowseListings?: () => void;
}

export function SignInView({ initialNotice, onBrowseListings }: SignInViewProps) {
  const emailId = useId();
  const errorId = useId();

  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [fieldInvalid, setFieldInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentInfo, setSentInfo] = useState<{
    email: string;
    message: string;
    safeVerifyUrl: string | null;
  } | null>(null);

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    setFieldInvalid(e.currentTarget.matches(':user-invalid') || !e.currentTarget.checkValidity());
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setEmail(e.target.value);
    if (fieldInvalid) {
      setFieldInvalid(false);
    }
    if (error) {
      setError(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const emailInput = form.elements.namedItem('email') as HTMLInputElement | null;

    if (emailInput && !emailInput.checkValidity()) {
      setFieldInvalid(true);
      emailInput.focus();
      setError('Enter a valid email address.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const trimmed = email.trim();
      const res = await api.requestMagicLink(trimmed);
      const safeVerifyUrl = getSafeSameOriginVerifyUrl(res.devVerifyUrl);
      if (!safeVerifyUrl && res.deliveryStatus === 'failed') {
        setError('Unable to deliver sign-in email.');
        return;
      }
      setSentInfo({
        email: trimmed,
        message: safeVerifyUrl ? 'Sign-in link ready.' : 'Check your email for a sign-in link.',
        safeVerifyUrl,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to send sign-in link.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main
      id="content"
      tabIndex={-1}
      className="min-h-screen flex items-center justify-center p-4 sm:p-6 bg-[#fafafa]"
    >
      <div className="w-full max-w-sm bg-white border border-[#e4e4e7] rounded-lg p-6 sm:p-8">
        <h1 className="text-lg font-semibold tracking-tight text-[#18181b]">
          UW Housing Alerts
        </h1>

        {initialNotice && !sentInfo && (
          <p role="status" className="mt-3 text-sm text-[#71717a]">
            {initialNotice}
          </p>
        )}

        {!sentInfo ? (
          <form onSubmit={handleSubmit} method="post" noValidate className="mt-6 space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor={emailId}
                className="block text-sm font-medium text-[#18181b]"
              >
                Email
              </label>
              <input
                id={emailId}
                name="email"
                type="email"
                autoComplete="email"
                enterKeyHint="go"
                required
                value={email}
                onChange={handleInputChange}
                onBlur={handleBlur}
                aria-invalid={fieldInvalid ? 'true' : undefined}
                aria-describedby={error ? errorId : undefined}
                placeholder="you@uw.edu"
                className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm bg-white text-[#18181b] placeholder:text-[#a1a1aa] border border-[#d4d4d8] rounded-md"
              />
            </div>

            {error && (
              <p
                id={errorId}
                role="alert"
                className="text-sm text-[#b91c1c]"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-[44px] px-4 py-2 text-sm font-medium text-white bg-[#18181b] hover:bg-[#27272a] disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {submitting ? 'Continuing…' : 'Continue'}
            </button>
          </form>
        ) : (
          <div className="mt-6 space-y-4" aria-live="polite">
            <div className="p-3.5 rounded-md bg-[#fafafa] border border-[#e4e4e7] space-y-1">
              <p className="text-sm font-medium text-[#18181b]">{sentInfo.message}</p>
              <p className="text-xs text-[#71717a]">{maskEmail(sentInfo.email)}</p>
            </div>

            {sentInfo.safeVerifyUrl && (
              <a
                href={sentInfo.safeVerifyUrl}
                className="flex items-center justify-center w-full min-h-[44px] px-4 py-2 text-sm font-medium text-white bg-[#18181b] hover:bg-[#27272a] rounded-md transition-colors"
              >
                Verify &amp; Sign In
              </a>
            )}

            <button
              type="button"
              onClick={() => {
                setSentInfo(null);
                setError(null);
              }}
              className="w-full min-h-[40px] px-3 py-2 text-sm text-[#71717a] hover:text-[#18181b] transition-colors cursor-pointer"
            >
              Use another email
            </button>
          </div>
        )}

        {onBrowseListings && (
          <div className="mt-5 pt-4 border-t border-[#e4e4e7]">
            <button
              type="button"
              onClick={onBrowseListings}
              className="w-full min-h-[38px] px-3 py-1.5 text-sm text-[#71717a] hover:text-[#18181b] transition-colors cursor-pointer"
            >
              Browse listings
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
