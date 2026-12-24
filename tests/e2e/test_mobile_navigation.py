"""Mobile reading navigation in the real shell, using isolated fixture answers."""
import io
import re

import pytest
from PIL import Image
from playwright.sync_api import expect

from test_phase4_frontend import _json, _real_firebase_page, phase4_server  # noqa: F401
from test_model_answer_reader import reader_screenshot, seed_insights
from test_agent_chat_frontend import CATALOG


def seed_long_answer(page):
    paragraph = ('Viele Rennradfahrer leben in der Region rund um Monaco. '
                 'Die Strecken führen über La Turbie, Èze und Menton. '
                 'An der Küste und in der Stadt sollte man wegen des Verkehrs vorsichtig sein.')
    seed_insights(page, consensus='\n\n'.join([paragraph] * 18))
    to_top(page)


def to_top(page):
    """An opened chat holds its newest question in place until the reader
    scrolls (chat-scroll.js interrupt); scroll to the top as a reader does."""
    page.evaluate("() => { window.dispatchEvent(new WheelEvent('wheel', {deltaY: -1})); window.scrollTo(0, 0); }")
    page.wait_for_function("() => scrollY === 0")


def with_agent_access(page):
    """Every signed-in account has Agent (users.py); its start screen is the
    hero. Without access an account starts in Compare."""
    page.route('**/user_status', lambda route: _json(route, {'tier': 'free', 'is_pro': False, 'agent_access': True}))
    page.route('**/agent/models', lambda route: _json(route, CATALOG))


# The composer is the raised field (--field = --well).
COMPOSER_SURFACE = {'light': 'rgb(255, 255, 255)', 'dark': 'rgb(22, 22, 22)'}

# iPhone Safari (iOS 26; WebKit LocalFrameView::fixedContainerEdges) paints
# the strips behind its status bar and bottom bar: it hit-tests the middle of
# each edge 4px in, ignoring pointer-events, and walks up to the first fixed or
# sticky box about as wide as the viewport. A box that is not also about as
# tall gives the opaque background met on the way (boxes over 10px tall).
# Without one Safari measures pixels and keeps the result; a viewport-sized
# box or a sidebar keeps the colour from before, so a theme switch left the
# old colour (white under the dark app). Only a page colour counts as fixed.
SAFARI_BAR_COLOURS = """() => {
  const style = document.createElement('style');
  style.textContent = '*,*::before,*::after{pointer-events:auto!important}';
  document.head.append(style);
  try {
    const w = document.documentElement.clientWidth, h = innerHeight;
    const read = y => {
      const colours = new Set();
      for (let el = document.elementFromPoint(w / 2, y); el; el = el.parentElement) {
        const cs = getComputedStyle(el), box = el.getBoundingClientRect();
        if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) continue;
        const wide = box.width >= 0.9 * (w - 8), tall = box.height >= 0.9 * (h - 8);
        if (wide && box.height > 10 && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') colours.add(cs.backgroundColor);
        if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
        if (tall) return 'kept from before (' + el.className + ')';
        if (!wide) continue;
        return colours.size === 1 ? [...colours][0] : [...colours].join(' + ') || 'measured by Safari';
      }
      return 'no fixed box';
    };
    return {top: read(4), bottom: read(innerHeight - 5), page: getComputedStyle(document.body).backgroundColor};
  } finally {
    style.remove();
  }
}"""


@pytest.mark.parametrize('width,theme', [(320, 'light'), (390, 'dark'), (768, 'light'), (1099, 'dark')])
def test_mobile_islands_float_over_the_thread_and_yield_while_reading(browser, phase4_server, width, theme):
    context, page = _real_firebase_page(browser, phase4_server,
        init_script=f"localStorage.setItem('theme','{theme}')")
    try:
        page.set_viewport_size({'width': width, 'height': 820})
        seed_long_answer(page)
        header = page.locator('.app-mobile-header')
        menu = page.get_by_role('button', name='Open sidebar', exact=True)
        expect(menu).to_be_visible()
        expect(menu).to_have_attribute('aria-controls', 'appSidebar')
        assert menu.bounding_box()['width'] >= 44
        assert menu.bounding_box()['height'] >= 44
        assert header.bounding_box()['height'] == 56
        # No bar: the menu and the actions are bare glyphs, as on the
        # desktop; the strip between them belongs to the
        # thread.
        expect(header).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
        islands = page.locator('#toggleSidebarButton, #mobileConversationActions')
        for island in islands.all():
            expect(island).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
            expect(island).to_have_css('box-shadow', 'none')
        expect(menu).to_have_css('border-top-left-radius', '50%')
        expect(page.locator('#mobileConversationActions')).to_have_css('border-top-left-radius', '999px')
        expect(header.locator('#mobileNewRunButton')).to_be_visible()
        expect(header.locator('#mobileNewRunButton')).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
        assert header.locator('#mobileNewRunButton svg').bounding_box()['width']>=20
        # Share lives in the ... menu; New chat and the menu stay.
        expect(header.locator('#consensusShareButton')).to_be_hidden()
        toggle = header.locator('.consensus-actions-toggle')
        expect(toggle).to_be_visible()
        expect(toggle).to_have_attribute('aria-label', 'Share, copy and cite')
        expect(toggle.locator('.more-toggle-icon')).to_be_visible()
        expect(toggle.locator('.quote-toggle-icon')).to_be_hidden()
        expect(page.locator('#runProvenance .consensus-footer-actions')).to_have_count(0)
        title = header.locator('#mobileChatTitle')
        if width <= 640:
            # A phone names the chat in the middle of the screen, one line
            # at 15px (mobile-header.js); only its words take a finger.
            expect(title).to_have_class(re.compile(r'\bis-shown\b'))
            words = title.locator('.app-mobile-title-text')
            expect(words).not_to_be_empty()
            expect(words).to_have_css('font-size', '15px')
            box = words.bounding_box()
            # The middle of the bar (a desktop browser keeps room for its
            # scrollbar beside it; on a phone it is the screen's).
            bar = header.bounding_box()
            middle = bar['x'] + bar['width'] / 2
            assert abs(box['x'] + box['width'] / 2 - middle) <= 1
            assert box['height'] <= 44
            assert page.evaluate('() => !document.querySelector(".app-mobile-header").contains(document.elementFromPoint(80, 28))')
        else:
            expect(title).to_be_hidden()
            assert page.evaluate('() => !document.querySelector(".app-mobile-header").contains(document.elementFromPoint(innerWidth / 2 - 30, 28))')
        buttons=header.locator('button:visible:not(#mobileChatTitle)').all()
        bounds=[button.bounding_box() for button in buttons]
        # Menu, New chat and the answer's actions; no Watch pill (archived).
        assert len(bounds)==3
        assert all(box['width']>=44 and box['height']>=44 for box in bounds)
        assert all(a['x']+a['width']<=b['x']+.5 for a,b in zip(bounds,bounds[1:]))
        assert bounds[-1]['x']+bounds[-1]['width']<=width
        # From the top, the thread starts below the islands.
        to_top(page)
        assert page.locator('.thread-history-turn').first.bounding_box()['y'] >= header.bounding_box()['height']
        # The collapsed composer is a pill of the same material, 52px high
        # up to a phone's 640px (composer.css).
        page.wait_for_function("() => document.body.classList.contains('composer-collapsed') && !document.body.classList.contains('composer-animating') && !document.body.classList.contains('composer-gliding')")
        composer = page.locator('.chat-input-container')
        expect(composer).to_have_css('border-top-left-radius', '26px' if width <= 640 else '25px')
        expect(composer).to_have_css('background-color', COMPOSER_SURFACE[theme])
        assert composer.bounding_box()['height'] <= 52

        fade = "() => getComputedStyle(document.querySelector('.app-mobile-header'), '::before').opacity"
        # Back at the top the fade leaves with a transition; wait for its
        # end instead of reading it mid-way (a nightly run read 0.0018).
        page.wait_for_function(f"() => ({fade})() === '0'")
        page.evaluate('window.scrollTo(0, 900)')
        expect(header).to_be_hidden()
        page.evaluate('window.scrollBy(0, -100)')
        expect(menu).to_be_visible()
        page.wait_for_function('() => Math.abs(document.querySelector(".app-mobile-header").getBoundingClientRect().top) < 1')
        page.wait_for_function(f"() => ({fade})() === '1'")
        assert menu.evaluate('el => {const r=el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}')
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
        reader_screenshot(page, f'mobile-header-reading-{width}-{theme}')
        if width <= 640:
            # A tap on the title goes back to the chat's start.
            title.locator('.app-mobile-title-text').click()
            page.wait_for_function('() => scrollY === 0')
            page.evaluate('window.scrollTo(0, 900)')
            expect(header).to_be_hidden()
            page.evaluate('window.scrollBy(0, -100)')
            expect(menu).to_be_visible()
            page.wait_for_function('() => Math.abs(document.querySelector(".app-mobile-header").getBoundingClientRect().top) < 1')

        menu.click()
        expect(page.locator('#appSidebar')).to_have_class(re.compile(r'\bactive\b'))
        expect(header).to_be_hidden()
        close = page.locator('#sidebarToggleInner')
        if width <= 640:
            # The phone's Chats screen shows no cross: the dim, a swipe or
            # Escape close it; the cross still takes focus as the menu opens.
            expect(close).to_be_focused()
            expect(close).to_have_css('opacity', '0')
            page.keyboard.press('Escape')
        else:
            expect(close).to_be_visible()
            close.click()
        expect(menu).to_be_visible()
        expect(menu).to_be_focused()
        expect(page.locator('#appSidebar')).to_have_attribute('inert', '')

        page.emulate_media(reduced_motion='reduce')
        page.evaluate('window.scrollBy(0, 100)')
        expect(header).to_be_hidden()
        page.keyboard.press('Tab')
        expect(menu).to_be_visible()
        assert float(header.evaluate('el => getComputedStyle(el).transitionDuration.split(",")[0].replace("s", "")')) < .01
    finally:
        context.close()


