"""The public product tour, its navigation and the hand-off to the app."""
import os
from pathlib import Path
import re

import pytest
from playwright.sync_api import expect

from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401


def scroll_to(page, selector, share):
    """Bring the top of `selector` to `share` of the window's height, in
    steps as a hand scrolls, so every piece on the way has been in view."""
    page.evaluate("""async ([selector, share]) => {
        const target = document.querySelector(selector).getBoundingClientRect().top + scrollY - innerHeight * share;
        const start = scrollY;
        for (let step = 1; step <= 8; step += 1) {
            window.scrollTo({top: start + (target - start) * step / 8, behavior: 'instant'});
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
    }""", [selector, share])


@pytest.mark.parametrize('width,height,dark,reduced', [
    (2503, 1273, True, False), (1440, 900, False, False), (1280, 720, True, False),
    (390, 844, False, False), (320, 568, True, False), (390, 844, True, True),
])
def test_landing_tour_keeps_every_chapter_whole(browser, phase4_server, width, height, dark, reduced):
    context = browser.new_context(viewport={'width': width, 'height': height},
        reduced_motion='reduce' if reduced else 'no-preference')
    context.add_init_script("localStorage.setItem('theme', '" + ('dark' if dark else 'light') + "')")
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.goto(phase4_server + '/', wait_until='networkidle')
        page.evaluate('() => document.fonts.ready')
        ask = page.get_by_role('link', name='Ask a question', exact=True)
        expect(ask).to_have_count(2)
        expect(ask.first).to_have_attribute('href', '/app?focus=1')
        expect(ask.last).to_have_attribute('href', '/app?focus=1')
        expect(page.get_by_role('link', name='Try the demo')).to_have_attribute('href', '/app?demo=1')
        expect(page.locator('#demo-video[src]')).to_have_count(0)
        # The first window says what it is, offers the way in and shows the
        # start of the product.
        expect(page.locator('h1')).to_be_in_viewport(ratio=1)
        expect(page.locator('#landingField')).to_be_in_viewport(ratio=1)
        expect(page.locator('.lc-proof img')).to_be_in_viewport()
        proof = page.locator('.lc-proof img')
        proof.evaluate('image => image.decode()')
        source = proof.evaluate('image => image.currentSrc')
        assert ('hero-tall-' in source) == (width < 720)
        assert ('dark' if dark else 'light') in source
        output = Path('test-results/public-composer-mockups')
        output.mkdir(parents=True, exist_ok=True)
        suffix = f'{width}-{"dark" if dark else "light"}-{"still" if reduced else "motion"}'
        page.screenshot(path=str(output / f'hero-{suffix}.png'))
        page.locator('.lc-intro a[href="#harness"]').click()
        # The jump skips part of the chapter's air, so the heading stands
        # right below the bar and the film fits into the window with it.
        page.wait_for_function("""() => {
            const gap = document.getElementById('film-title').getBoundingClientRect().top -
                document.querySelector('.site-nav').getBoundingClientRect().bottom;
            return location.hash === '#harness' && gap > 0 && gap < 120;
        }""")
        expect(page.locator('#film-title')).to_be_in_viewport(ratio=1)
        assert page.evaluate("""() => {
            const device = document.querySelector('.lc-device').getBoundingClientRect();
            return Math.abs(device.left + device.width / 2 - innerWidth / 2) <= 1 && device.width <= innerWidth;
        }""")
        for step in page.locator('.lc-chapters button').all():
            expect(step).to_be_visible()
        if reduced:
            expect(page.locator('#demo-video[src]')).to_have_count(0)
        expect(page.locator('video')).to_have_count(1)
        # Every picture arrives in the colours of the page, and nothing is
        # wider than the window on the way down.
        for shot in page.locator('[data-shot] img').filter(visible=True).all():
            shot.scroll_into_view_if_needed()
            shot.evaluate('image => image.decode()')
            assert ('-dark.' if dark else '-light.') in shot.evaluate('image => image.currentSrc')
            assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')
        scroll_to(page, '#models', .1)
        expect(page.locator('.lc-families li')).to_have_count(11)
        for family in page.locator('.lc-families li').all():
            expect(family).to_be_visible()
            family.locator('img').evaluate("image => image.decode()")
        expect(page.locator('#models a')).to_have_attribute('href', '/ai-model-comparison')
        page.evaluate("window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'})")
        assert page.evaluate("""() => {
            const last = document.querySelector('#start-title').getBoundingClientRect();
            const actions = document.querySelector('.lc-end .lc-actions').getBoundingClientRect();
            const credits = document.querySelector('.lc-credits').getBoundingClientRect();
            const footer = document.querySelector('footer').getBoundingClientRect();
            return last.bottom <= actions.top && actions.bottom <= credits.top
                && credits.bottom <= footer.top && actions.top - last.bottom < 80;
        }""")
        page.goto(phase4_server + '/consensus-engine', wait_until='networkidle')
        expect(page.locator('.public-product-result')).to_be_visible()
        expect(page.locator('.lp-composer-models')).to_have_count(0)
        expect(page.get_by_role('heading', name='Is the consensus just the majority answer?')).to_have_count(1)
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')
        assert errors == []
    finally:
        context.close()


