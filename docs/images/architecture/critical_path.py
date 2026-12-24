"""Figure 1: the critical path, from the data sources to the browser, with the forecast and the language models."""
from archkit import LANG, group, label, node, wide
from infokit import Doc, header, rw

T_EN = dict(
    title="From collection to the screen", sub="Critical path", sub2="Jobs store values ahead of time, and a visit reads only what is stored",
    g_collect="Collection", g_store="Storage", g_deliver="Answer and delivery",
    g_forecast="Forecast", n_forecast="once an hour", g_words="Words", n_words="Amazon Bedrock, within daily limits",
    sources=("Data sources", ["EC2 API: Spot prices, placement scores, types", "AWS~Pricing: On-Demand prices", "Spot Advisor: interruption bands", "Hugging Face: models"]),
    jobs=("Collection jobs", "CronJobs on Amazon EKS", ["Prices every 10 min", "Scores twice an hour", "Interruption bands every 6 h", "Types and models once a day"]),
    stores=("DynamoDB and S3", ["Table: price and score history, 90 days", "Bucket: one file per job, a snapshot per Region, catalogs, forecasts"]),
    api=("API", "2 Pods on Amazon EKS", ["Snapshots in memory, read again every 60 s", "History and status from DynamoDB", "No call to EC2 or the GPU server during a~visit"]),
    alb=("Internal load balancer", "Private subnets", ["Passes on only what came through CloudFront"]),
    cf=("CloudFront", "HTTPS and VPC origin", ["Caches only static files", "API answers pass through"]),
    browser=("Browser", "React app, installable", ["Status, search, GPU, forecast, collection, architecture", "English and Korean"]),
    mbucket=("S3 for models", ["Chronos-3 files, copied once by CodeBuild"]),
    chronos=("Chronos-3 server", ["GPU node on Spot, On-Demand when Spot has~none", "Ends after the forecast"]),
    fjob=("Forecast job", ["Reads 90 days", "Next 7 days per series: P10, P50, P90"]),
    explain=("Claude Sonnet 5.5", "Explains a stored forecast", ["Asked by the forecast job and by a visitor", "Makes no forecast value"]),
    chat=("Claude Haiku 5.5", "Answers in the chat panel", ["Looks data up through 7 fixed tools", "At most 3 model calls per question"]),
    a_store="values", a_read="stored values", a_hist="history", a_fore="forecasts", a_series="series", a_quant="quantiles",
    clock="One hour of runs", unit="minute",
    lanes=[("Prices", "blue", [0, 10, 20, 30, 40, 50], None), ("Scores", "blue", [5, 35], None),
           ("GPU server", "orange", [20], "starts, loads the model, ends after the forecast"),
           ("Forecast", "orange", [25], "waits for the server, then stores the next 7 days")],
)
T_KO = dict(
    title="수집에서 화면까지의 핵심 경로", sub="Critical path", sub2="작업이 값을 미리 저장하고 방문자의 요청은 저장된 값만 읽음",
    g_collect="수집", g_store="저장", g_deliver="응답과 전달",
    g_forecast="예측", n_forecast="매시간 한 번", g_words="설명과 대화", n_words="Amazon Bedrock, 하루 한도 안에서 호출",
    sources=("데이터 원본", ["EC2 API: Spot 가격, placement score, 타입", "AWS~Pricing: 온디맨드 가격", "Spot Advisor: 중단 빈도 구간", "Hugging Face: 모델 정보"]),
    jobs=("수집 작업", "Amazon EKS의 CronJob", ["가격: 10분 간격", "score: 한 시간에 두 번", "중단 빈도: 6시간 간격", "타입과 모델: 하루 한 번"]),
    stores=("DynamoDB와 S3", ["테이블: 가격과 score 이력 90일", "버킷: 작업별 파일, 리전별 요약본, 카탈로그, 예측"]),
    api=("API", "Amazon EKS의 Pod 2개", ["요약본을 메모리에 두고 60초마다 다시 읽음", "이력과 상태는 DynamoDB에서 조회", "방문 중 EC2와 GPU 서버 호출 없음"]),
    alb=("내부 로드 밸런서", "프라이빗 서브넷", ["CloudFront를 거친 요청만 전달"]),
    cf=("CloudFront", "HTTPS와 VPC origin", ["정적 파일만 캐시", "API 응답은 그대로 통과"]),
    browser=("브라우저", "설치 가능한 React 앱", ["현황, 검색, GPU, 예측, 수집, 구조 화면", "한국어와 영어"]),
    mbucket=("모델용 S3", ["CodeBuild가 한 번 복사한 Chronos-3 파일"]),
    chronos=("Chronos-3 서버", ["Spot GPU 노드, Spot이 없으면 온디맨드", "예측이 끝나면 종료"]),
    fjob=("예측 작업", ["90일 이력 조회", "시계열별 향후 7일: P10, P50, P90"]),
    explain=("Claude Sonnet 5.5", "저장된 예측의 설명", ["예측 작업과 방문자가 요청", "예측 숫자는 만들지 않음"]),
    chat=("Claude Haiku 5.5", "챗봇 패널의 답변", ["정해진 도구 7개로 데이터 조회", "질문당 모델 호출 최대 3회"]),
    a_store="값", a_read="저장된 값", a_hist="이력", a_fore="예측", a_series="시계열", a_quant="분위수",
    clock="한 시간의 실행 시각", unit="분",
    lanes=[("가격", "blue", [0, 10, 20, 30, 40, 50], None), ("Score", "blue", [5, 35], None),
           ("GPU 서버", "orange", [20], "시작, 모델 적재, 예측 후 종료"),
           ("예측", "orange", [25], "서버 준비를 기다린 뒤 향후 7일 저장")],
)
T = T_EN if LANG == "en" else T_KO
EKS = "service/Amazon-Elastic-Kubernetes-Service"
W = 196


