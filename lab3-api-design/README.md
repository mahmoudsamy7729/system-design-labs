# Lab 3: API Design (سكشن 4)

4 تجارب بتغطي أهم قرارات تصميم الـ APIs، وكل واحدة بتقيسها بنفسك:

| # | التجربة | السؤال |
|---|---|---|
| 1 | **REST vs gRPC** | الـ JSON والـ Protobuf بيفرقوا قد إيه في الحجم والسرعة؟ |
| 2 | **Pagination** | ليه `OFFSET` بيبطأ، وليه بيرجّع items متكررة أو ناقصة؟ |
| 3 | **Race conditions** | اتنين بيشتروا آخر قطعة في نفس اللحظة: مين بيكسب؟ |
| 4 | **Idempotency** | الـ client عمل retry بعد timeout: هل العميل اتحاسب مرتين؟ |

## التشغيل

```powershell
cd lab3-api-design
```

```powershell
docker compose up -d --build --wait
```

أول مرة Postgres بيملا **مليون product** (حوالي 10–20 ثانية). بعد كده افتح: **http://localhost:8092**

## السيستم

```
                         ┌────────────────────────┐
   Dashboard ── REST ──► │ rest-api (FastAPI)     │──┐
   :8092     ── gRPC ──► │ grpc-api (grpcio)      │──┼──► postgres (1,000,000 products, orders, idempotency_keys)
                         └────────────────────────┘  │
```

| الملف | الوصف |
|---|---|
| `db/init.sql` | الجداول + مليون product (بـ `generate_series` جوه Postgres) |
| `proto/catalog.proto` | الـ **contract** بتاع gRPC: الـ messages والـ service |
| `rest-api/main.py` | REST: products، والـ pagination بالطريقتين، والـ orders (4 modes + idempotency) |
| `grpc-api/server.py` | gRPC: نفس الـ products من نفس الـ DB |
| `control/` | الـ dashboard (3 tabs) |

كل API محدود بـ CPU واحد عشان المقارنة تبقى عادلة.

---

## Tab 1: REST vs gRPC

نفس الداتا ونفس الـ query، مرة **REST + JSON** ومرة **gRPC + Protobuf**، ونفس الـ load على الاتنين.

**النتايج اللي طلعت عندي:**

| الاختبار | REST + JSON | gRPC + Protobuf |
|---|---|---|
| List 100 products: الحجم | 21.4 KB | **11.3 KB** (1.9× أصغر) |
| List 100: p50 | 4.4ms | 4.9ms |
| List 100 **+ gzip للاتنين** | 4.1 KB | 3.9 KB (تقريباً نفس الحجم) |
| Get 1 product: الحجم | 213 B | 111 B |
| Get 1 بـ 300 req/s: CPU | 27% | 40% |
| List 1000: الحجم | 214 KB | 113 KB |

**الدروس:**
- Protobuf أصغر لأنه مش بيكرر أسماء الـ fields، والأرقام والتواريخ بتتبعت binary. بس الفرق هنا **حوالي النص بس**، لأن أغلب الداتا **نصوص** (الاسم والوصف)، والنص حجمه واحد في الاتنين.
- **الـ gzip بيقفل أغلب الفرق**، لأن الـ JSON متكرر جداً وبيتضغط كويس. بس الضغط ليه تمن في الـ CPU.
- في Python، **gRPC مش أسرع** من FastAPI، والـ CPU بتاعه أعلى كمان في الـ messages الصغيرة. الكلام عن "gRPC أسرع بكتير" صح أكتر في لغات زي Go و Java، وفي الـ streaming، وفي HTTP/2 مع اتصالات كتير.
- مزايا gRPC الحقيقية: **contract صارم** (الـ .proto)، و **code generation** للـ clients بأي لغة، و **streaming**، وحجم أقل. ومزايا REST: **البساطة**، وإنه شغال في أي browser، وسهل تعمله debug بـ curl.

---

## Tab 2: Pagination

**Offset:**
```sql
SELECT ... ORDER BY id DESC OFFSET 500000 LIMIT 20   -- بيعدّي على 500,000 row ويرميهم
```
**Cursor (keyset):**
```sql
SELECT ... WHERE id < 500001 ORDER BY id DESC LIMIT 20   -- بيروح على طول بالـ index
```

**Experiment A: Depth sweep** (الوقت لصفحة واحدة من 20 item):

