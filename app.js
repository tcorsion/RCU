/* ============================================================
   Chauffage Urbain — appli terrain (PWA hors-ligne)
   ============================================================ */
'use strict';

/* ---------- petits utilitaires ---------- */
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const view = $('#view');

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._h);
  toast._h = setTimeout(() => t.classList.add('hidden'), ms);
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) +
         ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function netStatus() {
  const el = $('#net-status');
  const update = () => {
    if (navigator.onLine) { el.textContent = '● en ligne'; el.classList.remove('off'); }
    else { el.textContent = '▲ hors-ligne — tout reste dispo'; el.classList.add('off'); }
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

/* ---------- thème sombre / clair ---------- */
function applyTheme(dark) {
  document.documentElement.classList.toggle('dark', dark);
  localStorage.setItem('cu_dark', dark ? '1' : '0');
  const b = $('#btn-theme');
  if (b) b.textContent = dark ? '☀️' : '🌙';
}
function initTheme() {
  const saved = localStorage.getItem('cu_dark');
  const dark = saved === null
    ? !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
    : saved === '1';
  applyTheme(dark);
}

/* ---------- stockage IndexedDB (inspections, projets, avancements, photos) ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      if (DB.db) return res(DB.db);
      const rq = indexedDB.open('chauffage-urbain', 4);
      rq.onupgradeneeded = () => {
        const db = rq.result;
        for (const s of ['inspections', 'projets', 'avancements', 'marquages', 'calculs-eau']) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
        }
      };
      rq.onsuccess = () => { DB.db = rq.result; res(DB.db); };
      rq.onerror = () => rej(rq.error);
    });
  },
  async put(store, obj) {
    const db = await DB.open();
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(obj);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  },
  async get(store, id) {
    const db = await DB.open();
    return new Promise((res, rej) => {
      const rq = db.transaction(store).objectStore(store).get(id);
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
  },
  async all(store) {
    const db = await DB.open();
    return new Promise((res, rej) => {
      const rq = db.transaction(store).objectStore(store).getAll();
      rq.onsuccess = () => res((rq.result || []).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')));
      rq.onerror = () => rej(rq.error);
    });
  },
  async del(store, id) {
    const db = await DB.open();
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }
};

/* ---------- chargement des données ---------- */
/* Décodage UTF-8 forcé : certains hébergeurs servent les .json sans charset */
async function fetchJsonUtf8(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  return JSON.parse(new TextDecoder('utf-8').decode(buf));
}
async function loadData() {
  if (loadData._p) return loadData._p;
  loadData._p = Promise.all([
    fetchJsonUtf8('data/docs.json'),
    fetchJsonUtf8('data/fiches.json'),
    fetchJsonUtf8('data/checklists.json'),
    fetchJsonUtf8('data/forms.json'),
  ]).then(([docs, fiches, checklists, forms]) => ({ docs, fiches, checklists, forms }));
  return loadData._p;
}

/* ---------- état de l'app ---------- */
const App = {
  data: null,
  draft: null, // inspection en cours de remplissage
};

/* ============================================================
   VUES
   ============================================================ */

const Routes = {};

/* ---------- Accueil ---------- */
Routes.accueil = async function () {
  const data = await loadData();
  const insp = await DB.all('inspections');
  const projets = await DB.all('projets');
  const marquages = await DB.all('marquages');
  const last = insp.slice(0, 3);

  // ---- données du tableau de bord ----
  let ncTotal = 0;
  for (const r of insp) ncTotal += computeStats(r).nc;
  // avancement moyen des projets (champ "etapes" de la fiche projet)
  const pcts = projets.map(p => etapesPctOf(data.forms.projet, p.values)).filter(x => x != null);
  const avProjet = pcts.length ? Math.round(pcts.reduce((s, x) => s + x, 0) / pcts.length) : null;
  const today = new Date().toISOString().slice(0, 10);
  // échéances dépassées : sous-étapes de chantier dont la fin prévue (df) est passée et pas à 100 %
  const depassees = [];
  {
    const fEt = (data.forms.projet.fields || []).find(x => x.type === 'etapes');
    if (fEt && fEt.groupes) {
      for (const p of projets) {
        const arr = Array.isArray(p.values && p.values.etapes) ? p.values.etapes : [];
        let idx = 0;
        for (const g of fEt.groupes) {
          idx++; // ligne de phase
          for (const n of (g.etapes || [])) {
            const i = idx++;
            const s = arr[i] || {};
            if (g.pct && s.df && s.df < today && (s.pct == null || s.pct < 100)) {
              depassees.push({ pid: p.id, projet: p.values?.nom || p.title || 'Projet', etape: g.n + ' — ' + n, df: s.df, pct: s.pct });
            }
          }
        }
      }
    }
  }
  const mes = projets
    .filter(p => p.values?.dateMES && p.values.dateMES >= today)
    .sort((a, b) => (a.values.dateMES || '').localeCompare(b.values.dateMES || ''))
    .slice(0, 3);

  const descs = {
    accueil: "Vue d'ensemble de l'application",
    projets: `${projets.length} fiche(s) projet — infos + étapes d'avancement du chantier`,
    marquages: `${marquages.length} CR de marquage-piquetage enregistré(s)`,
    connaissances: `${data.docs.length} documents + ${data.fiches.length} fiches de synthèse, hors-ligne`,
    inspection: `Check-list de sous-station à remplir sur le terrain + ${insp.length} rapport(s) d'inspection enregistré(s)`,
    utilitaires: `Petits outils : 💧 volume d'eau (m³) — ${(await DB.all('calculs-eau')).length} calcul(s), 🛢️ tube pré-isolé…`,
  };

  view.innerHTML = `
    <h2 class="page-title">Bienvenue</h2>
    <p class="page-sub">Ta base de connaissances chauffage urbain et tes outils de terrain, même sans réseau.</p>

    <input id="global-search" class="search" type="search" placeholder="🔍 Rechercher partout : documents, fiches, projets, marquages, inspections…">
    <div id="global-results"></div>

    <div class="card dash">
      <h3>📊 Tableau de bord</h3>
      <div class="dash-grid">
        <div class="stat"><span class="n">${insp.length}</span><span class="l">inspection(s)</span></div>
        <div class="stat"><span class="n" style="color:var(--ko)">${ncTotal}</span><span class="l">non-conformité(s)</span></div>
        <div class="stat"><span class="n">${projets.length}</span><span class="l">projet(s)</span></div>
        <div class="stat"><span class="n">${marquages.length}</span><span class="l">marquage(s)</span></div>
        <div class="stat"><span class="n">${avProjet !== null ? avProjet + ' %' : '—'}</span><span class="l">avancement moyen des projets</span></div>
      </div>
      ${mes.length ? `<p class="small" style="margin:6px 0 0">🚀 Prochaines mises en service : ${mes.map(p => `<a href="#/projets/voir/${encodeURIComponent(p.id)}">${esc(p.values.nom || 'Projet')}</a> — ${esc(p.values.dateMES)}`).join(' · ')}</p>` : ''}
    </div>

    ${depassees.length ? `<div class="card" style="margin-top:18px;border-left:4px solid var(--ko)">
      <h3>⚠️ Échéances dépassées (${depassees.length})</h3>
      <ul style="margin:6px 0 0;padding-left:18px">
        ${depassees.map(d => `<li><a href="#/projets/voir/${encodeURIComponent(d.pid)}">${esc(d.projet)}</a> — ${esc(d.etape)} : fin prévue le <strong style="color:var(--ko)">${esc(d.df)}</strong> (${d.pct != null ? d.pct + ' %' : 'avancement non renseigné'})</li>`).join('')}
      </ul>
    </div>` : ''}

    <div class="tiles">
      ${TABS.filter(t => t.route !== 'accueil').map(t => `
      <a class="tile${t.cta ? ' cta' : ''}" href="#/${t.route}">
        <span class="ico">${t.ico}</span><span class="t">${esc(t.label)}</span>
        <span class="d">${esc(descs[t.route] || '')}</span>
      </a>`).join('')}
    </div>

    <div class="card" style="margin-top:18px">
      <h3>💾 Sauvegarde & partage de fichier</h3>
      <p class="muted small">Tes données restent sur cet appareil. Pour passer tes données d'un appareil à l'autre (téléphone ↔ ordinateur), exporte un fichier JSON ici, envoie-le (AirDrop, WhatsApp, e-mail, clé USB…) et importe-le sur l'autre appareil. L'import <strong>fusionne</strong> : les enregistrements plus récents gagnent, rien n'est écrasé.</p>
      <div class="btn-row">
        <button class="btn secondary" id="btn-export-all-data">⬇ Exporter mes données (JSON)</button>
        <button class="btn" id="btn-import-data">⬆ Importer un fichier…</button>
      </div>
      <p class="muted small" style="margin-top:8px">📁 Pour ne transférer <strong>que les projets</strong> : onglet Projets → « ⬇ Exporter mes projets » / « ⬆ Importer des projets… ».<br>
      🍎 <em>iPhone/iPad : ouvre cette page dans un onglet <strong>normal</strong> (pas navigation privée) puis « Ajouter à l'écran d'accueil » — Safari efface tout à la fermeture d'un onglet privé.</em></p>
      <input type="file" id="file-import" accept="application/json,.json" style="display:none">
    </div>

    ${last.length ? `
    <h3 style="margin:18px 0 10px">Dernières inspections</h3>
    <div class="list">
      ${last.map(renderInspItem).join('')}
    </div>` : ''}
  `;

  $('#btn-export-all-data', view).onclick = exportAllData;
  $('#btn-import-data', view).onclick = () => $('#file-import', view).click();
  $('#file-import', view).onchange = (e) => { if (e.target.files[0]) importAllFromFile(e.target.files[0]); e.target.value = ''; };

  // recherche globale
  const gs = $('#global-search', view);
  const gr = $('#global-results', view);
  if (gs && gr) gs.addEventListener('input', () => renderGlobalSearch(gs.value.trim().toLowerCase(), gr, { insp, projets, marquages, data }));

};

function renderInspItem(r) {
  const stats = computeStats(r);
  return `
  <a class="list-item" href="rapport.html?id=${encodeURIComponent(r.id)}">
    <span class="doc-ico">🦺</span>
    <span class="grow">
      <span class="title">${esc(r.header?.site || 'Site non renseigné')} — SST ${esc(r.header?.sst || '?')}</span><br>
      <span class="meta">${esc(r.header?.technicien || '')} · ${fmtDate(r.header?.date || r.createdAt)} · ${esc(r.checklistTitle || '')}${r.header?.projetNom ? ' · 📁 ' + esc(r.header.projetNom) : ''}</span>
    </span>
    ${stats.nc > 0 ? `<span class="badge ko">${stats.nc} NC</span>` : `<span class="badge ok">${stats.c} C</span>`}
  </a>`;
}

function computeStats(r) {
  let c = 0, nc = 0, na = 0, todo = 0;
  for (const cat of r.checklist?.categories || []) {
    for (const p of cat.points || []) {
      const a = r.answers?.[p.id];
      if (!a || !a.status) todo++;
      else if (a.status === 'C') c++;
      else if (a.status === 'NC') nc++;
      else na++;
    }
  }
  return { c, nc, na, todo, total: (r.checklist?.categories || []).reduce((n, cat) => n + (cat.points || []).length, 0) };
}

/* ---------- recherche globale (accueil) ---------- */
function renderGlobalSearch(q, container, ctx) {
  if (!q) { container.innerHTML = ''; return; }
  const { insp, projets, marquages, data } = ctx;
  const docs = data.docs.filter(d => (d.title + ' ' + (d.desc || '') + ' ' + (d.tags || '')).toLowerCase().includes(q));
  const fiches = data.fiches.filter(f => (f.title + ' ' + f.tags + ' ' + f.body.replace(/<[^>]+>/g, ' ')).toLowerCase().includes(q));
  const pr = projets.filter(p => (p.title || '').toLowerCase().includes(q) || JSON.stringify(p.values || {}).toLowerCase().includes(q));
  const ins = insp.filter(r => (r.header?.site || '').toLowerCase().includes(q) || (r.header?.projetNom || '').toLowerCase().includes(q) || JSON.stringify(r.answers || {}).toLowerCase().includes(q));
  const mq = (marquages || []).filter(m => (m.title || '').toLowerCase().includes(q) || JSON.stringify(m.values || {}).toLowerCase().includes(q));
  const sect = (label, items) => items.length ? `<h4 class="gs-sect">${label} (${items.length})</h4><div class="list" style="margin-bottom:14px">${items.join('')}</div>` : '';
  container.innerHTML =
    sect('📄 Documents', docs.map(d => `<a class="list-item" href="docs/${encodeURIComponent(d.file)}" target="_blank" rel="noopener"><span class="doc-ico">${d.icon || '📄'}</span><span class="grow"><span class="title">${esc(d.title)}</span><br><span class="meta">${esc(d.tags || '')}</span></span><span class="badge na">PDF</span></a>`)) +
    sect('📝 Fiches de synthèse', fiches.map(f => `<a class="list-item" href="#/fiche/${encodeURIComponent(f.id)}"><span class="doc-ico">📝</span><span class="grow"><span class="title">${esc(f.title)}</span><br><span class="meta">${esc(f.tags || '')}</span></span></a>`)) +
    sect('📁 Projets', pr.map(p => `<a class="list-item" href="#/projets/voir/${encodeURIComponent(p.id)}"><span class="doc-ico">📁</span><span class="grow"><span class="title">${esc(p.values?.nom || p.title || p.id)}</span><br><span class="meta">${[p.values?.ville, p.values?.etat].filter(Boolean).map(esc).join(' · ')}</span></span></a>`)) +
    sect('🦺 Inspections', ins.map(r => renderInspItem(r))) +
    sect('📍 Marquages', mq.map(m => `<a class="list-item" href="#/marquages/voir/${encodeURIComponent(m.id)}"><span class="doc-ico">📍</span><span class="grow"><span class="title">${esc(m.title || 'CR marquage')}</span><br><span class="meta">${esc(m.values?.lieu || '').split('\n')[0]}</span></span></a>`));
  if (!docs.length && !fiches.length && !pr.length && !ins.length && !mq.length) {
    container.innerHTML = `<div class="empty"><span class="ico">🔍</span>Aucun résultat pour « ${esc(q)} ».</div>`;
  }
}

/* ---------- Connaissances (docs + fiches) ---------- */
Routes.connaissances = async function () {
  const data = await loadData();
  const state = { tab: (location.hash.split('?')[1] || 'docs') };

  function render() {
    const q = ($('#search')?.value || '').toLowerCase();
    let inner = `
      <h2 class="page-title">Connaissances</h2>
      <p class="page-sub">Documents de référence et fiches de synthèse — disponibles hors-ligne.</p>
      <div class="seg no-print">
        <button data-tab="docs" class="${state.tab === 'docs' ? 'active' : ''}">📄 Documents (${data.docs.length})</button>
        <button data-tab="fiches" class="${state.tab === 'fiches' ? 'active' : ''}">📝 Fiches de synthèse (${data.fiches.length})</button>
      </div>
      <input id="search" class="search" type="search" placeholder="Rechercher…" value="${esc($('#search')?.value || '')}">
    `;
    if (state.tab === 'docs') {
      const docs = data.docs.filter(d => (d.title + ' ' + d.tags + ' ' + (d.desc || '')).toLowerCase().includes(q));
      inner += `<div class="list">` + docs.map(d => `
        <a class="list-item" href="docs/${encodeURIComponent(d.file)}" target="_blank" rel="noopener">
          <span class="doc-ico">${d.icon || '📄'}</span>
          <span class="grow">
            <span class="title">${esc(d.title)}</span><br>
            <span class="meta">${esc(d.desc || '')} ${d.tags ? '· ' + esc(d.tags) : ''}</span>
          </span>
          <span class="badge na">PDF</span>
        </a>`).join('') + `</div>`;
      if (!docs.length) inner += `<div class="empty"><span class="ico">🔍</span>Aucun document ne correspond.</div>`;
    } else {
      const fiches = data.fiches.filter(f => (f.title + ' ' + f.tags + ' ' + f.body).toLowerCase().includes(q));
      inner += `<div class="list">` + fiches.map((f, i) => `
        <a class="list-item" href="#/fiche/${f.id}">
          <span class="doc-ico">📝</span>
          <span class="grow">
            <span class="title">${esc(f.title)}</span><br>
            <span class="meta">${esc(f.tags)}</span>
          </span>
        </a>`).join('') + `</div>`;
      if (!fiches.length) inner += `<div class="empty"><span class="ico">🔍</span>Aucune fiche ne correspond.</div>`;
    }
    view.innerHTML = inner;
    $$('.seg button', view).forEach(b => b.onclick = () => { state.tab = b.dataset.tab; render(); });
    $('#search', view).addEventListener('input', render);
    $('#search', view).focus();
  }
  render();
};

/* ---------- Fiche individuelle ---------- */
Routes.fiche = async function (id) {
  const data = await loadData();
  const f = data.fiches.find(x => x.id === id);
  if (!f) { view.innerHTML = `<div class="empty">Fiche introuvable. <a href="#/connaissances">Retour</a></div>`; return; }
  view.innerHTML = `
    <p class="no-print"><a href="#/connaissances">← Connaissances</a></p>
    <div class="card fiche">
      <h3>${esc(f.title)}</h3>
      <p class="muted small">${esc(f.tags)}</p>
      ${f.body}
    </div>
  `;
};

/* ---------- Inspection : liste des formulaires ---------- */
Routes.inspection = async function () {
  const insp = await DB.all('inspections');
  view.innerHTML = `
    <h2 class="page-title">🦺 Inspection SST</h2>
    <p class="page-sub">Que veux-tu faire ?</p>
    <div class="tiles">
      <a class="tile cta" href="#/inspection/nouveau">
        <span class="ico">➕</span><span class="t">Nouvelle inspection</span>
        <span class="d">Remplir un formulaire sur le terrain (saisie locale, même hors-ligne)</span>
      </a>
      <a class="tile" href="#/inspection/rapports">
        <span class="ico">📋</span><span class="t">Consulter les rapports</span>
        <span class="d">${insp.length} inspection(s) enregistrée(s) — voir / exporter les PV</span>
      </a>
      ${App.draft ? `
      <a class="tile" href="#/inspection/remplir">
        <span class="ico">✏️</span><span class="t">Reprendre le brouillon</span>
        <span class="d">${esc(App.draft.checklistTitle || 'Inspection en cours')}</span>
      </a>` : ''}
    </div>
  `;
};

/* ---------- Inspection : liste des rapports enregistrés ---------- */
Routes['inspection/rapports'] = async function () {
  const insp = await DB.all('inspections');
  view.innerHTML = `
    <p class="no-print"><a href="#/inspection">← Retour à Inspection SST</a></p>
    <h2 class="page-title">📋 Rapports d'inspection</h2>
    <p class="page-sub">Historique enregistré sur cet appareil.</p>
    ${insp.length ? `<div class="list">${insp.map(renderInspItem).join('')}</div>`
      : `<div class="empty"><span class="ico">🦺</span>Aucune inspection enregistrée.<br><br><a class="btn" href="#/inspection/nouveau">Faire une inspection SST</a></div>`}
  `;
};

/* ---------- Inspection : nouveau / reprise de brouillon ---------- */
Routes['inspection/nouveau'] = async function (clId) {
  const data = await loadData();
  if (!clId) {
    view.innerHTML = `
      <p class="no-print"><a href="#/inspection">← Retour à Inspection SST</a></p>
      <h2 class="page-title">➕ Nouvelle inspection</h2>
      <p class="page-sub">Choisis le formulaire à remplir sur le terrain.</p>
      <div class="list">
        ${data.checklists.map(cl => `
          <a class="list-item" href="#/inspection/nouveau/${cl.id}">
            <span class="doc-ico">🦺</span>
            <span class="grow">
              <span class="title">${esc(cl.title)}</span><br>
              <span class="meta">${esc(cl.desc || '')} · ${(cl.categories || []).reduce((n, c) => n + (c.points || []).length, 0)} points de contrôle</span>
            </span>
            <span class="badge warn">Nouveau</span>
          </a>`).join('')}
      </div>
    `;
    return;
  }
  const cl = data.checklists.find(c => c.id === clId);
  if (!cl) { view.innerHTML = `<div class="empty">Formulaire introuvable. <a href="#/inspection">Retour</a></div>`; return; }
  App.draft = {
    id: 'insp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
    checklistId: cl.id,
    checklistTitle: cl.title,
    checklist: cl,
    header: { site: '', sst: '', date: new Date().toISOString().slice(0, 16), technicien: localStorage.getItem('cu_technicien') || '', type: 'BT' },
    answers: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  location.hash = '#/inspection/remplir';
};

/* ---------- Inspection : remplissage ---------- */
Routes['inspection/remplir'] = async function () {
  const d = App.draft;
  if (!d) { location.hash = '#/inspection'; return; }
  const cl = d.checklist;
  const projets = await DB.all('projets');

  const total = cl.categories.reduce((n, c) => n + c.points.length, 0);
  const done = () => Object.values(d.answers).filter(a => a && a.status).length;
  // types réellement couverts par ce formulaire
  const typesCouverts = new Set();
  cl.categories.forEach(c => c.points.forEach(p => (p.types || ['ALL']).forEach(t => typesCouverts.add(t))));
  if (typesCouverts.has('ALL')) { typesCouverts.add('HT'); typesCouverts.add('BT'); typesCouverts.add('FROID'); }
  const opts = [];
  if (typesCouverts.has('BT')) opts.push('<option value="BT" ' + (d.header.type === 'BT' ? 'selected' : '') + '>BT — température &lt; 110 °C</option>');
  if (typesCouverts.has('HT')) opts.push('<option value="HT" ' + (d.header.type === 'HT' ? 'selected' : '') + '>HT — température ≥ 110 °C</option>');
  if (typesCouverts.has('FROID')) opts.push('<option value="FROID" ' + (d.header.type === 'FROID' ? 'selected' : '') + '>FROID — réseau de froid urbain</option>');
  if (!typesCouverts.has(d.header.type)) d.header.type = opts.length ? (opts[0].match(/value="(\w+)"/) || [])[1] : 'BT';

  function render() {
    const stats = computeStats(d);
    const answered = done();
    view.innerHTML = `
      <h2 class="page-title">${esc(cl.title)}</h2>
      <p class="page-sub">${esc(cl.desc || '')}</p>

      <div class="card">
        <h3>En-tête de l'inspection</h3>
        <div class="grid2">
          <div class="field"><label>Site / Installation</label>
            <input type="text" id="f-site" value="${esc(d.header.site)}" placeholder="Ex. Résidence Les Tilleuls, Lyon 3e"></div>
          <div class="field"><label>Repère sous-station</label>
            <input type="text" id="f-sst" value="${esc(d.header.sst)}" placeholder="Ex. SST Bat B — local chaufferie RDC"></div>
          <div class="field"><label>Date</label>
            <input type="datetime-local" id="f-date" value="${esc(d.header.date)}"></div>
          <div class="field"><label>Vérificateur</label>
            <input type="text" id="f-tech" value="${esc(d.header.technicien)}" placeholder="Nom et prénom"></div>
          <div class="field"><label>Type de sous-station</label>
            <select id="f-type">${opts.join('')}</select></div>
          <div class="field"><label>Projet lié (facultatif)</label>
            <select id="f-projet"><option value="">— aucun projet —</option>${projets.map(p => `<option value="${esc(p.id)}" ${d.header.projetId === p.id ? 'selected' : ''}>${esc(p.values?.nom || p.id)}</option>`).join('')}</select></div>
        </div>
      </div>

      <div class="progress">
        Progression : ${answered}/${total} points renseignés
        ${stats.nc ? ` · <span class="badge ko">${stats.nc} NC</span>` : ''}
        ${stats.todo ? ` · <span class="badge na">${stats.todo} à faire</span>` : ' · <span class="badge ok">terminé</span>'}
        <div class="bar"><div style="width:${total ? (answered / total * 100) : 0}%"></div></div>
      </div>

      ${cl.categories.map((cat, ci) => `
        <div class="cat-header"><span>${esc(cat.name)}</span><span class="count">${cat.points.filter(p => d.answers[p.id]?.status).length}/${cat.points.length}</span></div>
        ${cat.points.map(p => renderPoint(d, cat, p)).join('')}
      `).join('')}

      <div class="card">
        <h3>Finaliser</h3>
        <p class="muted small">L'inspection est enregistrée sur cet appareil. Tu pourras ensuite ouvrir le PV, l'imprimer (PDF) ou l'exporter.</p>
        <div class="btn-row">
          <button class="btn" id="btn-save">💾 Enregistrer l'inspection</button>
          <button class="btn secondary" id="btn-pv">📄 Voir le PV</button>
        </div>
      </div>
    `;

    // en-tête
    $('#f-site').oninput = e => d.header.site = e.target.value;
    $('#f-sst').oninput = e => d.header.sst = e.target.value;
    $('#f-date').oninput = e => d.header.date = e.target.value;
    $('#f-tech').oninput = e => { d.header.technicien = e.target.value; localStorage.setItem('cu_technicien', e.target.value); };
    $('#f-type').onchange = e => d.header.type = e.target.value;
    const fp = $('#f-projet');
    if (fp) fp.onchange = e => {
      d.header.projetId = e.target.value || null;
      const p = projets.find(x => x.id === e.target.value);
      d.header.projetNom = p ? (p.values?.nom || '') : '';
    };

    // points de contrôle
    $$('.ctrl', view).forEach(el => {
      const pid = el.dataset.pid;
      const a = d.answers[pid] || (d.answers[pid] = { status: null, obs: '', photos: [] });
      $$('.rep', el).forEach(b => b.onclick = () => {
        a.status = b.dataset.v;
        d.updatedAt = new Date().toISOString();
        render();
      });
      const obs = $('.obs', el);
      if (obs) { obs.value = a.obs || ''; obs.oninput = e => a.obs = e.target.value; }
      const file = $('.file', el);
      if (file) file.onchange = () => {
        const f = file.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement('canvas');
            const max = 1280;
            const scale = Math.min(1, max / Math.max(img.width, img.height));
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            a.photos.push(canvas.toDataURL('image/jpeg', 0.82));
            d.updatedAt = new Date().toISOString();
            render();
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(f);
      };
      $$('.photo .del', el).forEach((b, i) => b.onclick = () => { a.photos.splice(i, 1); render(); });
    });

    $('#btn-save').onclick = async () => {
      d.updatedAt = new Date().toISOString();
      await DB.put('inspections', d);
      App.draft = null;
      toast('✅ Inspection enregistrée');
      location.hash = '#/inspection/rapports';
    };
    $('#btn-pv').onclick = async () => {
      d.updatedAt = new Date().toISOString();
      await DB.put('inspections', d);
      window.open('rapport.html?id=' + encodeURIComponent(d.id), '_blank');
    };
  }

  function renderPoint(d, cat, p) {
    const a = d.answers[p.id] || {};
    const applies = !p.types || p.types.includes(d.header.type) || p.types.includes('ALL');
    if (!applies) return '';
    return `
      <div class="ctrl" data-pid="${esc(p.id)}">
        <div class="q">${esc(p.label)}</div>
        ${p.reg ? `<div class="reg">📖 ${esc(p.reg)}</div>` : ''}
        <div class="rep-row">
          <button class="rep c ${a.status === 'C' ? 'sel-c' : ''}" data-v="C">✔ Conforme</button>
          <button class="rep nc ${a.status === 'NC' ? 'sel-nc' : ''}" data-v="NC">✘ Non conforme</button>
          <button class="rep na ${a.status === 'NA' ? 'sel-na' : ''}" data-v="NA">— N/A</button>
        </div>
        <textarea class="obs" placeholder="Observation…">${esc(a.obs || '')}</textarea>
        <div class="photos">
          ${(a.photos || []).map((ph, i) => `<div class="photo"><img src="${ph}" alt="photo ${i + 1}"><button class="del" title="Supprimer">✕</button></div>`).join('')}
          <label class="add-photo" title="Ajouter une photo">＋<input class="file" type="file" accept="image/*" capture="environment" style="display:none"></label>
        </div>
      </div>`;
  }

  render();
};

/* ============================================================
   FORMULAIRES GÉNÉRIQUES — Fiches projet & Points d'avancement
   ============================================================ */

/* rendu d'un sous-champ de bloc "contacts" (input simple ou pad de signature) */
function subfieldHtml(sf, c) {
  if (sf.type === 'signature') {
    return `<div class="field" style="grid-column:1/-1"><label>${esc(sf.label)}</label>` +
      `<canvas class="sig-pad" data-k="${esc(sf.id)}" style="width:100%;max-width:340px;height:110px;border:1px solid var(--line);border-radius:8px;background:#fff;touch-action:none;cursor:crosshair"></canvas>` +
      `<input type="hidden" class="c-in" data-k="${esc(sf.id)}" value="${esc(c?.[sf.id] ?? '')}">` +
      `<button type="button" class="btn ghost sig-clear" style="padding:4px 10px;margin-top:4px">✕ Effacer la signature</button></div>`;
  }
  return `<div class="field"><label>${esc(sf.label)}</label><input type="${esc(sf.type || 'text')}" class="c-in" data-k="${esc(sf.id)}" value="${esc(c?.[sf.id] ?? '')}" placeholder="${esc(sf.placeholder || sf.label)}"></div>`;
}

/* pad de signature tactile (souris + doigt), stocké en dataURL dans l'input caché */
function initSigPad(canvas) {
  const hidden = canvas.parentElement.querySelector('input.c-in[data-k="' + canvas.dataset.k + '"]');
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 10) return;
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  ctx.scale(dpr, dpr);
  ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.strokeStyle = '#1c1917';
  if (hidden && hidden.value) {
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, rect.width, rect.height);
    img.src = hidden.value;
  }
  let drawing = false;
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointerdown', (e) => {
    drawing = true;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); e.preventDefault();
  });
  const stop = () => { if (drawing && hidden) hidden.value = canvas.toDataURL('image/png'); drawing = false; };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  const clearBtn = canvas.parentElement.querySelector('.sig-clear');
  if (clearBtn) clearBtn.onclick = () => {
    ctx.clearRect(0, 0, rect.width, rect.height);
    if (hidden) hidden.value = '';
  };
}

