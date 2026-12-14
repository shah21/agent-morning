// The setup page. Everything the server sends is shown with textContent, never parsed as HTML.
import { STEPS, ROWS, configPreview, canContinue, helperText, labelPills, unpushedCopy, prStage, STALLED_COPY, valuesFromProposal, taskStage, TASK_STAGES } from './model.mjs';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const KEY = new URLSearchParams(location.search).get('k') ?? '';

// Builds an element. Strings become text nodes; attributes are set one by one.
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const icon = (id) => document.getElementById(id).content.firstElementChild.cloneNode(true);
const spin = () => h('span', { class: 'spin' });
const okMark = () => h('span', { class: 'ok' }, '✓');

let tipCount = 0;
function tip(content, label = 'More') {
  const id = `tip${++tipCount}`;
  return h('span', { class: 'tip' }, h('button', { type: 'button', 'aria-label': label, 'aria-describedby': id }, icon('infoIcon')), h('span', { role: 'tooltip', id }, content));
}

async function api(name, body = {}) {
  const res = await fetch(`/api/${name}`, { method: 'POST', headers: { 'x-setup-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

const state = { project: null, labels: [], pushChoice: null, files: [], values: {}, sources: {}, proposal: null, sampleTask: null, connected: false, merged: false, pr: null, prFiles: null, warnings: [], issueUrl: null, issueNumber: null };
let step = 0;
let reached = 0;

// ---------- track ----------
$('#stations').append(...STEPS.map((s, k) => h('button', { class: 'st', type: 'button', 'data-i': k, onclick: () => k <= reached && go(k) }, h('span', { class: 'n' }, String(k + 1)), s)));
$('#hostName').textContent = `${location.host}/setup`;

// ---------- preview ----------
const FILE_LIST = [
  ['agent.config.json', 'your commands'],
  ['.github/workflows/agent.yml', 'runs tasks'],
  ['.github/workflows/agent-check.yml', 'proves your commands'],
  ['.github/workflows/close-merged.yml', 'closes issues on merge'],
  ['.github/ISSUE_TEMPLATE/agent-task.md', 'task template'],
  ['.agent-morning/plans/first-task.md', 'your first task'],
];
const MARK = { add: ['+', 'a'], update: ['~', 'm'], keep: ['=', 'k'] };
function renderPreview() {
  $('#json').textContent = configPreview(state.values);
  const fs = $('#fileState');
  fs.textContent = state.merged ? 'added' : state.prStageNow === 'passed' ? 'tested' : 'draft';
  fs.className = `tag ${state.merged || state.prStageNow === 'passed' ? 'ok' : 'acc'}`;
  const cap = $('#asideCap');
  if (state.merged && state.pr) cap.replaceChildren('Added to your repo · ', h('a', { href: state.pr.url, target: '_blank', rel: 'noopener' }, `PR #${state.pr.number}`));
  else cap.textContent = 'These files will be added to your repo.';
  const status = Object.fromEntries((state.prFiles ?? []).map((f) => [f.path, f.status]));
  $('#others').replaceChildren(...FILE_LIST.map(([path, what]) => {
    const st = status[path] ?? 'add';
    const [sign, cls] = MARK[st];
    return h('div', {}, h('span', { class: cls }, sign), h('span', { class: 'mono' }, path), h('span', { class: 'w' }, st === 'keep' ? 'kept as it is' : what));
  }));
}

// ---------- gating ----------
function gate() {
  const lock = !canContinue(step, state);
  $('#next').disabled = lock;
  $('#nextWrap').classList.toggle('lock', lock);
}

// ---------- step 1: project ----------
let projectLoaded = false;
async function loadProject() {
  if (projectLoaded) return renderProject();
  try {
    const r = await api('project');
    projectLoaded = true;
    state.project = r.project;
    state.blocker = r.blocker;
    state.labels = r.labels ?? [];
    renderProject();
    renderLabels();
  } catch (e) {
    $('#projectArea').replaceChildren(errorBox(e.message, loadProject));
  }
}

function renderProject() {
  const p = state.project;
  if (!p) return;
  $('#s1name').textContent = p.name;
  $('#repoName').textContent = p.name;
  $('#s1lede').replaceChildren("You're signed in to GitHub as ", h('b', {}, p.login), '.');
  const card = h('div', { class: 'rcard' },
    h('div', { class: 'top' }, icon('ghIcon'),
      h('div', {}, h('div', { class: 'nm' }, h('span', { class: 'o' }, `${p.owner}/`), p.name),
        h('div', { class: 'sub' }, h('span', { class: 'mono' }, p.dir), h('span', {}, '·'), h('span', {}, 'branch ', h('span', { class: 'mono' }, p.branch)))),
      h('span', { class: 'pill' }, p.private ? 'Private' : 'Public')),
    h('div', { class: 'checks' },
      h('span', {}, okMark(), ' ', h('b', {}, 'Repo is on GitHub')),
      p.admin ? h('span', {}, okMark(), ' ', h('b', {}, "You're an admin"), tip('Only repo admins can save secrets and let the agent open pull requests.', 'Why admin access is needed')) : null));
  const parts = [h('div', { class: 'repos' }, card)];
  if (state.blocker) {
    parts.push(h('div', { class: 'blocker' }, h('b', {}, state.blocker.title), h('p', {}, state.blocker.detail)));
  } else if (p.unpushed > 0) {
    parts.push(pushBox(p));
  }
  $('#projectArea').replaceChildren(...parts);
  gate();
}

function pushBox(p) {
  const copy = unpushedCopy(p.unpushed, p.defaultBranch);
  const commits = p.unpushed === 1 ? '1 commit' : `${p.unpushed} commits`;
  if (state.pushChoice === 'pushed') return h('div', { class: 'okline' }, h('span', {}, okMark(), ' ', h('b', {}, `${commits} pushed`), ` to ${p.defaultBranch}`));
  if (state.pushChoice === 'skipped') return h('div', { class: 'okline' }, h('span', {}, `Continuing without the ${commits === '1 commit' ? 'local commit' : `${p.unpushed} local commits`}.`));
  const box = h('div', { class: 'callbox' }, h('b', {}, copy.title), h('p', {}, copy.detail));
  const acts = h('div', { class: 'acts' });
  const pushBtn = h('button', { class: 'btn sm pri', type: 'button' }, 'Push them');
  const skipBtn = h('button', { class: 'btn sm', type: 'button', onclick: () => { state.pushChoice = 'skipped'; renderProject(); } }, 'Continue without them');
  pushBtn.addEventListener('click', async () => {
    pushBtn.disabled = true;
    skipBtn.disabled = true;
    pushBtn.replaceChildren(spin(), ' Pushing…');
    try {
      await api('pushCommits');
      state.pushChoice = 'pushed';
      renderProject();
    } catch (e) {
      box.replaceChildren(h('b', {}, copy.title), h('p', { class: 'fail-msg' }, e.message), acts);
      pushBtn.disabled = false;
      skipBtn.disabled = false;
      pushBtn.replaceChildren('Push them');
    }
  });
  acts.append(pushBtn, skipBtn);
  box.append(acts);
  return box;
}

function errorBox(message, retry) {
  return h('div', { class: 'failbox' }, h('div', { class: 'fail-msg' }, message), h('div', { class: 'acts' }, h('button', { class: 'btn sm', type: 'button', onclick: retry }, 'Try again')));
}

// ---------- step 2: install & test ----------
let filesLoaded = false;
async function loadSetupFiles() {
  if (filesLoaded) return;
  try {
    const r = await api('setupFiles');
    filesLoaded = true;
    state.files = r.files;
    showHelper();
  } catch (e) {
    $('#helperT').textContent = e.message;
  }
}

function showHelper() {
  const text = helperText(state.files);
  const t = $('#helperT');
  if (!state.files.length) {
    t.textContent = text;
    $('#formArea').hidden = false;
    renderForm();
    return;
  }
  const first = state.files[0];
  t.replaceChildren(text.slice(0, text.length - first.length), h('span', { class: 'mono' }, first), tip(h('span', {}, 'Claude never reads ', h('code', {}, '.env*'), ' files, keys, or anything git ignores.'), 'What Claude reads'));
}

$('#fillBtn').addEventListener('click', async () => {
  const btn = $('#fillBtn');
  btn.disabled = true;
  $('#proposeErr').hidden = true;
  $('#helperT').replaceChildren(spin(), ' Claude is reading your setup files…');
  $('#readBox').hidden = true;
  $('#c2reads').replaceChildren();
  try {
    const r = await api('propose');
    state.proposal = r.proposal;
    state.sampleTask = r.proposal.sampleTask;
    $('#readBox').hidden = false;
    const findings = r.proposal.findings;
    findings.forEach((f, k) => {
      const row = h('div', {}, okMark(), h('span', { class: 'f' }, f.file), h('span', { class: 'w' }, f.text));
      $('#c2reads').append(row);
      setTimeout(() => row.classList.add('show'), 150 + k * 250);
    });
    setTimeout(() => {
      const { values, sources } = valuesFromProposal(r.proposal.commands);
      state.values = values;
      state.sources = sources;
      $('#formArea').hidden = false;
      renderForm(true);
      const n = findings.length;
      $('#helperT').replaceChildren(okMark(), ` Filled in from ${n} ${n === 1 ? 'file' : 'files'}. Change anything that looks wrong.`);
      btn.disabled = false;
      btn.textContent = '✦ Fill in again';
      renderPreview();
      renderHeads();
      gate();
    }, 150 + findings.length * 250 + 150);
  } catch (e) {
    btn.disabled = false;
    showHelper();
    const box = $('#proposeErr');
    box.hidden = false;
    box.replaceChildren(errorBox(e.message, () => $('#fillBtn').click()));
  }
});

function renderForm(flash = false) {
  const shown = ROWS.filter(([k]) => k === 'install' || k === 'test' || state.values[k] !== undefined);
  $('#c2form').replaceChildren(...shown.map(([k, label, hint]) => {
    const input = h('input', { class: `mono${flash && state.values[k] ? ' fill' : ''}`, id: `c-${k}`, 'data-k': k, placeholder: k === 'install' ? 'e.g. npm install' : k === 'test' ? 'e.g. npm test' : '', spellcheck: 'false', autocomplete: 'off' });
    input.value = state.values[k] ?? '';
    input.addEventListener('input', () => {
      state.values[k] = input.value;
      renderPreview();
      gate();
    });
    return h('div', { class: 'c2-row' }, h('label', { for: `c-${k}` }, label, hint ? h('small', {}, hint) : null), input, state.sources[k] ? h('span', { class: 'from' }, `from ${state.sources[k]}`) : null);
  }));
}

// ---------- step 3: Claude ----------
let secretChecked = false;
function showConnected() {
  $('#claudeRow').replaceChildren(h('span', { class: 'tag ok' }, '✓ Connected'), h('span', { class: 'muted' }, 'Saved privately in your repo.'));
}
async function checkSecret() {
  if (secretChecked || state.connected) return;
  try {
    const r = await api('secret');
    secretChecked = true;
    if (r.connected) {
      state.connected = true;
      showConnected();
      gate();
    }
  } catch {
    // Connecting again works either way.
  }
}
$('#claudeBtn').addEventListener('click', async () => {
  const row = $('#claudeRow');
  const original = [...row.childNodes];
  row.replaceChildren(h('div', { class: 'signin' },
    h('div', { class: 'signin-h' }, spin(), 'Finish in your browser and terminal'),
    h('ol', {},
      h('li', {}, 'Sign in to Claude in the browser tab that just opened.'),
      h('li', {}, 'If the browser shows a code, copy it and paste it into your ', h('b', {}, 'terminal'), ', the window where you ran setup. Press ', h('span', { class: 'kbd' }, 'Enter'), ". Don't paste it here."),
      h('li', {}, 'Come back to this page. Setup saves your sign-in to GitHub by itself. You never see or paste the token.')),
    h('p', { class: 'help' }, 'No browser tab opened? Copy the link shown in your terminal.')));
  try {
    const r = await api('connectClaude');
    if (r.connected) {
      state.connected = true;
      showConnected();
    } else {
      row.replaceChildren(...original, h('span', { class: 'fail-msg small' }, "That didn't finish. Try again."));
    }
  } catch (e) {
    row.replaceChildren(...original, h('span', { class: 'fail-msg small' }, e.message));
  }
  gate();
});

// ---------- step 4: review ----------
function renderLabels() {
  const { shown, more } = labelPills(state.labels);
  const pill = (l) => h('span', { class: 'lbl' }, l);
  const parts = shown.map(pill);
  if (more.length) {
    const id = 'lblTip';
    parts.push(h('span', { class: 'tip' }, h('button', { type: 'button', class: 'more', 'aria-describedby': id }, `+${more.length} more`), h('span', { role: 'tooltip', id }, ...more.flatMap((l) => [h('code', {}, l), ' ']))));
  }
  parts.push(h('span', { class: 'd' }, 'Add ', pill('agent'), ' to an issue to start a task. The rest show its status.'));
  $('#labelRow').replaceChildren(...parts);
}

function renderHeads() {
  const list = state.prFiles ? state.warnings : state.proposal?.warnings ?? [];
  const box = $('#headsUp');
  box.hidden = !list.length;
  box.replaceChildren(h('div', { class: 'also-h' }, 'Heads up · also in the pull request'), ...list.map((w) => h('div', { class: 'also-r' }, h('span', { class: 'v' }, h('b', {}, w.title), h('span', { class: 'd' }, w.detail)))));
}

let pollTimer = null;
let openedAt = 0;
function stopPolling() {
  clearTimeout(pollTimer);
  pollTimer = null;
}

function prButton() {
  return h('button', { class: 'btn pri', type: 'button', onclick: openPr }, 'Open pull request');
}

async function openPr() {
  stopPolling();
  const row = $('#prRow');
  row.replaceChildren(spin(), h('span', { class: 'muted' }, 'Opening the pull request…'));
  try {
    const r = await api('openPr', { values: state.values });
    state.pr = { number: r.number, url: r.url };
    state.prFiles = r.files;
    state.warnings = r.warnings;
    openedAt = Date.now();
    renderHeads();
    renderPreview();
    renderPr('running', null);
    poll();
  } catch (e) {
    row.replaceChildren(prButton(), errorBox(e.message, openPr));
  }
}

async function poll() {
  try {
    const status = await api('prStatus', { number: state.pr.number });
    const stage = prStage(status, (Date.now() - openedAt) / 1000);
    renderPr(stage, status);
    if (stage === 'merged') return;
  } catch {
    // A missed poll is retried on the next tick.
  }
  pollTimer = setTimeout(poll, 5000);
}

function renderPr(stage, status) {
  state.prStageNow = stage;
  const { number, url } = state.pr;
  const row = $('#prRow');
  const open = h('span', { class: 'tag acc' }, `PR #${number} open`);
  const gh = (text) => h('a', { class: 'btn sm pri', href: url, target: '_blank', rel: 'noopener' }, text);
  if (stage === 'running') {
    row.replaceChildren(open, h('span', { class: 'muted' }, spin(), ' Running your install and test commands on GitHub…', tip('Checks your commands work on GitHub before Claude relies on them. No Claude usage.', 'Why this runs')));
  } else if (stage === 'passed') {
    row.replaceChildren(open, h('span', { class: 'tag ok' }, '✓ Your commands pass on GitHub'), gh('Review and merge on GitHub ↗'), h('span', { class: 'muted' }, spin(), ' Waiting for the merge…'));
  } else if (stage === 'failed') {
    const f = status?.failed;
    const msg = f?.name ? `${f.name} failed on GitHub: ${f.command}` : 'A command failed on GitHub.';
    row.replaceChildren(open, h('div', { class: 'failbox' }, h('div', { class: 'fail-msg' }, msg),
      h('div', { class: 'acts' }, h('a', { class: 'btn sm', href: url, target: '_blank', rel: 'noopener' }, 'View on GitHub ↗'),
        h('button', { class: 'btn sm pri', type: 'button', onclick: () => { stopPolling(); $('#prRow').replaceChildren(prButton()); go(1); } }, 'Change the commands'))));
  } else if (stage === 'stalled') {
    row.replaceChildren(open, h('div', { class: 'failbox' }, h('div', {}, STALLED_COPY), h('div', { class: 'acts' }, h('a', { class: 'btn sm', href: url, target: '_blank', rel: 'noopener' }, 'View on GitHub ↗'))));
  } else if (stage === 'merged') {
    state.merged = true;
    const by = status?.mergedBy ?? state.project?.login ?? '';
    row.replaceChildren(h('span', { class: 'tag ok' }, `✓ PR #${number} merged${by ? ` by ${by}` : ''}`), h('span', { class: 'muted' }, `agent-morning can now take tasks on ${state.project?.fullName ?? 'your repo'}.`));
  }
  renderPreview();
  gate();
}
$('#prBtn').addEventListener('click', openPr);

// ---------- step 5: first task ----------
async function startTask() {
  const next = $('#next');
  next.disabled = true;
  next.replaceChildren(spin(), ' Starting…');
  $('#taskErr').hidden = true;
  try {
    const r = await api('startTask');
    state.issueUrl = r.url;
    state.issueNumber = r.number;
    $('#issueLink').textContent = r.url.replace('https://', '');
    $('#issueLink').href = r.url;
    $('#openIssue').href = r.url;
    $('#firstTask').hidden = true;
    $('#doneBox').hidden = false;
    next.hidden = true;
    $('#prev').hidden = true;
    renderTimeline({ labels: ['agent'], pr: null, comment: null });
    pollTask();
  } catch (e) {
    next.textContent = 'Start task';
    $('#taskErr').hidden = false;
    $('#taskErr').replaceChildren(errorBox(e.message, startTask));
    gate();
  }
}
// The timeline follows the issue while the page is open, and stops once there is a PR or a block.
function renderTimeline(status) {
  const stage = taskStage(status);
  const at = stage === 'blocked' ? 2 : TASK_STAGES.findIndex((s) => s.key === stage);
  const rows = TASK_STAGES.map((s, k) => {
    if (k === 2 && stage === 'blocked') {
      const why = status.comment ? h('a', { href: status.comment, target: '_blank', rel: 'noopener' }, 'See the comment on the issue') : 'See the comment on the issue';
      return h('div', { class: 'blk' }, 'Blocked', h('span', { class: 'sub' }, why, ' for what stopped it'));
    }
    let sub = s.detail;
    if (k === 2 && stage === 'done' && status.pr) sub = h('span', {}, h('a', { href: status.pr.url, target: '_blank', rel: 'noopener' }, `PR #${status.pr.number} · ${status.pr.title}`), ' is ready to review');
    // Done is the end: shown finished (green), not as the current step.
    const cls = k < at || (k === at && stage === 'done') ? 'past' : k === at ? 'on' : '';
    return h('div', { class: cls }, s.title, h('span', { class: 'sub' }, sub));
  });
  $('#timeline').replaceChildren(...rows);
  $('#livebar').hidden = stage === 'done' || stage === 'blocked';
  return stage;
}

async function pollTask() {
  try {
    const stage = renderTimeline(await api('taskStatus', { number: state.issueNumber }));
    if (stage === 'done' || stage === 'blocked') return;
  } catch {
    // A missed poll is retried on the next tick.
  }
  setTimeout(pollTask, 10000);
}

$('#copyBtn').addEventListener('click', async (e) => {
  try {
    await navigator.clipboard.writeText($('#issueLink').href);
    e.target.textContent = 'Copied';
  } catch {
    e.target.textContent = 'Copy failed';
  }
});

// ---------- navigation ----------
function go(n) {
  step = Math.max(0, Math.min(STEPS.length - 1, n));
  reached = Math.max(reached, step);
  $$('.pane').forEach((p, k) => p.classList.toggle('show', k === step));
  $$('.st').forEach((s, k) => {
    s.classList.toggle('on', k === step);
    s.classList.toggle('done', k < step);
    s.querySelector('.n').textContent = k < step ? '✓' : String(k + 1);
  });
  $('#rail').style.width = `${(step / (STEPS.length - 1)) * 100}%`;
  $('#mFill').style.width = `${((step + 1) / STEPS.length) * 100}%`;
  $('#mName').textContent = STEPS[step];
  $('#mNum').textContent = `Step ${step + 1} of ${STEPS.length}`;
  if (!state.issueUrl) $('#next').textContent = step === STEPS.length - 1 ? 'Start task' : 'Continue →';
  $('#prev').hidden = step === 0 || Boolean(state.issueUrl);
  if (step === 0) loadProject();
  if (step === 1) loadSetupFiles();
  if (step === 2) checkSecret();
  if (step === 3) renderHeads();
  if (step === 4) $('#sampleText').textContent = state.sampleTask?.summary ?? '';
  gate();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('#prev').addEventListener('click', () => go(step - 1));
$('#next').addEventListener('click', () => {
  if (!canContinue(step, state)) return;
  if (step < STEPS.length - 1) go(step + 1);
  else startTask();
});

// Tooltips: shrink each box to its longest wrapped line (CSS alone keeps the max width).
function fitTip(t) {
  if (!t) return;
  t.style.width = '';
  const r = document.createRange();
  r.selectNodeContents(t);
  const rects = [...r.getClientRects()];
  if (!rects.length) return;
  const w = Math.max(...rects.map((x) => x.right)) - Math.min(...rects.map((x) => x.left));
  t.style.width = `${Math.ceil(w + 26)}px`;
}
for (const ev of ['pointerover', 'focusin']) {
  document.addEventListener(ev, (e) => {
    const t = e.target.closest?.('.tip');
    if (t) fitTip(t.querySelector('[role=tooltip]'));
  });
}
// Static ⓘ placeholders in the markup.
for (const el of $$('.tip[data-tip]')) el.replaceWith(tip(el.dataset.tip, el.dataset.label));

renderPreview();
go(0);
