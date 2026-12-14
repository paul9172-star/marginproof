# 연동·사용 가이드

내 서비스의 AI 사용량을 Marginproof에 넣고, 업무 1건 원가와 유저별 마진을 보는 방법입니다. 앱 안에서는 왼쪽 메뉴 **「연동 가이드」** 에서 같은 내용을 볼 수 있습니다.

## 한눈에 보기

데이터를 넣는 방법은 세 가지입니다. 하나만 써도 되고, 섞어 써도 됩니다.

| 방법                        | 언제                                   | 업무 1건 원가 정확도                        |
| --------------------------- | -------------------------------------- | ------------------------------------------- |
| **A. SDK(Node·TypeScript)** | 앱이 Node로 OpenAI·Anthropic을 부를 때 | 가장 정확 — 여러 번 호출을 업무 하나로 묶음 |
| **B. HTTP API 직접**        | Python·Go·Java 등 다른 언어            | SDK와 같음(같은 형식으로 보내면)            |
| **C. CSV 업로드**           | 지난 사용량을 한 번에, 코드 수정 없이  | `trace_id` 컬럼이 없으면 **호출 1건 기준**  |

```
사용자 요청 1번 ("자소서 첨삭해 주세요")
 └ 앱: traceId = "req-8f2a" 만들기
     ├ AI 호출 ① 분석   → 이벤트 { trace_id: "req-8f2a", span_name: "analyze",  토큰 수 … }
     ├ AI 호출 ② 첨삭   → 이벤트 { trace_id: "req-8f2a", span_name: "critique", 토큰 수 … }
     └ AI 호출 ③ 요약   → 이벤트 { trace_id: "req-8f2a", span_name: "report",   토큰 수 … }
                                   ↓
Marginproof: trace_id가 같은 호출 3개 = 업무 1건 → 3번의 비용을 합쳐 "업무 1건 원가"
```

## 1. 먼저 알아 둘 말

| 말                      | 뜻                                                                                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **서비스**              | 원가를 따로 보고 싶은 AI 기능. 예: 상담 봇, 자소서 첨삭. 이벤트의 `service` 값(slug)으로 구분합니다                                                   |
| **업무(trace)**         | 사용자 요청 한 번을 처리한 단위. 안에서 AI를 몇 번 부르든 **같은 `traceId`를 쓰면 1건**으로 셉니다                                                    |
| **단계(step)**          | 업무 안의 각 호출 이름(analyze, critique…). 서비스 상세에서 "어느 단계가 원가를 많이 쓰는지"로 보입니다(선택)                                         |
| **user_ref · userSalt** | 유저 ID를 비밀값(salt)으로 HMAC-SHA256 한 64자 값. 원래 ID·이메일은 보내지 않습니다. **SDK·API·구독 CSV에서 같은 salt**를 써야 같은 유저로 이어집니다 |
| **원가**                | 보낸 토큰 수 × 설정의 단가표. 모델사 청구서를 받지 않아도 계산됩니다                                                                                  |
| **AI 원가 차감 마진**   | 구독 매출에서 AI 비용(월말 예상)만 뺀 뒤 남는 비율. 매출 100원에 AI 비용 39원이면 61%. 서버비·인건비는 빼지 않습니다                                  |

**보내는 것**: 모델 이름, 토큰 수, 시각, 성공/실패, 재시도 여부, 서비스·단계 이름, user_ref(해시).
**보내지 않는 것**: 프롬프트·응답 원문, 원래 유저 ID·이메일. 원문 필드(`prompt`, `messages`, `content` 등)가 섞여 와도 서버가 저장하지 않고 응답의 `dropped`로 알려 줍니다.

## 2. 준비(5분)

```bash
pnpm install && pnpm db:reset && pnpm dev     # http://localhost:3000
```

