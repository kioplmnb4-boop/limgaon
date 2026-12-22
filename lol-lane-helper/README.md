# 롤 맞라인 도우미 (Render용)

## 1. GitHub에 올리기
1. zip 파일의 압축을 풀어요.
2. github.com에서 `New repository`를 눌러 저장소를 만들어요. `Private`으로 해도 돼요.
3. `uploading an existing file`을 누르고, **폴더 안에 있는 파일들을 전부** 끌어다 놓아요. 폴더째로 넣으면 안 돼요. `server.js`가 저장소 첫 화면에 바로 보여야 해요.
4. `Commit changes`를 눌러요.

## 2. Render에 올리기
1. render.com에 GitHub 계정으로 로그인해요.
2. `New` > `Web Service`를 누르고 방금 만든 저장소를 골라요.
3. 이렇게 넣어요.
   - Language: `Node`
   - Build Command: `npm install`
   - Start Command: `node server.js`
   - Instance Type: `Free`
4. 배포 버튼을 눌러요. 끝나면 `https://이름.onrender.com` 주소가 나와요.

`Static Site`로 만들면 OP.GG 자료를 못 받아요. 꼭 `Web Service`로 만드세요.

## 3. AI 설명 켜기 (안 해도 돼요)
Render의 `Environment`에 아래 값을 넣어요. **열쇠를 GitHub 파일에 적지 마세요.**

| 이름 | 값 |
|---|---|
| `ANTHROPIC_API_KEY` | Claude Console에서 만든 열쇠 |
| `AI_PER_PERSON` | 한 사람이 하루에 쓸 횟수 (안 넣으면 10) |
| `AI_PER_DAY` | 모두 합쳐 하루에 쓸 횟수 (안 넣으면 200) |

횟수는 서버가 다시 켜지면 0부터 다시 세요. Claude Console에서 월 사용 한도도 같이 정해 두세요.

## 없는 기능
로그인, 커뮤니티, 챔피언 코멘트, 1대1 대화는 빠져 있어요. 데이터베이스와 로그인을 따로 만들어야 해요.

## 출처
승률은 OP.GG, 챔피언과 아이템 정보는 Riot Games Data Dragon이에요. OP.GG나 Riot Games의 공식 사이트가 아니에요.
