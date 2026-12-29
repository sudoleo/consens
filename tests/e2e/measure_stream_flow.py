"""Opt-in local probe. Run alone via dev.ps1 check browser -TestPath."""
import json
import math
import os
import statistics
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_phase4_frontend import _real_firebase_page, phase4_server  # noqa: F401
from test_agent_chat_frontend import _choose_mode
from measure_stream_typing import CHAT, _routes

OUTPUT = Path("test-results/stream-flow")
SCROLL_CASES = ("scroll", "reasoning", "reasoning-detail")
CASES = ("idle", "fold", "detail", "prose", "list", "text", "steps", "burst", "code", "table", "links", *SCROLL_CASES)

RESPOND = r"""chat => {
  const request = window.fetch;
  let call = 0;
  window.fetch = async (url, options) => {
    if (url !== '/agent') return request(url, options);
    const turn = (++call === 1 ? 'b' : 'c').repeat(32);
    const body = JSON.parse(options.body), encoder = new TextEncoder();
    return new Response(new ReadableStream({start(controller) {
      const send = (type, data) => controller.enqueue(encoder.encode(
        'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n'));
      send('accepted', {chat_id: chat, turn_id: turn});
      const events = new Map();
      let response = '';
      window.feed = {
        event(item) {
          const event = {version:1, step_id:'completion:0', ...item};
          events.set(item.id, event);
          send('activity', event);
        },
        words(text) { response += text; send('delta', {text}); },
        finish() {
          send('final', {chat_id:chat, turn_id:turn, response,
            turn:{id:turn, question:body.question, execution_mode:'agent', status:'completed',
                  consensus:response, agent_activity:[...events.values()]},
            bookmark_meta:{id:body.bookmark_id, title:'Options', query:body.question, mode:'Agent', has_consensus:true}});
          controller.close();
        }
      };
    }}), {headers:{'Content-Type':'text/event-stream'}});
  };
}"""

