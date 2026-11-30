<?php

namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;

/**
 * Every method here is BLOCKING: while it waits for the DB or the external API,
 * this PHP-FPM worker cannot do anything else. One worker = one request at a time.
 */
class LabController extends Controller
{
    public function db(Request $request)
    {
        $ms = max(0, (int) $request->query('ms', 200));
        $id = random_int(1, (int) (getenv('PRODUCTS') ?: 100000));

        // pg_sleep makes the query itself slow: the DB connection stays busy for $ms.
        $row = DB::selectOne(
            'SELECT p.id, p.name, p.price::float8 AS price FROM products p, pg_sleep(?) WHERE p.id = ?',
            [$ms / 1000, $id]
        );

        return response()->json(['app' => 'laravel', 'pid' => getmypid(), 'db_ms' => $ms, 'product' => $row]);
    }

    public function api(Request $request)
    {
        $ms = max(0, (int) $request->query('ms', 500));
        $fail = max(0, (int) $request->query('fail', 0));
        $base = getenv('EXT_API') ?: 'http://extapi:8000';

        try {
            $res = Http::timeout(30)->get("$base/delay", ['ms' => $ms, 'fail' => $fail]);
        } catch (\Throwable $e) {
            return response()->json(['app' => 'laravel', 'error' => $e->getMessage()], 502);
        }

        return response()->json(
            ['app' => 'laravel', 'pid' => getmypid(), 'upstream_status' => $res->status(), 'upstream' => $res->json()],
            $res->successful() ? 200 : 502
        );
    }

    public function cpu(Request $request)
    {
        $ms = max(0, (int) $request->query('ms', 20));
        // Counts real CPU time of this process (not wall-clock time), so the amount of work
        // per request stays the same even when several workers share one CPU.
        $cpuMicros = function () {
            $u = getrusage();
            return $u['ru_utime.tv_sec'] * 1_000_000 + $u['ru_utime.tv_usec'] + $u['ru_stime.tv_sec'] * 1_000_000 + $u['ru_stime.tv_usec'];
        };
        $end = $cpuMicros() + $ms * 1000;
        $x = 0.0;
        while ($cpuMicros() < $end) {
            for ($i = 0; $i < 200; $i++) {
                $x += sqrt(mt_rand());
            }
        }

        return response()->json(['app' => 'laravel', 'pid' => getmypid(), 'cpu_ms' => $ms]);
    }
}
