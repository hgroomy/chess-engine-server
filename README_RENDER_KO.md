# Render 무료 체스 엔진 서버

기존 ChessCore 엔진을 Node.js 서버에서 실행하도록 분리한 배포 패키지입니다. 브라우저/iPad에서는 탐색을 하지 않고 `POST /analyze`로 FEN을 보내 결과를 받습니다.

## Render 배포
1. 이 ZIP을 GitHub 저장소에 업로드합니다.
2. Render에서 **New → Web Service**를 선택하고 저장소를 연결합니다.
3. Runtime은 Docker, Plan은 Free로 설정합니다. `render.yaml`을 사용하는 Blueprint 배포도 가능합니다.
4. 환경변수 `ENGINE_API_KEY`에 충분히 긴 임의의 비밀 문자열을 설정합니다. 키를 설정하면 요청에 `Authorization: Bearer <키>` 또는 `apikey: <키>` 헤더가 필요합니다.
5. 배포 후 `https://서비스이름.onrender.com/health`에서 상태를 확인합니다.

## 분석 요청
`POST https://서비스이름.onrender.com/analyze`
`Content-Type: application/json`
`Authorization: Bearer <ENGINE_API_KEY>`

```json
{
  "fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  "depth": 12,
  "timeMs": 3000,
  "multiPV": 2,
  "useBook": false
}
```

## 제한 및 메모
- 무료 인스턴스는 유휴 후 절전될 수 있어 첫 요청은 지연됩니다.
- 무료 서버 자원에서 고강도 엔진의 강도/속도는 보장할 수 없습니다. 실제 대국 및 벤치마크가 필요합니다.
- 기본 해시 테이블은 8MB이며 `HASH_MB`는 4~16MB로 제한됩니다.
- 최대 탐색 시간은 8초, 최대 깊이는 20, MultiPV는 3입니다.
- 한 번에 하나의 분석 요청만 처리합니다. 동시 요청은 HTTP 429를 반환합니다.
- Render Free는 영구 저장 서버가 아니며 이 엔진은 디스크에 상태를 저장하지 않습니다.
- 기존 Supabase Edge Function은 로컬 폴백/이전 배포를 위해 ZIP에 남아 있습니다. 새 서버를 쓰려면 PWA의 엔진 endpoint를 Render URL로 바꾸고 Authorization 헤더를 지원하도록 클라이언트를 수정해야 합니다.
