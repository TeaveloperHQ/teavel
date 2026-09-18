/*
  관리 화면.

  틀이 없다(리액트도, 번들러도 없다). 이 화면은 exe 안에 묻혀 교사 PC 로 가는데,
  그 PC 는 인터넷을 안 쓴다는 것이 Teavel 의 약속이라 CDN 을 부를 수 없고,
  묶어서 넣으면 그만큼 exe 가 커진다. 여기서 필요한 것은 표 몇 개와 단추 몇 개다.

  판단은 여기 없다. 무엇이 정리 후보이고 어느 반이 어느 팀인지는 전부 서버(C#)가 정해
  내려 주고, 이 파일은 그것을 그리고 누른 것을 돌려보낸다.

  낱장은 셋뿐이다 — 구성원 · 팀 · 그룹. 그보다 잘게 나누면 관리자가 '어느 낱장으로
  가야 하나' 부터 정해야 하고, 그것부터가 막히는 자리다.
*/

'use strict';

// ── 열쇠 ────────────────────────────────────────────────────────────────
//
// 첫 주소(?t=…)로 한 번 받고 주소창에서 지운다. 주소창에 남겨 두면 관리자가
// 그대로 복사해 어딘가에 붙일 수 있다. 새로 고쳐도 살아 있게 세션에 둔다.

const KEY = (() => {
  const fromUrl = new URLSearchParams(location.search).get('t');
  if (fromUrl) {
    sessionStorage.setItem('teavel-key', fromUrl);
    history.replaceState(null, '', location.pathname + location.hash);
    return fromUrl;
  }
  return sessionStorage.getItem('teavel-key') || '';
})();