@pytest.mark.parametrize('width,theme', [(320, 'light'), (390, 'dark'), (640, 'light'), (1099, 'dark')])
def test_guest_navigation_fits_and_auth_dialogs_open(browser, phase4_server, width, theme):
    context, page = _real_firebase_page(browser, phase4_server, initial_uid=None,
        init_script=f"localStorage.setItem('theme','{theme}')")
    try:
        page.set_viewport_size({'width': width, 'height': 820})
        header = page.locator('.app-mobile-header')
        menu = page.locator('#toggleSidebarButton')
        switch = page.locator('#viewSwitch')
        auth = page.locator('#authTopActions')
        login = page.locator('#authTopLoginBtn')
        signup = page.locator('#authTopSignupBtn')
        expect(menu).to_be_visible()
        expect(page.locator('#mobileSidebarViews #viewSwitch')).to_have_count(1)
        expect(switch).not_to_be_in_viewport()
        expect(auth).to_be_visible()
        expect(login).to_be_visible()
        expect(signup).to_be_visible()
        expect(page.locator('#mobileNewRunButton')).to_be_hidden()
        expect(header.locator('#consensusFooterActions')).to_be_hidden()
        bounds = [item.bounding_box() for item in [menu, login, signup]]
        assert bounds[0]['x'] + bounds[0]['width'] <= bounds[1]['x']
        assert bounds[1]['x'] + bounds[1]['width'] <= bounds[2]['x']
        assert bounds[2]['x'] + bounds[2]['width'] <= width
        assert all(item['y'] >= 0 and item['y'] + item['height'] <= header.bounding_box()['height'] for item in bounds)
        assert all(item['height'] >= 44 and item['width'] >= 44 for item in bounds)
        reader_screenshot(page, f'mobile-header-guest-{width}')
        # A guest opens no saved chat and runs no
        # Consensus demo: no answer actions join the auth buttons here.
        signup.click()
        expect(page.locator('#loginModal')).to_be_visible()
        expect(page.locator('#loginForm')).to_have_attribute('data-mode', 'register')
        page.keyboard.press('Escape')
        expect(signup).to_be_focused()
        login.click()
        expect(page.locator('#loginModal')).to_be_visible()
        expect(page.locator('#loginForm')).to_have_attribute('data-mode', 'login')
        page.keyboard.press('Escape')
        expect(login).to_be_focused()
        page.evaluate("() => window.__switchE2EUser('account-a')")
        expect(auth).to_be_hidden()
        expect(page.locator('#mobileNewRunButton')).to_be_visible()
        page.evaluate('() => window.__switchE2EUser(null)')
        expect(signup).to_be_visible()
        expect(page.locator('#mobileNewRunButton')).to_be_hidden()
    finally:
        context.close()


@pytest.mark.parametrize('new_chat', [False, True])
def test_watch_navigation_uses_the_same_mobile_surface(browser, phase4_server, new_chat):
    context, page = _real_firebase_page(browser, phase4_server,
        initial_uid='account-a' if new_chat else None, path='/app/watches')
    try:
        page.set_viewport_size({'width': 390, 'height': 820})
        header = page.locator('.app-mobile-header')
        expect(page.locator('#watchDashboard')).to_be_visible()
        # The page cancels exactly the body's 6px phone sides: it starts at
        # the left edge and never scrolls sideways (a11y audit P8).
        assert page.evaluate("document.getElementById('watchDashboard').getBoundingClientRect().left") == 0
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
        expect(page.locator('#mobileSidebarViews #viewSwitch')).to_have_count(1)
        expect(page.locator('#viewSwitch')).not_to_be_in_viewport()
        expect(page.locator('#toggleSidebarButton')).to_be_visible()
        page.evaluate("""() => {
          const text=document.createElement('p'); text.textContent='A watched question. '.repeat(300);
          document.getElementById('watchDashBody').append(text);
          window.scrollTo(0, 500);
        }""")
        # Watches scroll the document like every page.
        expect(header).to_be_hidden()
        page.evaluate('window.scrollBy(0, -80)')
        expect(header).to_be_visible()
        if new_chat:
            page.locator('#mobileNewRunButton').click()
            expect(page.locator('#questionInput')).to_be_focused()
        else:
            page.locator('#toggleSidebarButton').click()
            expect(page.locator('#mobileSidebarViews #viewSwitch')).to_be_visible()
            page.wait_for_function('() => document.getElementById("appSidebar").getBoundingClientRect().left >= -.5')
            reader_screenshot(page, 'mobile-topbar-sidebar-watches')
            # The drawer shows Watches as a row, the Chat half of the switch
            # is gone there: back to chat is New chat, as in every chat app.
            expect(page.locator('#viewSwitchWatches')).to_have_class(re.compile(r'\bis-active\b'))
            expect(page.locator('#mobileSidebarViews #viewSwitchConsensus')).to_be_hidden()
            page.locator('#newRunButton').click()
        expect(page.locator('#watchDashboard')).to_be_hidden()
        expect(page.locator('#toggleSidebarButton')).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize('width', [390, 1440])
def test_watches_take_the_place_of_an_open_chat(browser, phase4_server, width):
    # In a chat shell.css shows the column as flex: Watches hung below the
    # answer, and on the phone the menu's Watches seemed to do nothing.
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({'width': width, 'height': 820})
        seed_long_answer(page)
        expect(page.locator('body')).not_to_have_class(re.compile(r'\bis-hero\b'))
        page.evaluate('window.scrollTo(0, 600)')
        if width < 1100:
            # Reading down hides the menu island; a little way back shows it.
            # Wait for the hide first: two scrolls in one frame arrive as a
            # single event 520 px down, which hides it.
            expect(page.locator('.app-mobile-header')).to_be_hidden()
            page.evaluate('window.scrollBy(0, -80)')
            expect(page.locator('.app-mobile-header')).to_be_visible()
            page.locator('#toggleSidebarButton').click()
            page.locator('#mobileSidebarViews #viewSwitchWatches').click()
        else:
            page.locator('.sidebar #viewSwitchWatches').click()
        expect(page.locator('#watchDashboard')).to_be_visible()
        expect(page.locator('.container')).to_be_hidden()
        page.wait_for_function("() => document.getElementById('watchDashboard').getBoundingClientRect().top <= 0")
        if width < 1100:
            expect(page.locator('#watchBackToChat')).to_be_hidden()
            page.go_back()
        else:
            page.locator('#watchBackToChat').click()
        expect(page.locator('#watchDashboard')).to_be_hidden()
        expect(page.locator('.container')).to_be_visible()
        if width >= 1100:
            page.wait_for_function('() => Math.abs(scrollY - 600) < 1')
    finally:
        context.close()


