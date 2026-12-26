"""Figure 2: the full architecture, one area per layer, with the names docs/architecture.md uses."""
from archkit import LANG, group, label, node, tied, wide
from infokit import Doc, dot_list, header, para

T_EN = dict(
    title="Spot Monitor by layer", sub="Full architecture", sub2="The Pods and the stores are in the Seoul Region, and the data covers four Regions",
    presentation="Presentation Layer", query="Query Layer", ingestion="Ingestion Layer", processing="Processing Layer",
    ai="AI/ML Layer", storage="Storage Layer", security="Security Layer", watch="Observability Layer",
    p=[("Browser", "packages/web", ["React, installable, two languages, light and dark"]),
       ("CloudFront", "infra/edge.yaml", ["HTTPS 443, caches only static files"]),
       ("Internal ALB", "infra/k8s/ingress.yaml", ["HTTP 80 from the VPC origin, Pods as targets"])],
    q=[("Chat loop", "packages/api/src/chat", ["7 fixed tools, server-sent events"]),
       ("Cached objects", "packages/api/src/data", ["Snapshots and catalogs, read again every 60 s"]),
       ("API", "packages/api/src/routes", ["Fastify on Node.js 24, 2 arm64 Pods, port 8080"])],
    ing=("Collection jobs", "packages/collector", ["prices, scores, advisor, catalog, models", "Reads four Regions from Seoul", "Each job writes only its own file"]),
    pro=("Forecast job", "packages/forecast", ["90 days of hourly values in", "168 hours out: P10, P50, P90", "Measures its error against simple forecasts"]),
    chronos=("Chronos-3", "serving/chronos", ["GPU server for each hourly run"]),
    bedrock=("Amazon Bedrock", "Claude models", ["Sonnet 5.6 explains", "Haiku 5.5 chats"]),
    s=[("DynamoDB", "Table", ["Price and score changes, one item per series and day, 90~days"]),
       ("S3, data", "Bucket", ["Files of each job, snapshots, catalogs, forecasts as gzip~JSON"]),
       ("S3, models", "Bucket", ["Chronos-3 files that CodeBuild copied from Hugging Face"]),
       ("Amazon ECR", "Two repositories", ["The app image and the image of the GPU server"])],
    sec=[("service/AWS-Identity-and-Access-Management", "Pod Identity", "One role each for the API, the jobs and the GPU server"),
         ("service/AWS-Secrets-Manager", "Secrets Manager", "The key that signs cookies, and the secret between CloudFront and the ALB"),
         ("service/Amazon-Cognito", "Amazon Cognito", "The sign-in when the site is not public"),
         ("pictogram/firewall", "NetworkPolicy", "Only the forecast job reaches the GPU server"),
         ("pictogram/filter", "Request checks", "Content security policy, own-origin POST requests, limits per visitor, address and day")],
    obs=[("service/Amazon-CloudWatch", "Amazon CloudWatch", "Counts the success line of each job, 12 alarms on silence"),
         ("service/Amazon-Simple-Notification-Service", "Amazon SNS", "Topic of the alarms"),
         ("pictogram/dashboard-desktop", "Collection screen", "Last success and errors of each job and Region")],
    a_reads="reads", a_writes="writes", a_history="history", a_forecasts="forecasts", a_words="questions",
)
T_KO = dict(
    title="계층별 전체 구조", sub="Full architecture", sub2="Pod와 저장소는 서울 리전에서 동작하고 데이터는 4개 리전이 대상",
    presentation="프레젠테이션 계층", query="조회 계층", ingestion="수집 계층", processing="처리 계층",
    ai="AI/ML 계층", storage="저장 계층", security="보안 계층", watch="관측 계층",
    p=[("브라우저", "packages/web", ["React, 설치 가능, 2개 언어, 라이트와 다크"]),
       ("CloudFront", "infra/edge.yaml", ["HTTPS 443, 정적 파일만 캐시"]),
       ("내부 ALB", "infra/k8s/ingress.yaml", ["VPC origin에서 HTTP 80 수신, Pod가 대상"])],
    q=[("챗봇 처리", "packages/api/src/chat", ["정해진 도구 7개, server-sent events 응답"]),
       ("캐시한 객체", "packages/api/src/data", ["요약본과 카탈로그, 60초마다 다시 읽음"]),
       ("API", "packages/api/src/routes", ["Node.js 24의 Fastify, arm64 Pod 2개, 포트 8080"])],
    ing=("수집 작업", "packages/collector", ["prices, scores, advisor, catalog, models", "서울에서 4개 리전 조회", "작업마다 자기 파일만 기록"]),
    pro=("예측 작업", "packages/forecast", ["입력: 시간 단위 값 90일", "출력: 168시간의 P10, P50, P90", "단순 예측과 오차 비교"]),
    chronos=("Chronos-3", "serving/chronos", ["매시간 실행하는 GPU 서버"]),
    bedrock=("Amazon Bedrock", "Claude 모델", ["Sonnet 5.6: 설명", "Haiku 5.5: 챗봇"]),
    s=[("DynamoDB", "테이블", ["가격과 score 변경 시점, 시계열과 날짜별 항목, 90일 보관"]),
       ("데이터용 S3", "버킷", ["작업별 파일, 요약본, 카탈로그, 예측을 gzip JSON으로 저장"]),
       ("모델용 S3", "버킷", ["CodeBuild가 Hugging Face에서 복사한 Chronos-3 파일"]),
       ("Amazon ECR", "저장소 2개", ["앱 이미지와 GPU 서버 이미지"])],
    sec=[("service/AWS-Identity-and-Access-Management", "Pod Identity", "API, 작업, GPU 서버에 각각 다른 역할"),
         ("service/AWS-Secrets-Manager", "Secrets Manager", "쿠키 서명 키, CloudFront와 ALB 사이의 비밀값"),
         ("service/Amazon-Cognito", "Amazon Cognito", "사이트를 공개하지 않을 때 쓰는 로그인"),
         ("pictogram/firewall", "NetworkPolicy", "예측 작업만 GPU 서버에 접속"),
         ("pictogram/filter", "요청 검사", "Content security policy, 같은 출처의 POST 요청, 방문자와 주소와 하루 단위 한도")],
    obs=[("service/Amazon-CloudWatch", "Amazon CloudWatch", "작업별 성공 로그 집계, 성공이 없을 때 알리는 경보 12개"),
         ("service/Amazon-Simple-Notification-Service", "Amazon SNS", "경보를 받는 토픽"),
         ("pictogram/dashboard-desktop", "수집 화면", "작업과 리전별 마지막 성공 시각과 오류")],
    a_reads="조회", a_writes="기록", a_history="이력", a_forecasts="예측", a_words="질문",
)
T = T_EN if LANG == "en" else T_KO
EKS = "service/Amazon-Elastic-Kubernetes-Service"
S3 = "service/Amazon-Simple-Storage-Service"
X, W = 48, 1348


