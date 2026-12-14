# README 이미지

| 파일                    | 화면                             | 만드는 법          |
| ----------------------- | -------------------------------- | ------------------ |
| `banner.png`            | 맨 위 배너(직접 넣기)            | 아래 「배너」 참고 |
| `overview-ko.png`       | 맨 위 히어로 배너(현재 사용 중)  | 직접 제작 1920×1080 |
| `01-overview.png`       | 전사 종합                        | `pnpm screenshots` |
| `02-services.png`       | 서비스별 원가                    | `pnpm screenshots` |
| `03-service-detail.png` | 서비스 상세(자소서 첨삭 AI)      | `pnpm screenshots` |
| `04-users.png`          | 적자 유저 관리                   | `pnpm screenshots` |
| `05-simulator.png`      | 절감 시뮬레이터(70% 전환 + 캐싱) | `pnpm screenshots` |
| `06-pr.png`             | PR 원가 감시                     | `pnpm screenshots` |
| `07-budget.png`         | 예산·가드레일                    | `pnpm screenshots` |
| `08-import.png`         | CSV 업로드(샘플 분석 결과)       | `pnpm screenshots` |
| `cap-1-overview.png`    | 전사 종합 — README 상단 큰 화면 | 직접 캡처 1895×945 |
| `cap-2-simulator.png`   | 절감 시뮬레이터 — README 상단 큰 화면 | 직접 캡처 1880×945 |

`pnpm screenshots`는 1440×900 뷰포트 스크린샷 8장(`01`~`08`)을 만듭니다. 저장소 루트 `README.md`는 맨 위 히어로 배너(`overview-ko.png`)와 이 8장만 쓰고, 예전 상단 큰 화면이던 `cap-1-overview.png`·`cap-2-simulator.png`는 지금 README에서 쓰지 않습니다.

## 스크린샷 다시 찍기

```bash
pnpm db:reset                                                    # 숫자를 seed=42 기준으로
pnpm dev                                                         # 다른 터미널
pnpm --filter @marginproof/web exec playwright install chromium  # 처음 한 번
pnpm screenshots                                                 # 1440×900, 2배 해상도 PNG 8장
```

파일 이름을 바꾸면 저장소 루트 `README.md`의 경로도 같이 고치세요. Mac에서 직접 찍어 바꿔 넣어도 됩니다(같은 이름으로 덮어쓰기).

## 배너

- 현재 배너: `docs/images/overview-ko.png` (1920×1080, 직접 제작) — `README.md` 맨 위에 들어가 있습니다.
- `banner.png` 자리를 따로 만들 경우 권장 크기: **1600×400** (가로 4:1). GitHub 화면에서 가로 폭에 맞춰 줄어듭니다.
- 배너를 바꿔 넣을 때는 `README.md` 맨 위 배너 이미지 경로(`docs/images/overview-ko.png`)만 바꾸면 됩니다.
- 저장소 소개 카드(Settings → Social preview)용은 **1280×640**을 따로 만드는 게 좋습니다.