function fieldHtml(f, val, projets) {
  const v = val ?? '';
  const req = f.required ? 'required' : '';
  const lab = esc(f.label) + (f.required ? ' *' : '');
  switch (f.type) {
    case 'textarea':
      return `<div class="field"><label>${lab}</label><textarea id="fld-${esc(f.id)}" ${req} placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea></div>`;
    case 'select': {
      const opts = (f.options || []).map(o => `<option value="${esc(o)}" ${String(v) === o ? 'selected' : ''}>${esc(o)}</option>`).join('');
      return `<div class="field"><label>${lab}</label><select id="fld-${esc(f.id)}" ${req}><option value="">—</option>${opts}</select></div>`;
    }
    case 'select-projets': {
      const opts = (projets || []).map(p => `<option value="${esc(p.id)}" ${String(v) === p.id ? 'selected' : ''}>${esc(p.values?.nom || p.id)}</option>`).join('');
      return `<div class="field"><label>${lab}</label><select id="fld-${esc(f.id)}"><option value="">— choisir un projet enregistré —</option>${opts}</select></div>`;
    }
    case 'heading':
      return `<div style="grid-column:1/-1"><h3 class="sec-title">${lab}</h3></div>`;
    case 'contacts': {
      const list = Array.isArray(v) ? v : [];
      const blocHtml = (c) => `
        <div class="c-bloc" style="border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:8px;background:#fff">
          <div class="grid2">
            ${(f.subfields || []).map(sf => subfieldHtml(sf, c)).join('')}
          </div>
          <button type="button" class="btn ghost c-del" style="padding:6px 12px">${esc(f.delLabel || '✕ Retirer')}</button>
        </div>`;
      return `<div class="field" style="grid-column:1/-1"><label>${lab}</label>
        <div id="fld-${esc(f.id)}">${list.map(blocHtml).join('')}</div>
        <button type="button" class="btn secondary c-add">${esc(f.addLabel || '➕ Ajouter')}</button>
      </div>`;
    }
    case 'postes': {
      const cur = v || {};
      return `<div class="card"><h3>${lab}</h3>` + (f.postes || []).map(p => `
        <div class="field" style="border-top:1px dashed var(--line);padding-top:8px;margin-bottom:8px">
          <label>${esc(p)}</label>
          <div class="grid2">
            <input type="number" min="0" max="100" class="poste-pct" data-p="${esc(p)}" value="${esc(cur[p]?.pct ?? '')}" placeholder="Avancement %">
            <input type="text" class="poste-com" data-p="${esc(p)}" value="${esc(cur[p]?.com || '')}" placeholder="Commentaire…">
          </div>
        </div>`).join('') + `</div>`;
    }
    case 'etapes': {
      if (f.groupes && Array.isArray(v)) v = null; // ancien format plat -> on repart à zéro
      const cur = Array.isArray(v) ? v : [];
      let idx = 0;
      const html = (f.groupes || []).map(g => {
        const gi = idx++;
        const gs = cur[gi] || {};
        const gpct = etapeGroupePct(f, cur, gi);
        let h = `<div class="etape etape-groupe" data-i="${gi}" style="background:var(--orange-light);border-radius:8px;padding:8px 10px;margin:10px 0 4px">
          <label><strong>${esc(g.n)}</strong></label>
          <div class="bar" style="margin-top:6px"><div class="bar-fill bar-g" data-g="${gi}" style="width:${gpct != null ? gpct : 0}%"></div></div>
          <span class="small muted bar-g-label" data-g="${gi}">${etapeGroupeLabel(gpct)}</span>
        </div>`;
        h += (g.etapes || []).map(n => {
          const i = idx++;
          const s = cur[i] || {};
          const chantier = !!g.pct;
          return `<div class="etape etape-item" data-i="${i}" style="padding:6px 10px 6px 26px;border-top:1px dashed var(--line)">
            <label>${esc(n)}</label>
            <div class="grid2">
              ${chantier ? `<input type="date" class="et-d0" data-i="${i}" value="${esc(s.d0 || '')}" title="Prévue du">` : ''}
              ${chantier ? `<input type="date" class="et-df" data-i="${i}" value="${esc(s.df || '')}" title="Prévue au">` : ''}
              <input type="number" min="0" max="100" class="et-pct" data-i="${i}" value="${s.pct != null ? esc(s.pct) : ''}" placeholder="Avancement %">
            </div>
          </div>`;
        }).join('');
        return h;
      }).join('');
      return `<div class="card"><h3>${lab}</h3>${html}</div>`;
    }
    case 'photos': {
      const arr = Array.isArray(v) ? v : [];
      return `<div class="field"><label>${lab}</label>
        <input type="hidden" id="fld-${esc(f.id)}" value="${esc(JSON.stringify(arr))}">
        <div class="photos" id="ph-${esc(f.id)}">
          ${arr.map((ph, i) => `<div class="photo"><img src="${ph}" alt="photo ${i + 1}"><button type="button" class="del" title="Supprimer">✕</button></div>`).join('')}
          <label class="add-photo" title="Ajouter une photo">＋<input class="file" type="file" accept="image/*" capture="environment" style="display:none"></label>
        </div>
      </div>`;
    }
    default:
      return `<div class="field"><label>${lab}</label><input type="${esc(f.type || 'text')}" id="fld-${esc(f.id)}" ${req} value="${esc(v)}" placeholder="${esc(f.placeholder || '')}"></div>`;
  }
}

