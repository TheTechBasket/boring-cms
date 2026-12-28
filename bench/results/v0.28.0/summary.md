# Boring CMS benchmark v0.28.0

Run: 2026-12-28T15:46:00.891Z on Linux 7.2.11-200.fc44.x86_64, AMD Ryzen 5 5600X 6-Core Processor (12 cores host).
Constraints and methodology: see bench/README.md. Read it before comparing numbers; the CPU pinning, memory caps, rate limit override, and client placement all shape these results.

## Throughput (ops/s) by phase

| Phase | node-1cpu |
| --- | ---: |
| schema_apply | 635.6 |
| schema_read | 2383.6 |
| create_short | 1272 |
| create_long | 788.3 |
| create_short_restcall | 1798.6 |
| batch_create_short_x200 | 94.3 |
| read_list_short | 3611.8 |
| read_list_clamped | 4643.7 |
| read_updated_since_bare | 3205.8 |
| read_list_long | 2742.5 |
| read_single_short | 4634.3 |
| read_single_long | 2244.3 |
| read_304_etag | 5282 |
| read_version_map | 4309.1 |
| read_version_304 | 5373.1 |
| read_filter_sort_uncached | 777.5 |
| read_include_uncached | 826.1 |
| update_then_read | 1075 |
| etag_republish_preserve | 683.7 |
| rewrite_dry_1pair | 254.5 |
| rewrite_dry_200pairs | 148.9 |
| rewrite_live_200pairs | 77.8 |
| media_upload_64kb | 1060.7 |
| media_serve_64kb | 1416.9 |
| media_reupload | 775.5 |
| media_delete | 2473.5 |
| link_access | 3867.7 |
| read_concurrent_20 | 7232.1 |
| write_concurrent_10 | 3040.2 |
| schedule_future | 1148.3 |
| read_list_short_with_scheduled | 2782 |
| read_single_scheduled_404 | 6046.3 |
| list_scheduled | 1567.6 |
| admin_dashboard | 453.6 |
| admin_entry_list | 436.9 |
| admin_entry_list_scheduled | 404.6 |
| admin_calendar | 88.1 |
| admin_patterns | 265 |
| admin_home | 401.8 |
| admin_schedule_move | 303.3 |
| admin_editor | 689.5 |
| admin_fields | 345 |
| get_entry_draft_scheduled | 2699.5 |
| reschedule_entry | 2407.2 |
| scheduled_goes_live | 0.3 |
| misc_seed | 1326.5 |
| misc_read_only | 6307.6 |
| misc_read_write | 4534.7 |
| misc_write_votes | 7975.6 |
| misc_write_edits | 1712.3 |
| misc_hot_votes | 8257.7 |
| misc_hot_mixed | 11561.2 |
| misc_hot_repeat_voters | 11035.6 |
| misc_private_bump | 8938.7 |
| misc_cmap_hot_votes | 8587.1 |
| misc_cmap_group_switch | 10244.8 |
| misc_cmap_read | 6791.7 |
| check_schema_health | 121.2 |
| guard_update_field_large | 506.8 |
| guard_update_field_small | 430.1 |
| guard_add_field_forced_large | 401.4 |
| guard_add_field_forced_small | 370.5 |
| field_archive_restore_cycle_large | 337 |
| field_archive_restore_cycle_small | 248.1 |
| openapi_read | 5663.1 |
| auth_gate_probes | 3717.9 |
| rate_limit_on | 3373.7 |
| delete_entries | 1895.4 |
| trash_list | 923 |
| admin_trash | 487.9 |
| restore_entries | 1627.5 |
| list_drafts_search | 1654.1 |
| login_rate_limit | 33.8 |

## Latency p50 / p95 (ms) by phase

