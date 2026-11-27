# 🥬 실시간 농산물 경락가 검색

전국 공영도매시장의 농산물 경락(낙찰) 가격을 품목 · 시장 · 산지별로 바로 검색하는 웹앱입니다.
주키니호박, 애호박, 딸기 같은 품목을 골라 오늘의 경락가를 확인하고, 카톡·밴드에 붙여넣을 수 있는
한 줄 요약까지 만들 수 있습니다. 농사를 짓는 분, 중도매인, 급식·식당 구매 담당자 누구나 링크만 열면 씁니다.

- 앱: 정적 페이지 한 장(`index.html`) + 서버리스 프록시 한 개(`api/auction.js`)
- 데이터: 공공데이터포털의 **한국농수산식품유통공사 전국 공영도매시장 실시간 경매정보**
  (`katRealTime2`)와 **경매원천정보**(`katOrigin`)
- 키가 없으면 자동으로 **샘플 데이터** 모드로 동작합니다.

## 주요 기능

- **품목 검색**: 품목명을 입력하거나 빠른 선택 칩(쥬키니호박, 애호박, 딸기, 토마토, 오이, 배추, 사과)으로 바로 조회
- **필터**: 경락 날짜, 도매시장(서울가락, 울산, 부산엄궁, 부산반여, 대전오정, 광주각화), 산지
- **요약 카드**: 평균 경락가, 최고 낙찰가(시장·규격 표시), 조회 건수와 총 물량
- **경락 내역 표**: 경락시각, 시장, 법인, 품목, 산지, 규격, 물량, 경락가
- **카톡·밴드용 요약 복사**: 날짜·품목·평균가·최고가·건수를 클립보드로 한 번에 복사
- **모바일 대응**: 좁은 화면에서 필터와 요약 카드가 세로로 정리되는 반응형 레이아웃
- **샘플 모드 표시**: 실데이터가 아니면 우측 상단 배지가 `샘플 데이터`로 표시됩니다.

## 폴더 구조

```
auction-price-webapp/
├─ index.html        # 화면 전체(HTML/CSS/JS 한 파일)
├─ api/
│  └─ auction.js     # 경락가 오픈API 프록시 (Vercel 서버리스 함수)
├─ .gitignore
├─ LICENSE
└─ README.md
```

## 로컬에서 실행하기

### 1) 샘플 데이터만 보기

`index.html`을 브라우저로 열면 됩니다. 서버가 없으므로 자동으로 샘플 데이터로 표시됩니다.

```bash
# 리포지토리 루트에서
python3 -m http.server 8080
# 브라우저에서 http://localhost:8080 접속
```

### 2) 실데이터로 보기 (오픈API 키 필요)

`api/auction.js`는 Vercel 서버리스 함수 형식이라 `vercel dev`로 실행합니다.

```bash
npm i -g vercel
vercel dev          # 처음 한 번은 Vercel 로그인/프로젝트 연결 안내가 나옵니다
# 브라우저에서 http://localhost:3000 접속
```

키는 환경변수 `MAFRA_API_KEY`로 넣습니다.

```bash
# 방법 A: .env 파일 (git에는 올라가지 않습니다)
echo 'DATA_GO_KR_SERVICE_KEY=발급받은_키' > .env

# 방법 B: 셸 환경변수
export DATA_GO_KR_SERVICE_KEY=발급받은_키
```

키 변수 이름은 `DATA_GO_KR_SERVICE_KEY`이며, 기존 코드 호환을 위해 `MAFRA_API_KEY`도 같은 값으로 인식합니다.
인증키는 **일반 인증키(Encoding)** 를 넣으세요(Decoding 키를 넣어도 코드가 자동으로 인코딩합니다).

키를 넣지 않거나 잘못 넣으면 프록시가 `{"demo": true, "rows": []}`를 돌려주고,
화면은 자동으로 샘플 데이터로 넘어갑니다.

## 오픈API 키 발급