@pytest.mark.parametrize('width,dark', [(1440, False), (390, True)])
def test_landing_tells_the_one_mode(browser, phase4_server, width, dark):
    """Reduced motion keeps the poster until the viewer asks to play."""
    context = browser.new_context(viewport={'width': width, 'height': 900}, reduced_motion='reduce')
    context.add_init_script("localStorage.setItem('theme', '" + ('dark' if dark else 'light') + "')")
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.goto(phase4_server + '/', wait_until='networkidle')
        expect(page.locator('h1')).to_have_text('One AI does the work. Several check it.')
        expect(page.locator('meta[property="og:image:alt"]')).to_have_attribute(
            'content', 'One AI does the work. Several check it. | consens.io')
        main = page.locator('main')
        for gone in ('/100', 'agreement score', 'separate judge', 'Partial agreement', '6 AIs', '3 AIs',
                     'Live from real runs', 'Proof, not promises', 'Why consens.io', 'leading AI providers'):
            expect(main).not_to_contain_text(gone)
        # No benchmark section; it has its own page, linked from the footer.
        expect(page.locator('#benchmark')).to_have_count(0)
        expect(page.locator('footer a[href="/benchmark"]')).to_have_count(1)
        expect(page.locator('.lc-chapters button')).to_have_count(3)
        expect(page.locator('.lc-credits')).to_contain_text('re-enacted')
        expect(page.locator('.lc-credits a')).to_have_count(12)
        device = page.locator('.lc-device')
        device.scroll_into_view_if_needed()
        poster = device.locator('.lc-screen picture img')
        expect(poster).to_be_visible()
        poster.evaluate("img => img.decode()")
        assert poster.evaluate("img => img.currentSrc.includes('demo-tall-')") == (width < 720)
        assert device.evaluate("el => el.clientWidth < el.clientHeight") == (width < 720)
        expect(page.locator('.lc-film video[src]')).to_have_count(0)
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')
        assert errors == []
    finally:
        context.close()


