# Lab 1: Quality Attributes (سكشن 3)

في اللاب ده هتقيس بإيدك الحاجات اللي اتشرحت في سكشن 3:
**Performance** و **Scalability** و **Availability** و **Fault Tolerance** و **SLA/SLO/SLI**.

## 🖥️ الـ Dashboard (أسهل طريقة)

```powershell
docker compose up -d --build --wait
```

وبعدين افتح **http://localhost:8090**

من الـ dashboard تقدر:
- تختار **سيناريو** من الـ 10 (كل سيناريو فيه شرح بالعربي للي هتعمله والمفروض تشوفه)، وتضغط **Set up & start load**
- تتحكم في الـ **load** (rate و work per request) وتشوف الـ **capacity** المتوقع والـ utilization
- تعمل **Kill / Stop / Pause / Crash** لأي instance، أو **Stop** للـ LB نفسه
- تضيف وتشيل instances (**scaling**) والـ load شغال
- تشغّل وتقفل الـ **retries** والـ **load shedding** والـ **service discovery**
- تشوف **live charts** للـ throughput والـ latency (p50/p95/p99) وتوزيع الطلبات والـ queue، وعليها خطوط بتعلّم كل حدث (kill، scale...)
- تشوف الـ **SLOs** بـ PASS/FAIL والـ **error budget** بيتصرف قد إيه

| # | السيناريو | الدرس |
|---|---|---|
| 1 | Baseline | الـ latency الطبيعي من غير ضغط |
| 2 | Overload | الـ queue والـ latency بينفجروا لما الـ load يعدّي الـ capacity |
| 3 | Scale out live | الـ horizontal scaling بيحل الـ overload في ثواني |
| 4 | Kill (retries ON) | fault tolerance: صفر errors بس p99 بيزيد |
| 5 | Kill (retries OFF) | الـ redundancy لوحدها مش كفاية |
| 6 | Gray failure (Pause) | العطل البطيء أخطر من الواضح |
| 7 | Self-healing (Crash) | الـ restart policy |
| 8 | LB = SPOF | single point of failure و thundering herd |
| 9 | Service discovery | إزالة الـ instances الميتة أوتوماتيك |
| 10 | Cascading failure | من غير load shedding الـ scale-out ممكن يوقّع السيستم كله |

> الـ dashboard بيوصل لـ Docker socket عشان يقدر يتحكم في الـ containers. ده كويس للاب على جهازك بس.
> لو عدّلت حاجة في `control/` أو `app/`، أعد البناء بـ `docker compose up -d --build`.

الأقسام اللي جاية بتعمل نفس التجارب من الـ terminal بـ k6، لو حبيت تشوف الأرقام كتقرير.

---

## السيستم اللي هنشغله

```
   Dashboard :8090 / k6 (load generator)
              │
              ▼
     ┌─────────────────┐
     │  Nginx (lb)     │  :8080   ← Load Balancer (round robin + retries)
     └────────┬────────┘
       ┌──────┼──────┐
       ▼      ▼      ▼
     app-1  app-2  app-3          ← Node.js، كل request بياخد 20ms CPU
```

**ليه الأرقام سهلة تتفهم؟** كل request بياخد `WORK_MS=20` ms من الـ CPU، و Node بيشتغل على thread واحد.
يعني الـ instance الواحد يقدر يخدم بالظبط حوالي **1000 / 20 = 50 req/s**. ده الـ capacity بتاعه.

| الملف | وظيفته |
|---|---|
| `app/server.js` | الـ service. فيه endpoints: `/` (شغل CPU) و `/slow?ms=` و `/crash` و `/health` |
| `nginx/nginx.conf` | الـ LB. المسار `/` فيه retries، و `/noretry/` من غير retries |
| `control/` | الـ dashboard: بيكلم Docker API، وفيه load generator و live charts |
| `k6/load.js` | الـ load test، وبيطبع تقرير فيه الـ SLOs |
| `scripts/*.ps1` | اختصارات: `load` و `scale` و `chaos` و `who` |

---

## 0. التشغيل

```powershell
cd lab1-quality-attributes
```

```powershell
docker compose up -d --build --wait
```

لو PowerShell منع تشغيل الـ scripts، شغّل السطر ده الأول (بيأثر على الـ terminal ده بس):

```powershell
Set-ExecutionPolicy -Scope Process Bypass
```

اتأكد إن الـ LB بيوزّع الطلبات بالتساوي:

```powershell
.\scripts\who.ps1
```

المفروض تلاقي 30 request متقسمين **10 / 10 / 10** على الـ 3 instances (round robin).

---

## 1. Performance: الـ Latency والـ Throughput

