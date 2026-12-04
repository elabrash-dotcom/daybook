# Register (cash drawer) matching

StockWise logs every till opening (`cash_drawer_openings`): shift start/end, manual open (with the reason picked), refund, cash sale, repair payment.

- **Sync**: each POS sync (1:00 PM, 6:45 PM, "Sync POS Now") now also sends `drawer_openings` (Part C of the `[CASH_SYNC]` agent instructions) to `/ingest/cash-sync`. Stored in `cash_drawer_events` (MCC Eastern Creek only, unique per StockWise row).
- **Matching**: `cash_apply_drawer_match` links each camera event to the nearest non-sale opening within ±120 s (same clock offset as payment matching). Sale openings are matched through invoices/tickets, not here. Display only: it never changes `match_status`, labels or sale links.
- **Daybook**: Review chip shows `🗄 Shift start · Yusief` instead of "No sale found"; the ⓘ sheet lists nearby openings (linked one first, with reason/note, who, time, gap). List rows and detail show the register opening. Sync result shows "N register openings".
- **Report**: unmatched camera events explained by an opening are listed under "Register openings (not exceptions)" and are no longer exceptions.
- **Deploy order**: migration `20261118_cash_drawer.sql` → gateway (all files) → UI → Agents → Setup → Times → Update (new instructions + schedule prompts).
