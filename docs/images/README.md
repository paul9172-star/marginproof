# README 이미지

| 파일                    | 화면                             | 만드는 법          |
| ----------------------- | -------------------------------- | ------------------ |
| `banner.png`            | 맨 위 배너(직접 넣기)            | 아래 「배너」 참고 |
| `01-overview.png`       | 전사 종합                        | `pnpm screenshots` |
| `02-services.png`       | 서비스별 원가                    | `pnpm screenshots` |
| `03-service-detail.png` | 서비스 상세(자소서 첨삭 AI)      | `pnpm screenshots` |
| `04-users.png`          | 적자 유저 관리                   | `pnpm screenshots` |
| `05-simulator.png`      | 절감 시뮬레이터(70% 전환 + 캐싱) | `pnpm screenshots` |
| `06-pr.png`             | PR 원가 감시                     | `pnpm screenshots` |
| `07-budget.png`         | 예산·가드레일                    | `pnpm screenshots` |
| `08-import.png`         | CSV 업로드(샘플 분석 결과)       | `pnpm screenshots` |

## 스크린샷 다시 찍기

```bash
pnpm db:reset                                                    # 숫자를 seed=42 기준으로
pnpm dev                                                         # 다른 터미널
pnpm --filter @marginproof/web exec playwright install chromium  # 처음 한 번
pnpm screenshots                                                 # 1440×900, 2배 해상도 PNG 8장
```

파일 이름을 바꾸면 저장소 루트 `README.md`의 경로도 같이 고치세요. Mac에서 직접 찍어 바꿔 넣어도 됩니다(같은 이름으로 덮어쓰기).

## 배너

- 파일: `docs/images/banner.png`
- 권장 크기: **1600×400** (가로 4:1). GitHub 화면에서 가로 폭에 맞춰 줄어듭니다.
- 넣은 뒤 `README.md` 맨 위(`<h1>` 위)에 `<p align="center"><img src="docs/images/banner.png" alt="Marginproof" width="100%"></p>`를 추가하면 됩니다.
- 저장소 소개 카드(Settings → Social preview)용은 **1280×640**을 따로 만드는 게 좋습니다.
