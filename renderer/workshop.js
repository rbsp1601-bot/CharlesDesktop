// Workshop window: one build plan from the vault, with its drawings, steps and parts.
const C = window.charles;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const img = (rel) => 'vault://v/' + rel.split('/').map(encodeURIComponent).join('/') + '?t=' + Date.now();

let build = null;
let view = 0;        // which drawing tab
let step = -1;       // selected step, -1 = none
let playing = null;

$('minBtn').onclick = () => C.workshopMinimise();
$('maxBtn').onclick = () => C.workshopMaximise();
$('closeBtn').onclick = () => { stop(); C.workshopClose(); };
$('allBtn').onclick = () => { stop(); showList(); };
$('obsBtn').onclick = () => build && C.openVaultFile(build.file);
$('playBtn').onclick = () => (playing ? stop() : play());
document.addEventListener('keydown', (e) => {
  if (!build) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); selectStep(Math.min(step + 1, build.steps.length - 1)); }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); selectStep(Math.max(step - 1, 0)); }
  if (e.key === ' ') { e.preventDefault(); playing ? stop() : play(); }
  if (e.key === 'Escape') C.workshopClose();
});

function show(el, on) { el.classList.toggle('hide', !on); }

async function showList() {
  build = null;
  $('title').textContent = 'Workshop';
  $('sub').textContent = 'Your builds';
  for (const id of ['tabs', 'steps', 'parts', 'player', 'allBtn', 'obsBtn']) show($(id), false);
  const builds = await C.listBuilds();
  const stage = $('stage');
  if (!builds.length) {
    stage.innerHTML = '<div class="empty">No builds yet. Ask Charles something like “How do I make a mini lathe from my drill?” and the plan will appear here.</div>';
    return;
  }
  stage.innerHTML = '<div class="list"><div class="label">Your builds</div></div>';
  const list = stage.firstChild;
  for (const b of builds) {
    const btn = document.createElement('button');
    btn.textContent = b.title;
    btn.onclick = () => open(b.file);
    list.appendChild(btn);
  }
}

async function open(rel, keep) {
  const b = rel && await C.readBuild(rel);
  if (!b) { showList(); return; }
  if (!keep) { view = 0; step = -1; stop(); }
  build = b;
  C.selectBuild(rel);
  $('title').textContent = b.title;
  $('sub').textContent = [b.time, b.level, b.cost && b.cost + ' of parts', b.prints && (b.prints + (b.prints === '1' ? ' print' : ' prints'))].filter(Boolean).join(' · ') || b.intro;
  show($('allBtn'), true); show($('obsBtn'), true);
  renderTabs(); renderSteps(); renderParts(); renderStage();
}

function renderTabs() {
  const tabs = $('tabs');
  tabs.innerHTML = '';
  show(tabs, build.views.length > 1);
  build.views.forEach((v, i) => {
    const t = document.createElement('button');
    t.setAttribute('role', 'tab');
    t.setAttribute('aria-selected', String(i === view && step < 0));
    t.textContent = v.label;
    t.onclick = () => { stop(); view = i; step = -1; renderTabs(); renderSteps(); renderStage(); };
    tabs.appendChild(t);
  });
}

function renderSteps() {
  const el = $('steps');
  show(el, build.steps.length > 0);
  el.innerHTML = '<div class="label">Steps</div>';
  build.steps.forEach((s, i) => {
    const b = document.createElement('button');
    b.className = 'step' + (i < step ? ' done' : '') + (i === step ? ' on done' : '');
    b.innerHTML = `<span class="n">${i + 1}</span><span>${esc(s.text)}${s.image ? '<svg class="pic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="has a drawing"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 16l5-5 4 4 3-3 6 6"/></svg>' : ''}</span>`;
    b.onclick = () => { stop(); selectStep(i); };
    el.appendChild(b);
  });
  if (build.safety.length) {
    const sf = document.createElement('div');
    sf.className = 'safety';
    sf.innerHTML = '<b>Safety</b>' + build.safety.map(esc).join('<br>');
    el.appendChild(sf);
  }
  // player
  show($('player'), build.steps.length > 0);
  const ticks = $('ticks');
  ticks.innerHTML = '';
  build.steps.forEach((_s, i) => {
    const t = document.createElement('button');
    t.className = i <= step ? 'done' : '';
    t.setAttribute('aria-label', 'Step ' + (i + 1));
    t.innerHTML = '<i></i>';
    t.onclick = () => { stop(); selectStep(i); };
    ticks.appendChild(t);
  });
  $('count').textContent = step >= 0 ? `Step ${step + 1} of ${build.steps.length}` : `${build.steps.length} steps`;
}