def test_a_chat_opened_without_a_click_leaves_watches(browser, phase4_server):
    # Enter or Space on a chat row and Share in its "…" menu open the chat
    # through openBookmark only; it once loaded unseen behind Watches.
    context, page = _real_firebase_page(browser, phase4_server)
    saved_id = 'saved_from_watches'
    turn = {'id': 'c' * 32, 'status': 'completed', 'position': 1, 'question': 'Saved question',
            'mode': 'Standard', 'execution_mode': 'consensus', 'consensus': 'Saved answer', 'sources': [],
            'model_answers': {'OpenAI': {'provider': 'OpenAI', 'model_label': 'Saved OpenAI', 'answer': 'OpenAI answer'}}}
    bookmark = {'id': saved_id, 'query': 'Saved question', 'title': 'Saved', 'mode': 'Standard',
                'chat_id': 'd' * 32, 'responses': {'consensus': 'Saved answer'}}
    try:
        page.route(f'**/bookmarks/{saved_id}/conversation*',
                   lambda route: _json(route, {'chat_id': 'd' * 32, 'turns': [turn], 'has_more': False}))
        page.route(f'**/bookmarks/{saved_id}', lambda route: _json(route, {'bookmark': bookmark}))
        page.evaluate('window.openWatchDashboard()')
        expect(page.locator('#watchDashboard')).to_be_visible()
        page.evaluate('id => window.openBookmark(id)', saved_id)
        expect(page.locator('#watchDashboard')).to_be_hidden()
        expect(page.locator('body')).not_to_have_class(re.compile(r'\bis-watch-view\b'))
        expect(page.locator('#threadAskText')).to_have_text('Saved question')
        expect(page.locator('.container')).to_be_visible()
    finally:
        context.close()


def test_open_mobile_sidebar_survives_the_keyboard_resize(browser, phase4_server):
    # Chrome on Android resizes the layout viewport when the keyboard opens
    # (interactive-widget=resizes-content); typing in the chat search must not
    # snap the sidebar shut. Only crossing the overlay/push breakpoint resets it.
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({'width': 390, 'height': 820})
        sidebar = page.locator('#appSidebar')
        page.locator('#toggleSidebarButton').click()
        expect(sidebar).to_have_class(re.compile(r'\bactive\b'))
        page.set_viewport_size({'width': 390, 'height': 420})
        page.wait_for_timeout(100)
        expect(sidebar).to_have_class(re.compile(r'\bactive\b'))
        page.set_viewport_size({'width': 844, 'height': 390})
        page.wait_for_timeout(100)
        expect(sidebar).to_have_class(re.compile(r'\bactive\b'))
        page.set_viewport_size({'width': 1440, 'height': 900})
        expect(sidebar).not_to_have_class(re.compile(r'\bactive\b'))
    finally:
        context.close()


def test_touch_fields_are_large_enough_that_ios_does_not_zoom(browser, phase4_server):
    # iOS Safari zooms into any focused field below 16px and stays zoomed.
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True)
    try:
        page.set_viewport_size({'width': 390, 'height': 820})
        assert page.evaluate("matchMedia('(hover: none) and (pointer: coarse)').matches")
        sizes = page.evaluate("""() => ['#chatSearch', '#questionInput', '#feedbackForm textarea', '#feedbackForm input[type=email]']
          .map(selector => document.querySelector(selector)).filter(Boolean)
          .map(el => parseFloat(getComputedStyle(el).fontSize))""")
        assert len(sizes) >= 2 and min(sizes) >= 16, sizes
    finally:
        context.close()
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({'width': 1280, 'height': 820})
        # A mouse keeps the compact sidebar search.
        assert page.evaluate("parseFloat(getComputedStyle(document.getElementById('chatSearch')).fontSize)") < 16
    finally:
        context.close()


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_menu_island_carries_the_watches_hint_until_watches_opens(browser, phase4_server, theme):
    context, page = _real_firebase_page(browser, phase4_server,
        init_script=f"localStorage.setItem('theme','{theme}');localStorage.setItem('consensio.watchViewSwitchHint.seen.v1','true')")
    try:
        page.set_viewport_size({'width': 390, 'height': 820})
        dot = "() => getComputedStyle(document.getElementById('toggleSidebarButton'), '::after').content"
        assert page.evaluate(dot) == 'none'
        page.evaluate("document.getElementById('viewSwitchWatches').classList.add('has-watch-pulse')")
        assert page.evaluate(dot) != 'none'
        mark = """id => {
          const style = getComputedStyle(document.getElementById(id), '::after');
          return [style.backgroundColor, style.width, style.height];
        }"""
        color, width, height = page.evaluate(mark, "toggleSidebarButton")
        assert width == height == "7px"
        assert color == page.evaluate("""() => {
          const probe = document.createElement('span');
          probe.style.backgroundColor = 'var(--watch-hint)';
          document.body.append(probe);
          const expected = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return expected;
        }""")
        page.locator('#toggleSidebarButton').click()
        expect(page.locator('#mobileSidebarViews #viewSwitchWatches')).to_be_visible()
        assert page.evaluate("getComputedStyle(document.getElementById('viewSwitchWatches'), '::after').content") != 'none'
        assert page.evaluate(mark, "viewSwitchWatches")[0] == color
        # Popovers of the islands sit above the fade but never above the
        # open sidebar that covers the islands.
        page.evaluate("""() => { const probe = document.createElement('span');
          probe.className = 'consensus-actions-menu open'; probe.id = 'menuProbe'; probe.textContent = 'Share publicly';
          document.body.append(probe); }""")
        expect(page.locator('#menuProbe')).to_be_hidden()
        page.evaluate("document.getElementById('menuProbe').remove()")
        reader_screenshot(page, 'mobile-sidebar-watches-hint')
        page.locator('#viewSwitchWatches').click()
        expect(page.locator('#watchDashboard')).to_be_visible()
        assert page.evaluate(dot) == 'none'
    finally:
        context.close()


@pytest.mark.parametrize('width', [390, 1440])
def test_one_line_thread_composer_is_a_pill(browser, phase4_server, width):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=with_agent_access)
    try:
        page.set_viewport_size({'width': width, 'height': 820})
        composer = page.locator('.chat-input-container')
        # A desktop's start screen keeps its box; a phone's empty start field
        # is already the chat's pill (52px, composer.css).
        pill = '26px' if width <= 640 else '25px'
        expect(composer).to_have_css('border-top-left-radius', '26px')
        if width == 1440:
            # Beyond this breakpoint the field grows continuously with the column.
            page.set_viewport_size({'width': 1441, 'height': 820})
            page.wait_for_function('() => innerWidth === 1441')
            radius = composer.evaluate('el => parseFloat(getComputedStyle(el).borderTopLeftRadius)')
            assert 26 <= radius < 26.1
            page.set_viewport_size({'width': width, 'height': 820})
        seed_long_answer(page)
        page.wait_for_function("() => !document.body.classList.contains('composer-animating') && !document.body.classList.contains('composer-gliding')")
        expect(composer).to_have_css('border-top-left-radius', pill)
        page.wait_for_function("() => !document.getAnimations().some(animation => animation.playState === 'running'"
                               " && animation.effect?.getComputedTiming().iterations !== Infinity)")
        box = composer.bounding_box()
        attach = page.locator('#attachTrigger').bounding_box()
        # Its ends are concentric with (+): the same 7px all round.
        assert abs((attach['x'] - box['x']) - (attach['y'] - box['y'])) <= 1
        assert box['height'] <= 52
        reader_screenshot(page, f'thread-composer-pill-{width}')
        if width >= 1100:
            page.locator('#questionInput').fill('first line\nsecond line\nthird line')
            expect(composer).to_have_class(re.compile(r'\bis-multiline\b'))
            expect(composer).to_have_css('border-top-left-radius', '20px')
        else:
            page.locator('#questionInput').click()
            expect(page.locator('body')).not_to_have_class(re.compile(r'\bcomposer-collapsed\b'))
            page.wait_for_function("() => !document.body.classList.contains('composer-animating') && !document.body.classList.contains('composer-gliding')")
            expect(composer).to_have_css('border-top-left-radius', '20px')
    finally:
        context.close()


