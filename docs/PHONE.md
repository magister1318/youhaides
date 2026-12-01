# 휴대폰 연결

## PC와 연결하기

1. PC에서 유하네스를 실행한 뒤 **설정 → 휴대폰**을 엽니다.
2. GitHub CLI에 로그인해 두었다면 **저장소 확인**을 누릅니다. 유하네스가 내 계정의 비공개 `youhaness-signal` 저장소를 확인하거나 새로 만듭니다. CLI를 쓰지 않는다면 **GitHub에서 만들기**를 눌러 비공개 저장소를 만든 다음 **만들었어요**를 누릅니다.
3. **로그인 코드 받기**를 눌러 코드를 복사합니다. **GitHub 로그인 열기**를 눌러 코드를 입력하고, 저장소를 만든 계정으로 로그인합니다.
4. **GitHub 앱 설치 열기**를 누릅니다. 저장소를 지정하는 옵션을 고른 뒤 **youhaness-signal만** 선택합니다. PC에서 **설치 확인**을 누릅니다.
5. **QR 표시**를 누릅니다. 휴대폰 카메라로 스캔하거나, 연결 링크를 복사해 휴대폰의 유하네스 앱에 붙여넣습니다. QR과 연결 링크는 로그인 자격 증명을 담고 있으니 본인 기기에서만 사용하세요.

휴대폰에서 [유하네스 웹 앱](https://magister1318.github.io/youhaides/)을 엽니다. Android는 Chrome의 **⋮ → 홈 화면에 추가** 또는 **앱 설치**를 선택하세요. iPhone은 Safari의 **공유 → 홈 화면에 추가**를 선택합니다. iPhone의 홈 화면 앱은 Safari 탭과 연결 정보가 별도로 저장될 수 있습니다. 홈 화면에서 앱을 먼저 열고 앱 안의 **QR 스캔**으로 연결하면 됩니다.

PC가 절전 상태이거나 유하네스를 종료하면 휴대폰에서 작업할 수 없습니다. 작업 스레드가 진행 중일 때 바로 지시하려면 휴대폰에서 **지금 보내기**를 누릅니다. 통신 환경에 따라 느린 연결로 바뀔 수 있습니다. 이때도 지시·승인·결정을 보낼 수 있고, 512 KiB를 넘는 파일은 직접 연결이 되면 받을 수 있습니다.

휴대폰에서 연결이 되면 알림을 허용할 수 있습니다. iPhone은 홈 화면에 추가한 앱에서 알림을 켤 수 있습니다. **설정 → 휴대폰**에서 기기 이름, 알림 수신 여부와 잠금 화면 내용 표시를 바꿀 수 있습니다. 기기를 분실했다면 PC에서 해당 기기의 **연결 해제**를 누릅니다. GitHub 계정에서 앱 권한을 취소하면 해당 앱의 자격 증명도 무효화됩니다.

## 연결 테스트

휴대폰 상단의 휴대폰 버튼을 열고 **연결 테스트 실행**을 누릅니다. PC의 **설정 → 휴대폰 → 연결 테스트 결과**에서 시각, 후보 유형, 걸린 시간, 브라우저가 제공한 네트워크 종류를 확인하세요. LTE에서 시험할 때는 휴대폰 Wi-Fi를 끄고 테스트합니다. 이 기록은 PC에 저장됩니다.

## 배포 담당자 설정

1. GitHub App을 등록하고(앱 설치에는 private key가 하나 있어야 하지만 유하네스는 그 키를 쓰지 않습니다) 다른 사용자가 각자 자신의 계정에 설치할 수 있도록 설정합니다. 홈페이지는 유하네스 PWA 주소로 지정합니다.
2. **Repository permissions**에서 **Contents**를 **Read and write**, **Metadata**를 **Read-only**로 설정합니다. 계정 권한, 웹훅, 콜백 URL은 필요 없습니다.
3. **Device flow**를 켜고 **User-to-server token expiration**은 끕니다. 기기 코드 로그인에는 클라이언트 시크릿이 필요 없습니다.
4. 공식 유하네스 앱(Client ID `Iv23ctp4NkntHbKUWMjY`, 주소 https://github.com/apps/youhaness)은 데스크톱 빌드에 기본값으로 들어 있습니다. 다른 앱을 쓰려면 빌드 환경에 공개 값인 `YOUHANESS_GITHUB_APP_CLIENT_ID`와 `YOUHANESS_GITHUB_APP_SLUG`를 설정합니다. 백업에 쓰는 `YOUHANESS_GITHUB_CLIENT_ID`는 별도입니다. 앱의 설치 범위를 `youhaness-signal` 한 곳으로 유지하세요. 이미 발급한 사용자 토큰의 접근 범위도 설치 범위 변경에 영향을 받습니다.
5. 저장소의 **Settings → Pages → Source**를 **GitHub Actions**로 설정합니다. `v*` 태그를 올리거나 **Phone PWA** 워크플로를 수동 실행하면 배포됩니다. 다른 URL을 쓰려면 데스크톱의 빌드 또는 실행 환경과 Pages 워크플로의 저장소 변수에 같은 `YOUHANESS_PWA_URL`을 설정합니다.

`github-pages` 환경이 배포 범위를 제한한다면 `v*` 태그와 수동 배포에 사용할 브랜치를 허용하세요. [GitHub 배포 환경 설정](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)

만료되는 토큰을 발급받은 경우 PC가 기기 로그인용 갱신 토큰으로 교체합니다. GitHub는 갱신과 동시에 이전 토큰을 무효화하므로, 새 토큰은 이미 연결된 직접 채널로 전달합니다. 그때 직접 연결되어 있지 않은 휴대폰은 PC에서 새 QR로 연결해야 합니다. [GitHub 토큰 갱신 문서](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens)