@pytest.mark.parametrize('width,lang', [(1440, 'en'), (390, 'de'), (390, 'en'), (1440, 'de')])
def test_landing_uses_the_page_language_for_the_video_and_poster(browser, phase4_server, width, lang):
    context = browser.new_context(viewport={'width': width, 'height': 900}, locale='en-US')
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        page.goto(phase4_server + ('/de/' if lang == 'de' else '/'))
        expect(page.locator('html')).to_have_attribute('lang', lang)
        video = page.locator('#demo-video')
        base = f"/static/landing/films/{lang}/demo"
        expect(video).to_have_attribute("lang", lang)
        assert base + "-tall-light.mp4" in video.get_attribute("data-tall-light")
        assert base + "-light.mp4" in video.get_attribute("data-light")
        assert base + "-dark.mp4" in video.get_attribute("data-dark")
        assert base + "-light.webp" in page.locator(".lc-screen img").get_attribute("src")
        assert base + "-dark.webp" in page.locator('.lc-screen source[data-scheme="dark"]:not([data-shape])').get_attribute("srcset")
        # Pictures and their texts speak the language of the page too.
        for shot in page.locator('[data-shot] img[src*="/landing/app/"]').all():
            assert f'/landing/app/{lang}/' in shot.get_attribute('src')
        alt = page.locator('.lc-proof img').get_attribute('alt')
        assert alt.startswith('In consens ist die Antwort' if lang == 'de' else 'In consens, the answer'), alt
        expect(page.locator('.lc-film video[src]')).to_have_count(0)
        page.locator('.lc-device').evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
        suffix = "-tall-light" if width < 720 else "-light"
        expect(video).to_have_attribute("src", re.compile(re.escape(base + suffix + ".mp4")))
        if video.evaluate("el => !!el.canPlayType('video/mp4; codecs=\"avc1.640028\"')"):
            expect(page.locator('.lc-film')).to_have_class(re.compile('lc-playing'))
            source = video.get_attribute("src")
            steps = page.locator('.lc-chapters button')
            for index in (2, 1, 0):
                steps.nth(index).click()
                expect(steps.nth(index)).to_have_attribute('aria-current', 'step')
                assert video.get_attribute("src") == source
                cue = float(steps.nth(index).get_attribute('data-at'))
                assert cue <= video.evaluate('el => el.currentTime') < cue + 2
            page.evaluate("location.hash = 'refinement'")
            expect(steps.nth(2)).to_have_attribute('aria-current', 'step')
            page.locator('.lc-toggle').click()
            assert video.evaluate("el => el.paused")
            video.evaluate('el => { el.currentTime = 0; }')
            expect(steps.nth(0)).to_have_attribute('aria-current', 'step')
    finally:
        context.close()


@pytest.mark.parametrize('width', [375, 390])
def test_landing_never_pans_sideways_while_scrolling(browser, phase4_server, width):
    context = browser.new_context(viewport={'width': width, 'height': 812})
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        page.goto(phase4_server + '/', wait_until='networkidle')
        widest = page.evaluate("""async () => {
            let widest = 0;
            for (let y = 0; y < document.documentElement.scrollHeight; y += 200) {
                window.scrollTo({top: y, behavior: 'instant'});
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                widest = Math.max(widest, document.documentElement.scrollWidth);
            }
            return widest;
        }""")
        assert widest <= width
    finally:
        context.close()


@pytest.mark.parametrize('width,path,names', [
    (1440, '/', ['Film', 'Examples', 'Models']), (900, '/', ['Film', 'Examples', 'Models']),
    (1440, '/de/', ['Film', 'Beispiele', 'Modelle'])])
def test_landing_bar_holds_still_when_it_marks_another_section(browser, phase4_server, width, path, names):
    # Semibold is wider: every link keeps the width of its semibold self, so
    # the others do not move while the page scrolls.
    context = browser.new_context(viewport={'width': width, 'height': 900})
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        page.goto(phase4_server + path, wait_until='networkidle')
        states = page.evaluate("""async () => {
            const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const read = () => ({
                current: [...document.querySelectorAll('.site-nav .nav-links > a[aria-current]')].map(a => a.textContent),
                boxes: [...document.querySelectorAll('.site-nav .nav-links > a')].map(a => {
                    const r = a.getBoundingClientRect(); return [a.textContent.trim(), r.left, r.width]; }),
            });
            const marks = [read()];
            for (const id of ['harness', 'websites', 'models']) {
                const part = document.getElementById(id);
                window.scrollTo({top: part.getBoundingClientRect().top + scrollY - 54, behavior: 'instant'});
                await frame(); await frame();
                marks.push(read());
            }
            return marks;
        }""")
        assert [state['current'] for state in states] == [[], *([name] for name in names)]
        assert all(state['boxes'] == states[0]['boxes'] for state in states)
        # The invisible second line does not reach the accessible name.
        expect(page.locator('.nav-links').get_by_role('link', name=names[0], exact=True)).to_have_count(1)
    finally:
        context.close()


def test_ask_opens_the_real_guest_composer_without_sending(browser, phase4_server):
    context, page = _real_firebase_page(browser, phase4_server, initial_uid=None)
    try:
        page.goto(phase4_server + '/')
        page.locator('#landingField').click()
        expect(page.locator('#questionInput')).to_be_focused()
        expect(page.locator('#questionInput')).to_be_empty()
        expect(page).to_have_url(phase4_server + '/app')
    finally:
        context.close()