1. 왼쪽 위 **「데모 | 내 데이터」** 에서 「내 데이터」 → **「내 데이터로 시작」**
2. **설정 → 서비스**: 서비스 등록. slug(예: `resume-ai`)를 코드의 `service` 값과 똑같이 맞추세요. 등록하지 않은 slug로 데이터가 들어오면 자동으로 만들어지니, 나중에 이름만 고쳐도 됩니다.
3. **설정 → API 키 → 새 키 발급**: `mp_live_…` 키는 **이때 한 번만** 보입니다. 앱의 `.env`에 저장하세요.

```bash
# 앱의 .env
MARGINPROOF_KEY=mp_live_…
MARGINPROOF_SALT=아무도-모르는-긴-문자열     # 정한 뒤 바꾸지 마세요(바꾸면 같은 유저가 다른 사람이 됨)
```

## 3. 방법 A — SDK(Node·TypeScript)

### 3-1. 설치

SDK는 아직 npm에 올리지 않았습니다. 그동안은 이 저장소에서 파일 하나로 묶어 설치합니다.

```bash
# Marginproof 저장소에서
pnpm sdk:pack                      # → dist/marginproof-sdk-0.1.0.tgz

# 내 앱 폴더에서
npm install /경로/marginproof/dist/marginproof-sdk-0.1.0.tgz
```

다른 패키지에 의존하지 않고, Node 20 이상에서 동작합니다.

### 3-2. 초기화(앱 시작할 때 한 번)

```ts
import { Marginproof } from '@marginproof/sdk';

export const mp = new Marginproof({
  key: process.env.MARGINPROOF_KEY!,
  endpoint: 'http://localhost:3000/api/v1/ingest/events', // Marginproof 서버 주소
  service: 'resume-ai', // 기본 서비스(호출마다 바꿀 수도 있음)
  userSalt: process.env.MARGINPROOF_SALT,
});
```

| 옵션              | 기본값                                       | 설명                                                  |
| ----------------- | -------------------------------------------- | ----------------------------------------------------- |
| `key`             | (필수)                                       | 설정에서 발급한 `mp_live_…`                           |
| `service`         | (필수)                                       | 기본 서비스 slug                                      |
| `endpoint`        | `http://localhost:3000/api/v1/ingest/events` | Marginproof 서버 주소                                 |
| `userSalt`        | 없음                                         | 없으면 `userId`를 보내지 않음(이미 64자 hex면 그대로) |
| `flushIntervalMs` | `5000`                                       | 모아서 보내는 간격                                    |
| `maxBatch`        | `100`                                        | 한 번에 보내는 최대 건수                              |
| `queueFile`       | 없음                                         | 전송 실패분을 파일로 남겨 재시작 후 다시 보냄(Node)   |
| `dryRun`          | `false`                                      | 보내지 않고 콘솔에만 찍기 — 연동 중 확인용            |
| `onError`         | 없음                                         | SDK 오류 알림. **SDK 오류는 앱에 throw하지 않습니다** |

### 3-3. 가장 단순한 경우 — 호출 1번 = 업무 1건

기존 AI 호출을 `mp.track()`으로 감싸기만 하면 됩니다. 반환값은 원래 응답 그대로입니다.

```ts
import { randomUUID } from 'node:crypto';

const res = await mp.track({ traceId: randomUUID(), userId: user.id }, () =>
  openai.chat.completions.create({ model: 'gpt-4o-mini', messages }),
);
```

SDK가 응답의 `model`과 `usage`(토큰 수)를 읽습니다. OpenAI(Chat·Responses), Anthropic, Gemini 응답을 자동으로 알아봅니다.

### 3-4. 여러 번 호출 = 업무 1건 (가장 중요)

**요청이 시작될 때 `traceId`를 하나 만들고, 그 요청 안의 모든 AI 호출에 같은 값을 넘기세요.** 요청 ID가 이미 있으면 그대로 써도 됩니다.

