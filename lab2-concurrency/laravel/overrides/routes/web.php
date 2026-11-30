<?php

use App\Http\Controllers\LabController;
use Illuminate\Support\Facades\Route;

Route::get('/', fn () => ['app' => 'laravel']);
Route::get('/health', fn () => ['status' => 'ok']);

// ?ms=200 -> the DB query takes 200ms (pg_sleep inside the query)
Route::get('/db', [LabController::class, 'db']);
// ?ms=500&fail=0 -> calls the fake external API, which answers after 500ms
Route::get('/api', [LabController::class, 'api']);
// ?ms=20 -> 20ms of pure CPU work
Route::get('/cpu', [LabController::class, 'cpu']);
