import { IconBrandGoogleFilled, IconBrandOpenai } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import type { SignInProvider } from "../../SettingsBackend.ts";
import { Input } from "./input.tsx";
import { PillLogo } from "./pill-logo.tsx";
const desktopAuthCopy = {
  verificationTitle: "Two-step verification",
  codePlaceholder: "Authentication code",
  codeRequired: "Enter the code from your authenticator.",
  verifyCode: "Verify code",
  verifyingCode: "Verifying…",
  backToSignIn: "Back to sign in",
} as const;
interface SignInFormProps {
  onPasswordSignIn: (email: string, password: string) => Promise<"signed-in" | "two-factor">;
  onVerifyCode: (email: string, password: string, code: string) => Promise<void>;
  onSignedIn: () => Promise<void> | void;
  onUseBrowser: (provider: SignInProvider) => void | Promise<void>;
  onMagicLink: (email: string) => Promise<void>;
  magicLinkSentEmail: string | null;
  onMagicLinkBack: () => void;
  onLocalDevSignIn?: () => Promise<void>;
}
function SignInForm({
  onPasswordSignIn,
  onVerifyCode,
  onSignedIn,
  onUseBrowser,
  onMagicLink,
  magicLinkSentEmail,
  onMagicLinkBack,
  onLocalDevSignIn,
}: SignInFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState<"magic-link" | "password">("magic-link");
  const [twoFactorPending, setTwoFactorPending] = useState(false);
  const [twoFactorCode, setTwoFactorCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const twoFactorCodeRef = useRef<HTMLInputElement | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string | undefined;
    password?: string | undefined;
  }>({});
  useEffect(() => {
    if (!magicLinkSentEmail) emailRef.current?.focus();
  }, [magicLinkSentEmail]);
  useEffect(() => {
    if (twoFactorPending) twoFactorCodeRef.current?.focus();
  }, [twoFactorPending]);

  const devSignInAvailable = Boolean(onLocalDevSignIn);
  async function signInAsLocalDev() {
    if (submitting || !onLocalDevSignIn) return;
    setError(null);
    setSubmitting(true);
    try {
      await onLocalDevSignIn();
      await onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const trimmedEmail = email.trim();
    const nextFieldErrors: { email?: string; password?: string } = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      nextFieldErrors.email = "Enter an email like you@example.com";
    }
    if (authMode === "password" && !twoFactorPending && !password) {
      nextFieldErrors.password = "Enter a password";
    }
    setFieldErrors(nextFieldErrors);
    if (nextFieldErrors.email || nextFieldErrors.password) {
      (nextFieldErrors.email ? emailRef : passwordRef).current?.focus();
      return;
    }
    if (twoFactorPending && !/^\d{6,8}$/.test(twoFactorCode)) {
      setError(desktopAuthCopy.codeRequired);
      twoFactorCodeRef.current?.focus();
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      if (authMode === "magic-link") {
        await onMagicLink(email.trim());
        return;
      }
      if (twoFactorPending) {
        await onVerifyCode(trimmedEmail, password, twoFactorCode);
        setPassword("");
        setTwoFactorCode("");
        setTwoFactorPending(false);
        await onSignedIn();
        return;
      }
      const result = await onPasswordSignIn(trimmedEmail, password);
      if (result === "two-factor") {
        setTwoFactorPending(true);
        setTwoFactorCode("");
        return;
      }
      await onSignedIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (magicLinkSentEmail) {
    return (
      <div className="signin signin-success" aria-live="polite">
        <div className="signin-title">Check your email</div>
        <p className="signin-success-copy">
          {"We sent a sign-in link to "}
          <strong>{magicLinkSentEmail}</strong>
          {"."}
        </p>
        <button type="button" className="signin-alt signin-mode-link" onClick={onMagicLinkBack}>
          Back
        </button>
      </div>
    );
  }

  return (
    <form className="signin" onSubmit={onSubmit} noValidate>
      <PillLogo className="signin-mark" />
      <div className="signin-title">
        {twoFactorPending ? desktopAuthCopy.verificationTitle : "Welcome to Clips"}
      </div>
      {!twoFactorPending ? (
        <>
          <div className="signin-subtitle">
            Record your screen, camera, and mic. Share a link the moment you stop.
          </div>
          <div className="signin-providers">
            <button
              type="button"
              className="signin-provider"
              onClick={() => void onUseBrowser("google")}
              aria-description="Comes back to Clips to finish sign-in"
            >
              <IconBrandGoogleFilled size={16} aria-hidden />
              Continue with Google
            </button>
            <button
              type="button"
              className="signin-provider"
              onClick={() => void onUseBrowser("chatgpt")}
              aria-description="Comes back to Clips to finish sign-in"
            >
              <IconBrandOpenai size={16} aria-hidden />
              Continue with ChatGPT
            </button>
          </div>
          <div className="signin-divider">
            <span>or</span>
          </div>
        </>
      ) : null}
      <div data-tw-surface className="grid w-full gap-2">
        {twoFactorPending ? (
          <Input
            ref={twoFactorCodeRef}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label={desktopAuthCopy.codePlaceholder}
            placeholder={desktopAuthCopy.codePlaceholder}
            className="h-9 text-sm"
            value={twoFactorCode}
            onChange={(e) => {
              setTwoFactorCode(e.target.value.replace(/\D/g, "").slice(0, 8));
              setError(null);
            }}
          />
        ) : (
          <>
            <Input
              ref={emailRef}
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              className="h-9 text-sm"
              value={email}
              aria-invalid={fieldErrors.email ? true : undefined}
              onChange={(e) => {
                setEmail(e.target.value);
                setError(null);
                setFieldErrors((current) => ({
                  ...current,
                  email: undefined,
                }));
              }}
            />
            {fieldErrors.email ? (
              <p className="text-xs text-destructive">{fieldErrors.email}</p>
            ) : null}
            {authMode === "password" ? (
              <>
                <Input
                  ref={passwordRef}
                  type="password"
                  autoComplete="current-password"
                  placeholder="Password"
                  className="h-9 text-sm"
                  value={password}
                  aria-invalid={fieldErrors.password ? true : undefined}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setError(null);
                    setFieldErrors((current) => ({
                      ...current,
                      password: undefined,
                    }));
                  }}
                />
                {fieldErrors.password ? (
                  <p className="text-xs text-destructive">{fieldErrors.password}</p>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </div>
      {error ? <div className="error-banner">{error}</div> : null}
      <button
        type="submit"
        className="primary start"
        disabled={
          submitting ||
          !email ||
          (authMode === "password" && !password) ||
          (twoFactorPending && !twoFactorCode)
        }
      >
        {submitting
          ? twoFactorPending
            ? desktopAuthCopy.verifyingCode
            : authMode === "magic-link"
              ? "Sending…"
              : "Signing in…"
          : twoFactorPending
            ? desktopAuthCopy.verifyCode
            : authMode === "magic-link"
              ? "Continue"
              : "Sign in"}
      </button>
      {twoFactorPending ? (
        <button
          type="button"
          className="signin-alt signin-mode-link"
          onClick={() => {
            setError(null);
            setTwoFactorPending(false);
            setTwoFactorCode("");
            setPassword("");
          }}
        >
          {desktopAuthCopy.backToSignIn}
        </button>
      ) : null}
      {!twoFactorPending ? (
        <>
          <button
            type="button"
            className="signin-alt signin-mode-link"
            onClick={() => {
              setError(null);
              setAuthMode((current) => (current === "magic-link" ? "password" : "magic-link"));
            }}
          >
            {authMode === "magic-link" ? "Use a password instead" : "Use a sign-in link instead"}
          </button>
          {devSignInAvailable ? (
            <button
              type="button"
              className="signin-alt signin-mode-link"
              onClick={signInAsLocalDev}
              disabled={submitting}
            >
              Continue as the dev account
            </button>
          ) : null}
        </>
      ) : null}
    </form>
  );
}

interface SignInPageProps extends SignInFormProps {
  serverHost: string;
  serverReachable: boolean;
  onChangeServer: () => void;
  error?: string | null;
}
export function SignInPage({
  serverHost,
  serverReachable,
  onChangeServer,
  error,
  ...form
}: SignInPageProps) {
  return (
    <div className="app">
      {error ? <div className="error-banner">{error}</div> : null}
      <SignInForm {...form} />
      <div className="footer">
        <span>{serverReachable ? serverHost : `Can’t reach ${serverHost}`}</span>
        <a className="footer-link" onClick={onChangeServer}>
          Change server
        </a>
      </div>
    </div>
  );
}
