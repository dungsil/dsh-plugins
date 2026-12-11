# DUNGSIL's DSH Plugins

개인용 DSH 플러그인 모음

이 저장소의 플러그인은 DSH Web의 Plugins → Discover(플러그인 → 탐색) 탭에서 검색하고 설치할 수 있습니다. 다음 인덱스 URL을 추가합니다.

```text
https://raw.githubusercontent.com/dungsil/dsh-plugins/main/market/index.json
```

| Plugin                                                                    | Description                                                         | 라이선스 |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------- | :------: |
| [@dungsil/dsh-plugin-locale-ko](./packages/locale-ko)                     | DSH 한국어 UI 플러그인                                              |   MIT    |
| [@dungsil/dsh-plugin-korean-ime](./packages/korean-ime)                   | 한국어 IME Enter 처리 구성 요소 (한국어 UI 플러그인에 포함됨)       |   MIT    |
| [@dungsil/dsh-plugin-yoonmoon](./packages/yoonmoon)                       | 한국어 윤문·교정·문체 변환 스킬 플러그인                            |   MIT    |
| [@dungsil/dsh-plugin-i-have-adhd](./packages/i-have-adhd)                 | ADHD 친화적 응답 스킬 플러그인                                      |   MIT    |
| [@dungsil/dsh-plugin-pstack](./packages/pstack)                           | 검증 중심 엔지니어링 스킬 58개와 플레이북 23개                      |   MIT    |
| [@dungsil/dsh-plugin-ui-sidebar-inbox](./packages/ui-sidebar-inbox)       | Inbox·Working·Archived 상태별 사이드바 목록 배치 플러그인           |   MIT    |
| [@dungsil/dsh-plugin-ui-notifications](./packages/ui-notifications)       | 입력이 필요하거나 답변이 완료된 세션을 브라우저 알림과 소리로 알림  |   MIT    |
| [@dungsil/dsh-plugin-tool-secret-request](./packages/tool-secret-request) | 비밀값을 메시지 내 입력 카드에서 받고 모델에는 참조만 전달하는 도구 |   MIT    |
| [@dungsil/dsh-plugin-model-settings](./packages/model-settings)           | 세션 제목 모델을 관리하는 소유자 전용 API                           |   MIT    |
| [@dungsil/dsh-plugin-ui-model-settings](./packages/ui-model-settings)     | 상황별 모델 설정 UI (모델 설정 기능 플러그인을 함께 설치함)         |   MIT    |
| [@dungsil/dsh-plugin-ui-forge-worktree](./packages/ui-forge-worktree)     | 입력창에서 현재 브랜치나 새 Git 워크트리를 선택하는 UI              |   MIT    |
| [@dungsil/dsh-plugin-ui-forge-pulls](./packages/ui-forge-pulls)           | PR/MR 본문과 댓글·리뷰를 오른쪽 사이드바에서 확인하고 작성하는 UI   |   MIT    |
| [@dungsil/dsh-plugin-ui-model-picker](./packages/ui-model-picker)         | 입력창 모델 메뉴와 추론 강도 슬라이더                               |   MIT    |
| [@dungsil/dsh-plugin-ui-turn-rail-left](./packages/ui-turn-rail-left)     | 공식 턴 레일을 대화 화면 왼쪽으로 옮기는 플러그인                   |   MIT    |
| [@dungsil/dsh-plugin-forge-gitea](./packages/forge-gitea)                 | 공식 forge registry에 Gitea provider를 등록하는 플러그인 (`tea`)    |   MIT    |
| [@dungsil/dsh-plugin-forge-forgejo](./packages/forge-forgejo)             | 공식 forge registry에 Forgejo provider를 등록하는 플러그인 (`tea`)  |   MIT    |
| [@dungsil/dsh-plugin-ui-usage](./packages/ui-usage)                       | 세션에 기록된 토큰 사용량과 일별·모델별 집계를 확인하는 대시보드    |   MIT    |
| [@dungsil/dsh-plugin-ui-token-usage](./packages/ui-token-usage)           | 대화 화면의 토큰 수를 만·억 등 축약 단위와 정확한 값으로 표시       |   MIT    |
| [@dungsil/dsh-plugin-cli-proxy-api](./packages/cli-proxy-api)             | CLIProxyAPI 모델 연결과 계정별 할당량 조회 UI                       |   MIT    |

작업 폴더 도구의 상태·경로·입력·결과는 [작업 폴더 도구 표시](./packages/ui-tool-working-directory) 플러그인에서 확인할 수 있습니다.

공식 `@deepseek-ai/dsh-experimental-forge-bundle`의 워크트리 설정은 [@dungsil/dsh-plugin-ui-setting-vcs](./packages/ui-setting-vcs)에서 관리합니다. 디렉터리와 이름 접두사는 한 번씩만 표시합니다. 변경 사항은 자동 저장하며 모델 도구와 Forge 패널에 공통으로 적용합니다. 기존 커밋 작성자·서명, 기본 체크아웃 선택, 추적 원격 브랜치, 시멘틱 이름 설정은 공식 번들에서 지원하지 않아 이전하지 않습니다. 보관 시 워크트리 삭제는 DSH `0.2.2-rc.2`부터 공식 번들이 기본으로 처리하므로 별도 설정이 없습니다. 세션을 보관하면 그 세션이 만든 깨끗한 워크트리를 정리하고 브랜치와 커밋은 유지합니다. 디렉터리는 저장소 아래의 상대 경로만 지원하며 기존 절대 경로나 상위 경로를 자동 변환하지 않습니다.

`ui-forge-pulls`는 공식 Forge 패널에 없는 PR/MR 본문과 일반 댓글·리뷰 목록, 댓글·승인·변경 요청 작성만 제공합니다. CI 검사, 변경 파일과 diff, 병합, 세션 목록의 PR 상태 표시는 공식 Forge 패널을 사용합니다. Gitea·Forgejo에서도 같은 기능을 쓰려면 해당 forge provider 플러그인을 함께 설치합니다. GitLab은 DSH `0.2.3`부터 공식 Forge 번들에 포함된 provider를 사용합니다.

## 대체된 패키지

다음 패키지는 공식 플러그인 혹은 그 외의 플러그인으로 대체 되었습니다.

| 플러그인                                                                                                                                         | 대체된 패키지                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| [@dungsil/dsh-plugin-ui-vcs](https://github.com/dungsil/dsh-plugins/tree/bc8dea0e4a42862447c2f280cad073ef16b7ddfd/deprecated/ui-vcs)             | @deepseek-ai/dsh-experimental-forge-bundle                                                                                        |
| [@dungsil/dsh-plugin-ui-worktree](https://github.com/dungsil/dsh-plugins/tree/bc8dea0e4a42862447c2f280cad073ef16b7ddfd/deprecated/ui-worktree)   | @deepseek-ai/dsh-experimental-forge-bundle, UI변경은 [@dungsil/dsh-plugin-ui-forge-worktree](./packages/ui-forge-worktree)가 계승 |
| [@dungsil/dsh-plugin-forge-gitlab](https://github.com/dungsil/dsh-plugins/tree/bc8dea0e4a42862447c2f280cad073ef16b7ddfd/deprecated/forge-gitlab) | @deepseek-ai/dsh-experimental-forge-bundle (DSH `0.2.3`부터 `@deepseek-ai/dsh-forge-gitlab` 포함)                                 |
