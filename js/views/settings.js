// Settings: backup/restore, AI key, storage, version, danger zone (#/settings)
import { exportAll, importAll, countAll, getUndoInfo, undoLastRestore, getSettings, saveSettings, requestPersist, eraseAll } from '../db.js';
import { parseBackupText, checkBackup, countRecords, compareCounts, restoreErrorText, MAX_BACKUP_BYTES } from '../backup.js';
import { openSheet } from '../sheet.js';
import { esc, fmtNum, toISODate } from '../format.js';
import { BUILD_ID, checkForUpdate } from '../app.js';
import { getMapStatus, downloadMap, deleteMap } from '../mapcache.js';
import { MODELS, DEFAULT_MODEL, KEY_TEST_URL, buildHeaders, buildKeyTestRequest } from '../ai.js';

const toast = (message) => window.dispatchEvent(new CustomEvent('hb:toast', { detail: { message } }));

let cleanup = null;
let savedKey = ''; // kept in memory only so "Test key" works without re-pasting

function keyStatus(key) {
  return key ? `Key saved (ends in …${key.slice(-4)})` : 'No key saved yet.';
}
export function destroy() { if (cleanup) cleanup(); cleanup = null; }

function whenText(iso) {
  const d = new Date(iso);
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} at ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

function lastBackupText(iso) {
  return iso ? `Last backup: ${whenText(iso)}` : 'No backup yet.';
}