@pytest.mark.parametrize('width', [390, 1280])
def test_without_scripts_every_chapter_and_the_right_movie_remain_available(browser, phase4_server, width):
    context = browser.new_context(viewport={'width': width, 'height': 850}, java_script_enabled=False)
    page = context.new_page()
    try:
        page.goto(phase4_server + '/de/#watch')
        expect(page.locator('#watch h3')).to_be_in_viewport()
        for step in page.locator('.lc-chapters li').all():
            expect(step).to_be_visible()
        expect(page.locator('.film-theme').first).to_be_hidden()
        fallback = page.get_by_role('link', name='Video öffnen')
        expect(fallback).to_have_count(1)
        assert '/films/de/demo-light.mp4' in fallback.get_attribute('href')
        for shot in page.locator('.lc-shot img').all():
            shot.scroll_into_view_if_needed()
            expect(shot).to_be_visible()
            expect(shot).to_have_js_property('complete', True)
        expect(page.locator('.lc-families li').last).to_be_visible()
        expect(page.locator('.ride-link')).to_have_attribute('href', '/de/demo/sunday-ride')
    finally:
        context.close()


def test_mobile_menu_never_layers_its_text_over_the_headline(browser, phase4_server):
    context = browser.new_context(viewport={"width": 320, "height": 568}, has_touch=True, color_scheme="dark",
                                  reduced_motion="no-preference")
    context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
    page = context.new_page()
    try:
        page.goto(phase4_server + "/de/")
        panel = page.locator(".nav-menu-panel")
        summary = page.locator(".nav-menu > summary")
        # Freeze the transition itself, so the browser can take as long
        # as it needs to capture the real intermediate frame.
        panel.evaluate("""panel => {
          panel.addEventListener('transitionrun', event => {
            if (event.target !== panel || event.propertyName !== 'clip-path') return;
            const reveal = panel.getAnimations().find(a => a.transitionProperty === 'clip-path');
            if (!reveal) return;
            reveal.pause();
            reveal.currentTime = reveal.effect.getTiming().duration * .4;
            window.__reveal = reveal;
          }, {once: true});
        }""")
        summary.tap()
        page.wait_for_function("() => !!window.__reveal", timeout=3500)
        expect(panel).to_have_css("opacity", "1")
        assert panel.evaluate("el => getComputedStyle(el).clipPath !== 'none'")
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            page.screenshot(path=Path(folder) / "menue-320.png")
        page.evaluate("() => { window.__reveal.play(); return window.__reveal.finished.then(() => true); }")
        expect(panel.locator("a").last).to_be_in_viewport()
        page.keyboard.press("Escape")
        expect(panel).to_be_hidden()
        expect(summary).to_be_focused()
    finally:
        context.close()


@pytest.mark.parametrize("width", [320, 390])
def test_landing_on_touch_respects_deep_links_language_and_reduced_motion(browser, phase4_server, width):
    context = browser.new_context(viewport={'width': width, 'height': 844}, has_touch=True, reduced_motion='reduce')
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        page.goto(phase4_server + '/de/#watch')
        expect(page.locator('#watch h3')).to_be_in_viewport(ratio=1)
        expect(page.locator('#demo-video[src]')).to_have_count(0)
        expect(page.locator('.lc-toggle')).to_have_accessible_name('Video abspielen')
        summary = page.locator('.nav-menu > summary')
        # A locator click scrolls the sticky summary into the centre of
        # the viewport first. Tap its actual on-screen position instead.
        box = summary.bounding_box()
        before = page.evaluate("scrollY")
        page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        assert page.evaluate("scrollY") == before
        expect(page.locator('.nav-menu-panel a[aria-current]')).to_have_text('Beispiele')
        # A finger reaches 44 points, also where the button itself is flatter.
        assert page.evaluate("""() => [...document.querySelectorAll(
            '.nav-menu-panel a, .nav-menu-panel button, .nav-menu > summary, .nav-cta')]
            .filter(el => el.getClientRects().length).filter(el => {
                const box = el.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
                return ![[0, -21.5], [0, 21.5], [-21.5, 0], [21.5, 0]].every(([dx, dy]) =>
                    el.contains(document.elementFromPoint(x + dx, y + dy)));
            }).map(el => el.textContent.trim())""") == []
        page.keyboard.press('Escape')
        expect(summary).to_be_focused()
        expect(page.locator('.nav-menu-panel')).to_be_hidden()
        # Old links into the page still arrive at what they were about.
        for name, chapter in [('pictures', 'websites'), ('workspace', 'websites'), ('follow-up', 'websites'), ('notes', 'harness')]:
            page.evaluate("hash => { location.hash = hash; }", name)
            page.wait_for_function("""chapter => {
                const box = document.getElementById(chapter).getBoundingClientRect();
                return box.top < innerHeight / 2 && box.bottom > innerHeight / 2;
            }""", arg=chapter)
    finally:
        context.close()