```ts
// 예: 자소서 첨삭 API 핸들러
export async function POST(req: Request) {
  const { userId, essay } = await req.json();
  const traceId = randomUUID(); // ← 요청 1번에 1개

  const analysis = await mp.track({ traceId, userId, step: 'analyze' }, () =>
    openai.chat.completions.create({
      model: 'gpt-4o',
      messages: [
        /* … */
      ],
    }),
  );
  const critique = await mp.track({ traceId, userId, step: 'critique' }, () =>
    openai.chat.completions.create({
      model: 'gpt-4o',
      messages: [
        /* … */
      ],
    }),
  );
  const report = await mp.track({ traceId, userId, step: 'report' }, () =>
    openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        /* … */
      ],
    }),
  );
  return Response.json({ report: report.choices[0].message.content });
}
```

화면에는 **업무 1건**과, 단계별(analyze·critique·report) 원가 비중이 보입니다.

| 이렇게 하면                           | 결과                                                 |
| ------------------------------------- | ---------------------------------------------------- |
| 요청마다 새 traceId, 안에서는 같은 값 | ✅ 정확                                              |
| 호출마다 새 traceId                   | ❌ 업무가 3배로 세어지고 건당 원가가 1/3로 낮게 보임 |
| 모든 요청에 같은 traceId(상수)        | ❌ 그날 전체가 업무 1건으로 뭉침                     |

### 3-5. 재시도

같은 단계를 다시 부를 때는 `attempt`를 2, 3…으로 주세요. 재시도로 새는 돈이 "누수"로 따로 보입니다.

```ts
await mp.track({ traceId, step: 'critique', attempt: 2 }, () => openai.chat.completions.create({ … }));
```

감싼 함수가 실패하면 SDK는 실패 이벤트를 남기고 **원래 오류를 그대로 던집니다**(앱 동작은 바뀌지 않음).

### 3-6. Anthropic

```ts
const msg = await mp.track({ traceId, userId, step: 'analyze' }, () =>
  anthropic.messages.create({ model: 'claude-sonnet-4-5', max_tokens: 1024, messages }),
);
```

캐시 읽기·쓰기 토큰도 응답에서 읽어 단가표의 캐시 단가로 계산합니다.

### 3-7. 스트리밍 — `record()`로 직접 기록

스트리밍은 토큰 수를 마지막에야 알 수 있으니, 끝난 뒤 직접 기록합니다.

```ts
mp.record({
  traceId,
  step: 'chat',
  userId,
  model: 'gpt-4o',
  provider: 'openai',
  stream: true,
  streamAborted: false, // 사용자가 중간에 끊었으면 true → "중단 누수"로 따로 보임
  usage: { inputTokens: 5000, outputTokens: 600 },
});
```

### 3-8. 서버리스·짧은 스크립트 — 끝나기 전에 `shutdown()`

SDK는 5초마다 모아서 보냅니다. 요청이 끝나면 프로세스가 멈추는 환경(Vercel 함수, AWS Lambda, 일회성 스크립트)에서는 **끝나기 전에 `await mp.shutdown()`** 으로 남은 것을 보내세요.

```ts
try {
  return await handle(req);
} finally {
  await mp.shutdown();
}
```

### 3-9. 사내 도구 — 결과를 그대로 썼는지(수락 이벤트)

매출이 없는 사내 도구는 "AI 결과를 그대로 썼나, 고쳐 썼나, 버렸나"로 효과를 봅니다(행동 기반 ROI).

```ts
await mp.accept({ traceId, userId, action: 'edit', editRatio: 0.2 }); // accept | edit | reject
```

### 3-10. 연동 중 확인 — `dryRun`

```ts
const mp = new Marginproof({ key: 'x', service: 'resume-ai', dryRun: true });
// 보내지 않고 콘솔에 [marginproof:dry-run] [{ trace_id, model, input_tokens, … }] 로 찍힘
```

## 4. 방법 B — HTTP API 직접(다른 언어)

`POST {서버}/api/v1/ingest/events`에 이벤트 배열을 JSON으로 보냅니다.

