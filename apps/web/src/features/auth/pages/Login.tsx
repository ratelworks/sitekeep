import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { api } from "../../../shared/api/api";
import { useAuth } from "../../../app/context/auth";
import { BrandMark, BrandName } from "../../../shared/ui/BrandMark";
import { CompanyFooter } from "../../../shared/ui/CompanyFooter";
import { securityApi } from "../../../shared/api/api-security";
import { TwoFactorSignInStep } from "../components/TwoFactor";
import { PrivacyNoticePanel, noticeBlocks, noticeVersion, usePrivacyNotice } from "../components/PrivacyNotice";
import type { OidcButtonDto } from "@sitekeep/shared";

/** Sign-in page messages for the `authError` codes of the Google and OpenID Connect callbacks. */
const AUTH_ERRORS: Record<string, string> = {
  account_not_allowed: "login.errors.accountNotAllowed",
  google_cancelled: "login.errors.googleCancelled",
  google_disabled: "login.errors.googleDisabled",
  invitation_email_mismatch: "login.errors.invitationEmailMismatch",
  oidc_disabled: "login.errors.oidcDisabled",
  oidc_cancelled: "login.errors.oidcCancelled",
  oidc_failed: "login.errors.oidcFailed",
  oidc_invalid_state: "login.errors.oidcFailed",
  oidc_no_email: "login.errors.oidcNoEmail",
  oidc_email_not_verified: "login.errors.oidcEmailNotVerified",
  oidc_domain_not_allowed: "login.errors.oidcDomainNotAllowed",
  oidc_account_not_allowed: "login.errors.oidcAccountNotAllowed",
  privacy_notice_required: "privacyNotice.required",
};