def test_landscape_phone_keeps_the_message_and_both_actions_above_the_fold(browser, phase4_server):
    context = browser.new_context(viewport={'width': 844, 'height': 390}, has_touch=True)
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        page.goto(phase4_server + '/de/')
        expect(page.locator('h1')).to_be_in_viewport(ratio=1)
        expect(page.locator('#landingField')).to_be_in_viewport(ratio=1)
        film = page.locator('.lc-intro a[href="#harness"]')
        expect(film).to_be_in_viewport(ratio=1)
        expect(page.locator('#demo-video[src]')).to_have_count(0)
        film.click()
        expect(page.locator('#film-title')).to_be_in_viewport(ratio=1)
    finally:
        context.close()


def test_benchmark_stops_an_active_reveal_when_motion_is_reduced(browser, phase4_server):
    context = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="no-preference")
    context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
    page = context.new_page()
    try:
        page.goto(phase4_server + "/benchmark")
        chart = page.locator(".bench-chart").last
        # Freeze the reveal before it can finish on a slow runner.
        assert chart.evaluate("""el => {
            el.classList.add("is-visible");
            const transitions = el.getAnimations({subtree: true});
            transitions.forEach(t => t.pause());
            return transitions.length > 0;
        }""")
        page.emulate_media(reduced_motion="reduce")
        assert chart.evaluate("""el => el.getAnimations({subtree: true}).length === 0 &&
            [...el.querySelectorAll(".bench-val,.bench-ci")].every(node => getComputedStyle(node).opacity === "1") &&
            [...el.querySelectorAll(".bench-bar")].every(node => node.offsetHeight > 1)""")
    finally:
        context.close()


@pytest.mark.parametrize("path,width,motion,scripts", [
    ("/de/benchmark", 390, "reduce", True),
    ("/benchmark", 1280, "no-preference", False),
])
def test_benchmark_values_are_immediate_without_motion_or_scripts(browser, phase4_server, path, width, motion, scripts):
    context = browser.new_context(viewport={"width": width, "height": 844},
                                  reduced_motion=motion, java_script_enabled=scripts)
    context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
    page = context.new_page()
    try:
        # Without scripts DOMContentLoaded can precede the stylesheets. With
        # scripts the first frame matters, before any staggered reveal.
        page.goto(phase4_server + path, wait_until="domcontentloaded" if scripts else "load")
        for selector in (".bench-mini-bar", ".bench-mini-val", ".bench-bar", ".bench-val", ".bench-ci"):
            assert page.locator(selector).evaluate_all("""items => items.length > 0 && items.every(el => {
                const css = getComputedStyle(el);
                return css.opacity === "1" && el.offsetHeight > 1 && css.transitionDuration === "0s";
            })"""), selector
        chart = page.locator(".bench-chart").first
        chart.focus()
        expect(chart).to_be_focused()
    finally:
        context.close()


@pytest.mark.parametrize('width', [320, 1024])
def test_german_guides_fit_long_titles_and_model_names(browser, phase4_server, width):
    context = browser.new_context(viewport={'width': width, 'height': 830})
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        for path in ('/de/privacy', '/de/terms', '/de/imprint', '/de/benchmark', '/de/about', '/de/ai-model-comparison'):
            page.goto(phase4_server + path)
            page.evaluate("() => document.fonts.ready")
            expect(page.locator('h1')).to_be_visible()
            assert page.evaluate("""() => document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
                [...document.querySelectorAll('h1,h2,.model-card')].every(element =>
                    element.getBoundingClientRect().right <= innerWidth &&
                    element.scrollWidth <= element.clientWidth + 1)"""), path
            if path == '/de/benchmark':
                assert page.locator('.bench-mini-val').evaluate_all('''labels => {
                    const boxes = labels.map(label => label.getBoundingClientRect());
                    return boxes.length === 7 && boxes.every((box, i) => i === 0 || boxes[i - 1].right <= box.left);
                }''')
        page.locator('.page-header a[href="/de/#harness"]').click()
        expect(page.locator('#film-title')).to_be_in_viewport()
    finally:
        context.close()

