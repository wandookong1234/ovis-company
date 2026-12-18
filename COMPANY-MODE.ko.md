# Ovis 회사 모드

## 시작 전 조건

**Ovis는 시작 스크립트가 여는 전용 창에서만 열고, 이 창에서 다른 사이트를 열지 마세요.** 회사가 승인한 Windows 네이티브 herdr 0.9.4-offline, Bun, Git for Windows, Edge 또는 Chrome을 사용하세요. Windows의 일반 사용자 PowerShell에서 실행하고, 회사 데이터를 열기 전에 브라우저 정책과 외부 통신 차단을 확인하세요. 회사가 승인한 로컬 디스크와 도구만 사용하고, 포트 포워딩을 만들지 마세요.

OpenCode+사내 LLM에서 Ovis는 OpenCode 화면과 대화 기록을 로컬에서 읽습니다. 사내 LLM 연결은 OpenCode 설정에서 관리합니다.

회사 오프라인 herdr에서 가짜 OpenCode 대화를 연 뒤 로컬 herdr의 `agent.get` 조회(`target=<pane-id>`)에서 `agent_session`이 `agent=opencode`, `source=herdr:opencode`, `kind=id`인지 확인하세요. `opencode debug paths`의 로컬 데이터 디렉터리 또는 `OPENCODE_DB`에 기록이 있으면 Ovis 채팅 보기가 이를 읽습니다.

## 설치와 업데이트

회사에서 승인한 설치 스크립트 묶음(`company-install.ps1`, `company-common.ps1`), Git·npm 미러의 HTTPS 주소와 전체 40자리 커밋 해시를 별도로 받으세요. 승인된 묶음을 로컬 디스크에 풀고, 최초 설치와 업데이트 모두 OneDrive 밖의 사용자 전용 폴더 아래 새 경로를 지정하세요. 예시는 사용자 홈 아래 `work` 폴더가 준비되어 있다고 가정합니다. 승인된 미러와 외부 송신 차단을 확인한 뒤 진행하세요. 설치 Git은 최초 clone에 시스템 Git의 HTTPS 신뢰 설정 세 항목만 적용하므로, 이 환경에서 접근할 수 있도록 회사가 준비한 미러를 사용하세요.

```powershell
$Revision = '<승인된 40자리 커밋 해시>'
$Target = Join-Path $env:USERPROFILE "work\ovis-company-$Revision"
.\company-install.ps1 -Repository '<승인된 Git 미러 URL>' -Registry '<승인된 npm 미러 URL>' -Revision $Revision -Target $Target
```

`Company build ready`가 나오면 빌드가 완료된 것입니다. 설치 스크립트가 격리된 Git 환경에서 복제하고 승인 해시를 checkout한 뒤, 사내 npm 미러의 잠금 버전으로 설치하고 빌드합니다. 실패하면 중단하고 담당자에게 알리세요. 필수 산출물을 확인한 뒤 `dist\company-build-complete.json`을 기록합니다. 시작할 때 Git HEAD와 작업 트리, 서버·공용 코드·스크립트·빌드 파일의 SHA-256, 설치 폴더 및 실행 파일의 권한을 검사합니다.

clone이 인증서 오류로 실패하면 회사 담당자에게 시스템 Git의 `http.sslBackend`, `http.sslCAInfo`, `http.sslCAPath` 설정을 확인해 달라고 요청하세요.

## 시작과 종료

```powershell
& (Join-Path $Target 'scripts\company-start.ps1') -Revision $Revision
```

`Ovis company mode listening on http://127.0.0.1:17317`이 나오고 전용 Edge 또는 Chrome 창이 열립니다. 포트가 사용 중이면 원인을 확인한 뒤 다시 시작하세요. herdr 파이프가 기본 경로와 다르면 승인된 값으로 `-HerdrSocket`을 지정하세요.

로그인은 60초 안에 한 번 교환하는 주소 프래그먼트로 시작합니다. 프래그먼트는 페이지가 지우고, 로그인 세션은 서버와 현재 탭의 출처별 세션 저장소에 보관됩니다. 기존 서비스 워커가 이 페이지를 제어하면 캐시를 지우고 로그인을 중단합니다. 이 경우 안내대로 새로고침하고 종료 후 다시 시작하세요.

설정의 정보 페이지에서 로그아웃한 뒤 시작한 PowerShell에서 `Ctrl+C`를 누르고 전용 브라우저 창을 닫으세요. 로그아웃 또는 8시간 뒤 세션이 만료되면 터미널과 이벤트 연결이 끊기고, 아직 보내지 않은 본문·Enter·키는 중단됩니다. 일회용 코드가 만료됐거나 소진됐으면 이 시작 절차를 다시 실행하세요.

전송이 중단됐다는 안내가 나오면 본문이 터미널에 남아 있을 수 있으니 다시 보내기 전에 터미널의 입력과 질문을 확인하세요.

