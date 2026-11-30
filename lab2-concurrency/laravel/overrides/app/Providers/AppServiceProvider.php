<?php

namespace App\Providers;

use Illuminate\Support\ServiceProvider;
use PDO;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        //
    }

    public function boot(): void
    {
        // Persistent DB connections: each PHP-FPM worker keeps its Postgres connection open
        // between requests, instead of connecting (and authenticating) on every request.
        // The dashboard turns this on/off by creating/removing this flag file.
        $persistent = file_exists(storage_path('app/db-persistent'));
        config(['database.connections.pgsql.options' => [PDO::ATTR_PERSISTENT => $persistent]]);
    }
}