async function api(path, body, raw) {
  const opt = { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Teavel-Token': KEY } };

  if (body !== undefined) {
    // 파일 이름은 퍼센트로 감싼다. HTTP 머리글은 라틴 문자만 실려서
    // '명단.xlsx' 를 그대로 붙이면 fetch 가 그 자리에서 거부한다.
    if (raw) { opt.body = body; opt.headers['X-Teavel-Filename'] = encodeURIComponent(raw); }
    else { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  }

  const res = await fetch(path, opt);
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

// ── 잔손 ────────────────────────────────────────────────────────────────

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

let toastTimer = 0;
function toast(text, bad) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.toggle('bad', !!bad);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 7000 : 3500);
}

/** 창 하나를 띄우고 안을 채운다. 닫으면 정리된다. */
function veil(html, onReady) {
  const el = document.createElement('div');
  el.id = 'veil';
  el.innerHTML = `<div class="box" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(el);

  const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };

  document.addEventListener('keydown', onKey);
  el.onclick = e => { if (e.target === el) close(); };

  if (onReady) onReady(el, close);
  return close;
}

/** 물어보는 창. 확인이면 적은 값(또는 true), 아니면 null. */
function ask({ title, body, confirm, danger, field, placeholder }) {
  return new Promise(resolve => {
    const close = veil(`
      <h3>${esc(title)}</h3>
      <div>${body || ''}</div>
      ${field ? `<input type="text" id="ask-field" placeholder="${esc(placeholder || '')}" autocomplete="off">` : ''}
      <div class="acts">
        <button id="ask-no">그만두기</button>
        <button id="ask-yes" class="${danger ? 'bad' : 'go'}">${esc(confirm || '확인')}</button>
      </div>`, (el, shut) => {

      const input = $('#ask-field', el);
      (input || $('#ask-yes', el)).focus();

      const done = v => { shut(); resolve(v); };
      el.addEventListener('keydown', e => { if (e.key === 'Enter' && input) done(input.value); });
      $('#ask-no', el).onclick = () => done(null);
      $('#ask-yes', el).onclick = () => done(input ? input.value : true);

      // 창을 밖에서 닫아도(Esc·바깥 누르기) 약속은 풀려야 한다.
      const watch = new MutationObserver(() => {
        if (!document.body.contains(el)) { watch.disconnect(); resolve(null); }
      });
      watch.observe(document.body, { childList: true });
    });
  });
}

// ── 오래 걸리는 일 ──────────────────────────────────────────────────────
//
// 팀 열일곱 개를 만들면 몇 분이 걸린다. 그동안 아무것도 안 보이면 관리자는 끊긴 줄 알고
// 창을 닫고, 그러면 절반만 만들어진 채로 끝난다. 그래서 서버가 흘려보내는 줄을 받아
// 아래에서 계속 보여 준다.

let watching = null;

async function run(started, onDone) {
  if (!started || !started.ok) { toast((started && started.message) || '시작하지 못했습니다.', true); return; }

  $('#drawer-title').textContent = started.title || '진행 중';
  $('#drawer-state').textContent = '돌고 있습니다…';
  $('#drawer-lines').innerHTML = '';
  $('#drawer-close').hidden = true;
  $('#drawer').hidden = false;
  liftPage();

  clearInterval(watching);
  let from = 0;
  let lastPaint = Date.now();

  watching = setInterval(async () => {
    let view;
    try { view = await api('/api/job?id=' + encodeURIComponent(started.jobId) + '&from=' + from); }
    catch (e) { return; }
    if (!view.ok) return;

    for (const line of view.lines) {
      // 코드를 적어 넣는 로그인 — 주소와 코드를 크게, 그리고 손으로 옮겨 적지 않게.
      if (line.kind === 'code') {
        const [url, code] = line.text.split('	');
        const box = document.createElement('div');
        box.className = 'devcode';
        box.innerHTML = `
          <div>인터넷 창을 열어 드렸습니다. 거기에 <b>이 코드</b>를 넣으세요.</div>
          <div class="row" style="margin:8px 0 0">
            <code class="big">${esc(code)}</code>
            <button class="go" data-copy="${esc(code)}">코드 복사</button>
            <a href="${esc(url)}" target="_blank" rel="noreferrer noopener"><button>창이 안 열렸으면 여기</button></a>
          </div>
          <div class="sub" style="margin-top:6px">${esc(url)}</div>`;
        $('#drawer-lines').appendChild(box);

        const copy = $('button[data-copy]', box);
        copy.onclick = async () => {
          try { await navigator.clipboard.writeText(code); copy.textContent = '복사했습니다'; }
          catch (e) { toast('복사하지 못했습니다. 코드를 직접 적어 주세요.', true); }
        };
        continue;
      }

      const div = document.createElement('div');
      div.className = line.kind;
      div.textContent = line.text;
      $('#drawer-lines').appendChild(div);
    }

    if (view.lines.length) { $('#drawer-lines').scrollTop = $('#drawer-lines').scrollHeight; liftPage(); }
    from = view.next;

    // 끝날 때까지 기다리지 않는다.
    //
    // 예순 명을 넣거나 팀 열일곱 개를 읽는 동안 표가 옛 모습 그대로 있으면,
    // 진행 칸은 흐르는데 화면은 가만있는 꼴이라 무엇이 반영된 것인지 알 수 없다.
    // 새 줄이 왔을 때만, 그것도 뜸을 두고 다시 그린다 — 매번 다시 그리면 표가 떤다.
    //
    // onDone 이 아니라 draw 를 부른다. onDone 은 끝나고서야 할 일일 수 있다 —
    // 비밀번호는 바뀐 것을 종이로 내주는 창을 여는데, 도는 중에 그것이 열리면
    // 아직 바뀌지도 않은 사람들 것을 내주게 된다.
    if (view.lines.length && Date.now() - lastPaint > 2500) {
      lastPaint = Date.now();
      draw(true);
    }

    if (view.done) {
      clearInterval(watching);
      watching = null;
      $('#drawer-state').textContent = view.summary || '끝났습니다.';
      $('#drawer-close').hidden = false;
      if (onDone) onDone();   // 끝나고 한 번은 조용하지 않게 — 마지막 모습을 확실히 맞춘다
    }
  }, 500);
}

/**
 * 끌어서 크기 바꾸기.
 *
 * <b>어느 크기가 맞는지는 우리가 정할 수 없다.</b> 반 이름이 길어 나무가 좁은 학교도
 * 있고, 표를 넓게 보고 싶은 때도 있다. 진행 칸도 한 줄만 보고 싶을 때와 예순 줄을
 * 훑고 싶을 때가 다르다. 그래서 정하지 않고 손에 맡기고, 정하신 것을 기억한다.
 *
 * @param grip  잡는 자리
 * @param opts  vertical 이면 위아래, 아니면 좌우. apply 로 실제 크기를 매긴다.
 */
function draggable(grip, { vertical, get, apply, min, max, remember }) {
  if (!grip) return;

  grip.onmousedown = e => {
    e.preventDefault();

    const from = vertical ? e.clientY : e.clientX;
    const was = get();
    grip.classList.add('on');

    // 끄는 동안 표의 글자가 딸려 잡히면 파랗게 물든다.
    document.body.style.userSelect = 'none';
    document.body.style.cursor = vertical ? 'ns-resize' : 'col-resize';

    const move = ev => {
      const moved = vertical ? from - ev.clientY : ev.clientX - from;
      const now = Math.max(min, Math.min(max(), was + moved));
      apply(now);
    };

    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      grip.classList.remove('on');
      document.body.style.userSelect = '';
      document.body.style.cursor = '';

      // 다음에 켜셔도 그대로이게 적어 둔다. 못 적어도 이번 판은 그대로 쓴다.
      try { if (remember) localStorage.setItem(remember, String(get())); } catch (e) { }
    };

    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  };
}

/**
 * 서랍이 덮은 만큼 낱장 아래를 띄운다.
 *
 * 서랍은 화면에 붙어 떠 있어서 표의 마지막 줄을 덮는다. 예순 명 중 마지막 몇 명이
 * 안 보이면 관리자는 그 사람들이 없는 줄 아신다.
 */
function liftPage() {
  const d = $('#drawer');
  const h = d.hidden ? 0 : d.getBoundingClientRect().height;
  document.body.style.paddingBottom = h ? h + 16 + 'px' : '';
}

/** 기억해 둔 크기를 꺼낸다. 없거나 이상하면 <c>null</c>. */
function remembered(key) {
  try {
    const v = parseInt(localStorage.getItem(key), 10);
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch (e) { return null; }
}

// 진행 칸 높이.
{
  const drawer = $('#drawer');
  const kept = remembered('teavel.drawer');
  if (kept) { drawer.style.height = kept + 'px'; drawer.style.maxHeight = kept + 'px'; }

  draggable($('#drawer-grip'), {
    vertical: true,
    get: () => drawer.getBoundingClientRect().height,
    apply: h => {
      drawer.style.height = h + 'px';
      drawer.style.maxHeight = h + 'px';   // 이것도 같이 풀어 줘야 46vh 위로 커진다
      liftPage();
    },
    min: 92,
    max: () => window.innerHeight * 0.85,
    remember: 'teavel.drawer',
  });
}


$('#drawer-close').onclick = () => { $('#drawer').hidden = true; liftPage(); };

// ── 낱장 ────────────────────────────────────────────────────────────────

const PAGES = {};
let state = {};

let drawing = false;

/*
  창 높이에 딱 맞추고 <b>표만</b> 구르는 낱장.

  사람을 고르는 곳(왼쪽 나무)과 그 사람에게 할 일을 고르는 곳(명령 줄)이 동시에
  보여야 손이 이어진다. 나머지 낱장은 글이 길어질 수 있어 낱장째 구르게 둔다 —
  꽉 맞추면 아래쪽 글이 잘린다.
*/
const FILL = new Set(['구성원']);

/**
 * 낱장을 다시 그린다.
 *
 * @param quiet 일이 도는 중에 따라 그리는 것인지. 그때는 '읽는 중…' 으로 지우지 않는다 —
 *              몇 초마다 표가 사라졌다 나타나면 읽고 계시던 자리를 놓친다.
 */
async function draw(quiet) {
  // 겹쳐 부르지 않는다. 도는 중에 따라 그리다 보면 앞엣것이 끝나기 전에 다음이 온다.
  if (drawing) return;
  drawing = true;

  try {
    // 브라우저는 한글 해시를 퍼센트 인코딩해서 돌려준다 — '#/그룹' 을 눌러도
    // location.hash 는 '#/%EA%B7%B8%EB%A3%B9' 다. 풀지 않으면 늘 첫 장만 뜬다.
    let hash = location.hash || '#/한눈에';
    try { hash = decodeURIComponent(hash); } catch (e) { /* 온 그대로 쓴다 */ }

    const name = hash.replace('#/', '');
    const page = PAGES[name] || PAGES['한눈에'];

    $$('a.nav').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#/' + name));

    // 낱장을 그리기 <b>전에</b> 정해 둔다. 낱장 함수는 안에서 한 번 기다렸다가(api)
    // 그리므로, 그 뒤에 붙이면 그 사이에 틀이 한 번 출렁인다.
    $('#page').classList.toggle('fill', FILL.has(name));

    if (!quiet) $('#page').innerHTML = '<div class="loading">읽는 중…</div>';

    try { await page(); }
    catch (e) { $('#page').innerHTML = `<div class="card bad"><b>읽지 못했습니다.</b><p>${esc(e.message)}</p></div>`; }

    await chrome();
  }
  finally { drawing = false; }
}

/** 왼쪽 메뉴의 숫자와 위쪽 명단 띠 — 어느 낱장에서나 같아야 한다. */
async function chrome() {
  try {
    const o = await api('/api/overview');
    const hello = await api('/api/hello');

    if (hello.school) $('#school').textContent = hello.school;

    /*
      왼쪽 메뉴의 숫자는 <b>그 낱장에 무엇이 몇 개 있는지</b>다.

      예전에는 '손볼 것' 의 수였다. 그런데 숫자만 보고 그것이 개수가 아니라 할 일이라는
      것을 알아볼 방법이 없었다 — 팀 옆의 19를 '팀 19개' 로 읽으셨다(2026-09-18).
      실제로는 '만들 반 팀 17 + 정리 후보 2' 였다.

      할 일은 '한눈에' 의 목록과 각 낱장의 안내 칸이 맡는다. 거기서는 문장으로 말하므로
      숫자 하나보다 훨씬 분명하다. 숫자는 숫자가 뜻하는 것을 그대로 말하게 둔다.
    */
    const set = (id, n, why) => {
      const el = $(id);
      el.textContent = n ? n : '';
      el.title = n ? why : '';
    };

    set('#tag-member', o.people, `학교 테넌트에 있는 사람 ${o.people}명`);
    set('#tag-team', o.teams, `이 학교에 있는 팀 ${o.teams}개`);
    set('#tag-group', o.groups - o.teams, `팀이 아닌 그룹 ${o.groups - o.teams}개`);

    const bar = $('#roster-bar');
    bar.classList.toggle('empty', !hello.rosterRows);
    $('#roster-what').innerHTML = hello.rosterRows
      ? `명단 <b>${esc(hello.roster)}</b> · 쓸 수 있는 줄 ${hello.rosterRows}개`
      : '<b>명단을 아직 안 올리셨습니다.</b> 명단이 있어야 반 팀·학생 넣기·담임을 할 수 있습니다.';
    $('#roster-open').textContent = hello.rosterRows ? '다른 명단으로 바꾸기' : '명단 올리기';
  } catch (e) { /* 메뉴 숫자는 없어도 화면은 돈다 */ }
}

// ── 명단 (띠 + 창) ──────────────────────────────────────────────────────

$('#roster-open').onclick = () => openRoster();

function openRoster() {
  veil(`
    <h3>명단</h3>
    <p>학생 명단이 있으면 훨씬 많은 것을 대신 해 드릴 수 있습니다.
    <b>몇 학년 몇 반까지 있는지도 명단을 보면 알 수 있어</b> 따로 여쭙지 않아도 됩니다.
    양식은 맞추지 않으셔도 됩니다.</p>

    <div class="drop" id="drop">
      <p>여기에 파일을 끌어다 놓으시거나</p>
      <button class="go" id="pick">파일 고르기</button>
      <input type="file" id="file" hidden accept=".csv,.txt,.tsv,.xlsx,.xlsm,.hwpx">
      <p class="sub" style="margin-top:14px">csv · xlsx · hwpx 를 읽습니다.<br>
      한셀은 [다른 이름으로 저장] 에서 xlsx 로, 한글은 HWPX 로 한 번 저장해 주세요.</p>
    </div>

    <!--
      양식은 '맞춰야 하는 것' 이 아니라 '없을 때 쓰는 보기' 다.
      그 순서를 뒤집으면 이미 명단을 들고 계신 분이 굳이 옮겨 적게 된다.
    -->
    <details class="tell">
      <summary>명단이 아예 없으시면 — 양식 내려받기</summary>
      <div class="body">
        <p><b>이미 명단이 있으시면 양식은 필요 없습니다.</b> 그대로 올리세요 —
        열 이름이 '학급' 이든 '성명' 이든 '계정' 이든 알아서 찾습니다.</p>

        <p>처음부터 만드셔야 한다면 이 다섯 칸만 채우시면 됩니다.</p>

        <div class="wrap" style="margin-bottom:12px"><table>
          <thead><tr><th>학년</th><th>반</th><th>번호</th><th>이름</th><th>아이디</th></tr></thead>
          <tbody>
            <tr><td>1</td><td>1</td><td>1</td><td>김민준</td><td class="sub">10101@school.example.kr</td></tr>
            <tr><td>1</td><td>1</td><td>2</td><td>이서연</td><td class="sub">10102@school.example.kr</td></tr>
          </tbody>
        </table></div>

        <p class="sub">
          <b>아이디</b>는 학생이 Teams 에 로그인할 때 쓰는 주소입니다. 이것이 있어야 반에 넣을 수 있습니다.<br>
          <b>학번</b>과 <b>표시 이름</b>은 적지 않으셔도 됩니다 — 위 다섯 칸으로 Teavel 이 만들어 채웁니다.
        </p>

        <a href="/roster-template.csv" download="명단-양식.csv"><button>양식 내려받기 (csv)</button></a>
        <span class="sub">엑셀에서 바로 열립니다.</span>
      </div>
    </details>

    <div id="roster-result"></div>
    <div class="acts"><button id="roster-done">닫기</button></div>`,

  (el, shut) => {
    const drop = $('#drop', el);
    const file = $('#file', el);

    $('#roster-done', el).onclick = shut;
    $('#pick', el).onclick = () => file.click();
    file.onchange = () => file.files[0] && send(file.files[0]);

    drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = e => {
      e.preventDefault();
      drop.classList.remove('over');
      if (e.dataTransfer.files[0]) send(e.dataTransfer.files[0]);
    };

    async function send(f) {
      const out = $('#roster-result', el);
      out.innerHTML = '<div class="loading">읽는 중…</div>';

      let res;
      try { res = await api('/api/roster', await f.arrayBuffer(), f.name); }
      catch (e) { out.innerHTML = `<div class="card bad">${esc(e.message)}</div>`; return; }

      if (!res.ok) {
        out.innerHTML = `<div class="card bad"><b>${esc(res.message)}</b>
          ${(res.details || []).map(d => `<div class="sub">${esc(d)}</div>`).join('')}</div>`;
        return;
      }

      const byGrade = {};
      for (const c of res.shape) (byGrade[c.grade] = byGrade[c.grade] || []).push(c);

      out.innerHTML = `
        <div class="card">
          <b>${esc(res.message)}</b>
          <div class="sub">${(res.how || []).map(esc).join(' · ')}</div>
        </div>
        <div class="card">
          <b>${esc(res.describe)}</b>
          ${Object.keys(byGrade).sort((a, b) => a - b).map(g => `
            <div style="margin-top:8px">${esc(g)}학년 &nbsp;
              ${byGrade[g].map(c => `<span class="pill new">${c.classNo}반 ${c.count}명</span>`).join(' ')}
            </div>`).join('')}
        </div>
        ${res.bad.length ? `<div class="card warn">
          <b>쓸 수 없는 줄이 ${res.bad.length}개 있습니다.</b> 그 줄은 빼고 넣습니다.
          ${res.bad.map(b => `<div class="sub">${b.line}번째 줄 — ${esc(b.problems.join(' · '))}</div>`).join('')}
        </div>` : ''}`;

      await draw();
    }
  });
}

// ── 한눈에 ──────────────────────────────────────────────────────────────

PAGES['한눈에'] = async () => {
  const o = await api('/api/overview');
  const hello = await api('/api/hello');

  const todo = [];
  if (!o.peopleRead) todo.push(['학교 사람 목록을 아직 읽지 않았습니다. 구성원 화면에서 [지금 읽기] 를 누르시면 됩니다.', '#/구성원', '구성원 열기']);
  if (!hello.rosterRows) todo.push(['명단을 올리시면 반 팀과 학생 넣기가 열립니다.', '', '명단 올리기']);
  if (o.toCreateTeams) todo.push([`아직 없는 반 팀이 ${o.toCreateTeams}개 있습니다.`, '#/팀', '만들러 가기']);
  if (o.conflicts) todo.push([`이름이 비슷해 사람이 봐야 할 것이 ${o.conflicts}개 있습니다.`, '#/팀', '확인하기']);
  if (o.candidates) todo.push([`정리해 볼 만한 것이 ${o.candidates}개 있습니다.`, '#/그룹', '보러 가기']);
  if (o.security) todo.push([`보안 그룹 ${o.security}개는 Teavel 이 만들지 않습니다. 무엇인지 적어 두었습니다.`, '#/그룹', '읽어 보기']);
  if (o.nameless) todo.push([`표시 이름이 비어 있는 계정이 ${o.nameless}개 있습니다.`, '#/구성원', '이름 붙이기']);
  if (o.licenseDoubt) todo.push([`라이선스가 그 사람과 안 맞아 보이는 분이 ${o.licenseDoubt}명 있습니다. 선생님인데 학생 라이선스인 경우가 흔합니다.`, '#/구성원', '누구인지 보기']);

  $('#page').innerHTML = `
    <h1>한눈에</h1>
    <p class="lede">지금 학교 M365 가 어떤 상태인지, 그리고 무엇부터 하시면 되는지입니다.</p>

    <div class="tiles">
      <div class="tile"><div class="n">${o.people}</div><div class="k">사람</div></div>
      <div class="tile"><div class="n">${o.teams}</div><div class="k">팀</div></div>
      <div class="tile"><div class="n">${o.groups - o.teams}</div><div class="k">그 밖의 그룹</div></div>
      <div class="tile ${o.unlicensed ? 'hot' : ''}"><div class="n">${o.unlicensed}</div><div class="k">라이선스 없는 계정</div></div>
      <div class="tile ${o.toCreate ? 'hot' : ''}"><div class="n">${o.toCreate}</div><div class="k">아직 없는 것</div></div>
      <div class="tile ${o.candidates ? 'hot' : ''}"><div class="n">${o.candidates}</div><div class="k">정리 후보</div></div>
    </div>

    <h2>무엇부터 하면 되나</h2>
    ${todo.length === 0
      ? `<div class="card"><b>손볼 것이 없습니다.</b><p class="lede" style="margin:6px 0 0">지금은 선언한 대로 다 갖춰져 있습니다.</p></div>`
      : todo.map(([text, href, label], i) => `
        <div class="card" style="display:flex;align-items:center;gap:14px">
          <div class="grow">${esc(text)}</div>
          ${href ? `<a href="${href}"><button>${esc(label)}</button></a>`
                 : `<button data-todo="${i}">${esc(label)}</button>`}
        </div>`).join('')}

    <h2>라이선스 묶음</h2>
    <p class="lede">같은 라이선스를 받은 사람끼리 묶은 것입니다. 대개 가장 큰 묶음이 학생, 그다음이 교사입니다.</p>
    <div class="wrap"><table>
      <thead><tr><th>사람 수</th><th>부서</th><th>보기</th></tr></thead>
      <tbody>${o.licenses.map(c => `
        <tr class="${c.unlicensed ? 'dim' : ''}">
          <td class="num">${c.count}명 ${c.unlicensed ? '<span class="pill stop">라이선스 없음</span>' : ''}</td>
          <td>${esc((c.departments || []).join(' · ')) || '<span class="sub">비어 있음</span>'}</td>
          <td class="sub">${esc(c.sample)}</td>
        </tr>`).join('')}</tbody>
    </table></div>`;

  $$('button[data-todo]').forEach(b => b.onclick = () => openRoster());
};

/**
 * 창에서 <b>무엇이 걸리는지</b> 이름을 늘어놓는다.
 *
 * 다섯 자리가 같은 모양이었다 — 알약으로 늘어놓고, 너무 많으면 앞의 얼마만 보이고,
 * 나머지는 '…그 밖에 N개 더' 로 맺는다. 그 '나머지' 를 손으로 셀 때마다 어긋날
 * 자리가 생긴다(빼먹거나, 자른 수와 적는 수가 달라지거나).
 *
 * <b>자르더라도 수는 언제나 전부를 말한다.</b> 300명 중 앞의 300만 보여 주면서
 * 머리말이 '300명' 이라고 하면, 관리자는 자기가 고른 것이 그게 전부인 줄 안다.
 */
function whoList(items, { name, kind = 'sys', limit = 300, unit = '명' } = {}) {
  const say = name || (r => r.name || r.upn);
  const shown = items.slice(0, limit);

  return shown.map(r => `<span class="pill ${kind}" style="margin:1px">${esc(say(r))}</span>`).join(' ')
    + (items.length > limit
      ? `<div class="sub" style="margin-top:8px">…그 밖에 ${items.length - limit}${unit} 더</div>`
      : '');
}

// ── 칸 이름을 눌러 줄 세우기 ────────────────────────────────────────────
/*
  <b>고르기(Picker)와 갈라 둔다.</b> 둘은 같이 쓰이지만 하는 일이 다르다 —
  하나는 '무엇에 걸리나', 하나는 '어떤 차례로 보이나' 다. 한 덩어리로 묶으면
  줄만 세우고 싶은 표도 고르기를 달고 다녀야 한다.

  칸마다 견줄 값이 글자만은 아니다. '속해 있는 그룹' 은 글자가 아니라 <b>개수</b>로
  세워야 뜻이 맞고, 모르는 날짜는 어느 쪽으로 세우든 늘 아래로 가야 한다 —
  오래된 계정을 찾으려고 세우는 칸인데 빈 값이 맨 위를 차지하면 그 칸이 뜻을 잃는다.
  그래서 칸마다 규칙을 따로 받는다.
*/
class Sorter {
  /**
   * @param on    { key, dir } 를 담아 둘 곳 — 다시 그려도 남아야 하므로 밖에서 받는다
   * @param scope 이 표가 사는 곳
   * @param by    칸 이름 → 견주는 규칙 (a, b, dir). 없으면 그 값을 글자로 견준다
   */
  constructor({ on, scope, by }) {
    this.on = on;
    this.scope = scope;
    this.by = by || {};
  }

  /** 칸 이름 하나. */
  head(key, label, cls) {
    return `<th class="sortable ${cls || ''}" data-sort="${esc(key)}">${label} <span class="arrow"></span></th>`;
  }

  /** 세운 차례로 돌려준다. 받은 것은 건드리지 않는다. */
  sort(rows) {
    const { key, dir } = this.on;
    const rule = this.by[key];

    const out = rows.slice();
    out.sort((a, b) => rule
      ? rule(a, b, dir)
      : dir * String(a[key] ?? '').localeCompare(String(b[key] ?? ''), 'ko'));

    this.refresh();
    return out;
  }

  /** 지금 어느 칸으로 세웠는지 화살표로 보인다. */
  refresh() {
    const root = $(this.scope);
    if (!root) return;

    $$('th.sortable', root).forEach(th => {
      const a = $('.arrow', th);
      if (a) a.textContent = th.dataset.sort === this.on.key ? (this.on.dir > 0 ? '▲' : '▼') : '';
    });
  }

  /** 칸 이름을 누르면 다시 그린다. 같은 칸을 또 누르면 거꾸로 세운다. */
  wire(again) {
    const root = $(this.scope);
    if (!root) return;

    $$('th.sortable', root).forEach(th => th.onclick = () => {
      const key = th.dataset.sort;
      this.on.dir = this.on.key === key ? -this.on.dir : 1;
      this.on.key = key;
      again();
    });
  }
}

// ── 표에서 고르기 ───────────────────────────────────────────────────────
/*
  줄마다 칸을 치고, 머리줄 칸으로 지금 보이는 것을 한꺼번에 잡는 장치.
  구성원 표와 보안 그룹 표가 <b>같은 것</b>을 쓴다.

  왜 한 덩어리로 묶는가 — 고른 것과 그것을 비추는 세 곳(머리줄 칸의 모양 · 단추가
  눌리는지 · 몇 개 골랐는지)이 <b>늘 같이 움직여야</b> 한다. 따로 두면 '3개 고름' 이라고
  적혀 있는데 단추는 안 눌리는 식으로 어긋나고, 그 어긋남은 지우기 같은 일에서
  <b>보이는 것과 눌리는 것이 다른</b> 사고가 된다. 묶어 두면 어긋날 자리가 없다.

  고른 것(sel)은 밖에서 받는다. 낱장을 다시 그려도 남아 있어야 하기 때문이다.
*/
class Picker {
  constructor({ sel, idOf, scope, unit }) {
    this.sel = sel;
    this.idOf = idOf;
    this.scope = scope;
    this.unit = unit || '개';
    this.rows = [];
    this.acts = [];
  }

  /** 머리줄의 칸. 표의 첫 칸으로 쓴다. */
  head(title) {
    return `<th class="tight"><input type="checkbox" data-all title="${esc(title || '지금 보이는 것 전부 고르기')}"></th>`;
  }

  /** 줄 하나의 칸. */
  cell(r) {
    const k = this.idOf(r);
    return `<td class="tight"><input type="checkbox" data-pick="${esc(k)}" ${this.sel.has(k) ? 'checked' : ''}></td>`;
  }

  /** 고른 것만 골라낸다. */
  picked(all) { return all.filter(r => this.sel.has(this.idOf(r))); }

  /**
   * 표를 그린 <b>뒤에</b> 부른다.
   *
   * rows   지금 보이는 줄 — 머리줄 칸은 이만큼에 걸린다
   * acts   고른 것이 있어야 눌리는 단추들
   * count  몇 개 골랐는지 적을 곳
   * tail   그 뒤에 덧붙일 글(함수)
   * again  머리줄 칸을 눌렀을 때 표를 다시 그리는 함수
   */
  wire({ rows, acts, count, tail, again }) {
    this.rows = rows;
    this.acts = acts || [];
    this.countAt = count;
    this.tail = tail;

    const root = $(this.scope);
    if (!root) return;

    $$('input[data-pick]', root).forEach(b => b.onchange = () => {
      if (b.checked) this.sel.add(b.dataset.pick); else this.sel.delete(b.dataset.pick);
      this.refresh();
    });

    const all = $('input[data-all]', root);
    if (all) all.onchange = () => {
      const on = all.checked;
      this.rows.forEach(r => {
        const k = this.idOf(r);
        if (on) this.sel.add(k); else this.sel.delete(k);
      });
      if (again) again(); else this.refresh();
    };

    this.refresh();
  }

  /** 머리줄 칸의 모양 · 단추 · 센 수를 지금 상태에 맞춘다. */
  refresh() {
    const root = $(this.scope);
    if (!root) return;

    const on = this.rows.filter(r => this.sel.has(this.idOf(r))).length;
    const all = $('input[data-all]', root);

    if (all) {
      all.checked = this.rows.length > 0 && on === this.rows.length;

      // 반만 고른 것을 '안 고름' 으로 보여 주면, 한 번 눌렀을 때 풀릴지 잡힐지 모른다.
      all.indeterminate = on > 0 && on < this.rows.length;
    }

    // 아무것도 안 골랐으면 누를 것이 없다. 눌리는데 아무 일도 안 일어나는 것보다,
    // 눌리지 않는 편이 '먼저 고르라' 는 말을 대신한다.
    this.acts.forEach(id => { const b = $(id); if (b) b.disabled = this.sel.size === 0; });

    const say = this.countAt ? $(this.countAt) : null;
    if (!say) return;

    // 지금 화면에 없는데 골라져 있는 것.
    //
    // 찾아서 고른 뒤 찾던 말을 바꾸면 이런 것이 생긴다. 세지 않고 넘어가면 눈에 보이는
    // 것만 잡힌 줄 알고 단추를 누른다 — <b>보이는 것보다 많이 지워지는</b> 자리다.
    const away = this.sel.size - on;

    say.innerHTML = (this.sel.size ? `<b>${this.sel.size}${this.unit} 고름</b>` : '')
      + (away > 0 ? ` <span class="pill stop">${away}${this.unit}은 지금 화면에 없음</span>` : '')
      + (this.sel.size && this.tail ? ' · ' : '')
      + (this.tail ? this.tail() : '');
  }
}

// ── 구성원 ──────────────────────────────────────────────────────────────

/**
 * 왼쪽 나무를 짓는다 — 교사 / 학생(학년 · 반) / 그 밖.
 *
 * 칸마다 거르개를 다는 것보다 이쪽이 낫다. 거르개는 <b>무엇을 칠 수 있는지 미리
 * 알아야</b> 쓸 수 있는데, 나무는 열어 보면 그 학교에 무엇이 있는지가 그대로 나온다.
 * 관리자가 아는 말('3학년 2반')이 그대로 가지 이름이 된다.
 *
 * <b>여기는 찾아보는 곳이지 고르는 곳이 아니다.</b> 무엇에 일을 걸지는 표의 칸이
 * 정한다. 예전에는 이 나무가 곧 대상이어서, 찾던 말로 한 줄만 남은 화면에서
 * [차단] 을 누르면 그 반 전체가 차단됐다 — 보이는 것과 눌리는 것이 달랐다.
 */
function peopleTree(rows) {
  const kids = [];

  const put = (id, label, list, sub) => {
    if (list.length) kids.push({ id, label, count: list.length, kids: sub || [] });
  };

  put('role:교사', '교사', rows.filter(r => r.role === '교사'));

  const students = rows.filter(r => r.role === '학생');
  if (students.length) {
    const grades = [...new Set(students.map(r => r.grade).filter(Boolean))]
      .sort((a, b) => a - b)
      .map(g => {
        const inGrade = students.filter(r => r.grade === g);
        const classes = [...new Set(inGrade.map(r => r.classNo).filter(Boolean))]
          .sort((a, b) => a - b)
          .map(c => ({
            id: `class:${g}-${c}`, label: `${c}반`,
            count: inGrade.filter(r => r.classNo === c).length, kids: [],
          }));
        return { id: `grade:${g}`, label: `${g}학년`, count: inGrade.length, kids: classes };
      });

    const stray = students.filter(r => !r.grade || !r.classNo);
    if (stray.length) grades.push({ id: 'stray', label: '학년·반 모름', count: stray.length, kids: [] });

    kids.push({ id: 'role:학생', label: '학생', count: students.length, kids: grades });
  }

  put('role:그 밖', '그 밖', rows.filter(r => r.role === '그 밖'));
  put('role:라이선스 없음', '라이선스 없음', rows.filter(r => r.role === '라이선스 없음'));
  put('role:학교 밖', '학교 밖', rows.filter(r => r.role === '학교 밖'));

  // 라이선스가 그 사람과 엇갈려 보이는 이들. 갈래가 아니라 <b>할 일</b>이라 맨 아래 둔다.
  put('doubt', '라이선스 확인', rows.filter(r => r.doubt));

  return [{ id: 'all', label: '전체', count: rows.length, kids }];
}

/** 고른 가지에 드는 사람인지. */
function inBranch(r, pick) {
  if (!pick || pick === 'all') return true;
  if (pick === 'doubt') return !!r.doubt;
  if (pick === 'stray') return r.role === '학생' && (!r.grade || !r.classNo);
  if (pick.startsWith('role:')) return r.role === pick.slice(5);
  if (pick.startsWith('grade:')) return r.role === '학생' && r.grade === pick.slice(6);

  if (pick.startsWith('class:')) {
    const [g, c] = pick.slice(6).split('-');
    return r.role === '학생' && r.grade === g && r.classNo === c;
  }
  return true;
}

function treeHtml(nodes, depth, pick, open) {
  return nodes.map(n => {
    const has = n.kids.length > 0;
    const shown = open.has(n.id);

    return `<div class="node ${n.id === pick ? 'on' : ''}" data-node="${esc(n.id)}"
                 style="padding-left:${8 + depth * 16}px">
        <span class="tw i" data-twist="${esc(n.id)}">${has ? (shown ? '' : '') : ''}</span>
        <span class="grow">${esc(n.label)}</span>
        <span class="n">${n.count}</span>
      </div>
      ${has && shown ? treeHtml(n.kids, depth + 1, pick, open) : ''}`;
  }).join('');
}

/**
 * 학교 사람 명부.
 *
 * 교사인지 학생인지 Teavel 이 단정하지 않는다 — 라이선스와 아이디 생김새를 나란히 두면
 * 관리자가 한눈에 가른다. 학생 아이디는 학번 꼴이고 교사는 아니다.
 */
PAGES['구성원'] = async () => {
  const p = await api('/api/people');

  state.people = p.rows.map(r => ({ ...r, groupText: r.groups.join(' · ') }));
  state.sort = state.sort || { key: 'name', dir: 1 };
  state.pick = state.pick || 'all';
  state.open = state.open || new Set(['all', 'role:학생']);

  // 칸을 친 사람들. 명령 줄의 단추가 전부 이것을 대상으로 삼는다.
  state.sel = state.sel || new Set();

  const pick = new Picker({ sel: state.sel, idOf: r => r.upn, scope: '#page', unit: '명' });

  const sorter = new Sorter({
    on: state.sort,
    scope: '#page',
    by: {
      // 그룹 칸은 글자가 아니라 개수로 — '많이 속한 사람' 을 보려는 칸이다.
      groupText: (a, b, dir) =>
        dir * ((a.groups.length - b.groups.length) || a.name.localeCompare(b.name, 'ko')),

      // 모르는 날은 어느 쪽으로 세우든 늘 아래로 보낸다.
      created: (a, b, dir) => {
        const x = a.created || '';
        const y = b.created || '';
        if (!x && !y) return 0;
        if (!x || !y) return x ? -1 : 1;
        return dir * x.localeCompare(y, 'ko');
      },
    },
  });

  // 라이선스를 <b>한 사람도</b> 못 읽었으면 팀에 안 붙은 것이다.
  //
  // 붙어 있는데 몇 사람만 비는 것과는 다른 일이다 — 그건 그 사람에게 팀 라이선스가
  // 없는 것이라 '모름' 이 맞는 말이다. 전원이 '모름' 일 때만 붙으라고 권한다.
  const noLicense = p.read && state.people.length > 0
    && state.people.every(r => r.license === '모름');

  const doubts = state.people.filter(r => r.doubt);

  const tree = peopleTree(state.people);

  $('#page').innerHTML = `
    <h1>구성원</h1>
    <p class="lede">
      학교 테넌트에 있는 사람 전부입니다.
      왼쪽 <b>교사 · 학년 · 반</b>은 <b>찾아보는 곳</b>이고,
      무엇을 할지는 <b>표의 칸을 쳐서</b> 고르십니다 — 머리줄의 칸을 치면 지금 보이는 사람이 한꺼번에 잡힙니다.
      ${p.hasRoster ? '' : '학년·반은 표시 이름의 학번에서 알아냈습니다 — 명단을 올리시면 더 정확해집니다.'}
    </p>

    ${p.read ? '' : `<div class="card warn" style="display:flex;align-items:center;gap:14px">
      <div class="grow">
        <b>학교 사람 목록을 아직 읽지 않았습니다.</b>
        <div class="sub">사람이 많으면 오래 걸려서 시작할 때 자동으로 읽지 않습니다.
        <b>로그인은 더 필요 없습니다.</b>
        ${p.problem ? esc(p.problem) : ''}</div>
      </div>
      <button class="go" id="readppl">지금 읽기</button>
    </div>`}

    ${!noLicense ? '' : `<div class="card warn" style="display:flex;align-items:center;gap:14px">
      <div class="grow">
        <b>라이선스 칸이 비어 있습니다.</b>
        <div class="sub">라이선스는 <b>팀(Teams)에만</b> 있습니다. 명부는 메일·그룹으로 읽기 때문에,
        읽는 그때 팀에 붙어 있지 않으면 이 칸이 통째로 빕니다.
        <b>명부 한 번 보려고 로그인을 두 번 시키지 않으려고</b> 저절로 붙지는 않습니다.
        누르시면 팀에 한 번 붙고 다시 읽습니다 — 교사·학생 갈래도 그만큼 정확해집니다.</div>
      </div>
      <button class="go" id="withteams">팀에 붙고 다시 읽기</button>
    </div>`}

    <!--
      한 줄로 접어 둔다. 이 낱장에서 정작 넓어야 하는 것은 표다 —
      안내가 화면을 다 차지하면 표가 접혀 내려가, 걸러 놓고도 무엇이 걸렸는지 못 본다.
      숫자와 [누구인지 보기] 만 늘 보이고, 바꾸는 차례는 펼쳐야 나온다.
    -->
    ${doubts.length === 0 ? '' : `<div class="card warn" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
      <div class="grow" style="min-width:260px">
        <b>라이선스가 그 사람과 안 맞아 보이는 분이 ${doubts.length}명 있습니다.</b>
        <span class="sub">선생님인데 학생 라이선스인 경우가 흔합니다.</span>
      </div>
      <button id="see-doubt">누구인지 보기</button>
      <details class="tell plain" style="flex-basis:100%;margin:0">
        <summary>어떻게 바꾸나 — 관리 센터에서 하는 일</summary>
        <div class="body sub">
          <b>라이선스 교체는 Teavel 이 하지 않습니다.</b> 바꾸는 차례는 이렇습니다.
          <b>빼고 넣는 것이 아니라 한 화면에서 함께 고치셔야</b> 자리가 비는 동안 메일·팀이 끊기지 않습니다.
          <ol style="margin:8px 0">
            <li><b>사용자 › 활성 사용자</b> 에서 그분을 고릅니다</li>
            <li><b>라이선스 및 앱</b> 칸을 엽니다</li>
            <li>학생 라이선스의 체크를 풀고 교직원 라이선스를 체크합니다</li>
            <li><b>변경 내용 저장</b></li>
          </ol>
          바꾸신 뒤 이 화면에서 <b>[팀에 붙고 다시 읽기]</b> 를 누르시면 갈래가 새로 잡힙니다.
          반영에 시간이 걸릴 수 있어 바로 안 바뀌면 조금 뒤에 다시 읽어 주세요.
          <div style="margin-top:10px">
            <a href="https://admin.microsoft.com/Adminportal/Home#/users" target="_blank" rel="noreferrer noopener">
              <button>관리 센터에서 사용자 열기 ↗</button></a>
          </div>
        </div>
      </details>
    </div>`}

    ${!p.read || p.scanned ? '' : `<div class="card warn" style="display:flex;align-items:center;gap:14px">
      <div class="grow">
        <b>누가 어느 팀에 있는지 아직 안 읽었습니다.</b>
        <div class="sub">읽어야 '속해 있는 그룹' 칸이 채워집니다. 팀 수만큼 물어보므로 조금 걸립니다.
        <b>로그인은 더 필요 없습니다.</b></div>
      </div>
      <button id="scan">지금 읽기</button>
    </div>`}

    <div class="commands">
      <button class="cmd" id="bulk"><span class="i">&#xE710;</span> 명단으로 학생 넣기</button>
      <button class="cmd" id="assign"><span class="i">&#xE902;</span> 팀(그룹)에 넣기</button>
      <button class="cmd" id="pw"><span class="i">&#xE192;</span> 비밀번호 재설정</button>
      <button class="cmd bad" id="block"><span class="i">&#xE72E;</span> 차단</button>
      <button class="cmd" id="unblock"><span class="i">&#xE785;</span> 차단 풀기</button>
      <button class="cmd bad" id="del"><span class="i">&#xE74D;</span> 계정 지우기</button>
      <span class="grow"></span>
      <input type="search" id="q" placeholder="이름 · 아이디로 찾기" style="width:230px" value="${esc(state.q || '')}">
      <span class="sub" id="count"></span>
    </div>

    <div class="split">
      <div class="tree" id="tree"></div>
      <div class="grip" id="tree-grip" title="끌어서 너비를 바꾸실 수 있습니다"></div>
      <div class="wrap"><table>
        <thead><tr>
          ${pick.head('지금 보이는 사람 전부 고르기')}
          ${sorter.head('name', '표시 이름')}
          ${sorter.head('upn', 'ID')}
          ${sorter.head('license', '라이선스')}
          ${sorter.head('groupText', '속해 있는 그룹')}
          ${sorter.head('created', '계정 만든 날')}
          <th></th>
        </tr></thead>
        <tbody id="rows"></tbody>
      </table></div>
    </div>`;

  $('#bulk').onclick = () => openClasses('add');

  // 도는 중에 따라 그려도 찾던 말이 남아 있어야 한다.
  $('#q').oninput = () => { state.q = $('#q').value; paint(); };

  // 나무와 표 사이. 낱장을 다시 그릴 때마다 새로 매어 준다.
  {
    const tree = $('#tree');
    const kept = remembered('teavel.tree');
    if (kept) tree.style.width = kept + 'px';

    draggable($('#tree-grip'), {
      vertical: false,
      get: () => tree.getBoundingClientRect().width,
      apply: w => { tree.style.width = w + 'px'; },
      min: 120,
      max: () => Math.max(200, window.innerWidth - 380),
      remember: 'teavel.tree',
    });
  }

  /*
    <b>단추의 대상은 '칸을 친 사람' 이다.</b>

    예전에는 왼쪽 나무에서 고른 가지 전체였다. 그래서 '홍길동' 을 찾아 한 줄만 남은
    화면에서 [차단] 을 누르면 그 반 전체가 차단됐다 — 보이는 것과 눌리는 것이 달랐다.

    반 전체를 하시려는 경우는 그대로 살아 있다. 반을 고르고 머리줄의 칸 하나만 치면
    그 반이 통째로 잡힌다. 다른 점은 <b>무엇이 잡혔는지가 눈에 보인다</b>는 것뿐이다.
  */
  const picked = () => pick.picked(state.people);

  // 일을 적어 둘 이름. 가지를 통째로 고르신 것이면 '3학년 2반' 이라고 적는 편이
  // '고른 사람 29명' 보다 낫다 — 나중에 진행 기록을 볼 때 무엇을 했는지가 남는다.
  const where = () => {
    // 한 사람이면 그 사람 이름으로 말한다. 창들이 대상이 하나일 때 숫자 대신
    // 이름으로 묻게 되어 있는데, '고른 사람 — 1명' 이라고 적으면 그 문이 헐거워진다.
    if (state.sel.size === 1) {
      const one = state.people.find(r => state.sel.has(r.upn));
      if (one) return one.name || one.upn;
    }

    const inBranchNow = state.people.filter(r => inBranch(r, state.pick));
    const whole = inBranchNow.length > 0 && inBranchNow.every(r => state.sel.has(r.upn));

    return whole && state.sel.size === inBranchNow.length
      ? treeLabel(tree, state.pick)
      : '고른 사람';
  };

  $('#pw').onclick = () => openPassword(picked(), where());
  $('#assign').onclick = () => openAssign(picked(), where());
  $('#block').onclick = () => openBlock(picked(), where(), true);
  $('#unblock').onclick = () => openBlock(picked(), where(), false);
  $('#del').onclick = () => openRemove(picked(), where());

  const scan = $('#scan');
  if (scan) scan.onclick = async () => run(await api('/api/classes/scan', {}), draw);

  const readppl = $('#readppl');
  if (readppl) readppl.onclick = async () => run(await api('/api/people/read', {}), draw);

  // 나무의 '라이선스 확인' 가지로 데려다 놓는다. 이름을 나열하는 것보다
  // 그 사람들만 남은 표를 보여 주는 편이 낫다 — 거기서 바로 칸을 칠 수 있다.
  const seeDoubt = $('#see-doubt');
  if (seeDoubt) seeDoubt.onclick = () => {
    state.pick = 'doubt';
    state.open.add('doubt');
    state.sel.clear();
    paintTree();
    paint();

    // 표를 눈앞에 가져다 놓는다. 걸러 놓고도 그 표가 화면 밖에 있으면
    // 아무 일도 안 일어난 것처럼 보인다 — 실제로 그렇게 보였다(2026-09-18).
    const split = $('.split');
    if (split && split.scrollIntoView) split.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // 팀에 붙은 뒤 읽는다. 라이선스는 이 길로만 채워진다.
  const withteams = $('#withteams');
  if (withteams) withteams.onclick = async () =>
    run(await api('/api/people/read', { withTeams: true }), draw);

  sorter.wire(paint);

  paintTree();
  paint();

  function paintTree() {
    $('#tree').innerHTML = treeHtml(tree, 0, state.pick, state.open);

    $$('#tree [data-twist]').forEach(el => el.onclick = e => {
      e.stopPropagation();
      const id = el.dataset.twist;
      if (state.open.has(id)) state.open.delete(id); else state.open.add(id);
      paintTree();
    });

    $$('#tree [data-node]').forEach(el => el.onclick = () => {
      state.pick = el.dataset.node;
      state.open.add(state.pick);

      // 가지를 옮기면 고른 것을 푼다.
      //
      // 1학년에서 서른 명을 쳐 두고 3학년으로 옮긴 뒤 [지우기] 를 누르면, 화면에는
      // 3학년이 떠 있는데 지워지는 것은 1학년이다. <b>보이는 것과 눌리는 것이
      // 달라지는 자리는 여기 하나뿐이라</b> 여기서 끊는다.
      state.sel.clear();

      paintTree();
      paint();
    });
  }

  function paint() {
    const q = $('#q').value.trim();

    const branch = state.people.filter(r => inBranch(r, state.pick));
    const rows = sorter.sort(branch.filter(r => !q || r.name.includes(q) || r.upn.includes(q)));

    $('#rows').innerHTML = rows.length === 0
      ? `<tr><td colspan="7" class="sub">여기에 든 사람이 없습니다.</td></tr>`
      : rows.slice(0, 500).map(r => `
        <tr class="${r.licensed ? '' : 'dim'}">
          ${pick.cell(r)}
          <td class="name">${esc(r.name) || '<span class="pill stop">비어 있음</span>'}
              ${r.outsider ? '<span class="pill sys">학교 밖</span>' : ''}
              ${r.blocked === '1' ? '<span class="pill stop">차단됨</span>' : ''}</td>
          <td class="sub">${esc(r.upn)}</td>
          <td class="tight">
            <span class="pill ${r.license === '교사' ? 'use' : r.license === '학생' ? 'new'
                              : r.license === '없음' ? 'stop' : 'sys'}">${esc(r.license)}</span>
            ${r.doubt ? `<span class="pill cand" title="${esc(r.doubt)}">확인</span>` : ''}
            ${r.licenseCount ? `<span class="sub"> 묶음 ${r.licenseCount}명</span>` : ''}
          </td>
          <td>${r.groups.length
              ? r.groups.map(g => `<span class="pill sys" style="margin:1px">${esc(g)}</span>`).join(' ')
              : `<span class="sub">${p.scanned ? '없음' : '아직 안 읽음'}</span>`}</td>
          <td class="tight sub">${esc(r.created) || '모름'}</td>
          <td class="tight" style="white-space:nowrap"><button class="tiny" data-upn="${esc(r.upn)}"><span class="i"></span> 이름 바꾸기</button></td>
        </tr>`).join('')
        + (rows.length > 500 ? `<tr><td colspan="7" class="sub">앞의 500명만 보여 드립니다. 왼쪽에서 반을 골라 주세요.</td></tr>` : '');

    // 머리줄의 칸은 <b>지금 보이는 사람 전부</b>에 걸린다. 500명만 그려도 걸러진
    // 사람 전부가 잡힌다 — 화면에 안 보이는 것까지 잡히므로 고른 수를 명령 줄에 적는다.
    pick.wire({
      rows,
      acts: ['#assign', '#pw', '#block', '#unblock', '#del'],
      count: '#count',
      again: paint,
      tail: () => `${rows.length}명`
        + (rows.length !== state.people.length ? ` (전체 ${state.people.length}명)` : ''),
    });

    $$('#rows button[data-upn]').forEach(b => b.onclick = async () => {
      const who = state.people.find(x => x.upn === b.dataset.upn);

      const name = await ask({
        title: '표시 이름 바꾸기',
        body: `<p>${esc(who.upn)}<br>Teams·아웃룩에 이 이름으로 보입니다.</p>`,
        field: true, placeholder: who.name || '홍길동', confirm: '바꾸기',
      });
      if (name === null || !name.trim()) return;

      const res = await api('/api/people/rename', { upn: who.upn, displayName: name.trim() });
      toast(res.message, !res.ok);
      if (res.ok) await draw();
    });
  }
};

/** 고른 가지의 이름. '3학년 2반' 처럼 관리자가 아는 말로 되돌린다. */
function treeLabel(nodes, pick) {
  for (const n of nodes) {
    if (n.id === pick) return n.label;
    const deep = treeLabel(n.kids, pick);
    if (deep) return n.id === 'all' ? deep : `${n.label} ${deep}`;
  }
  return '';
}

/**
 * 고른 사람들을 그룹 하나에 넣는다.
 *
 * 대상은 <b>표에서 칸을 친 사람들</b>이다. 반 전체면 머리줄 칸 하나로 잡히고,
 * 전학 온 아이 하나면 그 줄만 치면 된다.
 * 넣을 팀은 <b>이미 있는 것 중에서 고른다</b> — 새로 만드는 것은 팀 화면의 일이다.
 *
 * 한 사람일 때는 숫자('1명') 대신 <b>그 사람 이름</b>으로 말한다 —
 * 계정 지우기 창과 같은 규칙이다.
 */
async function openAssign(people, where) {
  const targets = people.filter(r => r.licensed);
  const g = await api('/api/groups');
  const teams = g.rows.filter(r => r.isTeam && r.groupId);

  // 라이선스가 없어 걸러졌더라도 '한 사람을 지목했다' 는 사실은 그대로다.
  // 그래서 targets 가 아니라 people 로 센다 — 아니면 까닭을 엉뚱하게 말하게 된다.
  const one = people.length === 1 ? people[0] : null;

  veil(`
    <h3>${one ? '팀에 넣기' : '팀(그룹)에 넣기'}</h3>
    <p><b>${esc(where || '고른 사람')}</b>${one ? '' : ` — ${targets.length}명`}</p>
    ${one ? `<p class="sub" style="margin-top:-10px">${esc(one.upn)}</p>` : ''}

    ${targets.length === 0 ? `<div class="card warn">
      <b>${one ? '이 사람은 팀에 넣어도 들어오지 못합니다.' : '넣을 수 있는 사람이 없습니다.'}</b>
      <div class="sub">라이선스가 없는 계정은 팀에 넣어도 들어오지 못합니다.</div>
    </div>` : ''}

    ${teams.length === 0 ? `<div class="card warn">
      <b>넣을 팀이 없습니다.</b>
      <div class="sub">팀 화면에서 먼저 만들어 주세요.</div>
    </div>` : `
    <label class="lbl">어느 팀에 넣을까요?</label>
    <select id="as-team" style="width:100%">
      ${teams.map(t => `<option value="${esc(t.groupId)}">${esc(t.name)}${t.members >= 0 ? ` — ${t.members}명${t.counted ? '' : ' (읽기 전)'}` : ''}</option>`).join('')}
    </select>

    <label class="lbl" style="margin-top:14px">무엇으로 넣을까요?</label>
    <select id="as-role" style="width:100%">
      <option value="Member">구성원 — 보통 이것입니다</option>
      <option value="Owner">소유자 — 팀 설정을 바꾸고 과제를 낼 수 있습니다</option>
    </select>

    <div class="card" style="margin-top:14px">
      <b>${one ? '이미 들어 있으면 그냥 넘어갑니다.' : '이미 들어 있는 사람은 건너뜁니다.'}</b>
      <div class="sub">여러 번 누르셔도 안전합니다. 로그인은 더 필요 없습니다.</div>
    </div>`}

    ${one ? '' : `<details class="tell">
      <summary>누가 들어가는지 보기 (${targets.length}명)</summary>
      <div class="body">${whoList(targets)}</div>
    </details>`}

    <div class="acts">
      <button id="as-no">그만두기</button>
      <button id="as-go" class="go" ${targets.length && teams.length ? '' : 'disabled'}>${one ? '넣기' : `${targets.length}명 넣기`}</button>
    </div>`,

  (el, shut) => {
    $('#as-no', el).onclick = shut;

    const go = $('#as-go', el);
    if (go.disabled) return;

    go.onclick = async () => {
      const groupId = $('#as-team', el).value;
      const role = $('#as-role', el).value;
      const team = teams.find(t => t.groupId === groupId);
      shut();

      run(await api('/api/members/assign', {
        groupId, role,
        upns: targets.map(r => r.upn),
        label: one
          ? `${one.name || one.upn} → ${team ? team.name : ''}`
          : `${where || ''} ${targets.length}명 → ${team ? team.name : ''}`,
      }), draw);
    };
  });
}

/**
 * 계정 막기 · 풀기.
 *
 * <b>졸업생 정리는 지우는 것이 아니라 막는 것이다.</b> 지우면 그 아이의 과제·파일·대화가
 * 함께 사라지고 되돌릴 수 없다. 막아 두면 로그인만 안 될 뿐 자료는 그대로 있다.
 *
 * 그래서 이 창은 <b>겁을 주지 않는다.</b> 되돌릴 수 있는 일에 지우기 같은 문을 달면
 * 관리자는 정작 되돌릴 수 없는 일 앞에서도 같은 무게로 읽는다.
 */
function openBlock(people, where, blocked) {
  const targets = blocked
    ? people.filter(r => r.blocked !== '1')
    : people.filter(r => r.blocked === '1');

  const what = blocked ? '차단' : '차단 풀기';
  const already = people.length - targets.length;

  veil(`
    <h3>${esc(what)}</h3>
    <p><b>${esc(where || '고른 사람')}</b> — ${targets.length}명
    ${already ? `<span class="sub">(${already}명은 이미 ${blocked ? '막혀 있어' : '안 막혀 있어'} 건너뜁니다)</span>` : ''}</p>

    ${targets.length === 0 ? `<div class="card">
      <b>할 일이 없습니다.</b>
      <div class="sub">고르신 분들은 이미 ${blocked ? '전부 막혀 있습니다' : '아무도 막혀 있지 않습니다'}.</div>
    </div>` : `
    <div class="card">
      <b>${blocked ? '막으면 로그인만 안 됩니다.' : '풀면 다시 로그인할 수 있습니다.'}</b>
      <div class="sub">
        ${blocked
          ? '과제·파일·대화는 그대로 남습니다. 팀에서 빠지지도 않습니다. 잘못 고르셨으면 [차단 풀기] 로 되돌리시면 됩니다.'
          : '막기 전에 쓰던 것을 그대로 다시 쓸 수 있습니다.'}
      </div>
    </div>

    ${blocked ? `<div class="card warn">
      <b>라이선스는 그대로 물려 있습니다.</b>
      <div class="sub">막는 것만으로는 자리를 돌려받지 못합니다. 자리를 비우려면 계정을 지워야 하고,
      그건 옆의 [계정 지우기] 에 있습니다 — 되돌릴 수 없는 일이라 문을 따로 세워 두었습니다.</div>
    </div>` : ''}

    <details class="tell">
      <summary>누가 ${esc(what)} 되는지 보기 (${targets.length}명)</summary>
      <div class="body">${whoList(targets)}</div>
    </details>`}

    <div class="acts">
      <button id="bl-no">그만두기</button>
      <button id="bl-go" class="${blocked ? 'bad' : 'go'}" ${targets.length ? '' : 'disabled'}>
        ${targets.length}명 ${esc(what)}
      </button>
    </div>`,

  (el, shut) => {
    $('#bl-no', el).onclick = shut;

    const go = $('#bl-go', el);
    if (go.disabled) return;

    go.onclick = async () => {
      shut();
      run(await api('/api/people/block', {
        upns: targets.map(r => r.upn),
        blocked,
        label: `${where || ''} ${targets.length}명 ${what}`,
      }), draw);
    };
  });
}

/**
 * 계정 지우기.
 *
 * <b>이 화면에서 가장 되돌리기 어려운 일이다.</b> 그래서 그룹 지우기와 같은 문을 세운다 —
 * 몇 명을 지우는지 숫자를 그대로 적어야 단추가 열린다. 예순 명이 단추 하나로
 * 사라지면 안 되고, '잘못 눌렀다' 는 말이 나올 자리를 아예 없애야 한다.
 *
 * 지울 사람의 이름을 <b>접지 않고 펼쳐서</b> 보여 준다. 다른 화면에서는 접어 두지만
 * 여기서는 지워질 사람을 한 번은 눈으로 보고 넘어가시게 한다.
 */
function openRemove(people, where) {
  const targets = people.slice();

  // 무엇을 적어야 열리는가.
  //
  // 여럿일 때는 <b>몇 명인지</b>다 — 예순 명을 지우면서 그 숫자를 못 적을 리 없고,
  // 적는 동안 한 번 더 보게 된다. 그런데 한 사람일 때 그 문은 '1' 이라 너무 헐겁다.
  // 그래서 한 사람일 때는 <b>그 사람 이름</b>을 적게 한다 — 그룹 지우기와 같은 문이다.
  const one = targets.length === 1 ? targets[0] : null;
  const key = one ? (one.name || one.upn) : String(targets.length);
  const why = one
    ? '누구를 지우는지 한 번 더 확인하시는 자리입니다.'
    : '몇 명이 지워지는지 한 번 더 확인하시는 자리입니다.';

  veil(`
    <h3>계정 지우기</h3>
    <p><b>${esc(where || '고른 사람')}</b> — ${targets.length}명</p>

    <div class="card warn">
      <b>지우면 그 사람의 것이 함께 사라집니다.</b>
      <div class="sub">메일 · 과제 · 파일 · OneDrive 가 같이 지워집니다.
      팀에서 내보내는 것과는 다릅니다.</div>
    </div>

    <div class="card">
      <b>30일 안에는 되살릴 수 있습니다.</b>
      <div class="sub">정식 관리 센터의 <i>사용자 › 삭제된 사용자</i> 에 30일 동안 남아 있습니다.
      그 뒤에는 아무도 되살리지 못합니다.</div>
    </div>

    <div class="card">
      <b>라이선스 자리는 지워야 돌아옵니다.</b>
      <div class="sub">막아 두기만 하면 자리는 계속 물려 있습니다.
      아직 쓸지 모르겠는 계정이라면 [차단] 이 낫습니다 — 그건 언제든 되돌립니다.</div>
    </div>

    <div id="rm-ready"><div class="loading">준비 상태를 보는 중…</div></div>

    <details class="tell" open>
      <summary>지워지는 사람 (${targets.length}명)</summary>
      <div class="body">${whoList(targets, { kind: 'stop' })}</div>
    </details>

    <div class="card">
      <b>지우시려면 <code>${esc(key)}</code> 을(를) 아래에 적어 주세요.</b>
      <div class="sub">${why}</div>
      <input id="rm-typed" style="margin-top:10px;width:${one ? 240 : 120}px" autocomplete="off" placeholder="${esc(key)}">
    </div>

    <div class="acts">
      <button id="rm-no">그만두기</button>
      <button id="rm-go" class="bad" disabled>${one ? esc(one.name || one.upn) + ' 지우기' : targets.length + '명 지우기'}</button>
    </div>`,

  (el, shut) => {
    $('#rm-no', el).onclick = shut;

    const go = $('#rm-go', el);
    const box = $('#rm-typed', el);

    // 적으신 것이 맞아야 단추가 열린다.
    const check = () => { go.disabled = box.value.trim() !== key; };
    box.oninput = check;
    check();
    box.focus();

    // 비밀번호와 같은 창구(Graph)를 쓴다. 없으면 여기서 갖추게 한다 —
    // 다만 허용하는 권한은 더 넓어서 동의 화면에 뜨는 말도 다르다.
    api('/api/password/ready').then(r => {
      $('#rm-ready', el).innerHTML = r.ready
        ? ''
        : `<div class="card warn">
             <b>${esc(r.message)}</b>
             ${(r.details || []).map(d => `<div class="sub">${esc(d)}</div>`).join('')}
             <div class="row" style="margin:12px 0 0"><button id="rm-install">지금 갖추기</button></div>
           </div>`;

      const inst = $('#rm-install', el);
      if (inst) inst.onclick = async () => { shut(); run(await api('/api/password/install', {}), draw); };
    }).catch(() => { $('#rm-ready', el).innerHTML = ''; });

    go.onclick = async () => {
      const typed = box.value.trim();
      shut();
      run(await api('/api/people/delete', {
        upns: targets.map(r => r.upn),
        typed,
        label: one ? `계정 지우기 — ${one.name || one.upn}` : `계정 지우기 — ${where || ''} ${targets.length}명`,
      }), draw);
    };
  });
}

/**
 * 비밀번호 재설정.
 *
 * <b>이것 하나만 Microsoft Graph 가 필요하다.</b> Exchange 에도 Teams 에도 비밀번호
 * cmdlet 이 없고 MSOnline·AzureAD 는 은퇴했다. 그래서 처음 보는 동의 화면이 한 번 뜨는데,
 * 거기서 겁을 먹고 [취소] 를 누르면 이 기능이 통째로 막힌다. 무엇에 동의하는지 미리 적는다.
 */
async function openPassword(people, where) {
  const targets = people.filter(r => r.licensed);

  veil(`
    <h3>비밀번호 재설정</h3>
    <p><b>${esc(where || '고른 사람')}</b> — ${targets.length}명</p>

    ${targets.length === 0 ? `<div class="card warn">
      <b>바꿀 수 있는 사람이 없습니다.</b>
      <div class="sub">라이선스가 없는 계정은 비밀번호를 바꿔도 로그인하지 못합니다.</div>
    </div>` : ''}

    <div id="pw-ready"><div class="loading">준비 상태를 보는 중…</div></div>

    <div class="card">
      <label style="display:flex;align-items:center;gap:8px">
        <input type="checkbox" id="pw-must" checked>
        <span>학생이 <b>처음 로그인할 때 새 비밀번호를 정하게</b> 합니다</span>
      </label>
      <div class="sub" style="margin-top:6px">
        꺼 두면 나눠 준 임시 비밀번호를 계속 쓰게 됩니다. 대개는 켜 두시는 편이 낫습니다.
      </div>
    </div>

    <details class="tell">
      <summary>어떤 권한을 허용하게 되나요?</summary>
      <div class="body">
        <p>비밀번호는 Teams·Exchange 로는 바꿀 수 없습니다. Microsoft Graph 라는 창구가
        따로 있고, 그 창구를 열려면 <b>한 번 허용</b>이 필요합니다.</p>

        <p>요청하는 것은 <b>하나뿐</b>입니다 — <code>User-PasswordProfile.ReadWrite.All</code>.
        말 그대로 <b>비밀번호를 바꾸는 것</b> 말고는 아무것도 못 합니다.
        메일도, 파일도, 그룹도 못 봅니다.</p>

        <p><b>허용해도 다른 선생님이 관리자가 되지는 않습니다.</b> 실제로 할 수 있는 일은
        <i>허용한 범위 ∩ 그 사람의 역할</i> 이라서, 허용은 권한을 넓히는 것이 아니라
        창구를 여는 것입니다.</p>

        <p>자기 자신이나 상급 관리자의 비밀번호는 바꿀 수 없습니다 — 그런 계정은
        건너뛰고 나머지를 마저 합니다.</p>
      </div>
    </details>

    <div class="card warn">
      <b>바뀐 비밀번호는 한 번만 보여 드립니다.</b>
      <div class="sub">끝나면 종이로 옮길 파일을 내려받으실 수 있습니다.
      Teavel 은 그것을 어디에도 저장하지 않습니다 — 받아 가시면 그것으로 끝입니다.</div>
    </div>

    <div class="acts">
      <button id="pw-no">그만두기</button>
      <button id="pw-go" class="go" ${targets.length ? '' : 'disabled'}>${targets.length}명 재설정</button>
    </div>`,

  (el, shut) => {
    $('#pw-no', el).onclick = shut;

    // 모듈이 갖춰졌는지부터 본다. 없으면 여기서 갖출 수 있게 한다 —
    // '무엇을 설치하세요' 라고 적어 두고 끝내면 그 자리에서 막힌다.
    api('/api/password/ready').then(r => {
      $('#pw-ready', el).innerHTML = r.ready
        ? ''
        : `<div class="card warn">
             <b>${esc(r.message)}</b>
             ${(r.details || []).map(d => `<div class="sub">${esc(d)}</div>`).join('')}
             <div class="row" style="margin:12px 0 0"><button id="pw-install">지금 갖추기</button></div>
           </div>`;

      const inst = $('#pw-install', el);
      if (inst) inst.onclick = async () => { shut(); run(await api('/api/password/install', {}), draw); };
    }).catch(() => { $('#pw-ready', el).innerHTML = ''; });

    $('#pw-go', el).onclick = async () => {
      const mustChange = $('#pw-must', el).checked;
      shut();

      const started = await api('/api/password/reset', {
        upns: targets.map(r => r.upn),
        mustChange,
        label: `비밀번호 재설정 — ${where || ''} ${targets.length}명`,
      });

      run(started, () => offerSlips(started.jobId, where));
    };
  });
}

/**
 * 바뀐 비밀번호를 종이로 옮길 파일로 내준다.
 *
 * 서버는 이것을 내주고 곧바로 지운다. 그래서 <b>여기서 받지 않으면 다시 알 방법이 없고</b>,
 * 그게 맞다 — 남아 있으면 언젠가 새 나간다.
 */
async function offerSlips(jobId, where) {
  let res;
  try { res = await api('/api/password/result?id=' + encodeURIComponent(jobId)); }
  catch (e) { return; }

  if (!res.ok || !res.rows.length) return;

  const head = '이름,ID,임시 비밀번호';
  const body = res.rows.map(r =>
    [r.name, r.upn, r.password].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');

  // 엑셀이 한글을 제대로 열려면 BOM 이 있어야 한다.
  const blob = new Blob(['﻿' + head + '\r\n' + body + '\r\n'], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  veil(`
    <h3>바뀐 비밀번호 ${res.rows.length}개</h3>
    <p><b>이 화면을 닫으면 다시 볼 수 없습니다.</b> 지금 내려받아 종이로 옮겨 주세요.</p>

    <div class="row">
      <a id="pw-save" href="${url}" download="임시비밀번호-${esc((where || '').replace(/[\\/:*?"<>|]/g, ''))}.csv">
        <button class="go"><span class="i">&#xE896;</span> 파일로 내려받기</button>
      </a>
      <span class="sub">엑셀에서 바로 열립니다.</span>
    </div>

    <div class="wrap" style="max-height:40vh;overflow-y:auto"><table>
      <thead><tr><th>이름</th><th>ID</th><th>임시 비밀번호</th></tr></thead>
      <tbody>${res.rows.map(r => `<tr>
        <td class="name">${esc(r.name)}</td>
        <td class="sub">${esc(r.upn)}</td>
        <td><code>${esc(r.password)}</code></td>
      </tr>`).join('')}</tbody>
    </table></div>

    <div class="card warn" style="margin-top:14px">
      <b>내려받은 파일은 종이로 옮기신 뒤 지워 주세요.</b>
      <div class="sub">내려받기 폴더에 그대로 두면 그 PC 를 쓰는 누구나 볼 수 있습니다.</div>
    </div>

    <div class="acts"><button id="pw-done" class="go">다 옮겼습니다</button></div>`,

  (el, shut) => {
    $('#pw-done', el).onclick = () => { URL.revokeObjectURL(url); shut(); };
  });
}

/** 한꺼번에 하는 일 — 반 × 학생, 반 × 담임. 낱장을 늘리지 않고 창으로 연다. */
async function openClasses(mode) {
  const c = await api('/api/classes');

  if (!c.hasRoster) {
    veil(`<h3>명단이 먼저입니다</h3>
      <p>누구를 어느 반에 넣을지는 명단에 들어 있습니다.</p>
      <div class="acts"><button id="go" class="go">명단 올리러 가기</button></div>`,
      (el, shut) => { $('#go', el).onclick = () => { shut(); openRoster(); }; });
    return;
  }

  veil(`<div id="classbody" class="wide"><div class="loading">읽는 중…</div></div>`, (el, shut) => {
    const body = $('#classbody', el);
    el.querySelector('.box').classList.add('wide');

    const done = `<div class="acts"><button id="close">닫기</button></div>`;
    (mode === 'owner' ? fillOwners(body, c, done) : Promise.resolve(fillAdd(body, c, done)))
      .then(() => { const b = $('#close', el); if (b) b.onclick = shut; });
  });
}

/** 학생 넣기 — 반 단위로. 이미 들어 있는 사람은 서버가 이미 빼 두었다. */
function fillAdd(body, c, tail) {
  state.classes = c.rows;

  body.innerHTML = `
    <h3>명단으로 학생 한꺼번에 넣기</h3>
    <p class="sub">이미 들어 있는 사람은 빼고 셌습니다 — 전학생이 한 명 오면 그 한 명만 들어갑니다.</p>

    <div class="card" style="display:flex;align-items:center;gap:14px">
      <div class="grow">
        <b>${esc(c.summary)}</b>
        ${c.scanned ? '' : '<div class="sub">아직 각 팀에 누가 들어 있는지 읽지 않았습니다. 읽어야 정확한 인원이 나옵니다.</div>'}
      </div>
      <button id="scan">지금 팀 현황 읽기</button>
    </div>

    <div class="wrap"><table>
      <thead><tr><th>반</th><th>팀</th><th class="num">넣을 사람</th><th class="num">이미</th><th></th></tr></thead>
      <tbody>${c.rows.map((r, i) => `
        <tr class="${r.problem ? 'dim' : ''}">
          <td class="name">${esc(r.classKey)}</td>
          <td>${esc(r.team) || '<span class="pill stop">팀 없음</span>'}
              ${r.problem ? `<div class="sub">${esc(r.problem)}</div>` : ''}</td>
          <td class="num">${r.toAdd ? r.toAdd + '명' : '—'}</td>
          <td class="num sub">${r.already ? r.already + '명' : '—'}</td>
          <td class="tight">
            ${r.toAdd ? `<button class="tiny" data-see="${i}">누구인지 보기</button>
                         <button class="tiny go" data-add="${i}">${r.toAdd}명 넣기</button>` : ''}
          </td>
        </tr>
        <tr id="see-${i}" hidden><td colspan="5" style="background:var(--band)"></td></tr>`).join('')}
      </tbody>
    </table></div>
    ${tail || ''}`;

  $('#scan').onclick = async () => run(await api('/api/classes/scan', {}), draw);

  $$('button[data-see]', body).forEach(b => b.onclick = () => {
    const tr = $('#see-' + b.dataset.see);
    tr.hidden = !tr.hidden;
    b.textContent = tr.hidden ? '누구인지 보기' : '접기';

    if (!tr.hidden) tr.firstElementChild.innerHTML =
      state.classes[+b.dataset.see].people.map(p =>
        `<span class="pill new" style="margin:2px">${esc(p.number)}번 ${esc(p.name)}</span>`).join(' ');
  });

  $$('button[data-add]', body).forEach(b => b.onclick = async () => {
    const r = state.classes[+b.dataset.add];

    const yes = await ask({
      title: `${r.classKey} — ${r.people.length}명 넣기`,
      confirm: '넣기',
      body: `<p><b>${esc(r.team)}</b> 에 넣습니다.<br>학생 화면에 보이기까지 몇 분 걸릴 수 있습니다.</p>`,
    });
    if (!yes) return;

    run(await api('/api/members/add', {
      groupId: r.groupId,
      upns: r.people.map(p => p.upn),
      role: 'Member',
      label: `${r.classKey} 학생 넣기`,
    }), draw);
  });
}

/** 담임 — 반마다 팀 소유자. 콘솔에서는 반 하나마다 물었다. */
async function fillOwners(body, c, tail) {
  const t = await api('/api/teachers');
  const rows = c.rows.filter(r => r.groupId);
  const options = t.rows.map(p => `<option value="${esc(p.upn)}">${esc(p.name)} — ${esc(p.upn)}</option>`).join('');

  body.innerHTML = `
    <h3>반별 담임 정하기</h3>
    <p class="sub">
      담임을 정해 두면 그 선생님이 <b>팀 설정을 바꾸고 과제를 낼 수 있습니다.</b>
      정해 두지 않으면 그 일을 관리자가 반마다 대신 하게 됩니다. 모르는 반은 비워 두세요.
    </p>

    ${c.scanned ? '' : `<div class="card warn">
      <b>지금 담임이 누구인지 아직 읽지 않았습니다.</b>
      읽지 않고 지정하면 이미 담임이 있는 반에 한 명을 더 얹게 될 수 있습니다.
      <div class="row" style="margin:12px 0 0"><button id="scan">지금 읽기</button></div>
    </div>`}

    <div class="wrap"><table>
      <thead><tr><th>반</th><th>팀</th><th>지금 담임</th><th>정할 담임</th></tr></thead>
      <tbody>${rows.map((r, i) => `
        <tr class="${r.owner ? 'dim' : ''}">
          <td class="name">${esc(r.classKey)}</td>
          <td class="sub">${esc(r.team)}</td>
          <td>${r.owner ? esc(r.owner) : '<span class="pill stop">없음</span>'}</td>
          <td>${r.owner
            ? '<span class="sub">이미 있어 건드리지 않습니다</span>'
            : `<select data-pick="${i}"><option value="">— 비워 둠 —</option>${options}</select>`}</td>
        </tr>`).join('')}</tbody>
    </table></div>

    <div class="row end" style="margin-top:16px">
      <span class="sub" id="count">아직 아무도 정하지 않으셨습니다.</span>
      <button class="go" id="go" disabled>담임 지정하기</button>
    </div>
    ${tail || ''}`;

  const scan = $('#scan', body);
  if (scan) scan.onclick = async () => run(await api('/api/classes/scan', {}), draw);

  const picked = () => $$('select[data-pick]', body)
    .filter(s => s.value)
    .map(s => ({ classKey: rows[+s.dataset.pick].classKey, groupId: rows[+s.dataset.pick].groupId, upn: s.value }));

  const retally = () => {
    const n = picked().length;
    $('#count', body).textContent = n ? `${n}개 반의 담임을 정하셨습니다.` : '아직 아무도 정하지 않으셨습니다.';
    $('#go', body).disabled = n === 0;
  };

  $$('select[data-pick]', body).forEach(s => s.onchange = retally);

  $('#go', body).onclick = async () => {
    const picks = picked();

    // 한 분이 두 반의 담임이 되는 것은 대개 잘못 고른 것이다. 막지는 않는다 —
    // 작은 학교에서는 정말 그럴 수 있다. 다만 그냥 지나가게 두지도 않는다.
    const seen = {};
    let twice = false;
    for (const p of picks) { if (seen[p.upn]) twice = true; else seen[p.upn] = 1; }

    const yes = await ask({
      title: `담임 ${picks.length}명 지정`,
      confirm: '지정하기',
      body: `${twice ? `<p class="pill stop" style="padding:6px 10px">같은 선생님이 두 반 이상에 지정돼 있습니다. 확인해 주세요.</p>` : ''}
             <p>로그인은 더 필요 없습니다 — 지금 붙어 있는 것으로 됩니다.</p>
             ${picks.map(p => `<div class="sub">${esc(p.classKey)} — ${esc(p.upn)}</div>`).join('')}`,
    });
    if (!yes) return;

    run(await api('/api/owners/assign', { picks }), draw);
  };
}

// ── 팀 · 그룹 (같은 뼈대, 갈라 보여 줄 뿐) ──────────────────────────────

PAGES['팀'] = () => stock({
  title: '팀 (Teams)',
  lede: '수업 팀을 만들고, 지난 학년도 팀을 정리합니다. <b>이미 있는 것은 건드리지 않습니다.</b>',
  kind: 'team',
});

PAGES['그룹'] = () => stock({
  title: '그룹',
  lede: '팀이 아닌 그룹입니다 — 메일 그룹, 보안 그룹, 예전에 쓰다 남은 것들.',
  kind: 'group',
});

async function stock({ title, lede, kind }) {
  const team = kind === 'team';
  const p = await api('/api/plan');
  const g = await api('/api/groups');

  // 보안 그룹은 재고(Exchange)에 안 보인다. 고급에서 한 번 읽어 두었으면
  // 그 결과가 앱에 남아 있으므로 <b>로그인 없이</b> 여기서도 보여 줄 수 있다.
  const adv = await api('/api/advanced');

  state.groups = g.rows;
  state.adv = Object.assign({}, state.adv, { creationGroups: adv.creation.groups || [] });

  const mine = r => (r.kind === 'Team') === team;
  const make = p.rows.filter(r => r.action === '만들 것' && mine(r));
  const stuck = p.rows.filter(r => r.action === '확인 필요' && mine(r));
  const hand = team ? [] : p.rows.filter(r => r.action === '손으로');

  $('#page').innerHTML = `
    <h1>${esc(title)}</h1>
    <p class="lede">${lede}</p>

    ${stuck.length ? `<div class="card warn">
      <b>사람이 봐야 할 것이 ${stuck.length}개 있습니다.</b> 이것들은 만들지 않고 건너뜁니다.
      ${stuck.map(r => `<div style="margin-top:6px">${esc(r.name)} <span class="sub">— ${esc(r.reason)}</span></div>`).join('')}
      <div class="sub" style="margin-top:8px">그대로 만들면 거의 같은 것이 둘 생기고, 아이들이 어디로 들어갈지 모르게 됩니다.
      아래에서 이름을 맞추시거나 지우신 뒤 다시 오세요.</div>
    </div>` : ''}

    ${hand.length ? securityCard(hand) : ''}

    <p class="lede">지우면 그 안의 파일과 대화가 함께 사라집니다.
    이름만 바꾸면 내용은 그대로 남으니, 잘 모르겠으면 그냥 두시거나 이름만 바꾸세요.</p>

    <!--
      할 수 있는 일은 목록 위 가로줄에 모은다 — 관리 센터가 어느 목록에서나 그렇게 한다.
      담임은 팀의 소유자이므로 사람 쪽이 아니라 여기에 둔다.
    -->
    <div class="commands">
      <button class="cmd" id="go" ${make.length ? '' : 'disabled'}>
        <span class="i">&#xE710;</span> ${team ? '반 팀 만들기' : '그룹 만들기'}${make.length ? ` (${make.length})` : ''}
      </button>
      ${team ? `<button class="cmd" id="new"><span class="i">&#xE902;</span> 새 팀 만들기</button>
                <button class="cmd" id="owners"><span class="i">&#xE77B;</span> 반별 담임 정하기</button>` : ''}
      <span class="grow"></span>
      <input type="search" id="q" placeholder="이름으로 찾기" style="width:220px">
      <label style="display:flex;align-items:center;gap:6px;padding:0 10px">
        <input type="checkbox" id="only"> 정리 후보만
      </label>
      <span class="sub" id="count"></span>
    </div>

    <div class="wrap"><table>
      <thead><tr>
        <th>이름</th><th class="num">구성원</th><th>만든 날</th><th>어떻게 볼지</th><th>할 수 있는 것</th>
      </tr></thead>
      <tbody id="rows"></tbody>
    </table></div>

    ${p.own ? `<div class="card" style="margin-top:20px;display:flex;align-items:center;gap:14px">
      <div class="grow">
        <b>만들 목록을 이 학교에 맞게 손보신 것이 있습니다.</b>
        <div class="sub">Teavel 판이 올라가도 그대로 남습니다.</div>
      </div>
      <button id="reset">처음 상태로 되돌리기</button>
    </div>` : ''}

    ${team ? '' : securitySection(adv)}`;

  wireSecurity();

  const owners = $('#owners');
  if (owners) owners.onclick = () => openClasses('owner');

  const fresh = $('#new');
  if (fresh) fresh.onclick = () => openNewTeam();

  const go = $('#go');
  if (go && make.length) go.onclick = async () => {
    const yes = await ask({
      title: `${make.length}개를 만듭니다`,
      confirm: '만들기',
      body: `<p>없는 것만 만듭니다. 이미 있는 것은 건드리지 않습니다.
             ${team ? '<br>팀을 만들려면 <b>로그인이 한 번 더</b> 필요합니다.<br><b>로그인 창을 먼저 띄워 봅니다.</b> 그 길이 막히면 진행 칸에 주소와 코드가 나오니, 그때 인터넷 창에 직접 넣으세요.' : ''}</p>
             <div class="wrap"><table>
               <thead><tr><th>이름</th><th>별칭</th><th>채널</th></tr></thead>
               <tbody>${make.map(r => `<tr>
                 <td class="name">${esc(r.name)}</td>
                 <td class="sub">${esc(r.alias)}</td>
                 <td class="sub">${esc((r.channels || []).join(' · ')) || '—'}</td>
               </tr>`).join('')}</tbody>
             </table></div>`,
    });
    if (!yes) return;
    run(await api('/api/plan/create', { kind }), draw);
  };

  wireDrop();
  wireReset();

  const paint = () => {
    const q = $('#q').value.trim();
    const only = $('#only').checked;

    const all = state.groups.filter(r => r.isTeam === team);
    const rows = all.filter(r => (!only || r.candidate) && (!q || r.name.includes(q) || r.alias.includes(q)));

    $('#count').textContent = `${rows.length}개` + (rows.length !== all.length ? ` (전체 ${all.length}개)` : '');

    $('#rows').innerHTML = rows.length === 0
      ? `<tr><td colspan="5" class="sub">해당하는 것이 없습니다.</td></tr>`
      : rows.map(r => `
        <tr>
          <td>
            <div class="name">${esc(r.name)}</div>
            <div class="sub">${esc(r.alias)}</div>
          </td>
          <td class="num">${r.members >= 0 ? r.members + '명' : '모름'}</td>
          <td class="tight sub">${esc(r.created) || '모름'}</td>
          <td>
            <span class="pill ${r.candidate ? 'cand' : r.locked ? 'sys' : 'use'}">${esc(r.bucket)}</span>
            ${r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}
          </td>
          <td class="tight">
            ${r.locked
              ? '<span class="sub">건드리지 않습니다</span>'
              : `<button class="tiny" data-do="rename" data-alias="${esc(r.alias)}"><span class="i"></span> 이름</button>
                 ${r.archiveName ? `<button class="tiny" data-do="archive" data-alias="${esc(r.alias)}"><span class="i"></span> 보관</button>` : ''}
                 <button class="tiny bad" data-do="delete" data-alias="${esc(r.alias)}"><span class="i"></span> 지우기</button>`}
          </td>
        </tr>`).join('');

    $$('#rows button[data-do]').forEach(b => b.onclick = () => tidy(b.dataset.do, b.dataset.alias));
  };

  $('#q').oninput = paint;
  $('#only').onchange = paint;
  paint();
}

/**
 * 선언에 없는 팀을 하나 만든다.
 *
 * 학교가 하는 일이 선언에 다 적혀 있지는 않다 — <b>'1학년 과학' 처럼 그때그때 생기는 팀</b>이
 * 있고, 그것 때문에 선언 파일을 고치게 하면 그 자리에서 막힌다.
 */
function openNewTeam() {
  veil(`
    <h3>새 팀 만들기</h3>
    <p>선언에 없는 팀을 하나 만듭니다. 만든 뒤에는 <b>구성원 화면에서 사람을 넣으시면 됩니다.</b></p>

    <label class="lbl">팀 이름</label>
    <input type="text" id="nt-name" placeholder="1학년 과학" autocomplete="off">
    <div class="sub">Teams 에 이 이름으로 보입니다. 한글로 적으셔도 됩니다.</div>

    <label class="lbl" style="margin-top:14px">별칭 (메일 주소가 됩니다)</label>
    <input type="text" id="nt-alias" placeholder="g1-science" autocomplete="off">
    <div class="sub" id="nt-mail">영문자·숫자·붙임표만 씁니다. 한글은 쓸 수 없습니다.</div>

    <label class="lbl" style="margin-top:14px">어떤 팀인가요?</label>
    <select id="nt-tpl" style="width:100%">
      <option value="educationClass">수업 팀 — 과제를 낼 수 있습니다 (대개 이것)</option>
      <option value="standard">일반 팀 — 대화와 파일만</option>
      <option value="educationStaff">교직원 팀</option>
    </select>

    <label class="lbl" style="margin-top:14px">설명 (안 적으셔도 됩니다)</label>
    <input type="text" id="nt-note" placeholder="1학년 과학 수업" autocomplete="off">

    <div class="card warn" style="margin-top:14px">
      <b>만든 팀은 담당 선생님이 [활성화] 를 눌러야 학생에게 보입니다.</b>
      <div class="sub">Teavel 이 대신 해 드릴 수 없는 일입니다 — 선생님 각자가 자기 Teams 에서 하십니다.</div>
    </div>

    <div class="acts">
      <button id="nt-no">그만두기</button>
      <button id="nt-go" class="go" disabled>만들기</button>
    </div>`,

  (el, shut) => {
    const name = $('#nt-name', el);
    const alias = $('#nt-alias', el);
    const go = $('#nt-go', el);

    name.focus();

    const check = () => {
      const a = alias.value.trim();
      const ok = /^[A-Za-z0-9._-]+$/.test(a);

      $('#nt-mail', el).innerHTML = a.length === 0
        ? '영문자·숫자·붙임표만 씁니다. 한글은 쓸 수 없습니다.'
        : ok ? `메일 주소는 <b>${esc(a)}@…</b> 가 됩니다.`
             : '<b style="color:var(--danger)">영문자·숫자·붙임표·밑줄·점만 쓸 수 있습니다.</b>';

      go.disabled = name.value.trim().length === 0 || !ok;
    };

    name.oninput = check;
    alias.oninput = check;

    $('#nt-no', el).onclick = shut;

    go.onclick = async () => {
      const body = {
        displayName: name.value.trim(),
        mailNickname: alias.value.trim(),
        description: $('#nt-note', el).value.trim(),
        template: $('#nt-tpl', el).value,
      };
      shut();

      const started = await api('/api/teams/new', body);
      if (!started.ok) { toast(started.message, true); return; }
      run(started, draw);
    };
  });
}

/**
 * 이 학교의 <b>보안 그룹</b>. 재고에는 안 나오는 것들이다.
 *
 * 위 표는 Exchange 로 읽어서 Microsoft 365 그룹만 안다. 그런데 학교에는 보안 그룹이
 * 따로 있고(Students 같은 것), 그것들도 정리 대상이다. 실기에서 있는 줄도 몰랐다.
 *
 * <b>따로 세워 둔다.</b> 위 표와 섞으면 지우는 무게가 달라서 위험하다 —
 * M365 그룹은 30일 되살릴 수 있지만 보안 그룹은 지우는 순간 끝이다.
 */
/*
  보안 그룹 표의 고르기. 구성원 표와 <b>같은 장치</b>를 쓴다 —
  칸을 치고, 머리줄로 한꺼번에 잡고, 지우기는 명령 줄 단추 하나다.

  낱장을 다시 그려도 고른 것이 남아야 해서 여기 한 벌만 둔다.
*/
const secPick = new Picker({ sel: new Set(), idOf: r => r.id, scope: '#sec', unit: '개' });

/*
  줄 세우기도 구성원 표와 <b>같은 장치</b>를 쓴다.

  정리하려고 보는 표라 차례가 중요하다 — <b>0명이면서 오래된 것</b>이 가장 안전한
  정리 후보인데, 세울 수 없으면 그것들을 눈으로 훑어 찾아야 한다.
*/
const secSort = new Sorter({
  on: { key: 'name', dir: 1 },
  scope: '#sec',
  by: {
    // 구성원 수는 글자가 아니라 수로 센다. 못 센 것('')은 0이 아니라 <b>모름</b>이라
    // 늘 아래로 보낸다 — 0명인 줄 알고 지우면 안 된다.
    members: (a, b, dir) => {
      const x = a.members === '' ? null : Number(a.members);
      const y = b.members === '' ? null : Number(b.members);
      if (x === null && y === null) return 0;
      if (x === null || y === null) return x === null ? 1 : -1;
      return dir * (x - y);
    },

    // 만든 날을 모르는 것도 늘 아래로.
    made: (a, b, dir) => {
      const x = a.made || '';
      const y = b.made || '';
      if (!x && !y) return 0;
      if (!x || !y) return x ? -1 : 1;
      return dir * x.localeCompare(y, 'ko');
    },
  },
});

/**
 * 구성원 수 칸에 마우스를 올렸을 때 <b>누가 들어 있는지</b> 띄운다.
 *
 * 지울지 말지는 대개 수가 아니라 <b>누가 들어 있나</b>로 갈린다. '3명' 만 보고는
 * 관리 센터를 따로 열어 확인해야 했다.
 *
 * 다섯까지만 적고 그 위는 <b>…</b> 로 맺는다 — 서버가 다섯만 실어 보낸다.
 * 수백 명짜리 그룹의 이름을 다 띄워 봐야 읽히지 않고, 그런 그룹은 어차피
 * 지울 것이 아니다.
 */
function secWho(r) {
  if (!r.who) return '';

  const n = Number(r.members) || 0;
  const tail = n > 5 ? ' …' : '';

  return `title="${esc(r.who + tail)}" style="cursor:help"`;
}

function securitySection(adv) {
  const rows = (adv.creation.groups || []).filter(r => r.kind !== 'm365');

  if (!adv.creation.read) {
    return `
      <h2>보안 그룹</h2>
      <div class="card" style="display:flex;align-items:center;gap:14px">
        <div class="grow">
          <b>보안 그룹은 위 표에 나오지 않습니다.</b>
          <div class="sub">위 표는 메일·그룹(Exchange)으로 읽는데 보안 그룹은 거기 안 보입니다.
          보시려면 한 번 읽어야 하고, 그때 권한을 허용하는 화면이 뜹니다. 읽기만 합니다.</div>
        </div>
        <button class="go" id="sec-read">지금 읽기</button>
      </div>`;
  }

  return `
    <h2>보안 그룹 <span class="sub">${rows.length}개</span></h2>
    <p class="lede">위 표에 나오지 않는 것들입니다. <b>지우면 되살릴 수 없습니다</b> —
    Microsoft 365 그룹과 달리 [삭제된 그룹] 에 남지 않습니다.</p>

    ${rows.length === 0 ? `<div class="card"><b>보안 그룹이 없습니다.</b></div>` : `
    <div id="sec">
      <div class="commands">
        <button class="cmd bad" id="sec-del"><span class="i">&#xE74D;</span> 그룹 지우기</button>
        <button class="cmd" id="sec-read"><span class="i">&#xE72C;</span> 다시 읽기</button>
        <span class="grow"></span>
        <span class="sub" id="sec-count"></span>
      </div>

      <div class="wrap"><table>
        <thead><tr>
          ${secPick.head('지금 보이는 그룹 전부 고르기')}
          ${secSort.head('name', '이름')}
          ${secSort.head('members', '구성원', 'num')}
          ${secSort.head('made', '만든 날')}
          ${secSort.head('kind', '종류')}
        </tr></thead>
        <tbody id="sec-rows"></tbody>
      </table></div>
    </div>`}

    ${rows.length === 0 ? `<div style="margin-top:12px"><button id="sec-read">다시 읽기</button></div>` : ''}`;
}

function wireSecurity() {
  // 같은 일감이 팀 만들기 제한과 그룹 목록을 함께 읽는다. 어디서 눌렀는지를 알려 주어야
  // 진행 칸에 '보안 그룹을 읽는 중' 이라고 적힌다 — 여기서 누르고 '팀 만들기 제한' 이
  // 뜨면 엉뚱한 것을 누른 줄 안다.
  const read = $('#sec-read');
  if (read) read.onclick = async () =>
    run(await api('/api/advanced/creation/read', { for: 'groups' }), draw);

  const all = (state.adv.creationGroups || []).filter(r => r.kind !== 'm365');
  if (all.length === 0) return;

  let rows = all;

  // 줄만 다시 그린다. 칸 이름이나 명령 줄까지 다시 그리면 고른 것을 비추는 칸이
  // 깜빡이고, 무엇이 잡혀 있었는지 눈으로 놓친다.
  const paintSec = () => {
    rows = secSort.sort(all);

    $('#sec-rows').innerHTML = rows.map(r => `
      <tr>
        ${secPick.cell(r)}
        <td class="name">${esc(r.name)}</td>
        <td class="num" ${secWho(r)}>${r.members === '' ? '<span class="sub">모름</span>' : esc(r.members) + '명'}</td>
        <td class="tight sub">${esc(r.made) || '모름'}</td>
        <td><span class="pill ${r.kind === 'security' ? 'sys' : 'stop'}">${r.kind === 'security' ? '보안 그룹' : '배포 그룹'}</span></td>
      </tr>`).join('');

    secPick.wire({
      rows,
      acts: ['#sec-del'],
      count: '#sec-count',
      again: paintSec,
      tail: () => `${rows.length}개`,
    });
  };

  secSort.wire(paintSec);
  paintSec();

  const del = $('#sec-del');
  if (del) del.onclick = async () => {
    const targets = secPick.picked(all);
    if (targets.length === 0) return;

    // 여럿이면 몇 개인지, 하나면 그 이름을 적게 한다 — 계정 지우기와 같은 문이다.
    // 하나일 때 '1' 을 적게 하면 사실상 문이 없는 것과 같다.
    const one = targets.length === 1 ? targets[0] : null;
    const wanted = one ? one.name : String(targets.length);

    const typed = await ask({
      title: '보안 그룹 지우기',
      confirm: '지우기', danger: true, field: true, placeholder: wanted,
      body: `<div class="card warn" style="margin:0 0 12px">
               <b>보안 그룹은 되살릴 수 없습니다.</b>
               <div class="sub">Microsoft 365 그룹은 [삭제된 그룹] 에 30일 남지만,
               보안 그룹은 거기 남지 않습니다. 지우면 끝입니다.</div>
             </div>
             <p>이 그룹들로 무엇을 통제하고 있었다면 그 통제가 함께 풀립니다.</p>
             <details class="tell plain" open>
               <summary>지워지는 것 (${targets.length}개)</summary>
               <div class="body">${whoList(targets, { kind: 'stop', unit: '개', name: r => r.name })}</div>
             </details>
             <p>지우시려면 아래에 <b>${one ? '이름을 그대로' : `<code>${esc(wanted)}</code> 을(를)`}</b> 적어 주세요.</p>`,
    });
    if (typed === null) return;

    run(await api('/api/advanced/groups/delete', {
      ids: targets.map(r => r.id),
      typed: (typed || '').trim(),
    }), draw);
  };
}

function securityCard(hand) {
  return `<div class="card warn">
    <b>보안 그룹 ${hand.length}개는 Teavel 이 만들지 않습니다.</b>
    ${hand.map(r => `<div style="margin-top:4px">${esc(r.name)}</div>`).join('')}

    <details class="tell plain">
      <summary>보안 그룹이 무엇이고, 어떻게 만드나요?</summary>
      <div class="body">
        <p><b>사람을 묶어 두는 것</b>입니다. 권한이나 정책을 여러 사람에게 한꺼번에 걸 때 씁니다 —
        예를 들어 어떤 앱을 교직원에게만 허용하는 식입니다.</p>

        <p><b>팀이 아닙니다.</b> 대화도 파일도 없고 메일 주소도 없습니다.
        만들어 두어도 학생·교사 화면에는 아무것도 나타나지 않습니다.</p>

        <p><b>왜 Teavel 이 안 만드나</b> — 이것 하나만 Microsoft Graph 권한이 필요합니다.
        그 권한을 받으려면 관리자가 <b>낯선 이름의 앱에 넓은 권한을 승인하는 화면</b>을 봐야 합니다.
        잘 모르는 채로 승인하시게 두는 것보다, 이 하나를 손으로 만드시는 편이 낫다고 봤습니다.
        팀·M365 그룹·구성원은 마이크로소프트 자체 모듈로 되기 때문에 그런 화면이 없습니다.</p>

        <p><b>만드는 순서</b> — 네 번 누르면 됩니다.</p>
        <ol>
          <li>아래 단추로 Microsoft 365 관리 센터를 엽니다</li>
          <li>왼쪽에서 <b>[팀 및 그룹] → [활성 팀 및 그룹]</b></li>
          <li>위쪽 <b>[보안 그룹]</b> 탭 → <b>[보안 그룹 추가]</b></li>
          <li>이름에 <b>${esc(hand[0].name)}</b> 을(를) 그대로 적고 [추가]</li>
        </ol>
        <p class="sub">화면 이름은 테넌트 언어·판에 따라 조금 다를 수 있습니다.
        '그룹' 아래에서 종류를 <b>보안</b>으로 고르는 자리를 찾으시면 됩니다.</p>

        <p><b>지금 안 만드셔도 됩니다.</b> 이 그룹에 걸어 둔 정책이 없다면 있어도 아무 일도 하지 않습니다.
        안 만드셔도 반 팀·학생 넣기·담임은 전부 그대로 됩니다.</p>

        <div class="row" style="margin:16px 0 0">
          <a href="https://admin.microsoft.com/#/groups" target="_blank" rel="noreferrer noopener">
            <button>관리 센터의 그룹 화면 열기 ↗</button>
          </a>
          ${hand.map(r => `<button data-drop="${esc(r.id)}" data-name="${esc(r.name)}">
            '${esc(r.name)}' 은 이 학교엔 필요 없습니다</button>`).join('')}
        </div>
      </div>
    </details>
  </div>`;
}

function wireDrop() {
  $$('button[data-drop]').forEach(b => b.onclick = async () => {
    const yes = await ask({
      title: `'${b.dataset.name}' 을(를) 뺍니다`,
      confirm: '뺍니다',
      body: `<p>이 학교의 만들 목록에서만 뺍니다. <b>테넌트는 건드리지 않습니다</b> —
             이미 만들어져 있다면 그대로 남아 있습니다.</p>
             <p>다음부터 이 안내가 안 뜹니다. 나중에 [처음 상태로 되돌리기] 로 되살릴 수 있습니다.</p>`,
    });
    if (!yes) return;

    const res = await api('/api/tree/drop', { id: b.dataset.drop, name: b.dataset.name });
    toast(res.message, !res.ok);
    if (res.ok) await draw();
  });
}

function wireReset() {
  const reset = $('#reset');
  if (!reset) return;

  reset.onclick = async () => {
    const yes = await ask({
      title: '처음 상태로 되돌리기',
      confirm: '되돌립니다',
      body: '<p>이 학교에 맞게 손보신 것을 버리고 Teavel 이 들고 온 처음 목록으로 돌아갑니다.<br>테넌트는 건드리지 않습니다.</p>',
    });
    if (!yes) return;

    const res = await api('/api/tree/reset', {});
    toast(res.message, !res.ok);
    if (res.ok) await draw();
  };
}

/** 이름 바꾸기 · 보관 · 지우기. 팀이든 그룹이든 하는 일은 같다. */
async function tidy(what, alias) {
  const row = state.groups.find(r => r.alias === alias);
  if (!row) return;

  if (what === 'rename') {
    const name = await ask({
      title: '이름 바꾸기',
      body: `<p>안의 파일과 대화는 그대로 남습니다. 메일 주소(별칭)는 바뀌지 않습니다.</p>`,
      field: true, placeholder: row.name, confirm: '바꾸기',
    });
    if (name === null) return;

    const res = await api('/api/groups/rename', { alias, newName: (name || '').trim() || row.name });
    toast(res.message, !res.ok);
    if (res.ok) await draw();
    return;
  }

  if (what === 'archive') {
    const yes = await ask({
      title: '지난 학년도로 보관',
      body: `<p><b>'${esc(row.archiveName)}'</b> 로 이름을 바꾸고 <b>학생만 내보냅니다.</b>
             팀과 그 안의 파일·대화는 그대로 남아 담당 선생님은 계속 보실 수 있습니다.</p>`,
      confirm: '보관하기',
    });
    if (!yes) return;

    run(await api('/api/groups/archive', { alias }), draw);
    return;
  }

  if (what === 'delete') {
    // 콘솔에서 쓰던 문을 그대로 옮겼다 — 단추 하나로 지워지면 잘못 눌러 사라진다.
    const typed = await ask({
      title: '지우기 — 되돌릴 수 없습니다',
      danger: true, confirm: '지웁니다',
      body: `<p><b>${esc(row.name)}</b> 안의 파일과 대화가 함께 사라집니다. 되살릴 방법이 없습니다.<br>
             정말 지우시려면 아래에 <b>이름을 그대로</b> 적어 주세요.</p>`,
      field: true, placeholder: row.name,
    });
    if (typed === null) return;

    const res = await api('/api/groups/delete', { alias, typed: (typed || '').trim() });
    if (!res.ok) { toast(res.message, true); return; }
    run(res, draw);
  }
}

// ── 고급 기능 ───────────────────────────────────────────────────────────
/*
  여기 둘은 학교 <b>전체</b>에 한 번 거는 설정이다. 반 하나, 사람 하나가 아니다.
  그래서 다른 낱장과 순서를 다르게 둔다.

    ① 지금 상태를 읽는다 (읽기만 한다)
    ② 무엇이 바뀌는지 눈으로 본다
    ③ 그 다음에 건다
    ④ 되돌리는 길을 건 자리에 그대로 둔다

  읽지 않으면 걸 수 없게 서버 쪽에서도 막았다. <b>되돌릴 자리를 모르는 채로 거는 것은
  되돌릴 수 없는 것과 같기 때문이다</b> — 그 학교가 원래 어땠는지는 학교마다 다르다.
*/

const ACTS = 'display:flex;gap:8px;flex-wrap:wrap;margin-top:14px';

PAGES['고급'] = async () => {
  const adv = await api('/api/advanced');
  const groups = await api('/api/groups');
  const people = await api('/api/people');

  // 고르개가 이것들에 기댄다. 팀·그룹 낱장을 안 거치고 바로 여기로 와도 채워져야 한다.
  state.groups = groups.rows || [];
  state.adv = { people: people.rows || [], creationGroups: adv.creation.groups || [] };

  const c = adv.creation;
  const t = adv.chat;

  // 켜짐·꺼짐을 글로만 적으면 네 줄이 다 비슷해 보인다. 색을 준다.
  const flag = (on, yes, no) => `<span class="pill ${on ? 'use' : 'stop'}">${on ? yes : no}</span>`;

  $('#page').innerHTML = `
    <h1>고급 기능</h1>
    <p class="lede">여기 있는 것은 <b>학교 전체</b>에 걸리는 설정입니다 — 한 사람이나 한 팀이 아닙니다.
    자주 하는 일이 아니어서 따로 모아 두었습니다.
    <b>지금 상태를 먼저 보시고</b>, 무엇이 바뀌는지 확인하신 뒤에 거세요.</p>

    <h2>학생이 팀을 못 만들게</h2>
    <div class="card">
      <p class="lede" style="margin:0 0 12px">
        학교 테넌트의 기본값은 <b>누구나 팀을 만들 수 있음</b>입니다. 학생이 만든 팀은 명단에도 없고
        담임도 모른 채 늘어납니다. 그렇다고 통째로 끄면 선생님도 못 만듭니다.
        그래서 <b>고른 그룹에 든 사람만</b> 만들 수 있게 합니다.</p>

      ${!c.read ? `<div class="card" style="display:flex;align-items:center;gap:14px">
        <div class="grow">
          <b>지금 어떤지 아직 안 읽었습니다.</b>
          <div class="sub">읽기만 합니다 — 아무것도 바뀌지 않습니다. 권한을 허용하는 화면이 한 번 뜹니다.</div>
        </div>
        <button class="go" id="c-read">지금 상태 보기</button>
      </div>` : `
      <div class="card ${c.restricted ? '' : 'warn'}">
        <b>${esc(c.message)}</b>
        ${c.allowedGroupMissing
          ? `<div class="sub">허용 그룹을 찾지 못했습니다 — 지워졌을 수 있습니다.
             지금은 사실상 <b>전역 관리자만</b> 만들 수 있는 상태입니다.</div>`
          : c.allowedGroupName
          ? `<div class="sub">지금 만들 수 있는 사람 — <b>${esc(c.allowedGroupName)}</b> 에 든 사람</div>` : ''}
      </div>

      ${c.restricted ? `<div style="${ACTS}">
        <button id="c-change">허용 그룹 바꾸기</button>
        <button id="c-open" class="bad">제한 풀기</button>
        <button id="c-read">다시 읽기</button>
      </div>` : `
      <label class="lbl">누가 만들 수 있게 할까요?</label>
      ${creationPicker('')}
      <div style="${ACTS}">
        <button id="c-apply" class="go">제한 걸기</button>
        <button id="c-read">다시 읽기</button>
      </div>`}`}
    </div>

    <h2>학생끼리 채팅 못 하게</h2>
    <div class="card">
      <p class="lede" style="margin:0 0 12px">
        학교가 채팅을 통째로 끄면 <b>아이가 선생님에게 조용히 물어볼 길</b>까지 함께 닫힙니다.
        그렇다고 열어 두면 학생끼리 무엇을 주고받는지 아무도 모릅니다.
        <b>감독 채팅</b>은 그 사이를 엽니다.</p>

      <div class="wrap" style="max-width:520px"><table>
        <thead><tr><th>누가 → 누구에게</th><th>새 채팅</th></tr></thead>
        <tbody>
          <tr><td>학생 → <b>학생</b></td><td><span class="pill stop">안 됩니다</span> 이것을 막는 것이 목적입니다</td></tr>
          <tr><td>학생 → 교사</td><td><span class="pill use">됩니다</span> 아이가 조용히 물어볼 길</td></tr>
          <tr><td>교사 → 학생</td><td><span class="pill use">됩니다</span></td></tr>
          <tr><td>교사 → 교사</td><td><span class="pill use">됩니다</span></td></tr>
        </tbody>
      </table></div>

      ${!t.read ? `<div class="card" style="display:flex;align-items:center;gap:14px;margin-top:14px">
        <div class="grow">
          <b>지금 어떤지 아직 안 읽었습니다.</b>
          <div class="sub">읽기만 합니다 — 아무것도 바뀌지 않습니다.
          여기서 읽은 값이 나중에 <b>되돌릴 자리</b>가 됩니다. 팀 로그인이 한 번 필요합니다.</div>
        </div>
        <button class="go" id="t-read">지금 상태 보기</button>
      </div>` : `
      <div class="card ${t.supervised ? '' : 'warn'}" style="margin-top:14px">
        <b>${esc(t.message)}</b>
      </div>

      <div class="wrap" style="max-width:520px"><table>
        <thead><tr><th>지금 설정</th><th></th></tr></thead>
        <tbody>
          <tr><td>채팅</td><td>${flag(t.allowUserChat, '켜짐', '꺼짐')}</td></tr>
          <tr><td>그 밖의 모두에게 주는 역할</td><td>${t.globalRole
            ? `<span class="pill ${t.globalRole === 'Restricted' ? 'use' : 'stop'}">${esc(t.globalRole)}</span>`
            : '<span class="sub">모름</span>'}</td></tr>
          <tr><td>감독(역할에 따른 채팅)</td><td>${flag(t.roleBased, '켜짐', '꺼짐')}</td></tr>
          <tr><td>개인 통화</td><td>${flag(!t.privateCalling, '막힘', '열림')}</td></tr>
          <tr><td>교사 정책(EduFaculty)</td><td>${t.faculty
            ? '<span class="pill use">있음</span>' : '<span class="sub">아직 없음</span>'}</td></tr>
        </tbody>
      </table></div>

      <div style="${ACTS}">
        ${t.supervised
          ? `<button id="t-revert" class="bad">되돌리기</button><button id="t-apply">교사 명단 다시 걸기</button>`
          : `<button id="t-apply" class="go">감독 채팅 걸기</button>`}
        <button id="t-read">다시 읽기</button>
      </div>

      <div class="sub" style="margin-top:10px">
        이미 만들어져 있는 학생끼리의 방은 <b>그대로 남습니다</b> — 막는 것과 지우는 것은 다른 일입니다.
        지우는 것은 권한이 훨씬 넓어야 해서 여기 넣지 않았습니다(<code>docs/teams-채팅-통제.md</code>).
      </div>`}
    </div>`;

  const read = async (path) => run(await api(path, {}), draw);

  const cRead = $('#c-read'); if (cRead) cRead.onclick = () => read('/api/advanced/creation/read');
  const tRead = $('#t-read'); if (tRead) tRead.onclick = () => read('/api/advanced/chat/read');

  const cApply = $('#c-apply');
  if (cApply) cApply.onclick = () => applyCreation($('#c-group'));

  const cChange = $('#c-change');
  if (cChange) cChange.onclick = () => openCreationPick(c);

  const cOpen = $('#c-open');
  if (cOpen) cOpen.onclick = async () => {
    const yes = await ask({
      title: '팀 만들기 제한 풀기',
      confirm: '풀기', danger: true,
      body: `<p>다시 <b>누구나</b> 팀을 만들 수 있게 됩니다 — 학생도 포함입니다.</p>
             <p class="sub">이미 만들어진 팀은 그대로 있습니다.</p>`,
    });
    if (!yes) return;
    run(await api('/api/advanced/creation/apply', { restrict: false }), draw);
  };

  const tApply = $('#t-apply'); if (tApply) tApply.onclick = () => openChatApply();
  const tRevert = $('#t-revert'); if (tRevert) tRevert.onclick = () => openChatRevert(t.before, t);
};

/**
 * 허용 그룹 고르개.
 *
 * 재고(Exchange)가 아니라 <b>디렉터리에서 읽은 것</b>을 쓴다. 학교가 들고 있는 교직원
 * 명부는 대개 보안 그룹인데, 그것이 재고에는 안 보인다. 그래서 보안 그룹을 먼저 세운다.
 *
 * 배포 그룹은 보여 주되 못 고르게 한다 — 마이크로소프트가 이 설정에 받지 않는다.
 * 감춰 버리면 '내가 아는 그 그룹이 왜 없지' 로 끝나고 까닭을 알 수 없다.
 */
function creationPicker(pickedId) {
  const rows = state.adv && state.adv.creationGroups ? state.adv.creationGroups : [];

  const label = { security: '보안 그룹', m365: 'Microsoft 365 그룹', distribution: '배포 그룹 — 여기엔 쓸 수 없습니다' };

  return `<select id="c-group" style="width:100%;max-width:520px">
      <option value="">아무도 — 전역 관리자만 만들 수 있게 합니다</option>
      ${rows.map(r => `<option value="${esc(r.id)}" ${r.id === pickedId ? 'selected' : ''} ${r.kind === 'distribution' ? 'disabled' : ''}>${esc(r.name)} — ${esc(label[r.kind] || r.kind)}</option>`).join('')}
    </select>
    <div class="card warn" style="margin-top:8px">
      <b>여기 고른 그룹에 든 사람만 만들 수 있게 됩니다.</b>
      <div class="sub">그러므로 <b>교직원 그룹</b>을 고르셔야 합니다.
      학생 그룹을 고르면 <b>학생만</b> 만들 수 있게 되어 반대가 됩니다.</div>
    </div>
    <div class="sub" style="margin-top:6px">마땅한 교직원 그룹이 없으면 <b>'아무도'</b> 로 두셔도 됩니다 —
    teavel 이 반 팀을 만드는 일은 전역 관리자로 하므로 그대로 됩니다.</div>`;
}

async function applyCreation(sel) {
  const id = sel ? sel.value : '';
  const name = sel && sel.selectedIndex > 0 ? sel.options[sel.selectedIndex].text : '';

  const yes = await ask({
    title: '팀 만들기 제한 걸기',
    confirm: '걸기',
    body: id
      ? `<p><b>${esc(name)}</b> 에 든 사람만 팀·그룹을 만들 수 있게 됩니다.</p>
         <p class="sub">그 그룹에서 빠진 선생님은 못 만들게 됩니다. 같은 자리에서 언제든 푸실 수 있습니다.</p>`
      : `<p><b>전역 관리자만</b> 팀·그룹을 만들 수 있게 됩니다.</p>
         <p class="sub">선생님들도 스스로 만들지 못하게 됩니다. 같은 자리에서 언제든 푸실 수 있습니다.</p>`,
  });
  if (!yes) return;

  run(await api('/api/advanced/creation/apply',
    { restrict: true, allowedGroupId: id, allowedGroupName: name }), draw);
}

function openCreationPick(c) {
  veil(`
    <h3>허용 그룹 바꾸기</h3>
    <p>지금은 ${c.allowedGroupName ? `<b>${esc(c.allowedGroupName)}</b>` : '<b>전역 관리자</b>'} 만 만들 수 있습니다.</p>
    <label class="lbl">누가 만들 수 있게 할까요?</label>
    ${creationPicker(c.allowedGroupId)}
    <div class="acts">
      <button id="cp-no">그만두기</button>
      <button id="cp-go" class="go">바꾸기</button>
    </div>`,

  (el, shut) => {
    $('#cp-no', el).onclick = shut;
    $('#cp-go', el).onclick = () => { const sel = $('#c-group', el); shut(); applyCreation(sel); };
  });
}

/**
 * 감독 채팅을 걸기 전에 <b>누가 Full 을 받는지</b> 사람이 눈으로 본다.
 *
 * 이 설정의 위험은 이 명단 하나에 다 들어 있다.
 * 교사가 빠지면 → 그 선생님이 학생에게 말을 못 건다. 불편하지만 안전하다.
 * 학생이 잘못 들어가면 → <b>그 학생이 전교생에게 말을 걸 수 있다.</b> 이것만 막으면 된다.
 *
 * 그래서 학생을 목록에서 빼 버리지 않고 <b>보이게 두고 안 고른 채</b> 둔다.
 * 감춰 두면 잘못 분류된 사람을 영영 못 찾고, 관리자는 무엇을 거르고 있는지도 모른다.
 */
function openChatApply() {
  const all = (state.adv.people || []).filter(p => p.licensed && !p.outsider);
  const pick = new Set(all.filter(p => p.role === '교사').map(p => p.upn));

  if (all.length === 0) {
    veil(`<h3>사람 목록이 먼저입니다</h3>
      <p>누구를 교사로 풀지는 사람 목록에서 고릅니다.</p>
      <p class="sub">구성원 낱장에서 [지금 읽기] 를 한 번 누르시면 됩니다.</p>
      <div class="acts"><button id="go" class="go">구성원으로 가기</button></div>`,
    (el, shut) => { $('#go', el).onclick = () => { shut(); location.hash = '#/구성원'; }; });
    return;
  }

  veil(`
    <h3>누가 학생에게 먼저 말을 걸 수 있게 할까요</h3>

    <div class="card warn">
      <b>이 설정의 위험은 이 명단 하나에 다 들어 있습니다.</b>
      <div class="sub">
        선생님이 빠지면 — 그분이 학생에게 먼저 말을 못 겁니다. 불편하지만 안전합니다.<br>
        <b>학생이 잘못 들어가면 — 그 학생이 전교생에게 말을 걸 수 있습니다.</b>
      </div>
    </div>

    <p class="sub">라이선스 묶음으로 가른 것이라 <b>틀릴 수 있습니다.</b> 학생도 감추지 않고 그대로 두었으니,
    한 번 훑어보시고 잘못 들어간 사람만 빼 주세요. 고르지 않은 사람은 전부 '교사에게만 말 걸기' 가 됩니다.</p>

    <input type="search" id="ca-q" placeholder="이름 · 아이디로 찾기" style="width:100%">
    <div id="ca-warn"></div>

    <div id="ca-list" style="max-height:44vh;overflow-y:auto;border:1px solid var(--line);margin-top:8px"></div>

    <label style="display:flex;align-items:center;gap:8px;margin-top:14px">
      <input type="checkbox" id="ca-calls" checked>
      <span>통화도 같이 막습니다 — <b>채팅만 막으면 음성·영상 통화로 그대로 새 나갑니다.</b></span>
    </label>

    <div class="acts">
      <button id="ca-no">그만두기</button>
      <button id="ca-go" class="go">걸기</button>
    </div>`,

  (el, shut) => {
    const list = $('#ca-list', el);
    const q = $('#ca-q', el);
    const go = $('#ca-go', el);

    paint();

    q.oninput = paint;
    $('#ca-no', el).onclick = shut;

    go.onclick = async () => {
      const teachers = Array.from(pick);
      if (teachers.length === 0) { toast('한 명도 안 고르시면 학생이 선생님에게도 말을 못 겁니다.', true); return; }

      const calls = $('#ca-calls', el).checked;
      shut();

      run(await api('/api/advanced/chat/apply', { teachers, blockCalls: calls }), draw);
    };

    function paint() {
      const want = q.value.trim();
      const rows = all.filter(p => !want || p.name.includes(want) || p.upn.includes(want));

      list.innerHTML = rows.slice(0, 400).map(p => `
        <label style="display:flex;align-items:center;gap:10px;padding:6px 10px;border-bottom:1px solid var(--line)">
          <input type="checkbox" data-upn="${esc(p.upn)}" ${pick.has(p.upn) ? 'checked' : ''}>
          <span class="grow" style="flex:1">${esc(p.name) || esc(p.upn)}
            <span class="sub">${esc(p.upn)}</span></span>
          <span class="pill ${p.role === '교사' ? 'use' : p.role === '학생' ? 'new' : 'sys'}">${esc(p.role)}</span>
        </label>`).join('')
        + (rows.length > 400 ? `<div class="sub" style="padding:8px 10px">앞의 400명만 보여 드립니다. 위에서 찾아 주세요.</div>` : '');

      $$('#ca-list input[type=checkbox]').forEach(b => b.onchange = () => {
        if (b.checked) pick.add(b.dataset.upn); else pick.delete(b.dataset.upn);
        say();
      });

      say();
    }

    // 고른 사람 중에 학생이 있으면 그 자리에서 말한다. 걸고 나서 알면 늦다.
    function say() {
      const students = all.filter(p => pick.has(p.upn) && p.role === '학생');

      $('#ca-warn', el).innerHTML = students.length
        ? `<div class="card bad" style="margin-top:10px">
             <b>학생으로 보이는 사람이 ${students.length}명 들어 있습니다.</b>
             <div class="sub">${students.slice(0, 12).map(p => esc(p.name || p.upn)).join(' · ')}${students.length > 12 ? ' …' : ''}</div>
             <div class="sub">이대로 걸면 이 사람들이 전교생에게 말을 걸 수 있습니다.</div>
           </div>`
        : '';

      go.textContent = `${pick.size}명으로 걸기`;
    }
  });
}

/**
 * 되돌리기 — 처음 읽어 둔 값이 <b>기본값</b>이 되고, 손으로 고칠 수 있다.
 *
 * 값을 보여 주기만 하고 그대로 밀어 넣지 않는 까닭이 있다. 적어 둔 '처음 값' 은
 * <b>Teavel 이 처음 봤을 때</b>의 값이지 그 학교가 태초에 쓰던 값이 아니다.
 * 관리자가 이미 손으로 걸어 둔 뒤에 Teavel 을 처음 붙였다면, 적힌 처음 값이 곧
 * '걸린 상태' 다 — 그대로 되돌리면 아무것도 안 바뀐다. 실기에서 바로 그랬다(2026-09-08).
 *
 * 그때 단추만 있으면 관리자는 눌러 놓고 왜 그대로인지 모른다. 그래서 <b>같으면 같다고
 * 말하고</b>, 무엇으로 맞출지를 여기서 고르게 한다.
 */
function openChatRevert(before, now) {
  const b = before || { allowUserChat: false, globalRole: '', roleBased: false, privateCalling: true };

  const same = now && before
    && b.allowUserChat === now.allowUserChat
    && b.roleBased === now.roleBased
    && b.privateCalling === now.privateCalling
    && (b.globalRole || '') === (now.globalRole || '');

  const roles = ['Restricted', 'Limited', 'Full'];

  veil(`
    <h3>학생 채팅 통제 되돌리기</h3>
    <p>아래 값으로 맞춥니다. <b>Teavel 이 처음 읽었을 때의 값</b>이 미리 채워져 있습니다.</p>

    ${same ? `<div class="card warn">
      <b>이 값이 지금 값과 똑같습니다 — 이대로는 아무것도 바뀌지 않습니다.</b>
      <div class="sub">Teavel 이 이 학교를 처음 봤을 때 <b>이미 감독 채팅이 걸려 있었습니다.</b>
      그래서 '처음 값' 이 곧 걸린 상태입니다.
      정말 푸시려면 아래에서 <b>감독을 끔</b>으로 바꿔 주세요.</div>
    </div>` : ''}

    ${before ? '' : `<div class="card warn">
      <b>처음 값이 적혀 있지 않습니다.</b>
      <div class="sub">아래는 문서의 기본 되돌리기 값이라 이 학교가 쓰던 값과 다를 수 있습니다.
      <b>원래 채팅이 열려 있던 학교라면 이대로 하면 통째로 닫힙니다.</b> 잘 모르시겠으면 그만두세요.</div>
    </div>`}

    <label class="lbl">감독(역할에 따른 채팅)</label>
    <select id="cr-based" style="width:100%">
      <option value="1" ${b.roleBased ? 'selected' : ''}>켬 — 역할대로 걸립니다</option>
      <option value="0" ${b.roleBased ? '' : 'selected'}>끔 — 누구나 서로 말을 걸 수 있게 됩니다</option>
    </select>

    <label class="lbl" style="margin-top:14px">채팅</label>
    <select id="cr-chat" style="width:100%">
      <option value="1" ${b.allowUserChat ? 'selected' : ''}>켬</option>
      <option value="0" ${b.allowUserChat ? '' : 'selected'}>끔 — 아이가 선생님에게 물어볼 길도 닫힙니다</option>
    </select>

    <label class="lbl" style="margin-top:14px">그 밖의 모두에게 주는 역할</label>
    <select id="cr-role" style="width:100%">
      <option value="">건드리지 않음</option>
      ${roles.map(r => `<option value="${r}" ${r === (b.globalRole || '') ? 'selected' : ''}>${r}</option>`).join('')}
    </select>

    <label class="lbl" style="margin-top:14px">개인 통화</label>
    <select id="cr-call" style="width:100%">
      <option value="1" ${b.privateCalling ? 'selected' : ''}>열림</option>
      <option value="0" ${b.privateCalling ? '' : 'selected'}>막힘</option>
    </select>

    <div class="card" style="margin-top:14px">
      <b>교사 정책은 지우지 않습니다.</b>
      <div class="sub">감독을 끄면 효력이 없어지고, 다시 켜실 때 그대로 쓰입니다.
      교사에게 준 정책도 그대로 둡니다.</div>
    </div>

    <div class="acts">
      <button id="cr-no">그만두기</button>
      <button id="cr-go" class="go">이 값으로 맞추기</button>
    </div>`,

  (el, shut) => {
    $('#cr-no', el).onclick = shut;

    $('#cr-go', el).onclick = async () => {
      const body = {
        roleBased: $('#cr-based', el).value === '1',
        allowUserChat: $('#cr-chat', el).value === '1',
        globalRole: $('#cr-role', el).value,
        privateCalling: $('#cr-call', el).value === '1',
      };
      shut();
      run(await api('/api/advanced/chat/revert', body), draw);
    };
  });
}

// ── 나가기 ──────────────────────────────────────────────────────────────

$('#refresh').onclick = async () => run(await api('/api/refresh', {}), draw);

$('#quit').onclick = async () => {
  const yes = await ask({
    title: '끝내기',
    confirm: '끝내기',
    body: '<p>관리 화면을 닫습니다. 지금까지 하신 것은 이미 학교 M365 에 반영돼 있습니다.</p>',
  });
  if (!yes) return;

  await api('/api/quit', {});
  document.body.innerHTML = '<div style="padding:80px;text-align:center">' +
    '<h1>끝났습니다</h1><p>이 창은 닫으셔도 됩니다.</p></div>';
};

window.addEventListener('hashchange', draw);
draw();