def test_sidebar_watches_above_projects_fold_open_and_clear_at_logout(browser, phase4_server):
    def setup(page):
        with_agent_access(page)
        page.route('**/bookmarks?*', lambda route: _json(route, {
            'projects': [{'id': 'a' * 32, 'name': 'Project A'}], 'bookmarks': [], 'next_cursor': None,
        }))
        page.route('**/api/my/watches', lambda route: _json(route, {'watches': [], 'archived': True}))
        page.route('**/api/my/telegram', lambda route: _json(route, {'telegram': {}}))
        watches = [
            {'id': 'w1', 'chat_id': 'a' * 32, 'task': 'Memory prices', 'status': 'active', 'interval': 'daily'},
            {'id': 'w2', 'chat_id': 'b' * 32, 'task': 'New models', 'status': 'active', 'interval': 'weekly'},
            {'id': 'w3', 'chat_id': 'c' * 32, 'task': 'Old report', 'status': 'done', 'interval': 'daily'},
        ]
        page.route('**/agent/watches', lambda route: _json(route, {
            'watches': watches, 'active_count': 2, 'active_limit': 5, 'intervals': ['daily', 'weekly'],
        }))

    context, page = _real_firebase_page(browser, phase4_server, before_goto=setup)
    try:
        rows = page.locator('.sidebar-watch-row')
        expect(rows.locator('span')).to_have_text(['Memory prices', 'New models'])
        expect(rows.locator('small')).to_have_text(['Daily', 'Weekly'])
        project = page.locator('.chat-projects-heading .projects-toggle span').first
        expect(project).to_be_visible()
        assert rows.last.bounding_box()['y'] < project.bounding_box()['y']
        assert abs(page.locator('#viewSwitchWatches span').bounding_box()['x'] - project.bounding_box()['x']) < 1
        add = page.locator('#sidebarWatchAdd')
        assert abs(add.bounding_box()['x'] - page.locator('.chat-projects-add').bounding_box()['x']) < 1
        fold = page.locator('#sidebarWatchFold')
        fold.click()
        expect(fold).to_have_attribute('aria-expanded', 'false')
        expect(fold.locator('.chevron')).to_be_visible()
        expect(rows.first).to_be_hidden()
        expect(project).to_be_visible()
        add.click()
        expect(page.locator('.watch-sheet .wc-task')).to_be_visible()
        page.keyboard.press('Escape')
        fold.press('Enter')
        rows.first.click()
        expect(page.locator('dialog.wd-detail')).to_contain_text('Memory prices')
        page.keyboard.press('Escape')
        page.evaluate('() => window.__switchE2EUser(null)')
        expect(rows).to_have_count(0)
        expect(fold).to_be_hidden()
    finally:
        context.close()


@pytest.mark.parametrize('collapsed', [False, True])
def test_desktop_watch_switch_returns_to_the_draft(browser, phase4_server, collapsed):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        draft = page.locator('#questionInput')
        draft.fill('Which of these routes is shorter?')
        watch = page.locator('#viewSwitchWatches')
        back = page.locator('#watchBackToChat')
        expect(back).to_be_hidden()
        expect(page.locator('#desktopSidebarViews #viewSwitchWatches svg')).to_be_visible()
        expect(page.locator('#sidebarWatchFold')).to_be_hidden()
        if collapsed:
            page.locator('#sidebarToggleInner').click()
            expect(page.locator('.app-mobile-header > #viewSwitch')).to_be_visible()
        watch.press('Enter')
        expect(page.locator('#watchDashboard')).to_be_visible()
        expect(watch).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('#viewSwitchConsensus')).to_be_hidden()
        expect(back).to_have_accessible_name('Back to chat')
        expect(back).to_be_focused()
        edge = page.locator('#toggleSidebarButton' if collapsed else '#appSidebar').bounding_box()
        assert back.bounding_box()['x'] >= edge['x'] + edge['width']
        back.click()
        expect(page.locator('#watchDashboard')).to_be_hidden()
        expect(back).to_be_hidden()
        expect(watch).to_be_focused()
        expect(page).to_have_url(phase4_server + '/app')
        expect(draft).to_be_visible()
        expect(draft).to_have_value('Which of these routes is shorter?')
    finally:
        context.close()


def test_desktop_sidebar_controls_keep_their_original_layout(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server)
    try:
        page.set_viewport_size({'width': 1440, 'height': 900})
        expect(page.locator('.app-mobile-header')).to_have_css('display', 'contents')
        expect(page.locator('#mobileNewRunButton')).to_be_hidden()
        expect(page.locator('#runProvenance #consensusFooterActions')).to_have_count(1)
        expect(page.locator('#toggleSidebarButton')).to_be_hidden()
        page.locator('#sidebarToggleInner').click()
        expect(page.locator('#toggleSidebarButton')).to_be_visible()
        expect(page.locator('.app-nav-float')).to_have_css('position', 'fixed')
        page.locator('#toggleSidebarButton').click()
        expect(page.locator('#sidebarToggleInner')).to_be_visible()
    finally:
        context.close()


# Search, group words and chat titles share an edge. The actions live below
# the list and stay in reach when it scrolls.
DRAWER_EDGES = """() => {
  const box = selector => document.querySelector(selector).getBoundingClientRect();
  // Where an element's words start: inside its padding.
  const text = selector => {
    const el = document.querySelector(selector);
    return Math.round(el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
  };
  const glyph = box('.sidebar-search-icon');
  return {
    glyphs: ['#bookmarksContainer .chat-list-heading', '#bookmarksContainer .bookmark > p', '.sidebar-footer-meta > a'].map(text),
    searchGlyph: Math.round(glyph.left + glyph.width / 2 - 11),
    searchText: text('#chatSearch'),
    rows: ['#newRunButton', '#mobileSidebarViews #viewSwitchWatches', '#editSystemPromptBtn']
      .map(selector => Math.round(box(selector).height)),
  };
}"""


