import type { Context, Next } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Env } from './types';

const COOKIE = 'feed_admin';
const MAX_AGE = 60 * 60 * 24 * 30;

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function authConfigured(env: Env): boolean {
  return Boolean(env.ADMIN_PASSWORD && env.SESSION_SECRET && env.SESSION_SECRET.length >= 16);
}

export async function checkPassword(env: Env, password: string): Promise<boolean> {
  if (!authConfigured(env)) return false;
  // Compare HMACs so the comparison takes the same time whatever the input length.
  const [a, b] = await Promise.all([hmac(env.SESSION_SECRET!, password), hmac(env.SESSION_SECRET!, env.ADMIN_PASSWORD!)]);
  return safeEqual(a, b);
}

export async function startSession(c: Context<{ Bindings: Env }>): Promise<void> {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  const token = `${exp}.${await hmac(c.env.SESSION_SECRET!, `admin.${exp}`)}`;
  setCookie(c, COOKIE, token, { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Strict', path: '/', maxAge: MAX_AGE });
}

export function endSession(c: Context<{ Bindings: Env }>): void {
  deleteCookie(c, COOKIE, { path: '/' });
}

export async function isAdmin(c: Context<{ Bindings: Env }>): Promise<boolean> {
  const tok = getCookie(c, COOKIE);
  if (!tok || !authConfigured(c.env)) return false;
  const [expStr, sig] = tok.split('.');
  const exp = Number(expStr);
  if (!exp || exp < Date.now() / 1000 || !sig) return false;
  return safeEqual(sig, await hmac(c.env.SESSION_SECRET!, `admin.${exp}`));
}

/** Guard for /admin: requires a session, and same-origin for writes (CSRF). */
export async function requireAdmin(c: Context<{ Bindings: Env }>, next: Next) {
  if (!(await isAdmin(c))) {
    if (c.req.path.startsWith('/admin/api/')) return c.json({ error: 'unauthorized' }, 401);
    return c.redirect('/admin/login');
  }
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    const origin = c.req.header('Origin');
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return c.text('Cross-origin request refused', 403);
  }
  await next();
}
