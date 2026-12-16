# 회사 AI용 Ovis 안내서

## 시작 전 조건

**Ovis는 시작 스크립트가 여는 전용 창에서만 열고, 이 창에서 다른 사이트를 열지 않는다.** 회사가 승인한 Windows 네이티브 herdr 0.9.4-offline, Bun, Git, 브라우저를 사용한다. 일반 사용자 PowerShell에서 실행한다. 사용자 전용 로컬 디스크를 사용하고 회사의 브라우저·외부 통신 차단 정책을 먼저 확인한다.

Ovis는 로컬 herdr의 터미널과 작업공간을 브라우저에 표시한다.

OpenCode+사내 LLM에서 Ovis는 OpenCode 화면·기록만 로컬에서 읽고 LLM과 직접 통신하지 않는다. 모델 연결은 OpenCode 설정 몫이다.

가짜 OpenCode 대화에서 로컬 herdr의 `agent.get` 조회(`target=<pane-id>`)에서 `agent_session`이 `agent=opencode`, `source=herdr:opencode`, `kind=id`인지 확인한다.

## 설치와 업데이트

[사람용 설치 절차](COMPANY-MODE.ko.md#설치와-업데이트)의 승인된 스크립트 묶음, Git·npm 미러, 전체 커밋 해시로 `company-install.ps1`을 한 번 실행한다. 업데이트도 새 폴더와 새 승인 해시로 진행한다. `Company build ready`를 확인한다. 설치가 실패하면 잠금 버전과 미러 설정을 담당자에게 확인한다. 회사의 브라우저·외부 송신 차단과 승인 미러를 확인하기 전에는 설치하거나 회사 데이터를 열지 않는다.

clone이 인증서 오류로 실패하면 회사 담당자에게 시스템 Git의 `http.sslBackend`, `http.sslCAInfo`, `http.sslCAPath` 설정 확인을 요청한다.

## 시작과 종료

```powershell
& (Join-Path $Target 'scripts\company-start.ps1') -Revision $Revision
```

`Ovis company mode listening on`과 전용 브라우저 창을 확인한다. 포트 충돌은 점유 원인을 먼저 확인한다. 소켓 오류는 승인된 herdr 0.9.4-offline 인스턴스와 시작 스크립트의 `-HerdrSocket`을 확인한다. OpenCode 기록이 비어 있으면 `opencode debug paths`의 로컬 DB와 `OPENCODE_DB` 설정, herdr 연동을 확인한다. 기존 서비스 워커로 로그인이 중단되면 안내대로 새로고침하고 Ovis를 다시 시작한다.

설정의 정보 페이지에서 로그아웃한 뒤 시작한 PowerShell에서 `Ctrl+C`를 누르고 전용 창을 닫는다. 로그아웃 또는 세션 만료 시 아직 보내지 않은 터미널 입력은 중단되고, 재생 주소도 만료된다. 로그인 코드가 만료되면 다시 시작한다. 장기 토큰의 재발급이 필요하면 종료 후 보안 담당자에게 승인된 회사 상태 폴더와 ACL을 확인받고 재발급을 요청한다.

전송 중단 안내가 나오면 본문이 터미널에 남아 있을 수 있으므로 다시 보내기 전에 터미널의 입력과 질문을 확인한다.

단절 중 터미널 초안·보류 메시지·최근 폴더는 현재 탭에 저장된다. OmO 질문과 기록 탐색은 차단된다.

## 금지 사항

- 설치 폴더 파일을 수정·추가하지 말 것. 문제가 있으면 사용자에게 보고한다.
- 설치 폴더에서 `bun test`, `bun run check`, `bun run dev`, `bun run server`를 실행하지 않는다.
- `HERDR_WEB_LOCAL_ONLY`를 끄거나 루프백 외 주소에 바인딩하지 않는다. 포트 포워딩, 원격 PC, Tailscale, Portal, Push를 켜지 않는다.
- 회사 시작 스크립트 외의 방법으로 실행하지 않는다. `install.ps1`, `install.sh`, `scripts/plugin.ts`, `herdr plugin install`, `bun run start`와 원본의 설치·업데이트 절차를 사용하지 않는다.
- 토큰 파일과 미러 인증 정보를 읽거나 출력·공유하지 않는다. 회사 데이터, 코드, 첨부와 개인 정보를 커밋·업로드하지 않는다. 원본 upstream을 가져오지 않는다.
- 실행 정책·방화벽·프록시·브라우저 정책·ACL을 완화하지 않는다. 브라우저 번역, 클라우드 교정, 내장 AI를 사용하지 않는다.

## 회사 PC에서 확인할 항목

PowerShell 실행 정책과 승인 서명, 일반 사용자 상태 ACL과 재시작, 전용 Edge의 동기화·번역·맞춤법·확장 정책, OpenCode 연동과 사내 npm 미러의 잠금 버전을 확인한다. Edge와 Chrome에서 다운로드할 때마다 저장 위치를 묻는지, Edge의 `DiagnosticData=0` 또는 Chrome의 `MetricsReportingEnabled=false` 정책이 적용됐는지 확인한다. PDF는 동기화되지 않는 승인 로컬 폴더에 받아 오프라인 뷰어에서 연다.