function readField(f) {
  if (f.type === 'heading') return undefined;
  if (f.type === 'photos') {
    const el = $('#fld-' + f.id);
    try { return JSON.parse(el ? el.value : '[]'); } catch (e) { return []; }
  }
  if (f.type === 'contacts') {
    const box = $('#fld-' + f.id);
    if (!box) return [];
    return $$('.c-bloc', box).map(b => {
      const o = {};
      $$('.c-in', b).forEach(inp => { o[inp.dataset.k] = inp.value; });
      return o;
    }).filter(o => Object.values(o).some(x => String(x).trim() !== ''));
  }
  if (f.type === 'postes') {
    const out = {};
    $$('.poste-pct').forEach(el => {
      const p = el.dataset.p;
      const com = $(`.poste-com[data-p="${CSS.escape(p)}"]`);
      if (el.value !== '' || (com && com.value !== '')) out[p] = { pct: el.value === '' ? null : Number(el.value), com: com ? com.value : '' };
    });
    return out;
  }
  if (f.type === 'etapes') {
    const flat = etapesFlat(f);
    const out = [];
    for (let i = 0; i < flat.length; i++) {
      const se = $('.et-etat[data-i="' + i + '"]');
      const sd = $('.et-date[data-i="' + i + '"]');
      const sp = $('.et-pct[data-i="' + i + '"]');
      const s0 = $('.et-d0[data-i="' + i + '"]');
      const sf = $('.et-df[data-i="' + i + '"]');
      const o = {
        etat: se ? se.value : '',
        date: sd ? sd.value : '',
        pct: sp && sp.value !== '' ? Number(sp.value) : null,
        d0: s0 ? s0.value : '',
        df: sf ? sf.value : '',
      };
      out[i] = (o.etat || o.date || o.pct != null || o.d0 || o.df) ? o : null;
    }
    return out;
  }
  if (f.type === 'photos') {
    const el = $('#fld-' + f.id);
    if (!el) return [];
    try { const a = JSON.parse(el.value || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
  }
  const el = $('#fld-' + f.id);
  if (!el) return '';
  return f.type === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value;
}

function formTitleOf(def, values) {
  if (def.id === 'projet') return values.nom || 'Projet sans nom';
  if (def.id === 'avancement') {
    const p = values.projetLibre || values.projet || '';
    return 'Point du ' + (values.date || '…') + (p ? ' — ' + p : '');
  }
  if (def.id === 'marquage') {
    const d = values.dateHeure ? ' du ' + String(values.dateHeure).replace('T', ' ') : '';
    return (values.lieu ? values.lieu.split('\n')[0] : 'CR marquage-piquetage') + d;
  }
  return values[def.listTitle] || def.title;
}

function listRouteOf(def) {
  return def.listRoute || (def.id === 'projet' ? 'projets' : 'avancement');
}

/* aplatit un champ "etapes" groupé en liste de lignes { n, isGroup, pct } avec index aplati */
function etapesFlat(f) {
  const out = [];
  (f.groupes || []).forEach(g => {
    out.push({ n: g.n, isGroup: true, pct: !!g.pct });
    (g.etapes || []).forEach(n => out.push({ n: n, isGroup: false, pct: false }));
  });
  return out;
}

/* % d'une phase = somme des % des sous-étapes / nombre total de sous-étapes
   (une sous-étape non renseignée compte 0, donc une seule à 100 % ne remplit pas la barre) */
function etapeGroupePct(f, arr, gi) {
  const flat = etapesFlat(f);
  const subs = [];
  for (let i = gi + 1; i < flat.length && !flat[i].isGroup; i++) subs.push(i);
  if (!subs.length) return null;
  const sum = subs.reduce((s, i) => s + (arr[i] && arr[i].pct != null ? arr[i].pct : 0), 0);
  return Math.round(sum / subs.length);
}

/* % d'avancement global d'un enregistrement "etapes" = somme des % / nombre de sous-étapes */
function etapesPctOf(def, values) {
  const f = (def.fields || []).find(x => x.type === 'etapes');
  if (!f || !f.groupes) return null;
  const leaves = etapesFlat(f).map((r, i) => ({ r, i })).filter(x => !x.r.isGroup);
  if (!leaves.length) return null;
  const arr = Array.isArray(values && values.etapes) ? values.etapes : [];
  const sum = leaves.reduce((s, x) => s + (arr[x.i] && arr[x.i].pct != null ? arr[x.i].pct : 0), 0);
  return Math.round(sum / leaves.length);
}

/* libellé d'une barre de phase : ✅ validé quand la barre atteint 100 % */
function etapeGroupeLabel(gp) {
  return gp == null ? '—' : (gp >= 100 ? '✅ validé — 100 %' : 'avancement ' + gp + ' %');
}

/* options d'état d'une étape */
function etapeSelHtml(i, s) {
  return `<select class="et-etat" data-i="${i}">
    <option value="">— à faire —</option>
    <option value="cours" ${s.etat === 'cours' ? 'selected' : ''}>⏳ En cours</option>
    <option value="fait" ${s.etat === 'fait' ? 'selected' : ''}>✔ Terminé</option>
  </select>`;
}

/* ---------- Liste (projets ou avancement) ---------- */
function listView(defId) {
  return async function () {
    const data = await loadData();
    const def = data.forms[defId];
    const items = await DB.all(def.store);
    const projets = await DB.all('projets');
    const listRoute = listRouteOf(def);

    function render() {
      const q = ($('#search')?.value || '').toLowerCase();
      const filtered = items.filter(it => JSON.stringify(it.values).toLowerCase().includes(q));
      view.innerHTML = `
        <h2 class="page-title">${def.ico} ${esc(def.title)}</h2>
        <p class="page-sub">${esc(def.desc)}</p>
        <div class="btn-row" style="margin-bottom:12px">
          <a class="btn" href="#/${listRoute}/nouveau">➕ Nouveau</a>
          <button class="btn ghost" id="btn-export-all">⬇ Exporter ${esc(def.listPlural || 'tout')} (JSON)</button>
          <button class="btn ghost" id="btn-import">⬆ Importer un fichier…</button>
          <input type="file" id="file-import-list" accept="application/json,.json" style="display:none">
        </div>
        <input id="search" class="search" type="search" placeholder="Rechercher dans les ${esc(def.listPlural || 'enregistrements')}…" value="${esc($('#search')?.value || '')}">
        ${filtered.length ? `<div class="list">${filtered.map(it => {
          const title = formTitleOf(def, it.values);
          let meta = fmtDate(it.createdAt);
          if (def.id === 'projet') {
            const pct = etapesPctOf(def, it.values);
            meta = [it.values.ville, pct != null ? 'avancement ' + pct + ' %' : ''].filter(Boolean).join(' · ') || meta;
          }
          if (def.id === 'avancement') {
            const pn = it.values.projet ? (projets.find(p => p.id === it.values.projet)?.values?.nom || it.values.projet) : '';
            meta = [it.values.date, pn, it.values.avancementGlobal != null ? it.values.avancementGlobal + ' %' : ''].filter(Boolean).join(' · ');
          }
          return `
          <a class="list-item" href="#/${listRoute}/voir/${encodeURIComponent(it.id)}">
            <span class="doc-ico">${def.ico}</span>
            <span class="grow"><span class="title">${esc(title)}</span><br><span class="meta">${esc(meta)}</span></span>
            <span class="badge na">${esc(def.title)}</span>
          </a>`;
        }).join('')}</div>`
        : `<div class="empty"><span class="ico">${def.ico}</span>Aucun enregistrement${q ? ' ne correspond à « ' + esc(q) + ' »' : ''}.</div>`}
      `;
      $('#search', view).addEventListener('input', render);
      const be = $('#btn-export-all', view);
      if (be) be.onclick = () => exportJson(def.store + '.json', items);
      const bi = $('#btn-import', view);
      if (bi) bi.onclick = () => $('#file-import-list', view).click();
      const fi = $('#file-import-list', view);
      if (fi) fi.onchange = async (e) => {
        const f = e.target.files[0];
        e.target.value = '';
        if (!f) return;
        try {
          const obj = JSON.parse(await f.text());
          const payload = Array.isArray(obj) ? { [def.store]: obj } : obj;
          if (!payload[def.store] || !Array.isArray(payload[def.store])) { toast('❌ Ce fichier ne contient pas de « ' + def.store + ' »'); return; }
          const r = await applyPayload(payload);
          toast('✅ Import : ' + r.upsert + ' enregistrement(s) fusionné(s), ' + r.suppr + ' suppression(s) propagée(s)');
          render();
        } catch (err) { toast('❌ Import impossible : ' + err.message); }
      };
    }
    render();
  };
}

/* Export PDF direct : rend le contenu dans une iframe et lance l'impression (choisir « Enregistrer en PDF ») */
function printRecordStandalone(title, bodyHtml) {
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write('<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>' + String(title).replace(/[<>&]/g, '') + '</title>' +
    '<style>body{font-family:system-ui,Arial,sans-serif;margin:24px;color:#1c1917}h2{color:#c2410c}h3{margin:16px 0 6px}.muted{color:#78716c}.small{font-size:.78rem}.card{border:1px solid #e7e5e4;border-radius:12px;padding:14px}table.pv{border-collapse:collapse;width:100%;font-size:12px}table.pv th,table.pv td{border:1px solid #d6d3d1;padding:6px 8px;text-align:left;vertical-align:top}table.pv th{background:#ffedd5}.bar{height:10px;background:#e7e5e4;border-radius:6px;overflow:hidden;margin:4px 0}.bar-fill{height:100%;background:#16a34a}img{max-width:230px;border:1px solid #d6d3d1;border-radius:6px}.photos{display:flex;gap:8px;flex-wrap:wrap}.photo img{width:110px;height:110px;object-fit:cover}</style>' +
    '</head><body>' + bodyHtml + '</body></html>');
  doc.close();
  setTimeout(() => {
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => iframe.remove(), 1500);
  }, 300);
}

function exportJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('⬇ Export JSON téléchargé');
}

