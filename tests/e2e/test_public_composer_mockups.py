"""The public product tour, its navigation and the hand-off to the app."""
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
def test_product_tour_keeps_the_models_and_actions_in_reach(browser, phase4_server, width, height, dark, reduced):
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
        assert page.locator('.nav-cta').evaluate("""button => {
            const range = document.createRange();
            range.selectNodeContents(button);
            const label = range.getBoundingClientRect(), box = button.getBoundingClientRect();
            return Math.abs(label.top + label.bottom - box.top - box.bottom) <= 2 &&
                Math.abs(label.left + label.right - box.left - box.right) <= 2;
        }""")
        expect(ask.first).to_have_attribute('href', '/app?focus=1')
        expect(ask.last).to_have_attribute('href', '/app?focus=1')
        expect(page.get_by_role('link', name='Try a sample chat')).to_have_attribute('href', '/app?demo=1')
        expect(page.locator('#demo-video[src]')).to_have_count(0)
        marks = page.locator('.lc-reviewers img')
        expect(marks).to_have_count(3)
        marks.evaluate_all("images => Promise.all(images.map(image => image.decode()))")
        assert page.evaluate("""() => {
            const box = selector => document.querySelector(selector).getBoundingClientRect();
            const reviewers = box('.lc-reviewers');
            const icons = Array.from(document.querySelectorAll('.lc-reviewers img'), el => el.getBoundingClientRect());
            const centered = r => Math.abs(r.left + r.width / 2 - innerWidth / 2) < 1;
            return centered(reviewers) && reviewers.top > box('.site-nav').bottom &&
                icons.every((r, i) => r.width >= 24 && (!i || icons[i - 1].right < r.left)) &&
                reviewers.bottom < box('.lp-hero-kind').top && box('.lp-hero-kind').bottom < box('h1').top &&
                box('#landingField').bottom < box('#harness').top && box('#harness').top < innerHeight &&
                box('.lc-intro .lc-film-link').bottom < box('#harness').top;
        }""")
        output = Path('test-results/public-composer-mockups')
        output.mkdir(parents=True, exist_ok=True)
        suffix = f'{width}-{"dark" if dark else "light"}-{"still" if reduced else "motion"}'
        page.screenshot(path=str(output / f'hero-{suffix}.png'))
        page.locator('.lc-intro .lc-film-link').click()
        page.wait_for_function("""() => location.hash === '#harness' &&
            Math.abs(document.getElementById('harness').getBoundingClientRect().top -
                document.querySelector('.site-nav').getBoundingClientRect().bottom) <= 2""")
        expect(page.locator('.lc-toggle')).to_be_in_viewport(ratio=1)
        if width >= 900:
            # The recording includes the space around the laptop. Keep its
            # original desktop scale, centred below the chapter controls.
            assert page.evaluate('''() => {
                const box = selector => document.querySelector(selector).getBoundingClientRect();
                const device = box('.lc-device');
                return box('.lc-guide').bottom <= device.top &&
                    Math.abs(device.left + device.width / 2 - innerWidth / 2) <= 1 &&
                    device.width >= Math.min(800, (innerHeight - 300) * 1.6) && device.width <= 1060 &&
                    box('.lc-tools').bottom <= innerHeight + 1;
            }''')
        expect(page.locator('[data-chapter="harness"]')).to_have_attribute('aria-pressed', 'true')
        if reduced:
            expect(page.locator('#demo-video[src]')).to_have_count(0)
        for name in ('workspace', 'websites', 'watch'):
            # On small screens the description can fill most of the viewport.
            scroll_to(page, '#' + name + ' video', .2)
            clip = page.locator('#' + name + ' video')
            expect(clip).to_be_in_viewport()
            if reduced:
                expect(clip).not_to_have_attribute('src', re.compile('.+'))
            else:
                expect(clip).to_have_attribute('src', re.compile(('-dark' if dark else '-light') + r'\.mp4'))
                assert page.locator('video').evaluate_all("videos => videos.filter(v => !v.paused).length <= 1")
        scroll_to(page, '#models', .1)
        expect(page.locator('.lc-families li')).to_have_count(11)
        for family in page.locator('.lc-families li').all():
            expect(family).to_be_visible()
            family.locator('img').evaluate("image => image.decode()")
        expect(page.locator('.lc-access')).to_contain_text('There is no subscription to buy yet.')
        expect(page.locator('#models a')).to_have_attribute('href', '/ai-model-comparison')
        page.evaluate("window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'})")
        expect(page.locator('.lc-foot')).to_be_visible()
        assert page.evaluate("""() => {
            const last = document.querySelector('#start-title').getBoundingClientRect();
            const actions = document.querySelector('.lc-end .lc-actions').getBoundingClientRect();
            const footer = document.querySelector('footer').getBoundingClientRect();
            const notice = document.querySelector('.lc-foot').getBoundingClientRect();
            return last.bottom <= actions.top && actions.bottom <= notice.top
                && notice.bottom <= footer.top && actions.top - last.bottom < 80;
        }""")
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
        page.goto(phase4_server + '/consensus-engine', wait_until='networkidle')
        expect(page.locator('.public-product-result')).to_be_visible()
        expect(page.locator('.lp-composer-models')).to_have_count(0)
        expect(page.get_by_role('heading', name='Is the consensus just the majority answer?')).to_have_count(1)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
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
        expect(page.locator('.lc-intro .lp-hero-kind')).to_have_text('Agent harness')
        expect(page.locator('meta[property="og:image:alt"]')).to_have_attribute(
            'content', 'One AI does the work. Several check it. | consens.io')
        main = page.locator('main')
        for gone in ('/100', 'agreement score', 'separate judge', 'Partial agreement', '6 AIs', '3 AIs',
                     'Live from real runs', 'Proof, not promises', 'Why consens.io', 'leading AI providers'):
            expect(main).not_to_contain_text(gone)
        # No Model Pulse strip and no benchmark section; the benchmark has its
        # own page, linked from the footer.
        expect(page.locator('#benchmark')).to_have_count(0)
        expect(page.locator('.lp-live-pulse')).to_have_count(0)
        expect(page.locator('footer a[href="/benchmark"]')).to_have_count(1)
        expect(page.locator('.lc-chapters button')).to_have_count(5)
        expect(page.locator('.lc-caption')).to_have_count(5)
        expect(page.locator('#models .lc-families li')).to_have_count(11)
        expect(page.locator('#review-summary')).to_contain_text('ChatGPT and Claude')
        expect(page.locator('.lc-credits')).to_contain_text('simulated replies')
        expect(page.locator('.lc-credits a')).to_have_count(3)
        expect(page.locator('.lc-film video')).to_have_count(1)
        for device in page.locator('.lc-device').all():
            device.scroll_into_view_if_needed()
            poster = device.locator('picture img')
            expect(poster).to_be_visible()
            poster.evaluate("img => img.decode()")
            assert poster.evaluate("img => img.naturalWidth") == 1920
        expect(page.locator('.lc-film video[src]')).to_have_count(0)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
        assert errors == []
    finally:
        context.close()


