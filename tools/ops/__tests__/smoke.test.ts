import { describe, expect, it } from 'vitest';
import { defaultTargets, formatSmokeMarkdown, runSmokeSuite } from '../src/smoke-steps.ts';
import { decodeBase32, generateTotp } from '../src/smoke-totp.ts';

const RFC6238_BASE32 = 'GEZDGNBVGY3TQOJQ'.repeat(2);

describe('ops:smoke', () => {
  it('gera código TOTP RFC 6238 consistente (SHA-1, 6 dígitos, 30 s)', () => {
    // Vetor clássico RFC 6238 para segredo ASCII "12345678901234567890" em t=59s.
    expect(decodeBase32(RFC6238_BASE32).toString('ascii')).toBe('12345678901234567890');
    expect(generateTotp(RFC6238_BASE32, 59_000)).toBe('287082');
    expect(generateTotp(RFC6238_BASE32, 1_111_111_109_000)).toBe('081804');
  });

  it('percorre specs 001 a 009 completas (incluindo fallback geo_point, readiness assíncrona e 409 dupla)', async () => {
    const calls: string[] = [];
    let branchAttempt = 0;
    let draftAttempt = 0;
    let readinessChecks = 0;
    const saved: unknown[] = [];

    const fetchFn = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      const key = `${method} ${url.pathname}`;
      calls.push(key);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

      if (url.origin !== 'https://api-stg.koovela.com') return new Response('ok', { status: url.host.startsWith('admin') ? 302 : 200 });
      if (key === 'GET /v1/health') return json({ status: 'ok', checks: [{ name: 'mysql', status: 'ok' }, { name: 'redis', status: 'ok' }] });
      if (key === 'GET /v1/flags') {
        return json({
          version: 'v1',
          flags: {
            'tenancy.business_onboarding': true,
            'catalog.enabled': true,
            'workforce.enabled': true,
            'scheduling.engine': true,
            'scheduling.appointments': true,
          },
        });
      }
      if (key === 'POST /v1/auth/staff/signup') return new Response(null, { status: 202 });
      if (key === 'POST /v1/auth/staff/signup/confirm') return json({ mfa_challenge_id: 'mc-1' });
      if (key === 'POST /v1/auth/staff/mfa/totp/enroll') return json({ secret: RFC6238_BASE32, otpauth_uri: 'otpauth://totp/Koovela:smoke' });
      if (key === 'POST /v1/auth/staff/mfa/totp/confirm') return json({ access_token: 'staff-jwt-1' });
      if (key === 'GET /v1/verticals') return json({ items: [{ vertical_code: 'hair_salon', cluster: 'A' }] });
      if (key === 'GET /v1/slugs/availability') return json({ available: true });
      if (key === 'GET /v1/cep/01310100') return json({ cep: '01310100', street: 'Avenida Paulista', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' });
      if (key === 'POST /v1/onboarding/clients') return json({ tenant_id: 't-1', tenant_state: 'provisioning' }, 202);
      if (key === 'GET /v1/onboarding/progress') return json({ tenant_id: 't-1', tenant_state: 'active' });
      if (key === 'POST /v1/auth/switch-tenant') return json({ access_token: 'staff-jwt-tenant' });
      if (key === 'GET /v1/tenant/terms') return json({ items: [{ document_type: 'terms', version: '1', sha256: 'a'.repeat(64), accepted: false }] });
      if (key === 'POST /v1/tenant/terms') return json({ acceptance_id: 'acc-1' }, 201);
      if (key === 'GET /v1/tenant/businesses') return json({ items: [{ business_id: 'b-1' }] });
      if (key === 'POST /v1/tenant/branches') {
        branchAttempt += 1;
        if (branchAttempt === 1) return json({ code: 'tenancy.geocode_manual_required', detail: 'Marque no mapa' }, 422);
        return json({ branch_id: 'br-1', state: 'draft' }, 201);
      }
      if (key === 'POST /v1/tenant/branches/br-1/state') return json({ branch_id: 'br-1', state: 'active' });
      if (key === 'PUT /v1/tenant/branches/br-1/opening-hours') return json({ version: 1 });
      if (key === 'GET /v1/tenant/catalog/suggestions') return json({ items: [] });
      if (key === 'POST /v1/tenant/catalog/services') return json({ service_id: 'srv-1' }, 201);
      if (key === 'GET /v1/tenant/catalog/services') return json({ items: [{ service_id: 'srv-1' }] });
      if (key === 'POST /v1/tenant/professionals') return json({ professional_id: 'pro-1' }, 201);
      if (key === 'PUT /v1/tenant/professionals/pro-1/services') return json({ items: [] });
      if (key === 'POST /v1/tenant/professionals/pro-1/schedules') return json({ schedule_id: 'sch-1' }, 201);
      if (key === 'PUT /v1/tenant/commission/settings') return json({ version_id: 'cs-1' });
      if (key === 'POST /v1/tenant/commission/rules') return json({ rule_id: 'cr-1' });
      if (key === 'POST /v1/tenant/commission/simulate') return json({ commission_cents: 4000 });
      if (key === 'GET /v1/tenant/businesses/b-1/readiness') {
        readinessChecks += 1;
        return json({ can_publish: readinessChecks >= 2, requirements: [{ key: 'service_published', blocking: true, state: readinessChecks >= 2 ? 'done' : 'pending' }] });
      }
      if (key === 'POST /v1/tenant/businesses/b-1/publish') return json({ state: 'published' });
      if (key.startsWith('GET /v1/public/') && key.endsWith('/availability')) return json({ days: [{ starts: [{ start: '2026-12-09T12:00:00-03:00', professional_ids: ['pro-1'] }] }] });
      if (key.startsWith('GET /v1/public/') && key.endsWith('/professionals')) return json({ items: [{ professional_id: 'pro-1' }] });
      if (key.startsWith('GET /v1/public/')) return json({ ok: true });
      if (key === 'POST /v1/auth/otp/request') return json({ challenge_id: 'otp-1', resend_after_seconds: 60 }, 202);
      if (key === 'POST /v1/auth/otp/verify') return json({ access_token: 'cons-jwt-1' });
      if (key.startsWith('POST /v1/consumer/businesses/')) {
        draftAttempt += 1;
        if (draftAttempt === 1) return json({ appointment_id: 'appt-1', state: 'RASCUNHO' }, 201);
        return json({ code: 'scheduling.slot_taken' }, 409);
      }
      if (key === 'POST /v1/consumer/appointments/appt-1/confirm') return json({ appointment_id: 'appt-1', state: 'CONFIRMADO' });
      if (key === 'GET /v1/consumer/appointments') return json({ items: [{ appointment_id: 'appt-1', state: 'CONFIRMADO' }] });
      if (key === 'GET /v1/tenant/agenda') return json({ appointments: [{ appointment_id: 'appt-1', state: 'CONFIRMADO' }] });
      if (key === 'POST /v1/consumer/appointments/appt-1/cancel') return json({ appointment_id: 'appt-1', state: 'CANCELADO_USUARIO' });
      return json({ error: `unhandled ${key}` }, 500);
    }) as typeof fetch;

    const report = await runSmokeSuite({
      targets: defaultTargets('staging'),
      staff: { email: 'smoke@koovela.test', password: 'SenhaForte!Smoke123' },
      consumerPhone: '+5511999990001',
      runBrowser: true,
      fetchFn,
      sleep: async () => undefined,
      readConfirmToken: async () => 'tok-confirm-12345678901234567890',
      readOtpCode: async () => '123456',
      onStaffBootstrapped: (c) => void saved.push(c),
      checkBrowser: async () => ({ ok: true, detail: '4 páginas ok' }),
    });

    expect(report.steps.filter((s) => s.status === 'fail')).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.artifacts).toMatchObject({
      tenantId: 't-1',
      businessId: 'b-1',
      branchId: 'br-1',
      serviceId: 'srv-1',
      professionalId: 'pro-1',
      appointmentId: 'appt-1',
      manualGeoFallbackUsed: true,
    });
    expect(saved).toHaveLength(1);
    expect(calls.filter((c) => c === 'GET /v1/tenant/businesses/b-1/readiness')).toHaveLength(2);
    const md = formatSmokeMarkdown(report);
    expect(md).toContain('PASS');
    expect(md).not.toContain('SenhaForte');
    expect(md).not.toContain('smoke@koovela.test');
    expect(md).not.toContain('5511999990001');
  });

  it('reutiliza tenant existente via switch-tenant + POST /v1/tenant/businesses e aguarda projeção em /catalog', async () => {
    const calls: string[] = [];
    let catalogPolls = 0;
    let draftAttempt = 0;
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

    const fetchFn = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.origin !== 'https://api-stg.koovela.com') return new Response('ok', { status: 200 });
      const key = `${method} ${url.pathname}`;
      calls.push(key);
      if (key === 'GET /v1/health') return json({ status: 'ok', checks: [{ name: 'mysql', status: 'ok' }] });
      if (key === 'GET /v1/flags') return json({ version: 'v1', flags: { 'tenancy.business_onboarding': true, 'catalog.enabled': true, 'workforce.enabled': true, 'scheduling.engine': true, 'scheduling.appointments': true } });
      if (key === 'POST /v1/auth/staff/login') return json({ mfa_challenge_id: 'mc-2', enrollment_required: false });
      if (key === 'POST /v1/auth/staff/mfa') return json({ access_token: 'jwt-0', active_tenant_id: null, tenants: [{ tenant_id: 't-existing', roles: ['owner'] }] });
      if (key === 'POST /v1/auth/switch-tenant') return json({ access_token: 'jwt-tenant' });
      if (key === 'GET /v1/verticals') return json({ items: [{ vertical_code: 'barbershop', cluster: 'A' }] });
      if (key === 'GET /v1/slugs/availability') return json({ available: true });
      if (key === 'GET /v1/cep/01310100') return json({ street: 'Av Paulista', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' });
      if (key === 'GET /v1/tenant/terms') return json({ items: [] });
      if (key === 'POST /v1/tenant/businesses') return json({ business_id: 'b-2', state: 'draft' }, 201);
      if (key === 'POST /v1/tenant/branches') return json({ branch_id: 'br-2', state: 'active' }, 201);
      if (key === 'PUT /v1/tenant/branches/br-2/opening-hours') return json({ ok: true });
      if (key === 'GET /v1/tenant/catalog/suggestions') return json({ items: [] });
      if (key === 'POST /v1/tenant/catalog/services') return json({ service_id: 'srv-2' }, 201);
      if (key === 'GET /v1/tenant/catalog/services') return json({ items: [{ service_id: 'srv-2' }] });
      if (key === 'POST /v1/tenant/professionals') return json({ professional_id: 'pro-2' }, 201);
      if (key === 'PUT /v1/tenant/professionals/pro-2/services') return json({ ok: true });
      if (key === 'POST /v1/tenant/professionals/pro-2/schedules') return json({ schedule_id: 'sc-2' }, 201);
      if (key === 'PUT /v1/tenant/commission/settings') return json({ ok: true });
      if (key === 'POST /v1/tenant/commission/rules') return json({ rule_id: 'cr-2' });
      if (key === 'POST /v1/tenant/commission/simulate') return json({ commission_cents: 4000 });
      if (key === 'GET /v1/tenant/businesses/b-2/readiness') return json({ can_publish: true, requirements: [] });
      if (key === 'POST /v1/tenant/businesses/b-2/publish') return json({ state: 'published' });
      if (key.startsWith('GET /v1/public/') && key.endsWith('/catalog')) {
        catalogPolls += 1;
        return catalogPolls === 1 ? json({ code: 'platform.not_found' }, 404) : json({ groups: [] });
      }
      if (key.startsWith('GET /v1/public/') && key.endsWith('/professionals')) return json({ items: [{ professional_id: 'pro-2' }] });
      if (key.startsWith('GET /v1/public/') && key.endsWith('/availability')) return json({ days: [{ starts: [{ start: '2026-12-09T12:00:00-03:00', professional_ids: ['pro-2'] }] }] });
      if (key.startsWith('GET /v1/public/')) return json({ ok: true });
      if (key === 'POST /v1/auth/otp/request') return json({ challenge_id: 'otp-2', resend_after_seconds: 60 }, 202);
      if (key === 'POST /v1/auth/otp/verify') return json({ access_token: 'cons-jwt-2' });
      if (key.startsWith('POST /v1/consumer/businesses/')) {
        draftAttempt += 1;
        return draftAttempt === 1 ? json({ appointment_id: 'appt-2', state: 'RASCUNHO' }, 201) : json({ code: 'scheduling.slot_taken' }, 409);
      }
      if (key === 'POST /v1/consumer/appointments/appt-2/confirm') return json({ appointment_id: 'appt-2', state: 'CONFIRMADO' });
      if (key === 'GET /v1/consumer/appointments') return json({ items: [{ appointment_id: 'appt-2', state: 'CONFIRMADO' }] });
      if (key === 'GET /v1/tenant/agenda') return json({ appointments: [{ appointment_id: 'appt-2', state: 'CONFIRMADO' }] });
      if (key === 'POST /v1/consumer/appointments/appt-2/cancel') return json({ appointment_id: 'appt-2', state: 'CANCELADO_USUARIO' });
      return json({ error: `unhandled ${key}` }, 500);
    }) as typeof fetch;

    const report = await runSmokeSuite({
      targets: defaultTargets('staging'),
      staff: { email: 'owner@koovela.test', password: 'pw', totpSecret: RFC6238_BASE32 },
      consumerPhone: '+5511999990001',
      fetchFn,
      sleep: async () => undefined,
      readOtpCode: async () => '123456',
    });

    expect(report.ok).toBe(true);
    expect(calls).not.toContain('POST /v1/onboarding/clients');
    expect(calls).toContain('POST /v1/tenant/businesses');
    expect(catalogPolls).toBe(2);
    expect(report.artifacts).toMatchObject({ tenantId: 't-existing', businessId: 'b-2', appointmentId: 'appt-2' });
  });

  it('falha com diagnóstico claro quando alguma flag global obrigatória está desligada', async () => {
    const fetchFn = (async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.origin !== 'https://api-stg.koovela.com') return new Response('ok', { status: 200 });
      if (url.pathname === '/v1/health') return new Response(JSON.stringify({ status: 'ok', checks: [] }), { status: 200 });
      if (url.pathname === '/v1/flags') return new Response(JSON.stringify({ version: 'v1', flags: { 'tenancy.business_onboarding': false } }), { status: 200 });
      return new Response(JSON.stringify({ code: 'platform.not_found' }), { status: 404 });
    }) as typeof fetch;

    const report = await runSmokeSuite({
      targets: defaultTargets('staging'),
      staff: { email: 's@test', password: 'pw', totpSecret: RFC6238_BASE32 },
      consumerPhone: '+5511999990001',
      fetchFn,
    });
    expect(report.ok).toBe(false);
    const flagStep = report.steps.find((s) => s.name === 'global-flags');
    expect(flagStep?.status).toBe('fail');
    expect(flagStep?.detail).toContain('tenancy.business_onboarding');
  });
});