// The "what will change" table: what is on the phone now against what it will be.
function changeTable({ rows }, afterHead) {
  const cell = 'padding:8px 0 8px 10px;text-align:right;border-bottom:1px solid var(--border)';
  const side = 'padding:8px 0;text-align:left;font-weight:400;border-bottom:1px solid var(--border)';
  const words = (r) => (r.kept ? '<span class="muted">Kept as is</span>' : r.store === 'settings' ? (r.after ? 'Replaced' : 'Defaults') : `<b>${r.after}</b>`);
  return `<table style="width:100%;border-collapse:collapse;margin:12px 0">
    <thead class="small muted"><tr><th scope="col" style="${side}"></th><th scope="col" style="${cell}">Phone now</th><th scope="col" style="${cell}">${esc(afterHead)}</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><th scope="row" style="${side}">${esc(r.label)}</th><td style="${cell}">${r.store === 'settings' ? (r.before ? 'Yes' : 'None') : r.before}</td><td style="${cell}">${words(r)}</td></tr>`).join('')}</tbody></table>
    ${rows.some((r) => r.kept) ? '<p class="small muted">"Kept as is" means the file has nothing usable for that part, so your phone\'s copy stays.</p>' : ''}`;
}

const warnings = ({ emptied }) => emptied.map((t) => `<p class="error" style="margin:0 0 8px">${esc(t)}</p>`).join('');

const MAX_NOTES = 50; // a badly damaged file could have thousands
function notesHtml(notes) {
  if (!notes.length) return '';
  const more = notes.length - MAX_NOTES;
  return `<h3>Fixed or left out (${notes.length})</h3>
    <ul class="small" style="padding-left:20px;margin:6px 0 12px;overflow-wrap:anywhere">${notes.slice(0, MAX_NOTES).map((n) => `<li>${esc(n)}</li>`).join('')}${more > 0 ? `<li>And ${more} more.</li>` : ''}</ul>`;
}

async function storageText() {
  let used = 'unknown';
  let persisted = 'unknown';
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      used = `${fmtNum((est.usage || 0) / 1048576, 1)} MB`;
    }
    if (navigator.storage && navigator.storage.persisted) persisted = (await navigator.storage.persisted()) ? 'protected' : 'not protected';
  } catch { /* leave as unknown */ }
  return { used, persisted };
}

export async function render(container) {
  const settings = await getSettings();
  savedKey = settings.apiKey || '';
  container.innerHTML = `
    <a class="back" href="#/more">← More</a>
    <h1>Settings</h1>

    <section class="card">
      <h2>Backup</h2>
      <p class="muted">Your data lives only on this phone. Download a backup now and then: share it to Files or AirDrop it to your Mac.</p>
      <button class="btn primary" id="backup">Download backup</button>
      <p class="muted small" id="last-backup">${esc(lastBackupText(settings.lastBackupAt))}</p>
      <h3>Restore</h3>
      <label class="btn file-btn">Choose backup file<input type="file" id="restore" accept="application/json,.json" hidden></label>
      <p class="muted small">You will see what is in the file before anything changes. Photos are not part of a backup.</p>
      <p class="error" id="restore-error" role="alert" hidden></p>
      <div id="undo-box" hidden>
        <h3>Undo last restore</h3>
        <p class="muted small" id="undo-text"></p>
        <button class="btn" id="undo">Undo last restore</button>
      </div>
    </section>

    <section class="card">
      <h2>AI photo ID</h2>
      <p class="small" id="key-status">${esc(keyStatus(settings.apiKey))}</p>
      <label class="field"><span>${settings.apiKey ? 'Replace key' : 'Anthropic API key'}</span>
        <input type="password" id="apikey" value="" placeholder="sk-ant-…" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      <div class="btn-row"><button class="btn" id="savekey">Save key</button><button class="btn" id="testkey">Test key</button><button class="btn danger" id="removekey"${settings.apiKey ? '' : ' hidden'}>Remove</button></div>
      <p class="small" id="key-msg" role="status" hidden></p>
      <label class="field" style="margin-top:14px"><span>Model</span>
        <select id="aimodel">${MODELS.map((m) => `<option value="${esc(m.id)}"${(settings.aiModel || DEFAULT_MODEL) === m.id ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select>
        <small class="hint" id="model-blurb">${esc((MODELS.find((m) => m.id === (settings.aiModel || DEFAULT_MODEL)) || MODELS[0]).blurb)}</small></label>
      <p class="muted small">The key is stored only on this phone and never shown again after saving. It is not included in backup files. It is sent to Anthropic, and nowhere else, when you identify a photo or test the key. Set a monthly spend limit in the Anthropic Console so a lost phone can't run up a bill.</p>
      <p class="muted small">Get a key: <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com → API Keys</a>. Add a few dollars of credit; ~200 photos ≈ $4 on the default model.</p>
    </section>

    <section class="card">
      <h2>Storage</h2>
      <p id="storage">Checking…</p>
      <button class="btn" id="persist">Protect my data</button>
      <p class="muted small">Asks the phone not to clear Home Base's data when space runs low. Adding the app to your Home Screen helps too.</p>
    </section>

    <section class="card">
      <h2>Map</h2>
      <p id="map-status">Checking…</p>
      <div class="btn-row"><button class="btn" id="map-download">Download map</button><button class="btn danger" id="map-delete" hidden>Delete</button></div>
      <p class="small muted" id="map-msg" role="status" hidden></p>
      <p class="muted small">The offline Henrico map is saved on this phone (about 49 MB). Re-download it to get newer map data. Downloading uses mobile data unless you are on Wi-Fi.</p>
    </section>

    <section class="card">
      <h2>App version</h2>
      <p>Home Base v${esc(BUILD_ID)}</p>
      <button class="btn" id="update">Check for update</button>
      <p class="muted small" id="update-msg"></p>
    </section>

    <section class="card danger-zone">
      <h2>Danger zone</h2>
      <p class="muted">Erase everything on this device: items, household, settings. Download a backup first.</p>
      <label class="field"><span>Type ERASE to confirm</span><input type="text" id="erase-text" autocapitalize="characters" autocomplete="off"></label>
      <button class="btn danger" id="erase" disabled>Erase all data</button>
    </section>`;

  const $ = (s) => container.querySelector(s);

  async function paintStorage() {
    const { used, persisted } = await storageText();
    const el = $('#storage');
    if (el) el.textContent = `Using ${used}. Storage is ${persisted}.`;
  }
  paintStorage();

  // ---------- restore and undo ----------
  let sheet = null; // the open confirm sheet, closed if the user leaves this screen
  const showError = (text) => {
    const el = $('#restore-error');
    if (el) { el.textContent = text; el.hidden = false; } else toast(text);
  };

  async function paintUndo() {
    let info = null;
    try { info = await getUndoInfo(); } catch { /* nothing to offer */ }
    const box = $('#undo-box');
    if (!box) return;
    box.hidden = !info;
    if (info) $('#undo-text').textContent = `This phone still has a copy of your data from just before the restore on ${whenText(info.savedAt)}.`;
  }
  paintUndo();

  // Ask, then run `work`. Reloads when it worked, so every screen shows the new data.
  function confirmSheet(html, { yes, busy, doneText, work }) {
    let running = false;
    sheet = openSheet(`${html}
      <div class="btn-row"><button type="button" class="btn" data-sheet="close">Cancel</button>
        <button type="button" class="btn danger" data-sheet="go">${esc(yes)}</button></div>`, {
      onClose: () => { sheet = null; },
      async onAction(name, close, btn) {
        if (name !== 'go' || running) return;
        running = true;
        for (const b of btn.parentElement.children) b.disabled = true;
        btn.textContent = busy;
        try {
          await work();
          close();
          toast(doneText);
          setTimeout(() => location.reload(), 500);
        } catch (ex) {
          close();
          showError(restoreErrorText(ex));
        }
      },
    });
    sheet.el.firstElementChild.scrollTop = 0; // opening focuses Cancel, which can scroll a long sheet down
  }

  async function chooseRestore(file) {
    if (file.size > MAX_BACKUP_BYTES) { showError('That file is too big to be a Home Base backup.'); return; }
    let text;
    try { text = await file.text(); } catch { showError('Your phone could not open that file. Try again.'); return; }
    const parsed = parseBackupText(text);
    const checked = parsed.error ? parsed : checkBackup(parsed.obj);
    if (checked.error) { showError(checked.error); return; }
    let now; let undo;
    try { [now, undo] = await Promise.all([countAll(), getUndoInfo()]); } catch (ex) { showError(restoreErrorText(ex)); return; }
    if (!container.isConnected || !$('#restore')) return; // left the screen while the file was loading
    const cmp = compareCounts(now, countRecords(checked.stores));
    confirmSheet(`<h2>Replace this phone's data?</h2>
      <p>Backup made: <b>${checked.exportedAt ? esc(whenText(checked.exportedAt)) : 'date unknown'}</b></p>
      ${changeTable(cmp, 'After restore')}
      ${warnings(cmp)}
      ${notesHtml(checked.notes)}
      <p class="small muted">A copy of what is on this phone now is saved first, so you can undo this in Settings.${undo ? ` It replaces the older undo copy from ${esc(whenText(undo.savedAt))}.` : ''} Your API key stays on this phone.</p>`, {
      yes: 'Replace my data', busy: 'Restoring…', doneText: 'Backup restored', work: () => importAll(parsed.obj),
    });
  }

  async function chooseUndo() {
    let now; let info;
    try { [now, info] = await Promise.all([countAll(), getUndoInfo()]); } catch (ex) { showError(restoreErrorText(ex)); return; }
    if (!info) { paintUndo(); return; }
    if (!$('#undo')) return;
    const cmp = compareCounts(now, info.counts);
    confirmSheet(`<h2>Undo the last restore?</h2>
      <p>This puts back your data from just before the restore on <b>${esc(whenText(info.savedAt))}</b>.</p>
      ${changeTable(cmp, 'After undo')}
      ${warnings(cmp)}
      <p class="error" style="margin:0">Anything you added or changed since then will be lost.</p>
      <p class="small muted">To keep it, tap Cancel and download a backup first. Your API key stays on this phone.</p>`, {
      yes: 'Undo restore', busy: 'Undoing…', doneText: 'Your earlier data is back', work: undoLastRestore,
    });
  }

  async function paintMap() {
    const st = await getMapStatus();
    const el = $('#map-status');
    if (!el) return;
    el.textContent = st.downloaded
      ? `Downloaded: ${fmtNum((st.size || 0) / 1e6, 1)} MB${st.savedAt ? `, saved ${new Date(st.savedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}.${st.outdated ? ' A newer map is available (bigger area and creeks): tap Update map.' : ''}`
      : 'Not downloaded yet.';
    $('#map-download').textContent = st.downloaded ? (st.outdated ? 'Update map' : 'Re-download map') : 'Download map';
    $('#map-delete').hidden = !st.downloaded;
  }
  paintMap();

  const onClick = async (e) => {
    const id = e.target.closest('button')?.id;
    if (id === 'backup') {
      try {
        const data = await exportAll();
        const text = JSON.stringify(data, null, 1);
        const name = `home-base-backup-${toISODate(new Date())}.json`;
        const file = new File([text], name, { type: 'application/json' });
        let shared = false;
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: 'Home Base backup' }); shared = true; } catch (err) {
            if (err && err.name === 'AbortError') return; // user closed the share sheet: no backup made
          }
        }
        if (!shared) {
          const url = URL.createObjectURL(file);
          const a = document.createElement('a');
          a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
        }
        const when = new Date().toISOString();
        await saveSettings({ lastBackupAt: when });
        $('#last-backup').textContent = lastBackupText(when);
        toast('Backup saved');
      } catch (err) { toast(`Backup failed: ${err.message}`); }
    } else if (id === 'undo') {
      $('#restore-error').hidden = true;
      if (!sheet) await chooseUndo();
    } else if (id === 'savekey') {
      const typed = $('#apikey').value.trim();
      if (!typed) { toast('Paste your key first'); return; }
      await saveSettings({ apiKey: typed });
      savedKey = typed;
      $('#apikey').value = '';
      $('#key-status').textContent = keyStatus(typed);
      $('#removekey').hidden = false;
      toast('Key saved');
    } else if (id === 'removekey') {
      if (!confirm('Remove the API key from this phone?')) return;
      await saveSettings({ apiKey: '' });
      savedKey = '';
      $('#key-status').textContent = keyStatus('');
      $('#removekey').hidden = true;
      toast('Key removed');
    } else if (id === 'testkey') {
      const msg = $('#key-msg');
      const key = $('#apikey').value.trim() || savedKey;
      msg.hidden = false; msg.className = 'small muted';
      if (!key) { msg.textContent = 'Paste your key above first.'; return; }
      if (navigator.onLine === false) { msg.textContent = 'You are offline. Try again with a connection.'; return; }
      msg.textContent = 'Testing…';
      try {
        const res = await fetch(KEY_TEST_URL, { // free: counts the tokens of one tiny message
          method: 'POST', headers: buildHeaders(key), body: JSON.stringify(buildKeyTestRequest($('#aimodel').value)),
        });
        if (res.ok) { msg.textContent = 'Key works ✓'; msg.className = 'small ok'; }
        else if (res.status === 401 || res.status === 403) { msg.textContent = 'Your API key was rejected. Check it in Settings.'; msg.className = 'small error'; }
        else {
          let detail = '';
          try { detail = (await res.json()).error.message; } catch { /* no body */ }
          msg.textContent = `Anthropic answered with an error (${res.status}). ${detail}`.trim(); msg.className = 'small error';
        }
      } catch {
        msg.textContent = "Couldn't reach Anthropic. Check your connection and try again."; msg.className = 'small error';
      }
    } else if (id === 'persist') {
      const ok = await requestPersist();
      toast(ok ? 'Storage protected' : 'The browser did not grant protection. Try adding the app to your Home Screen.');
      paintStorage();
    } else if (id === 'map-download') {
      const msg = $('#map-msg');
      const btn = $('#map-download');
      msg.hidden = false; msg.className = 'small muted'; btn.disabled = true;
      msg.textContent = 'Starting…';
      try {
        await downloadMap((done, total) => {
          if (msg.isConnected) msg.textContent = `Downloading… ${fmtNum(done / 1e6, 1)} of ${fmtNum(total / 1e6, 1)} MB`;
        });
        msg.textContent = 'Map saved ✓'; msg.className = 'small ok';
      } catch (err) {
        msg.textContent = err.message || 'The download failed. Try again.'; msg.className = 'small error';
      }
      btn.disabled = false;
      paintMap();
    } else if (id === 'map-delete') {
      if (!confirm('Delete the saved offline map from this phone? You can download it again later.')) return;
      await deleteMap();
      $('#map-msg').hidden = true;
      toast('Offline map deleted');
      paintMap();
    } else if (id === 'update') {
      $('#update-msg').textContent = 'Checking…';
      const r = await checkForUpdate();
      $('#update-msg').textContent = r.error ? r.error : r.latest === r.current ? 'You have the latest version.' : `Version ${r.latest} found. Updating… the app will offer to reload.`;
    } else if (id === 'erase') {
      if ($('#erase-text').value !== 'ERASE') return;
      try { await eraseAll(); } catch (ex) { toast(`Could not erase: ${ex.message}`); return; }
      try { sessionStorage.clear(); } catch { /* ignore */ }
      toast('All data erased');
      location.hash = '#/';
      setTimeout(() => location.reload(), 400);
    }
  };

  const onChange = async (e) => {
    if (e.target.id === 'aimodel') {
      await saveSettings({ aiModel: e.target.value });
      $('#model-blurb').textContent = (MODELS.find((m) => m.id === e.target.value) || MODELS[0]).blurb;
      toast('Model saved');
      return;
    }
    if (e.target.id !== 'restore' || !e.target.files.length) return;
    $('#restore-error').hidden = true;
    const file = e.target.files[0];
    e.target.value = ''; // so the same file can be chosen again
    if (!sheet) await chooseRestore(file);
  };

  const onInput = (e) => {
    if (e.target.id === 'erase-text') $('#erase').disabled = e.target.value !== 'ERASE';
  };

  container.addEventListener('click', onClick);
  container.addEventListener('change', onChange);
  container.addEventListener('input', onInput);
  cleanup = () => {
    if (sheet) sheet.close();
    container.removeEventListener('click', onClick);
    container.removeEventListener('change', onChange);
    container.removeEventListener('input', onInput);
  };
}