@pytest.mark.parametrize('width,lang', [(1440, 'en'), (390, 'de'), (390, 'en'), (1440, 'de')])
def test_landing_uses_the_page_language_for_every_video_and_poster(browser, phase4_server, width, lang):
    context = browser.new_context(viewport={'width': width, 'height': 900}, locale='en-US')
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        page.goto(phase4_server + ('/de/' if lang == 'de' else '/'))
        expect(page.locator('html')).to_have_attribute('lang', lang)
        expect(page.locator('.lc-film')).to_have_count(1)
        video = page.locator('#demo-video')
        base = f"/static/landing/films/{lang}/demo"
        expect(video).to_have_attribute("lang", lang)
        assert base + "-light.mp4" in video.get_attribute("data-light")
        assert base + "-dark.mp4" in video.get_attribute("data-dark")
        assert base + "-light.webp" in page.locator(".lc-film img").get_attribute("src")
        assert base + "-dark.webp" in page.locator(".lc-film source").get_attribute("srcset")
        expect(page.locator('.lc-film video[src]')).to_have_count(0)
        page.locator('.lc-device').evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
        suffix = "-light"
        expect(video).to_have_attribute("src", re.compile(re.escape(base + suffix + ".mp4")))
        if video.evaluate("el => !!el.canPlayType('video/mp4; codecs=\"avc1.640028\"')"):
            expect(page.locator('.lc-film')).to_have_class(re.compile('lc-playing'))
            device = page.locator('.lc-device')
            top = device.evaluate('el => el.getBoundingClientRect().top + scrollY')
            source = video.get_attribute("src")
            for index, name in [(2, 'refinement'), (3, 'sources'), (1, 'notes'), (4, 'follow-up'), (0, 'review')]:
                button = page.locator('.lc-chapters button').nth(index)
                button.click()
                expect(video).to_have_attribute("aria-labelledby", name + "-title")
                expect(page.locator(f'#{name}-title')).to_be_visible()
                assert video.get_attribute("src") == source
                assert abs(device.evaluate('el => el.getBoundingClientRect().top + scrollY') - top) < 1
                cue = float(button.get_attribute('data-at'))
                assert cue <= video.evaluate('el => el.currentTime') < cue + 2
            page.locator('.lc-toggle').click()
            assert video.evaluate("el => el.paused")
            hint = page.locator('.lc-explainer p[aria-hidden="false"]')
            controls = page.locator('.lc-tools')
            controls_top = controls.evaluate('el => el.getBoundingClientRect().top + scrollY')
            for moment, word in [
                (24, 'Jetzt aktualisieren' if lang == 'de' else 'Update now'),
                (28, '11 % für den US-Markt' if lang == 'de' else '11% for the US market'),
                (38, 'Anmerkungen' if lang == 'de' else 'notes'),
            ]:
                video.evaluate('(el, time) => { el.currentTime = time; }', moment)
                expect(hint).to_have_count(1)
                expect(hint).to_contain_text(word)
                assert abs(controls.evaluate('el => el.getBoundingClientRect().top + scrollY') - controls_top) < 1
            video.evaluate('el => { el.currentTime = el.duration - 2; }')
            expect(video).to_have_attribute("aria-labelledby", "follow-up-title")
            # Sample the start of the dissolve, when hiding the old heading
            # immediately used to leave both headings invisible.
            assert video.evaluate("""el => {
                const captions = [...document.querySelectorAll('.lc-caption')];
                for (const caption of captions) {
                    for (const animation of caption.getAnimations()) animation.finish();
                }
                el.currentTime = el.duration - .5;
                el.dispatchEvent(new Event('timeupdate'));
                const sum = captions.reduce((total, caption) => {
                    const style = getComputedStyle(caption);
                    return total + (style.visibility === 'visible' ? Number(style.opacity) : 0);
                }, 0);
                return sum > .95;
            }""")
            expect(video).to_have_attribute("aria-labelledby", "review-title")
            video.evaluate('el => { el.currentTime = 0; }')
            expect(hint).to_have_count(0)
            expect(video).to_have_attribute("aria-labelledby", "review-title")
    finally:
        context.close()


