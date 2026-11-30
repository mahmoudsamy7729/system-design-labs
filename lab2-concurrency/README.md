# Lab 2: Concurrency Models (Laravel vs FastAPI)

السؤال اللي بنجاوب عليه: **لما الطلب بيستنى (DB أو API خارجي)، الـ worker بيعمل إيه؟**

- **Laravel على PHP-FPM:** كل worker process بيخدم **طلب واحد** في نفس الوقت. وهو مستني الـ DB، قاعد مستني.
- **FastAPI async:** الـ worker الواحد بيخدم **طلبات كتير** في نفس الوقت. وهو مستني الـ DB لطلب، بيشتغل على طلب تاني.

القانون اللي بيحكم كل الأرقام (**Little's Law**):

> **Throughput = عدد الطلبات اللي بتتنفذ في نفس الوقت ÷ وقت الطلب الواحد**

مثال: worker واحد بيخدم طلب واحد بس، والـ DB بـ 200ms، يبقى 1 ÷ 0.2 = **5 req/s** كحد أقصى.

## التشغيل

```powershell
cd lab2-concurrency
```

```powershell
docker compose up -d --build --wait
```

أول مرة بتاخد وقت (بيعمل build لـ Laravel بـ composer، والـ seeder بيملا 100,000 product). اتأكد إن الـ seeder خلص:

```powershell
docker compose logs laravel-seed
```

افتح الـ dashboard: **http://localhost:8091**

> Lab 1 بيستخدم port 8090، فالاتنين ممكن يشتغلوا مع بعض، بس الأحسن تشغّل واحد بس عشان الـ CPU.

## السيستم

```
                    ┌──────────────────────────┐
  Dashboard ─A──►   │ laravel-web (nginx)       │──► laravel (PHP-FPM, N workers) ──┐
  (load gen) ─B──►  │ fastapi-async  (1 worker) │──────────────────────────────────┤
                    │ fastapi-sync   (1 worker) │──────────────────────────────────┼──► postgres (100k products)
                    │ fastapi-blocking (1 worker)│─────────────────────────────────┤
                    └──────────────────────────┘                                   └──► extapi (fake external API)
```

| Service | الوصف |
|---|---|
| `laravel` | Laravel على PHP-FPM (`pm = static`). عدد الـ workers بيتغير من الـ dashboard |
| `fastapi-async` | ✅ `async def` + `asyncpg` + `httpx.AsyncClient`: الطريقة الصح |
| `fastapi-sync` | ⚠️ `def` عادي + `psycopg2` + `requests`: بيشتغل في thread pool (40 thread) |
| `fastapi-blocking` | ❌ `async def` + `psycopg2` + `requests`: الغلطة الشائعة، بتجمّد الـ event loop |
| `postgres` | قاعدة البيانات، فيها 100,000 product من الـ Laravel seeder |
| `extapi` | API خارجي وهمي، بتتحكم في وقت رده ونسبة الـ errors |
| `control` | الـ dashboard |

**عشان المقارنة تبقى عادلة:**
- كل app container محدود بـ **CPU واحد** في الأول (بيتغير من Server knobs)
- كل FastAPI container بيبدأ بـ **worker process واحد** (بيتغير من Server knobs)
- الاتنين بيعملوا **نفس الـ query** على **نفس الـ DB**
- PHP فيه **OPcache** و config/route cache (زي الـ production)

**التحكم في الوقت:** الـ query فيها `pg_sleep`:
```sql
SELECT p.id, p.name, p.price FROM products p, pg_sleep(0.2) WHERE p.id = 12345
```
فالـ DB connection فعلاً بتفضل مشغولة طول المدة دي، زي query بطيئة حقيقية.

## الـ Endpoints (في الـ apps الاتنين)

| Endpoint | بيعمل إيه |
|---|---|
| `/db?ms=200` | query على products بتاخد 200ms |
| `/api?ms=500&fail=10` | بيكلم الـ API الخارجي اللي بيرد بعد 500ms، و 10% من الردود errors |
| `/cpu?ms=20` | 20ms حسابات CPU |

## السيناريوهات

| # | السيناريو | الدرس |
|---|---|---|
| 1 | I/O wait: 1 PHP worker vs async | worker واحد blocking = 5 req/s. worker واحد async = كتير |
| 2 | More PHP workers | الحل في Laravel = workers أكتر، وتمنه memory و DB connections |
| 3 | The async mistake | `async def` + مكتبة blocking = أسوأ حاجة |
| 4 | sync def = thread pool | `def` بيشتغل بس محدود بعدد الـ threads |
| 5 | Bottleneck moves to the DB pool | async بيوصلك لحد الـ connection pool |
| 6 | External API (500ms) | نفس الفكرة مع HTTP calls |
| 7 | Slow & failing external API | dependency بطيئة ممكن تشل السيستم كله |
| 8 | CPU work: async doesn't help | async بيفيد في الانتظار بس، مش في الحسابات |
| 9 | DB connection per request | تكلفة فتح connection في كل request، وليه بنستخدم pools و PgBouncer |
| 10 | More FastAPI workers on I/O | في الـ I/O الـ workers الزيادة مش بيزودوا الأداء، بس بيضاعفوا الـ DB connections والـ memory |
| 11 | Workers + CPUs for CPU work | الـ workers بيفيدوا في الـ CPU بس لو فيه cores تكفيهم (والـ GIL) |

**في الـ dashboard كمان:**
- **Server knobs (جدول):** لكل app تقدر تغيّر: **Workers** (عدد الـ processes)، و **Pool** (DB connections **لكل worker**)، و **Threads** (للـ sync، لكل worker)، و **CPUs** (حد الـ CPU للـ container، بيتغير live زي `docker update --cpus`). وكمان الـ persistent connections في Laravel. كله بيتغير والـ load شغال: اكتب الرقم واضغط Enter.
- **Inside the servers:** الـ workers المشغولين والـ queue في PHP-FPM، وعدد workers الـ FastAPI، والـ **event loop lag** (لو عالي يبقى فيه حاجة بتوقف الـ loop)، والـ pool (المستخدم من الإجمالي = workers × pool)، والـ DB connections لكل app، والـ CPU والـ memory.

**إزاي FastAPI بيشتغل بأكتر من worker:** بقى شغال تحت **gunicorn**، اللي بيدير N worker من uvicorn، وكل worker process لوحده بـ event loop لوحده و **DB pool لوحده**. الـ dashboard بيزود ويقلل الـ workers live بإشارات `SIGTTIN` و `SIGTTOU` لـ gunicorn. وجنب gunicorn في process صغير (`stats_server.py` على port 8001) بيجمّع أرقام كل الـ workers.
- **Flush queued requests:** بيعمل restart للـ apps اللي لسه فيها طلبات قديمة في الـ queue.

## النتايج اللي طلعت عندي

كل رقم هنا متوسط آخر 8 ثواني من run مدته 20 ثانية. أرقامك ممكن تختلف شوية حسب جهازك.

| # | الإعداد | A | B |
|---|---|---|---|
| 1 | DB 200ms، 20 req/s | Laravel، worker واحد: **4.6 req/s**، p50 **12.9s** | FastAPI async: **20 req/s**، p50 **208ms** |
| 2 | DB 200ms، 30 req/s | Laravel، 10 workers: **31 req/s**، p50 222ms | FastAPI async: **30 req/s**، p50 206ms |
| 3 | DB 200ms، 20 req/s | FastAPI blocking: **4.3 req/s** ❄️ FROZEN | FastAPI async: **20 req/s** |
| 4 | DB 1000ms، 60 req/s | FastAPI sync: **39.4 req/s** (threads 40/40) | FastAPI async: **60 req/s** |
| 5 | DB 200ms، 50 req/s | FastAPI async pool=5: **24.3 req/s** (pool 5/5) | – |
| 6 | API 500ms، 20 req/s | Laravel، 4 workers: **8.0 req/s** | FastAPI async: **20 req/s**، p50 510ms |
| 7 | API 2000ms + 20% errors، 10 req/s | Laravel، 4 workers: **1.5 req/s** | FastAPI async: **8.1 req/s** (والـ 20% errors بتعدّي) |
| 8 | CPU 20ms، 25 → 60 req/s | Laravel: 25 ✅ ثم **34** ❌ (CPU 101%) | FastAPI: 25 ✅ ثم **41** ❌ (CPU 101%) |
| 9 | DB 50ms، 40 req/s، persistent OFF | Laravel، 10 workers: **28.4 req/s** (CPU 101%) | FastAPI async: **40 req/s** |

**الـ FastAPI workers (سيناريو 10 و 11 و 3):**

| الإعداد | Throughput | ملاحظات |
|---|---|---|
| I/O (DB 200ms، 100 req/s)، worker واحد | **99.9** | lag 1ms، 30 DB connection، 75MB |
| نفس الكلام، **4 workers** | **100.1** (نفس الرقم) | **120** DB connection، 196MB |
| CPU 20ms، 120 req/s: worker واحد، CPU واحد | **44** | CPU 99%، lag 630ms |
| 4 workers، **CPU واحد** | **40** (مفيش فرق) | بيتقاسموا نفس الـ CPU |
| 4 workers، **4 CPUs** | **120** ✅ | CPU 259% |
| worker واحد، 4 CPUs | **45.6** | الـ GIL: process واحد بيستخدم core واحد |
| FastAPI blocking، 4 workers | **19.3** (4 أضعاف الـ 4.3) | بيداري الغلطة، زي 4 PHP workers |

### حاجات اكتشفناها وإحنا بنجرب
- **الـ Laravel framework نفسه بياخد حوالي 12–16ms CPU لكل request**، لأن PHP-FPM بيبدأ الـ framework من الصفر في كل طلب. على CPU واحد ده معناه حد أقصى حوالي 63–83 req/s حتى لو مفيش انتظار خالص. ده السبب اللي عمل **Laravel Octane** عشانه.
- **فتح DB connection في كل request غالي جداً:** من غير persistent connections، الـ Laravel وقف عند **28 req/s** بدل **63**، لأن أكتر من نص الـ CPU راح في الـ connect والـ authentication (SCRAM). عشان كده الـ persistent connections شغالة افتراضياً في اللاب، والسيناريو 9 بيوريك الفرق.
- **الطلبات اللي الـ client ساب انتظارها بتفضل في الـ queue:** PHP-FPM بينفذها بعدين، وده orphaned work زي اللي شفناه في Lab 1. عشان كده كل سيناريو بيعمل **Flush** الأول (restart للـ apps اللي فيها queue).
- **صفحة الـ status بتاعة PHP-FPM** كانت بتقف هي كمان في الـ queue تحت الضغط. الحل: `pm.status_listen` (pool مخفي لصفحة الـ status بس).
- **قياس شغل الـ CPU لازم يبقى بـ CPU time مش بالساعة:** في الأول الـ `/cpu` كان بيلف لحد ما يعدّي 20ms على الساعة، فلما 4 workers اتقاسموا CPU واحد كل واحد عمل شغل أقل في الـ 20ms دي، وطلع الـ throughput غلط (60 بدل 40). دلوقتي بيعد الـ CPU time الحقيقي (`time.thread_time()` في Python و `getrusage()` في PHP).

## التنضيف

```powershell
docker compose down
```

ولو عايز تمسح الـ DB وتعمل seed من الأول:

```powershell
docker compose down -v
```