@pytest.mark.parametrize('width,theme', [(320, 'light'), (390, 'dark')])
def test_phone_drawer_ends_with_settings_and_settings_holds_the_account(browser, phase4_server, width, theme):
    """Settings, Watches and New chat share a single bottom row.
    Settings opens on one-line rows, the
    account first; Account holds the plan, the allowance, the archive and
    Log out. The legal line stays in a browser's drawer, not in the app's."""
    context, page = _real_firebase_page(browser, phase4_server, before_goto=with_agent_access,
        init_script=f"localStorage.setItem('theme','{theme}')")
    try:
        page.set_viewport_size({'width': width, 'height': 820})
        page.route('**/bookmarks?*', lambda r: _json(r, {'bookmarks': [
            {'id': 'first', 'title': 'Where does the race start?', 'query': 'Where does the race start?', 'mode': 'Agent'}],
            'pinned': [], 'next_cursor': None}))
        page.evaluate('() => window.loadBookmarks()')
        page.locator('#toggleSidebarButton').click()
        # Measured at rest, once the drawer has slid in.
        page.wait_for_function("() => Math.abs(document.getElementById('appSidebar').getBoundingClientRect().left) < .01")
        expect(page.locator('#bookmarksContainer .bookmark > p').first).to_be_visible()
        for hidden in ('#accountIdentity', '#emailIcon', '#quotaTrigger', '#drawerLoginButton'):
            expect(page.locator(hidden)).to_be_hidden()
        settings = page.locator('#editSystemPromptBtn')
        expect(settings).to_have_accessible_name('Settings')
        expect(page.locator('#viewSwitchWatches')).to_have_accessible_name('Watches')
        edges = page.evaluate(DRAWER_EDGES)
        assert len(set(edges['glyphs'] + [edges['searchGlyph']])) == 1 and edges['glyphs'][0] == 20, edges
        assert edges['searchText'] == 56, edges
        assert edges['rows'] == [46, 44, 44], edges
        new_chat = page.locator('.sidebar-footer-row #newRunButton').bounding_box()
        watch = page.locator('.sidebar-footer-row #viewSwitchWatches').bounding_box()
        gear = settings.bounding_box()
        # The German name is the longer one and keeps the line as well.
        page.evaluate("() => { document.querySelector('#newRunButton span').textContent = 'Neuer Chat'; }")
        german = page.locator('#newRunButton').bounding_box()
        # Safari sets the words a fraction wider: past the 8px gap it needs air.
        assert german['y'] == new_chat['y'] and german['x'] - watch['x'] - watch['width'] >= 9, (watch, german)
        assert gear['x'] + gear['width'] <= watch['x'] < watch['x'] + watch['width'] <= new_chat['x']
        assert abs(gear['y'] - new_chat['y']) <= 1 and gear['y'] == watch['y']
        listing = page.locator('.sidebar-content').bounding_box()
        assert new_chat['y'] >= listing['y'] + listing['height']
        legal = page.locator('.sidebar-footer-meta')
        expect(legal).to_be_visible()
        page.evaluate("() => document.documentElement.classList.add('native-app')")
        expect(legal).to_be_hidden()
        reader_screenshot(page, f"drawer-{width}-{theme}")
        page.evaluate("() => document.documentElement.classList.remove('native-app')")

        settings.click()
        dialog = page.locator('#systemPromptModal .settings-modal-content')
        expect(dialog).to_have_attribute('data-settings-level', '0')
        rows = ['#settingsAccountRow', '#settingsTabAgent', '#settingsTabMemory', '#settingsTabConnections',
                '#settingsTabDisplay', '#settingsSharedLinksRow', '#settingsHelpRow', '#settingsFeedbackRow',
                '#settingsWebsiteRow']
        for selector in rows:
            expect(page.locator(selector)).to_be_visible()
        heights = page.evaluate("""rows => rows.map(selector => Math.round(document.querySelector(selector)
          .getBoundingClientRect().height))""", rows)
        # One line each: the account a little taller for its monogram.
        assert heights[0] == 64 and all(height == 52 for height in heights[1:]), heights
        expect(page.locator('#settingsTabDisplay .settings-nav-value')).to_have_text('Dark' if theme == 'dark' else 'Light')
        expect(page.locator('#settingsTabAgent .settings-nav-value')).to_have_text('')
        expect(page.locator('#settingsWebsiteRow .settings-row-external')).to_be_visible()
        expect(page.locator('#settingsWebsiteRow .settings-row-chevron')).to_have_count(0)
        expect(page.locator('#systemPromptModal .settings-legal a')).to_have_count(3)
        page.locator('#systemPromptModal .settings-legal').scroll_into_view_if_needed()
        expect(page.locator('#systemPromptModal .settings-legal')).to_be_visible()
        no_overflow = page.evaluate("""() => [...document.querySelectorAll('#systemPromptModal .settings-side :is(.settings-nav-name, .settings-account-name, .settings-nav-value)')]
          .filter(el => el.offsetParent && el.scrollWidth > el.clientWidth + 1).map(el => el.textContent)""")
        assert no_overflow == [], no_overflow

        page.locator('#settingsAccountRow').click()
        expect(dialog).to_have_attribute('data-settings-level', '1')
        for selector in ('#settingsAccountIdentity', '#settingsPlanRow', '#settingsArchiveRow', '#settingsLogoutRow',
                         '[data-settings-open-page="settingsQuota"]', '#deleteAccountSetting'):
            expect(page.locator(selector)).to_be_visible()
        page.evaluate("""() => window.App.renderUsageDisplay({token_budget: {
            limit: 660000, used: 250800, estimated: 0, reserved: 0, remaining: 409200,
            revision: 3, day: '2099-01-01', run_estimates: {compare: 32000, consensus: 55000, deep_think: 150000}}})""")
        quota = page.locator('[data-settings-open-page="settingsQuota"]')
        expect(quota).to_contain_text('62%')
        quota.click()
        expect(dialog).to_have_attribute('data-settings-level', '2')
        expect(page.locator('#settingsQuota .limit-left')).to_have_text('62% left')
        bar_width = page.locator('#settingsQuota .limit-bar').evaluate('el => el.clientWidth')
        assert 0 < bar_width <= width - 32
        page.locator('#settingsBackButton').click()
        page.locator('#settingsArchiveRow').click()
        expect(page.locator('#chatArchiveDialog')).to_be_visible()
        page.keyboard.press('Escape')
        expect(page.locator('#chatArchiveDialog')).to_be_hidden()
        expect(page.locator('#settingsArchiveRow')).to_be_focused()
    finally:
        context.close()


@pytest.mark.parametrize("width", [390, 1280])
def test_settings_search_leads_to_account_actions_without_running_them(browser, phase4_server, width):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=with_agent_access)
    try:
        page.set_viewport_size({"width": width, "height": 820})
        phone = width <= 640
        if phone:
            page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        search = page.locator("#settingsSearch")
        search.fill("konto")
        hits = page.locator("#settingsHits .settings-hit")
        if phone:
            expect(page.locator("#settingsHits .settings-hit-section")).to_have_text("Account")
            expect(hits.first).to_have_text("Plan")
            expect(hits).to_contain_text(["Limits", "Archived chats", "Log out", "Delete account"])
            search.press("Escape")
            expect(hits).to_have_count(0)
            expect(page.locator("#settingsAccountRow")).to_be_visible()
            search.fill("openrouter")
            expect(hits).to_have_text(["OpenRouter"])
        else:
            for selector in ("#settingsPlanRow", "#settingsQuota", "#settingsArchiveRow", "#settingsLogoutRow"):
                expect(page.locator(selector)).to_be_visible()

        search.fill("archiv")
        search.press("Enter")
        expect(page.locator("#settingsArchiveRow")).to_be_visible()
        expect(page.locator("#chatArchiveDialog")).to_be_hidden()
        if phone:
            page.locator("#settingsBackButton").click()
            expect(search).to_have_value("archiv")
            expect(hits).to_have_text(["Archived chats"])
        else:
            expect(page.locator("#settingsArchiveRow")).to_be_focused()
            search.fill("logout")
            search.press("Enter")
            expect(page.locator("#settingsLogoutRow")).to_be_focused()
    finally:
        context.close()


def test_native_phone_keeps_the_thread_behind_the_field_and_project_actions_within_reach(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=with_agent_access, has_touch=True,
        init_script="""window.consensNative = {version: 1, capabilities: ['save-file']};
          window.webkit = {messageHandlers: {consens: {postMessage: async () => ({ok:true})}}};""")
    try:
        page.set_viewport_size({'width': 390, 'height': 820})
        seed_long_answer(page)
        page.wait_for_function("() => document.body.matches('.composer-collapsed:not(.composer-gliding, .composer-animating)')")
        expect(page.locator('html.native-app .input-section')).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
        assert page.locator('.chat-input-container').evaluate(
            "el => getComputedStyle(el).backgroundColor.endsWith('0.93)')")
        reader_screenshot(page, 'native-thread')
        page.locator('#toggleSidebarButton').tap()
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().left >= -.5")
        page.evaluate("""async () => {
            await App.chatProjects.adopt([{id:'p_aaaaaaaaaaaa',name:'Pelikan Test'}]);
            App.chatList.sync();
        }""")
        project = page.locator('.chat-project-toggle')
        expect(project).to_be_visible()
        add = page.locator('.chat-projects-add')
        expect(add.locator('svg')).to_be_visible()
        assert min(add.bounding_box()['width'], add.bounding_box()['height']) >= 44
        expect(page.locator('.chat-project .bookmark-menu-button')).to_have_css('opacity', '0')
        reader_screenshot(page, 'native-projects')
        project.dispatch_event('pointerdown', {'pointerType': 'touch', 'isPrimary': True, 'pointerId': 4})
        create = page.locator('.bookmark-menu [data-action="create"]')
        expect(create).to_be_visible()
        project.dispatch_event('pointercancel', {'pointerType': 'touch', 'pointerId': 4})
        create.tap()
        expect(page.locator('.chat-project.is-draft input')).to_be_focused()
    finally:
        context.close()


def test_guest_phone_drawer_names_its_destinations_above_log_in(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, initial_uid=None)
    try:
        page.set_viewport_size({'width': 390, 'height': 820})
        page.locator('#toggleSidebarButton').click()
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().left >= -.5")
        login = page.locator('#drawerLoginButton')
        settings = page.locator('#editSystemPromptBtn')
        expect(login).to_be_visible()
        expect(settings).to_be_visible()
        expect(settings.locator('.guest-settings-label')).to_be_visible()
        expect(page.locator('#viewSwitchWatches span')).to_be_visible()
        ids = page.locator('.sidebar-footer-row button:visible').evaluate_all("buttons => buttons.map(b => b.id)")
        assert ids == ['newRunButton', 'viewSwitchWatches', 'editSystemPromptBtn', 'drawerLoginButton']
        assert login.bounding_box()['y'] >= settings.bounding_box()['y'] + settings.bounding_box()['height']
        settings.click()
        expect(page.locator('#settingsGuestRow')).to_be_visible()
        expect(page.locator('#settingsAccountRow')).to_be_hidden()
        expect(page.locator('#settingsSharedGroup')).to_be_hidden()
        expect(page.locator('#settingsFeedbackRow')).to_be_visible()
    finally:
        context.close()


