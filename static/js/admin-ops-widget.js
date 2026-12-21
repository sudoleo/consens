// The owner's iPhone widget (ops_tokens.py, ops_snapshot.py). Inside the
// iPhone app (App.native with "widget-access", native-bridge.js) this page
// mints a token and hands it to the app, which keeps it for its widget;
// the server only ever sees the token's hash as its id, the same the app
// reports back, so the list can mark "this iPhone". In a browser the list
// only revokes.
const LABEL = 'iPhone widget';

function when(value) {
    if (!value) return 'never';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'never'
        : date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function createOpsWidgetPanel(request, native) {
    const state = document.getElementById('opsWidgetState');
    const status = document.getElementById('opsWidgetStatus');
    const list = document.getElementById('opsWidgetTokens');
    const connect = document.getElementById('opsWidgetConnectBtn');
    const disconnect = document.getElementById('opsWidgetDisconnectBtn');
    const bridge = native && typeof native.can === 'function' && native.can('widget-access')
        && typeof native.widgetAccess === 'function' ? native : null;
    // tokens: the server's list (null until it loaded); here: what the app
    // says of this iPhone (null outside the app or until it answered).
    let user = null, generation = 0, busy = false, tokens = null, here = null;

    function say(message, isError) {
        status.textContent = message || '';
        status.className = 'admin-status' + (message ? (isError ? ' error' : ' success') : '');
    }

    // A token the app holds that the server no longer knows was revoked
    // elsewhere: the widget shows "no access" until it is connected again.
    const lost = () => Boolean(here?.connected && tokens && !tokens.some(token => token.id === here.tokenId));

    function render() {
        connect.hidden = !bridge || !here || (here.connected && !lost());
        disconnect.hidden = !bridge || !here?.connected || lost();
        connect.disabled = disconnect.disabled = busy || !user;
        if (bridge) {
            state.textContent = !here ? 'Asking this iPhone…'
                : lost() ? 'The widget on this iPhone lost its access. Show it again to reconnect.'
                    : here.connected ? 'Connected on this iPhone.'
                        : 'Shows answers, accounts, costs and what needs you on this iPhone’s Home and Lock Screen.';
        } else {
            state.textContent = tokens && !tokens.length
                ? 'The widget is connected from inside the consens iPhone app: open this page there.' : '';
        }
        list.innerHTML = '';
        (tokens || []).forEach(token => list.appendChild(row(token)));
    }

    function row(token) {
        const item = document.createElement('div');
        item.className = 'admin-row is-compact';
        const main = document.createElement('div');
        main.className = 'admin-row-main';
        const title = document.createElement('span');
        title.className = 'admin-row-title';
        title.textContent = token.label || LABEL;
        const meta = document.createElement('div');
        meta.className = 'admin-row-meta';
        const facts = [`Created ${when(token.created_at)}`, `Last used ${when(token.last_used_at)}`];
        facts.forEach(text => {
            const fact = document.createElement('span');
            fact.textContent = text;
            meta.appendChild(fact);
        });
        if (here?.connected && here.tokenId === token.id) {
            const mine = document.createElement('span');
            mine.className = 'admin-state is-ok';
            mine.textContent = 'This iPhone';
            meta.appendChild(mine);
        }
        main.append(title, meta);
        const actions = document.createElement('div');
        actions.className = 'admin-row-actions';
        const revoke = document.createElement('button');
        revoke.type = 'button';
        revoke.className = 'admin-btn quiet danger';
        revoke.textContent = 'Revoke';
        revoke.disabled = busy;
        revoke.setAttribute('aria-label', `Revoke ${token.label || LABEL}`);
        revoke.addEventListener('click', () => revokeToken(token));
        actions.appendChild(revoke);
        item.append(main, actions);
        return item;
    }

    async function loadTokens(owner) {
        try {
            const data = await request('GET', '/api/admin/ops-tokens');
            if (owner === generation) tokens = Array.isArray(data.tokens) ? data.tokens : [];
        } catch (error) {
            if (owner === generation) say(error.message, true);
        }
    }

    async function askPhone(owner) {
        if (!bridge) return;
        try {
            const reply = await bridge.widgetAccess({ action: 'status' });
            if (owner === generation) here = { connected: reply.connected === true, tokenId: reply.tokenId || '' };
        } catch {
            if (owner === generation) {
                here = { connected: false, tokenId: '' };
                say('This iPhone did not say whether its widget is connected.', true);
            }
        }
    }

    async function run(work) {
        if (!user || busy) return;
        const owner = generation;
        busy = true;
        say('', false);
        render();
        try {
            await work(owner);
        } finally {
            if (owner === generation) {
                busy = false;
                await loadTokens(owner);
                render();
            }
        }
    }

    connect.addEventListener('click', () => run(async owner => {
        let minted;
        try {
            minted = await request('POST', '/api/admin/ops-tokens', { label: LABEL });
        } catch (error) {
            say(error.message, true);
            return;
        }
        let reply = null;
        try {
            reply = await bridge.widgetAccess({ action: 'connect', token: minted.token });
        } catch {
            reply = null;
        }
        if (reply?.connected === true && reply.tokenId === minted.id) {
            if (owner === generation) {
                here = { connected: true, tokenId: minted.id };
                say('The widget shows on this iPhone. Add it from the Home Screen’s edit mode.', false);
            }
            return;
        }
        // The app does not hold it: a token nobody holds must not stay valid.
        try {
            await request('DELETE', `/api/admin/ops-tokens/${encodeURIComponent(minted.id)}`);
        } catch {
            // The list below still shows it, with Revoke.
        }
        if (owner === generation) say('This iPhone could not keep the widget’s access. Try again.', true);
    }));

    async function disconnectPhone(owner) {
        const tokenId = here?.tokenId;
        try {
            await bridge.widgetAccess({ action: 'disconnect' });
        } catch {
            if (owner === generation) say('This iPhone could not remove the widget’s access. Try again.', true);
            return false;
        }
        if (owner === generation) here = { connected: false, tokenId: '' };
        if (!tokenId || !(tokens || []).some(token => token.id === tokenId)) return true;
        try {
            await request('DELETE', `/api/admin/ops-tokens/${encodeURIComponent(tokenId)}`);
        } catch (error) {
            if (owner === generation) say(`Disconnected here, but the token stays valid: ${error.message}`, true);
            return false;
        }
        return true;
    }

    disconnect.addEventListener('click', () => run(async owner => {
        if (await disconnectPhone(owner) && owner === generation) say('The widget on this iPhone is disconnected.', false);
    }));

    function revokeToken(token) {
        const label = token.label || LABEL;
        if (!window.confirm(`Revoke "${label}"? The widget using it stops showing numbers at once.`)) return;
        return run(async owner => {
            // This iPhone's own token: it lets go of it as well.
            if (bridge && here?.connected && here.tokenId === token.id) {
                if (await disconnectPhone(owner) && owner === generation) say(`${label} revoked.`, false);
                return;
            }
            try {
                await request('DELETE', `/api/admin/ops-tokens/${encodeURIComponent(token.id)}`);
                if (owner === generation) say(`${label} revoked.`, false);
            } catch (error) {
                if (owner === generation) say(error.message, true);
            }
        });
    }

    render();
    return {
        async setUser(uid) {
            generation++;
            const owner = generation;
            user = uid;
            busy = false;
            tokens = here = null;
            say('', false);
            render();
            if (!uid) return;
            await Promise.all([loadTokens(owner), askPhone(owner)]);
            if (owner === generation) render();
        },
    };
}
