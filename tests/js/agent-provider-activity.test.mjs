/** What the provider's program says beside its steps: that nobody answers there, and that another model did. */
import { expect, it } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

function setup(settings = { model_id: 'plan:claude:opus', label: 'Claude Opus 5.6' }) {
  const { window, document } = loadScripts(['static/js/agent-activity.js'], { body: '<div id="host"></div>',
    before(win) {
      win.App = { t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]), connect: { PROVIDERS: { claude: { name: 'Claude' } } } };
    } });
  const host = document.getElementById('host'), events = [], { agentActivity } = window.App;
  return { host, activity: agentActivity, status: (status, id = 'retry') => agentActivity.receive(events, { version: 1, kind: 'status', id: `r/${id}`, status }),
    tool: () => agentActivity.receive(events, { version: 1, kind: 'tool', id: 'r/tool-1', name: 'web_search', status: 'running' }),
    line: () => { agentActivity.render(host, { running: true, status: 'running', events, elapsedMs: 60000, settings }); return host.querySelector('.agent-current-status')?.textContent; } };
}

it('says that the provider does not answer, and takes it back when it does', () => {
  // A line stays for a moment before the next one, so each state has a view of its own.
  const shown = (...steps) => {
    const run = setup();
    for (const step of steps) step === 'tool' ? run.tool() : run.status(step);
    return run.line();
  };
  expect(shown('retrying')).toBe('Claude isn’t responding. Trying again…');
  expect(shown('retrying', 'working')).not.toContain('responding');
  expect(shown('retrying', 'tool')).not.toContain('responding');
  expect(shown('retrying', 'tool', 'retrying')).toContain('responding');
});

it.each(['unavailable', 'declined'])('names the model that answered instead, also after the end: %s', why => {
  const { host, activity } = setup();
  const settings = { model_id: 'plan:claude:opus', label: 'Claude Opus 5.5', answered_model: 'claude-opus-5-5', rerouted: { from: 'Claude Opus 5.6', to: 'Claude Opus 5.5', why } };
  activity.renderTurn(host, { status: 'completed', agent_activity: [], consensus: 'Done.', agent_settings: settings });
  expect(host.querySelector('.agent-activity-after').textContent).toContain('answered by Claude Opus 5.5');
  expect(host.textContent).toContain(why === 'declined' ? 'The safeguards of Claude Opus 5.6 stopped it, so Claude Opus 5.5 answered.' : 'Claude Opus 5.6 isn’t available in your plan right now, so Claude Opus 5.5 answered.');
});

it("an announced fallback did not answer a failed call", () => {
  const { host, activity } = setup();
  const agent_settings = { model_id: "plan:claude:opus", label: "Claude Opus 5.6", rerouted: { from: "Claude Opus 5.6", to: "Claude Opus 5.4" } };
  activity.renderTurn(host, { status: "failed", agent_activity: [], consensus: "", agent_settings });
  expect(host.textContent).not.toMatch(/answered|5\.4|5\.6/);
});