def test_mobile_actions_keep_dialogs_focus_and_new_chat_behavior(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=with_agent_access)
    try:
        page.set_viewport_size({'width':390,'height':820})
        seed_insights(page)
        # A prepared result makes the confirmation actionable without a network request.
        page.evaluate("window.App.state.set('lastShareResultId', 'ready', 'share')")
        header=page.locator('.app-mobile-header')
        cite=header.locator('.consensus-actions-toggle')
        menu=page.locator('#consensusActionsMenuGlobal')
        expect(header.locator('#consensusShareButton')).to_be_hidden()
        # Share lives in the ... menu and opens the same dialog; focus comes
        # back to the toggle the way it went.
        cite.click()
        share_item=menu.get_by_role('menuitem', name='Share publicly')
        expect(share_item).to_be_visible()
        assert menu.get_by_role('menuitem').all()[0].text_content().strip() == 'Share publicly'
        share_item.click()
        expect(menu).to_be_hidden()
        expect(page.locator('#shareModal')).to_be_visible()
        expect(page.locator('#shareModalTitle')).to_be_focused()
        expect(page.locator('#shareModal .sheet-grip')).to_have_css('outline-style', 'none')
        reader_screenshot(page, "mobile-share")
        page.keyboard.press('Shift+Tab')
        expect(page.locator('#closeShareModal')).to_be_focused()
        page.keyboard.press('Escape')
        expect(cite).to_be_focused()
        cite.click()
        expect(menu).to_be_visible()
        # On a phone the menu is the bottom sheet (popover.js): across the
        # width, flush with the bottom edge, over everything once it is in.
        # Measured against its scrim, which covers the screen: desktop
        # Chromium keeps a scrollbar a phone does not have.
        expect(menu).to_have_attribute('data-sheet', 'in')
        page.wait_for_function("() => !document.getElementById('consensusActionsMenuGlobal').getAnimations().length")
        box=menu.bounding_box()
        screen=page.locator('.sheet-scrim').bounding_box()
        assert screen['x']==0 and screen['width']>=379 and abs(screen['y']+screen['height']-820)<=1
        assert box['x']==0 and box['width']==screen['width']
        assert abs(box['y']+box['height']-(screen['y']+screen['height']))<=1
        assert share_item.evaluate('el => {const r=el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}')
        reader_screenshot(page,'mobile-topbar-cite')
        page.keyboard.press('Escape')
        expect(menu).to_be_hidden()
        expect(cite).to_be_focused()
        page.evaluate('window.__mobileActions=document.getElementById("consensusFooterActions")')
        page.set_viewport_size({'width':1440,'height':900})
        footer_share=page.locator('#runProvenance #consensusShareButton')
        expect(footer_share).to_be_visible()
        # The footer keeps its own Share and "Cite"; the menu does not repeat it.
        desktop_cite=page.locator('#runProvenance .consensus-actions-toggle')
        expect(desktop_cite).to_have_attribute('aria-label', 'Citation and copy options')
        desktop_cite.click()
        expect(menu).to_be_visible()
        expect(share_item).to_be_hidden()
        page.keyboard.press('Escape')
        page.set_viewport_size({'width':390,'height':820})
        expect(cite).to_be_visible()
        assert page.evaluate('__mobileActions===document.getElementById("consensusFooterActions")')
        page.evaluate('window.__previousMobileRun=App.runRegistry.visible()')
        header.locator('#mobileNewRunButton').click()
        expect(page.locator('body')).to_have_class(re.compile(r'\bis-hero\b'))
        expect(page.locator('#questionInput')).to_have_value('')
        expect(page.locator('#questionInput')).to_be_focused()
        expect(header.locator('#consensusFooterActions')).to_be_hidden()
        assert page.evaluate('App.runRegistry.visible() === null')
        page.wait_for_function('() => {const r=document.querySelector(".chat-input-container").getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth+1;}')
        page.wait_for_function('() => [document.querySelector(".container"),document.querySelector(".input-section")].every(el => !el.getAnimations().some(animation => animation.playState === "running"))')
        reader_screenshot(page,'mobile-topbar-new-chat')
    finally:
        context.close()


# Safari on iOS keeps the layout viewport under the keyboard and only shrinks
# and pans the visual viewport. Chromium cannot open a virtual keyboard, so
# the test stands in a visual viewport that reports what Safari reports.
FAKE_VISUAL_VIEWPORT = """(() => {
  const viewport = new EventTarget();
  Object.assign(viewport, {offsetTop: 0, offsetLeft: 0, pageLeft: 0, scale: 1, width: 390, height: 820});
  Object.defineProperty(viewport, 'pageTop', {get: () => scrollY + viewport.offsetTop});
  Object.defineProperty(window, 'visualViewport', {configurable: true, get: () => viewport});
  window.__keyboard = (height, offsetTop = 0, event = 'resize') => {
    viewport.height = height; viewport.offsetTop = offsetTop;
    viewport.dispatchEvent(new Event(event));
  };
})();"""


@pytest.mark.parametrize("thread", [False, True])
def test_phone_keyboard_moves_dock_without_reflow(browser, phase4_server, thread):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, before_goto=with_agent_access,
                                        init_script=FAKE_VISUAL_VIEWPORT)
    try:
        page.set_viewport_size({"width": 390, "height": 820})
        if thread:
            seed_long_answer(page)
        else:
            expect(page.locator("body")).to_have_class(re.compile(r"\bis-hero\b"))
        page.add_style_tag(content=".input-section { --dock-safe: 34px !important; }")
        page.evaluate("localStorage.setItem('consensio.keyboardLift.v1', JSON.stringify({portrait: 328}))")
        page.locator("#questionInput").tap()
        dock = page.locator(".input-section")
        expect(dock).to_have_css("padding-bottom", "42px")
        expect(dock).to_have_css("bottom", "0px")
        page.evaluate("window.__keyboard(492)")
        page.wait_for_function("""() => Math.abs(
            document.querySelector('.chat-input-container').getBoundingClientRect().bottom - 484) <= 1""")
        page.evaluate("document.activeElement.blur(); window.__keyboard(820)")
        page.wait_for_function("""() => Math.abs(
            document.querySelector('.input-section').getBoundingClientRect().bottom - 820) <= 1""")
        expect(dock).to_have_css("padding-bottom", "42px")
    finally:
        context.close()


