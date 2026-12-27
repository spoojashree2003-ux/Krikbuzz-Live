import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import GooeyNav from "./GooeyNav";
import { io } from "socket.io-client";
import "./style.css";
import "./arena.css";

const TYPES = ["All", "International", "League", "Domestic", "Women"];
const API_BASE_URL = String(import.meta.env.VITE_API_BASE_URL || "")
  .trim()
  .replace(/\/+$/, "");
const API = async (path, options = {}, token = "") => {
  // A Vercel static frontend must call the separately hosted Render API.
  if (
    !API_BASE_URL &&
    import.meta.env.PROD &&
    window.location.hostname.endsWith(".vercel.app")
  ) {
    throw new Error(
      "Backend URL is not configured for this Vercel site. In Vercel → Settings → Environment Variables, set VITE_API_BASE_URL to your HTTPS Render Node service URL, then redeploy.",
    );
  }
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
  } catch (cause) {
    const target = API_BASE_URL || window.location.origin;
    throw new Error(
      `Cannot reach the Krikbuzz backend at ${target}. Make sure the Node server is running, or configure VITE_API_BASE_URL for a separately hosted frontend. (${cause?.message || "Network request failed"})`,
    );
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(data.error || `Request failed (${response.status})`);
  return data;
};
const flatten = (data) => {
  const groups = Array.isArray(data)
    ? data
    : data?.groups || data?.data?.groups || data?.typeMatches || [];
  return groups
    .flatMap((group) => {
      const seriesRows = group.series || group.seriesMatches || [];
      if (Array.isArray(seriesRows) && seriesRows.length) {
        return seriesRows.flatMap((row) => {
          const series = row.seriesAdWrapper || row;
          return (series.matches || []).map((raw) => {
            const match = raw.matchInfo
              ? { ...raw.matchInfo, ...raw.matchScore }
              : raw;
            return {
              ...match,
              id: match.id ?? match.matchId,
              group: displayText(
                group.type || group.matchType || group.group,
                "All",
              ),
              description: displayText(
                match.description || match.matchDesc,
                "Cricket match",
              ),
              seriesName: displayText(
                series.name || series.seriesName || match.series?.name,
                "Live cricket",
              ),
              format: displayText(
                match.format || match.matchFormat || match.matchType,
                "CRICKET",
              ),
              status: displayText(
                match.status || match.state || match.status_category,
                "Listed",
              ),
            };
          });
        });
      }
      return (group.matches || []).map((raw) => {
        const match = raw.matchInfo
          ? { ...raw.matchInfo, ...raw.matchScore }
          : raw;
        return {
          ...match,
          id: match.id ?? match.matchId,
          group: displayText(
            group.type || group.matchType || group.group,
            "All",
          ),
          description: displayText(
            match.description || match.matchDesc,
            "Cricket match",
          ),
          seriesName: displayText(
            group.name || group.seriesName || match.series?.name,
            "Live cricket",
          ),
          format: displayText(
            match.format || match.matchFormat || match.matchType,
            "CRICKET",
          ),
          status: displayText(
            match.status || match.state || match.status_category,
            "Listed",
          ),
        };
      });
    })
    .filter((match) => match && match.id != null);
};
const formatScore = (runs = 0, wickets = 0) => `${runs}/${wickets}`;
// Cricbuzz may return nested objects for venue/series metadata. React cannot render
// those objects directly; always convert them to a safe human-readable label.
const displayText = (value, fallback = "—") => {
  if (value == null || value === "") return fallback;
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value))
    return (
      value
        .map((item) => displayText(item, ""))
        .filter(Boolean)
        .join(" · ") || fallback
    );
  if (typeof value === "object") {
    const preferred =
      value.ground ??
      value.name ??
      value.city ??
      value.label ??
      value.title ??
      value.shortName ??
      value.short_name;
    return preferred == null ? fallback : displayText(preferred, fallback);
  }
  return fallback;
};
const venueLabel = (match) =>
  displayText(
    match?.venueInfo?.ground ??
      match?.venueInfo?.name ??
      match?.venueInfo?.city ??
      match?.venue ??
      match?.venueInfo,
    "Venue unavailable",
  );
const oversText = (balls = 0) => `${Math.floor(balls / 6)}.${balls % 6}`;
const matchStatusText = (match) =>
  `${match?.status_category || ""} ${match?.state || ""} ${match?.status || ""}`.trim();
const isCompletedMatch = (match) =>
  /completed|complete|won by|match drawn|drawn|no result|abandoned|result/i.test(
    matchStatusText(match),
  );
const isInProgressMatch = (match) =>
  !isCompletedMatch(match) &&
  (match?.status_category === "live" ||
    /live|in progress|progress|innings break|stumps|day [1-5]/i.test(
      matchStatusText(match),
    ));

function AuthScreen({ onAuth }) {
  const [mode, setMode] = useState("login");
  const [roleTab, setRoleTab] = useState("fan");
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    confirm: "",
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isSignup = mode === "signup";
  const change = (key) => (event) =>
    setForm((old) => ({ ...old, [key]: event.target.value }));
  const submit = async (event) => {
    event.preventDefault();
    setError("");
    if (isSignup && form.password !== form.confirm)
      return setError("Passwords do not match.");
    setBusy(true);
    try {
      const endpoint = isSignup ? "/api/auth/signup" : "/api/auth/login";
      const payload = isSignup
        ? {
            name: form.name.trim(),
            email: form.email.trim(),
            password: form.password,
          }
        : { email: form.email.trim(), password: form.password, role: roleTab };
      const data = await API(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      localStorage.setItem("krikbuzz-session", JSON.stringify(data));
      onAuth(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const switchMode = () => {
    setError("");
    setMode(isSignup ? "login" : "signup");
    setForm((old) => ({ ...old, password: "", confirm: "" }));
  };
  return (
    <div className={`auth-shell ${isSignup ? "auth-signup" : "auth-login"}`}>
      <div className={`auth-card ${isSignup ? "signup-mode" : "login-mode"}`}>
        <section
          className="auth-visual"
          aria-label="Krikbuzz Live cricket community"
        >
          <div className="auth-visual-grain" />
          <div className="auth-visual-top">
            <span className="auth-visual-mark">🏏</span>
            <span>
              KRIKBUZZ LIVE <i>·</i> MATCH CENTRE
            </span>
          </div>
          <div className="auth-orbit auth-orbit-one" />
          <div className="auth-orbit auth-orbit-two" />
          <div className="auth-ball-art">
            <span>🏏</span>
            <i />
          </div>
          <div className="auth-visual-copy">
            <p className="visual-kicker">YOUR CRICKET COMMUNITY</p>
            <h2>
              {isSignup ? "Welcome to the stands." : "Every ball. Every fan."}
            </h2>
            <p>
              {isSignup
                ? "Create your place in the crowd. Follow the game, share the moment and back your prediction."
                : "Stay close to every delivery. Follow live scores, talk with fans and make every match yours."}
            </p>
          </div>
          <div className="auth-feature-list">
            <span>
              <i>◉</i> Live score centre
            </span>
            <span>
              <i>✦</i> Fan conversations
            </span>
            <span>
              <i>↗</i> Match predictions
            </span>
          </div>
          <div className="auth-visual-foot">
            <span /> THE GAME IS BETTER TOGETHER
          </div>
        </section>

        <section className="auth-form-pane">
          <div className="auth-brand">
            <span className="brand-ball">🏏</span>
            <span>
              Krikbuzz <em>Live</em>
            </span>
          </div>
          <p className="eyebrow auth-eyebrow">
            {isSignup ? "JOIN THE COMMUNITY" : "WELCOME BACK"}
          </p>
          <h1>
            {isSignup ? "Create your fan account" : "Sign in to the match"}
          </h1>
          <p className="auth-subtitle">
            {isSignup
              ? "One account. Every match. All the fans."
              : "Your cricket world is right where you left it."}
          </p>

          {!isSignup && (
            <div className="auth-tabs" role="tablist" aria-label="Account type">
              <button
                type="button"
                className={roleTab === "fan" ? "active" : ""}
                onClick={() => setRoleTab("fan")}
                role="tab"
                aria-selected={roleTab === "fan"}
              >
                👤 Fan
              </button>
              <button
                type="button"
                className={roleTab === "admin" ? "active" : ""}
                onClick={() => setRoleTab("admin")}
                role="tab"
                aria-selected={roleTab === "admin"}
              >
                🔐 Admin
              </button>
            </div>
          )}

          <form onSubmit={submit} className="auth-form">
            {isSignup && (
              <label className="auth-field">
                <span>Full name</span>
                <input
                  value={form.name}
                  onChange={change("name")}
                  placeholder=" "
                  autoComplete="name"
                  required
                />
              </label>
            )}
            <label className="auth-field">
              <span>{isSignup ? "Email address" : "Email or username"}</span>
              <input
                value={form.email}
                onChange={change("email")}
                placeholder=" "
                autoComplete="username"
                required
              />
            </label>
            <label className="auth-field">
              <span>Password</span>
              <input
                type="password"
                value={form.password}
                onChange={change("password")}
                placeholder=" "
                autoComplete={isSignup ? "new-password" : "current-password"}
                minLength={isSignup ? 8 : 1}
                required
              />
            </label>
            {isSignup && (
              <label className="auth-field">
                <span>Confirm password</span>
                <input
                  type="password"
                  value={form.confirm}
                  onChange={change("confirm")}
                  placeholder=" "
                  autoComplete="new-password"
                  required
                />
              </label>
            )}
            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}
            <button className="primary-btn auth-submit" disabled={busy}>
              {busy
                ? "Please wait…"
                : isSignup
                  ? "Create account"
                  : roleTab === "admin"
                    ? "Admin sign in"
                    : "Sign in"}
              <span aria-hidden="true">→</span>
            </button>
          </form>
          <p className="auth-switch">
            {isSignup ? "Already have an account?" : "New to Krikbuzz?"}{" "}
            <button onClick={switchMode} type="button">
              {isSignup ? "Sign in" : "Create account"}
            </button>
          </p>
          <div className="auth-footnote">
            Admin access is created securely using the server's ADMIN_USERNAME
            and ADMIN_PASSWORD settings.
          </div>
          <div className="auth-secure-note">
            <span>🔒</span> Your account is protected with secure sign-in.
          </div>
        </section>
        <div className="auth-curtain" aria-hidden="true" />
      </div>
      <p className="auth-bottom-note">
        KRIKBUZZ LIVE <span>·</span> EVERY BALL. EVERY FAN. ONE MATCH CENTRE.
      </p>
    </div>
  );
}

function UiIcon({ name, size = 20, strokeWidth = 1.8, className = "" }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    className,
    "aria-hidden": true,
  };
  const paths = {
    live: (
      <>
        <path d="M4 19V5l8-3 8 3v14" />
        <path d="M8 19v-6h8v6M3 19h18" />
        <path d="M12 6v2M9 9h.01M15 9h.01" />
      </>
    ),
    calendar: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M16 3v4M8 3v4M3 10h18M8 14h3M8 17h7" />
      </>
    ),
    target: (
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="5" />
        <circle cx="12" cy="12" r="1" />
        <path d="m16.5 7.5 4-4M17 3h4v4" />
      </>
    ),
    ask: (
      <>
        <path d="M12 3 13.6 9.4 20 11l-6.4 1.6L12 19l-1.6-6.4L4 11l6.4-1.6L12 3Z" />
        <path d="m19 14 .8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8L19 14Z" />
      </>
    ),
    chat: (
      <>
        <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-9.5A7.5 7.5 0 0 1 10.5 4H12a8 8 0 0 1 8 7.5Z" />
        <path d="M8 12h.01M12 12h.01M16 12h.01" />
      </>
    ),
    flame: (
      <>
        <path d="M12 22c4.2 0 7-2.8 7-6.5 0-3.1-2.1-5-4.5-7.5-.1 2-1 3.1-2 4-1-3.4-3-5.5-3-9-3 3.2-5.5 7-5.5 12.1C4 19.1 7.2 22 12 22Z" />
        <path d="M12 22c-1.8-1.1-2.8-2.5-2.8-4.2 0-1.4.8-2.6 1.8-3.8.3 1.5 1.2 2.4 2.2 3.1.6 1.7.2 3.4-1.2 4.9Z" />
      </>
    ),
    clap: (
      <>
        <path d="m8 12 5-8a1.7 1.7 0 0 1 2.9 1.8l-2.5 4.1 3.1-1.2a2 2 0 0 1 2.5 2.7l-3.6 7.1A4 4 0 0 1 13.8 20H9a4 4 0 0 1-3.6-2.2L3.7 14a2 2 0 0 1 3.1-2.4L9 13" />
        <path d="m5 5 2 2M2 9h3M11 2v3" />
      </>
    ),
    smile: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M8 14s1.3 2 4 2 4-2 4-2M9 9h.01M15 9h.01" />
      </>
    ),
    cricket: (
      <>
        <path d="m5 19 14-14M4 20l-1-1M20 4l1 1" />
        <path d="m8 16 3 3M13 11l3 3M6 8l3-3 4 4-3 3z" />
        <path d="M16 3c2-1 4 1 3 3" />
      </>
    ),
    party: (
      <>
        <path d="m4 20 5-13 11 11-13 5-3-3Z" />
        <path d="m9 7 2-4M16 8l3-3M18 14l3-1M6 13l-3-1" />
        <path d="m13 14 2 2" />
      </>
    ),
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
      </>
    ),
    moon: (
      <path d="M20.8 14.2A8.5 8.5 0 0 1 9.8 3.2 8.5 8.5 0 1 0 20.8 14.2Z" />
    ),
    user: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" />
      </>
    ),
    upload: (
      <>
        <path d="M12 16V4m-4 4 4-4 4 4" />
        <path d="M4 16v4h16v-4" />
      </>
    ),
    lock: (
      <>
        <rect x="4" y="10" width="16" height="11" rx="2" />
        <path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3" />
      </>
    ),
    bell: (
      <>
        <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
      </>
    ),
    close: (
      <>
        <path d="m6 6 12 12M18 6 6 18" />
      </>
    ),
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 2.94-.08-.02a1.7 1.7 0 0 0-1.8.62l-.04.07h-3.4l-.04-.07a1.7 1.7 0 0 0-1.8-.62l-.08.02-1.7-2.94.06-.06A1.7 1.7 0 0 0 9.56 15l-.08-.04v-3.4l.08-.04a1.7 1.7 0 0 0-.34-1.88l-.06-.06 1.7-2.94.08.02a1.7 1.7 0 0 0 1.8-.62l.04-.07h3.4l.04.07a1.7 1.7 0 0 0 1.8.62l.08-.02 1.7 2.94-.06.06A1.7 1.7 0 0 0 19.4 11l.08.04v3.4l-.08.04Z" />
      </>
    ),
  };
  return <svg {...common}>{paths[name] || paths.user}</svg>;
}