> **الفكرة من المحاضرة:** الـ performance بيتقاس بحاجتين: **latency** (الطلب بياخد وقت قد إيه) و **throughput** (كام طلب في الثانية).
> وبنبص على **p95/p99** مش الـ average، لأن الـ average بيخبي الطلبات البطيئة اللي بيحس بيها المستخدم.

ابدأ بـ instance واحد:

```powershell
.\scripts\scale.ps1 -N 1
```

وبعدين زوّد الـ load بالتدريج:

```powershell
.\scripts\load.ps1 -Rate 30
```

```powershell
.\scripts\load.ps1 -Rate 45
```

```powershell
.\scripts\load.ps1 -Rate 60
```

**النتايج اللي طلعت عندي:**

| Rate | Throughput | p50 | p95 | p99 | Availability |
|---|---|---|---|---|---|
| 30 | 30 | 21ms | 22ms | 23ms | 100% |
| 45 | 45 | 21ms | 23ms | 25ms | 100% |
| **60** | **~48** ← وقف هنا | ~440ms | **3002ms** | 3003ms | **~80%** (504 errors) |

**الملاحظة المهمة:** قبل ما الـ load يوصل للـ capacity (50)، الـ latency ثابت تقريباً عند 21ms.
أول ما الـ load يعدّي الـ capacity، الطلبات تبتدي تستنى في **queue**، والـ latency يقفز من 22ms لـ **3 ثواني**.
الـ 3 ثواني دي هي `proxy_read_timeout` في Nginx: أي طلب استنى أكتر منها بيرجع **504**. حوالي 12 طلب كل ثانية (الزيادة عن الـ capacity) بيفشلوا.
الـ throughput نفسه **مش بيزيد عن 50** مهما زودت الـ load.

**أسئلة تجاوبها:**
- ليه الـ p95 قفز 140 مرة، مع إن الـ load زاد 33% بس؟ (فكّر في الـ queue)
- غيّر `proxy_read_timeout` لـ `10s` في `nginx/nginx.conf` وكرر. الـ latency بقى كام؟ والـ availability؟ أنهي أحسن للمستخدم؟
- في الحقيقة الطلبات بتيجي على شكل bursts مش منتظمة زي k6. تفتكر الـ latency هيبوظ عند كام %؟

---

## 2. Scalability: الـ Horizontal Scaling

> **الفكرة:** السيستم scalable لو زودت الـ resources، الـ capacity بيزيد بنفس النسبة تقريباً.

```powershell
.\scripts\scale.ps1 -N 2
```

```powershell
.\scripts\load.ps1 -Rate 60
```

```powershell
.\scripts\scale.ps1 -N 4
```

```powershell
.\scripts\load.ps1 -Rate 180
```

**النتايج اللي طلعت عندي:**

| Instances | Capacity المتوقع | Rate | p95 | Availability |
|---|---|---|---|---|
| 1 | 50 | 60 | 3002ms ❌ | ~80% |
| 2 | 100 | 60 | 41ms ✅ | 100% |
| 4 | 200 | 180 | 49ms ✅ | 100% |

نفس الـ 60 req/s اللي وقعت الـ instance الواحد بقت عادية جداً مع 2 instances. والـ scaling هنا **linear** تقريباً.

**جرّب كمان:**
- **Vertical scaling / Optimization:** غيّر `WORK_MS=10` في `docker-compose.yml` (كأنك حسّنت الكود أو جبت CPU أسرع)، وشغّل `docker compose up -d --wait`. الـ instance الواحد بقى يستحمل كام؟
- ابحث عن الـ **knee** لـ 4 instances: جرّب 190 ثم 200 ثم 220.
- **سؤال:** هنا الـ scaling linear عشان الـ instances مش بيشاركوا حاجة. لو كلهم بيكلموا **database واحدة**، هيفضل linear؟ (هتجاوب عليه عملياً في Lab 3)

---

## 3. Availability و SLA / SLO / SLI

> **الفكرة:**
> - **SLI**: الرقم اللي بتقيسه، مثلاً % الطلبات الناجحة، أو الـ p95 latency.
> - **SLO**: الهدف اللي حاطه لنفسك، مثلاً availability ≥ 99.9% و p95 < 200ms.
> - **SLA**: وعد قانوني للعميل، وفيه عقوبة لو اتكسر. وبيكون عادة أقل من الـ SLO عشان يبقى عندك هامش.

تقرير k6 بيعمل ده بالظبط: `Availability (SLI)` هو الـ SLI، وسطور `SLO ... PASS/FAIL` هي الـ SLOs.

**الـ Error Budget:**
- 99.9% في الشهر = مسموح لك بـ 0.1% downtime ≈ **43 دقيقة في الشهر**
- 99.99% ≈ **4.3 دقيقة في الشهر**
- في تيست فيه 2400 request، الـ 99.9% بتسمح بـ **2.4 request فاشلين بس**

