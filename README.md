# chess-engine-server v5 — Stockfish 19 체스 엔진 API (Supabase Edge Function)

[체스 스튜디오 PWA](https://github.com/hgroomy/chess-engine-pwa)의 모든 엔진 계산(AI 수, 힌트, 코치 평가, 분석, 게임 리뷰)을
**서버에서** 처리하는 Supabase Edge Function입니다. 기기에서는 엔진을 돌리지 않으므로 발열이 없습니다.

- 엔진: **Stockfish 19** (lite NNUE, WebAssembly, 단일 스레드)
- 난이도: 입문(Elo 400)부터 Stockfish 최강(약 3500)까지 12단계
- 배포 파일: `supabase/functions/chess-engine/index.ts` 하나 (외부 import 없음, 33KB)
- 현재 배포: `https://yinpwinhrdfrtidpxqlb.supabase.co/functions/v1/chess-engine` (API 5.0.0, Verify JWT 꺼짐)

## 배포

### 방법 1 — 대시보드 (iPad에서 가능)
1. Supabase 대시보드 → **Edge Functions → Deploy a new function → Via Editor**
2. 이름 `chess-engine`, 내용에 `supabase/functions/chess-engine/index.ts` 전체를 붙여 넣고 **Deploy**
3. 함수 설정에서 **Verify JWT 를 끔** (PWA는 키 없이 호출합니다)

### 방법 2 — Supabase CLI
```sh
supabase functions deploy chess-engine --no-verify-jwt --project-ref <프로젝트-ref>
```
`supabase/config.toml` 에도 `verify_jwt = false` 가 들어 있습니다.

Stockfish 파일(28KB JS + 1.8MB WASM)은 함수가 처음 실행될 때 jsDelivr → GitHub Releases → unpkg 순서로 내려받고,
**SHA-256 해시가 맞을 때만** 사용합니다. 그 뒤로는 메모리에 남아 있어 빠르게 응답합니다.

## 2초 CPU 제한

Supabase Edge Function은 요청 하나에 CPU를 2초까지 쓸 수 있습니다. 그래서:

- 한 번의 탐색은 최대 1.1초 (`BUDGET.maxMovetime`)
- L12(최강)는 수당 1.05초, L4–L11은 0.45–0.95초, L1–L3은 얕은 탐색 + 평가 0.24초
- 게임 리뷰(`evaluate`)는 요청 하나에 포지션 최대 8개, 합계 1.1초 안에서 나눠 계산
- 시간 제한 대국에서는 남은 시간에 맞춰 더 짧게 생각합니다

## API

모든 응답은 JSON이며 CORS가 열려 있습니다. 평가값은 항상 **백 기준**(`cp` 센티폰, `mate` 몇 수 메이트)입니다.

### `GET /chess-engine`
서비스 정보와 단계 목록. `?warm=1` 을 붙이면 엔진을 미리 불러옵니다(PWA가 시작할 때 호출).

### `POST /chess-engine` — `action: "move"` (AI 수)
```json
{ "action": "move", "level": 7, "startFen": "<선택, 기본 시작 포지션>", "moves": ["e2e4", "c7c5"],
  "clock": { "wtime": 170000, "btime": 165000, "winc": 2000, "binc": 2000 } }
```
응답: `bestMove`(AI가 둘 수), `engineBest`(최강 엔진이 본 최선수), `eval`(AI 차례 포지션 평가 = 사용자 수 직후),
`evalAfter`(AI 수 직후 평가), `replyBest`/`replyPv`(사용자에게 가장 좋은 다음 수와 수순), `lines`, `depth`, `searchMs`.
코치 기능은 이 값들로 동작하므로 기기에서는 따로 탐색하지 않습니다.

### `action: "analyze"` (분석·힌트)
```json
{ "action": "analyze", "moves": ["e2e4"], "multiPV": 3, "movetime": 900 }
```
응답: `bestMove`, `eval`, `lines[]`(각 `cp`/`mate`/`depth`/`pv`), `depth`, `nps`.

### `action: "evaluate"` (게임 리뷰)
```json
{ "action": "evaluate", "positions": [{ "moves": [] }, { "moves": ["e2e4"] }], "movetime": 170 }
```
응답: `results[]` (각 `bestMove`, `eval`, `lines`, `gameOver`).

오류는 `{ "ok": false, "error": "..." }` 와 상태 코드 400(잘못된 FEN·수), 503(엔진 로드 실패), 500(실행 오류)로 돌려줍니다.
이전 PWA v3 형식(`{ fen, level, timeMs, ... }`)도 계속 받습니다.

## 12단계

| 단계 | 이름 | Elo | 방식 | 생각 시간 |
|---|---|---|---|---|
| 1 | 입문 | 400 | 깊이 1 전체 수 탐색 + 확률적 선택(T 210, 블런더 28%, 메이트 놓침 45%) | ~0.5초 |
| 2 | 초보 | 700 | 깊이 2 (T 120, 블런더 14%) | ~0.5초 |
| 3 | 초급 | 1000 | 깊이 3 (T 88, 블런더 11%) | ~0.5초 |
| 4–11 | 중급~슈퍼 GM | 1350–3000 | Stockfish `UCI_LimitStrength` + `UCI_Elo` | 0.45–0.95초 |
| 12 | Stockfish 최강 | ≈3500 | 최대 강도, 초반 12수는 거의 같은 최선수 중에서 골라 매번 다른 오프닝 | 1.05초 |

L1–L3 값은 `tools/calibrate.js` 로 엔진끼리 대국시켜 맞췄습니다. L1 vs L2는 40국에서 L1이 8.8%를 얻었고,
L3은 T 80·T 95 두 설정을 L2(54국)·L4(46국)와 대국시킨 결과 사이로 정했습니다 → 단계 간격 약 +400 / +330 / +210 Elo.

## 개발

```sh
npm run fetch-stockfish   # 테스트용 Stockfish 파일을 tools/vendor/ 에 받기 (해시 검증)
npm run build             # server/src/*.js → supabase/functions/chess-engine/index.ts (+ Node용 server/build/core.cjs)
npm test                  # 빌드 + Node에서 12단계·분석·배치·오류 처리 스모크 테스트
npm run calibrate -- --a=3 --b=4 --games=20   # 단계끼리 대국시켜 점수·Elo 차이 측정
npm run puzzles -- --out=../chess-engine-pwa/js/puzzles.js   # 퍼즐을 Stockfish로 검증해 PWA용 파일 생성
```

`index.ts` 는 빌드 결과물입니다. 고칠 때는 `server/src/core.js`(엔진·난이도)와 `server/src/handler.js`(HTTP)를 수정하고 `npm run build` 하세요.

## 라이선스

Stockfish와 stockfish.js는 **GPL-3.0** 입니다 (https://github.com/official-stockfish/Stockfish, https://github.com/nmrugg/stockfish.js).
이 서버 코드도 GPL-3.0으로 배포합니다 (`LICENSE`).