def landscape(theme):
    d = Doc(1920, 1080, theme)
    d.rect(0, 0, 1920, 1080, fill="bg")
    header(d, 48, 72, T["title"], T["sub"], T["sub2"])

    # row 1: the path of a value, left to right
    y1, h1 = 136, 412
    group(d, 48, y1, 476, h1, T["g_collect"], color="blue")
    group(d, 610, y1, 228, h1, T["g_store"], color="yellow")
    group(d, 924, y1, 948, h1, T["g_deliver"], color="green")
    ny, nh = y1 + 44, h1 - 60
    mid = ny + 130
    node(d, 64, ny, W, nh, ["service/Amazon-EC2", "pictogram/data-sources"], *T["sources"])
    node(d, 312, ny, W, nh, [EKS], T["jobs"][0], T["jobs"][2], T["jobs"][1])
    node(d, 626, ny, W, nh, ["service/Amazon-DynamoDB", "service/Amazon-Simple-Storage-Service"], *T["stores"])
    node(d, 940, ny, W, nh, [EKS], T["api"][0], T["api"][2], T["api"][1])
    node(d, 1180, ny, W, nh, ["service/Elastic-Load-Balancing"], T["alb"][0], T["alb"][2], T["alb"][1])
    node(d, 1420, ny, W, nh, ["service/Amazon-CloudFront"], T["cf"][0], T["cf"][2], T["cf"][1])
    node(d, 1660, ny, W, nh, ["pictogram/user-desktop"], T["browser"][0], T["browser"][2], T["browser"][1])
    for a, b in ((260, 312), (508, 626), (822, 940), (1136, 1180), (1376, 1420), (1616, 1660)):
        d.arrow([(a + 5, mid), (b - 5, mid)])
    label(d, 567, mid - 12, T["a_store"])
    label(d, 881, mid - 12, T["a_read"], size=12)

    # row 2: the forecast and the language models
    y2, h2 = 612, 250
    group(d, 48, y2, 790, h2, T["g_forecast"], T["n_forecast"], color="orange")
    group(d, 924, y2, 948, h2, T["g_words"], T["n_words"], color="purple", shift=100)
    my, mh = y2 + 44, h2 - 60
    m2 = my + 95
    node(d, 64, my, W, mh, ["service/Amazon-Simple-Storage-Service"], *T["mbucket"])
    node(d, 312, my, W + 30, mh, ["resource/Amazon-EC2_Spot-Instance"], *T["chronos"])
    node(d, 626, my, W, mh, [EKS], *T["fjob"])
    wide(d, 940, my, 446, mh, "service/Amazon-Bedrock", T["explain"][0], T["explain"][2], T["explain"][1])
    wide(d, 1410, my, 446, mh, "service/Amazon-Bedrock", T["chat"][0], T["chat"][2], T["chat"][1])
    d.arrow([(265, m2), (307, m2)])
    d.arrow([(621, m2 - 18), (543, m2 - 18)])
    d.arrow([(543, m2 + 18), (621, m2 + 18)])
    label(d, 582, m2 - 28, T["a_series"], size=12)
    label(d, 582, m2 + 38, T["a_quant"], size=12)
    d.arrow([(827, m2), (935, m2)])

    # between the rows
    top, bottom = ny + nh, my
    d.arrow([(690, top + 5), (690, bottom - 5)])
    d.arrow([(758, bottom - 5), (758, top + 5)])
    label(d, 680, 586, T["a_hist"], anchor="end")
    label(d, 768, 586, T["a_fore"], anchor="start")
    d.arrow([(1010, top + 5), (1010, bottom - 5)])
    d.arrow([(1070, top + 5), (1070, 580), (1633, 580), (1633, bottom - 5)])

    # the clock
    cx, cy, cw, ch = 48, 884, 1824, 164
    box = (cx, cy, cw, ch)
    d.rect(cx, cy, cw, ch, rx=14, fill="card", stroke="cardline", sw=1.2)
    d.text(cx + 16, cy + 28, T["clock"], 17, 700, "text", box=box)
    x0, x1 = 330, 1816
    at = lambda m: x0 + (x1 - x0) * m / 60
    for m in range(0, 61, 10):
        d.line(at(m), cy + 38, at(m), cy + ch - 14, "line2", 1)
        d.text(at(m), cy + 28, str(m), 13, 700, "muted", "middle", box=box)
    d.text(x0 - 24, cy + 28, T["unit"], 13, 400, "muted", "end", box=box)
    for i, (name, color, marks, note) in enumerate(T["lanes"]):
        ly = cy + 58 + i * 26
        d.text(cx + 16, ly + 5, name, 14, 700, "text2", box=box)
        d.line(x0, ly, x1, ly, "line2", 1)
        for m in marks:
            d.circle(at(m), ly, 6.5, fill=color + "F", stroke="card", sw=2)
        if note:
            nx = at(marks[0]) + 16
            d.rect(nx - 4, ly - 11, rw(note, 13, 400) + 8, 22, fill="card")
            d.text(nx, ly + 5, note, 13, 400, "text2", box=box)
    return d.svg()