1. [공공데이터포털](https://www.data.go.kr) 로그인 → 아래 두 API를 검색해 **활용신청**합니다.
   - 한국농수산식품유통공사_전국 공영도매시장 **실시간 경매정보** (활용신청번호 `15141808`)
   - 한국농수산식품유통공사_전국 공영도매시장 **경매원천정보** (활용신청번호 `15141810`)
2. 보통 신청 후 몇 분 안에 자동 승인됩니다(개발계정은 하루 호출 한도가 있습니다).
3. 마이페이지 → 오픈API → 인증키(Encoding)를 확인해 `DATA_GO_KR_SERVICE_KEY`에 넣습니다.

> 인증키는 비밀번호와 같습니다. `.env`는 `.gitignore`에 들어 있어 커밋되지 않지만,
> 화면 캡처나 블로그에 그대로 노출하지 않도록 주의하세요.

## Vercel 배포

```bash
# 리포지토리 루트에서
vercel                 # 미리보기 배포
vercel --prod          # 운영 배포
vercel env add DATA_GO_KR_SERVICE_KEY production   # 키 등록 (preview/development도 각각 등록)
vercel --prod          # 키 등록 후 다시 배포해야 반영됩니다
```

- `index.html`은 정적 파일로, `api/auction.js`는 `/api/auction` 경로의 서버리스 함수로 자동 배포됩니다.
- 배포가 끝나면 `https://<프로젝트명>.vercel.app` 주소가 나옵니다. 이 주소를 카톡방·밴드에 공유하면 됩니다.
- 환경변수를 바꾼 뒤에는 재배포해야 적용됩니다.
- 무료(Hobby) 플랜으로도 개인 사용에는 충분합니다.

## GitHub Pages에 대해

이 리포지토리는 GitHub Pages로도 열 수 있지만, **Pages는 정적 파일만 서빙**하므로
`index.html`만 동작하고 `/api/auction` 프록시는 실행되지 않습니다.
즉 Pages 주소(`https://godts.github.io/auction-price-webapp/`)에서는 항상 샘플 데이터로 보입니다.
실시간 경락가를 보려면 위의 **Vercel 배포**를 사용하세요.

## API 응답 형식

`GET /api/auction?date=YYYYMMDD&market=110001&item=쥬키니호박&origin=논산&mode=auto`

- `date`: `20261127` 또는 `2026-11-27` (없으면 오늘, 한국 시간 기준)
- `market`: 도매시장 코드(없으면 전국. `origin` 모드는 가락 `110001` 기준)
- `item`: 품목명(부분 일치, 품목 코드로 변환해 조회)
- `origin`: 산지명 부분 일치
- `mode`: `auto`(기본, 실시간 → 원천정보 순), `origin`(경매원천정보만)

```json
{
  "demo": false,
  "source": "realtime",
  "date": "2026-11-27",
  "rows": [
    {
      "sbidtime": "2026-11-27 04:48",
      "whsalcd": "110001",
      "whsalname": "서울가락",
      "cmpname": "서울청과(주)",
      "smallname": "쥬키니호박",
      "sanname": "충청남도 논산시",
      "std": "10kg 상자(상)",
      "qty": 45,
      "cost": 31900
    }
  ]
}
```

- `demo: true`이면 키가 없어 샘플 데이터로 표시 중이라는 뜻입니다.
- `source`는 응답을 가져온 API를 뜻합니다: `realtime`(실시간 경매정보), `origin`(경매원천정보).
- 원본 API가 오류를 내면 `502`와 `{"error": "upstream_failed"}`를 돌려줍니다.

## 참고

- 경락가는 경매가 진행되는 동안 계속 바뀝니다. 오전에 본 값과 마감 후 최종값이 다를 수 있습니다.
- 가락시장 등급별 시세는 [가락시장 시세](https://www.garakprice.com), 품목별 시세 흐름은
  [KAMIS](https://www.kamis.or.kr)에서 함께 확인하면 좋습니다.
- 이 앱은 정보 제공용이며, 거래 판단의 최종 확인은 각 시장의 공식 공시를 기준으로 하세요.

## 라이선스

MIT License — 자유롭게 쓰고, 고치고, 나눠 주세요. 자세한 내용은 [LICENSE](LICENSE)를 보세요.