function ProfileCard({
  user,
  token,
  onProfileUpdated,
  theme,
  onThemeChange,
  onLogout,
}) {
  const [name, setName] = useState(user.name || user.username || "Fan");
  const [avatar, setAvatar] = useState(user.avatar || "");
  const [saving, setSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState("");
  const [profileError, setProfileError] = useState("");
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [passwords, setPasswords] = useState({
    current: "",
    next: "",
    confirm: "",
  });
  const [passwordMessage, setPasswordMessage] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const fileRef = useRef(null);

  useEffect(() => {
    setName(user.name || user.username || "Fan");
    setAvatar(user.avatar || "");
  }, [user.name, user.username, user.avatar]);

  const prepareAvatar = async (file) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setProfileError("Choose an image file (JPG, PNG or WebP).");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setProfileError("Choose an image smaller than 5 MB.");
      return;
    }
    try {
      const imageUrl = URL.createObjectURL(file);
      const image = new Image();
      image.src = imageUrl;
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
      });
      const side = 320;
      const scale = Math.min(side / image.width, side / image.height, 1);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas
        .getContext("2d")
        .drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(imageUrl);
      setAvatar(canvas.toDataURL("image/jpeg", 0.78));
      setProfileError("");
      setProfileMessage("Photo ready. Save profile to keep it.");
    } catch {
      setProfileError("Could not read that image. Try another photo.");
    }
  };

  const saveProfile = async (event) => {
    event.preventDefault();
    setSaving(true);
    setProfileError("");
    setProfileMessage("");
    try {
      const data = await API(
        "/api/profile",
        {
          method: "PATCH",
          body: JSON.stringify({ name: name.trim(), avatar }),
        },
        token,
      );
      onProfileUpdated(data.user);
      setProfileMessage("Profile saved successfully.");
    } catch (error) {
      setProfileError(error.message);
    } finally {
      setSaving(false);
    }
  };

  const changePassword = async (event) => {
    event.preventDefault();
    setPasswordError("");
    setPasswordMessage("");
    if (passwords.next.length < 8)
      return setPasswordError(
        "New password must contain at least 8 characters.",
      );
    if (passwords.next !== passwords.confirm)
      return setPasswordError("New password and confirmation do not match.");
    try {
      await API(
        "/api/auth/change-password",
        {
          method: "POST",
          body: JSON.stringify({
            currentPassword: passwords.current,
            newPassword: passwords.next,
          }),
        },
        token,
      );
      setPasswords({ current: "", next: "", confirm: "" });
      setPasswordMessage("Password changed successfully.");
    } catch (error) {
      setPasswordError(error.message);
    }
  };

  return (
    <section
      className="panel profile-card"
      aria-label="Your profile and appearance settings"
    >
      <div className="profile-card-heading">
        <div>
          <p className="eyebrow">YOUR PROFILE</p>
          <h2>Account & appearance</h2>
        </div>
        <span className="profile-shield">
          <UiIcon name="user" size={17} />
        </span>
      </div>
      <form onSubmit={saveProfile} className="profile-edit-form">
        <div className="profile-identity">
          <button
            type="button"
            className="profile-avatar-button"
            onClick={() => fileRef.current?.click()}
            aria-label="Upload profile photo"
          >
            {avatar ? (
              <img src={avatar} alt="Your profile" />
            ) : (
              <span>
                {(name || user.username || "F").slice(0, 1).toUpperCase()}
              </span>
            )}
            <i>
              <UiIcon name="upload" size={13} />
            </i>
          </button>
          <div className="profile-identity-copy">
            <b>{name || user.username}</b>
            <small>
              @{user.username} · {user.role || "fan"}
            </small>
            <button
              type="button"
              className="profile-upload-link"
              onClick={() => fileRef.current?.click()}
            >
              Change profile photo
            </button>
          </div>
          <input
            ref={fileRef}
            className="visually-hidden"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => prepareAvatar(event.target.files?.[0])}
          />
        </div>
        <label className="profile-name-label">
          Display name
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            required
          />
        </label>
        <button className="profile-save-btn" type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save profile"}
        </button>
      </form>
      {profileMessage && (
        <p className="profile-success" role="status">
          {profileMessage}
        </p>
      )}
      {profileError && (
        <p className="profile-error" role="alert">
          {profileError}
        </p>
      )}
      <div className="profile-divider" />
      <div className="appearance-heading">
        <div>
          <b>Theme</b>
          <small>Choose your match-day look</small>
        </div>
        <div className="theme-switch" role="group" aria-label="Theme selection">
          <button
            type="button"
            className={theme === "light" ? "active" : ""}
            onClick={() => onThemeChange("light")}
            aria-label="Use light theme"
          >
            <UiIcon name="sun" size={16} />
            <span>Light</span>
          </button>
          <button
            type="button"
            className={theme === "dark" ? "active" : ""}
            onClick={() => onThemeChange("dark")}
            aria-label="Use dark theme"
          >
            <UiIcon name="moon" size={16} />
            <span>Dark</span>
          </button>
        </div>
      </div>
      <div className="profile-divider" />
      <button
        type="button"
        className="password-toggle"
        onClick={() => setPasswordOpen((open) => !open)}
      >
        <span>
          <UiIcon name="lock" size={15} /> Change password
        </span>
        <b>{passwordOpen ? "−" : "+"}</b>
      </button>
      {passwordOpen && (
        <form className="password-form" onSubmit={changePassword}>
          <input
            type="password"
            placeholder="Current password"
            autoComplete="current-password"
            value={passwords.current}
            onChange={(event) =>
              setPasswords((old) => ({ ...old, current: event.target.value }))
            }
            required
          />
          <input
            type="password"
            placeholder="New password (8+ characters)"
            autoComplete="new-password"
            value={passwords.next}
            onChange={(event) =>
              setPasswords((old) => ({ ...old, next: event.target.value }))
            }
            required
          />
          <input
            type="password"
            placeholder="Confirm new password"
            autoComplete="new-password"
            value={passwords.confirm}
            onChange={(event) =>
              setPasswords((old) => ({ ...old, confirm: event.target.value }))
            }
            required
          />
          <button className="profile-save-btn" type="submit">
            Update password
          </button>
          {passwordMessage && (
            <p className="profile-success">{passwordMessage}</p>
          )}
          {passwordError && <p className="profile-error">{passwordError}</p>}
        </form>
      )}
      <div className="profile-divider" />
      <button type="button" className="profile-signout-btn" onClick={onLogout}>
        <UiIcon name="logout" size={15} /> Sign out
      </button>
    </section>
  );
}

// Replace with your own wording, and add your social page URLs.
const FOOTER_INFO = {
  About:
    "Krikbuzz Live brings live scores, fan chat, predictions and match questions together.",
  "Privacy Policy": "Privacy policy to be added.",
  "Terms & Conditions": "Terms and conditions to be added.",
  Contact: "Contact details to be added.",
};
const SOCIALS = [
  ["YouTube", "▶", ""],
  ["X", "𝕏", ""],
  ["Facebook", "f", ""],
  ["Instagram", "◎", ""],
  ["Telegram", "✈", ""],
];

function KbLogo() {
  return (
    <svg
      className="kb-logo"
      viewBox="0 0 100 100"
      role="img"
      aria-label="Krikbuzz KB logo"
    >
      <defs>
        <linearGradient id="kbBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3aa0ff" />
          <stop offset="1" stopColor="#0a2a9c" />
        </linearGradient>
      </defs>
      <circle cx="50" cy="50" r="48" fill="url(#kbBg)" />
      <g
        transform="skewX(-10)"
        fill="none"
        stroke="#fff"
        strokeWidth="9"
        strokeLinejoin="round"
      >
        <path d="M27 27V68M52 27L30 49L52 68" />
        <path
          d="M58 27V68M54 27H71C86 27 86 47 71 47H58H73C90 47 90 68 73 68H54"
          stroke="#dff1ff"
        />
      </g>
      <path
        d="M14 76H42M22 83H47M30 70H44"
        stroke="#9fd6ff"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <circle cx="58" cy="76" r="11" fill="#fff" />
      <path
        d="M52 68Q61 76 56 86M57 66Q67 75 61 86"
        fill="none"
        stroke="#1668ff"
        strokeWidth="1.5"
        strokeDasharray="2 1.5"
      />
    </svg>
  );
}