TRACK = r"""async ({scenario, scrolling}) => {
  const host = document.getElementById('agentAnswerActivity');
  const body = document.getElementById('agentAnswerBody');
  const preview = host.querySelector('.agent-progress');
  const title = host.querySelector('summary');
  const question = scrolling && document.getElementById('threadAsk');
  const frames = [], tasks = [], sent = [], work = {}, mutations = {};
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const observer = new MutationObserver(records => {
    for (const r of records) {
      const name = r.attributeName || r.type;
      mutations[name] = (mutations[name] || 0) + 1;
    }
  });
  observer.observe(body, {attributes:true, characterData:true, childList:true, subtree:true});
  if (window.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) tasks.push({at:e.startTime-start, ms:e.duration});
    }).observe({type:'longtask'});
  }
  let phase = 'start', tracking = true;
  let target, reference;
  const start = performance.now();
  function observe(target, name) {
    const run = target[name];
    work[name] = [];
    target[name] = function(...args) {
      const at = performance.now();
      try { return run.apply(this, args); }
      finally { work[name].push([phase, at-start, performance.now()-at]); }
    };
  }
  observe(window, 'renderMarkdownStream');
  observe(window, 'morphMarkdown');
  observe(App.agentActivity, 'render');
  observe(App.agentChat, 'project');
  function sample(t) {
    const at = performance.now();
    const drift = target === undefined ? undefined : scrollY - target;
    if (phase === 'scroll') {
      target = reference.y - 150 - Math.round(120 * Math.sin((t - start) / 380));
      scrollTo({top:target, behavior:'instant'});
    }
    const box = body.getBoundingClientRect();
    const status = preview?.querySelector('.agent-current-status');
    frames.push({t:t-start, at:at-start, phase, y:scrollY, end:document.documentElement.scrollHeight-innerHeight,
      head:title?.getBoundingClientRect().top, preview:preview?.getBoundingClientRect().height || 0,
      statusY:status?.getBoundingClientRect().top, ghost:Boolean(host.querySelector('.agent-tale-gone')),
      top:box.top, bottom:box.bottom, chars:body.textContent.length, status:status?.textContent,
      alpha:status ? Number(getComputedStyle(status).opacity) : 0,
      drift, anchor:reference && question.getBoundingClientRect().top + scrollY - reference.top,
      ghosts:scrolling ? preview.querySelectorAll('.agent-progress-ghost').length : undefined,
      cost:performance.now()-at});
    if (tracking) requestAnimationFrame(sample);
  }
  requestAnimationFrame(sample);
  const collect = () => {
    tracking = false;
    observer.disconnect();
    return {frames, sent, mutations, tasks, work, final:body.textContent.length, state:App.runRegistry.visible()?.status};
  };
  if (scenario === 'idle') {
    phase = 'idle';
    await wait(6000);
    return collect();
  }
  const event = feed.event;
  const delta = word => { sent.push([performance.now()-start, word.length]); feed.words(word); };
  await wait(150);
  if (scrolling) {
    reference = {y:scrollY, top:question.getBoundingClientRect().top + scrollY};
    question.dispatchEvent(new WheelEvent('wheel', {deltaY:-1, bubbles:true}));
    phase = 'scroll';
    for (let i=0; i<24; i++) {
      if (scenario !== 'scroll') {
        const title = i % 2 ? 'Checking both departure times and the transfer at the next station' : 'Comparing prices';
        event({kind:'reasoning', id:'r'+i, step_id:'completion:'+i, format:'summary',
          text:'**'+title+' '+i+'**\n\nThe trip takes '+(40+i)+' minutes.'});
      }
      await wait(230);
    }
    phase = 'settle';
    await wait(600);
    target = reference = undefined;
  }
  phase='reasoning';
  if (!scrolling) event({kind:'reasoning', id:'r1', format:'summary',
     text:'**Checking the proposed timetable and the alternatives for summer**'});
  await wait(630);
  if (scenario === 'steps' || scenario === 'fold') {
    for (let i=0; i<(scenario==='steps'?24:3); ++i) {
      const step_id = 'completion:'+i;
      if (scenario !== 'steps' || i % 4 === 0)
        event({kind:'progress', step_id, id:step_id+'/note', text:'I checked section '+(i+1)+' and compared the two available options.'});
      event({kind:'tool', step_id, id:step_id+'/tool', name:'vm_exec', command:'npm test', status:'succeeded'});
      if (scenario === 'fold') await wait(300);
    }
    await wait(480);
  }
  if (scenario === 'detail') {
    for (let i=0; i<5; ++i) {
      event({kind:'progress', id:'p'+i, text:'I compared the costs with the time saved by using the train. '+(i+1)});
      await wait(240);
    }
    await wait(300);
  }
  phase='handoff';
  delta('**');
  await wait(175);
  delta('Monday** is ');
  await wait(95);
  delta('the best option for your ');
  await wait(140);
  delta('trip.\n\n');
  await wait(260);
  phase='stream';
  if (scenario==='prose' || scenario==='steps') {
    const words = ('The **early train** leaves you plenty of time to change at the next station. '
        +'If your plans change, the second departure is also a good option.\n\n').repeat(15);
    const sizes = [4, 9, 8, 20, 7, 45, 28, 12, 14, 33];
    for (let i=0, pos=0; pos<words.length; ++i) {
      const size = sizes[i%sizes.length];
      delta(words.slice(pos,pos+size)); pos+=size;
      await wait(40);
    }
  } else if (scenario==='list') {
    for (let i=1; i<=68; i++) {
      delta(i+'. **Step '+i+'.** Check both your ticket and the seat number now.\n');
      await wait(55);
    }
  } else if (scenario==='text') {
    for (const part of ('明天的列车将在上午九点出发，抵达目的地前还需要换乘一次。').repeat(5)) {
      delta(part);
      await wait(20);
    }
  } else if (scenario === 'burst') {
    for (const size of [1, 7, 3, 10, 4, 8]) {
      delta('A later train would leave enough time to change at the station. '.repeat(size));
      await wait(540);
    }
  } else if (scenario === 'code') {
    delta('~~~python\n');
    for (let i=1; i<=68; i++) {
      delta('changes['+i+'] = station.distance(train, departure) + transfer_time\n');
      await wait(55);
    }
    delta('~~~\n');
  } else if (scenario === 'table') {
    delta('| Journey | Arrival | Cost |\n| --- | --- | ---: |\n');
    for (let i=1; i<=38; i++) {
      delta('| North to south | 11:15 | '+i+' |\n');
      await wait(75);
    }
    delta('\nThese options are comparable.');
  } else if (scenario === 'links') {
    for (let i=1; i<=28; i++) {
      delta('The [earlier train](https://example.org/train/'+i+') leaves in the afternoon.\n\n');
      await wait(110);
    }
  } else {
    delta('Take the early train. The platform is close to the hotel.');
    await wait(580);
  }
  phase='finish';
  feed.finish();
  await wait(1050);
  phase='open';
  if (scenario==='fold' || scenario==='detail') {
    title.click();
    await wait(560);
    phase='close';
    title.click();
    await wait(530);
  }
  return collect();
}"""