```bash
curl -X POST http://localhost:3000/api/v1/ingest/events \
  -H "x-api-key: $MARGINPROOF_KEY" -H 'content-type: application/json' \
  -d '{"events":[{"trace_id":"req-8f2a","span_name":"analyze","service":"resume-ai","provider":"openai","model":"gpt-4o","input_tokens":3000,"output_tokens":500,"started_at":"2026-12-10T14:03:11+09:00","status":"ok"}]}'
# → {"accepted":1,"duplicates":0,"rejected":[],"dropped":[],"unpriced":0}
```

Python(표준 라이브러리만):

```python
import hashlib, hmac, json, os, urllib.request, uuid
from datetime import datetime, timezone

KEY = os.environ["MARGINPROOF_KEY"]
URL = "http://localhost:3000/api/v1/ingest/events"
SALT = os.environ["MARGINPROOF_SALT"]  # SDK의 userSalt와 같은 값

def user_ref(user_id: str) -> str:
    return hmac.new(SALT.encode(), user_id.encode(), hashlib.sha256).hexdigest()

trace_id = str(uuid.uuid4())  # 요청 1번 = trace_id 1개
now = datetime.now(timezone.utc).isoformat()
events = [
    {"event_id": str(uuid.uuid4()), "trace_id": trace_id, "span_name": step, "service": "resume-ai", "provider": "openai", "model": "gpt-4o",
     "input_tokens": i, "output_tokens": o, "started_at": now, "status": "ok", "user_ref": user_ref("user-1001")}
    for step, i, o in [("analyze", 3000, 500), ("critique", 4000, 1500), ("report", 2000, 800)]
]
req = urllib.request.Request(URL, data=json.dumps({"events": events}).encode(),
                             headers={"content-type": "application/json", "x-api-key": KEY}, method="POST")
print(urllib.request.urlopen(req).read().decode())
```

### 이벤트 필드

| 필드                        | 필수 | 설명                                                                                     |
| --------------------------- | :--: | ---------------------------------------------------------------------------------------- |
| `event_id`                  |      | 수집 멱등 키. 호출마다 유일하게 발급하고 재전송 때는 같은 값 유지(없으면 중복 방지 불가) |
| `trace_id`                  |  ✓   | 업무 ID. 같은 값 = 같은 업무                                                             |
| `service`                   |  ✓   | 서비스 slug                                                                              |
| `provider`                  |  ✓   | `openai` · `anthropic` · `google` · `other`                                              |
| `model`                     |  ✓   | 모델 id(예: `gpt-4o`, `claude-sonnet-4-5`)                                               |
| `input_tokens`              |  ✓   | 입력 토큰(캐시 읽기 제외)                                                                |
| `output_tokens`             |  ✓   | 출력 토큰                                                                                |
| `started_at`                |  ✓   | 호출 시각(ISO 8601). 한국 날짜로 집계                                                    |
| `status`                    |      | `ok`(기본) · `error` · `timeout` · `aborted`                                             |
| `span_name`                 |      | 단계 이름                                                                                |
| `user_ref`                  |      | 64자 HMAC-SHA256 hex(원문 ID 금지)                                                       |
| `cached_input_tokens`       |      | 캐시 읽기 토큰                                                                           |
| `cache_write_tokens`        |      | 캐시 쓰기 토큰                                                                           |
| `attempt` · `is_retry`      |      | 재시도 표시                                                                              |
| `stream` · `stream_aborted` |      | 스트리밍·중단                                                                            |

### 제한과 응답

| 항목      | 값                                                                                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 한 번에   | 이벤트 500건, 본문 1MB                                                                                                                                   |
| 호출 횟수 | 키·IP별 1분에 300번(넘으면 `429` + `Retry-After` 초)                                                                                                     |
| `200`     | `accepted`(새로 저장한 건수), `duplicates`(이미 저장돼 건너뛴 재전송), `rejected`(거부 이유), `dropped`(버린 원문 필드), `unpriced`(단가 없는 모델 건수) |
| `400`     | 형식 오류 — `rejected[].errors`에 이유                                                                                                                   |
| `401`     | 키가 없거나, 틀렸거나, 폐기됨                                                                                                                            |
| `413`     | 본문이 너무 큼 — 나눠 보내세요                                                                                                                           |