@pytest.mark.parametrize("language,path", [("en", "/"), ("de", "/de/")])
def test_sample_site_follows_theme_and_language(browser, phase4_server, language, path):
    context = browser.new_context(viewport={"width": 1280, "height": 850}, color_scheme="light", reduced_motion="reduce")
    context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
    page = context.new_page()
    try:
        page.goto(phase4_server + path + "#websites")
        box = page.locator(".film-theme").first.bounding_box()
        page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        expect(page.locator("html")).to_have_class(re.compile("dark-mode"))
        page.wait_for_function("() => document.querySelector('.lc-tile-wide img').currentSrc.includes('site-dark')")
        expect(page.locator(".ride-link")).to_have_attribute("href", re.compile("/demo/sunday-ride#dark$"))
        with page.expect_popup() as popup:
            page.locator(".ride-link").click()
        sample = popup.value
        expect(sample.locator("html")).to_have_attribute("lang", language)
        expect(sample.locator("html")).to_have_class(re.compile("dark-mode"))
        expect(sample.locator("#dist")).to_have_text("36 km")
        sample.locator("#long").click()
        expect(sample.locator("#dist")).to_have_text("72 km")
        expect(sample.locator("#climb")).to_have_text("916 m")
        expect(sample.locator("output")).to_contain_text("962 m")
        sample.locator("input").press("ArrowLeft")
        expect(sample.locator("output")).to_contain_text("km 37")
    finally:
        context.close()


def test_connect_guide_fits_large_text_and_keeps_keyboard_focus_in_view(browser, tmp_path):
    from test_connect_real import serving

    # The guide is public only with at least one plan open to everyone.
    with serving(tmp_path, CONNECT_CHATGPT="all") as (base, _):
        context = browser.new_context(viewport={"width": 320, "height": 480}, reduced_motion="reduce")
        context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
        page = context.new_page()
        try:
            page.goto(base + "/de/help/connect")
            page.evaluate("document.fonts.ready")
            expect(page.locator(".brand span")).to_be_visible()
            steps = page.locator("ol.guide-steps")
            for size in (100, 98, 125):
                page.evaluate("""size => {
                    document.documentElement.style.fontSize = size + "%";
                    document.activeElement.blur();
                    window.scrollTo(0, 0);
                }""", size)
                steps.locator("li").first.locator("a:visible").first.focus()
                page.keyboard.press("Tab")
                link = steps.locator('a[href="#files"]:visible').first
                expect(link).to_be_focused()
                expect(link).to_be_in_viewport(ratio=1)
                assert link.evaluate("""a => {
                    const box = a.getBoundingClientRect(), nav = document.querySelector(".site-nav");
                    return box.top >= nav.getBoundingClientRect().bottom + 4 && box.bottom <= innerHeight - 4;
                }"""), size

            page.evaluate("""() => {
                document.documentElement.style.fontSize = "200%";
                document.querySelectorAll(".guide-lines details").forEach(row => row.open = true);
                window.scrollTo(0, 0);
            }""")
            page.evaluate("document.fonts.ready")
            for selector in (".brand", ".nav-cta", ".nav-menu summary"):
                expect(page.locator(selector)).to_be_in_viewport(ratio=1)
            assert page.evaluate("""() => {
                const fits = el => el.scrollWidth <= el.clientWidth + 1;
                return fits(document.documentElement) && fits(document.querySelector("h1")) &&
                    fits(document.querySelector(".footer-inner"));
            }""")
            page.locator(".nav-menu summary").click()
            expect(page.locator(".nav-menu-panel a").first).to_be_in_viewport(ratio=1)
        finally:
            context.close()