جرّب SLO أصعب:

```powershell
.\scripts\load.ps1 -Rate 60 -SloP95 25 -SloAvail 99.99
```

---

## 4. Fault Tolerance: اقتل instance والسيستم شغال

> **الفكرة:** الـ fault tolerance = السيستم يكمل يشتغل لما جزء منه يقع.
> ده محتاج **redundancy** (أكتر من instance)، و **failure detection** (health checks)، و **recovery** (retries / failover).

```powershell
.\scripts\scale.ps1 -N 3
```

السكريبت ده بيبدأ load بـ 60 req/s لمدة 40 ثانية، وبعد 10 ثواني بيعمل `docker kill` لـ instance، وفي الآخر بيرجّعه:

```powershell
.\scripts\chaos.ps1
```

وبعدين نفس التجربة من غير retries:

```powershell
.\scripts\chaos.ps1 -Target /noretry/
```

**النتايج اللي طلعت عندي:**

| | Failed requests | Availability | p95 | p99 |
|---|---|---|---|---|
| **مع retries** (`/`) | **0** | **100%** ✅ | 32ms | 1025ms |
| **من غير retries** (`/noretry/`) | **39** | **98.4%** ❌ | 31ms | 1001ms |

**تحليل:**
- الاتنين عندهم نفس الـ redundancy (3 instances)، لكن **الـ redundancy لوحدها مش كفاية**. لازم حد يكتشف العطل ويحوّل الطلب (`proxy_next_upstream` في Nginx).
- مع الـ retries مفيش ولا request فشل، لكن **p99 بقى 1 ثانية**. الطلبات اللي راحت للـ instance الميت استنت `proxy_connect_timeout 1s` قبل ما Nginx يحوّلها. وده الـ trade-off: **availability مقابل latency**.
- بعد أول فشل، Nginx بيشيل الـ instance من الـ rotation لمدة 10 ثواني (`max_fails=1 fail_timeout=10s`). ده **passive health check**.

**جرّب كمان:**
- **Graceful vs. crash:** شغّل `.\scripts\chaos.ps1 -Mode stop`. الـ `stop` بيبعت SIGTERM والـ app بيقفل بهدوء. قارن النتيجة بالـ `kill`.
- **Single point of failure:** اعمل `.\scripts\scale.ps1 -N 1` وبعدين `.\scripts\chaos.ps1`. هتلاقي السيستم وقع خالص (من غير redundancy مفيش fault tolerance).
- **الـ LB نفسه SPOF:** وانت شغال، اعمل `docker stop lab1-lb-1`. كل حاجة وقعت مع إن الـ 3 instances شغالين. إزاي نحل دي؟ (الإجابة في سكشن 5: DNS و GSLB و LB redundancy)
- غيّر `proxy_connect_timeout` لـ `200ms` في `nginx/nginx.conf`، واعمل reload (`docker compose exec lb nginx -s reload`)، وشوف الـ p99 بقى كام. إيه الخطر لو خليته صغير قوي؟

---

## 5. Self-Healing: الـ process يقع ويرجع لوحده

```powershell
Invoke-WebRequest -UseBasicParsing http://localhost:8080/crash
```

```powershell
docker compose ps app
```

هتلاقي instance حالته `health: starting`: الـ process عمل exit(1)، و `restart: unless-stopped` رجّعه.
عدد مرات الـ restart:

```powershell
docker inspect -f '{{.Name}} restarts={{.RestartCount}}' $(docker compose ps -aq app)
```

> لاحظ إن `docker kill` و `docker stop` **مش** بيعملوا restart، لأن Docker بيعتبرهم إيقاف يدوي. الـ restart policy بيشتغل بس لو الـ process وقع لوحده.

---

## جدول نتايجك

املاه بأرقامك، لأنها ممكن تختلف شوية حسب جهازك:

| التجربة | Rate | Instances | p95 | p99 | Availability | SLO |
|---|---|---|---|---|---|---|
| Baseline | 30 | 1 | | | | |
| Overload | 60 | 1 | | | | |
| Scale out | 60 | 2 | | | | |
| Scale out | 180 | 4 | | | | |
| Kill + retries | 60 | 3 | | | | |
| Kill, no retries | 60 | 3 | | | | |

## التنضيف

```powershell
docker compose down
```

## المحاضرة → التجربة

| محاضرة في سكشن 3 | التجربة |
|---|---|
| Performance | 1 |
| Scalability | 2 |
| Availability: Introduction & Measurement | 3 و 4 |
| Fault Tolerance & High Availability | 4 و 5 |
| SLA, SLO, SLI | 3، وتقرير k6 في كل التجارب |
