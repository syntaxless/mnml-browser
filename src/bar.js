const body = document.body;
const url = document.getElementById('url');
const back = document.getElementById('back');
const forward = document.getElementById('forward');
const reload = document.getElementById('reload');
let current = { url: '' };
let collapseTimer = null;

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

// Reveal on hover over the top strip; hide shortly after the pointer leaves,
// unless the user is typing in the address field.
document.documentElement.addEventListener('mouseenter', () => {
  clearTimeout(collapseTimer);
  window.browser.hover(true);
});
document.documentElement.addEventListener('mouseleave', () => {
  clearTimeout(collapseTimer);
  collapseTimer = setTimeout(() => {
    if (document.activeElement !== url) window.browser.hover(false);
  }, 350);
});

url.addEventListener('focus', () => { url.value = current.url || ''; url.select(); });
url.addEventListener('blur', () => { render(); if (!document.querySelector(':hover')) window.browser.hover(false); });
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

document.getElementById('bar').addEventListener('dblclick', (e) => {
  if (e.target.id === 'bar') window.browser.cmd('maximize');
});
