import { vi } from 'vitest';

export interface Call {
  url: string;
  headers: Record<string, string>;
  body: any;
}

type Reply = number | Error | { status: number; headers?: Record<string, string> };

/**
 * Fake `fetch`: replies with the given list (the last value repeats) and
 * records each request so it can be inspected.
 */
export function fakeFetch(replies: Reply[] = [201]) {
  const calls: Call[] = [];
  let i = 0;

  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });

    const reply = replies[Math.min(i++, replies.length - 1)]!;
    if (reply instanceof Error) throw reply;

    const status = typeof reply === 'number' ? reply : reply.status;
    const headers = typeof reply === 'number' ? undefined : reply.headers;

    return new Response(status === 204 ? null : '{}', { status, headers });
  });

  return { fn: fn as unknown as typeof fetch, calls };
}

export const BASE = {
  url: 'https://monitoring.example.com/',
  apiKey: 'mp_test_key',
  flushIntervalMs: 60_000,
};