@pytest.mark.parametrize('width', [375, 390])
def test_landing_never_pans_sideways_while_scrolling(browser, phase4_server, width):
    # A piece that is wider than a phone (the terminal's columns, a figure
    # that does not break) would widen the page and let it pan sideways.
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


@pytest.mark.parametrize('width,path,product', [(1440, '/', 'Product'), (900, '/', 'Product'), (1440, '/de/', 'Produkt')])
def test_landing_bar_holds_still_when_it_marks_another_section(browser, phase4_server, width, path, product):
    # Semibold is wider: when the bar marked Watches instead of Product while
    # scrolling, Product and Watches moved by up to 1.8 px. Every link keeps
    # the width of its semibold self.
    context = browser.new_context(viewport={'width': width, 'height': 900})
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        page.goto(phase4_server + path, wait_until='networkidle')
        boxes = page.evaluate("""async () => {
            const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const read = () => ({
                current: [...document.querySelectorAll('.site-nav .nav-links > a[aria-current]')].map(a => a.textContent),
                boxes: [...document.querySelectorAll('.site-nav .nav-links > a')].map(a => {
                    const r = a.getBoundingClientRect(); return [a.textContent.trim(), r.left, r.width]; }),
            });
            const top = read();
            const marks = [];
            for (const id of ['harness', 'watch']) {
                location.hash = id;
                const part = document.getElementById(id);
                window.scrollTo({top: part.getBoundingClientRect().top + scrollY, behavior: 'instant'});
                await frame(); await frame();
                marks.push(read());
            }
            return [top, ...marks];
        }""")
        top, harness, watch = boxes
        assert top['current'] == [product] and harness['current'] == ['Demo'] and watch['current'] == ['Watches']
        assert watch['boxes'] == top['boxes'] == harness['boxes']
        # The invisible second line does not reach the accessible name.
        expect(page.get_by_role('link', name=product, exact=True)).to_have_count(1)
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
def test_without_scripts_every_summary_and_the_right_movie_remain_available(browser, phase4_server, width):
    context = browser.new_context(viewport={'width': width, 'height': 850}, java_script_enabled=False)
    page = context.new_page()
    try:
        page.goto(phase4_server + '/de/#watch')
        for caption in page.locator('.lc-caption').all():
            expect(caption).to_be_visible()
        expect(page.locator('.lc-chapters')).to_be_hidden()
        fallback = page.get_by_role('link', name='Video öffnen')
        expect(fallback).to_have_count(4)
        for link, kind in zip(fallback.all(), ['demo', 'pc', 'web', 'watch'], strict=True):
            assert f'/films/de/{kind}-light.mp4' in link.get_attribute('href')
        expect(page.locator('.lc-families li').last).to_be_visible()
        expect(page.locator('.lc-access')).to_contain_text('Ein Abo gibt es noch nicht.')
        expect(page.locator('.ride-link')).to_have_attribute('href', '/de/demo/sunday-ride')
    finally:
        context.close()