def test_mobile_composer_hangs_from_the_keyboard_edge(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, init_script=FAKE_VISUAL_VIEWPORT)
    try:
        page.set_viewport_size({'width': 390, 'height': 820})
        seed_long_answer(page)
        settle = "() => !document.body.classList.contains('composer-animating') && !document.body.classList.contains('composer-gliding')"
        page.wait_for_function(settle)
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 820) <= 1")

        page.locator('#questionInput').tap()
        expect(page.locator('#questionInput')).to_be_focused()
        page.evaluate('() => window.__keyboard(420)')
        expect(page.locator('body')).to_have_class(re.compile(r'\bkeyboard-open\b'))
        page.wait_for_function(settle)
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 420) <= 1")
        # Every line above the keyboard belongs to the answer: the note waits.
        expect(page.locator('.input-section .app-footer')).to_be_hidden()
        # Expanded, it is still the phone's one row: (+), models, Send.
        rows = [page.locator(sel).bounding_box() for sel in ('#attachTrigger', '.composer-models .model-picker-display:visible', '.chat-input-container > .input-actions-container')]
        centers = [box['y'] + box['height'] / 2 for box in rows]
        assert max(centers) - min(centers) <= 1
        reader_screenshot(page, 'mobile-composer-keyboard')

        # Safari pans the visual viewport within the layout viewport.
        page.evaluate("() => window.__keyboard(420, 140, 'scroll')")
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 560) <= 1")

        # With the address bar slid away the root is shorter than what the
        # composer is fixed to.
        page.evaluate('''() => {
            Object.defineProperty(document.documentElement, 'clientHeight', {configurable: true, value: 780});
            window.__keyboard(420, 0, 'scroll');
        }''')
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 420) <= 1")
        page.evaluate('() => { delete document.documentElement.clientHeight; }')

        # Pinch zoom also shrinks the visual viewport; that is no keyboard.
        page.evaluate("() => { visualViewport.scale = 2; window.__keyboard(410, 0); }")
        expect(page.locator('body')).not_to_have_class(re.compile(r'\bkeyboard-open\b'))
        page.evaluate("() => { visualViewport.scale = 1; window.__keyboard(420, 0); }")
        expect(page.locator('body')).to_have_class(re.compile(r'\bkeyboard-open\b'))

        # Keyboard closed: back on the bottom edge, the note returns.
        page.evaluate('() => { document.activeElement.blur(); window.__keyboard(820, 0); }')
        expect(page.locator('body')).not_to_have_class(re.compile(r'\bkeyboard-open\b'))
        page.wait_for_function(settle)
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 820) <= 1")
        assert page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--keyboard-edge')") == ''
    finally:
        context.close()


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_no_text_shows_between_the_field_and_the_keyboard(browser, phase4_server, theme):
    """Safari's address pill and its bar over the keyboard float on the page:
    below the raised composer the page is plain ground, and nothing of that
    is left once the keyboard is gone."""
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, init_script=FAKE_VISUAL_VIEWPORT)
    def contrast(top):
        """The widest step between two tones there: the field's shadow is a few, words are many."""
        clip = {"x": 0, "y": top, "width": 390, "height": 820 - top}
        low, high = Image.open(io.BytesIO(page.screenshot(clip=clip))).convert("L").getextrema()
        return high - low

    try:
        page.set_viewport_size({"width": 390, "height": 820})
        seed_long_answer(page)
        page.evaluate("dark => { document.body.classList.toggle('dark-mode', dark); window.scrollTo(0, 300); }", theme == "dark")
        settle = "() => !document.body.matches('.composer-animating, .composer-gliding, .keyboard-moving')"
        page.wait_for_function(settle)
        page.locator("#questionInput").tap()
        page.evaluate("() => window.__keyboard(420)")
        page.wait_for_function(settle)
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 420) <= 1")
        reader_screenshot(page, f"mobile-keyboard-ground-{theme}")
        assert contrast(421) <= 12
        # Where Safari has panned to the layout viewport's foot it paints
        # nothing fixed any more: the ground on the page alone covers there.
        tall = page.evaluate("document.documentElement.scrollHeight")
        page.add_style_tag(content=".input-section { box-shadow: none !important; }")
        page.evaluate("() => window.__keyboard(420, 1, 'scroll')")
        page.wait_for_timeout(100)
        assert contrast(422) <= 12
        page.evaluate("() => window.scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_timeout(100)
        assert page.evaluate("document.documentElement.scrollHeight") == tall
        page.evaluate("() => { document.activeElement.blur(); window.__keyboard(820); }")
        page.wait_for_function(settle)
        expect(page.locator(".keyboard-ground")).to_be_hidden()
    finally:
        context.close()


@pytest.mark.parametrize("visible", [492, 440])
def test_a_line_at_the_start_covers_neither_the_field_nor_the_reviewers(browser, phase4_server, visible):
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, before_goto=with_agent_access,
                                        init_script=FAKE_VISUAL_VIEWPORT)
    try:
        page.set_viewport_size({"width": 390, "height": 820})
        expect(page.locator("#composerModelPicker")).to_be_visible()
        page.locator("#questionInput").tap()
        page.evaluate("""visible => { window.__keyboard(visible);
            window.App.toast({ message: 'This device is allowed on MacBook Pro.', duration: Infinity }); }""", visible)
        page.wait_for_timeout(900)
        reader_screenshot(page, f"mobile-start-toast-{visible}")
        line, field, header, *words = page.evaluate("""() => ['.toast.is-shown', '.chat-input-container', '.app-mobile-header', '.hero-greeting-main > span', '#composerModelPicker']
            .map(name => document.querySelector(name)).filter(node => node.checkVisibility({ visibilityProperty: true }))
            .map(node => { const box = node.getBoundingClientRect(); return [box.top, box.bottom]; })""")
        assert words, "the start's words stand here"
        for other in (field, header, *words):
            assert line[1] <= other[0] or line[0] >= other[1], (line, other)
        page.evaluate("() => { document.activeElement.blur(); window.__keyboard(820); }")
        page.wait_for_timeout(900)
        gap = page.evaluate("() => document.querySelector('.chat-input-container').getBoundingClientRect().top - document.querySelector('.toast').getBoundingClientRect().bottom")
        assert 0 <= gap <= 16, gap
    finally:
        context.close()


def test_mobile_composer_follows_a_visible_part_safari_left_panned(browser, phase4_server):
    """After a screenshot was shared to WhatsApp, without a keyboard the
    fixed composer stood about 170px too high and drifted with the text.
    WebKit likely keeps subtracting the other app's keyboard (a shorter
    visual viewport) and pans the visible part within the layout viewport;
    the composer then stands offsetTop too high. Held for PANNED_HOLD_MS it
    follows by offsetTop and the state is reported once with both measures.
    A short bounce, pinch zoom and a focused field are no such state."""
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, init_script=FAKE_VISUAL_VIEWPORT)
    try:
        page.set_viewport_size({'width': 390, 'height': 820})
        seed_long_answer(page)
        settle = "() => !document.body.classList.contains('composer-animating') && !document.body.classList.contains('composer-gliding')"
        page.wait_for_function(settle)
        page.evaluate("() => { window.__events = []; window.App.trackAppEvent = (name, data) => window.__events.push([name, data]); }")
        bottom = "() => Math.round(document.querySelector('.input-section').getBoundingClientRect().bottom)"
        panned = re.compile(r'\bviewport-panned\b')
        page.wait_for_function(f"() => Math.abs(({bottom})() - 820) <= 1")

        # A bounce at the page's end is over before the hold: nothing moves.
        page.evaluate("() => window.__keyboard(820, 40, 'scroll')")
        page.wait_for_timeout(150)
        page.evaluate("() => window.__keyboard(820, 0, 'scroll')")
        page.wait_for_timeout(900)
        expect(page.locator('body')).not_to_have_class(panned)

        # Shortened by the other app's keyboard and panned within: held, the
        # composer goes down by offsetTop, and once panned it follows at once.
        page.evaluate("() => window.__keyboard(650, 170, 'scroll')")
        expect(page.locator('body')).to_have_class(panned)
        expect(page.locator('body')).not_to_have_class(re.compile(r'\bkeyboard-open\b'))
        page.wait_for_function(f"() => Math.abs(({bottom})() - 990) <= 1")
        page.evaluate("() => window.__keyboard(650, 60, 'scroll')")
        page.wait_for_function(f"() => Math.abs(({bottom})() - 880) <= 1")
        assert page.evaluate("window.__events.filter(([name]) => name === 'app_viewport_panned')") == [
            ['app_viewport_panned', {'top': 170, 'inset': 170, 'visible': 650, 'layout': 820}]]

        # Righted: back on the layout bottom, nothing left on the box.
        page.evaluate("() => window.__keyboard(820, 0, 'scroll')")
        expect(page.locator('body')).not_to_have_class(panned)
        page.wait_for_function(f"() => Math.abs(({bottom})() - 820) <= 1")
        assert page.evaluate("document.querySelector('.input-section').style.getPropertyValue('--viewport-drop')") == ''
        # Zoomed in, the visible part moves for its own reason.
        page.evaluate("() => { visualViewport.scale = 2; window.__keyboard(820, 300, 'scroll'); }")
        page.wait_for_timeout(900)
        expect(page.locator('body')).not_to_have_class(panned)
        page.evaluate("() => { visualViewport.scale = 1; window.__keyboard(820, 0, 'scroll'); }")
        # A focused field is the keyboard's business.
        page.locator('#questionInput').tap()
        page.evaluate("() => window.__keyboard(820, 120, 'scroll')")
        page.wait_for_timeout(900)
        expect(page.locator('body')).not_to_have_class(panned)
    finally:
        context.close()