function renderParts() {
  const el = $('parts');
  show(el, build.parts.length > 0);
  const have = build.parts.filter((p) => p.have).length;
  el.innerHTML = `<div class="label">Parts · ${have} of ${build.parts.length} ready</div>`;
  build.parts.forEach((p) => {
    const row = document.createElement('label');
    row.className = 'part' + (p.have ? ' have' : '');
    row.innerHTML = `<input type="checkbox" ${p.have ? 'checked' : ''}><span>${esc(p.name)}${p.note ? `<small>${esc(p.note)}</small>` : ''}</span>`;
    row.querySelector('input').onchange = async (e) => {
      p.have = e.target.checked;
      row.classList.toggle('have', p.have);
      await C.togglePart(build.file, p.line, p.have);
      el.querySelector('.label').textContent = `Parts · ${build.parts.filter((x) => x.have).length} of ${build.parts.length} ready`;
    };
    el.appendChild(row);
  });
  const foot = document.createElement('div');
  foot.className = 'foot';
  const copy = document.createElement('button');
  copy.className = 'btn primary'; copy.textContent = 'Copy shopping list';
  copy.onclick = async () => {
    const need = build.parts.filter((x) => !x.have).map((x) => '- ' + x.name + (x.note ? ' (' + x.note + ')' : ''));
    await navigator.clipboard.writeText(build.title + ' shopping list\n' + (need.join('\n') || 'Nothing to buy: you have it all.'));
    copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy shopping list'; }, 1500);
  };
  const folder = document.createElement('button');
  folder.className = 'btn'; folder.textContent = 'Open folder';
  folder.onclick = () => C.openBuildFolder(build.file);
  foot.append(copy, folder);
  el.appendChild(foot);
}

function renderStage() {
  const stage = $('stage');
  const s = step >= 0 ? build.steps[step] : null;
  const pic = (s && s.image) || (build.views[view] && build.views[view].file) || (build.views[0] && build.views[0].file);
  stage.innerHTML = '';
  if (pic) {
    const im = document.createElement('img');
    im.src = img(pic);
    im.alt = s ? 'Drawing for step ' + (step + 1) : (build.views[view] ? build.views[view].label + ' view' : 'Blueprint');
    stage.appendChild(im);
  } else {
    stage.innerHTML = '<div class="empty">No drawing for this build yet. Ask Charles to draw it.</div>';
  }
  if (s) {
    const cap = document.createElement('div');
    cap.className = 'caption';
    cap.textContent = `${step + 1}. ${s.text}`;
    stage.appendChild(cap);
  }
}

function selectStep(i) {
  step = i;
  renderTabs(); renderSteps(); renderStage();
  const on = $('steps').querySelector('.step.on'); if (on) on.scrollIntoView({ block: 'nearest' });
}

function play() {
  if (!build || !build.steps.length) return;
  if (step >= build.steps.length - 1) step = -1;
  selectStep(step + 1);
  $('playIcon').innerHTML = '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>';
  $('playBtn').setAttribute('aria-label', 'Pause');
  playing = setInterval(() => {
    if (step >= build.steps.length - 1) { stop(); return; }
    selectStep(step + 1);
  }, 4500);
}
function stop() {
  if (playing) clearInterval(playing);
  playing = null;
  $('playIcon').innerHTML = '<path d="M7 4l13 8-13 8z"/>';
  $('playBtn').setAttribute('aria-label', 'Play steps');
}

C.onOpenBuild((rel) => (rel ? open(rel) : showList()));
C.onBuildChanged((rel) => { if (build && build.file === rel) open(rel, true); });
C.workshopFile().then((rel) => (rel ? open(rel) : showList()));