def test_watch_deep_link_is_localized_and_respects_reduced_motion(browser, phase4_server):
    context = browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, reduced_motion='reduce')
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        page.goto(phase4_server + '/de/#watch')
        expect(page.locator('#watch-summary')).to_contain_text('Eine Watch prüft')
        expect(page.locator('#watch-summary')).to_be_in_viewport()
        expect(page.locator('#demo-video[src]')).to_have_count(0)
        expect(page.locator('.lc-toggle')).to_have_accessible_name('Video abspielen')
        summary = page.locator('.nav-menu > summary')
        # A locator click scrolls the sticky summary into the centre of
        # the viewport first. Tap its actual on-screen position instead.
        box = summary.bounding_box()
        before = page.evaluate("scrollY")
        page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        assert page.evaluate("scrollY") == before
        expect(page.locator('.nav-menu-panel a[aria-current]')).to_have_text('Watches')
        page.keyboard.press('Escape')
        expect(summary).to_be_focused()
        expect(page.locator('.nav-menu-panel')).to_be_hidden()
    finally:
        context.close()


def test_landscape_keeps_the_models_and_both_actions_above_the_fold(browser, phase4_server):
    context = browser.new_context(viewport={'width': 844, 'height': 390}, has_touch=True)
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    try:
        page.goto(phase4_server + '/de/')
        expect(page.locator('.lc-reviewers')).to_be_in_viewport(ratio=1)
        expect(page.locator('.lp-hero-kind')).to_have_text("Agent-Harness")
        expect(page.locator('#landingField')).to_be_in_viewport(ratio=1)
        demo = page.locator('.lc-intro .lc-film-link')
        expect(demo).to_be_in_viewport(ratio=1)
        expect(page.locator('#demo-video[src]')).to_have_count(0)
        expect(page.locator('#harness')).not_to_be_in_viewport()
        demo.click()
        expect(page.locator('.lc-toggle')).to_be_in_viewport(ratio=1)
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
            assert page.evaluate("""() => document.documentElement.scrollWidth <= innerWidth &&
                [...document.querySelectorAll('h1,h2,.model-card')].every(element =>
                    element.getBoundingClientRect().right <= innerWidth &&
                    element.scrollWidth <= element.clientWidth + 1)"""), path
            if path == '/de/benchmark':
                assert page.locator('.bench-mini-val').evaluate_all('''labels => {
                    const boxes = labels.map(label => label.getBoundingClientRect());
                    return boxes.length === 7 && boxes.every((box, i) => i === 0 || boxes[i - 1].right <= box.left);
                }''')
        page.locator('.page-header a[href="/de/#harness"]').click()
        expect(page.locator('#review-summary')).to_be_in_viewport()
    finally:
        context.close()

@pytest.mark.parametrize("language,path", [("en", "/"), ("de", "/de/")])
def test_watch_and_ride_follow_theme_and_language(browser, phase4_server, language, path):
    context = browser.new_context(viewport={"width": 1280, "height": 850}, color_scheme="light", reduced_motion="reduce")
    context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
    page = context.new_page()
    try:
        page.goto(phase4_server + path + "#websites")
        expect(page.locator(".reel video[src]")).to_have_count(0)
        box = page.locator(".film-theme").bounding_box()
        page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        for media in page.locator(".reel video").all():
            expect(media).to_have_attribute("poster", re.compile(f"/films/{language}/.*-dark.webp"))
        page.locator("#websites .play-clip").click()
        clip = page.locator("#websites video")
        expect(clip).to_have_attribute("src", re.compile(f"/films/{language}/web-dark.mp4"))
        if clip.evaluate("v => !!v.canPlayType('video/mp4')"):
            expect(page.locator("#websites .reel")).to_have_class(re.compile("playing"))
            page.locator("#websites .play-clip").click()
            clip.evaluate("v => v.currentTime = 9")
            expect(page.locator("#websites .reel-text [aria-hidden=false]")).to_contain_text(
                "doppelt" if language == "de" else "twice")
            page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            expect(clip).to_have_attribute("src", re.compile("web-light.mp4"))
            page.wait_for_function("() => {const v = document.querySelector('#websites video'); return v.paused && v.readyState >= 2 && Math.abs(v.currentTime - 9) < .1}")
        with page.expect_popup() as popup:
            page.locator(".ride-link").click()
        sample = popup.value
        expect(sample.locator("html")).to_have_attribute("lang", language)
        expect(sample.locator("#dist")).to_have_text("36 km")
        sample.locator("#long").click()
        expect(sample.locator("#dist")).to_have_text("72 km")
        expect(sample.locator("#climb")).to_have_text("916 m")
        expect(sample.locator("output")).to_contain_text("962 m")
        sample.locator("input").press("ArrowLeft")
        expect(sample.locator("output")).to_contain_text("km 37")
    finally:
        context.close()
