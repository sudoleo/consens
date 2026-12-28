/** Reading the handbook of consens.io is named as such, whichever tool did it. */
import { expect, it } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const after = event => {
  const { window, document } = loadScripts(['static/js/agent-activity.js'], { body: '<div id="host"></div>',
    before(win) { win.App = { t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]) }; } });
  const host = document.getElementById('host');
  window.App.agentActivity.renderTurn(host, { status: 'completed', consensus: 'Done.', agent_settings: {},
    agent_activity: [{ version: 1, kind: 'tool', id: 'r/tool-1', status: 'succeeded', ...event }] });
  return host.textContent;
};

it.each([[{ name: 'read_handbook' }], [{ name: 'read_settings', outcome: 'handbook' }]])('says that the handbook was read: %j', event => {
  expect(after(event)).toContain('Looked it up in the handbook');
});

it('says of the settings what it said before', () => {
  expect(after({ name: 'read_settings' })).not.toContain('handbook');
});