def row(d, y, h, cards, icons, gap):
    """Cards of equal width across an area. Returns the left edge and width of each."""
    w = (W - 32 - gap * (len(cards) - 1)) / len(cards)
    out = []
    for i, ((name, role, facts), icon) in enumerate(zip(cards, icons)):
        x = X + 16 + i * (w + gap)
        wide(d, x, y, w, h, icon, name, facts, role)
        out.append((x, w))
    return out


def side(d, x, y, w, h, title, color, items, step):
    group(d, x, y, w, h, title, color=color)
    box = (x, y, w, h)
    for i, (icon, name, text) in enumerate(items):
        iy = y + 52 + i * step
        d.icon(icon, x + 18, iy, 44)
        d.text(x + 78, iy + 16, name, 16, 700, "text", box=box)
        para(d, x + 78, iy + 38, w - 96, tied(text), 14, 19, 400, "text2", box=box)


def landscape(theme):
    d = Doc(1920, 1080, theme)
    d.rect(0, 0, 1920, 1080, fill="bg")
    header(d, 48, 72, T["title"], T["sub"], T["sub2"])

    group(d, X, 136, W, 172, T["presentation"], color="green")
    p = row(d, 178, 114, T["p"], ["pictogram/user-desktop", "service/Amazon-CloudFront", "service/Elastic-Load-Balancing"], 48)
    for (a, w), (b, _) in zip(p, p[1:]):
        d.arrow([(a + w + 5, 235), (b - 5, 235)])

    group(d, X, 352, W, 172, T["query"], color="green")
    q = row(d, 394, 114, T["q"], ["pictogram/chat", "pictogram/save-disk", EKS], 48)
    d.arrow([(q[2][0] - 5, 451), (q[1][0] + q[1][1] + 5, 451)])
    d.arrow([(q[0][0] + q[0][1] + 5, 451), (q[1][0] - 5, 451)])

    y3, h3 = 568, 236
    group(d, X, y3, 380, h3, T["ingestion"], color="blue")
    wide(d, X + 16, y3 + 42, 348, h3 - 58, EKS, T["ing"][0], T["ing"][2], T["ing"][1])
    group(d, 472, y3, 380, h3, T["processing"], color="orange")
    wide(d, 488, y3 + 42, 348, h3 - 58, EKS, T["pro"][0], T["pro"][2], T["pro"][1])
    group(d, 912, y3, 484, h3, T["ai"], color="purple")
    node(d, 928, y3 + 42, 218, h3 - 58, ["resource/Amazon-EC2_Spot-Instance"], T["chronos"][0], T["chronos"][2], T["chronos"][1])
    node(d, 1162, y3 + 42, 218, h3 - 58, ["service/Amazon-Bedrock"], T["bedrock"][0], T["bedrock"][2], T["bedrock"][1])

    group(d, X, 848, W, 196, T["storage"], color="yellow")
    s = row(d, 890, 138, T["s"], ["service/Amazon-DynamoDB", S3, S3, "service/Amazon-Elastic-Container-Registry"], 16)

    # between the layers
    alb = p[2][0] + p[2][1] / 2
    d.arrow([(alb, 313), (alb, 347)])
    d.arrow([(450, 529), (450, 843)])
    label(d, 440, 552, T["a_reads"], anchor="end")
    d.arrow([(1271, 529), (1271, 563)])
    label(d, 1283, 552, T["a_words"], anchor="start")
    d.arrow([(238, 809), (238, 843)])
    label(d, 250, 831, T["a_writes"], anchor="start")
    d.arrow([(620, 843), (620, 809)])
    label(d, 610, 831, T["a_history"], anchor="end")
    d.arrow([(700, 809), (700, 843)])
    label(d, 712, 831, T["a_forecasts"], anchor="start")
    d.arrow([(857, 668), (907, 668)])
    d.arrow([(907, 712), (857, 712)])
    mx = s[2][0] + s[2][1] / 2 + 100
    d.arrow([(mx, 843), (mx, 809)])

    side(d, 1420, 136, 452, 560, T["security"], "pink", T["sec"], 100)
    side(d, 1420, 716, 452, 328, T["watch"], "muted", T["obs"], 90)
    return d.svg()
