import { useState, type FormEvent } from "react";
import { errorMessage, login, type AuthUser } from "../lib/tauri";

interface LoginViewProps {
  onSignedIn: (user: AuthUser) => void;
}

/**
 * Full-screen browser-mode sign-in card. The server owns accounts; this
 * component only submits credentials and surfaces the error text.
 */
export function LoginView({ onSignedIn }: LoginViewProps) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) {
      return;
    }
    const data = new FormData(event.currentTarget);
    const user = String(data.get("username") ?? "").trim();
    const password = String(data.get("password") ?? "");
    if (user === "" || password === "") {
      setError("Enter your username and password.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      const account = await login(user, password);
      onSignedIn(account);
    } catch (cause: unknown) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-screen">
      <form className="login-card" onSubmit={(event) => void onSubmit(event)}>
        <div className="login-brand">
          <span className="app-title">darkn</span>
          <p>Sign in to your projects</p>
        </div>
        <label className="login-field">
          <span>Username or email</span>
          <input
            name="username"
            type="text"
            autoComplete="username"
            autoFocus
            disabled={busy}
            required
          />
        </label>
        <label className="login-field">
          <span>Password</span>
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            disabled={busy}
            required
          />
        </label>
        {error !== "" && (
          <p className="login-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="primary login-submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}