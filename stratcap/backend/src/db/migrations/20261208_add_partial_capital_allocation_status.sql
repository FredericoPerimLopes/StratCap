-- A capital call allocation that is part paid. Development rebuilds the schema on start; run this on any other database.
ALTER TYPE "enum_CapitalAllocations_status" ADD VALUE IF NOT EXISTS 'partial' BEFORE 'paid';
