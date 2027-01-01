import {afterEach, describe, expect, it, vi} from 'vitest';
import {loadScripts} from './helpers/appWindow.mjs';

const windows = [];
afterEach(() => windows.splice(0).forEach(window => window.close()));

function boot(mobile = true) {
  const listeners = [];
  const media = {matches:mobile, addEventListener:(_, fn) => listeners.push(fn)};
  const env = loadScripts(['static/js/mobile-header.js'], {
    body:`<header class="app-mobile-header"><button id="toggleSidebarButton"></button><nav id="viewSwitch"><button class="view-switch-btn">Watches</button></nav>
      <button id="mobileChatTitle"><span class="app-mobile-title-text"></span></button><div id="mobileConversationActions"><button id="mobileNewRunButton"></button></div></header>
      <aside class="sidebar"><div class="sidebar-head"><button id="newRunButton"></button></div><button id="sidebarToggleInner"></button><div id="mobileSidebarViews"></div><div class="sidebar-pinned"><div class="sidebar-tasks"></div><button id="sidebarProjects"></button><ul id="sidebarPins"></ul></div><div id="desktopSidebarViews"></div><div class="sidebar-content"><div id="list"></div></div><div class="sidebar-footer-row"></div></aside>
      <h1 id="appHeading"></h1>
      <section id="consensusOutput"><div id="consensusAnswerBody">A completed answer.</div>
        <footer id="runProvenance"><span id="before"></span><span id="consensusFooterActions"><button id="action">Share</button><button class="consensus-actions-toggle" aria-label="Citation and copy options"></button></span><span id="after"></span></footer></section>
      <div id="watchDashboard" hidden></div>`,
    before(window) { window.matchMedia = () => media; }
  });
  windows.push(env.window);
  return {...env, resize(value) { media.matches=value; listeners.forEach(fn => fn()); }};
}