def test_mobile_composer_rises_with_a_known_keyboard_before_safari_reports_it(browser, phase4_server):
    """Safari reports the keyboard once it stands. A height this device
    reported before moves the composer up with the keyboard at the tap and
    down with it when the field is left; the report only corrects."""
    context, page = _real_firebase_page(browser, phase4_server, has_touch=True, init_script=FAKE_VISUAL_VIEWPORT)
    try:
        page.set_viewport_size({'width': 390, 'height': 820})
        seed_long_answer(page)
        settle = "() => !document.body.classList.contains('composer-animating') && !document.body.classList.contains('composer-gliding')"
        page.wait_for_function(settle)
        bottom = "() => Math.round(document.querySelector('.input-section').getBoundingClientRect().bottom)"
        # The first opening is measured (no prediction yet) and remembered.
        page.locator('#questionInput').tap()
        page.evaluate('() => window.__keyboard(420)')
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 420) <= 1")
        page.evaluate('() => { document.activeElement.blur(); window.__keyboard(820, 0); }')
        page.wait_for_function("() => !document.body.classList.contains('keyboard-open')")
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 820) <= 1")
        # Second tap: up at once, gliding, before the viewport says anything.
        page.locator('#questionInput').tap()
        expect(page.locator('body')).to_have_class(re.compile(r'\bkeyboard-open\b'))
        expect(page.locator('body')).to_have_class(re.compile(r'\bkeyboard-moving\b'))
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 420) <= 1")
        assert page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--keyboard-lift')") == ''
        # Safari's late report changes nothing that is already right.
        page.evaluate('() => window.__keyboard(420)')
        page.wait_for_timeout(100)
        assert abs(page.evaluate(bottom) - 420) <= 1
        # Leaving the field: down with the keyboard, not after its report.
        page.evaluate('() => document.activeElement.blur()')
        expect(page.locator('body')).not_to_have_class(re.compile(r'\bkeyboard-open\b'))
        page.wait_for_function("() => Math.abs(document.querySelector('.input-section').getBoundingClientRect().bottom - 820) <= 1")
        page.evaluate('() => window.__keyboard(820, 0)')
        # A keyboard that never comes (hardware keyboard): back down after a moment.
        page.locator('#questionInput').tap()
        expect(page.locator('body')).to_have_class(re.compile(r'\bkeyboard-open\b'))
        page.wait_for_function("() => !document.body.classList.contains('keyboard-open')", timeout=3000)
    finally:
        context.close()


@pytest.mark.parametrize('width', [320, 375, 390])
def test_mobile_header_is_two_bare_glyphs_on_the_start_screen(browser, phase4_server, width):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=with_agent_access)
    try:
        page.set_viewport_size({'width': width, 'height': 820})
        header = page.locator('.app-mobile-header')
        expect(page.locator('body')).to_have_class(re.compile(r'\bis-hero\b'))
        # No brand in the app's chrome: the address bar names the product.
        expect(page.locator('.brand-float, .sidebar-brand-link')).to_have_count(0)
        # Nothing scrolls beneath the islands on an empty start screen, so
        # there is no fade; one icon ink for menu and new chat.
        expect(header).not_to_have_class(re.compile(r'\bis-scrolled\b'))
        expect(header).to_have_css('border-bottom-color', 'rgba(0, 0, 0, 0)')
        assert header.locator('#mobileNewRunButton').evaluate('el => getComputedStyle(el).color') == \
            header.locator('#toggleSidebarButton').evaluate('el => getComputedStyle(el).color')
        menu, new_chat = (header.locator(sel).bounding_box() for sel in ('#toggleSidebarButton', '#mobileNewRunButton'))
        assert menu['x'] + menu['width'] <= new_chat['x']
        reader_screenshot(page, f'mobile-header-start-{width}')

        seed_long_answer(page)
        page.evaluate('window.scrollTo(0, 200)')
        expect(header).to_have_class(re.compile(r'\bis-scrolled\b'))
        page.evaluate('window.scrollTo(0, 0)')
        expect(header).not_to_have_class(re.compile(r'\bis-scrolled\b'))
    finally:
        context.close()


@pytest.mark.parametrize('width', [320, 390])
def test_guest_start_header_has_room_for_the_auth_buttons(browser, phase4_server, width):
    context, page = _real_firebase_page(browser, phase4_server, initial_uid=None)
    try:
        page.set_viewport_size({'width': width, 'height': 820})
        expect(page.locator('#authTopLoginBtn')).to_be_visible()
        expect(page.locator('#authTopSignupBtn')).to_be_visible()
        menu = page.locator('#toggleSidebarButton').bounding_box()
        assert menu['x'] + menu['width'] <= page.locator('#authTopLoginBtn').bounding_box()['x']
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
    finally:
        context.close()


@pytest.mark.parametrize('width,theme', [(320, 'light'), (390, 'dark')])
def test_iphone_safari_finds_the_page_colour_at_both_bars(browser, phase4_server, width, theme):
    context, page = _real_firebase_page(browser, phase4_server,
        init_script=f"localStorage.setItem('theme','{theme}')", before_goto=with_agent_access)
    try:
        page.set_viewport_size({'width': width, 'height': 820})
        expect(page.locator('body')).to_have_class(re.compile(r'\bis-hero\b'))
        # Start screen: the header's edge strip on top; below, the field
        # docked at the bottom on the page's colour (composer.css). A phone
        # has no letter clouds (letter-clouds.js).
        page.wait_for_function("() => document.body.classList.contains('composer-collapsed')"
            " && !document.body.classList.contains('composer-animating')"
            " && getComputedStyle(document.querySelector('.input-section')).position === 'fixed'")
        assert page.evaluate("() => !App.letterClouds.state().active")
        bars = page.evaluate(SAFARI_BAR_COLOURS)
        assert bars['top'] == bars['page'] and bars['bottom'] == bars['page'], bars

        # Thread: the same strip on top, the fixed composer below.
        seed_long_answer(page)
        page.wait_for_function("() => document.body.classList.contains('composer-collapsed')"
            " && !document.body.classList.contains('composer-animating') && !document.body.classList.contains('composer-gliding')")
        bars = page.evaluate(SAFARI_BAR_COLOURS)
        assert bars['top'] == bars['page'] and bars['bottom'] == bars['page'], bars
    finally:
        context.close()

    # Watches fill the viewport too; the bottom strip lies above them.
    context, page = _real_firebase_page(browser, phase4_server, path='/app/watches',
        init_script=f"localStorage.setItem('theme','{theme}')")
    try:
        page.set_viewport_size({'width': width, 'height': 820})
        expect(page.locator('#watchDashboard')).to_be_visible()
        expect(page.locator('.app-mobile-header')).to_be_visible()
        # Narrower, the open sidebar becomes a drawer and slides out first.
        page.wait_for_function("() => !document.getElementById('appSidebar').getAnimations().length")
        bars = page.evaluate(SAFARI_BAR_COLOURS)
        assert bars['top'] == bars['page'] and bars['bottom'] == bars['page'], bars
    finally:
        context.close()


@pytest.mark.parametrize("words", ["", "Nicht genug Kontingent übrig für diesen Vergleich mit allen gewählten Modellen. " * 3])
def test_blocked_comparison_opens_the_allowance_and_keeps_the_question(browser, phase4_server, words):
    context, page = _real_firebase_page(browser, phase4_server, before_goto=with_agent_access)
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("() => window.App.runMode?.effective() === 'agent'")
        draft = "Which train should I take?"
        page.fill("#questionInput", draft)
        page.evaluate("""() => {
            App.renderUsageDisplay({token_budget: {
                limit: 660000, used: 655000, estimated: 0, reserved: 0, remaining: 5000,
                revision: 6, day: '2099-01-01', run_estimates: {compare: 32000, consensus: 55000, deep_think: 150000}}})
            App.runMode.set('compare')
        }""")
        page.click("#sendButton")
        expect(page.locator("#runBlocked")).to_be_visible()
        page.locator("#runBlockedActions button").last.click()
        expect(page.locator("#settingsQuota .limit-left")).to_have_text("<1% left")
        expect(page.locator("#settingsQuota .limits-notes")).to_contain_text("5%")
        for _ in range(2):
            page.locator("#settingsBackButton").click()
        page.locator("#closeSystemPromptModal").click()
        expect(page.locator("#questionInput")).to_have_value(draft)
        page.evaluate("App.runMode.set('agent')")
        expect(page.locator("#runBlocked")).to_be_visible()
        if words:
            page.evaluate("words => { document.getElementById('runBlockedBody').textContent = words; }", words)
        # The heading comes back under the card, however long that is.
        greeting = page.locator(".hero-greeting").first
        page.wait_for_function("""() => {
            const heading = document.querySelector('.hero-greeting'), card = document.getElementById('runBlocked').getBoundingClientRect();
            return !document.body.matches('.comparison-layout-changing') && getComputedStyle(heading).opacity === '1'
              && heading.getBoundingClientRect().top >= card.bottom + 20;
        }""")
        expect(greeting).to_be_visible()
        resting = greeting.bounding_box()["y"]
        page.click("#runBlockedClose")
        page.wait_for_function("top => document.querySelector('.hero-greeting').getBoundingClientRect().top < top - 10", arg=resting)
        expect(page.locator("#questionInput")).to_have_value(draft)
    finally:
        context.close()
