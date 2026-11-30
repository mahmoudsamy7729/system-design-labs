#!/bin/sh
set -e
cd /var/www/html
# Cache config and routes so each request does not re-read them (production style).
php artisan config:cache >/dev/null
php artisan route:cache >/dev/null
exec "$@"