/* ============================================================
   SAUVEGARDE — export/import JSON (partage de fichier entre appareils)
   ============================================================ */
function deviceId() {
  let id = localStorage.getItem('cu_device');
  if (!id) { id = 'dev-' + Math.random().toString(36).slice(2, 10) + '-' + Date.now().toString(36); localStorage.setItem('cu_device', id); }
  return id;
}
function deletedList() { try { return JSON.parse(localStorage.getItem('cu_deleted') || '[]'); } catch { return []; } }
function markDeleted(id) {
  const l = deletedList();
  l.push({ id, at: new Date().toISOString() });
  localStorage.setItem('cu_deleted', JSON.stringify(l));
}
async function delRec(store, id) { await DB.del(store, id); markDeleted(id); }

async function collectAll() {
  return {
    app: 'chauffage-urbain',
    exportedAt: new Date().toISOString(),
    device: deviceId(),
    inspections: await DB.all('inspections'),
    projets: await DB.all('projets'),
    avancements: await DB.all('avancements'),
    marquages: await DB.all('marquages'),
    deleted: deletedList(),
  };
}

/* Fusionne un payload {inspections, projets, avancements, deleted} dans le local.
   Règle : par id, la version avec l'updatedAt le plus récent gagne ; les suppressions se propagent. */