| Depth | OFFSET | CURSOR | OFFSET أبطأ بـ |
|---|---|---|---|
| 0 | 3.9ms | 3.6ms | 1× |
| 10,000 | 10.3ms | 1.9ms | 6× |
| 100,000 | 61ms | 2.0ms | 30× |
| 500,000 | 198ms | 1.6ms | 122× |
| 990,000 | **508ms** | **3.1ms** | 166× |

وتحت الـ load: عند depth 500,000، الـ offset **مقدرش يخدم 20 صفحة في الثانية** (16/s، و p50 326ms)، والـ cursor خدمهم بـ 4ms.

**Experiment B: Consistency** (مستخدم بيقلّب 20 صفحة، وناس تانية بتغير الداتا في نفس الوقت):

| التغيير | OFFSET | CURSOR |
|---|---|---|
| 3 inserts بعد كل صفحة | **57 item متكرر** | 0 |
| 3 deletes بعد كل صفحة | **53 item فاتوه** (missed) | 0 |

**ليه؟** الـ offset بيقول "هات الـ rows من رقم 40". لو حد ضاف row فوق، كل حاجة بتتزق لتحت، فتشوف نفس الـ items تاني. ولو حد مسح، كل حاجة بتطلع لفوق، فبتفوّت items. أما الـ cursor فبيقول "هات اللي بعد id كذا"، وده مش بيتأثر.

**عيب الـ cursor:** مش هتقدر تروح لـ "صفحة رقم 5000" مباشرة. عشان كده بيتستخدم في الـ infinite scroll والـ feeds والـ APIs (زي Stripe و GitHub و Twitter).

---

## Tab 3: Race conditions و Idempotency

**Experiment C: Flash sale** (100 مشتري في نفس اللحظة، المخزن 10، والـ app logic بياخد 20ms):

| Mode | Orders | المخزن النهائي | الوقت الكلي | صح؟ |
|---|---|---|---|---|
| **naive** (اقرا ثم اكتب) | **100** (oversold 90) | 6 (غلط كمان) | 426ms | ❌ |
| **atomic** (`UPDATE ... WHERE stock >= 1`) | 10 | 0 | 199ms | ✅ |
| **FOR UPDATE** (قفل) | 10 | 0 | **2,285ms** | ✅ |
| **optimistic** (version) | 10 (259 retry) | 0 | 366ms | ✅ |

**الدروس:**
- **naive:** كل المشترين قروا "10" قبل ما حد يكتب، فكلهم عدّوا. وكمان الـ stock النهائي غلط (6 مش -90)، لأن كل واحد كتب القيمة اللي قراها ناقص 1، وده **lost update**.
- **atomic:** أسرع وأبسط حل، لو الـ logic يتكتب كـ statement واحدة.
- **FOR UPDATE:** صح، بس الطلبات بتتنفذ **ورا بعض** (100 × 20ms ≈ 2 ثانية). ممتاز لما الـ logic معقد ومينفعش يبقى statement واحدة، بس بيقلل الـ throughput.
- **optimistic:** مفيش انتظار، بس فيه **retries** كتير لما الـ contention عالي. ممتاز لما الـ conflicts نادرة.

**Experiment D: Idempotency** (20 عملية شراء، الـ client بيستنى 200ms، والـ payment بياخد 300ms، و 3 retries):

| Idempotency-Key | Requests | الـ client شاف نجاح | Orders اتعملت | مكرر |
|---|---|---|---|---|
| **OFF** | 80 | **0 / 20** | **80** | **60** ❌ |
| **ON** | 40 | 20 / 20 | 20 | 0 ✅ |

من غير key، **كل retry عمل order جديد**: العميل اتحاسب 4 مرات، والـ client كمان فاكر إن كل الطلبات فشلت. ومع الـ key، الـ server سجّل الـ key مع أول request، والـ retries رجعت نفس الرد (replay) من غير ما يتعمل order تاني.

**إزاي الـ idempotency اتعملت (`rest-api/main.py`):**
1. أول request بيسجّل الـ key في جدول `idempotency_keys` (`INSERT ... ON CONFLICT DO NOTHING`).
2. لو الـ key موجود والرد لسه مش جاهز، يرجّع `409 in_progress`، والـ client يعيد المحاولة بعدين.
3. لو الرد جاهز، يرجّع **نفس الرد** المتخزن.

---

## التنضيف

```powershell
docker compose down
```

ولو عايز تمسح الـ DB (هيعمل seed من الأول في التشغيل الجاي):

```powershell
docker compose down -v
```
