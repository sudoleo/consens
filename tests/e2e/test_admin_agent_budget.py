"""Admin budget save/reset through the real module with isolated HTTP fixtures."""
import os
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_phase4_frontend import FIREBASE_APP_STUB, FIREBASE_AUTH_STUB, _json, phase4_server


@pytest.mark.parametrize('width', [1280, 390, 320])
def test_admin_agent_budget_save_and_reset(browser, phase4_server, width):
    context = browser.new_context(viewport={'width': width, 'height': 900})
    context.add_init_script('window.__E2E_INITIAL_UID = "admin";')
    context.route('https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js',
                  lambda route: route.fulfill(content_type='application/javascript', body=FIREBASE_APP_STUB))
    context.route('https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js',
                  lambda route: route.fulfill(content_type='application/javascript', body=FIREBASE_AUTH_STUB))
    context.route('https://cloud.umami.is/**', lambda r: r.fulfill(content_type='application/javascript', body=''))
    page = context.new_page()
    errors, writes = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    # Micro-euros, as the API speaks them; the fields show euros.
    estimates = {'compare': 60000, 'consensus': 100000, 'deep_think': 400000}
    state = {'tier_limits': {'free': 1000000, 'plus': 2500000, 'pro': 5000000, 'admin': 5000000},
             'run_estimates': {tier: dict(estimates) for tier in ('free', 'plus', 'pro', 'admin')},
             'revision': 0, 'reset_epoch': ''}
    def handle(route):
        assert route.request.headers['authorization'] == 'Bearer token-admin'
        if route.request.method != 'GET':
            body = route.request.post_data_json
            writes.append((route.request.method, body))
            assert body['revision'] == state['revision']
            state['revision'] += 1
            if route.request.method == 'PUT':
                state['tier_limits'] = body['tier_limits']
                state['run_estimates'] = body['run_estimates']
            else:
                state.update(reset_epoch='a' * 32, reset_at='2026-09-19T12:00:00Z')
        _json(route, {'config': state, 'cache_seconds': 30})
    page.route('**/api/admin/**', lambda r: _json(r, {}))
    page.route('**/api/admin/agent-budget', handle)
    page.route('**/api/admin/agent-budget/reset', handle)
    try:
        page.goto(phase4_server + '/admin#limits', wait_until='domcontentloaded')
        field = page.locator('#budgetLimit-free')
        expect(field).to_have_value('1')
        expect(page.locator('#budgetEstimate-pro-deep_think')).to_have_value('0.4')
        field.fill('0.5')
        expect(page.locator('#adminSavebar')).not_to_have_class('is-dirty')
        page.locator('#saveAgentBudget').click()
        expect(page.locator('#agentBudgetStatus')).to_contain_text('saved')
        page.once('dialog', lambda dialog: dialog.dismiss())
        page.locator('#resetAgentBudgets').click()
        assert len(writes) == 1
        page.once('dialog', lambda dialog: dialog.accept())
        page.locator('#resetAgentBudgets').click()
        expect(page.locator('#agentBudgetStatus')).to_contain_text('All allowances reset')
        expect(field).to_have_value('0.5')
        assert [method for method, _ in writes] == ['PUT', 'POST']
        assert writes[0][1]['revision'] == 0 and writes[0][1]['tier_limits']['free'] == 500000
        assert writes[1][1] == {'revision': 1}
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
        if os.environ.get('AGENT_SCREENSHOTS'):
            target = Path(os.environ['AGENT_SCREENSHOTS']); target.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(target / f'admin-budget-{width}.png'))
        assert not errors
    finally:
        context.close()
