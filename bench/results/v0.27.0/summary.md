# Boring CMS benchmark v0.27.0

Run: 2026-12-27T14:24:56.317Z on Linux 7.2.11-200.fc44.x86_64, AMD Ryzen 5 5600X 6-Core Processor (12 cores host).
Constraints and methodology: see bench/README.md. Read it before comparing numbers; the CPU pinning, memory caps, rate limit override, and client placement all shape these results.

## Throughput (ops/s) by phase

| Phase | node-1cpu |
| --- | ---: |
| schema_apply | 773.1 |
| schema_read | 2427.9 |
| create_short | 1366 |
| create_long | 825.4 |
| create_short_restcall | 1898.8 |
| batch_create_short_x200 | 98.8 |
| read_list_short | 3654.5 |
| read_list_clamped | 4330.9 |
| read_updated_since_bare | 3921 |
| read_list_long | 2754.7 |
| read_single_short | 4930.4 |
| read_single_long | 2057.7 |
| read_304_etag | 5044.3 |
| read_version_map | 4371 |
| read_version_304 | 5372.1 |
| read_filter_sort_uncached | 743.8 |
| read_include_uncached | 800.8 |
| update_then_read | 1069.6 |
| etag_republish_preserve | 668.7 |
| rewrite_dry_1pair | 232.7 |
| rewrite_dry_200pairs | 170.5 |
| rewrite_live_200pairs | 90.8 |
| media_upload_64kb | 1094.2 |
| media_serve_64kb | 1315.7 |
| media_reupload | 779 |
| media_delete | 2441.6 |
| link_access | 4012.2 |
| read_concurrent_20 | 7555.3 |
| write_concurrent_10 | 2901 |
| schedule_future | 1110.9 |
| read_list_short_with_scheduled | 2929 |
| read_single_scheduled_404 | 5827.8 |
| list_scheduled | 1731.1 |
| get_entry_draft_scheduled | 2959.8 |
| reschedule_entry | 2307.9 |
| scheduled_goes_live | 0.3 |
| misc_seed | 1404 |
| misc_read_only | 6553.7 |
| misc_read_write | 4559 |
| misc_write_votes | 9502.1 |
| misc_write_edits | 2353.1 |
| misc_hot_votes | 8981.7 |
| misc_hot_mixed | 12261.4 |
| misc_hot_repeat_voters | 11829.8 |
| misc_private_bump | 11428.7 |
| misc_cmap_hot_votes | 11154.2 |
| misc_cmap_group_switch | 11429.8 |
| misc_cmap_read | 7541 |
| check_schema_health | 196.4 |
| guard_update_field_large | 627.7 |
| guard_update_field_small | 689.9 |
| guard_add_field_forced_large | 356.7 |
| guard_add_field_forced_small | 659.3 |
| field_archive_restore_cycle_large | 356 |
| field_archive_restore_cycle_small | 402.1 |
| openapi_read | 6352.8 |
| auth_gate_probes | 3723.3 |
| rate_limit_on | 3755.9 |
| delete_entries | 2521 |
| login_rate_limit | 33.4 |

## Latency p50 / p95 (ms) by phase

| Phase | node-1cpu |
| --- | ---: |
| schema_apply | 0.97 / 2.39 |
| schema_read | 0.35 / 0.77 |
| create_short | 0.66 / 1.13 |
| create_long | 1.04 / 2.33 |
| create_short_restcall | 0.47 / 0.8 |
| batch_create_short_x200 | 9.36 / 11.89 |
| read_list_short | 0.22 / 0.4 |
| read_list_clamped | 0.2 / 0.35 |
| read_updated_since_bare | 0.22 / 0.37 |
| read_list_long | 0.28 / 0.53 |
| read_single_short | 0.17 / 0.25 |
| read_single_long | 0.39 / 0.63 |
| read_304_etag | 0.15 / 0.28 |
| read_version_map | 0.19 / 0.27 |
| read_version_304 | 0.18 / 0.22 |
| read_filter_sort_uncached | 1.27 / 1.84 |
| read_include_uncached | 1.01 / 1.99 |
| update_then_read | 0.87 / 1.26 |
| etag_republish_preserve | 1.39 / 2.26 |
| rewrite_dry_1pair | 4.3 / 4.3 |
| rewrite_dry_200pairs | 5.86 / 5.86 |
| rewrite_live_200pairs | 11.01 / 11.01 |
| media_upload_64kb | 0.83 / 1.17 |
| media_serve_64kb | 0.49 / 2.05 |
| media_reupload | 0.66 / 1.33 |
| media_delete | 0.38 / 0.56 |
| link_access | 0.22 / 0.46 |
| read_concurrent_20 | 2.32 / 4.71 |
| write_concurrent_10 | 2.7 / 6.1 |
| schedule_future | 0.82 / 1.14 |
| read_list_short_with_scheduled | 0.31 / 0.44 |
| read_single_scheduled_404 | 0.16 / 0.2 |
| list_scheduled | 0.55 / 0.71 |
| get_entry_draft_scheduled | 0.32 / 0.43 |
| reschedule_entry | 0.41 / 0.54 |
| scheduled_goes_live | 3105.86 / 3105.86 |
| misc_seed | 0.61 / 1.01 |
| misc_read_only | 2.04 / 4.34 |
| misc_read_write | 2.92 / 7.34 |
| misc_write_votes | 3.01 / 6.12 |
| misc_write_edits | 1.3 / 2.71 |
| misc_hot_votes | 5.86 / 13.36 |
| misc_hot_mixed | 4.18 / 11.17 |
| misc_hot_repeat_voters | 4.68 / 10.81 |
| misc_private_bump | 1.11 / 2.63 |
| misc_cmap_hot_votes | 5.14 / 10.36 |
| misc_cmap_group_switch | 5.02 / 10.34 |
| misc_cmap_read | 3 / 9.71 |
| check_schema_health | 4.07 / 10.63 |
| guard_update_field_large | 1.54 / 2.08 |
| guard_update_field_small | 1.37 / 1.74 |
| guard_add_field_forced_large | 1.95 / 5.07 |
| guard_add_field_forced_small | 1.49 / 1.66 |
| field_archive_restore_cycle_large | 2.54 / 3.35 |
| field_archive_restore_cycle_small | 2.42 / 2.82 |
| openapi_read | 1.08 / 2.83 |
| auth_gate_probes | 2.1 / 3.29 |
| rate_limit_on | 0.2 / 0.42 |
| delete_entries | 0.37 / 0.49 |
| login_rate_limit | 32.43 / 34.56 |

## Run metadata

| Run | Runtime | vCPUs | Peak RSS (MB) | Wall (s) |
| --- | --- | ---: | ---: | ---: |
| node-1cpu | v24.22.1 | 1 | 151 | 10 |
