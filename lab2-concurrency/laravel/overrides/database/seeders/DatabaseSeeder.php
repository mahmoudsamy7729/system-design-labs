<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;

class DatabaseSeeder extends Seeder
{
    /**
     * Fills the products table with PRODUCTS rows (default 100,000), 1,000 rows per INSERT.
     * Safe to run again: it skips if the table is already full.
     */
    public function run(): void
    {
        $target = (int) (getenv('PRODUCTS') ?: 100000);
        $existing = DB::table('products')->count();
        if ($existing >= $target) {
            $this->command->info("products already has $existing rows, skipping.");
            return;
        }

        $categories = ['books', 'electronics', 'home', 'toys', 'sports', 'beauty', 'garden', 'food'];
        $now = now();
        $chunk = 1000;

        for ($start = $existing + 1; $start <= $target; $start += $chunk) {
            $rows = [];
            for ($i = $start; $i < min($start + $chunk, $target + 1); $i++) {
                $rows[] = [
                    'name' => "Product #$i",
                    'category' => $categories[$i % count($categories)],
                    'price' => mt_rand(100, 100000) / 100,
                    'stock' => mt_rand(0, 500),
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
            }
            DB::table('products')->insert($rows);
            if (($start - 1) % 20000 === 0) {
                $this->command->info('seeded ' . ($start - 1 + count($rows)) . " / $target");
            }
        }

        $this->command->info("done: $target products");
    }
}
