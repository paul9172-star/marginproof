/** 테스트용 next/headers — 요청 밖에서 라우트 함수를 직접 부를 때 쿠키를 흉내 낸다 */
const g = globalThis as unknown as { __mpCookies?: Map<string, string> };
g.__mpCookies ??= new Map();
const jar = g.__mpCookies;

export function setTestCookie(name: string, value: string | null) {
  if (value === null) jar.delete(name);
  else jar.set(name, value);
}

export function getTestCookie(name: string): string | undefined {
  return jar.get(name);
}

export async function cookies() {
  return {
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    has: (name: string) => jar.has(name),
    // 라우트가 심은 쿠키(재발급 등)를 다음 호출이 그대로 들고 가게 저장한다
    set: (name: string, value: string) => {
      jar.set(name, value);
    },
  };
}

export async function headers() {
  return new Headers({ host: 'localhost:3000' });
}
