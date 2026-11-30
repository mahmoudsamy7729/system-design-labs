# Classic Laravel on PHP-FPM: each worker process handles ONE request at a time.
FROM php:8.4-fpm-alpine

RUN apk add --no-cache git unzip postgresql-libs \
 && apk add --no-cache --virtual .build-deps $PHPIZE_DEPS postgresql-dev \
 && docker-php-ext-install pdo_pgsql opcache \
 && apk del .build-deps

COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

WORKDIR /var/www/html
# A fresh Laravel project; our lab files are copied on top of it.
RUN composer create-project laravel/laravel . --prefer-dist --no-interaction --no-scripts --no-dev

COPY overrides/ /var/www/html/
COPY php/zz-lab.conf /usr/local/etc/php-fpm.d/zz-lab.conf
COPY php/lab.ini /usr/local/etc/php/conf.d/lab.ini
COPY entrypoint.sh /entrypoint.sh

RUN composer dump-autoload --optimize --no-dev \
 && touch storage/app/db-persistent \
 && chown -R www-data:www-data storage bootstrap/cache \
 && sed -i 's/\r$//' /entrypoint.sh \
 && chmod +x /entrypoint.sh

ENTRYPOINT ["/entrypoint.sh"]
CMD ["php-fpm"]
