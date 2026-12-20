# Spot Monitor

4개 리전(버지니아 북부, 오레곤, 도쿄, 서울)의 EC2 Spot 가격, 할인율, placement score, 중단 빈도 구간을 한 화면에서 비교하는 웹앱이다. 수집 CronJob과 API Pod가 EKS에서 동작하고 CloudFront와 VPC origin을 거쳐 접속한다.

- 설계: [docs/superpowers/specs/2026-12-19-spot-monitor-design.md](docs/superpowers/specs/2026-12-19-spot-monitor-design.md)
- 구현 계획: [docs/superpowers/plans/](docs/superpowers/plans/)

## 개발

```bash
npm install
npm run check    # 타입 검사, 테스트, 식별자 검사
```
