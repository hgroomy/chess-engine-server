# 체스 엔진 Render 배포 (폴더 업로드 문제 해결판)

이 버전은 `engine/` 폴더를 사용하지 않습니다. iPad GitHub 업로드에서 폴더가 누락되는 문제를 피하도록 엔진 파일 2개를 저장소 최상위에 배치했습니다.

## GitHub 저장소 최상위에 있어야 하는 파일
- `Dockerfile`
- `package.json`
- `server.js`
- `engine.js`
- `engine-esm.js`
- `render.yaml`

## 적용 방법
1. ZIP을 풀고 안의 파일을 확인합니다.
2. GitHub 저장소 최상위에 위 파일 6개를 업로드합니다. `engine/` 폴더는 필요 없습니다.
3. 기존 파일은 덮어쓰기(Replace)합니다.
4. GitHub에서 `engine.js`와 `engine-esm.js`가 저장소 첫 화면에 보이는지 확인합니다.
5. Render에서 Manual Deploy → Deploy latest commit을 선택합니다.

## API
- `GET /health`
- `POST /analyze` (Authorization: Bearer <ENGINE_API_KEY>)

API 키는 Render 환경변수 `ENGINE_API_KEY`에만 저장하고 GitHub 코드에 넣지 마세요.
