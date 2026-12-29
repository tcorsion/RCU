/* PV d'inspection : affichage, signature, impression, export HTML */
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) +
         ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

/* tombstones pour la synchro : une suppression doit se propager aux autres appareils */
function markDeleted(id) {
  try {
    const l = JSON.parse(localStorage.getItem('cu_deleted') || '[]');
    l.push({ id, at: new Date().toISOString() });
    localStorage.setItem('cu_deleted', JSON.stringify(l));
  } catch (_) {}
}

const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      if (DB.db) return res(DB.db);
      const rq = indexedDB.open('chauffage-urbain', 3);
      rq.onupgradeneeded = () => {
        const db = rq.result;
        for (const s of ['inspections', 'projets', 'avancements', 'marquages']) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
        }
      };
      rq.onsuccess = () => { DB.db = rq.result; res(DB.db); };
      rq.onerror = () => rej(rq.error);
    });
  },
  async get(id) {
    const db = await DB.open();
    return new Promise((res, rej) => {
      const rq = db.transaction('inspections').objectStore('inspections').get(id);
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
  },
  async put(obj) {
    const db = await DB.open();
    return new Promise((res, rej) => {
      const tx = db.transaction('inspections', 'readwrite');
      tx.objectStore('inspections').put(obj);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  },
  async del(id) {
    const db = await DB.open();
    return new Promise((res, rej) => {
      const tx = db.transaction('inspections', 'readwrite');
      tx.objectStore('inspections').delete(id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }
};

function stats(r) {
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
  return { c, nc, na, todo };
}

const badge = s => s === 'C' ? '<span class="badge ok">Conforme</span>'
  : s === 'NC' ? '<span class="badge ko">NON CONFORME</span>'
  : s === 'NA' ? '<span class="badge na">N/A</span>' : '<span class="badge warn">Non renseigné</span>';

async function main() {
  const id = new URLSearchParams(location.search).get('id');
  if (!id) { view.innerHTML = '<p>Aucune inspection sélectionnée. <a href="index.html#/rapports">Retour aux rapports</a></p>'; return; }
  const r = await DB.get(id);
  if (!r) { view.innerHTML = '<p>Inspection introuvable. <a href="index.html#/rapports">Retour aux rapports</a></p>'; return; }
  const st = stats(r);
  const h = r.header || {};
  const verdict = st.nc > 0 ? '<span class="badge ko">AVIS DÉFAVORABLE — ' + st.nc + ' point(s) non conforme(s)</span>'
    : st.todo > 0 ? '<span class="badge warn">Inspection incomplète — ' + st.todo + ' point(s) non renseigné(s)</span>'
    : '<span class="badge ok">AVIS FAVORABLE — tous les points conformes</span>';

  view.innerHTML = `
    <div class="no-print btn-row" style="margin-bottom:14px">
      <button class="btn" id="btn-print">🖨 Imprimer / Enregistrer en PDF</button>
      <button class="btn secondary" id="btn-export">⬇ Exporter le PV (HTML)</button>
      <button class="btn ghost" id="btn-back">← Rapports</button>
      <button class="btn danger" id="btn-del">🗑 Supprimer</button>
    </div>

    <div class="card pv-head">
      <div class="pv-head-top">
        <div>
          <h2>PV d'inspection — Sous-station ${esc(h.type === 'HT' ? 'HT (≥ 110 °C)' : h.type === 'FROID' ? 'FROID (réseau de froid urbain)' : 'BT (< 110 °C)')}</h2>
          <p class="muted small">${esc(r.checklistTitle || '')}</p>
        </div>
        <div style="text-align:right">
          <div>${verdict}</div>
          <p class="small muted">Généré le ${fmtDate(r.updatedAt || r.createdAt)}</p>
        </div>
      </div>
      <table class="pv">
        <tr><th>Site / Installation</th><td>${esc(h.site || '—')}</td>
            <th>Repère SST</th><td>${esc(h.sst || '—')}</td></tr>
        <tr><th>Date de l'inspection</th><td>${fmtDate(h.date)}</td>
            <th>Vérificateur</th><td>${esc(h.technicien || '—')}</td></tr>
        <tr><th>Type</th><td colspan="3">${h.type === 'HT' ? 'HT — température ≥ 110 °C' : h.type === 'FROID' ? 'FROID — réseau de froid urbain' : 'BT — température < 110 °C'}</td></tr>
        <tr><th>Bilan</th><td colspan="3">
          <span class="badge ok">${st.c} conforme(s)</span>
          <span class="badge ko">${st.nc} non conforme(s)</span>
          <span class="badge na">${st.na} N/A</span>
          ${st.todo ? `<span class="badge warn">${st.todo} non renseigné(s)</span>` : ''}
        </td></tr>
      </table>
    </div>

    <div class="card">
      <h3>Check-list de contrôle</h3>
      <table class="pv">
        <tr><th style="width:44%">Point de contrôle</th><th style="width:14%">Résultat</th><th>Observations / photos</th></tr>
        ${r.checklist.categories.map(cat => `
          <tr><th colspan="3" style="background:var(--orange-light)">${esc(cat.name)}</th></tr>
          ${cat.points.map(p => {
            const a = r.answers?.[p.id] || {};
            const applies = !p.types || p.types.includes(h.type) || p.types.includes('ALL');
            if (!applies) return '';
            return `<tr>
              <td>${esc(p.label)}${p.reg ? `<br><span class="small muted">📖 ${esc(p.reg)}</span>` : ''}</td>
              <td>${badge(a.status)}</td>
              <td>${a.obs ? esc(a.obs) : '<span class="muted">—</span>'}
                ${a.photos?.length ? `<div class="pv-photos">${a.photos.map(ph => `<img src="${ph}">`).join('')}</div>` : ''}
              </td>
            </tr>`;
          }).join('')}
        `).join('')}
      </table>
    </div>

    <div class="card">
      <h3>Signatures</h3>
      <div class="grid2">
        <div>
          <p class="small muted"><strong>Vérificateur</strong>${r.signature ? '' : ' — signe ci-dessous (doigt ou souris)'}</p>
          ${r.signature
            ? `<img src="${r.signature}" alt="signature vérificateur" style="max-width:100%;border:1px solid var(--line);border-radius:8px">`
            : `<div class="no-print"><canvas class="sig-canvas" id="sig1"></canvas>
         <div class="btn-row"><button class="btn secondary" id="sig1-clear">Effacer</button></div></div>`}
          <p class="small muted">${esc(h.technicien || '____________________')}</p>
        </div>
        <div>
          <p class="small muted"><strong>Exploitant / MOA</strong> (contre-signature)${r.signature2 ? '' : ' — signe ci-dessous'}</p>
          ${r.signature2
            ? `<img src="${r.signature2}" alt="contre-signature" style="max-width:100%;border:1px solid var(--line);border-radius:8px">`
            : `<div class="no-print"><canvas class="sig-canvas" id="sig2"></canvas>
         <div class="btn-row"><button class="btn secondary" id="sig2-clear">Effacer</button></div></div>`}
          <p class="small muted">nom : ____________________</p>
        </div>
      </div>
      <div class="no-print btn-row" style="margin-top:8px"><button class="btn" id="sig-save">💾 Enregistrer les signatures</button></div>
      <p class="small muted">Fait le ${fmtDate(h.date || r.updatedAt)}</p>
    </div>
  `;

  $('#btn-print').onclick = () => window.print();
  $('#btn-back').onclick = () => location.href = 'index.html#/rapports';
  $('#btn-del').onclick = async () => {
    if (confirm('Supprimer définitivement cette inspection ?')) {
      await DB.del(r.id);
      markDeleted(r.id);
      location.href = 'index.html#/rapports';
    }
  };
  $('#btn-export').onclick = () => {
    const html = '<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>PV ' + esc(r.id) + '</title>' +
      '<style>body{font-family:Segoe UI,Arial,sans-serif;margin:24px;color:#1c1917}table{border-collapse:collapse;width:100%;font-size:.85rem}td,th{border:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}h2{color:#9a3412}h3{color:#c2410c;margin-bottom:6px}.card{border:1px solid #e7e5e4;border-radius:12px;padding:14px 16px;margin-bottom:14px}.badge{display:inline-block;font-size:.72rem;font-weight:700;padding:2px 9px;border-radius:999px;margin-right:4px}.ok{background:#dcfce7;color:#15803d}.ko{background:#fee2e2;color:#b91c1c}.na{background:#e7e5e4;color:#57534e}.warn{background:#fef3c7;color:#b45309}.muted{color:#78716c}.small{font-size:.78rem}.pv-photos{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}.pv-photos img{width:110px;height:110px;object-fit:cover;border-radius:8px;border:1px solid #ddd}</style></head><body>' +
      view.innerHTML.replace(/<div class="no-print[^"]*"[\s\S]*?<\/div>\s*<\/div>/g, '') +
      '</body></html>';
    const blob = new Blob([html], { type: 'text/html' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'PV_' + (h.site || 'SST').replace(/[^a-z0-9]+/gi, '_') + '_' + (h.sst || r.id) + '.html';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // signature tactile
  // deux pads de signature : vérificateur (sig1) + exploitant/MOA (sig2)
  function initSig(canvasId, clearId) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      canvas.width = rect.width * devicePixelRatio;
      canvas.height = rect.height * devicePixelRatio;
      ctx.scale(devicePixelRatio, devicePixelRatio);
      ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.strokeStyle = '#1c1917';
    };
    resize();
    let drawing = false;
    const pos = e => {
      const rect = canvas.getBoundingClientRect();
      const t = e.touches ? e.touches[0] : e;
      return { x: t.clientX - rect.left, y: t.clientY - rect.top };
    };
    const start = e => { drawing = true; const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); e.preventDefault(); };
    const move = e => { if (!drawing) return; const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); e.preventDefault(); };
    const end = () => drawing = false;
    canvas.addEventListener('mousedown', start); canvas.addEventListener('mousemove', move);
    window.addEventListener('mouseup', end);
    canvas.addEventListener('touchstart', start, { passive: false }); canvas.addEventListener('touchmove', move, { passive: false });
    canvas.addEventListener('touchend', end);
    document.getElementById(clearId).onclick = () => { const rect = canvas.getBoundingClientRect(); ctx.clearRect(0, 0, rect.width, rect.height); };
    return () => canvas.toDataURL('image/png');
  }
  const s1 = initSig('sig1', 'sig1-clear');
  const s2 = initSig('sig2', 'sig2-clear');
  const saveBtn = $('#sig-save');
  if (saveBtn) saveBtn.onclick = async () => {
    if (s1) r.signature = s1();
    if (s2) r.signature2 = s2();
    r.updatedAt = new Date().toISOString();
    await DB.put(r);
    main();
  };
}

main();