export function LoginPage() {
  const { t } = useTranslation(["auth", "common"]);
  const { login, completeSignIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [passwordEnabled, setPasswordEnabled] = useState(false);
  const [oidcProviders, setOidcProviders] = useState<OidcButtonDto[]>([]);
  /** Second step (two-factor) after the password, Google or an invitation. */
  const [step, setStep] = useState<"password" | "verify" | "enrol">("password");
  const notice = usePrivacyNotice();
  const [noticeRead, setNoticeRead] = useState(false);
  const blocked = noticeBlocks(notice, noticeRead);
  const ticked = noticeVersion(notice, noticeRead);
  const noticeQuery = ticked ? `?notice=${ticked}` : "";
  /** Google and OpenID Connect links wait for the privacy notice checkbox too. */
  const guardNotice = (e: MouseEvent) => {
    if (!blocked) return;
    e.preventDefault();
    setError(t("privacyNotice.required"));
  };

  useEffect(() => {
    api.authMethods().then(
      (methods) => {
        setGoogleEnabled(methods.google);
        setPasswordEnabled(methods.password);
        setOidcProviders(methods.oidc ?? []);
      },
      // 방법을 못 읽으면 비밀번호 칸이라도 보인다(로그인 길이 하나도 없는 화면을 만들지 않는다)
      () => setPasswordEnabled(true),
    );
    // Back from Google or an invitation with a second step waiting (the server keeps it in a cookie).
    if (new URLSearchParams(window.location.search).get("twoFactor")) {
      window.history.replaceState({}, "", "/login");
      securityApi.challenge().then(
        (c) => setStep(c.twoFactor),
        (err: Error) => setError(err.message),
      );
    }
    const code = new URLSearchParams(window.location.search).get("authError");
    if (code) {
      setError(
        AUTH_ERRORS[code]
          ? t(AUTH_ERRORS[code] as "login.errors.googleFailed")
          : code.startsWith("invitation_")
            ? t("login.errors.invitationClosed")
            : t("login.errors.googleFailed"),
      );
      window.history.replaceState({}, "", "/login");
    }
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await login(email, password, noticeVersion(notice, noticeRead));
      if (result !== "done") setStep(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login cask-login">
      <div className="cask-login-panel">
        {/* 제품 이름 = 로고 글(ux-guide T-13 · 대표 2026-12-14 "로고 없이 CASK만") */}
        <Link className="cask-logo" to="/">
          <BrandMark size={32} />
          <BrandName />
        </Link>
        {step === "password" && (
          <div className="cask-login-heading">
            <h1>{t("login.title")}</h1>
            <p>{t("login.description")}</p>
          </div>
        )}

        {step !== "password" ? (
          <TwoFactorSignInStep
            mode={step}
            onSignedIn={(u) => completeSignIn(u, password)}
            onCancel={() => {
              setStep("password");
              setPassword("");
              setError(null);
            }}
          />
        ) : (
          <>
            {error && (
              <div className="login-error" role="alert">
                {error}
              </div>
            )}
            <PrivacyNoticePanel notice={notice} accepted={noticeRead} onAccepted={setNoticeRead} disabled={busy} />
            {(googleEnabled || oidcProviders.length > 0) && (
              <div className="login-providers">
                {googleEnabled && (
                  <a className="login-google" href={`/api/v1/auth/google${noticeQuery}`} aria-disabled={blocked || undefined} onClick={guardNotice}>
                    <GoogleIcon />
                    {t("login.actions.google")}
                  </a>
                )}
                {oidcProviders.map((p) => (
                  <a
                    key={p.id}
                    className="login-google login-oidc"
                    href={`/api/v1/auth/oidc/${encodeURIComponent(p.id)}/start${noticeQuery}`}
                    aria-disabled={blocked || undefined}
                    onClick={guardNotice}
                  >
                    <OidcIcon color={p.color} />
                    {p.label}
                  </a>
                ))}
              </div>
            )}
            {/* 비밀번호 로그인은 서버가 열어 둘 때만(CDE_PASSWORD_LOGIN — CASK 는 off, Google 만) */}
            {passwordEnabled && (
              <form className="login-form" onSubmit={submit}>
                <label htmlFor="email">{t("login.fields.email")}</label>
                <input
                  id="email"
                  type="email"
                  autoComplete="username"
                  placeholder={t("login.emailPlaceholder")}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={busy}
                  required
                />
                <label htmlFor="password">{t("common:fields.password")}</label>
                <div className="login-password">
                  <input
                    id="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    placeholder={t("login.passwordPlaceholder")}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={busy}
                    required
                  />
                  <button
                    type="button"
                    className="login-password-toggle"
                    onClick={() => setShowPassword((shown) => !shown)}
                    aria-label={showPassword ? t("password.hide") : t("password.show")}
                  >
                    {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
                <button className="primary login-submit" disabled={busy || blocked}>
                  {busy ? <><span className="login-spinner" /> {t("login.signingIn")}</> : t("login.actions.signIn")}
                </button>
              </form>
            )}
          </>
        )}
      </div>
      <CompanyFooter />
    </main>
  );
}


export function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285f4" d="M21.6 12.2c0-.7-.1-1.5-.2-2.2H12v4.3h5.4a4.6 4.6 0 0 1-2 3v2.8h3.5c2-1.9 2.7-4.6 2.7-7.9Z" />
      <path fill="#34a853" d="M12 22c2.7 0 5-.9 6.9-2.4l-3.5-2.8c-.9.6-2.1 1-3.4 1-2.6 0-4.8-1.8-5.6-4.2H2.8v2.9A10.4 10.4 0 0 0 12 22Z" />
      <path fill="#fbbc05" d="M6.4 13.6A6.2 6.2 0 0 1 6.1 12c0-.6.1-1.1.3-1.6v-3H2.8A10 10 0 0 0 1.7 12c0 1.7.4 3.2 1.1 4.6l3.6-3Z" />
      <path fill="#ea4335" d="M12 6.2c1.5 0 2.8.5 3.8 1.5l3-3A10 10 0 0 0 2.8 7.4l3.6 3C7.2 8 9.4 6.2 12 6.2Z" />
    </svg>
  );
}

/** A key in the provider's colour (OpenID Connect buttons). */
function OidcIcon({ color }: { color: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="8" cy="12" r="4.5" fill="none" stroke={color} strokeWidth="2.2" />
      <path d="M12.5 12H21M18 12v3.5M15.5 12v2.5" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}




function EyeIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.5" /></svg>;
}

function EyeOffIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18M10.6 6.1c.5-.1.9-.1 1.4-.1 6 0 9.5 6 9.5 6a17 17 0 0 1-2.1 2.8M6.2 6.3C3.8 8 2.5 12 2.5 12s3.5 6 9.5 6c1.4 0 2.7-.3 3.8-.8M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>;
}