def _phase_timing(pairs):
    # A quiet finish can hide the stutter during a short gesture. The
    # frame timestamp and the time JS actually got to run can also differ.
    by_phase = {}
    for a, b in pairs:
        if a["phase"] == b["phase"]:
            by_phase.setdefault(a["phase"], []).append((b["t"] - a["t"], b["at"] - a["at"]))
    result = {}
    for phase, intervals in by_phase.items():
        gaps, callbacks = zip(*intervals)
        elapsed = sum(gaps)
        p95 = math.ceil(.95 * len(gaps)) - 1
        result[phase] = {
            "intervals": len(gaps),
            "raf_hz": round(1000 * len(gaps) / elapsed, 2) if elapsed else None,
            "p95_ms": round(sorted(gaps)[p95], 2),
            "max_ms": round(max(gaps), 2),
            "over_12_5_ms": sum(gap > 12.5 for gap in gaps),
            "callback_p95_ms": round(sorted(callbacks)[p95], 2),
            "callback_max_ms": round(max(callbacks), 2),
        }
    return result


def _summary(data):
    frames = data["frames"]
    pairs = list(zip(frames, frames[1:]))
    gaps = [b["t"] - a["t"] for a, b in pairs]
    cadence = statistics.median(gaps)
    handoff = [f for f in frames if f["phase"] == "handoff"]
    first = next((f for f in handoff if f["chars"]), None)
    status = next((f for f in reversed(handoff) if f.get("status")), None)
    shifts = [abs(b["top"] - a["top"]) for a, b in pairs if b["phase"] == "finish" and a["chars"]]
    stream = sorted(ms for phase, _, ms in data["work"]["renderMarkdownStream"] if phase == "stream")
    activity = sorted(ms for phase, _, ms in data["work"]["render"] if phase == "scroll")
    moving = [f for f in frames if f["phase"] == "scroll"]
    return {
        "frames": len(frames),
        "by_phase": _phase_timing(pairs),
        "median_ms": round(cadence, 2),
        "max_ms": round(max(gaps), 2),
        "over_1_5_frames": sum(gap > 1.5 * cadence for gap in gaps),
        "stream_p95_ms": round(stream[math.ceil(.95 * len(stream)) - 1], 2) if stream else None,
        "activity_p95_ms": round(activity[math.ceil(.95 * len(activity)) - 1], 2) if activity else None,
        "max_scroll_drift_px": max((abs(f["drift"]) for f in moving if f.get("drift") is not None), default=None),
        "max_anchor_drift_px": max((abs(f["anchor"]) for f in moving), default=None),
        "min_status_opacity": min((f["alpha"] for f in frames
                                   if f["phase"] == "reasoning" and f.get("status")), default=None),
        "blank_ms": round(sum(b["t"] - a["t"] for a, b in pairs if a["phase"] == "handoff"
                              and not a["chars"] and not a.get("status") and not a["preview"])),
        "handoff_px": round(first["top"] - status["statusY"], 2) if first and status else None,
        "max_finish_shift_px": round(max(shifts, default=0), 2),
        "stream_updates": sum(a["chars"] != b["chars"] for a, b in pairs if b["phase"] == "stream"),
        "lit_changes": data["mutations"].get("data-lit", 0),
    }