## 5. 방법 C — CSV 업로드(코드 수정 없이)

**CSV 업로드** 화면에 올리면 저장 없이 먼저 분석해 보여 주고, 「내 워크스페이스에 저장」을 누르면 저장합니다.

| 파일                           | 그대로 올리면 되나                                   |
| ------------------------------ | ---------------------------------------------------- |
| OpenAI 사용량 내보내기         | ✓ 자동 인식                                          |
| Anthropic 콘솔 사용량 내보내기 | ✓ 자동 인식                                          |
| 직접 만든 CSV                  | ✓ 컬럼 이름을 자동으로 맞추고, 화면에서 고칠 수 있음 |

직접 만들 때 최소 컬럼은 `timestamp, model, input_tokens, output_tokens`이고, 있으면 좋은 컬럼은 `service, trace_id, user_ref, status, requests`입니다.

```csv
timestamp,model,input_tokens,output_tokens,service,trace_id
2026-12-10T05:03:11Z,gpt-4o,3000,500,resume-ai,req-8f2a
2026-12-10T05:03:15Z,gpt-4o,4000,1500,resume-ai,req-8f2a
```

> ⚠️ **"업무 1건 원가"가 사실은 "호출 1건 원가"가 되는 경우**
> OpenAI·Anthropic 내보내기에는 `trace_id`가 없고 "요청 수"만 있습니다. 이때 Marginproof는 **요청 1번 = 업무 1건**으로 셉니다. 업무 하나에 AI를 세 번 부르는 서비스라면, 화면의 건당 원가는 실제 업무 1건의 약 1/3입니다. 업무 단위로 정확히 보려면 SDK나 API로 `trace_id`를 보내세요.
> 이런 파일은 화면에서 표시가 붙습니다: 분석 화면은 노란 안내와 함께 열 이름이 「업무(=호출)」「호출 1건 원가」로 바뀌고, 저장한 뒤에는 전사 종합·서비스별 원가·서비스 상세·CSV 기록에 **「호출 기준」**(일부만 그렇다면 「일부 호출 기준」) 표시가 붙습니다.

- 합계 행(하루·모델별 요청 3,000건)은 요청 수만큼 업무로 나누고, 토큰·금액은 합계가 1원도 틀리지 않게 나눕니다.
- 합계 파일인데 요청 수 컬럼이 없으면 저장을 막습니다(건당 원가를 계산할 수 없음).
- 같은 파일은 두 번 저장되지 않습니다. 잘못 올렸으면 **설정 → CSV 가져오기 기록 → 되돌리기**.
- 지난달 파일이면 **설정 → 워크스페이스 → 기준 월**을 그달로 바꿔서 보세요.

## 6. 구독 매출 연결(유저별 마진)

AI 원가 차감 마진 = 구독료 − 그 유저의 AI 원가. 그래서 "누가 얼마 내는지"가 필요합니다.

**설정 → 구독 매출**에서 결제 시스템의 구독 목록 CSV를 올리세요.

```csv
user_id,service,plan,monthly_fee,billing_period,started_at,status
user-1001,resume-ai,Pro,29000,monthly,2026-11-03,active
```

- 화면의 salt 칸에 **SDK의 `MARGINPROOF_SALT`와 같은 값**을 넣으세요. 유저 ID는 브라우저에서 해시한 뒤 보내므로 원래 ID는 서버에 가지 않습니다.
- 같은 salt를 쓰면 SDK로 들어온 `user-1001`의 사용량과 이 구독이 같은 유저로 이어집니다.
- 매달 최신 목록으로 덮어쓰려면 「기존 구독을 이 목록으로 바꾸기」(기본)를 고르세요.

## 7. 제대로 들어왔는지 확인하기

보낸 직후(몇 초 안에) 화면에 반영됩니다. 가장 빠른 곳은 **설정 → 연동 확인**입니다.

