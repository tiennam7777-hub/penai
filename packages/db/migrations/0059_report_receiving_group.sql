-- Extend the Orchids catalog only. No reader grant or source pin is automatic.
ALTER TABLE report_read_sources
  DROP CONSTRAINT report_read_sources_check,
  ADD CONSTRAINT report_read_sources_group_collection_check CHECK (
    (collection='orchids' AND group_key IN ('work','five_minute','attendance','transfers','hanoi_work','issues','receiving'))
    OR (collection='dlog' AND group_key IN ('work','five_minute','damaged_plants','attendance','issues'))
  );
