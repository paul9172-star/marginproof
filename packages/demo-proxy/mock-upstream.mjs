/**
 * 목(mock) 업스트림 — OpenAI 호환 /v1/chat/completions 가짜 응답 서버.
 *
 * 정직 표기: 실제 OpenAI가 아니다. API 키 없이 가드레일 연동 구조
 * (pre-call 판단 → 차단/다운그레이드 → post-call 보고)를 시연하기 위한 것이다.
 * 실제 연동은 demo.mjs의 UPSTREAM_URL/OPENAI_API_KEY 환경변수로 바꾼다.
 */
import { createServer } from 'node:http';

export function startMockUpstream(port = 4010) {
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.startsWith('/v1/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'mock upstream: POST /v1/chat/completions only' }));
    }
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let model = 'gpt-4o';
      try {
        model = JSON.parse(raw || '{}').model ?? model;
      } catch {}
      // 모델별 가짜 토큰 사용량(경량 모델이 더 싸게 보이도록 고정값)
      const usage = model.includes('mini')
        ? { prompt_tokens: 820, completion_tokens: 210, total_tokens: 1030 }
        : { prompt_tokens: 820, completion_tokens: 340, total_tokens: 1160 };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-mock',
          object: 'chat.completion',
          model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '[목 업스트림 응답] 실제 모델 응답이 아닙니다.' },
              finish_reason: 'stop',
            },
          ],
          usage,
          _mock: true,
        }),
      );
    });
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.MOCK_PORT ?? 4010);
  startMockUpstream(port).then(() =>
    console.log(`[mock-upstream] http://localhost:${port} (실제 OpenAI 아님)`),
  );
}
