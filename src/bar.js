const body = document.body;
const url = document.getElementById('url');
const back = document.getElementById('back');
const forward = document.getElementById('forward');
const reload = document.getElementById('reload');
let current = { url: '' };

// Show a clean host + path when idle, the full URL while editing.
function pretty(u) {
  try {
    const p = new URL(u);
    if (!/^https?:$/.test(p.protocol)) return u;
    return p.host.replace(/^www\./, '') + (p.pathname === '/' ? '' : p.pathname);
  } catch { return u; }
}

function render() {
  if (document.activeElement !== url) url.value = pretty(current.url || '');
  back.disabled = !current.canGoBack;
  forward.disabled = !current.canGoForward;
  reload.innerHTML = current.loading ? '&#10005;' : '&#8635;';
  reload.title = current.loading ? 'Stop' : 'Reload';
  body.classList.toggle('loading', !!current.loading);
  body.classList.toggle('done', !current.loading);
}

window.browser.onState((s) => { current = s; render(); });
window.browser.onExpanded(({ expanded, focus }) => {
  body.classList.toggle('expanded', expanded);
  if (focus) {
    url.focus();
    url.value = current.url || '';
    url.select();
  }
});

// Showing and hiding is driven from the main process (it watches the pointer), so
// there is nothing to do here except report whether the field has focus.
url.addEventListener('focus', () => { window.browser.focus(true); url.value = current.url || ''; url.select(); });
url.addEventListener('blur', () => { window.browser.focus(false); render(); });
url.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { url.blur(); window.browser.dismiss(); }
});

document.getElementById('form').addEventListener('submit', (e) => {
  e.preventDefault();
  window.browser.go(url.value);
  url.blur();
});

document.querySelectorAll('[data-cmd]').forEach((el) =>
  el.addEventListener('click', () => window.browser.cmd(el.dataset.cmd)));

// Drag the window by any empty part of the bar (including the margin around it).
const isControl = (el) => el.closest('button, input');
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || isControl(e.target)) return;
  document.documentElement.setPointerCapture(e.pointerId);
  window.browser.drag(true);
});
const endDrag = () => window.browser.drag(false);
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);
window.addEventListener('blur', endDrag);
document.addEventListener('dblclick', (e) => {
  if (!isControl(e.target)) window.browser.cmd('maximize');
});
