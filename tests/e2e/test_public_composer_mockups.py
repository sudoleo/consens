"""The public landing page, product film and app composer previews."""
from pathlib import Path
import re

import pytest
from playwright.sync_api import expect

from test_phase4_frontend import phase4_server  # noqa: F401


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


@pytest.mark.parametrize('width,dark,reduced', [
    (1440, False, False), (1440, True, False), (390, False, False),
    (320, True, False), (390, True, True),
])
def test_landing_field_is_docked_like_the_app_composer(browser, phase4_server, width, dark, reduced):
    context = browser.new_context(viewport={'width': width, 'height': 900},
        reduced_motion='reduce' if reduced else 'no-preference')
    context.add_init_script("localStorage.setItem('theme', '" + ('dark' if dark else 'light') + "')")
    context.route('https://cloud.umami.is/**', lambda route: route.fulfill(body=''))
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.goto(phase4_server + '/', wait_until='networkidle')
        page.evaluate('() => document.fonts.ready')
        field = page.locator('#landingField')
        # The field opens the app with the caret in the composer. It is the
        # one way into the app besides the bar's button.
        expect(field).to_have_attribute('href', '/app?focus=1')
        expect(page.locator('main a[href^="/app"]')).to_have_count(1)
        # No chat model chip, so no reasoning level either: in /app it stands
        # beside the model's name. The mode lives in the (+) menu.
        expect(field.locator('svg path[d^="M12 5.5a3 3"]')).to_have_count(0)
        expect(field.locator('.lp-mode-chip')).to_have_count(0)
        # Daily's two reviewers (Claude and DeepSeek, the app's default)
        # before their words, no chevron: the words are no picker of their own.
        models = field.locator('.lp-composer-models')
        expect(models.locator('img')).to_have_count(2)
        assert models.evaluate('el => [...el.querySelectorAll("img")].every(img => img.complete && img.naturalWidth > 0)')
        assert models.evaluate('el => el.nextElementSibling.classList.contains("lp-run-chip")')
        expect(field.locator('.lp-run-chip')).to_have_text('2 AIs cross-check')
        expect(field.locator('.lp-run-chip i')).to_have_count(0)
        # A phone leaves the count to the reviewers' words and shows no marks.
        if width > 640:
            expect(models).to_be_visible()
        else:
            expect(models).to_be_hidden()
        # While it rides along the field is one row high, as the composer of
        # /app: (+), the question, Send, and nothing in it is cut.
        dock = page.locator('.lc-dock')
        ended = re.compile(r'(^|\s)is-end(\s|$)')
        expect(dock).not_to_have_class(ended)
        centres = field.evaluate("""el => ['.lp-icon-btn', '.lp-composer-text', '.lp-send']
            .map(selector => { const r = el.querySelector(selector).getBoundingClientRect(); return r.top + r.height / 2; })""")
        assert max(centres) - min(centres) <= 2, centres
        assert field.bounding_box()['height'] <= 58
        assert field.locator('.lp-composer-text').evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        # A phone has no room in that row for the question and the
        # reviewers' words: it shows the placeholder of the app's composer.
        if width > 600:
            expect(field.locator('.lp-run-chip')).to_be_visible()
            expect(field.locator('.lc-ask')).to_be_visible()
            expect(field.locator('.lc-ask-short')).to_be_hidden()
        else:
            expect(field.locator('.lp-run-chip')).to_be_hidden()
            expect(field.locator('.lc-ask')).to_be_hidden()
            expect(field.locator('.lc-ask-short')).to_have_text('Enter your question')
        # The room the two rows will take is the thread's until then.
        box = field.bounding_box()
        above = page.evaluate('([x, y]) => document.elementFromPoint(x, y)?.closest("a")?.id || null',
            [box['x'] + box['width'] / 2, box['y'] - 12])
        assert above != 'landingField'
        places = """() => ({ footer: Math.round(document.querySelector('footer').getBoundingClientRect().top + scrollY),
            page: document.documentElement.scrollHeight })"""
        riding = page.evaluate(places)

        def docked():
            return field.evaluate("""el => { const r = el.getBoundingClientRect();
                return r.bottom <= innerHeight && r.bottom > innerHeight - 60 && r.left >= 0 && r.right <= innerWidth; }""")

        # The composer gives way to the film controls between intro and models.
        assert docked()
        box = field.bounding_box()
        hit = page.evaluate('([x, y]) => document.elementFromPoint(x, y)?.closest("a")?.id',
            [box['x'] + box['width'] / 2, box['y'] + 24])
        assert hit == 'landingField'
        page.locator('.lc-intro-hint').click()
        page.wait_for_function("""() => {
            const chapter = document.querySelector('#review .lc-h2').getBoundingClientRect();
            return chapter.top >= document.querySelector('.lp-nav').getBoundingClientRect().bottom
                && chapter.top < innerHeight / 3 && location.hash === '#harness';
        }""")
        scroll_to(page, '#review', .2)
        expect(dock).to_have_class(re.compile(r'\bis-away\b'))
        expect(field).to_be_hidden()
        output = Path('test-results/public-composer-mockups')
        output.mkdir(parents=True, exist_ok=True)
        suffix = f'{width}-{"dark" if dark else "light"}-{"still" if reduced else "motion"}'
        # At the end it rests under the last line of the page, in two rows:
        # the question above the tools, with the reviewers' words at every
        # width. It grew into room the dock had kept: nothing else moved.
        page.evaluate("window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'})")
        expect(dock).to_have_class(ended)
        page.wait_for_function("""() => { const field = document.getElementById('landingField');
            return !field.classList.contains('is-placing')
                && getComputedStyle(field.querySelector('.lp-send')).translate === 'none'; }""")
        expect(field.locator('.lc-ask')).to_be_visible()
        expect(field.locator('.lc-ask-short')).to_be_hidden()
        expect(field.locator('.lp-run-chip')).to_be_visible()
        assert field.evaluate("""el => el.querySelector('.lp-composer-text').getBoundingClientRect().bottom
            <= el.querySelector('.lp-icon-btn').getBoundingClientRect().top + 1""")
        expect(page.locator('.lc-foot')).to_be_visible()
        page.wait_for_function("() => document.querySelector('.lc-horizon').naturalWidth > 0")
        assert page.evaluate(places) == riding
        field.screenshot(path=str(output / f'at-rest-{suffix}.png'))
        assert page.evaluate("""() => {
            const last = document.querySelector('.lc-beat--end').getBoundingClientRect();
            const field = document.getElementById('landingField').getBoundingClientRect();
            const footer = document.querySelector('footer').getBoundingClientRect();
            const notice = document.querySelector('.lc-foot').getBoundingClientRect();
            return last.bottom <= field.top && field.bottom <= notice.top
                && notice.bottom <= footer.top && field.top - last.bottom < 80;
        }""")
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), page.evaluate("""() => [...document.querySelectorAll('body *')].filter(el => {
            const r = el.getBoundingClientRect(); return r.width && r.right > innerWidth + 1;
        }).slice(0, 12).map(el => ({tag:el.tagName, cls:el.className, right:el.getBoundingClientRect().right}))""")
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
        expect(page.locator('.lc-chapters button')).to_have_count(3)
        expect(page.locator('.lc-caption')).to_have_count(3)
        expect(page.locator('#models .lp-logo')).to_have_count(11)
        expect(page.locator('#review-summary')).to_contain_text('final payment')
        expect(page.locator('.lc-credits')).to_contain_text('simulated replies and sample data')
        expect(page.locator('.lc-credits a')).to_have_count(0)
        expect(page.locator('.lc-film video')).to_have_count(1)
        for device in page.locator('.lc-device').all():
            device.scroll_into_view_if_needed()
            poster = device.locator('picture img')
            expect(poster).to_be_visible()
            poster.evaluate("img => img.decode()")
            assert poster.evaluate("img => img.naturalWidth") == (780 if width == 390 else 1952)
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
        assert base + ".mp4" in video.get_attribute("data-desktop")
        assert base + "-phone.mp4" in video.get_attribute("data-phone")
        assert base + ".webp" in page.locator(".lc-film img").get_attribute("src")
        assert base + "-phone.webp" in page.locator(".lc-film source").get_attribute("srcset")
        expect(page.locator('.lc-film video[src]')).to_have_count(0)
        page.locator('.lc-device').evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
        suffix = "-phone" if width == 390 else ""
        expect(video).to_have_attribute("src", re.compile(re.escape(base + suffix + ".mp4")))
        if video.evaluate("el => !!el.canPlayType('video/mp4; codecs=\"avc1.640028\"')"):
            expect(page.locator('.lc-film')).to_have_class(re.compile('lc-playing'))
            device = page.locator('.lc-device')
            top = device.evaluate('el => el.getBoundingClientRect().top + scrollY')
            source = video.get_attribute("src")
            for index, name in [(1, 'sources'), (2, 'workspace'), (0, 'review')]:
                button = page.locator('.lc-chapters button').nth(index)
                button.click()
                expect(video).to_have_attribute("aria-labelledby", name + "-title")
                expect(page.locator(f'#{name}-title')).to_be_visible()
                assert video.get_attribute("src") == source
                assert abs(device.evaluate('el => el.getBoundingClientRect().top + scrollY') - top) < 1
                cue = float(button.get_attribute('data-phone' if width == 390 else 'data-desktop'))
                assert cue <= video.evaluate('el => el.currentTime') < cue + 2
            page.locator('.lc-toggle').click()
            assert video.evaluate("el => el.paused")
            hint = page.locator('.lc-explainer p[aria-hidden="false"]')
            controls = page.locator('.lc-tools')
            controls_top = controls.evaluate('el => el.getBoundingClientRect().top + scrollY')
            for moment, word in [
                (24 if width == 390 else 28, 'Anmerkungen' if lang == 'de' else 'Notes'),
                (50 if width == 390 else 59, 'Quelle' if lang == 'de' else 'source'),
            ]:
                video.evaluate('(el, time) => { el.currentTime = time; }', moment)
                expect(hint).to_have_count(1)
                expect(hint).to_contain_text(word)
                assert abs(controls.evaluate('el => el.getBoundingClientRect().top + scrollY') - controls_top) < 1
            video.evaluate('el => { el.currentTime = el.duration - 2; }')
            expect(video).to_have_attribute("aria-labelledby", "workspace-title")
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
            for (const id of ['review', 'watch']) {
                location.hash = id;
                const part = document.getElementById(id);
                window.scrollTo({top: part.getBoundingClientRect().top + scrollY, behavior: 'instant'});
                await frame(); await frame();
                marks.push(read());
            }
            return [top, ...marks];
        }""")
        top, harness, watch = boxes
        # The Watch link addresses a cue within the same player.
        assert top['current'] == [product] and harness['current'] == ['Harness'] and watch['current'] == ['Watches']
        assert watch['boxes'] == top['boxes'] == harness['boxes']
        # The invisible second line does not reach the accessible name.
        expect(page.get_by_role('link', name=product, exact=True)).to_have_count(1)
    finally:
        context.close()