async function applyPayload(obj) {
  let upsert = 0, suppr = 0;
  for (const store of ['inspections', 'projets', 'avancements', 'marquages']) {
    const local = await DB.all(store);
    const byId = new Map(local.map(x => [x.id, x]));
    for (const rec of (obj[store] || [])) {
      const cur = byId.get(rec.id);
      if (!cur || (rec.updatedAt || '') >= (cur.updatedAt || '')) { await DB.put(store, rec); upsert++; byId.set(rec.id, rec); }
    }
    for (const d of (obj.deleted || [])) {
      if (byId.has(d.id)) { await DB.del(store, d.id); suppr++; }
      markDeleted(d.id);
    }
  }
  // tombstones de plus de 30 jours → oubli
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  localStorage.setItem('cu_deleted', JSON.stringify(deletedList().filter(d => Date.parse(d.at) > cutoff)));
  return { upsert, suppr };
}

function exportAllData() {
  collectAll().then(data => exportJson('chauffage-urbain_' + new Date().toISOString().slice(0, 10) + '.json', data));
}

function importAllFromFile(file) {
  file.text()
    .then(t => JSON.parse(t))
    .then(async (obj) => {
      if (!obj || (!obj.inspections && !obj.projets && !obj.avancements && !obj.marquages)) { toast('❌ Fichier non reconnu (pas une sauvegarde Chauffage Urbain)'); return; }
      const r = await applyPayload(obj);
      toast(`✅ Import : ${r.upsert} enregistrement(s) fusionné(s), ${r.suppr} suppression(s) propagée(s)`);
      router();
    })
    .catch(e => toast('❌ Import impossible : ' + e.message));
}

/* ---------- Voir une fiche ---------- */
function formReadView(defId, id) {
  return async function () {
    const data = await loadData();
    const def = data.forms[defId];
    const rec = await DB.get(def.store, id);
    if (!rec) {
      view.innerHTML = '<div class="empty">Enregistrement introuvable. <a href="#/' + listRouteOf(def) + '">Retour</a></div>';
      return;
    }
    const listRoute = listRouteOf(def);

    let projetNom = '';
    if (def.id === 'avancement' && rec.values.projet) {
      const ps = await DB.all('projets');
      projetNom = ps.find(p => p.id === rec.values.projet)?.values?.nom || rec.values.projet;
    }

    let linkedHtml = '';
    if (def.id === 'projet') {
      const inspAll = await DB.all('inspections');
      const linked = inspAll.filter(r => r.header && r.header.projetId === rec.id);
      linkedHtml = '<h3 style="margin:18px 0 10px">🦺 Inspections liées à ce projet (' + linked.length + ')</h3>' +
        (linked.length
          ? '<div class="list">' + linked.map(renderInspItem).join('') + '</div>'
          : '<p class="muted small">Aucune inspection liée pour l\'instant — choisis ce projet dans l\'en-tête d\'une inspection SST.</p>');
    }

    let qrHtml = '';

    const rowsHtml = def.fields.map(f => {
      let v = rec.values[f.id];
      if (f.type === 'select-projets') v = projetNom || v || '—';
      if (f.type === 'heading') {
        return '<tr><th colspan="2" style="background:var(--orange-light)">' + esc(f.label) + '</th></tr>';
      }
      if (f.type === 'contacts') {
        const cs = Array.isArray(v) ? v : [];
        const inner = cs.length
          ? '<ul style="margin:0;padding-left:16px">' + cs.map(c =>
              '<li>' + (f.subfields || []).map(sf => {
                const val = c[sf.id];
                if (!val) return '';
                if (sf.type === 'signature' && String(val).startsWith('data:image')) {
                  return '<strong>' + esc(sf.label) + ' :</strong> <img src="' + val + '" alt="signature" style="max-height:70px;max-width:230px;border:1px solid var(--line);border-radius:6px;vertical-align:middle">';
                }
                return '<strong>' + esc(sf.label) + ' :</strong> ' + esc(val);
              }).filter(Boolean).join(' · ') + '</li>').join('') + '</ul>'
          : '<span class="muted">—</span>';
        return '<tr><th style="width:40%">' + esc(f.label) + '</th><td>' + inner + '</td></tr>';
      }
      if (f.type === 'postes') {
        const postes = v && Object.keys(v).length
          ? Object.entries(v).map(([p, x]) => '<tr><td>' + esc(p) + '</td><td style="width:70px;text-align:right">' + (x.pct != null ? esc(x.pct) + ' %' : '—') + '</td><td>' + esc(x.com || '') + '</td></tr>').join('')
          : '';
        return '<tr><th colspan="2" style="background:var(--orange-light)">' + esc(f.label) + '</th></tr>' + (postes || '<tr><td colspan="2" class="muted">—</td></tr>');
      }
      if (f.type === 'etapes') {
        if (f.groupes && Array.isArray(v)) v = null; // ancien format plat -> reinit
        const arr = Array.isArray(v) ? v : [];
        const flat = etapesFlat(f);
        const leaves = flat.map((r, i) => ({ r, i })).filter(x => !x.r.isGroup);
        const pct = leaves.length ? Math.round(leaves.reduce((s, x) => s + (arr[x.i] && arr[x.i].pct != null ? arr[x.i].pct : 0), 0) / leaves.length) : 0;
        let idx = 0;
        const rows = (f.groupes || []).map(g => {
          const gi = idx++;
          const gs = arr[gi] || {};
          const gpct = etapeGroupePct(f, arr, gi);
          const chantier = !!g.pct;
          const grp = `<tr class="etape-groupe" data-i="${gi}" style="background:var(--orange-light)">
            <td><strong>${esc(g.n)}</strong><br>
              <div class="bar" style="margin-top:4px"><div class="bar-fill bar-g" data-g="${gi}" style="width:${gpct != null ? gpct : 0}%"></div></div>
              <span class="small muted bar-g-label" data-g="${gi}">${etapeGroupeLabel(gpct)}</span>
            </td>
            <td></td>
            <td colspan="2"></td>
          </tr>`;
          const todayStr = new Date().toISOString().slice(0, 10);
          const items = (g.etapes || []).map(n => {
            const i = idx++;
            const s = arr[i] || {};
            const over = chantier && s.df && s.df < todayStr && (s.pct == null || s.pct < 100);
            return `<tr data-i="${i}">
              <td style="padding-left:24px">${esc(n)}${over ? ' <span style="color:var(--ko)">⚠️</span>' : ''}</td>
              <td style="width:110px"><input type="number" min="0" max="100" class="et-pct" data-i="${i}" value="${s.pct != null ? esc(s.pct) : ''}" placeholder="%"></td>
              <td colspan="2" style="${over ? 'color:var(--ko);font-weight:bold' : ''}">${chantier ? `du <input type="date" class="et-d0" data-i="${i}" value="${esc(s.d0 || '')}"> au <input type="date" class="et-df" data-i="${i}" value="${esc(s.df || '')}">` : ''}</td>
            </tr>`;
          }).join('');
          return grp + items;
        }).join('');
        return '<tr><th colspan="4" style="background:var(--orange-light)">' + esc(f.label) + ' — <span class="small" style="font-weight:normal">modifiable ici, enregistré automatiquement</span></th></tr>' +
          '<tr><td colspan="4"><div class="bar"><div class="bar-fill" id="bar-etapes" style="width:' + pct + '%"></div></div>' +
          '<span class="small muted" id="bar-etapes-label">avancement moyen des sous-étapes — ' + pct + ' %</span></td></tr>' +
          '<tr><td colspan="4" style="padding:0"><table class="pv" style="margin:0"><tr><th>Étape</th><th>%</th><th colspan="2">Planning prévu</th></tr>' + rows + '</table></td></tr>';
      }
      if (f.type === 'photos') {
        const arr = Array.isArray(v) ? v : [];
        const inner = arr.length
          ? '<div class="photos">' + arr.map((ph, i) => '<div class="photo" style="width:110px;height:110px"><img src="' + ph + '" alt="photo ' + (i + 1) + '"></div>').join('') + '</div>'
          : '<span class="muted">—</span>';
        return '<tr><th style="width:40%">' + esc(f.label) + '</th><td>' + inner + '</td></tr>';
      }
      const disp = (v === null || v === undefined || v === '') ? '<span class="muted">—</span>' : esc(v);
      return '<tr><th style="width:40%">' + esc(f.label) + '</th><td>' + disp + '</td></tr>';
    }).join('');

    view.innerHTML = `
      <p class="no-print"><a href="#/${listRoute}">← Retour à la liste</a></p>
      <h2 class="page-title">${def.ico} ${esc(formTitleOf(def, rec.values))}</h2>
      <p class="page-sub">${esc(def.title)} · enregistrée le ${fmtDate(rec.createdAt)}</p>
      <div class="card" id="pv-card">
        <table class="pv">${rowsHtml}</table>
      </div>
      ${qrHtml}
      ${linkedHtml}
      <div class="btn-row no-print">
        <a class="btn" href="#/${listRoute}/nouveau/${encodeURIComponent(rec.id)}">✏️ Modifier</a>
        ${def.id === 'marquage' ? `<a class="btn secondary" href="#/marquages/pdf/${encodeURIComponent(rec.id)}">📄 CR en PDF</a>` : ''}
        <button class="btn" id="btn-pdf">📄 Exporter en PDF</button>
        <button class="btn secondary" id="btn-print">🖨 Imprimer / PDF</button>
        <button class="btn secondary" id="btn-export">⬇ Exporter (JSON)</button>
        <button class="btn danger" id="btn-del">🗑 Supprimer</button>
      </div>
    `;

    $('#btn-print', view).onclick = () => window.print();
    const bpdf = $('#btn-pdf', view);
    if (bpdf) bpdf.onclick = () => {
      const title = formTitleOf(def, rec.values);
      const body = '<h2>' + esc(title) + '</h2><p class="muted small">' + esc(def.title) + ' · enregistrée le ' + fmtDate(rec.createdAt) + ' · modifiée le ' + fmtDate(rec.updatedAt) + '</p>' + (document.getElementById('pv-card') ? document.getElementById('pv-card').outerHTML : '');
      printRecordStandalone(title, body);
    };

    $('#btn-export', view).onclick = () => exportJson(formTitleOf(def, rec.values).replace(/[^a-z0-9]+/gi, '_') + '.json', rec);
    $('#btn-del', view).onclick = async () => {
      if (confirm('Supprimer définitivement cet enregistrement ?')) {
        await delRec(def.store, rec.id);
        toast('🗑 Supprimé');
        location.hash = '#/' + listRoute;
      }
    };

    // édition directe des étapes sur la page résumé (sans passer par « Modifier »)
    const etapesDef = def.fields.find(f => f.type === 'etapes');
    if (etapesDef) {
      const saveEtape = async (i) => {
        const se = $('.et-etat[data-i="' + i + '"]', view);
        const sd = $('.et-date[data-i="' + i + '"]', view);
        const sp = $('.et-pct[data-i="' + i + '"]', view);
        const arr = Array.isArray(rec.values.etapes) ? rec.values.etapes : [];
        const o = { etat: se ? se.value : '', date: sd ? sd.value : '', pct: sp && sp.value !== '' ? Number(sp.value) : null };
        arr[i] = (o.etat || o.date || o.pct != null) ? o : null;
        rec.values.etapes = arr;
        rec.updatedAt = new Date().toISOString();
        await DB.put(def.store, rec);
        const flat = etapesFlat(etapesDef);
        const leaves = flat.map((r, i) => ({ r, i })).filter(x => !x.r.isGroup);
        const pct = leaves.length ? Math.round(leaves.reduce((s, x) => s + (arr[x.i] && arr[x.i].pct != null ? arr[x.i].pct : 0), 0) / leaves.length) : 0;
        const bar = $('#bar-etapes', view);
        if (bar) bar.style.width = pct + '%';
        const lab = $('#bar-etapes-label', view);
        if (lab) lab.textContent = 'avancement moyen des sous-étapes — ' + pct + ' %';
        // barres des phases = moyenne des % de leurs sous-étapes
        flat.forEach((r, i) => {
          if (!r.isGroup) return;
          const gp = etapeGroupePct(etapesDef, arr, i);
          const b = $('.bar-g[data-g="' + i + '"]', view);
          if (b) b.style.width = (gp != null ? gp : 0) + '%';
          const l = $('.bar-g-label[data-g="' + i + '"]', view);
          if (l) l.textContent = etapeGroupeLabel(gp);
        });
        toast('✅ Étape enregistrée — avancement ' + pct + ' %');
      };
      $$('.et-etat, .et-date, .et-pct, .et-d0, .et-df', view).forEach(el => {
        el.addEventListener('change', () => saveEtape(Number(el.dataset.i)));
      });
    }
  };
}

