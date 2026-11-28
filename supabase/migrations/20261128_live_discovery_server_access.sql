-- Guests access these records through Oriant's cookie-scoped server routes.
-- A browser API key must not bypass that ownership check via PostgREST.
begin;

revoke all privileges on table
  public.organizations,
  public.onboarding_sessions,
  public.onboarding_answers,
  public.system_events,
  public.company_reports,
  public.role_b_handoffs
from public, anon, authenticated;

grant select, insert, update, delete on table
  public.organizations,
  public.onboarding_sessions,
  public.onboarding_answers,
  public.system_events,
  public.company_reports,
  public.role_b_handoffs
to service_role;

commit;
