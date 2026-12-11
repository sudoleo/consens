"""Reader proportions with six full answers in the real, locally mocked shell."""
import pytest
from playwright.sync_api import expect

from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401
from test_model_answer_reader import reader_screenshot, seed_reader

LABELS = ('GPT-5.6 Luna', 'Mistral Medium', 'Claude Sonnet',
          'Gemini 3.5 Flash-Lite', 'DeepSeek V4 Flash', 'Grok Fast')
QUESTION = 'Wie lassen sich die beiden Versicherer sinnvoll vergleichen?'
TEXT = ('**Mein Eindruck:** Ein Vergleich wird aussagekräftiger, wenn Zeitraum, '
        'Geschäftsfelder und Kennzahlen zusammenpassen. Eine einzelne Zahl reicht dafür nicht aus.\n\n'
        '### Worauf es beim Vergleich ankommt\n\n'
        '- **Profitabilität:** Entwicklung des Ergebnisses und der Schadenquote.\n'
        '- **Wachstum:** Beitragseinnahmen im gleichen Zeitraum betrachten.\n'
        '- **Kapitalbasis:** Solvenz und finanzielle Stabilität einordnen.\n\n'
        '### Einordnung\n\n'
        'Die veröffentlichten Berichte zeigen unterschiedliche Schwerpunkte. '
        'Konzernzahlen lassen sich nur eingeschränkt auf einzelne Tochtergesellschaften übertragen.\n\n')


@pytest.mark.parametrize('theme', ['light', 'dark'])
def test_six_answers_leave_room_to_read_and_keep_touch_targets(browser, phase4_server, theme):
    context, page = _real_firebase_page(browser, phase4_server,
        init_script=f"localStorage.setItem('theme','{theme}')")
    try:
        page.set_viewport_size({'width':1920, 'height':912})
        # The browser runs no Consensus: six answers behind
        # "Compare answers" are a saved Consensus chat.
        keys = page.evaluate("() => App.modelPrefs.slice(0, 6).map(p => p.key)")
        seed_reader(page, question=QUESTION, consensus=TEXT * 3, answers={
            key: {'answer': TEXT * 4, 'model_label': label} for key, label in zip(keys, LABELS)})
        page.locator('#agentModeAnswersToggle').click()
        for width in [1920, 1400, 1440, 2560]:
            page.set_viewport_size({'width':width, 'height':912})
            expect(page.locator('#answerReaderModels button')).to_have_count(6)
            metrics = page.evaluate("""() => {
              const rect = s => document.querySelector(s).getBoundingClientRect();
              const reader = rect('.answer-reader-dialog'), chat = rect('.container');
              return {width:reader.width, chatWidth:chat.width, chatRight:chat.right,
                readerLeft:reader.left, bodyTop:rect('.answer-reader-body').top,
                headerHeight:rect('.answer-reader-header').height,
                overflow:document.querySelector('#answerReaderScroll').scrollWidth -
                  document.querySelector('#answerReaderScroll').clientWidth};
            }""")
            reader_screenshot(page, f'lean-six-{width}-{theme}')
            # CSS transforms can return 519.999938/720.000122 for integer widths.
            assert 520 <= round(metrics['width']) <= 720
            # Narrowest case 1400px: open 260px sidebar and 520px reader leave
            # the chat 546px since the column is measured from the body's real
            # content box instead of 100vw.
            assert metrics['chatWidth'] >= 540
            assert metrics['chatRight'] < metrics['readerLeft']
            assert metrics['headerHeight'] <= 36
            assert metrics['bodyTop'] < 340
            assert metrics['overflow'] <= 1
            expect(page.locator('.answer-reader-body')).to_have_css('font-size', '14px')
        # Touch emulation exercises the coarse-pointer overrides, including on
        # desktop-size touch screens. The smaller visual icons keep 44px targets.
        session = context.new_cdp_session(page)
        session.send('Emulation.setTouchEmulationEnabled', {'enabled':True})
        page.wait_for_function("matchMedia('(pointer: coarse)').matches")
        for selector in ['#answerReaderClose', '#answerReaderExpand', '#answerReaderModels button',
                         '#answerReaderSections button', '#answerReaderCompare']:
            for target in page.locator(selector).all():
                assert target.bounding_box()['height'] >= 44
        assert page.locator('#answerReaderClose').bounding_box()['width'] >= 44
        page.set_viewport_size({'width':390, 'height':844})
        # A phone: the answers are pages under a row of models, "Done" closes.
        expect(page.locator('#answerReaderSingle')).to_be_hidden()
        expect(page.locator('#answerReaderCompare')).to_be_hidden()
        assert page.locator('#answerReaderScroll').bounding_box()['height'] >= 400
        reader_screenshot(page, f'lean-touch-390-{theme}')
        tabs = page.locator('#answerReaderModels button')
        for target in tabs.all() + [page.locator('#answerReaderDone')]:
            assert target.bounding_box()['height'] >= 44
        tabs.nth(1).click()
        expect(tabs.nth(1)).to_have_attribute('aria-pressed', 'true')
        page.locator('#answerReaderDone').click()
        expect(page.locator('#agentModeAnswersToggle')).to_be_focused()
    finally:
        context.close()