/* ---------- Nouveau / édition ---------- */
function formEditView(defId, existingId) {
  return async function () {
    const data = await loadData();
    const def = data.forms[defId];
    const projets = await DB.all('projets');
    const rec = existingId ? await DB.get(def.store, existingId) : null;
    if (existingId && !rec) { view.innerHTML = `<div class="empty">Enregistrement introuvable.</div>`; return; }
    const values = rec ? { ...rec.values } : {};
    // migration : ancien champ "etapes" plat -> structure groupée = on repart à zéro
    const etapesDefE = def.fields.find(f => f.type === 'etapes');
    if (etapesDefE && etapesDefE.groupes && Array.isArray(values.etapes)) values.etapes = null;
    if (rec && rec.values.contactNom && !rec.values.contacts) {
      values.contacts = [{ nom: rec.values.contactNom || '', role: '', tel: rec.values.contactTel || '', mail: rec.values.contactMail || '' }];
    }
    if (!rec && def.id === 'avancement' && !values.date) values.date = new Date().toISOString().slice(0, 10);
    if (!rec && def.id === 'avancement' && !values.redacteur) values.redacteur = localStorage.getItem('cu_technicien') || '';
    if (!rec && def.id === 'marquage') {
      if (!values.dateHeure) values.dateHeure = new Date().toISOString().slice(0, 16);
      if (!values.redacteur) values.redacteur = localStorage.getItem('cu_technicien') || '';
    }
    const listRoute = listRouteOf(def);

    view.innerHTML = `
      <p class="no-print"><a href="#/${listRoute}">← Retour à la liste</a></p>
      <h2 class="page-title">${def.ico} ${rec ? 'Modifier' : 'Nouveau'} — ${esc(def.title)}</h2>
      <p class="page-sub">${esc(def.desc)}</p>
      <div class="card">
        <div class="grid2">
          ${def.fields.map(f => fieldHtml(f, values[f.id], projets)).join('')}
        </div>
        <div class="btn-row">
          <button class="btn" id="btn-save">💾 Enregistrer</button>
          <button class="btn ghost" id="btn-cancel">Annuler</button>
        </div>
      </div>
    `;

    // champs "contacts" dynamiques : ajouter / retirer (un ou plusieurs champs par formulaire)
    for (const contactsDef of def.fields.filter(f => f.type === 'contacts')) {
      const box = $('#fld-' + contactsDef.id, view);
      if (!box) continue;
      const bindDel = (btn) => { btn.onclick = () => btn.closest('.c-bloc').remove(); };
      $$('.c-del', box).forEach(bindDel);
      const addBtn = $('.c-add', box.parentElement);
      if (addBtn) addBtn.onclick = () => {
        const div = document.createElement('div');
        div.className = 'c-bloc';
        div.style.cssText = 'border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:8px;background:#fff';
        const fields = contactsDef.subfields.map(sf => subfieldHtml(sf, null)).join('');
        div.innerHTML = `<div class="grid2">${fields}</div><button type="button" class="btn ghost c-del" style="padding:6px 12px">${esc(contactsDef.delLabel || '✕ Retirer')}</button>`;
        box.appendChild(div);
        bindDel($('.c-del', div));
        $$('.sig-pad', div).forEach(initSigPad);
        const first = $('.c-in', div);
        if (first) first.focus();
      };
    }

    // pads de signature existants
    $$('.sig-pad', view).forEach(initSigPad);

    // champ "photos" : galerie + ajout redimensionné (hidden #fld-<id> = JSON du tableau)
    const photosDef = def.fields.find(f => f.type === 'photos');
    if (photosDef) {
      const box = $('#ph-' + photosDef.id, view);
      const hidden = $('#fld-' + photosDef.id, view);
      const addFile = $('.file', box);
      const delPhoto = (ph) => {
        const i = [...box.querySelectorAll('.photo')].indexOf(ph);
        const c = JSON.parse(hidden.value || '[]');
        c.splice(i, 1);
        hidden.value = JSON.stringify(c);
        ph.remove();
      };
      if (addFile) addFile.onchange = () => {
        const f = addFile.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement('canvas');
            const max = 1280;
            const scale = Math.min(1, max / Math.max(img.width, img.height));
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            const cur = JSON.parse(hidden.value || '[]');
            cur.push(canvas.toDataURL('image/jpeg', 0.82));
            hidden.value = JSON.stringify(cur);
            const ph = document.createElement('div');
            ph.className = 'photo';
            ph.innerHTML = '<img alt=""><button type="button" class="del" title="Supprimer">✕</button>';
            ph.querySelector('img').src = cur[cur.length - 1];
            ph.querySelector('.del').onclick = () => delPhoto(ph);
            box.insertBefore(ph, addFile.closest('label'));
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(f);
        addFile.value = '';
      };
      $$('.photo .del', box).forEach((b) => { b.onclick = () => delPhoto(b.closest('.photo')); });
    }

    $('#btn-cancel', view).onclick = () => location.hash = '#/' + listRoute;
    $('#btn-save', view).onclick = async () => {
      const vals = {};
      for (const f of def.fields) vals[f.id] = readField(f);
      if ((def.id === 'avancement' || def.id === 'marquage') && vals.redacteur) localStorage.setItem('cu_technicien', vals.redacteur);
      const now = new Date().toISOString();
      const record = {
        id: rec ? rec.id : def.id + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
        formId: def.id,
        title: formTitleOf(def, vals),
        values: vals,
        createdAt: rec ? rec.createdAt : now,
        updatedAt: now,
      };
      await DB.put(def.store, record);
      toast('✅ Enregistré : ' + record.title);
      location.hash = '#/' + listRoute;
    };
  };
}

/* ---------- routes concrètes ---------- */
Routes.projets = listView('projet');
Routes['projets/nouveau'] = function (id) { return formEditView('projet', id || null)(); };
Routes['projets/voir'] = function (id) { return formReadView('projet', id)(); };

Routes.marquages = listView('marquage');
Routes['marquages/nouveau'] = function (id) { return formEditView('marquage', id || null)(); };
Routes['marquages/voir'] = function (id) { return formReadView('marquage', id)(); };

/* ============================================================
   Module calcul de volume d'eau (m³) d'un réseau
   ============================================================ */
/* Diamètre intérieur (mm) des tuyaux acier soudés usuels en chauffage urbain */
const DN_TABLE = [
  { dn: 'DN15',  di: 16.1 },
  { dn: 'DN20',  di: 21.7 },
  { dn: 'DN25',  di: 27.3 },
  { dn: 'DN32',  di: 36.0 },
  { dn: 'DN40',  di: 42.1 },
  { dn: 'DN50',  di: 53.1 },
  { dn: 'DN65',  di: 68.9 },
  { dn: 'DN80',  di: 80.9 },
  { dn: 'DN100', di: 105.3 },
  { dn: 'DN125', di: 130.7 },
  { dn: 'DN150', di: 158.3 },
  { dn: 'DN200', di: 206.5 },
  { dn: 'DN250', di: 260.4 },
  { dn: 'DN300', di: 309.7 },
  { dn: 'DN350', di: 339.6 },
  { dn: 'DN400', di: 390.4 },
];

function volumeTroncon(diMm, longueurM) {
  const r = diMm / 2000;
  return Math.PI * r * r * Number(longueurM || 0);
}

function fmtM3(v) {
  return Number(v).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 3 }) + ' m³';
}

function tronconRow(t, idx) {
  const opts = DN_TABLE.map(d =>
    `<option value="${d.di}"${t && t.di === d.di ? ' selected' : ''}>${d.dn} — Ø int. ${d.di} mm</option>`).join('');
  return `
  <div class="troncon" data-idx="${idx}" style="display:flex; gap:8px; align-items:flex-end; margin-bottom:8px">
    <div class="field" style="flex:1; margin-bottom:0">
      <label>Diamètre</label>
      <select class="t-dn">${opts}</select>
    </div>
    <div class="field" style="flex:1; margin-bottom:0">
      <label>Longueur (m)</label>
      <input class="t-len" type="number" min="0" step="0.01" inputmode="decimal" placeholder="ex. 120" value="${t && t.longueur != null ? t.longueur : ''}">
    </div>
    <button class="btn secondary t-del" type="button" title="Supprimer ce tronçon" style="padding:8px 10px">✕</button>
  </div>`;
}

function readTroncons(container) {
  return $$('.troncon', container).map(row => {
    const di = Number($('.t-dn', row).value);
    const dn = $('.t-dn', row).selectedOptions[0]?.textContent.split(' ')[0] || '';
    const longueur = Number($('.t-len', row).value);
    return { dn, di, longueur, volume: volumeTroncon(di, longueur) };
  }).filter(t => t.longueur > 0);
}

function renderVolumeTotal(container) {
  const troncons = readTroncons(container);
  const total = troncons.reduce((s, t) => s + t.volume, 0);
  const el = $('#eau-total', container);
  if (el) el.innerHTML = troncons.length
    ? `Volume total : <strong>${fmtM3(total)}</strong> <span class="muted small">(${troncons.length} tronçon${troncons.length > 1 ? 's' : ''})</span>`
    : `<span class="muted">Ajoute au moins un tronçon avec une longueur &gt; 0.</span>`;
  return total;
}

Routes.eau = async function () {
  const calculs = await DB.all('calculs-eau');
  view.innerHTML = `
    <h2 class="page-title">💧 Volume d'eau du réseau</h2>
    <p class="page-sub">Calcule le volume d'eau (m³) contenu dans les tuyaux d'un réseau, tronçon par tronçon.</p>
    <div class="btn-row" style="margin-bottom:14px">
      <a class="btn" href="#/eau/nouveau">➕ Nouveau calcul</a>
    </div>
    ${calculs.length ? `<div class="list">${calculs.map(c => `
      <a class="list-item" href="#/eau/voir/${encodeURIComponent(c.id)}">
        <span class="doc-ico">💧</span>
        <span class="grow">
          <span class="title">${esc(c.nom || 'Réseau sans nom')}</span>
          <span class="meta">${fmtDate(c.createdAt)} · ${c.troncons.length} tronçon(s) · <strong>${fmtM3(c.volumeTotal)}</strong></span>
        </span>
      </a>`).join('')}</div>`
    : `<div class="empty"><span class="ico">💧</span>Aucun calcul enregistré.<br><br><a class="btn" href="#/eau/nouveau">Faire un premier calcul</a></div>`}
  `;
};

