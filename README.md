# chess-engine-server v5.1 — 체스 스튜디오 서버 (Supabase Edge Functions)

[체스 스튜디오 PWA](https://github.com/hgroomy/chess-engine-pwa)의 서버 두 가지입니다.

| 함수 | 하는 일 |
|---|---|
| `chess-engine` | 모든 엔진 계산(AI 수, 힌트, 코치 평가, 분석, 게임 리뷰). 기기에서는 엔진을 돌리지 않으므로 발열이 없습니다. |
| `chess-online` | 온라인 대국: 친구 방(6자리 코드), 빠른 매칭(레이팅), 수·시계 검사, 무승부·기권·재대결. 데이터는 이 프로젝트의 Postgres에 저장됩니다. |

- 엔진: **Stockfish 19** (lite NNUE, WebAssembly, 단일 스레드), 난이도: 입문(Elo 400)부터 Stockfish 최강(약 3500)까지 12단계
- 배포 파일: `supabase/functions/chess-engine/index.ts`(42KB), `supabase/functions/chess-online/index.ts`(58KB) — 각각 한 파일, 외부 import 없음
- 데이터베이스: `supabase/migrations/20261217120000_chess_online.sql` (테이블 3개 + 함수 11개)
- 현재 배포 (Verify JWT 꺼짐):
  - `https://yinpwinhrdfrtidpxqlb.supabase.co/functions/v1/chess-engine` (API 5.1.1)
  - `https://yinpwinhrdfrtidpxqlb.supabase.co/functions/v1/chess-online` (1.0.0, PWA는 `?forceFunctionRegion=ap-southeast-2` 로 데이터베이스 옆에서 실행)

## 배포

### chess-engine

**대시보드 (iPad에서 가능)**: Edge Functions → **Deploy a new function → Via Editor** → 이름 `chess-engine`,
`supabase/functions/chess-engine/index.ts` 전체를 붙여 넣고 **Deploy** → 함수 설정에서 **Verify JWT 끔** (PWA는 키 없이 호출합니다).

**CLI**: `supabase functions deploy chess-engine --no-verify-jwt --project-ref <프로젝트-ref>` (`supabase/config.toml` 에도 `verify_jwt = false`).

Stockfish 파일(28KB JS + 1.8MB WASM)은 함수가 실행될 때 jsDelivr → GitHub Releases → unpkg 순서로 내려받고,
**SHA-256 해시가 맞을 때만** 사용합니다.

### chess-online

1. **SQL Editor** 에서 `supabase/migrations/20261217120000_chess_online.sql` 전체를 실행합니다 (CLI: `supabase db push`).
2. 대시보드 Via Editor로 이름 `chess-online`, `supabase/functions/chess-online/index.ts` 를 붙여 넣고 Deploy → **Verify JWT 끔**.
   (CLI: `supabase functions deploy chess-online --no-verify-jwt`)
3. 따로 넣을 비밀 값은 없습니다. 함수는 Supabase가 넣어 주는 `SUPABASE_URL` 과 secret key(`SUPABASE_SECRET_KEYS`, 없으면 `SUPABASE_SERVICE_ROLE_KEY`)로 데이터베이스 함수만 호출합니다.
4. 확인: `GET .../chess-online?db=1` → `"configured": true, "db": true`

**보안**: `chess_players` · `chess_rooms` · `chess_queue` 테이블은 RLS가 켜져 있고 정책이 없으며 anon/authenticated 권한도 없습니다.
`chess_*` 함수 11개도 `service_role` 만 실행할 수 있습니다. 즉 브라우저(공개 키)로는 테이블을 읽거나 쓸 수 없고, 모든 변경은 `chess-online` 함수가 규칙을 검사한 뒤에만 일어납니다.
게스트 아이디의 비밀 값은 기기에만 있고 서버에는 SHA-256 해시만 저장됩니다.

## 2초 CPU 제한 (chess-engine)

Supabase는 워커 하나가 CPU를 약 2초 쓰면 그 워커를 멈추고 진행 중인 요청 모두에 **HTTP 546**(`WORKER_RESOURCE_LIMIT`)을 돌려줍니다.
이 2초는 **워커가 처리하는 모든 요청의 합계**입니다. 동시에 들어온 요청 두 개가 같은 워커에 배정될 수 있습니다.
또 엔진 워커는 메모리를 약 150MB 쓰기 때문에 요청이 끝나면 바로 내려가므로, 요청마다 Stockfish를 다시 내려받고 초기화합니다(약 0.2–0.45초, CPU 약 0.15–0.25초).

그래서 함수 안에 **워커별 CPU 장부**(`CpuLedger`)가 있습니다. 한도는 1.7초입니다(`BUDGET.workerCpuMs`, 플랫폼 한도 2초보다 여유를 둠).

- 엔진 초기화에 쓴 CPU를 먼저 기록하고, 탐색은 시작하기 전에 필요한 시간을 장부에서 예약합니다.
- 남은 예산이 모자라면 분석(`analyze`)은 60%까지 줄여서 계산하고(`shortened: true`), AI 수(`move`)는 70%까지 줄입니다.
  리뷰 묶음(`evaluate`)은 들어가는 포지션만 계산하고 나머지는 `{ "busy": true }` 로 돌려줍니다(`partial: true`, `retryAfterMs`). 앱이 그 포지션만 다시 보냅니다.
- 그래도 안 되면 탐색하지 않고 바로 **503** `{ "ok": false, "busy": true, "retryAfterMs": … }` (+ `Retry-After`)을 돌려줍니다. 앱은 잠시 뒤 다시 요청하고, 그 요청은 새 워커에서 처리됩니다.
- 클라이언트가 연결을 끊으면 그 요청의 탐색을 멈추고 대기 중이던 탐색은 건너뜁니다.
- 장부는 Supabase 호스팅 환경(`SB_REGION`/`SB_EXECUTION_ID` 가 있을 때)에서만 켜집니다. 일반 Deno 서버에서는 제한이 없고, `ENGINE_WORKER_CPU_MS` 로 직접 정할 수 있습니다(0 = 제한 없음).

탐색 시간: 한 번의 탐색은 최대 1.1초(`BUDGET.maxMovetime`), L12는 수당 1.05초, L4–L11은 0.45–0.95초, L1–L3은 얕은 탐색 + 평가 0.24초,
리뷰는 요청 하나에 포지션 최대 8개를 합계 1.1초 안에서 나눠 계산합니다. 시간 제한 대국에서는 남은 시간에 맞춰 더 짧게 생각합니다.

## chess-engine API

모든 응답은 JSON이며 CORS가 열려 있습니다. 본문은 `text/plain` 으로 보내도 JSON으로 읽습니다(브라우저의 사전 요청을 피함).
평가값은 항상 **백 기준**(`cp` 센티폰, `mate` 몇 수 메이트)입니다.

### `GET /chess-engine`
서비스 정보, 단계 목록, 예산(`budget`), 이 워커의 CPU 장부(`cpu`). `?warm=1` 을 붙이면 엔진을 불러와 `timings`(내려받기·초기화 시간)를 알려 줍니다(앱의 연결 테스트).

### `POST` — `action: "move"` (AI 수)
```json
{ "action": "move", "level": 7, "startFen": "<선택, 기본 시작 포지션>", "moves": ["e2e4", "c7c5"],
  "clock": { "wtime": 170000, "btime": 165000, "winc": 2000, "binc": 2000 } }
```
응답: `bestMove`(AI가 둘 수), `engineBest`(최강 엔진이 본 최선수), `eval`(AI 차례 포지션 평가 = 사용자 수 직후),
`evalAfter`(AI 수 직후 평가), `replyBest`/`replyPv`(사용자에게 가장 좋은 다음 수와 수순), `lines`, `depth`, `searchMs`.
코치 기능은 이 값들로 동작하므로 기기에서는 따로 탐색하지 않습니다.
중급~슈퍼 GM 단계(Stockfish `UCI_LimitStrength`)에서 AI가 일부러 약한 수를 두어도 `eval`·`engineBest`·`lines`는 전력 탐색 결과이고,
그 수가 최선수가 아니면 `evalAfter`·`replyBest`·`replyPv`는 그 수를 둔 뒤의 국면을 따로 전력 탐색해 얻습니다.

### `action: "analyze"` (분석·힌트)
```json
{ "action": "analyze", "moves": ["e2e4"], "multiPV": 3, "movetime": 900 }
```
응답: `bestMove`, `eval`, `lines[]`(각 `cp`/`mate`/`depth`/`pv`), `depth`, `nps`.

### `action: "evaluate"` (게임 리뷰)
```json
{ "action": "evaluate", "positions": [{ "moves": [] }, { "moves": ["e2e4"] }], "movetime": 170 }
```
응답: `results[]` (각 `bestMove`, `eval`, `lines`, `gameOver`, 또는 다시 보낼 포지션은 `busy: true`).

오류는 `{ "ok": false, "error": "..." }` 와 상태 코드 400(잘못된 FEN·수), 503(엔진 로드 실패, 또는 `busy: true` 이면 잠시 뒤 재시도), 499(클라이언트가 요청을 취소함), 500(실행 오류)로 돌려줍니다.
이전 PWA v3 형식(`{ fen, level, timeMs, ... }`)도 계속 받습니다.

## chess-online API

`POST` 본문 `{ "action": ..., "pid": <기기 uuid>, "secret": <기기 비밀 값>, "name": ... }` (text/plain). 처음 보는 기기는 자동으로 게스트 등록됩니다.

| action | 내용 |
|---|---|
| `hello` | 프로필(이름, 레이팅, 전적) |
| `create` / `join` | 친구 방 만들기(시간 제한, 색) / 코드로 입장 (자리가 차 있으면 관전) |
| `get` / `wait` | 방 상태 / 롱폴링(버전이 바뀌면 즉시, 아니면 20초 뒤 응답) — 관전자는 로그인 없이 가능 |
| `move` | 수 두기: 서버가 규칙·차례·시계를 검사 (양쪽 첫 수까지는 시계가 흐르지 않음, 빠른 매칭은 첫 수를 30초 안에 두지 않으면 대국 취소) |
| `resign` · `abort` · `draw` · `claim` · `cancel` | 기권 · 대국 취소 · 무승부 제안/수락/거절(최대 3번) · 상대가 60초 넘게 끊겼을 때 승리 청구 · 대기 중인 방 닫기 |
| `rematch` | 재대결 신청/수락/거절 (색을 바꿔 새 방) |
| `match` / `cancel_match` | 빠른 매칭 (같은 시간 제한, 레이팅 차 150 + 대기 초 × 8 안에서 짝 맞춤, 레이팅 대국) / 매칭 취소 |
| `mine` | 내가 참가 중인 방 목록 |

레이팅은 Elo(시작 1200, 20국 미만 K=40, 이후 K=20)이며 빠른 매칭 대국에만 적용됩니다. 시간 제한: 3+2, 5+3, 10+0, 15+10, 30+0 (친구 방은 무제한도 가능).

## 개발

```sh
npm run fetch-stockfish   # 테스트용 Stockfish 파일을 tools/vendor/ 에 받기 (해시 검증)
npm run build             # server/src → chess-engine/index.ts (+ Node용 core.cjs), server/online → chess-online/index.ts + 마이그레이션
npm test                  # 빌드 + 12단계·분석·배치·오류 스모크 테스트 + CPU 장부 테스트 + 코치 데이터 테스트 + 온라인 규칙 테스트
npm run test:http -- --url=https://<ref>.supabase.co/functions/v1/chess-engine   # 배포된 엔진에 HTTP 검사 (동시 요청 포함)
npm run calibrate -- --a=3 --b=4 --games=20   # 단계끼리 대국시켜 점수·Elo 차이 측정
npm run puzzles -- --out=../chess-engine-pwa/js/puzzles.js   # 퍼즐을 Stockfish로 검증해 PWA용 파일 생성
```

온라인 서버 통합 테스트(`tests/online-server.test.js`, 59개 검사)는 `chess_*` 스키마가 있는 Postgres가 필요합니다.
로컬에서는 Postgres에 마이그레이션을 적용하고 `tests/support/rpc-shim.js`(PostgREST RPC 대역, `pg` 패키지 필요)와
`tests/support/serve.ts`(Deno로 함수 실행)를 띄운 뒤 `node tests/online-server.test.js --url=http://127.0.0.1:8100/` 를 실행합니다.

`index.ts` 와 마이그레이션은 빌드 결과물입니다. 고칠 때는 `server/src/core.js`(엔진·난이도·CPU 장부), `server/src/handler.js`(HTTP),
`server/online/*`(온라인 규칙·HTTP·SQL)를 수정하고 `npm run build` 하세요.
`tools/lib/chess-rules.js` 는 PWA의 `js/chess-rules.js` 사본입니다(온라인 서버의 수 검사, 단계 측정·퍼즐 도구가 사용). 규칙을 고칠 때는 PWA 쪽과 함께 바꾸세요.

## 라이선스

Stockfish와 stockfish.js는 **GPL-3.0** 입니다 (https://github.com/official-stockfish/Stockfish, https://github.com/nmrugg/stockfish.js).
이 서버 코드도 GPL-3.0으로 배포합니다 (`LICENSE`).