function BottomRow({ matchId, balls, onHighlights }) {
  const [info, setInfo] = useState("");
  const [leaders, setLeaders] = useState([]);
  useEffect(() => {
    setLeaders([]);
    if (!matchId) return undefined;
    let live = true;
    const load = () =>
      API(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`)
        .then((d) => live && setLeaders(d.leaderboard || []))
        .catch(() => {});
    load();
    const timer = setInterval(load, 30000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [matchId]);
  const recent = balls.slice(-3).reverse();
  const top = leaders.slice(0, 3);
  const best = Math.max(1, ...top.map((l) => l.points));
  return (
    <>
      <div className="bottom-row">
        <section className="panel br-card">
          <h2>📡 Latest ball-by-ball</h2>
          {recent.length === 0 && <p>No deliveries yet.</p>}
          {recent.map((b, i) => (
            <p key={i}>
              <b>Over {b.over ?? "—"}</b>{" "}
              {b.text || (b.runs != null ? `${b.runs} run(s)` : "")}
            </p>
          ))}
        </section>
        <section className="panel br-card">
          <h2>🏆 Fan leaderboard</h2>
          {top.length === 0 && <p>No predictions scored yet.</p>}
          {top.map((l, i) => (
            <p className="br-leader" key={l._id}>
              <b>{i + 1}</b>
              <span>{l._id}</span>
              <meter min="0" max={best} value={l.points} />
              <strong>{l.points} pts</strong>
            </p>
          ))}
        </section>
        <section className="panel br-card br-ai">
          <h2>✨ AI match highlights</h2>
          <p>Key moments, wickets and turning points.</p>
          <button type="button" disabled={!matchId} onClick={onHighlights}>
            View highlights →
          </button>
        </section>
      </div>
      <footer className="end-footer">
        <b>
          🏏 KRIKBUZZ <em>LIVE</em>
        </b>
        <nav aria-label="Footer">
          {Object.keys(FOOTER_INFO).map((key) => (
            <button
              type="button"
              key={key}
              aria-expanded={info === key}
              onClick={() => setInfo(info === key ? "" : key)}
            >
              {key}
            </button>
          ))}
        </nav>
        <div className="socials">
          {SOCIALS.map(([name, icon, url]) =>
            url ? (
              <a
                key={name}
                href={url}
                target="_blank"
                rel="noreferrer"
                aria-label={name}
              >
                {icon}
              </a>
            ) : (
              <span key={name} title={`${name} link not added yet`}>
                {icon}
              </span>
            ),
          )}
        </div>
        <i>Cricket unites us.</i>
        {info && <p>{FOOTER_INFO[info]}</p>}
      </footer>
    </>
  );
}

function TeamLine({ name, short, flag, score, sub }) {
  return (
    <div className="team-line">
      <div className="team-identity">
        <span className="team-flag" data-team={name || short || ""}>
          {flag || "🏏"}
        </span>
        <span>{name || short || "Team"}</span>
      </div>
      <div className="team-score">
        <strong>
          {String(score || "—").replace(/\/(null|undefined)$/, "")}
        </strong>
        {sub && <small>{sub}</small>}
      </div>
    </div>
  );
}

function MatchCard({ match, selected, onClick, isDemo = false }) {
  const inningsA = match.team1?.innings?.at(-1);
  const inningsB = match.team2?.innings?.at(-1);
  const aScore = inningsA ? formatScore(inningsA.runs, inningsA.wickets) : "—";
  const bScore = inningsB ? formatScore(inningsB.runs, inningsB.wickets) : "—";
  const isCompleted = isCompletedMatch(match);
  const isUpcoming =
    match.status_category === "upcoming" ||
    /upcoming|starts at|scheduled/i.test(matchStatusText(match));
  const statusLabel = isDemo
    ? "DEMO LIVE"
    : isCompleted
      ? "RESULT"
      : isUpcoming
        ? "UPCOMING"
        : "LIVE";
  return (
    <button
      className={`match-card ${selected ? "selected" : ""}`}
      onClick={onClick}
    >
      <div className="match-card-top">
        <span
          className={`live-dot ${isCompleted ? "result" : isUpcoming ? "upcoming" : ""}`}
        >
          ● {statusLabel}
        </span>
        <span className="format-chip">
          {isDemo ? "SIMULATOR" : displayText(match.format, "CRICKET")}
        </span>
      </div>
      <div className="match-card-team">
        <span>
          <span
            className="card-flag"
            data-team={
              isDemo
                ? "India"
                : match.team1?.short_name || match.team1?.name || ""
            }
          >
            🏏
          </span>{" "}
          {isDemo
            ? "India"
            : displayText(
                match.team1?.short_name || match.team1?.name,
                "Team 1",
              )}
        </span>
        <b>
          {isDemo
            ? "Live feed"
            : String(aScore).replace(/\/(null|undefined)$/, "")}
        </b>
      </div>
      <div className="match-card-team">
        <span>
          <span
            className="card-flag"
            data-team={
              isDemo
                ? "Australia"
                : match.team2?.short_name || match.team2?.name || ""
            }
          >
            🏏
          </span>{" "}
          {isDemo
            ? "Australia"
            : displayText(
                match.team2?.short_name || match.team2?.name,
                "Team 2",
              )}
        </span>
        <b>
          {isDemo
            ? "Demo match"
            : String(bScore).replace(/\/(null|undefined)$/, "")}
        </b>
      </div>
      <small>
        {isDemo
          ? "Ball simulator · 3-second delivery"
          : `${displayText(match.description, "Match")} · ${displayText(match.seriesName, "Live cricket")}`}
      </small>
    </button>
  );
}

function ChatPanel({ user, token, matchId, onClose }) {
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState("");
  const [reply, setReply] = useState(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const socketRef = useRef(null);
  const listRef = useRef(null);
  useEffect(() => {
    let mounted = true;
    const mergeMessages = (incoming) => {
      if (!mounted || !Array.isArray(incoming)) return;
      setMessages((current) => {
        const byId = new Map(
          current.map((message) => [String(message._id), message]),
        );
        incoming.forEach((message) => byId.set(String(message._id), message));
        return [...byId.values()]
          .sort(
            (a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0),
          )
          .slice(-200);
      });
    };
    const socketOptions = {
      auth: { token },
      transports: ["websocket", "polling"],
    };
    const socket = API_BASE_URL
      ? io(API_BASE_URL, socketOptions)
      : io(socketOptions);
    socketRef.current = socket;
    socket.on("connect", () => socket.emit("join", { matchId }));
    socket.on("chat:history", (history) => {
      if (mounted) setMessages(history || []);
    });
    socket.on("chat:message", (message) => mergeMessages([message]));
    socket.on("chat:deleted", (id) =>
      setMessages((all) =>
        all.filter((message) => String(message._id) !== String(id)),
      ),
    );
    socket.on("connect_error", () =>
      setError("Chat connection interrupted. Reconnecting…"),
    );
    // REST history is a fallback if the socket reconnects slowly; the server returns legacy messages too.
    API(`/api/matches/${encodeURIComponent(matchId)}/chat`, {}, token)
      .then((data) => mergeMessages(data.messages || []))
      .catch((error) => {
        if (mounted) setError(error.message || "Could not load chat history.");
      });
    return () => {
      mounted = false;
      socket.disconnect();
    };
  }, [token, matchId]);
  useEffect(() => {
    if (listRef.current)
      listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages]);
  const send = async (event) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    setError("");
    try {
      await API(
        `/api/matches/${encodeURIComponent(matchId)}/chat`,
        {
          method: "POST",
          body: JSON.stringify({ text: value, replyTo: reply?._id }),
        },
        token,
      );
      setText("");
      setReply(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };
  const deleteMessage = async (id) => {
    try {
      await API(
        `/api/matches/${encodeURIComponent(matchId)}/chat/${id}`,
        { method: "DELETE" },
        token,
      );
    } catch (err) {
      setError(err.message);
    }
  };
  const reactions = [
    { text: "🔥", label: "Fire" },
    { text: "👏", label: "Applause" },
    { text: "😍", label: "Love it" },
    { text: "🏏", label: "Cricket" },
    { text: "🎉", label: "Celebrate" },
  ];
  return (
    <section className="panel chat-panel">
      <header className="chat-header">
        {onClose && (
          <button
            className="chat-close-btn"
            type="button"
            onClick={onClose}
            aria-label="Close group chat"
          >
            ←
          </button>
        )}
        <button className="chat-avatar" aria-label="Krikbuzz match fans">
          🏏
        </button>
        <div>
          <h2>Match Fans</h2>
          <small>{user.name || user.username} · live group</small>
        </div>
      </header>
      <div className="chat-body" ref={listRef} aria-live="polite">
        <div className="chat-day">TODAY · MATCH CHAT</div>
        {!messages.length && (
          <div className="chat-empty">
            No messages yet. Start the conversation!
          </div>
        )}
        {messages.map((message) => {
          const mine =
            message.userId === user.id || message.username === user.username;
          const displayName =
            message.displayName || message.name || message.username || "Fan";
          const avatar = message.avatar || "";
          return (
            <div
              key={message._id}
              className={`chat-message-row ${mine ? "mine" : ""}`}
            >
              <span
                className={`chat-member-avatar ${mine ? "mine-avatar" : ""}`}
                aria-label={`${displayName} profile photo`}
              >
                {avatar ? (
                  <img src={avatar} alt="" loading="lazy" />
                ) : (
                  <span>{displayName.slice(0, 1).toUpperCase()}</span>
                )}
              </span>
              <div className="chat-bubble">
                {!mine && <b>{displayName}</b>}
                {message.replyTo?.username && (
                  <blockquote>
                    {message.replyTo.username}: {message.replyTo.text}
                  </blockquote>
                )}
                <p>{message.text}</p>
                <div className="chat-meta">
                  <time>
                    {new Date(message.createdAt).toLocaleTimeString([], {
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                  <button
                    onClick={() => setReply(message)}
                    aria-label="Reply to message"
                  >
                    ↩
                  </button>
                  {user.role === "admin" && (
                    <button
                      onClick={() => deleteMessage(message._id)}
                      aria-label="Delete message"
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="chat-quick" aria-label="Quick reactions">
        {reactions.map((reaction) => (
          <button
            type="button"
            key={reaction.label}
            aria-label={reaction.label}
            title={reaction.label}
            onClick={() => setText((old) => `${old}${reaction.text}`)}
          >
            {reaction.text}
          </button>
        ))}
      </div>
      <form className="chat-compose" onSubmit={send}>
        {reply && (
          <div className="replying">
            Replying to {reply.username}
            <button type="button" onClick={() => setReply(null)}>
              Cancel
            </button>
          </div>
        )}
        {error && (
          <div className="chat-error" role="status">
            {error}
          </div>
        )}
        <div className="compose-row">
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={300}
            placeholder="Type a message…"
            aria-label="Type a chat message"
          />
          <button
            className="send-btn"
            disabled={!text.trim() || sending}
            aria-label="Send message"
          >
            ➤
          </button>
        </div>
        <small>Be respectful. Messages are moderated and rate-limited.</small>
      </form>
    </section>
  );
}

function AskMatch({ token, matchId, hidden = false }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ask = useCallback(
    async (value = question) => {
      const prompt = String(value || "").trim();
      if (!prompt) return;
      setError("");
      setAnswer("");
      if (!matchId) {
        setError(
          "Select a live match first. Match questions need live score data.",
        );
        return;
      }
      setBusy(true);
      try {
        const data = await API(
          `/api/matches/${encodeURIComponent(matchId)}/ask`,
          { method: "POST", body: JSON.stringify({ question: prompt }) },
          token,
        );
        setAnswer(
          data.answer ||
            "That information is not available in the current match data.",
        );
        setQuestion("");
      } catch (err) {
        setError(err.message);
      } finally {
        setBusy(false);
      }
    },
    [question, token, matchId],
  );
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef(null);
  const recognitionRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const voice = async () => {
    if (recording) {
      if (recognitionRef.current) recognitionRef.current.stop();
      else if (recorderRef.current && recorderRef.current.state !== "inactive")
        recorderRef.current.stop();
      setRecording(false);
      return;
    }
    setError("");
    const Recognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (Recognition) {
      try {
        const recognition = new Recognition();
        recognitionRef.current = recognition;
        recognition.lang = "en-IN";
        recognition.continuous = false;
        recognition.interimResults = false;
        recognition.maxAlternatives = 1;
        recognition.onstart = () => {
          setRecording(true);
          setError("Listening… speak your question, then pause.");
        };
        recognition.onresult = (event) => {
          const spoken = event.results?.[0]?.[0]?.transcript?.trim();
          if (spoken) {
            setQuestion(spoken);
            ask(spoken);
          } else setError("No speech detected. Please try again.");
        };
        recognition.onerror = (event) => {
          const reason =
            event.error === "not-allowed"
              ? "Allow microphone access for this website in browser settings."
              : event.error === "no-speech"
                ? "No speech detected. Please try again."
                : `Voice input failed (${event.error || "unknown error"}). Try recording or type your question.`;
          setError(reason);
          setRecording(false);
          recognitionRef.current = null;
        };
        recognition.onend = () => {
          setRecording(false);
          recognitionRef.current = null;
        };
        recognition.start();
        return;
      } catch (error) {
        recognitionRef.current = null;
        setError(
          `Native voice input is unavailable: ${error.message}. Trying microphone recording…`,
        );
      }
    }
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError(
        "This browser cannot record audio. Please type your question, or use a current Firefox, Chrome, Edge or Safari version.",
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const types = [
        "audio/webm;codecs=opus",
        "audio/ogg;codecs=opus",
        "audio/webm",
        "audio/mp4",
      ];
      const mimeType = types.find((type) =>
        MediaRecorder.isTypeSupported?.(type),
      );
      const recorder = new MediaRecorder(
        stream,
        mimeType ? { mimeType } : undefined,
      );
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data?.size) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        setRecording(false);
        setError(
          "Microphone recording failed. Please check permission and try again.",
        );
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        recorderRef.current = null;
        try {
          const blob = new Blob(chunksRef.current, {
            type: recorder.mimeType || "audio/webm",
          });
          if (!blob.size) throw new Error("No audio was recorded.");
          const buffer = await blob.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = "";
          for (let offset = 0; offset < bytes.length; offset += 0x8000)
            binary += String.fromCharCode(
              ...bytes.subarray(offset, offset + 0x8000),
            );
          const data = await API(
            "/api/voice/transcribe",
            {
              method: "POST",
              body: JSON.stringify({
                audio: btoa(binary),
                mimeType: blob.type,
              }),
            },
            token,
          );
          setQuestion(data.text);
          await ask(data.text);
        } catch (error) {
          setError(error.message);
        }
      };
      recorder.start(250);
      setRecording(true);
      setError(
        "Recording… speak clearly, then press the microphone again to stop and ask.",
      );
    } catch (error) {
      setError(
        error.name === "NotAllowedError"
          ? "Allow microphone access for localhost in your browser settings."
          : `Microphone error: ${error.message}`,
      );
    }
  };
  useEffect(
    () => () => {
      if (recognitionRef.current) recognitionRef.current.stop();
      if (recorderRef.current && recorderRef.current.state !== "inactive")
        recorderRef.current.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
    },
    [],
  );
  return (
    <section className="panel ask-panel" id="ask-panel" hidden={hidden}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">AI MATCH ASSISTANT</p>
          <h2>Ask the match</h2>
        </div>
        <span className="ai-chip">✦ AI</span>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          ask();
        }}
        className="ask-form"
      >
        <input
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Who is batting now? Who is the top scorer?"
          aria-label="Ask a question about the match"
        />
        <button
          type="button"
          className={`voice-btn ${recording ? "recording" : ""}`}
          onClick={voice}
          title={recording ? "Stop recording" : "Ask by voice"}
          aria-pressed={recording}
        >
          {recording ? "■" : "🎙"}
        </button>
        <button
          className="primary-btn"
          disabled={busy || !question.trim() || !matchId}
        >
          {busy ? "Thinking…" : "Ask"}
        </button>
      </form>
      {answer && (
        <div className="answer-box">
          <b>Match answer</b>
          <p>{answer}</p>
        </div>
      )}
      {error && (
        <p className="inline-error" role="status">
          {error}
        </p>
      )}
      <p className="voice-hint">
        Voice works natively in supported browsers. In Firefox, microphone
        recording needs a Groq API key on the server for transcription.
      </p>
    </section>
  );
}

function parseOverProgress(value) {
  const raw = String(value ?? "0.0");
  const [overPart, ballPart = "0"] = raw.split(".");
  const completed = Math.max(0, Number.parseInt(overPart, 10) || 0);
  const balls = Math.max(0, Math.min(5, Number.parseInt(ballPart, 10) || 0));
  return { completed, balls };
}

function PredictionPanel({
  token,
  liveExternal,
  onLeaderboard,
  matchId,
  matchStatus,
  isUpcoming = false,
  username = "",
  notificationsEnabled = false,
  hidden = false,
}) {
  const [bucket, setBucket] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [picks, setPicks] = useState([]);
  const previousPicksRef = useRef(new Map());
  const hasLoadedPicksRef = useRef(false);
  const noticeTimerRef = useRef(null);
  const progress = parseOverProgress(liveExternal?.overs);
  const demo = matchId === "demo";
  const innings = Math.max(1, Number(liveExternal?.innings_id) || 1);
  const matchFinished =
    /completed|complete|won by|drawn|abandoned|no result|result/i.test(
      String(matchStatus || liveExternal?.status || ""),
    );
  // Fans may predict the first over before a scheduled match starts. Once live,
  // only the next not-yet-started over is available; completed matches stay read-only.
  const nextOver =
    isUpcoming && !matchFinished
      ? 1
      : demo
        ? Math.floor((score?.legalBalls || 0) / 6) + 1
        : progress.completed + (progress.balls > 0 ? 2 : 1);
  const canPredict =
    Boolean(matchId) &&
    (demo
      ? Boolean(score) && (score.legalBalls || 0) % 6 === 0
      : isUpcoming && !matchFinished
        ? true
        : Boolean(liveExternal) &&
          liveExternal?.overs != null &&
          !matchFinished);

  useEffect(() => {
    setBucket("");
    setNotice("");
    previousPicksRef.current = new Map();
    hasLoadedPicksRef.current = false;
  }, [matchId]);
  useEffect(() => () => window.clearTimeout(noticeTimerRef.current), []);

  const loadPicks = useCallback(async () => {
    if (!matchId) {
      setPicks([]);
      return;
    }
    try {
      // Load the full match's picks so a user's previous over can be detected when it settles.
      const data = await API(
        `/api/matches/${encodeURIComponent(matchId)}/predictions`,
        {},
        token,
      );
      const nextPicks = data.picks || [];
      if (hasLoadedPicksRef.current) {
        const newlySettled = nextPicks.find((pick) => {
          const previous = previousPicksRef.current.get(String(pick._id));
          return (
            pick.username === username &&
            pick.settled &&
            previous &&
            !previous.settled
          );
        });
        if (newlySettled) {
          const points = Number(newlySettled.points) || 0;
          const result =
            points >= 10
              ? `Prediction won! You earned ${points} points for over ${newlySettled.over}.`
              : points > 0
                ? `Good try! Your prediction was close. You earned ${points} points.`
                : `Prediction missed for over ${newlySettled.over}. Better luck next over!`;
          setNotice(result);
          window.clearTimeout(noticeTimerRef.current);
          noticeTimerRef.current = window.setTimeout(() => setNotice(""), 8000);
          if (
            notificationsEnabled &&
            typeof Notification !== "undefined" &&
            Notification.permission === "granted"
          ) {
            new Notification(
              points >= 10
                ? "Krikbuzz prediction won!"
                : "Krikbuzz prediction result",
              { body: result },
            );
          }
        }
      }
      previousPicksRef.current = new Map(
        nextPicks.map((pick) => [String(pick._id), pick]),
      );
      hasLoadedPicksRef.current = true;
      setPicks(nextPicks);
    } catch {
      setPicks([]);
    }
  }, [
    matchId,
    nextOver,
    innings,
    token,
    matchFinished,
    username,
    notificationsEnabled,
  ]);

  useEffect(() => {
    if (!matchId) return undefined;
    onLeaderboard();
    loadPicks();
    const timer = setInterval(() => {
      onLeaderboard();
      loadPicks();
    }, 7000);
    return () => clearInterval(timer);
  }, [matchId, onLeaderboard, loadPicks]);

  const lock = async () => {
    if (!bucket || !canPredict) return;
    setBusy(true);
    setNotice("");
    try {
      await API(
        `/api/matches/${encodeURIComponent(matchId)}/predictions`,
        {
          method: "POST",
          body: JSON.stringify({ innings, over: nextOver, bucket }),
        },
        token,
      );
      setNotice(
        `Your pick for over ${nextOver} is saved. Everyone can see it below.`,
      );
      setBucket("");
      await Promise.all([onLeaderboard(), loadPicks()]);
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(false);
    }
  };

  const visiblePicks = matchFinished
    ? picks
    : picks.filter(
        (pick) =>
          Number(pick.innings || 1) === innings &&
          Number(pick.over) === nextOver,
      );

  return (
    <section
      className="panel prediction-panel"
      id="prediction-panel"
      hidden={hidden}
    >
      <div className="section-heading">
        <div>
          <p className="eyebrow">PLAY ALONG</p>
          <h2>Predict the over</h2>
        </div>
        <span className="trophy">
          <UiIcon name="target" size={14} /> Fan challenge
        </span>
      </div>
      <p className="muted-copy">
        {canPredict
          ? isUpcoming
            ? "First-over predictions are open before this match begins. Lock a pick for innings 1, over 1."
            : `Predict the runs in innings ${innings}, over ${nextOver}. Correct: 10 pts · Adjacent: 3 pts. Everyone's picks are visible below.`
          : matchFinished
            ? "This match has finished. Predictions are closed, but its previous fan picks remain visible."
            : "Select an active live match or an upcoming fixture. Predictions lock when the over starts."}
      </p>
      <div className="prediction-options">
        {["0-5", "6-10", "11+"].map((value) => (
          <button
            key={value}
            className={bucket === value ? "chosen" : ""}
            onClick={() => setBucket(value)}
            disabled={!canPredict}
          >
            {value} runs
          </button>
        ))}
      </div>
      <button
        className="lock-btn"
        onClick={lock}
        disabled={!bucket || !canPredict || busy}
      >
        {busy
          ? "Saving…"
          : canPredict
            ? bucket
              ? `Lock ${bucket} runs for over ${nextOver}`
              : `Choose a prediction for over ${nextOver}`
            : "Predictions unavailable"}
      </button>
      {notice && (
        <div
          className={`prediction-result-toast ${/won|earned 10/i.test(notice) ? "won" : /missed/i.test(notice) ? "lost" : "close"}`}
          role="status"
        >
          <span className="prediction-result-mark">
            <UiIcon
              name={
                /won|earned 10/i.test(notice)
                  ? "party"
                  : /missed/i.test(notice)
                    ? "target"
                    : "clap"
              }
              size={17}
            />
          </span>
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice("")}
            aria-label="Dismiss prediction result"
          >
            <UiIcon name="close" size={14} />
          </button>
        </div>
      )}
      <div className="picks-head">
        <h3>
          {matchFinished
            ? "Previous fan picks · Match history"
            : `Fan picks · Innings ${innings}, over ${nextOver}`}
        </h3>
        <span>
          {visiblePicks.length} {visiblePicks.length === 1 ? "pick" : "picks"}
        </span>
      </div>
      {!visiblePicks.length ? (
        <p className="muted-copy">
          {matchFinished
            ? "No predictions were recorded for this match."
            : "No fan picks yet. Be the first to predict!"}
        </p>
      ) : (
        <div className="fan-picks">
          {visiblePicks.map((pick) => (
            <div className="fan-pick" key={pick._id}>
              <span className="pick-avatar">
                {(pick.username || "F").slice(0, 1).toUpperCase()}
              </span>
              <b>{pick.username}</b>
              <span>{`Innings ${pick.innings || 1} · Over ${pick.over}: ${pick.bucket}`}</span>
              {pick.settled && <strong>+{pick.points} pts</strong>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Dashboard({
  session,
  onLogout,
  onProfileUpdated,
  theme,
  onThemeChange,
}) {
  const { token, user } = session;
  const [activeView, setActiveView] = useState("live");
  const [chatOpen, setChatOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(
    () => window.matchMedia("(max-width: 760px)").matches,
  );
  const [type, setType] = useState("All");
  const [matchTab, setMatchTab] = useState("all");
  const [query, setQuery] = useState("");
  const [isWide, setIsWide] = useState(
    () => window.matchMedia("(min-width: 1181px)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1181px)");
    const update = () => setIsWide(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => setIsMobile(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const [liveData, setLiveData] = useState(null);
  const [upcomingData, setUpcomingData] = useState(null);
  const [externalDetails, setExternalDetails] = useState(null);
  const [externalScorecard, setExternalScorecard] = useState(null);
  const [allMatchBalls, setAllMatchBalls] = useState([]);
  const [allBallsLoading, setAllBallsLoading] = useState(false);
  const [allBallsError, setAllBallsError] = useState("");
  const [selected, setSelected] = useState("");
  const [summary, setSummary] = useState(null);
  const [pageError, setPageError] = useState("");
  const [insightsRefreshing, setInsightsRefreshing] = useState(false);
  const [allBallsRefreshToken, setAllBallsRefreshToken] = useState(0);
  const [noticePermission, setNoticePermission] = useState(
    typeof Notification !== "undefined"
      ? Notification.permission
      : "unsupported",
  );
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    () => localStorage.getItem("krikbuzz-notifications-enabled") === "true",
  );
  const lastWicketRef = useRef({ matchId: "", wickets: null });
  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  useEffect(() => {
    if (!chatOpen && !settingsOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        setChatOpen(false);
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [chatOpen, settingsOpen]);
  // Keep the complete live/recent fixture list, but prefer a genuinely live game.
  // If no game is live, select the next scheduled fixture so first-over predictions can open.
  const realLive = useMemo(
    () =>
      flatten(liveData).filter(
        (match) => type === "All" || match.group === type,
      ),
    [liveData, type],
  );
  const realUpcoming = useMemo(() => flatten(upcomingData), [upcomingData]);
  const selectedReal = useMemo(
    () => realLive.find((match) => String(match.id) === String(selected)),
    [realLive, selected],
  );
  const selectedUpcoming = useMemo(
    () => realUpcoming.find((match) => String(match.id) === String(selected)),
    [realUpcoming, selected],
  );
  useEffect(() => {
    const selectedStillAvailable = [...realLive, ...realUpcoming].some(
      (match) => String(match.id) === String(selected),
    );
    // Wait for both feeds before the first auto-selection, so a completed result
    // cannot win a race against the upcoming-fixtures response.
    if (
      (!selected && liveData !== null && upcomingData !== null) ||
      (selected && !selectedStillAvailable)
    ) {
      const next =
        realLive.find(isInProgressMatch) || realUpcoming[0] || realLive[0];
      if (next?.id != null) setSelected(String(next.id));
    }
  }, [realLive, realUpcoming, selected, liveData, upcomingData]);

  const loadLive = useCallback(async () => {
    try {
      const data = await API("/api/scores/live");
      setLiveData(data);
      if (flatten(data).length) setPageError("");
      else
        setPageError(
          "No live or recent matches are available right now. Please refresh in a moment.",
        );
    } catch (err) {
      setLiveData({ groups: [] });
      setPageError(err.message);
    }
  }, []);
  const loadUpcoming = useCallback(async () => {
    try {
      setUpcomingData(await API("/api/scores/upcoming"));
    } catch {
      setUpcomingData({ groups: [] });
    }
  }, []);

  const loadLeaderboard = useCallback(async () => {
    if (!selected) return;
    // Keep the leaderboard endpoint active so external over predictions are settled,
    // while the public Top predictors panel stays hidden as requested.
    await API(`/api/matches/${encodeURIComponent(selected)}/leaderboard`).catch(
      () => {},
    );
  }, [selected]);
  useEffect(() => {
    setAllMatchBalls([]);
    setAllBallsError("");
    if (!selected || selected === "demo" || selectedUpcoming) {
      setExternalDetails(null);
      setExternalScorecard(null);
      return;
    }
    let active = true;
    const loadLiveScore = async () => {
      try {
        const data = await API(
          `/api/scores/live-score?match=${encodeURIComponent(selected)}`,
        );
        if (active) setExternalDetails(data);
      } catch (error) {
        if (active) setExternalDetails({ error: error.message });
      }
    };
    const loadScorecard = async () => {
      try {
        const data = await API(
          `/api/scores/scorecard?match=${encodeURIComponent(selected)}`,
        );
        if (active) setExternalScorecard(data);
      } catch {
        if (active) setExternalScorecard(null);
      }
    };
    loadLiveScore();
    loadScorecard();
    const liveTimer = setInterval(loadLiveScore, 5000);
    const cardTimer = setInterval(loadScorecard, 15000);
    return () => {
      active = false;
      clearInterval(liveTimer);
      clearInterval(cardTimer);
    };
  }, [selected, selectedUpcoming?.id]);

  // Fetch the complete delivery commentary for every innings in the selected match.
  // The lightweight live-score endpoint intentionally contains only a short recent-ball window.
  const scorecardInningsSignature = (externalScorecard?.innings || [])
    .map((item, index) =>
      Number(item.innings_id ?? item.inningsId ?? index + 1),
    )
    .filter((value) => Number.isFinite(value) && value > 0)
    .join(",");
  useEffect(() => {
    if (!selected || selected === "demo" || selectedUpcoming) {
      setAllMatchBalls([]);
      return undefined;
    }
    let active = true;
    const loadAllBalls = async () => {
      setAllBallsLoading(true);
      setAllBallsError("");
      try {
        const inningsFromCard = scorecardInningsSignature
          ? scorecardInningsSignature.split(",").map(Number)
          : [];
        const currentInnings = Number(externalDetails?.live?.innings_id) || 1;
        const inningsIds = [
          ...new Set([...inningsFromCard, currentInnings]),
        ].sort((a, b) => a - b);
        const responses = await Promise.all(
          inningsIds.map(async (inningsId) => {
            const data = await API(
              `/api/scores/full-commentary?match=${encodeURIComponent(selected)}&innings=${inningsId}`,
            );
            return (data.innings || []).flatMap((block) =>
              (block.commentary || []).map((entry) => ({
                ...entry,
                innings_id: Number(
                  entry.innings_id ?? block.innings_id ?? inningsId,
                ),
              })),
            );
          }),
        );
        const rows = responses.flat();
        const uniqueRows = [
          ...new Map(
            rows.map((row) => [
              `${row.innings_id}|${row.time || ""}|${row.over ?? ""}|${row.ball_number ?? ""}|${row.text || ""}`,
              row,
            ]),
          ).values(),
        ];
        const sorted = uniqueRows.sort((a, b) => {
          const inningsDiff =
            (Number(a.innings_id) || 0) - (Number(b.innings_id) || 0);
          if (inningsDiff) return inningsDiff;
          const overDiff = (Number(a.over) || 0) - (Number(b.over) || 0);
          if (overDiff) return overDiff;
          const ballDiff =
            (Number(a.ball_number) || 0) - (Number(b.ball_number) || 0);
          if (ballDiff) return ballDiff;
          return String(a.time || "").localeCompare(String(b.time || ""));
        });
        if (active) setAllMatchBalls(sorted);
      } catch (error) {
        if (active)
          setAllBallsError(
            error.message ||
              "Full ball-by-ball commentary is not available yet.",
          );
      } finally {
        if (active) setAllBallsLoading(false);
      }
    };
    loadAllBalls();
    const timer = setInterval(loadAllBalls, 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [
    selected,
    selectedUpcoming?.id,
    scorecardInningsSignature,
    externalDetails?.live?.innings_id,
    allBallsRefreshToken,
  ]);
  useEffect(() => {
    if (!selected || selected === "demo") return;
    const wickets = Number(externalDetails?.live?.batting_team?.wickets);
    if (!Number.isFinite(wickets)) return;
    const previous = lastWicketRef.current;
    if (
      previous.matchId === selected &&
      previous.wickets !== null &&
      wickets > previous.wickets &&
      notificationsEnabled &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      new Notification("Wicket in the live match", {
        body: `A wicket has fallen. The live match score is now ${externalDetails?.live?.batting_team?.runs ?? "—"}/${wickets}.`,
      });
    }
    lastWicketRef.current = { matchId: selected, wickets };
  }, [externalDetails, selected, notificationsEnabled]);
  useEffect(() => {
    loadLive();
    loadUpcoming();
    loadLeaderboard();
    const liveId = setInterval(loadLive, 15000);
    const upId = setInterval(loadUpcoming, 180000);
    return () => {
      clearInterval(liveId);
      clearInterval(upId);
    };
  }, [loadLive, loadUpcoming, loadLeaderboard]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
  // Live group chat alerts. Listens here so it works even when the chat panel is closed.
  useEffect(() => {
    if (!token || !notificationsEnabled || typeof Notification === "undefined")
      return;
    const options = { auth: { token }, transports: ["websocket", "polling"] };
    const socket = API_BASE_URL ? io(API_BASE_URL, options) : io(options);
    socket.on("connect", () => socket.emit("join", { matchId: "community" }));
    socket.on("chat:message", async (message) => {
      const mine =
        message.userId === user.id || message.username === user.username;
      if (mine || Notification.permission !== "granted") return;
      const title = `${message.displayName || message.name || message.username || "Fan"} · Match Fans`;
      const details = {
        body: message.text,
        icon: "/icon.svg",
        tag: `chat-${message._id}`,
      };
      try {
        const registration = await navigator.serviceWorker?.getRegistration();
        if (registration) await registration.showNotification(title, details);
        else new Notification(title, details);
      } catch {}
    });
    return () => socket.disconnect();
  }, [token, notificationsEnabled, user.id, user.username]);
  const toggleNotifications = async () => {
    if (notificationsEnabled) {
      setNotificationsEnabled(false);
      localStorage.setItem("krikbuzz-notifications-enabled", "false");
      try {
        const registration = await navigator.serviceWorker?.getRegistration();
        const subscription = await registration?.pushManager?.getSubscription();
        if (subscription) {
          await API(
            "/api/push/unsubscribe",
            {
              method: "POST",
              body: JSON.stringify({ endpoint: subscription.endpoint }),
            },
            token,
          ).catch(() => {});
          await subscription.unsubscribe();
        }
      } catch {}
      return;
    }
    if (typeof Notification === "undefined")
      return setPageError("Browser notifications are not supported.");
    let permission = Notification.permission;
    if (permission === "default")
      permission = await Notification.requestPermission();
    setNoticePermission(permission);
    if (permission !== "granted")
      return setPageError(
        "Allow notifications for this site in Firefox settings, then try again.",
      );
    setNotificationsEnabled(true);
    localStorage.setItem("krikbuzz-notifications-enabled", "true");
    try {
      const registration = await navigator.serviceWorker.ready;
      const pushConfig = await API("/api/push/key");
      if (pushConfig.publicKey && pushConfig.enabled) {
        const decodeKey = (value) => {
          const padding = "=".repeat((4 - (value.length % 4)) % 4);
          const raw = atob(
            (value + padding).replace(/-/g, "+").replace(/_/g, "/"),
          );
          return Uint8Array.from(
            [...raw].map((character) => character.charCodeAt(0)),
          );
        };
        let subscription = await registration.pushManager.getSubscription();
        if (!subscription)
          subscription = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: decodeKey(pushConfig.publicKey),
          });
        await API(
          "/api/push/subscribe",
          { method: "POST", body: JSON.stringify(subscription) },
          token,
        );
      }
    } catch (error) {
      setPageError(
        `On-device alerts are enabled, but background push could not be set up: ${error.message}`,
      );
    }
  };
  const navigate = (view) => {
    setActiveView(view);
    setSettingsOpen(false);
    const targets = {
      live: "scoreboard-panel",
      upcoming: "upcoming-panel",
      predict: "prediction-panel",
      ask: "ask-panel",
    };
    // Mobile navigation is an in-page shortcut; all dashboard sections stay mounted and visible.
    document
      .getElementById(targets[view] || targets.live)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const refreshMatchInsights = async () => {
    if (!selected || insightsRefreshing) return;
    setInsightsRefreshing(true);
    setPageError("");
    try {
      const matchQuery = encodeURIComponent(selected);
      const feedRequests = [
        API("/api/scores/live"),
        API("/api/scores/upcoming"),
      ];
      const matchRequests = selectedUpcoming
        ? []
        : [
            API(`/api/scores/live-score?match=${matchQuery}`),
            API(`/api/scores/scorecard?match=${matchQuery}`),
          ];
      const results = await Promise.allSettled([
        ...feedRequests,
        ...matchRequests,
      ]);
      const [liveResult, upcomingResult, scoreResult, cardResult] = results;
      let successCount = 0;
      if (liveResult.status === "fulfilled") {
        setLiveData(liveResult.value);
        successCount += 1;
      }
      if (upcomingResult.status === "fulfilled") {
        setUpcomingData(upcomingResult.value);
        successCount += 1;
      }
      if (!selectedUpcoming && scoreResult?.status === "fulfilled") {
        setExternalDetails(scoreResult.value);
        successCount += 1;
      }
      if (!selectedUpcoming && cardResult?.status === "fulfilled") {
        setExternalScorecard(cardResult.value);
        successCount += 1;
      }
      if (selectedUpcoming) {
        setExternalDetails(null);
        setExternalScorecard(null);
      }
      setAllBallsRefreshToken((value) => value + 1);
      if (!successCount) {
        const failed = results.find((result) => result.status === "rejected");
        throw new Error(
          failed?.reason?.message ||
            "The score service did not return updated data.",
        );
      }
    } catch (error) {
      setPageError(`Could not refresh match insights: ${error.message}`);
    } finally {
      setInsightsRefreshing(false);
    }
  };

  const loadSummary = async () => {
    if (!selected) return;
    try {
      const innings = Number(liveExternal?.innings_id) || 1;
      const data = await API(
        `/api/scores/highlights?match=${encodeURIComponent(selected)}&innings=${innings}`,
      );
      const highlights = (data.highlights || [])
        .map((item) => item.text)
        .filter(Boolean)
        .slice(0, 6);
      setSummary({
        summary:
          data.has_content && highlights.length
            ? `Official Cricbuzz highlights for innings ${innings}.`
            : "No official highlights are available for this innings yet.",
        highlights,
      });
    } catch (err) {
      setPageError(err.message);
    }
  };
  const selectedMatch = selectedReal || selectedUpcoming;
  const stateLabel = selectedMatch
    ? `${selectedMatch.description || (selectedUpcoming ? "Upcoming match" : "Live match")} · ${selectedMatch.seriesName || "Cricbuzz data"}`
    : "Waiting for a real live match";
  const team1 = selectedReal?.team1;
  const team2 = selectedReal?.team2;
  const liveExternal = externalDetails?.live;
  const realBattingTeam = selectedReal
    ? [team1, team2].find(
        (team) => String(team?.id) === String(liveExternal?.batting_team?.id),
      ) || team1
    : null;
  const realBowlingTeam = selectedReal
    ? realBattingTeam === team1
      ? team2
      : team1
    : null;
  const realOtherInnings = realBowlingTeam?.innings?.at(-1);
  const displayRuns =
    liveExternal?.batting_team?.runs ?? realBattingTeam?.innings?.at(-1)?.runs;
  const displayWickets =
    liveExternal?.batting_team?.wickets ??
    realBattingTeam?.innings?.at(-1)?.wickets;
  const displayOvers =
    liveExternal?.overs ?? realBattingTeam?.innings?.at(-1)?.overs;
  const scoreName = displayText(
    realBattingTeam?.name ||
      selectedUpcoming?.team1?.name ||
      selectedUpcoming?.team1?.short_name,
    "Batting team",
  );
  const opponentName = displayText(
    realBowlingTeam?.name ||
      selectedUpcoming?.team2?.name ||
      selectedUpcoming?.team2?.short_name,
    "Bowling team",
  );
  const externalCommentary = externalDetails?.recent_balls?.find(
    (item) => item?.text,
  )?.text;
  const commentary =
    externalCommentary ||
    liveExternal?.status ||
    selectedReal?.status ||
    "Live match updates are loading.";
  const currentRate = liveExternal?.current_run_rate ?? "—";
  const recentExternalBalls = String(liveExternal?.recent_balls || "")
    .split(/\s+/)
    .filter(Boolean);
  const liveBatters = [liveExternal?.striker, liveExternal?.non_striker].filter(
    (player) => player?.name,
  );
  const scorecardInnings =
    externalScorecard?.innings?.find(
      (innings) =>
        String(innings.batting_team?.id) ===
        String(liveExternal?.batting_team?.id),
    ) || externalScorecard?.innings?.at(-1);
  const fallbackBatters = (scorecardInnings?.batting || [])
    .filter((batter) => !batter.dismissal && batter.player?.name)
    .slice(-2)
    .map((batter) => ({
      id: batter.player.id,
      name: batter.player.name,
      runs: batter.runs,
      balls: batter.balls,
      strike_rate: batter.strike_rate,
    }));
  const currentBatters = liveBatters.length ? liveBatters : fallbackBatters;
  const handleDockPointerMove = (event) => {
    if (event.pointerType === "touch") return;
    const dockRect = event.currentTarget.getBoundingClientRect();
    const tilt =
      ((event.clientY - (dockRect.top + dockRect.height / 2)) /
        Math.max(1, dockRect.height)) *
      -3;
    event.currentTarget.style.setProperty(
      "--dock-tilt",
      `${tilt.toFixed(2)}deg`,
    );
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    buttons.forEach((button) => {
      const rect = button.getBoundingClientRect();
      const distance = Math.abs(event.clientX - (rect.left + rect.width / 2));
      const influence = Math.max(0, 1 - distance / 118);
      button.style.setProperty(
        "--dock-scale",
        (1 + influence * 0.28).toFixed(3),
      );
      button.style.setProperty("--dock-lift", `${influence * 8}px`);
    });
  };
  const resetDockMagnification = (event) => {
    event.currentTarget.style.setProperty("--dock-tilt", "0deg");
    event.currentTarget.querySelectorAll("button").forEach((button) => {
      button.style.setProperty("--dock-scale", "1");
      button.style.setProperty("--dock-lift", "0px");
    });
  };

  const matchesQuery = (match) =>
    [
      match.team1?.name,
      match.team1?.short_name,
      match.team2?.name,
      match.team2?.short_name,
      match.seriesName,
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  const listedMatches = realLive.filter(
    (match) =>
      matchesQuery(match) &&
      (matchTab === "all" ||
        isCompletedMatch(match) === (matchTab === "completed")),
  );
  const goTo = (id, tab) => {
    if (tab) setMatchTab(tab);
    document
      .getElementById(id)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const mobileChatPortal = chatOpen
    ? createPortal(
        <div
          className="mobile-chat-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Match Fans group chat"
          onClick={(event) => {
            if (event.target === event.currentTarget) setChatOpen(false);
          }}
        >
          <ChatPanel
            key="mobile-community-chat"
            user={user}
            token={token}
            matchId="community"
            onClose={() => setChatOpen(false)}
          />
        </div>,
        document.body,
      )
    : null;

  const mobileSettingsPortal = settingsOpen
    ? createPortal(
        <div
          className="mobile-settings-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Profile and settings"
          onClick={(event) => {
            if (event.target === event.currentTarget) setSettingsOpen(false);
          }}
        >
          <section className="mobile-settings-sheet">
            <header className="mobile-settings-heading">
              <div>
                <p className="eyebrow">YOUR MATCH DESK</p>
                <h2>Profile & settings</h2>
              </div>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                aria-label="Close settings"
              >
                <UiIcon name="close" size={19} />
              </button>
            </header>
            <ProfileCard
              user={user}
              token={token}
              onProfileUpdated={onProfileUpdated}
              theme={theme}
              onThemeChange={onThemeChange}
              onLogout={onLogout}
            />
          </section>
        </div>,
        document.body,
      )
    : null;

  const predictionPanel = (
    <PredictionPanel
      token={token}
      liveExternal={liveExternal}
      onLeaderboard={loadLeaderboard}
      matchId={selected}
      matchStatus={
        selectedReal
          ? matchStatusText(selectedReal)
          : matchStatusText(selectedUpcoming)
      }
      isUpcoming={Boolean(selectedUpcoming)}
      username={user.username}
      notificationsEnabled={notificationsEnabled}
    />
  );
  const askPanel = <AskMatch token={token} matchId={selected} />;

  return (
    <>
      <div
        className="app-shell"
        data-theme={theme}
        data-mobile-view={activeView}
      >
        <header className="topbar">
          <div className="mobile-header-design">
            <div className="mobile-header-brand-row">
              <a
                className="mobile-header-brand"
                href="#home"
                aria-label="Krikbuzz Live home"
              >
                <KbLogo />
                <span className="mobile-header-brand-copy">
                  <strong>
                    Krikbuzz <em>LIVE</em>
                  </strong>
                  <small>Where Cricket Meets Its Fans.</small>
                </span>
              </a>
              <div className="mobile-header-actions">
                <button
                  className="mobile-header-profile"
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  aria-label="Open profile and settings"
                  title="Profile and settings"
                >
                  {user.avatar ? (
                    <img src={user.avatar} alt="" />
                  ) : (
                    (user.name || user.username || "F")
                      .slice(0, 1)
                      .toUpperCase()
                  )}
                </button>
                <button
                  className={`mobile-header-menu-trigger ${mobileMenuOpen ? "active" : ""}`}
                  type="button"
                  aria-label="Open navigation menu"
                  aria-expanded={mobileMenuOpen}
                  aria-haspopup="true"
                  onClick={() => setMobileMenuOpen((open) => !open)}
                >
                  <span aria-hidden="true">⋮</span>
                </button>
                {mobileMenuOpen && (
                  <>
                    <button
                      className="mobile-menu-backdrop"
                      type="button"
                      aria-label="Close menu"
                      onClick={() => setMobileMenuOpen(false)}
                    />
                    <nav
                      className="mobile-more-menu"
                      aria-label="More navigation options"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          navigate("live");
                          setMobileMenuOpen(false);
                        }}
                      >
                        <UiIcon name="live" size={16} /> Live scores
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigate("upcoming");
                          setMobileMenuOpen(false);
                        }}
                      >
                        <UiIcon name="calendar" size={16} /> Upcoming fixtures
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigate("live");
                          setMatchTab("completed");
                          setMobileMenuOpen(false);
                        }}
                      >
                        <UiIcon name="target" size={16} /> Completed matches
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigate("predict");
                          setMobileMenuOpen(false);
                        }}
                      >
                        <UiIcon name="target" size={16} /> Fan predictions
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigate("ask");
                          setMobileMenuOpen(false);
                        }}
                      >
                        <UiIcon name="ask" size={16} /> Ask the match
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSettingsOpen(true);
                          setMobileMenuOpen(false);
                        }}
                      >
                        <UiIcon name="ask" size={16} /> Profile & settings
                      </button>
                    </nav>
                  </>
                )}
              </div>
            </div>
            <nav className="mobile-header-links" aria-label="Match navigation">
              <button
                type="button"
                className={activeView === "live" ? "active" : ""}
                onClick={() => navigate("live")}
              >
                <UiIcon name="live" size={14} /> Live scores
              </button>
              <button
                type="button"
                className={activeView === "predict" ? "active" : ""}
                onClick={() => navigate("predict")}
              >
                <UiIcon name="target" size={14} /> Fan predictions
              </button>
              <button
                type="button"
                className={activeView === "ask" ? "active" : ""}
                onClick={() => navigate("ask")}
              >
                <UiIcon name="ask" size={14} /> Ask the match
              </button>
            </nav>
            <div className="mobile-header-respect">
              <span>★</span> Cricket, Connected.
            </div>
          </div>
          <a className="brand" href="#home">
            <span>🏏</span> Krikbuzz <em>Live</em>
          </a>
          <div className="desktop-nav-wrap">
            <GooeyNav
              items={[
                {
                  label: "Live scores",
                  href: "#",
                  icon: <UiIcon name="live" size={15} />,
                },
                {
                  label: "Coming up",
                  href: "#",
                  icon: <UiIcon name="calendar" size={15} />,
                },
                {
                  label: "Predict",
                  href: "#",
                  icon: <UiIcon name="target" size={15} />,
                },
                {
                  label: "Ask match",
                  href: "#",
                  icon: <UiIcon name="ask" size={15} />,
                },
              ]}
              initialActiveIndex={[
                "live",
                "upcoming",
                "predict",
                "ask",
              ].indexOf(activeView)}
              activeIndex={["live", "upcoming", "predict", "ask"].indexOf(
                activeView,
              )}
              onChange={(index) =>
                navigate(["live", "upcoming", "predict", "ask"][index])
              }
              theme={theme}
              color="#00B4D8"
              size="sm"
              frame
              animationTime={600}
              particleCount={12}
              spread={46}
              timeVariance={260}
              gooeyness={0.48}
              wobble={0.42}
              hoverEffect
              colors={["#00B4D8", "#63D8EB", "#008EAB"]}
              className="desktop-gooey-nav"
            />
          </div>
          <div className="topbar-actions">
            <input
              className="arena-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search matches, teams..."
              aria-label="Search matches and teams"
            />
            <span className="live-indicator">
              <i /> LIVE CENTRE
            </span>
            <button
              className="mobile-settings-btn profile-trigger-btn"
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Open profile and settings"
              title="Profile and settings"
            >
              {user.avatar ? (
                <img src={user.avatar} alt="" />
              ) : (
                <span>
                  {(user.name || user.username || "F")
                    .slice(0, 1)
                    .toUpperCase()}
                </span>
              )}
            </button>
          </div>
        </header>
        <nav
          className="mobile-nav"
          aria-label="Mobile sections"
          onPointerMove={handleDockPointerMove}
          onPointerLeave={resetDockMagnification}
        >
          <button
            type="button"
            className={activeView === "live" ? "active" : ""}
            onClick={() => navigate("live")}
          >
            <b>
              <UiIcon name="live" size={19} />
            </b>
            <span>Live</span>
          </button>
          <button
            type="button"
            className={activeView === "upcoming" ? "active" : ""}
            onClick={() => navigate("upcoming")}
          >
            <b>
              <UiIcon name="calendar" size={19} />
            </b>
            <span>Upcoming</span>
          </button>
          <button
            type="button"
            className={activeView === "predict" ? "active" : ""}
            onClick={() => navigate("predict")}
          >
            <b>
              <UiIcon name="target" size={19} />
            </b>
            <span>Predict</span>
          </button>
          <button
            type="button"
            className={activeView === "ask" ? "active" : ""}
            onClick={() => navigate("ask")}
          >
            <b>
              <UiIcon name="ask" size={19} />
            </b>
            <span>Ask</span>
          </button>
        </nav>
        <aside className="arena-sidebar">
          <nav aria-label="Main">
            {[
              [
                "Home",
                "live",
                () => window.scrollTo({ top: 0, behavior: "smooth" }),
              ],
              ["Live matches", "live", () => goTo("match-list-panel", "live")],
              ["Coming up", "calendar", () => goTo("upcoming-panel")],
              [
                "Completed",
                "target",
                () => goTo("match-list-panel", "completed"),
              ],
              ["Predict", "target", () => goTo("prediction-panel")],
              ["Ask match", "ask", () => goTo("ask-panel")],
              ["Profile & settings", "ask", () => setSettingsOpen(true)],
            ].map(([label, icon, action], index) => (
              <button
                type="button"
                key={label}
                className={index === 0 ? "home" : ""}
                onClick={action}
              >
                <UiIcon name={icon} size={18} /> {label}
              </button>
            ))}
          </nav>
          <div className="arena-promo">
            <b>Cricket</b>
            <strong>Unites Us</strong>
            <small>#KrikbuzzLive</small>
          </div>
        </aside>
        <main className="page" id="home">
          <footer className="site-footer">
            <div className="footer-brand">
              <KbLogo />
              <b>
                Krikbuzz <em>Live</em>
              </b>
              <small>Where Cricket Meets Its Fans.</small>
            </div>
            <div className="footer-links">
              <button onClick={() => navigate("live")}>Live scores</button>
              <button onClick={() => navigate("predict")}>
                Fan predictions
              </button>
              <button onClick={() => navigate("ask")}>Ask the match</button>
              <button
                type="button"
                className="banner-profile"
                onClick={() => setSettingsOpen(true)}
                aria-label="Open profile and settings"
                title="Profile and settings"
              >
                {user.avatar ? (
                  <img src={user.avatar} alt="" />
                ) : (
                  (user.name || user.username || "F").slice(0, 1).toUpperCase()
                )}
              </button>
            </div>
            <p>Stay respectful in the stands. Enjoy the game.</p>
          </footer>
          <div className="page-intro">
            <div>
              <p className="eyebrow">MATCH CENTRE · LIVE UPDATES</p>
              <h1>Live cricket, all in one place.</h1>
              <p>
                Follow the score. Join the conversation. Back your prediction.
              </p>
            </div>
            <button
              className={`notify-btn ${notificationsEnabled ? "enabled" : "disabled"}`}
              onClick={toggleNotifications}
              aria-pressed={notificationsEnabled}
              aria-label={
                notificationsEnabled
                  ? "Match alerts are on. Tap to turn off."
                  : "Get match alerts"
              }
            >
              <UiIcon name="bell" size={17} />
              <span>
                {notificationsEnabled ? "Match alerts on" : "Get match alerts"}
              </span>
            </button>
          </div>
          {pageError && (
            <div className="page-alert" role="status">
              {pageError}
              <button
                onClick={() => {
                  setPageError("");
                  loadLive();
                  loadUpcoming();
                }}
              >
                Retry
              </button>
            </div>
          )}
          <div className="layout">
            <aside className="left-column">
              <section
                className="panel panel-pad match-list-panel"
                id="match-list-panel"
              >
                <div className="section-heading">
                  <div>
                    <p className="eyebrow">ON THE FIELD</p>
                    <h2>Live & recent matches</h2>
                  </div>
                  <span className="count-chip">{realLive.length}</span>
                </div>
                <div className="arena-tabs">
                  {[
                    ["live", "Live matches"],
                    ["completed", "Completed"],
                    ["all", "All matches"],
                  ].map(([id, label]) => (
                    <button
                      type="button"
                      key={id}
                      aria-pressed={matchTab === id}
                      onClick={() => setMatchTab(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {!!realLive.length && !listedMatches.length && (
                  <p className="empty-note">
                    No matches fit this tab or search.
                  </p>
                )}
                {!!listedMatches.length && (
                  <div className="match-list-scroll">
                    {listedMatches.map((match) => (
                      <MatchCard
                        key={match.id}
                        match={match}
                        selected={String(selected) === String(match.id)}
                        onClick={() => {
                          setSelected(String(match.id));
                          document
                            .getElementById("scoreboard-panel")
                            ?.scrollIntoView({
                              behavior: "smooth",
                              block: "start",
                            });
                          setExternalDetails(null);
                          setExternalScorecard(null);
                          setSummary(null);
                        }}
                      />
                    ))}
                  </div>
                )}
                {!realLive.length && (
                  <div className="empty-note">
                    <b>No live or recent matches are available right now.</b>
                    <br />
                    Matches will appear here as soon as the cricket feed returns
                    them.
                    <br />
                    <button className="retry-link" onClick={loadLive}>
                      Refresh matches
                    </button>
                  </div>
                )}
                <div className="filter-row">
                  {TYPES.map((item) => (
                    <button
                      key={item}
                      onClick={() => setType(item)}
                      className={type === item ? "selected" : ""}
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </section>
              <section
                className="panel panel-pad upcoming-panel"
                id="upcoming-panel"
              >
                <div className="section-heading">
                  <div>
                    <p className="eyebrow">NEXT ON THE CALENDAR</p>
                    <h2>Coming up</h2>
                  </div>
                  <span>📅</span>
                </div>
                {realUpcoming
                  .filter(matchesQuery)
                  .slice(0, 5)
                  .map((match) => (
                    <button
                      type="button"
                      className={`upcoming-row ${String(selected) === String(match.id) ? "selected" : ""}`}
                      key={match.id}
                      onClick={() => {
                        setSelected(String(match.id));
                        document
                          .getElementById("scoreboard-panel")
                          ?.scrollIntoView({
                            behavior: "smooth",
                            block: "start",
                          });
                        setExternalDetails(null);
                        setExternalScorecard(null);
                        setSummary(null);
                      }}
                    >
                      <span>
                        <b>
                          {displayText(
                            match.team1?.short_name || match.team1?.name,
                            "TBC",
                          )}{" "}
                          vs{" "}
                          {displayText(
                            match.team2?.short_name || match.team2?.name,
                            "TBC",
                          )}
                        </b>
                        <small>{match.description || match.seriesName}</small>
                      </span>
                      <time>
                        {match.start_time
                          ? new Date(match.start_time).toLocaleDateString(
                              "en-IN",
                              { day: "numeric", month: "short" },
                            )
                          : "Soon"}
                      </time>
                    </button>
                  ))}
                {!realUpcoming.length && (
                  <p className="empty-note">
                    Upcoming fixtures will appear here when available.
                  </p>
                )}
              </section>
              <section className="panel match-day-panel" id="match-day-panel">
                <div className="section-heading">
                  <h2>🏆 Match Day at a Glance</h2>
                  <span className="match-day-icon" aria-hidden="true">
                    📅
                  </span>
                </div>
                <div className="match-day-stats">
                  {[
                    ["📺", "Live & Recent Matches", realLive.length],
                    ["🗓️", "Upcoming Fixtures", realUpcoming.length],
                    ["🏏", "Available Deliveries", allMatchBalls.length],
                    ["👥", "Batters Identified", currentBatters.length],
                  ].map(([icon, label, value]) => (
                    <div className="md-row" key={label}>
                      <span>
                        <i aria-hidden="true">{icon}</i>
                        {label}
                      </span>
                      <b>{value}</b>
                    </div>
                  ))}
                </div>
                <p className="match-day-note">
                  {selectedUpcoming
                    ? "Your selected fixture is scheduled. The first-over prediction window is open."
                    : selectedReal
                      ? `${selectedReal.description || "Selected match"} · ${selectedReal.state || selectedReal.status || "Match feed connected"}`
                      : "Select a match to see its live details and fan challenge."}
                </p>
              </section>
              <section
                className="panel desktop-match-insights"
                aria-live="polite"
              >
                <div className="section-heading">
                  <div>
                    <p className="eyebrow">MATCH CENTRE</p>
                    <h2>Live match insights</h2>
                  </div>
                  <button
                    className={`insight-refresh ${insightsRefreshing ? "is-refreshing" : ""}`}
                    type="button"
                    onClick={refreshMatchInsights}
                    disabled={
                      (!selectedReal && !selectedUpcoming) || insightsRefreshing
                    }
                    aria-label="Refresh selected match details"
                    title="Refresh selected match details"
                  >
                    {insightsRefreshing ? "Refreshing…" : "↻ Refresh"}
                  </button>
                </div>
                {!selectedMatch ? (
                  <p className="insight-muted">
                    Select a match to see its score, current batters and match
                    status.
                  </p>
                ) : (
                  <>
                    <div className="insight-status">
                      <span
                        className={`insight-status-dot ${selectedUpcoming ? "upcoming" : isCompletedMatch(selectedReal) ? "result" : "live"}`}
                      />
                      {selectedUpcoming
                        ? "UPCOMING FIXTURE"
                        : selectedReal?.status_category === "completed" ||
                            isCompletedMatch(selectedReal)
                          ? "MATCH RESULT"
                          : "LIVE MATCH"}
                      <small>
                        {liveExternal?.updated_at
                          ? `Updated ${new Date(liveExternal.updated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                          : externalScorecard?.updated_at
                            ? `Scorecard ${new Date(externalScorecard.updated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                            : "Waiting for score update"}
                      </small>
                    </div>
                    <div className="insight-score-line">
                      <div>
                        <b>
                          {displayText(
                            liveExternal?.batting_team?.name ||
                              scorecardInnings?.batting_team?.name ||
                              scoreName,
                            "Batting team",
                          )}
                        </b>
                        <small>
                          {selectedMatch.description ||
                            selectedMatch.seriesName ||
                            "Selected match"}
                        </small>
                      </div>
                      <strong>
                        {(liveExternal?.batting_team?.runs ??
                          scorecardInnings?.score?.runs ??
                          displayRuns) != null
                          ? `${liveExternal?.batting_team?.runs ?? scorecardInnings?.score?.runs ?? displayRuns}/${liveExternal?.batting_team?.wickets ?? scorecardInnings?.score?.wickets ?? displayWickets ?? 0}`
                          : "—"}
                      </strong>
                    </div>
                    <div className="insight-mini-grid">
                      <div>
                        <b>
                          {liveExternal?.overs ??
                            scorecardInnings?.score?.overs ??
                            displayOvers ??
                            "—"}
                        </b>
                        <small>Overs</small>
                      </div>
                      <div>
                        <b>
                          {liveExternal?.current_run_rate ??
                            scorecardInnings?.score?.run_rate ??
                            currentRate ??
                            "—"}
                        </b>
                        <small>Run rate</small>
                      </div>
                      <div>
                        <b>{liveExternal?.required_run_rate ?? "—"}</b>
                        <small>Required</small>
                      </div>
                    </div>
                    <div className="insight-divider" />
                    <h3>At the crease</h3>
                    {currentBatters.length ? (
                      currentBatters.map((player) => (
                        <div
                          className="insight-player"
                          key={player.id || player.name}
                        >
                          <span>{player.name}</span>
                          <b>
                            {player.runs ?? 0} ({player.balls ?? 0})
                          </b>
                        </div>
                      ))
                    ) : (
                      <p className="insight-muted">
                        Batter details are not available in the current live
                        feed.
                      </p>
                    )}
                    <div className="insight-divider" />
                    <h3>Last available delivery</h3>
                    <p className="insight-last-ball">
                      {externalCommentary ||
                        allMatchBalls.at(-1)?.text ||
                        liveExternal?.status ||
                        selectedReal?.status ||
                        "No delivery commentary is available yet."}
                    </p>
                  </>
                )}
              </section>
            </aside>

            <section className="middle-column">
              <article className="panel scoreboard-panel" id="scoreboard-panel">
                <div className="scoreboard-top">
                  <div>
                    <p className="eyebrow">{stateLabel}</p>
                    <span className="match-state">
                      <i />{" "}
                      {selectedUpcoming
                        ? "UPCOMING"
                        : selectedReal?.state ||
                          (selected ? "LIVE" : "WAITING")}
                    </span>
                  </div>
                  <div className="score-actions">
                    {!selectedUpcoming && (
                      <button
                        className="summary-btn"
                        onClick={loadSummary}
                        disabled={!selectedReal}
                      >
                        Innings highlights
                      </button>
                    )}
                  </div>
                </div>
                {!selected ? (
                  <div className="loading-block">
                    Waiting for a live or upcoming match…
                  </div>
                ) : selectedUpcoming ? (
                  <div className="upcoming-selected-state">
                    <span className="upcoming-state-chip">
                      📅 UPCOMING FIXTURE
                    </span>
                    <h2>
                      {selectedUpcoming.team1?.name ||
                        selectedUpcoming.team1?.short_name ||
                        "Team 1"}{" "}
                      vs{" "}
                      {displayText(
                        selectedUpcoming.team2?.name ||
                          selectedUpcoming.team2?.short_name,
                        "Team 2",
                      )}
                    </h2>
                    <p>
                      {selectedUpcoming.description || "Scheduled match"} ·{" "}
                      {selectedUpcoming.seriesName || "Cricket fixture"}
                    </p>
                    <p>
                      First-over fan predictions are open before the match
                      starts. Scorecard and commentary will appear when play
                      begins.
                    </p>
                  </div>
                ) : !externalDetails ? (
                  <div className="loading-block">
                    Loading the selected live match score…
                  </div>
                ) : (
                  <>
                    <div className="scoreboard-main">
                      <div className="batting-team">
                        <span
                          className="team-crest"
                          data-team={String(scoreName || "")}
                          aria-hidden="true"
                        >
                          {String(scoreName || "?")
                            .slice(0, 3)
                            .toUpperCase()}
                        </span>
                        <div className="team-title">🏏 {scoreName}</div>
                        <div className="score-number">
                          {displayRuns ?? "—"}/{displayWickets ?? "—"}
                        </div>
                        <small>{displayOvers ?? "0.0"} overs</small>
                      </div>
                      <div className="commentary-box">
                        <h3>Ball-by-ball commentary</h3>
                        {externalDetails?.recent_balls
                          ?.filter((item) => item?.text)
                          .slice(0, 2)
                          .map((item, index) => (
                            <div
                              className="commentary-line"
                              key={`${item.over}-${index}`}
                            >
                              <b>{item.over ?? "LIVE"}</b>
                              <span>{item.text}</span>
                            </div>
                          ))}
                        {!externalDetails?.recent_balls?.length && (
                          <div className="commentary-line">
                            <b>LIVE</b>
                            <span>{commentary}</span>
                          </div>
                        )}
                      </div>
                      <div className="bowling-team">
                        <span
                          className="team-crest"
                          data-team={String(opponentName || "")}
                          aria-hidden="true"
                        >
                          {String(opponentName || "?")
                            .slice(0, 3)
                            .toUpperCase()}
                        </span>
                        <div className="team-title">🏏 {opponentName}</div>
                        <div className="opponent-score">
                          {realOtherInnings
                            ? `${realOtherInnings.runs}/${realOtherInnings.wickets}`
                            : "Yet to bat"}
                        </div>
                        <small>
                          {realOtherInnings
                            ? `${realOtherInnings.overs} overs`
                            : ""}
                        </small>
                      </div>
                    </div>
                    <div className="chase-note">
                      {displayText(
                        selectedReal?.status || liveExternal?.status,
                        "Live match details",
                      )}
                    </div>
                    <div className="crease-panel">
                      <div className="crease-title">🏏 At the crease</div>
                      {currentBatters.length ? (
                        currentBatters.map((player) => (
                          <div
                            className="crease-player"
                            key={player.id || player.name}
                          >
                            <b>{player.name}</b>
                            <span>
                              {player.runs ?? 0} runs · {player.balls ?? 0}{" "}
                              balls
                            </span>
                            <small>
                              {player.strike_rate != null
                                ? `SR ${player.strike_rate}`
                                : "Batter"}
                            </small>
                          </div>
                        ))
                      ) : (
                        <p>
                          Current batter details are not available from the live
                          feed yet.
                        </p>
                      )}
                    </div>
                    <div className="stats-grid">
                      <div>
                        <b>{currentRate || "—"}</b>
                        <small>Run rate</small>
                      </div>
                      <div>
                        <b>{liveExternal?.required_run_rate ?? "—"}</b>
                        <small>Required rate</small>
                      </div>
                      <div>
                        <b>{liveExternal?.partnership?.runs ?? "—"}</b>
                        <small>Partnership</small>
                      </div>
                      <div>
                        <b>{liveExternal?.target ?? "—"}</b>
                        <small>Target</small>
                      </div>
                    </div>
                    <div
                      className="match-tabs"
                      role="group"
                      aria-label="Match view"
                    >
                      {[
                        ["balls", "Ball-by-ball"],
                        ["stats", "Stats"],
                      ].map(([key, label], i) => (
                        <button
                          type="button"
                          key={key}
                          aria-pressed={i === 0}
                          onClick={({ currentTarget: b }) => {
                            b.closest(".scoreboard-panel").dataset.tab = key;
                            [...b.parentElement.children].forEach((el) =>
                              el.setAttribute("aria-pressed", el === b),
                            );
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="recent-section all-balls-section">
                      <div className="section-heading">
                        <div>
                          <h3>All balls · Ball-by-ball</h3>
                          <small className="all-balls-count">
                            {allMatchBalls.length
                              ? `${allMatchBalls.length} deliveries across ${new Set(allMatchBalls.map((item) => item.innings_id)).size} innings`
                              : "Complete match delivery feed"}
                          </small>
                        </div>
                        <span className="feed-status">
                          {allBallsLoading ? "Updating…" : "Full innings feed"}
                        </span>
                      </div>
                      {allBallsError && (
                        <p className="all-balls-error">{allBallsError}</p>
                      )}
                      {!allMatchBalls.length && allBallsLoading && (
                        <p className="recent-label">
                          Loading every delivery from the score service…
                        </p>
                      )}
                      {!allMatchBalls.length &&
                        !allBallsLoading &&
                        !allBallsError && (
                          <p className="recent-label">
                            Full ball-by-ball details are not available for this
                            match yet.
                          </p>
                        )}
                      {!!allMatchBalls.length && (
                        <div className="all-balls-list">
                          {allMatchBalls.map((entry, index) => {
                            const eventText = (entry.events || [])
                              .map((event) =>
                                typeof event === "string"
                                  ? event
                                  : event?.name || event?.event || "",
                              )
                              .filter(Boolean)
                              .join(" · ");
                            const isWicket = /wicket|out|dismiss/i.test(
                              `${eventText} ${entry.text || ""}`,
                            );
                            const runs = entry.runs ?? entry.legal_runs;
                            const badge = isWicket
                              ? "W"
                              : runs === 4
                                ? "4"
                                : runs === 6
                                  ? "6"
                                  : runs != null
                                    ? String(runs)
                                    : "•";
                            return (
                              <article
                                className="all-ball-row"
                                key={`${entry.innings_id}-${entry.over}-${entry.ball_number}-${index}`}
                              >
                                <span
                                  className={`all-ball-badge ${isWicket ? "wicket" : runs === 4 || runs === 6 ? "boundary" : ""}`}
                                >
                                  {badge}
                                </span>
                                <div className="all-ball-copy">
                                  <div className="all-ball-meta">
                                    <b>Arjun</b>
                                    <span>
                                      Over {entry.over ?? "—"}
                                      {entry.ball_number
                                        ? ` · Ball ${entry.ball_number}`
                                        : ""}
                                    </span>
                                    {entry.batter?.name && (
                                      <span>{entry.batter.name}</span>
                                    )}
                                  </div>
                                  <p>
                                    {entry.text ||
                                      eventText ||
                                      "Delivery recorded"}
                                  </p>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </article>
              {summary && (
                <section className="panel summary-panel">
                  <div className="section-heading">
                    <h2>Innings summary</h2>
                    <button onClick={() => setSummary(null)}>Close</button>
                  </div>
                  <p>{summary.summary}</p>
                  <ul>
                    {summary.highlights?.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </section>
              )}
              {!isWide && predictionPanel}
              {!isWide && askPanel}
            </section>

            {isWide && <div className="ask-dock">{askPanel}</div>}

            <aside className="right-column">
              {!isMobile && (
                <ChatPanel user={user} token={token} matchId="community" />
              )}
              {isWide && predictionPanel}
            </aside>
          </div>
          <BottomRow
            matchId={selected}
            balls={allMatchBalls}
            onHighlights={() => {
              loadSummary();
              document
                .querySelector(".scoreboard-panel")
                ?.scrollIntoView({ behavior: "smooth" });
            }}
          />
        </main>
        {!chatOpen && (
          <button
            className="chat-fab"
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setChatOpen(true);
            }}
            aria-haspopup="dialog"
            aria-expanded={chatOpen}
            aria-label="Open Match Fans group chat"
          >
            <UiIcon name="chat" size={22} />
            <small>Match Fans</small>
          </button>
        )}
      </div>
      {mobileChatPortal}
      {mobileSettingsPortal}
    </>
  );
}

function AdminDonut({ items = [], title, subtitle }) {
  const total = items.reduce((sum, item) => sum + Number(item.value || 0), 0);
  const circumference = 2 * Math.PI * 43;
  const colors = ["#00B4D8", "#263746", "#8ADDEC"];
  let offset = 0;
  return (
    <section className="admin-card admin-donut-card">
      <div className="admin-card-heading">
        <div>
          <h3>{title}</h3>
          <p>{subtitle}</p>
        </div>
        <span className="admin-card-menu">•••</span>
      </div>
      <div className="admin-donut-wrap">
        <svg
          viewBox="0 0 120 120"
          role="img"
          aria-label={`${title} distribution`}
        >
          <circle
            cx="60"
            cy="60"
            r="43"
            fill="none"
            stroke="var(--admin-track)"
            strokeWidth="13"
          />
          {items.map((item, index) => {
            const length = total
              ? (circumference * Number(item.value || 0)) / total
              : 0;
            const circle = (
              <circle
                key={item.label}
                cx="60"
                cy="60"
                r="43"
                fill="none"
                stroke={colors[index % colors.length]}
                strokeWidth="13"
                strokeDasharray={`${length} ${circumference - length}`}
                strokeDashoffset={-offset}
                transform="rotate(-90 60 60)"
                className="admin-donut-segment"
              />
            );
            offset += length;
            return circle;
          })}
          <text x="60" y="57" textAnchor="middle" className="admin-donut-total">
            {total.toLocaleString()}
          </text>
          <text x="60" y="72" textAnchor="middle" className="admin-donut-label">
            TOTAL
          </text>
        </svg>
        <div className="admin-donut-legend">
          {items.map((item, index) => (
            <div key={item.label}>
              <i style={{ background: colors[index % colors.length] }} />
              <span>{item.label}</span>
              <b>{Number(item.value || 0).toLocaleString()}</b>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function AdminDashboard({ session, onLogout, theme, onThemeChange }) {
  const { token, user } = session;
  const [section, setSection] = useState("overview");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [lastUpdated, setLastUpdated] = useState(null);

  const loadOverview = useCallback(
    async (quiet = false) => {
      if (quiet) setRefreshing(true);
      else setLoading(true);
      setError("");
      try {
        const result = await API("/api/admin/overview", {}, token);
        setData(result);
        setLastUpdated(new Date());
      } catch (err) {
        setError(err.message || "Could not load admin dashboard.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token],
  );

  useEffect(() => {
    loadOverview();
    const timer = setInterval(() => loadOverview(true), 15000);
    return () => clearInterval(timer);
  }, [loadOverview]);

  const stats = data?.stats || {};
  const navigation = [
    { id: "overview", label: "Dashboard", icon: "▦", group: "OVERVIEW" },
    { id: "users", label: "Fans & users", icon: "♙", group: "OVERVIEW" },
    { id: "matches", label: "Matches", icon: "◉", group: "OVERVIEW" },
    { id: "predictions", label: "Predictions", icon: "◎", group: "MANAGEMENT" },
    { id: "chats", label: "Fan chats", icon: "▤", group: "MANAGEMENT" },
    { id: "settings", label: "Settings", icon: "⚙", group: "MANAGEMENT" },
  ];
  const activity = data?.activity || [];
  const maxBar = Math.max(
    1,
    ...activity.flatMap((item) => [item.signups || 0, item.messages || 0]),
  );
  const filteredUsers = (data?.recentUsers || []).filter((item) =>
    `${item.name} ${item.username} ${item.email}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const filteredChats = (data?.recentMessages || []).filter((item) =>
    `${item.username} ${item.text}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const filteredMatches = (data?.matches || []).filter((item) =>
    `${item.description} ${item.seriesName} ${item.team1?.name} ${item.team2?.name} ${item.status}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );

  const metricCards = [
    {
      label: "Total fans",
      value: stats.totalUsers ?? "—",
      icon: "♙",
      tone: "blue",
      note: `${stats.fanUsers ?? 0} fan accounts`,
    },
    {
      label: "Live matches",
      value: stats.liveMatchCount ?? "—",
      icon: "◉",
      tone: "cyan",
      note: `${stats.recentMatchCount ?? 0} recent / completed`,
    },
    {
      label: "Chat messages",
      value: stats.totalMessages ?? "—",
      icon: "▤",
      tone: "violet",
      note: `${stats.todayMessages ?? 0} today`,
    },
    {
      label: "Predictions",
      value: stats.totalPredictions ?? "—",
      icon: "◎",
      tone: "green",
      note: `${stats.settledPredictions ?? 0} settled`,
    },
  ];

  return (
    <div
      className={`admin-shell ${theme === "dark" ? "admin-dark" : "admin-light"}`}
    >
      <aside className="admin-sidebar">
        <div className="admin-brand">
          <span className="admin-brand-mark">K</span>
          <div>
            <b>Krikbuzz</b>
            <small>LIVE ADMIN</small>
          </div>
        </div>
        <div className="admin-side-label">OVERVIEW</div>
        {navigation
          .filter((item) => item.group === "OVERVIEW")
          .map((item) => (
            <button
              key={item.id}
              className={`admin-nav-item ${section === item.id ? "active" : ""}`}
              onClick={() => setSection(item.id)}
            >
              <span>{item.icon}</span>
              {item.label}
            </button>
          ))}
        <div className="admin-side-label">MANAGEMENT</div>
        {navigation
          .filter((item) => item.group === "MANAGEMENT")
          .map((item) => (
            <button
              key={item.id}
              className={`admin-nav-item ${section === item.id ? "active" : ""}`}
              onClick={() => setSection(item.id)}
            >
              <span>{item.icon}</span>
              {item.label}
            </button>
          ))}
        <div className="admin-sidebar-bottom">
          <div className="admin-avatar">
            {user.avatar ? (
              <img src={user.avatar} alt="Admin" />
            ) : (
              (user.name || "A").slice(0, 1).toUpperCase()
            )}
          </div>
          <div className="admin-sidebar-user">
            <b>{user.name || "Administrator"}</b>
            <small>{user.email || `@${user.username}`}</small>
          </div>
          <button type="button" onClick={onLogout} aria-label="Sign out">
            ↗
          </button>
        </div>
      </aside>

      <main className="admin-main">
        <header className="admin-topbar">
          <div>
            <p className="admin-kicker">KRIKBUZZ LIVE / ADMIN</p>
            <h1>
              {navigation.find((item) => item.id === section)?.label ||
                "Dashboard"}
            </h1>
            <p className="admin-subtitle">
              {section === "overview"
                ? "All your cricket community operations in one place."
                : `Manage your ${navigation.find((item) => item.id === section)?.label.toLowerCase() || "workspace"}.`}
            </p>
          </div>
          <div className="admin-top-actions">
            <label className="admin-search">
              <span>⌕</span>
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search dashboard…"
              />
            </label>
            <button
              className="admin-icon-btn"
              onClick={() => onThemeChange(theme === "dark" ? "light" : "dark")}
              title="Switch theme"
            >
              {theme === "dark" ? "☀" : "☾"}
            </button>
            <button
              className={`admin-icon-btn ${refreshing ? "spinning" : ""}`}
              onClick={() => loadOverview(true)}
              title="Refresh dashboard"
            >
              ↻
            </button>
            <div className="admin-top-avatar">
              {user.avatar ? (
                <img src={user.avatar} alt="Admin profile" />
              ) : (
                (user.name || "A").slice(0, 1).toUpperCase()
              )}
            </div>
          </div>
        </header>

        {error && (
          <div className="admin-alert">
            <span>{error}</span>
            <button onClick={() => loadOverview()}>Retry</button>
          </div>
        )}
        {loading && !data ? (
          <div className="admin-loading">
            <span className="admin-loader" />
            Loading live administration data…
          </div>
        ) : (
          <>
            {section === "overview" && (
              <>
                <div className="admin-metric-grid">
                  {metricCards.map((metric, index) => (
                    <article
                      className="admin-metric-card"
                      key={metric.label}
                      style={{ animationDelay: `${index * 70}ms` }}
                    >
                      <div className={`admin-metric-icon ${metric.tone}`}>
                        {metric.icon}
                      </div>
                      <div className="admin-metric-label">{metric.label}</div>
                      <strong>
                        {Number(metric.value || 0).toLocaleString()}
                      </strong>
                      <small>{metric.note}</small>
                      <span className="admin-metric-glow" />
                    </article>
                  ))}
                </div>
                <div className="admin-analytics-grid">
                  <section className="admin-card admin-activity-card">
                    <div className="admin-card-heading">
                      <div>
                        <h3>Community activity</h3>
                        <p>
                          New fan registrations and chat messages · last 7 days
                        </p>
                      </div>
                      <span className="admin-live-tag">
                        <i /> LIVE DATA
                      </span>
                    </div>
                    <div className="admin-chart-legend">
                      <span>
                        <i className="signup-dot" /> Signups
                      </span>
                      <span>
                        <i className="message-dot" /> Messages
                      </span>
                    </div>
                    <div
                      className="admin-bar-chart"
                      role="img"
                      aria-label="Seven day signups and chat message chart"
                    >
                      <div className="admin-chart-y">
                        <span>{maxBar}</span>
                        <span>{Math.round(maxBar * 0.66)}</span>
                        <span>{Math.round(maxBar * 0.33)}</span>
                        <span>0</span>
                      </div>
                      <div className="admin-bar-groups">
                        {activity.map((item) => (
                          <div className="admin-bar-group" key={item.date}>
                            <div className="admin-bars">
                              <span
                                className="admin-bar signup-bar"
                                title={`${item.signups} signups`}
                                style={{
                                  height: `${Math.max(item.signups ? 4 : 1, (item.signups / maxBar) * 100)}%`,
                                }}
                              />
                              <span
                                className="admin-bar message-bar"
                                title={`${item.messages} messages`}
                                style={{
                                  height: `${Math.max(item.messages ? 4 : 1, (item.messages / maxBar) * 100)}%`,
                                }}
                              />
                            </div>
                            <small>{item.label}</small>
                          </div>
                        ))}
                      </div>
                    </div>
                  </section>
                  <AdminDonut
                    title="Fan accounts"
                    subtitle="User roles in your community"
                    items={data?.userDistribution || []}
                  />
                  <AdminDonut
                    title="Prediction progress"
                    subtitle="Settled versus awaiting results"
                    items={data?.predictionDistribution || []}
                  />
                </div>
                <div className="admin-bottom-grid">
                  <section className="admin-card admin-table-card">
                    <div className="admin-card-heading">
                      <div>
                        <h3>Recent fan accounts</h3>
                        <p>Latest user registrations</p>
                      </div>
                      <button onClick={() => setSection("users")}>
                        View all ↗
                      </button>
                    </div>
                    <div className="admin-table-wrap">
                      <table className="admin-table">
                        <thead>
                          <tr>
                            <th>USER</th>
                            <th>ROLE</th>
                            <th>JOINED</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(data?.recentUsers || []).slice(0, 5).map((row) => (
                            <tr key={row._id}>
                              <td>
                                <div className="admin-table-user">
                                  <span className="admin-table-avatar">
                                    {row.avatar ? (
                                      <img src={row.avatar} alt="" />
                                    ) : (
                                      (row.name || row.username || "F")
                                        .slice(0, 1)
                                        .toUpperCase()
                                    )}
                                  </span>
                                  <span>
                                    <b>{row.name || row.username}</b>
                                    <small>
                                      {row.email || `@${row.username}`}
                                    </small>
                                  </span>
                                </div>
                              </td>
                              <td>
                                <span className={`admin-role ${row.role}`}>
                                  {row.role}
                                </span>
                              </td>
                              <td>
                                {row.createdAt
                                  ? new Date(row.createdAt).toLocaleDateString(
                                      "en-IN",
                                      { day: "2-digit", month: "short" },
                                    )
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {!data?.recentUsers?.length && (
                        <p className="admin-empty">
                          No registered accounts yet.
                        </p>
                      )}
                    </div>
                  </section>
                  <section className="admin-card admin-activity-feed">
                    <div className="admin-card-heading">
                      <div>
                        <h3>Recent fan conversations</h3>
                        <p>Latest community messages</p>
                      </div>
                      <button onClick={() => setSection("chats")}>
                        View all ↗
                      </button>
                    </div>
                    {(data?.recentMessages || [])
                      .slice(0, 5)
                      .map((message, index) => (
                        <div
                          className="admin-feed-row"
                          key={message._id || index}
                        >
                          <span className="admin-feed-avatar">
                            {(message.username || "F")
                              .slice(0, 1)
                              .toUpperCase()}
                          </span>
                          <div>
                            <b>{message.username || "Fan"}</b>
                            <p>{message.text}</p>
                            <small>
                              {message.createdAt
                                ? new Date(message.createdAt).toLocaleString()
                                : "Recently"}
                            </small>
                          </div>
                        </div>
                      ))}
                    {!data?.recentMessages?.length && (
                      <p className="admin-empty">
                        No fan messages have been recorded yet.
                      </p>
                    )}
                  </section>
                </div>
              </>
            )}

            {section === "users" && (
              <section className="admin-card admin-full-card">
                <div className="admin-card-heading">
                  <div>
                    <h3>Fans & users</h3>
                    <p>{stats.totalUsers || 0} accounts in the database</p>
                  </div>
                </div>
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>USER</th>
                        <th>EMAIL</th>
                        <th>ROLE</th>
                        <th>REGISTERED</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredUsers.map((row) => (
                        <tr key={row._id}>
                          <td>{row.name || row.username}</td>
                          <td>{row.email || "—"}</td>
                          <td>
                            <span className={`admin-role ${row.role}`}>
                              {row.role}
                            </span>
                          </td>
                          <td>
                            {row.createdAt
                              ? new Date(row.createdAt).toLocaleString()
                              : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {section === "matches" && (
              <div className="admin-matches-page">
                <div className="admin-metric-grid">
                  {[
                    { label: "Live matches", value: stats.liveMatchCount },
                    {
                      label: "Recent / completed",
                      value: stats.recentMatchCount,
                    },
                    {
                      label: "Stored deliveries",
                      value: stats.totalDeliveries,
                    },
                  ].map((item) => (
                    <article className="admin-metric-card" key={item.label}>
                      <div className="admin-metric-icon cyan">◉</div>
                      <div className="admin-metric-label">{item.label}</div>
                      <strong>
                        {Number(item.value || 0).toLocaleString()}
                      </strong>
                      <small>
                        From the connected cricket feed and database
                      </small>
                    </article>
                  ))}
                </div>
                <section className="admin-card admin-full-card admin-matches-table-card">
                  <div className="admin-card-heading">
                    <div>
                      <h3>Match centre feed</h3>
                      <p>
                        {filteredMatches.length} matches returned by the cricket
                        scraper · live and upcoming
                      </p>
                    </div>
                    <button type="button" onClick={() => loadOverview(true)}>
                      Refresh matches ↻
                    </button>
                  </div>
                  <div className="admin-table-wrap">
                    <table className="admin-table admin-matches-table">
                      <thead>
                        <tr>
                          <th>MATCH</th>
                          <th>TEAMS</th>
                          <th>SCORE</th>
                          <th>FORMAT</th>
                          <th>STATUS</th>
                          <th>SERIES / VENUE</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredMatches.map((match) => (
                          <tr key={`${match.feedType}-${match.id}`}>
                            <td>
                              <b>
                                {displayText(
                                  match.description,
                                  `Match ${match.id}`,
                                )}
                              </b>
                              <small className="admin-match-date">
                                {match.startTime
                                  ? new Date(match.startTime).toLocaleString(
                                      "en-IN",
                                      {
                                        day: "2-digit",
                                        month: "short",
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      },
                                    )
                                  : match.feedType === "upcoming"
                                    ? "Scheduled"
                                    : "From live feed"}
                              </small>
                            </td>
                            <td>
                              <div className="admin-match-teams">
                                <b>
                                  {displayText(match.team1?.name, "Team 1")}
                                </b>
                                <span>vs</span>
                                <b>
                                  {displayText(match.team2?.name, "Team 2")}
                                </b>
                              </div>
                            </td>
                            <td>
                              <strong>{match.score || "—"}</strong>
                            </td>
                            <td>{displayText(match.format, "—")}</td>
                            <td>
                              <span
                                className={`admin-role ${match.statusTone === "live" ? "fan" : match.statusTone === "result" ? "admin" : ""}`}
                              >
                                {displayText(
                                  match.status,
                                  match.feedType === "upcoming"
                                    ? "Upcoming"
                                    : "Listed",
                                )}
                              </span>
                            </td>
                            <td>
                              <b>{displayText(match.seriesName, "Cricket")}</b>
                              <small className="admin-match-date">
                                {displayText(match.venue, "Venue unavailable")}
                              </small>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!filteredMatches.length && (
                      <p className="admin-empty">
                        {data?.scraperConnected === false
                          ? "Cricket scraper is not reachable. Check SCORE_API in the backend environment and restart the scraper."
                          : "No live or upcoming matches are currently returned by the cricket feed."}
                      </p>
                    )}
                  </div>
                </section>
              </div>
            )}
            {section === "predictions" && (
              <section className="admin-card admin-full-card">
                <div className="admin-card-heading">
                  <div>
                    <h3>Prediction activity</h3>
                    <p>{stats.totalPredictions || 0} saved fan predictions</p>
                  </div>
                </div>
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>FAN</th>
                        <th>MATCH</th>
                        <th>INNINGS / OVER</th>
                        <th>PICK</th>
                        <th>POINTS</th>
                        <th>STATUS</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.recentPredictions || []).map((row) => (
                        <tr key={row._id}>
                          <td>{row.username}</td>
                          <td>{row.matchId}</td>
                          <td>
                            {row.innings} / {row.over}
                          </td>
                          <td>{row.bucket}</td>
                          <td>{row.points || 0}</td>
                          <td>
                            <span
                              className={`admin-role ${row.settled ? "fan" : "admin"}`}
                            >
                              {row.settled ? "Settled" : "Pending"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {section === "chats" && (
              <section className="admin-card admin-full-card">
                <div className="admin-card-heading">
                  <div>
                    <h3>Fan conversations</h3>
                    <p>
                      {stats.totalMessages || 0} stored messages ·{" "}
                      {stats.todayMessages || 0} today
                    </p>
                  </div>
                </div>
                {filteredChats.map((row) => (
                  <div className="admin-chat-row" key={row._id}>
                    <b>{row.username || "Fan"}</b>
                    <span>{row.text}</span>
                    <small>
                      {row.createdAt
                        ? new Date(row.createdAt).toLocaleString()
                        : ""}
                    </small>
                  </div>
                ))}
              </section>
            )}
            {section === "settings" && (
              <section className="admin-card admin-full-card">
                <div className="admin-card-heading">
                  <div>
                    <h3>Workspace settings</h3>
                    <p>Administrator account and appearance</p>
                  </div>
                </div>
                <div className="admin-settings-grid">
                  <div>
                    <span className="admin-avatar large">
                      {user.avatar ? <img src={user.avatar} alt="" /> : "A"}
                    </span>
                    <b>{user.name || "Krikbuzz Admin"}</b>
                    <small>{user.email || `@${user.username}`} · Admin</small>
                  </div>
                  <div>
                    <b>Dashboard refresh</b>
                    <p>Metrics refresh automatically every 15 seconds.</p>
                    <button
                      className="admin-action-btn"
                      onClick={() => loadOverview(true)}
                    >
                      Refresh now
                    </button>
                  </div>
                  <div>
                    <b>Appearance</b>
                    <p>Switch between light and dark administrator themes.</p>
                    <button
                      className="admin-action-btn"
                      onClick={() =>
                        onThemeChange(theme === "dark" ? "light" : "dark")
                      }
                    >
                      Use {theme === "dark" ? "light" : "dark"} theme
                    </button>
                  </div>
                </div>
              </section>
            )}

            <footer className="admin-footer">
              <span>KRKBUZZ LIVE · ADMIN CONTROL CENTRE</span>
              <small>
                {lastUpdated
                  ? `Last synced ${lastUpdated.toLocaleTimeString()}`
                  : "Waiting for database"}{" "}
                · Secure admin session
              </small>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}

function App() {
  const [session, setSession] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("krikbuzz-session"));
    } catch {
      return null;
    }
  });
  const [theme, setTheme] = useState(
    () => localStorage.getItem("krikbuzz-theme") || "dark",
  );
  useEffect(() => {
    document.body.dataset.krikbuzzTheme = theme;
  }, [theme]);
  const changeTheme = (value) => {
    setTheme(value);
    localStorage.setItem("krikbuzz-theme", value);
  };
  const updateProfile = (updatedUser) =>
    setSession((old) => {
      if (!old) return old;
      const next = { ...old, user: { ...old.user, ...updatedUser } };
      localStorage.setItem("krikbuzz-session", JSON.stringify(next));
      return next;
    });
  const logout = () => {
    localStorage.removeItem("krikbuzz-session");
    localStorage.removeItem("user");
    setSession(null);
  };
  useEffect(() => {
    if (!session?.token) return;
    API("/api/auth/me", {}, session.token)
      .then((data) => setSession((old) => ({ ...old, user: data.user })))
      .catch(logout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return session?.token && session?.user ? (
    session.user.role === "admin" ? (
      <AdminDashboard
        session={session}
        onLogout={logout}
        theme={theme}
        onThemeChange={changeTheme}
      />
    ) : (
      <Dashboard
        session={session}
        onLogout={logout}
        onProfileUpdated={updateProfile}
        theme={theme}
        onThemeChange={changeTheme}
      />
    )
  ) : (
    <AuthScreen onAuth={setSession} />
  );
}

createRoot(document.getElementById("root")).render(<App />);