describe('mobile action placement', () => {
  it('moves the actual controls and restores their exact desktop slots without duplicates', () => {
    const {document, resize}=boot(false);
    const actions=document.getElementById('consensusFooterActions');
    const views=document.getElementById('viewSwitch');
    const listener=vi.fn();document.getElementById('action').addEventListener('click',listener);
    resize(true);
    expect(actions.parentElement.id).toBe('mobileConversationActions');
    expect(views.parentElement.id).toBe('mobileSidebarViews');
    expect(document.querySelector('.sidebar-footer-row #viewSwitch')).toBe(views);
    expect(document.querySelector('.sidebar-footer-row #newRunButton')).not.toBeNull();
    document.getElementById('action').click();expect(listener).toHaveBeenCalledOnce();
    resize(false);
    expect(actions.previousElementSibling.id).toBe('before');
    expect(actions.nextElementSibling.id).toBe('after');
    expect(views.parentElement.id).toBe('desktopSidebarViews');
    expect(document.querySelector('.sidebar-head #newRunButton')).not.toBeNull();
    expect(document.querySelectorAll('#action')).toHaveLength(1);
    expect(actions.hidden).toBe(false);
  });
  it('lets Tasks and Projects scroll with the list on a phone and puts them back on a desktop', () => {
    const {document, resize}=boot(false);
    const row=document.querySelector('.sidebar-tasks');
    expect(row.parentElement.className).toBe('sidebar-pinned');
    resize(true);
    expect(document.querySelector('.sidebar-content').firstElementChild).toBe(row);
    expect(row.nextElementSibling.id).toBe('sidebarProjects');
    expect(document.getElementById('sidebarProjects').nextElementSibling.id).toBe('sidebarPins');
    expect(document.getElementById('sidebarPins').nextElementSibling.id).toBe('list');
    resize(false);
    expect(row.parentElement.className).toBe('sidebar-pinned');
    expect(document.querySelectorAll('.sidebar-tasks')).toHaveLength(1);
    expect(row.nextElementSibling.id).toBe('sidebarProjects');
  });
  it('keeps the working switch reachable with the desktop sidebar closed', async () => {
    const {document}=boot(false);
    const sidebar=document.querySelector('.sidebar');
    const views=document.getElementById('viewSwitch');
    const listener=vi.fn();
    views.querySelector('button').addEventListener('click',listener);
    sidebar.classList.add('collapsed');
    await Promise.resolve();
    expect(views.parentElement.tagName).toBe('HEADER');
    sidebar.classList.remove('collapsed');
    await Promise.resolve();
    expect(views.parentElement.id).toBe('desktopSidebarViews');
    expect(document.querySelectorAll('#viewSwitch')).toHaveLength(1);
    views.querySelector('button').click();
    expect(listener).toHaveBeenCalledOnce();
  });
  it('moves the title aside for a third glyph beside it', async () => {
    const {document, window}=boot();
    const header=document.querySelector('header');
    document.getElementById("appHeading").textContent = "A chat";
    header.insertAdjacentHTML('beforeend','<div><button class="temporary-chat-button" hidden></button><button class="temporary-chat-button"></button></div>');
    const frame=() => new Promise(resolve => window.requestAnimationFrame(() => window.setTimeout(resolve)));
    await frame();
    expect(header.classList.contains('has-chat-tools')).toBe(false);
    expect(header.classList.contains('has-title')).toBe(true);
    header.querySelector('.temporary-chat-button').hidden=false;
    await frame();
    expect(header.classList.contains('has-chat-tools')).toBe(true);
    expect(document.querySelector('.app-mobile-title-text').textContent).toBe('A chat');
    header.querySelector('.temporary-chat-button').hidden=true;
    await frame();
    expect(header.classList.contains('has-chat-tools')).toBe(false);
  });
  it('hides actions for incomplete, cleared and Watch views and restores them for the answer', async () => {
    const {document}=boot();
    const actions=document.getElementById('consensusFooterActions');
    expect(actions.hidden).toBe(false);
    for (const [node, attribute, value] of [
      [document.getElementById('runProvenance'),'hidden',''],
      [document.getElementById('consensusOutput'),'class','is-hidden'],
      [document.body,'class','is-hero']
    ]) {
      node.setAttribute(attribute,value);await Promise.resolve();expect(actions.hidden).toBe(true);
      node.removeAttribute(attribute);await Promise.resolve();expect(actions.hidden).toBe(false);
    }
    document.getElementById('watchDashboard').hidden=false;await Promise.resolve();
    expect(actions.hidden).toBe(true);
    document.getElementById('watchDashboard').hidden=true;await Promise.resolve();
    expect(actions.hidden).toBe(false);
  });
  it('names the menu toggle for what it opens in the island and in the footer', () => {
    const {document, resize}=boot(false);
    const toggle=document.querySelector('.consensus-actions-toggle');
    expect(toggle.getAttribute('aria-label')).toBe('Citation and copy options');
    resize(true);
    expect(toggle.getAttribute('aria-label')).toBe('Share, copy and cite');
    expect(toggle.title).toBe('Share, copy and cite');
    resize(false);
    expect(toggle.getAttribute('aria-label')).toBe('Citation and copy options');
  });
  it('uses the existing new-comparison action and closes the sidebar after switching views', () => {
    const {document}=boot();
    const newRun=vi.fn(), closeSidebar=vi.fn();
    document.getElementById('newRunButton').addEventListener('click',newRun);
    document.getElementById('sidebarToggleInner').addEventListener('click',closeSidebar);
    document.getElementById('mobileNewRunButton').click();expect(newRun).toHaveBeenCalledOnce();
    document.querySelector('.sidebar').classList.add('active');
    document.querySelector('.view-switch-btn').click();expect(closeSidebar).toHaveBeenCalledOnce();
  });
});

describe('the edge under the bar', () => {
  it('skips layout on unrelated class changes but follows the visible scroll container', async () => {
    const {window, document} = boot(false);
    const read = vi.fn(() => 0);
    Object.defineProperty(window, 'scrollY', {get: read, configurable: true});
    const watch = document.getElementById('watchDashboard');
    const bar = document.querySelector('.app-mobile-header');
    document.body.classList.add('is-resizing-sidebar');
    await Promise.resolve();
    expect(read).not.toHaveBeenCalled();
    watch.scrollTop = 500;
    watch.hidden = false;
    await Promise.resolve();
    expect(bar.classList.contains('is-scrolled')).toBe(true);
    watch.hidden = true;
    await Promise.resolve();
    expect(bar.classList.contains('is-scrolled')).toBe(false);
  });

  it('fades in under a finger and stands at once where a chat opens far down', () => {
    const {window, document} = boot();
    const bar = document.querySelector('.app-mobile-header');
    const scroll = y => {
      Object.defineProperty(window, 'scrollY', {value: y, configurable: true});
      window.dispatchEvent(new window.Event('scroll'));
      return ['is-scrolled', 'is-edge-set'].map(name => bar.classList.contains(name));
    };
    expect(scroll(12)).toEqual([true, false]);
    expect(scroll(0)).toEqual([false, false]);
    expect(scroll(5000)).toEqual([true, true]);
    expect(scroll(5010)).toEqual([true, false]);
    expect(scroll(0)).toEqual([false, true]);
  });
});
