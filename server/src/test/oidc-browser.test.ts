import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Load the real browser API without pulling the React app into the server build.
const load = async () => (await import(join(__dirname, '../../../client/src/hooks/useApi.ts'))) as {
  api: { me(): Promise<unknown>; oidcUnlink(password: string): Promise<void>; oidcFinish(): Promise<void> };
  forgetPhotos(): void;
};

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

const location = { href: '/profile' };
beforeEach(() => {
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  location.href = '/profile';
  vi.stubGlobal('window', { location, dispatchEvent: vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());

it('keeps the replacement session when an earlier profile request gets a late 401 after unlink', async () => {
  const { api } = await load();
  localStorage.setItem('tidyquest_token', 'previous');
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { release = resolve; });
  const fetch = vi.fn().mockReturnValueOnce(delayed)
    .mockResolvedValueOnce(Response.json({ token: 'replacement' }))
    .mockResolvedValueOnce(Response.json({ id: 1 }));
  vi.stubGlobal('fetch', fetch);
  const old = api.me();
  await api.oidcUnlink('test-password');
  release(Response.json({ error: 'Signed out' }, { status: 401 }));
  await expect(old).rejects.toMatchObject({ status: 401 });
  expect(localStorage.getItem('tidyquest_token')).toBe('replacement');
  expect(location.href).toBe('/profile');
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('discards a successful finish response arriving after another tab logs out', async () => {
  const { api, forgetPhotos } = await load();
  localStorage.setItem('tidyquest_oidc_attempt', 'attempt');
  sessionStorage.setItem('tidyquest_oidc_attempt', 'attempt');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ token: 'late' }))
    .mockResolvedValueOnce(Response.json({ success: true })));
  const finish = api.oidcFinish();
  forgetPhotos();
  await expect(finish).rejects.toThrow('Sign-in cancelled');
  expect(localStorage.getItem('tidyquest_token')).toBeNull();
});