- **마지막 실시간 호출 · 오늘 · 최근 7일** 건수 — 보낸 뒤 「다시 확인」을 눌러 숫자가 늘면 연결된 것입니다.
- **서비스별 호출/업무** — 업무 1건에 AI를 몇 번 불렀는지(실시간 기준). 요청 한 번에 3번 부르는 앱이면 3.00 근처여야 합니다.
- **최근 들어온 호출 12건** — 같은 업무 ID가 여러 줄이면 그 호출들이 업무 1건으로 묶인 것입니다. 토큰 수·모델·유저 ID가 있는지도 여기서 봅니다(본문은 받지 않음).
- **점검 결과** — trace_id 없는 CSV, 호출/업무 1.00, 유저 ID 없는 업무 20% 초과, 단가 없는 모델, 7일 무수집을 자동으로 알려 줍니다.

같은 내용을 `GET /api/v1/workspace/health`로도 받을 수 있습니다.

그 밖에 화면별로 볼 곳:

| 확인할 곳                        | 기대값                                                                   |
| -------------------------------- | ------------------------------------------------------------------------ |
| **서비스별 원가** — 업무·호출 수 | 호출 수 ÷ 업무 수 = 내 앱이 요청 한 번에 AI를 부르는 횟수(예: 3)         |
| **서비스 상세** — 단계           | 코드의 `step` 이름들이 보임                                              |
| **전사 종합** — 오른쪽 위        | "단가 미등록 0건"(아니면 설정 → 단가표에 모델 추가 → 「비용 다시 계산」) |
| **전사 종합** — 태깅 누락        | `userId`를 넘기면 0%에 가까워짐                                          |
| **적자 유저 관리**               | 구독을 넣은 유저가 구독료와 함께 보임                                    |

**호출 ÷ 업무가 1로 나오는데 앱은 여러 번 부른다면** traceId를 호출마다 새로 만들고 있는 것입니다(3-4 참고).

## 8. 자주 생기는 문제

| 증상                                   | 원인 → 해결                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `401 invalid api key`                  | 키 오타·폐기·다른 서버의 키 → 설정 → API 키에서 새로 발급                                          |
| 데이터가 안 보임(오류는 없음)          | ① 왼쪽 위가 「데모」인지 확인 ② 기준 월이 다른 달인지 확인 ③ 짧은 스크립트면 `await mp.shutdown()` |
| 업무 수가 너무 많음 / 건당 원가가 낮음 | 호출마다 traceId를 새로 만듦 → 요청 시작 때 한 번만                                                |
| 업무 수가 너무 적음                    | traceId를 상수로 씀 → 요청마다 새로                                                                |
| `unpriced` > 0, "단가 미등록"          | 단가표에 없는 모델 → 설정 → 단가표에 추가 → 「비용 다시 계산」                                     |
| 유저 매출이 사용량과 안 이어짐         | SDK와 구독 CSV의 salt가 다름 → 같은 값으로 다시 올리기                                             |
| `dropped: ["prompt"]`                  | 원문 필드를 보냄 — 저장은 안 됐지만 보내지 않도록 코드에서 빼세요                                  |
| `429`                                  | 1분에 300번 초과 → SDK는 알아서 기다렸다 다시 보냄. 직접 보낼 때는 `Retry-After`만큼 기다리기      |
| 금액이 모델사 청구서와 조금 다름       | 단가표 기준 계산이라 할인·크레딧·환율은 반영되지 않음 → 단가를 실제 계약가로 고치기                |

## 9. 지금의 한계

- **로그인이 없습니다.** 이 컴퓨터에서 혼자 쓰는 것을 전제로 합니다. 서버에 올려 여러 사람이 쓰려면 로그인부터 붙여야 합니다.
- 워크스페이스는 하나입니다.
- Shadow Eval(품질 점수)은 아직 내 데이터에서 비어 있습니다. 시뮬레이터는 원가만 비교합니다.
- SDK는 Node·TypeScript만 있습니다. 다른 언어는 HTTP API(4절)로 보내세요.

더 자세한 저장 위치·백업·단가표 설명: [`MY-DATA.md`](MY-DATA.md)
