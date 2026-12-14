# @marginproof/sdk

LLM 호출의 **토큰·상태 메타데이터만** Marginproof로 보내는 SDK. 프롬프트·응답 본문은 읽지 않습니다(Zero-Payload). 외부 의존성 없음.

> 설치·키 발급·업무(traceId) 묶는 법·다른 언어·문제 해결은 **[연동·사용 가이드](../../docs/INTEGRATION.md)** 를 보세요.

```bash
# npm 배포 전: 저장소에서 묶어서 설치
pnpm sdk:pack                                        # → dist/marginproof-sdk-0.1.0.tgz
npm install /경로/marginproof/dist/marginproof-sdk-0.1.0.tgz   # 내 앱에서
```

```ts
import { Marginproof } from '@marginproof/sdk';
const mp = new Marginproof({
  key: process.env.MARGINPROOF_KEY!, // 설정 → API 키에서 발급한 mp_live_…
  endpoint: 'http://localhost:3000/api/v1/ingest/events',
  service: 'chatbot',
  userSalt: process.env.MARGINPROOF_SALT,
});

const res = await mp.track({ traceId, featureId: 'refund_qa', userId, planTier: 'pro' }, () =>
  openai.chat.completions.create({ model: 'gpt-4o', messages }),
);
```

- **응답에서 `model`과 `usage`만** 읽습니다. OpenAI(Chat·Responses), Anthropic, Gemini 응답을 자동 인식하고, `input_tokens`를 "비캐시 입력"으로 정규화합니다(캐시 이중 계산 방지).
- `userId`는 `userSalt`로 HMAC-SHA256 해서 `user_ref`로만 보냅니다. salt가 없으면 유저 식별자를 보내지 않습니다.
- **fail-open**: SDK 오류는 throw하지 않고 `onError`로만 알립니다. 감싼 함수가 던진 에러는 그대로 다시 던지고, 실패 이벤트(`status: error`, 429 → `rate_limit`)를 남깁니다.
- **서버 보호 응답**: 429·503은 `Retry-After`(초)만큼은 기다렸다가 지수 백오프로 재시도합니다. 413(본문이 너무 큼)은 배치를 반으로 나눠 다시 보내고, 중간에 실패해도 보낸 만큼만 큐에서 빼서 중복 전송이 없습니다.
- 5초 또는 100건마다 배치 전송, 5xx·네트워크 오류는 지수 백오프 3회(최대 30초), 그래도 실패하면 메모리 큐에 보관(`queueFile`을 주면 JSONL로 남겨 재시작 후 복구).
- **수집 멱등성**: 이벤트마다 `event_id`(UUID)를 발급해 재시도·큐 복구에서도 같은 값을 보냅니다. 서버는 같은 `(tenant_id, event_id)`를 한 번만 저장·집계하므로, 저장 후 응답만 유실돼 재전송해도 원가가 두 번 잡히지 않습니다.

## 업무 1건 = trace 하나

다단계 작업은 같은 `traceId`로 묶고 `step`으로 단계를 나누면 대시보드에서 단계별 원가 비중이 보입니다.

```ts
await mp.track({ traceId, step: 'analyze' }, () => anthropic.messages.create({ model: 'claude-sonnet-4-5', ... }));
await mp.track({ traceId, step: 'critique', attempt: 2 }, () => ...);   // 재시도는 attempt>1
```

## 스트리밍·수동 기록

```ts
mp.record({
  traceId,
  model: 'gpt-4o',
  provider: 'openai',
  stream: true,
  streamAborted: true,
  usage: { inputTokens: 5000, outputTokens: 600 },
});
```

## 수락 이벤트(행동 기반 ROI)

```ts
await mp.accept({ traceId, action: 'edit', editRatio: 0.2 }); // accept | edit | reject — 산출물 본문은 보내지 않음
```

## 종료

서버리스 핸들러 끝이나 프로세스 종료 전에 `await mp.shutdown()`. `track()`은 이벤트가 큐에 들어간 뒤에 끝나고, `shutdown()`·`flush()`는 `record()`처럼 조립 중인 이벤트까지 기다렸다 보냅니다 — 바로 종료해도 빠지지 않습니다.

## 배포(npm)

`pnpm sdk:pack`으로 `dist/marginproof-sdk-0.1.0.tgz`를 만듭니다. npm 이름 `marginproof`는 비어 있음을 확인했고, 배포는 npm 계정이 필요합니다.