| Phase | node-1cpu |
| --- | ---: |
| schema_apply | 1.12 / 2.96 |
| schema_read | 0.36 / 0.8 |
| create_short | 0.74 / 1.12 |
| create_long | 1.07 / 2.24 |
| create_short_restcall | 0.5 / 0.82 |
| batch_create_short_x200 | 10.13 / 11.82 |
| read_list_short | 0.22 / 0.41 |
| read_list_clamped | 0.17 / 0.31 |
| read_updated_since_bare | 0.27 / 0.51 |
| read_list_long | 0.3 / 0.54 |
| read_single_short | 0.19 / 0.27 |
| read_single_long | 0.36 / 0.59 |
| read_304_etag | 0.16 / 0.22 |
| read_version_map | 0.19 / 0.35 |
| read_version_304 | 0.17 / 0.22 |
| read_filter_sort_uncached | 1.26 / 1.37 |
| read_include_uncached | 1.01 / 1.96 |
| update_then_read | 0.89 / 1.08 |
| etag_republish_preserve | 1.35 / 2.51 |
| rewrite_dry_1pair | 3.93 / 3.93 |
| rewrite_dry_200pairs | 6.72 / 6.72 |
| rewrite_live_200pairs | 12.85 / 12.85 |
| media_upload_64kb | 0.89 / 1.15 |
| media_serve_64kb | 0.47 / 1.17 |
| media_reupload | 0.71 / 2.19 |
| media_delete | 0.37 / 0.55 |
| link_access | 0.2 / 0.69 |
| read_concurrent_20 | 2.41 / 4.97 |
| write_concurrent_10 | 2.57 / 5.45 |
| schedule_future | 0.78 / 1.15 |
| read_list_short_with_scheduled | 0.33 / 0.47 |
| read_single_scheduled_404 | 0.16 / 0.17 |
| list_scheduled | 0.61 / 0.83 |
| admin_dashboard | 1.78 / 4.02 |
| admin_entry_list | 2.17 / 3.33 |
| admin_entry_list_scheduled | 2.37 / 3.07 |
| admin_calendar | 10.29 / 17.73 |
| admin_patterns | 3.19 / 6.5 |
| admin_home | 2.32 / 3.31 |
| admin_schedule_move | 3.22 / 3.6 |
| admin_editor | 1.2 / 4.08 |
| admin_fields | 2.81 / 3.05 |
| get_entry_draft_scheduled | 0.36 / 0.43 |
| reschedule_entry | 0.39 / 0.47 |
| scheduled_goes_live | 3105.17 / 3105.17 |
| misc_seed | 0.69 / 1 |
| misc_read_only | 2.09 / 4.6 |
| misc_read_write | 2.89 / 6.67 |
| misc_write_votes | 3.48 / 7.7 |
| misc_write_edits | 1.73 / 4 |
| misc_hot_votes | 6.25 / 16.06 |
| misc_hot_mixed | 4.99 / 11.02 |
| misc_hot_repeat_voters | 5.15 / 9.88 |
| misc_private_bump | 1.44 / 3.81 |
| misc_cmap_hot_votes | 6.77 / 13.34 |
| misc_cmap_group_switch | 5.31 / 11.98 |
| misc_cmap_read | 3.32 / 10.33 |
| check_schema_health | 6.19 / 21.25 |
| guard_update_field_large | 1.59 / 2.15 |
| guard_update_field_small | 1.54 / 6.41 |
| guard_add_field_forced_large | 1.93 / 4.86 |
| guard_add_field_forced_small | 1.75 / 4.47 |
| field_archive_restore_cycle_large | 2.7 / 3.81 |
| field_archive_restore_cycle_small | 2.7 / 7.28 |
| openapi_read | 1.03 / 3.54 |
| auth_gate_probes | 2 / 2.97 |
| rate_limit_on | 0.23 / 0.51 |
| delete_entries | 0.49 / 0.82 |
| trash_list | 0.97 / 1.48 |
| admin_trash | 2.01 / 2.49 |
| restore_entries | 0.44 / 0.77 |
| list_drafts_search | 0.56 / 1.01 |
| login_rate_limit | 32.27 / 33.23 |

## Run metadata

| Run | Runtime | vCPUs | Peak RSS (MB) | Wall (s) |
| --- | --- | ---: | ---: | ---: |
| node-1cpu | v24.22.1 | 1 | 264 | 12 |