Routes['eau/nouveau'] = async function () {
  view.innerHTML = `
    <h2 class="page-title">💧 Nouveau calcul de volume</h2>
    <p class="page-sub">Saisis les tronçons du réseau (diamètre nominal + longueur). Le volume total se calcule automatiquement : V = π × (D/2)² × L.</p>
    <div class="card">
      <div class="field">
        <label>Nom du réseau / chantier</label>
        <input id="eau-nom" type="text" placeholder="ex. Réseau primaire — antenne rue des Lilas" autocomplete="off">
      </div>
      <h3 style="margin:14px 0 8px">Tronçons</h3>
      <div id="eau-troncons">${tronconRow(null, 0)}</div>
      <div class="btn-row">
        <button class="btn secondary" id="eau-add" type="button">➕ Ajouter un tronçon</button>
      </div>
      <p id="eau-total" class="small" style="margin:12px 0"></p>
      <div class="btn-row">
        <button class="btn" id="eau-save" type="button">💾 Enregistrer le calcul</button>
        <a class="btn secondary" href="#/eau">Annuler</a>
      </div>
    </div>
  `;

  const box = $('#eau-troncons', view);
  const refresh = () => renderVolumeTotal(view);

  $('#eau-add', view).onclick = () => {
    box.insertAdjacentHTML('beforeend', tronconRow(null, box.children.length));
    refresh();
  };
  box.addEventListener('input', refresh);
  box.addEventListener('click', (e) => {
    if (e.target.closest('.t-del')) { e.target.closest('.troncon').remove(); refresh(); }
  });

  $('#eau-save', view).onclick = async () => {
    const troncons = readTroncons(view);
    if (!troncons.length) { toast('Ajoute au moins un tronçon avec une longueur > 0.'); return; }
    const total = troncons.reduce((s, t) => s + t.volume, 0);
    await DB.put('calculs-eau', {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      nom: $('#eau-nom', view).value.trim(),
      troncons,
      volumeTotal: total,
    });
    toast('Calcul enregistré ✅');
    location.hash = '#/eau';
  };

  refresh();
};

