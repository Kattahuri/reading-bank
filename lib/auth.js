// Google sign-in. Inside the extension it uses chrome.identity; on the website it uses a redirect.
// Only asks for "drive.file": the bank can see the one Sheet it creates, nothing else in your Drive.
import { CONFIG } from "../config.js";

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const isExtension = typeof chrome !== "undefined" && !!(chrome.identity && chrome.identity.launchWebAuthFlow);

async function getClientId() {
  if (CONFIG.clientId) return CONFIG.clientId;
  if (isExtension) return (await chrome.storage.local.get("clientId")).clientId || "";
  try { return localStorage.getItem("rlb.clientId") || ""; } catch { return ""; }
}
export async function setClientId(id) {
  id = String(id || "").trim();
  if (isExtension) await chrome.storage.local.set({ clientId: id });
  else try { localStorage.setItem("rlb.clientId", id); } catch {}
}
export async function hasClientId() { return !!(await getClientId()); }

export class SignInNeeded extends Error { constructor() { super("Sign in with Google to open your bank."); this.code = "SIGN_IN"; } }

// ---------------- extension ----------------
async function extStore(v) {
  const area = chrome.storage.session || chrome.storage.local;
  if (v === undefined) return (await area.get("auth")).auth || null;
  await area.set({ auth: v });
}

async function extFlow(interactive) {
  const clientId = await getClientId();
  if (!clientId) throw new Error("No Google client ID set yet. Open the extension's setup page.");
  const { email } = await chrome.storage.local.get("email");
  const p = new URLSearchParams({
    client_id: clientId, response_type: "token", scope: SCOPE,
    redirect_uri: chrome.identity.getRedirectURL(),
    prompt: interactive ? "select_account" : "none"
  });
  if (email) p.set("login_hint", email);
  let redirect;
  try {
    redirect = await chrome.identity.launchWebAuthFlow({
      url: `https://accounts.google.com/o/oauth2/v2/auth?${p}`, interactive,
      // Google's quiet renewal goes through a couple of script pages; let them finish instead of giving up on the first one.
      ...(interactive ? {} : { abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 15000 })
    });
  } catch (e) {
    if (!interactive) throw new SignInNeeded();
    throw e;
  }
  const h = new URLSearchParams(new URL(redirect).hash.slice(1));
  if (!h.get("access_token")) throw interactive ? new Error(h.get("error") || "Sign-in was cancelled.") : new SignInNeeded();
  const auth = { token: h.get("access_token"), exp: Date.now() + Number(h.get("expires_in") || 3600) * 1000 };
  await extStore(auth);
  await chrome.storage.local.set({ signedIn: true });
  return auth.token;
}

// ---------------- website ----------------
function webRead() { try { return JSON.parse(localStorage.getItem("rlb.auth") || "null"); } catch { return null; } }
function webWrite(v) { try { localStorage.setItem("rlb.auth", JSON.stringify(v)); } catch {} }
function appBase() { return location.origin + location.pathname.replace(/index\.html$/, ""); }

async function webRedirect(silent) {
  const clientId = await getClientId();
  if (!clientId) throw new Error("No Google client ID set yet.");
  let email = ""; try { email = localStorage.getItem("rlb.email") || ""; } catch {}
  const p = new URLSearchParams({
    client_id: clientId, response_type: "token", scope: SCOPE, redirect_uri: appBase(),
    prompt: silent ? "none" : "select_account", state: location.hash.slice(1) || "library"
  });
  if (email) p.set("login_hint", email);
  location.href = `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
  return new Promise(() => {}); // page is navigating away
}

// Call once when the website loads: picks up the token Google sent back.
export function captureRedirect() {
  if (isExtension || !location.hash.includes("access_token=") && !location.hash.includes("error=")) return null;
  const h = new URLSearchParams(location.hash.slice(1));
  const route = h.get("state") || "library";
  if (h.get("access_token")) {
    webWrite({ token: h.get("access_token"), exp: Date.now() + Number(h.get("expires_in") || 3600) * 1000 });
    try { localStorage.setItem("rlb.signedIn", "1"); } catch {}
    history.replaceState(null, "", `${appBase()}#${route}`);
    return "ok";
  }
  // Silent refresh failed: stop auto-refreshing (avoids a redirect loop) and show the Sign in button.
  try { localStorage.removeItem("rlb.signedIn"); localStorage.removeItem("rlb.auth"); } catch {}
  history.replaceState(null, "", `${appBase()}#${route}`);
  return h.get("error") || "error";
}

// ---------------- shared ----------------
// background = true: never opens a window, throws SignInNeeded instead.
export function makeTokenGetter({ background = false } = {}) {
  return async function getToken(force) {
    if (isExtension) {
      const a = await extStore();
      if (!force && a && a.exp - 60000 > Date.now()) return a.token;
      try { return await extFlow(false); }
      catch (e) { if (background) throw e; throw new SignInNeeded(); }
    }
    const a = webRead();
    if (!force && a && a.exp - 60000 > Date.now()) return a.token;
    let wasSignedIn = false; try { wasSignedIn = !!localStorage.getItem("rlb.signedIn"); } catch {}
    if (wasSignedIn && !background) return webRedirect(true); // quick silent refresh
    throw new SignInNeeded();
  };
}

export async function signIn() {
  if (isExtension) return extFlow(true);
  return webRedirect(false);
}

export async function rememberEmail(email) {
  if (isExtension) await chrome.storage.local.set({ email });
  else try { localStorage.setItem("rlb.email", email); } catch {}
}

export async function signOut() {
  if (isExtension) {
    const a = await extStore();
    if (a?.token) fetch(`https://oauth2.googleapis.com/revoke?token=${a.token}`, { method: "POST" }).catch(() => {});
    await extStore(null);
    await chrome.storage.local.remove(["signedIn", "email", "bankId"]);
  } else {
    try { ["rlb.auth", "rlb.signedIn", "rlb.email", "rlb.bankId"].forEach(k => localStorage.removeItem(k)); } catch {}
  }
}

export { isExtension };
