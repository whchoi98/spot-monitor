# Changelog

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- Write the explanations of forecasts with Claude Sonnet 5.6 in place of Claude Sonnet 5.5

## [1.0.0] - 2026-12-25

### Added
- Add a dashboard that compares Spot prices, savings, placement scores and interruption bands in four Regions
- Add a condition search with an estimate of the chance that an instance runs without an interruption
- Add a GPU and model screen that lists the GPU types an open-weight model fits on
- Add price and score history charts for up to 90 days
- Add forecasts of price and placement score for the next 7 days with Chronos-3, compared with simple forecasts
- Add explanations of forecasts by Claude, within limits per day and visitor
- Add a chat that answers questions from the collected data and links to the matching screen
- Add a collection status screen with the last success and error of each job
- Add an architecture screen that explains the structure, the flows and the forecast model
- Add a count of current and total visitors
- Add Korean and English texts, light and dark themes, and installation as a PWA
- Add alarms for jobs that stay silent, and point-in-time recovery and deletion protection for the table

### Changed
- Open the site without a sign-in
- Ask for the placement scores of four Regions in one request
- Limit chat questions and explanations by address and day as well
- Run the forecast server on Spot capacity, and only while there is something to forecast

### Fixed
- Keep the status table inside the window, and keep the screens still while data arrives
- Let a chat search carry its Region

[Unreleased]: https://github.com/whchoi98/spot-monitor/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/whchoi98/spot-monitor/releases/tag/v1.0.0

---

<a id="korean"></a>

# 한국어

이 프로젝트의 모든 주요 변경 사항은 이 파일에 기록됩니다.
이 문서는 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)를 기반으로 하며,
[Semantic Versioning](https://semver.org/spec/v2.0.0.html)을 따릅니다.

## [Unreleased]

### Changed
- 예측 설명을 작성하는 모델을 Claude Sonnet 5.5에서 Claude Sonnet 5.6으로 변경

## [1.0.0] - 2026-12-25

### Added
- 4개 리전의 Spot 가격, 할인율, placement score, 중단 빈도 구간을 비교하는 대시보드 추가
- 인스턴스가 중단 없이 유지될 확률을 추정하는 조건 검색 추가
- 오픈웨이트 모델이 들어가는 GPU 타입을 표시하는 GPU와 모델 화면 추가
- 최대 90일의 가격과 score 이력 그래프 추가
- Chronos-3로 향후 7일의 가격과 placement score를 예측하고 단순 예측과 비교하는 기능 추가
- 하루와 방문자 단위 한도 안에서 Claude가 작성하는 예측 설명 추가
- 수집한 데이터로 질문에 답하고 해당 화면으로 연결하는 챗봇 추가
- 작업별 마지막 성공 시각과 오류를 표시하는 수집 상태 화면 추가
- 구조, 동작 흐름, 예측 모델을 설명하는 구조 화면 추가
- 현재 접속자와 누적 방문자 수 표시 추가
- 한국어와 영어 문구, 라이트와 다크 테마, PWA 설치 지원 추가
- 성공 기록이 없는 작업의 경보, 테이블의 시점 복구와 삭제 방지 추가

### Changed
- 로그인 없이 사이트에 접속하도록 변경
- 4개 리전의 placement score를 요청 한 번으로 조회하도록 변경
- 챗봇 질문과 예측 설명에 주소별 하루 한도 추가 적용
- 예측 서버를 Spot 용량에서 예측하는 동안에만 실행하도록 변경

### Fixed
- 현황 표가 창을 벗어나는 문제와 데이터가 도착할 때 화면이 움직이는 문제 수정
- 챗봇 검색에 리전 조건이 전달되지 않는 문제 수정

[Unreleased]: https://github.com/whchoi98/spot-monitor/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/whchoi98/spot-monitor/releases/tag/v1.0.0