Routes['eau/voir'] = async function (id) {
  const c = await DB.get('calculs-eau', id);
  if (!c) { view.innerHTML = `<div class="empty">Calcul introuvable. <a href="#/eau">Retour</a></div>`; return; }
  view.innerHTML = `
    <h2 class="page-title">💧 ${esc(c.nom || 'Réseau sans nom')}</h2>
    <p class="page-sub">Calcul enregistré le ${fmtDate(c.createdAt)}</p>
    <div class="card">
      <div class="dash-grid" style="margin-bottom:10px">
        <div class="stat"><span class="n">${c.troncons.length}</span><span class="l">tronçon(s)</span></div>
        <div class="stat"><span class="n" style="color:var(--orange)">${fmtM3(c.volumeTotal)}</span><span class="l">volume total</span></div>
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:.9rem">
        <thead><tr style="text-align:left; color:var(--muted); font-size:.78rem">
          <th style="padding:6px 4px">Tronçon</th><th style="padding:6px 4px">Ø int.</th><th style="padding:6px 4px">Longueur</th><th style="padding:6px 4px; text-align:right">Volume</th>
        </tr></thead>
        <tbody>
          ${c.troncons.map((t, i) => `<tr style="border-top:1px solid var(--line)">
            <td style="padding:6px 4px">${esc(t.dn) || '—'}</td>
            <td style="padding:6px 4px">${t.di} mm</td>
            <td style="padding:6px 4px">${t.longueur} m</td>
            <td style="padding:6px 4px; text-align:right">${fmtM3(t.volume)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr style="border-top:2px solid var(--orange); font-weight:700">
          <td colspan="3" style="padding:8px 4px">Total</td>
          <td style="padding:8px 4px; text-align:right">${fmtM3(c.volumeTotal)}</td>
        </tr></tfoot>
      </table>
    </div>
    <div class="btn-row" style="margin-top:14px">
      <a class="btn" href="#/eau/nouveau">➕ Nouveau calcul</a>
      <button class="btn secondary" id="eau-del" type="button">🗑 Supprimer</button>
      <a class="btn secondary" href="#/eau">← Retour</a>
    </div>
  `;
  $('#eau-del', view).onclick = async () => {
    if (!confirm('Supprimer ce calcul ?')) return;
    await DB.del('calculs-eau', id);
    toast('Calcul supprimé');
    location.hash = '#/eau';
  };
};

/* ============================================================
   Export PDF du CR de marquage-piquetage (mise en page modèle OFCTP, 3 pages)
   ============================================================ */
Routes['marquages/pdf'] = async function (id) {
  const data = await loadData();
  const rec = await DB.get('marquages', id);
  if (!rec) { view.innerHTML = `<div class="empty">Enregistrement introuvable. <a href="#/marquages">Retour</a></div>`; return; }
  const v = rec.values || {};

  let projetNom = '';
  if (v.projet) {
    const ps = await DB.all('projets');
    projetNom = ps.find(p => p.id === v.projet)?.values?.nom || v.projet;
  }

  const dtRedaction = v.dateHeure
    ? new Date(v.dateHeure).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—';
  const dtDebut = v.dateDebut ? new Date(v.dateDebut + 'T00:00:00').toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
  const cb = (val) => (val === 'O' || val === 'Oui') ? '☒ Oui&nbsp;&nbsp;☐ Non' : (val === 'N' || val === 'Non') ? '☐ Oui&nbsp;&nbsp;☒ Non' : '☐ Oui&nbsp;&nbsp;☐ Non';
  const dash = (x) => (x === null || x === undefined || x === '') ? '—' : esc(x);

  const persRows = (Array.isArray(v.personnes) ? v.personnes : []).map(p => `
    <tr>
      <td><strong>${esc(p.nom || '—')}</strong></td>
      <td>${esc(p.entreprise || '—')}</td>
      <td>${esc(p.qualite || '—')}</td>
      <td>${esc(p.tel || '—')}</td>
      <td>${esc(p.mail || '—')}</td>
    </tr>`).join('');

  const ouvRows = (Array.isArray(v.ouvrages) ? v.ouvrages : []).map(o => `
    <tr>
      <td><strong>${esc(o.concessionnaire || '—')}</strong></td>
      <td>${esc(o.caracteristique || '—')}</td>
      <td style="text-align:center">${esc((o.classe || '').replace('Classe ', '')) || '—'}</td>
      <td>${esc(o.materialisation || '—')}</td>
      <td>${esc(o.profondeur || '—')}</td>
      <td style="text-align:center">${cb(o.presenceExploit)}</td>
      <td>${esc(o.recommandations || '—')}</td>
    </tr>`).join('');

  const visasRows = (Array.isArray(v.visas) ? v.visas : []).map(s => `
    <tr>
      <td><strong>${esc(s.nom || '—')}</strong></td>
      <td>${s.date ? esc(new Date(s.date + 'T00:00:00').toLocaleDateString('fr-FR')) : '—'}</td>
      <td>${esc(s.observations || '—')}</td>
      <td>${s.signature && String(s.signature).startsWith('data:image') ? `<img class="cr-sig" src="${s.signature}" alt="signature">` : '—'}</td>
    </tr>`).join('');

  const photos = (Array.isArray(v.photos) ? v.photos : []).map((ph, i) => `<img src="${ph}" alt="photo ${i + 1}">`).join('');

  view.innerHTML = `
    <div class="btn-row no-print" style="margin-bottom:12px">
      <button class="btn" id="cr-print" type="button">🖨 Enregistrer en PDF</button>
      <a class="btn secondary" href="#/marquages/voir/${encodeURIComponent(rec.id)}">← Retour au CR</a>
    </div>

    <div class="cr-doc">
      <!-- ===== PAGE 1 ===== -->
      <section class="cr-page">
        <div class="cr-head">
          <h1>Compte-rendu de<br>marquage-piquetage</h1>
          <div class="org">Chauffage urbain — appli terrain<br>Généré le ${new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' })}</div>
        </div>

        <h2>1 – Contexte administratif</h2>
        <table class="cr-tab">
          <tr><th>Date et heure de la rédaction</th><td>${dtRedaction}</td></tr>
          <tr><th>Rédacteur du compte-rendu</th><td>${dash(v.redacteur)}</td></tr>
        </table>

        <h3 style="margin:12px 0 6px">Personnes présentes lors de la rédaction du compte-rendu</h3>
        ${persRows ? `<table class="cr-tab">
          <thead><tr><th>Nom</th><th>Entreprise / organisme</th><th>Qualité</th><th>Téléphone</th><th>E-mail</th></tr></thead>
          <tbody>${persRows}</tbody>
        </table>` : '<p class="muted">Aucune personne renseignée.</p>'}

        <h2>2 – Contexte du chantier</h2>
        <table class="cr-tab">
          <tr><th>Projet concerné</th><td>${dash(projetNom)}</td></tr>
          <tr><th>Numéro et voie / lieu précis des travaux</th><td style="white-space:pre-line">${dash(v.lieu)}</td></tr>
          <tr><th>Date de début des travaux</th><td>${dtDebut}</td></tr>
          <tr><th>Durée prévisionnelle des travaux</th><td>${dash(v.dureePrev)}</td></tr>
          <tr><th>Nature des travaux</th><td style="white-space:pre-line">${dash(v.nature)}</td></tr>
          <tr><th>Techniques utilisées</th><td style="white-space:pre-line">${dash(v.techniques)}</td></tr>
        </table>
      </section>

      <!-- ===== PAGE 2 ===== -->
      <section class="cr-page">
        <div class="cr-head">
          <h1>Compte-rendu de<br>marquage-piquetage</h1>
          <div class="org">Localisation des ouvrages</div>
        </div>

        <h2>3 – Recommandation et localisation des ouvrages</h2>
        ${ouvRows ? `<table class="cr-tab">
          <thead><tr>
            <th>Concessionnaire</th><th>Caractéristiques du réseau</th><th>Classe de précision</th>
            <th>Matérialisation (trait, couleur, longueur)</th><th>Profondeur estimée</th>
            <th>Présence de l'exploitant</th><th>Recommandations</th>
          </tr></thead>
          <tbody>${ouvRows}</tbody>
        </table>` : '<p class="muted">Aucun ouvrage localisé.</p>'}

        <table class="cr-tab" style="margin-top:10px">
          <tr><th>Zone d'emprise multi-réseaux éventuelle</th><td>${cb(v.zoneMulti)} ${v.zoneMultiDetail ? '— ' + esc(v.zoneMultiDetail) : ''}</td></tr>
        </table>

        <h3 style="margin:12px 0 6px">Photos du marquage</h3>
        ${photos ? `<div class="cr-photos">${photos}</div>` : '<p class="muted">Aucune photo.</p>'}
      </section>

      <!-- ===== PAGE 3 ===== -->
      <section class="cr-page">
        <div class="cr-head">
          <h1>Compte-rendu de<br>marquage-piquetage</h1>
          <div class="org">Responsabilité &amp; visas</div>
        </div>

        <h2>4 – Responsabilité du marquage-piquetage</h2>
        <p class="small muted">Le marquage-piquetage doit faire l'objet d'un compte-rendu établi sur site par celui qui l'a réalisé et signé par le responsable de projet. Aucun terrassement ne doit commencer avant la transmission de ce compte-rendu.</p>

        ${visasRows ? `<table class="cr-tab">
          <thead><tr><th>Nom du signataire</th><th>Date</th><th>Observations éventuelles</th><th>Signature</th></tr></thead>
          <tbody>${visasRows}</tbody>
        </table>` : '<p class="muted">Aucun visa renseigné.</p>'}

        <p class="small muted" style="margin-top:14px">Compte-rendu généré depuis l'application « Chauffage Urbain » le ${new Date().toLocaleString('fr-FR')} — enregistré localement le ${fmtDate(rec.createdAt)}.</p>
      </section>
    </div>
  `;

  $('#cr-print', view).onclick = () => window.print();
};

/* ============================================================
   Module Utilitaires (hub) + outil tube pré-isolé
   ============================================================ */
Routes.utilitaires = async function () {
  const calculs = await DB.all('calculs-eau');
  view.innerHTML = `
    <h2 class="page-title">🧰 Utilitaires</h2>
    <p class="page-sub">Les petits outils du terrain.</p>
    <div class="tiles">
      <a class="tile" href="#/eau">
        <span class="ico">💧</span><span class="t">Volume d'eau (m³)</span>
        <span class="d">Volume d'eau d'un réseau à partir des tronçons (DN × longueur) — ${calculs.length} calcul(s) enregistré(s)</span>
      </a>
      <a class="tile" href="#/tube-preisole">
        <span class="ico">🛢️</span><span class="t">Tube pré-isolé</span>
        <span class="d">Coupe et caractéristiques (Ø int., Ø ext., épaisseur d'isolant) selon le DN</span>
      </a>
    </div>
  `;
};

/* Dimensions des tubes pré-isolés NF EN 253 (gamme Renalia RENAPIPE « isolation simple / + / ++ ») :
   da = Ø ext. tube acier, epAcier = ép. paroi acier, di = Ø int.,
   g1/g2/g3 = Ø ext. gaine PE selon la série d'isolation 1 (standard), 2 (renforcée), 3 (spéciale) */
const PREISO_SERIES = [
  { id: 1, label: 'Série 1 — isolation standard (« simple »)' },
  { id: 2, label: 'Série 2 — isolation renforcée (« isolation + »)' },
  { id: 3, label: 'Série 3 — isolation spéciale (« isolation ++ »)' },
];
const PREISO_TABLE = [
  { dn: 'DN20',  da: 26.9,  epAcier: 2.6, di: 21.7,  g1: 90,  g2: 110, g3: 125 },
  { dn: 'DN25',  da: 33.7,  epAcier: 3.2, di: 27.3,  g1: 90,  g2: 110, g3: 125 },
  { dn: 'DN32',  da: 42.4,  epAcier: 3.2, di: 36.0,  g1: 110, g2: 125, g3: 140 },
  { dn: 'DN40',  da: 48.3,  epAcier: 3.2, di: 41.9,  g1: 110, g2: 125, g3: 140 },
  { dn: 'DN50',  da: 60.3,  epAcier: 3.2, di: 53.9,  g1: 125, g2: 140, g3: 160 },
  { dn: 'DN65',  da: 76.1,  epAcier: 3.2, di: 69.7,  g1: 140, g2: 160, g3: 180 },
  { dn: 'DN80',  da: 88.9,  epAcier: 3.6, di: 81.7,  g1: 160, g2: 180, g3: 200 },
  { dn: 'DN100', da: 114.3, epAcier: 4.0, di: 106.3, g1: 200, g2: 225, g3: 250 },
  { dn: 'DN125', da: 139.7, epAcier: 4.0, di: 131.7, g1: 225, g2: 250, g3: 280 },
  { dn: 'DN150', da: 168.3, epAcier: 4.5, di: 159.3, g1: 250, g2: 280, g3: 315 },
  { dn: 'DN200', da: 219.1, epAcier: 6.3, di: 206.5, g1: 315, g2: 355, g3: 400 },
  { dn: 'DN250', da: 273.0, epAcier: 6.3, di: 260.4, g1: 400, g2: 450, g3: 500 },
  { dn: 'DN300', da: 323.9, epAcier: 7.1, di: 309.7, g1: 450, g2: 500, g3: 560 },
  { dn: 'DN350', da: 355.6, epAcier: 8.0, di: 339.6, g1: 500, g2: 560, g3: 630 },
  { dn: 'DN400', da: 406.4, epAcier: 8.0, di: 390.4, g1: 560, g2: 630, g3: 710 },
];

function preisoSvg(t, gaine) {
  const cx = 135, cy = 150, maxR = 112;
  // Coupe proportionnée : tube acier bien lisible (vraies proportions acier/intérieur),
  // anneau d'isolant PUR aplati (épaisseur réelle affichée à côté, mais dessin plafonné)
  const rA = maxR * 0.58;
  const rI = rA * (t.di / t.da);
  const epPx = Math.max(12, Math.min(30, (gaine - t.da) / 2 * 0.35));
  const rG = rA + epPx;
  const epIso = ((gaine - t.da) / 2).toFixed(1);
  // angles ordonnés du haut vers le bas = étiquettes du haut vers le bas : les traits ne se croisent plus
  const labels = [
    { r: rG,           a: 42,  y: 42,  text: `Ø ext. gaine PE : ${gaine} mm` },
    { r: (rG + rA) / 2, a: 16,  y: 102, text: `Ép. isolant PUR : ${epIso} mm` },
    { r: rA,           a: -16, y: 198, text: `Ø ext. tube acier : ${t.da} mm (ép. ${t.epAcier} mm)` },
    { r: rI,           a: -42, y: 258, text: `Ø intérieur : ${t.di} mm` },
  ];
  const lines = labels.map(L => {
    const rad = L.a * Math.PI / 180;
    const x1 = cx + L.r * Math.cos(rad), y1 = cy - L.r * Math.sin(rad);
    const x2 = cx + maxR + 14;
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2}" y2="${L.y}" stroke="#888" stroke-width="1"/>
      <circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="2.6" fill="#c2410c"/>
      <text x="${x2 + 6}" y="${L.y + 4}" font-size="12.5" fill="currentColor">${L.text}</text>`;
  }).join('');
  return `
  <svg viewBox="0 0 470 300" style="width:100%;max-width:520px;display:block;margin:0 auto" role="img" aria-label="Coupe du tube pré-isolé ${t.dn}">
    <circle cx="${cx}" cy="${cy}" r="${rG.toFixed(1)}" fill="#3f3f46"/>
    <circle cx="${cx}" cy="${cy}" r="${rA.toFixed(1)}" fill="#f59e0b"/>
    <circle cx="${cx}" cy="${cy}" r="${((rA + rI) / 2).toFixed(1)}" fill="none" stroke="#d97706" stroke-width="1" stroke-dasharray="3 3"/>
    <circle cx="${cx}" cy="${cy}" r="${rI.toFixed(1)}" fill="#e5e7eb" stroke="#9ca3af" stroke-width="2.5"/>
    <circle cx="${cx}" cy="${cy}" r="${(rI + 2).toFixed(1)}" fill="#ffffff"/>
    ${lines}
  </svg>`;
}

Routes['tube-preisole'] = async function () {
  const opts = PREISO_TABLE.map(t => `<option value="${t.dn}">${t.dn}</option>`).join('');
  const serieOpts = PREISO_SERIES.map(s => `<option value="${s.id}"${s.id === 2 ? ' selected' : ''}>${esc(s.label)}</option>`).join('');
  view.innerHTML = `
    <h2 class="page-title">🛢️ Tube pré-isolé</h2>
    <p class="page-sub">Caractéristiques d'un tube pré-isolé (tube acier + isolant PUR + gaine PE) — tube pré-isolé NF EN 253, gamme Renalia RENAPIPE.</p>
    <div class="card">
      <div class="grid2">
        <div class="field">
          <label>Série d'isolation</label>
          <select id="tp-serie">${serieOpts}</select>
        </div>
        <div class="field">
          <label>Diamètre nominal</label>
          <select id="tp-dn">${opts}</select>
        </div>
      </div>
      <div id="tp-coupe"></div>
      <table class="cr-tab" id="tp-tab" style="margin-top:12px"></table>
      <p class="small muted" style="margin-top:8px">Coupe à l'échelle : gaine PE (gris foncé) → isolant PUR (orange) → tube acier (bord gris) → alésage (blanc). Valeurs indicatives NF EN 253 selon la série choisie ; se référer au catalogue Renalia pour les cotes contractuelles.</p>
    </div>
    <div class="btn-row" style="margin-top:14px">
      <a class="btn secondary" href="#/utilitaires">← Retour aux utilitaires</a>
    </div>
  `;

  const render = () => {
    const t = PREISO_TABLE.find(x => x.dn === $('#tp-dn', view).value) || PREISO_TABLE[0];
    const serie = Number($('#tp-serie', view).value) || 2;
    const gaine = t['g' + serie];
    const epIso = ((gaine - t.da) / 2).toFixed(1);
    $('#tp-coupe', view).innerHTML = preisoSvg(t, gaine);
    $('#tp-tab', view).innerHTML = `
      <tr><th>${t.dn} — série ${serie}</th><th>Ø intérieur</th><th>Ø ext. tube acier</th><th>Ép. acier</th><th>Ép. isolant PUR</th><th>Ø ext. gaine PE</th></tr>
      <tr>
        <td><strong>${t.dn}</strong></td><td>${t.di} mm</td><td>${t.da} mm</td>
        <td>${t.epAcier} mm</td><td>${epIso} mm</td><td>${gaine} mm</td>
      </tr>`;
  };
  $('#tp-dn', view).onchange = render;
  $('#tp-serie', view).onchange = render;
  render();
};

/* ============================================================
   Routeur + ruban + initialisation
   ============================================================ */
const TABS = [
  { route: 'accueil', ico: '🏠', label: 'Accueil' },
  { route: 'projets', ico: '📁', label: 'Projets' },
  { route: 'marquages', ico: '📍', label: 'Marquage' },
  { route: 'connaissances', ico: '📚', label: 'Connaissances' },
  { route: 'inspection', ico: '🦺', label: 'Inspection SST', cta: true },
  { route: 'utilitaires', ico: '🧰', label: 'Utilitaires' },
];

function renderTabbar(route) {
  const bar = $('#tabbar');
  const isHome = !route || route === 'accueil';
  if (isHome) {
    bar.innerHTML = '';
    bar.style.display = 'none';
    document.body.style.paddingBottom = '0';
    return;
  }
  bar.style.display = 'flex';
  document.body.style.paddingBottom = '76px';
  bar.innerHTML = `<a href="#/accueil" data-route="accueil" class="active"><span class="tab-ico">🏠</span>Accueil</a>`;
}

async function router() {
  netStatus();
  const hash = location.hash.replace(/^#\/?/, '');
  const [route, ...params] = hash.split('/');
  renderTabbar(route);
  try {
    if (!route || route === 'accueil') await Routes.accueil();
    else if (route === 'connaissances') await Routes.connaissances();
    else if (route === 'fiche') await Routes.fiche(params[0]);
    else if (route === 'projets' && !params[0]) await Routes.projets();
    else if (route === 'projets' && params[0] === 'nouveau') await Routes['projets/nouveau'](params[1]);
    else if (route === 'projets' && params[0] === 'voir') await Routes['projets/voir'](decodeURIComponent(params[1] || ''));
    else if (route === 'marquages' && !params[0]) await Routes.marquages();
    else if (route === 'marquages' && params[0] === 'nouveau') await Routes['marquages/nouveau'](params[1]);
    else if (route === 'marquages' && params[0] === 'voir') await Routes['marquages/voir'](decodeURIComponent(params[1] || ''));
    else if (route === 'marquages' && params[0] === 'pdf') await Routes['marquages/pdf'](decodeURIComponent(params[1] || ''));
    else if (route === 'inspection' && !params[0]) await Routes.inspection();
    else if (route === 'inspection' && params[0] === 'nouveau') await Routes['inspection/nouveau'](params[1]);
    else if (route === 'inspection' && params[0] === 'rapports') await Routes['inspection/rapports']();
    else if (route === 'inspection' && params[0] === 'remplir') await Routes['inspection/remplir']();
    else if (route === 'rapports') { location.hash = '#/inspection'; return; }
    else if (route === 'utilitaires') await Routes.utilitaires();
    else if (route === 'tube-preisole') await Routes['tube-preisole']();
    else if (route === 'eau' && !params[0]) await Routes.eau();
    else if (route === 'eau' && params[0] === 'nouveau') await Routes['eau/nouveau']();
    else if (route === 'eau' && params[0] === 'voir') await Routes['eau/voir'](decodeURIComponent(params[1] || ''));
    else view.innerHTML = `<div class="empty">Page introuvable. <a href="#/accueil">Accueil</a></div>`;
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="card"><h3>Erreur</h3><p class="muted">${esc(e.message)}</p></div>`;
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', router);

(function ensureThemeBtn() {
  const bar = $('#topbar');
  if (bar && !$('#btn-theme')) {
    const b = document.createElement('button');
    b.id = 'btn-theme';
    b.className = 'btn ghost';
    b.style.cssText = 'color:#fff;border-color:rgba(255,255,255,.4);padding:4px 10px';
    b.title = 'Thème sombre / clair';
    b.onclick = () => applyTheme(!document.documentElement.classList.contains('dark'));
    bar.appendChild(b);
  }
})();

initTheme();
router();