def _stats(session):
    if not session:
        return {}
    return {m["name"]: m["value"] for m in session.send("Performance.getMetrics")["metrics"]}


def _measure(browser, server, width, rate, scenario):
    context, page = _real_firebase_page(browser, server, before_goto=_routes)
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    try:
        page.set_viewport_size({"width": width, "height": 820})
        page.emulate_media(reduced_motion="no-preference")
        page.evaluate("async () => { await __switchE2EUser('account-a'); await window.loadBookmarks(); }")
        _choose_mode(page, "agent")
        page.evaluate("detail => App.userSettings.set('detailed_progress', detail)", scenario in ("detail", "reasoning-detail"))
        page.evaluate(RESPOND, CHAT)
        scrolling = scenario in SCROLL_CASES
        if scrolling:
            page.locator("#questionInput").fill("Which connections can I take?")
            page.locator("#sendButton").click()
            page.wait_for_function("() => !!window.feed")
            page.evaluate(r"""() => {
              feed.words(Array.from({length:40}, (_, i) =>
                'Option '+i+'. Take the early train to change at the next station.').join('\n\n'));
              feed.finish();
              window.feed = null;
            }""")
            page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
            page.wait_for_timeout(600)
        page.locator("#questionInput").fill("Which day should I travel?")
        page.locator("#sendButton").click()
        page.wait_for_function("() => !!window.feed && App.runRegistry.visible()?.status === 'running'")
        if scenario == "idle":
            page.evaluate("() => { feed.words('Monday is the best option for your trip.'); feed.finish(); }")
            page.wait_for_function("() => App.runRegistry.visible()?.status === 'succeeded'")
        page.wait_for_timeout(600)
        if scrolling:
            page.wait_for_function("() => scrollY > 300 && !document.body.classList.contains('chat-scroll-following')")
        assert page.evaluate("App.streamReveal.active()")
        engine = browser.browser_type.name
        session = context.new_cdp_session(page) if engine == "chromium" else None
        if session:
            session.send("Performance.enable")
            session.send("Emulation.setCPUThrottlingRate", {"rate": rate})
        else:
            assert rate == 1
        before = _stats(session)
        data = page.evaluate(TRACK, {"scenario": scenario, "scrolling": scrolling})
        after = _stats(session)
        data.update(engine=engine, browser=browser.version, width=width, rate=rate, scenario=scenario, errors=errors,
                    stats={k: v - before[k] for k, v in after.items() if k in before}, summary=_summary(data))
        path = OUTPUT / engine / f"{scenario}-{width}-{rate}.json"
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        assert not errors, errors
        assert data["state"] == "succeeded" and data["final"] > 20
    finally:
        context.close()


def test_stream_flow(phase4_server):
    engine = os.getenv("FLOW_ENGINE", "chromium")
    assert engine in ("chromium", "webkit", "firefox")
    (OUTPUT / engine).mkdir(exist_ok=True, parents=True)
    with sync_playwright() as driver:
        # A software clock can expose work that misses a frame at 120 Hz
        # even when the host only supplies a 60 Hz headless compositor.
        options = {"firefox_user_prefs": {"layout.frame_rate": 120}} if engine == "firefox" else {}
        browser = getattr(driver, engine).launch(**options)
        try:
            devices = "390-1,1280-1" + (",390-4" if engine == "chromium" else "")
            for scenario in os.getenv("FLOW_CASES", ",".join(CASES)).split(","):
                assert scenario in CASES
                for spec in os.getenv("FLOW_DEVICES", devices).split(","):
                    width, rate = map(int, spec.split("-"))
                    _measure(browser, phase4_server, width, rate, scenario)
        finally:
            browser.close()