## 회사 모드의 범위

- 루프백 HTTP만 열립니다. 플러그인 시작·상태·설치, 원격 PC, Portal, Tailscale, Push, 사용량 조회, 음성, 텔레메트리, 자동 업데이트는 차단됩니다.
- 파일 검색은 로컬 폴더를 순회합니다. Git diff, worktree 작업, OmO 질문·기록 및 GJC 탐색, 명령의 사용자·플러그인 검색은 차단됩니다. 보호된 기록 조회를 지원하지 않는 에이전트는 터미널 화면으로 확인하세요.
- OpenCode 작업 중 입력창 `+` 옆 작업 칩에서 자식 세션 작업 수와 할 일 목록을 확인할 수 있습니다. 로컬 SQLite 기록의 제목·상태·시간 및 todo만 읽기 전용으로 표시합니다.
- 머리글 오른쪽 보조 패널 버튼(Ctrl+Shift+Y)에서 미리보기와 하네스 파일 트리를 엽니다. 하네스는 선택한 pane의 저장소 안을 제한적으로 탐색하고 전역 설정과 알려진 비밀 파일명을 제외합니다. HTML은 격리된 정적 화면과 소스로 전환해 볼 수 있으며 스크립트와 외부 리소스는 차단됩니다. 8 MiB를 넘는 HTML은 화면 대신 소스로 표시합니다.
- 설정 → 채팅 → 파일 뷰어의 사이트 미리보기를 켜면 사이트 탭에 `http://127.0.0.1:포트`, `http://localhost:포트`, `http://[::1]:포트`의 개발 서버를 열 수 있습니다. 기본은 꺼짐이며 TW Chat 자체 포트는 제외됩니다. IPv6 리터럴은 브라우저 CSP 호환을 위해 같은 포트의 `localhost`로 연결됩니다. 사이트는 앱과 격리되며 새 탭 열기는 제공하지 않습니다. 사이트 자체의 통신은 회사 브라우저·방화벽 정책으로 제한하세요.
- 회사 파일의 경로나 작업 이름을 앱 주소에 적는 링크는 사용하지 않습니다. 단절 중 터미널 초안·보류 메시지·최근 폴더는 해당 탭에 저장되며, 로그인 준비와 로그아웃 시 이 출처의 기존 영구 저장소를 비웁니다. 시작 스크립트로 연 Ovis의 첨부는 회사 상태 폴더의 `attachments`에 저장됩니다.
- 오디오와 동영상은 해당 파일의 재생 주소를 세션이 끝날 때까지 사용합니다. 전용 창은 다운로드할 때마다 저장 위치를 묻습니다. PDF는 동기화되지 않는 승인 로컬 폴더에 저장하고 승인된 오프라인 뷰어에서 여세요. 브라우저 다운로드 평판 검사와 파일을 연 앱의 통신은 회사 정책에서 관리합니다.

## 회사 PC에서 확인할 항목

- PowerShell 실행 정책과 승인된 스크립트 서명을 확인하세요. 일반 사용자로 두 번 시작하고, 다른 일반 계정이 상태 폴더·토큰·브라우저 프로필을 읽을 수 없는지, 설치 폴더와 실행 파일을 수정할 수 없는지 확인하세요.
- 전용 Edge 정책에서 `SyncDisabled`, `TranslateEnabled`, `SpellcheckEnabled`, `MicrosoftEditorProofingEnabled`, `TextPredictionEnabled`, `PromptForDownloadLocation=true`, `DiagnosticData=0` 및 확장 정책을 확인하세요. Chrome은 `SyncDisabled`, `TranslateEnabled`, `SpellCheckServiceEnabled`, `PromptForDownloadLocation=true`, `MetricsReportingEnabled=false` 및 확장 정책을 확인하세요. 저장 위치를 묻지 않으면 회사 파일을 열기 전에 중단하세요. 회사에서 브라우저 자체 통신과 데이터 송신을 차단하는지도 확인하세요.
- 사내 npm 미러에 `bun.lock`의 버전과 무결성 값이 맞는지 확인하세요. herdr 자체의 `version_check`, `manifest_check`와 CLI의 송신 정책도 확인하세요.
- 가짜 데이터로 네이티브 파이프, 로컬 DB와 SQLite 보조 파일, NTFS 정션·UNC·ADS·매핑 드라이브·8.3 별칭·`\\?\` 형식, 두 번째 루프백 포트, HTML 화면·사이트 미리보기, Ctrl+Shift+Y와 Edge 자체 단축키 충돌, 로그아웃과 만료를 시험하세요. 동일한 사용자 권한으로 실행되는 프로세스와 파이프 상대 신뢰는 OS 계정·프로세스 격리 및 방화벽에서 관리하세요.
