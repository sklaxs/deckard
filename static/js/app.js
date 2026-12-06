/* Deckard — logique client (vanilla JS, aucune dependance) */
"use strict";

const BROWSER_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"]);
const MIN_PER_PAGE = 3, MAX_PER_PAGE = 7, MAX_PER_DOUBLE = 14;
const MAX_STARS = 5;  // note 0..5, alignee sur la note EXIF/XMP (xmp:Rating)
const UNASSIGNED_ID = "__unassigned__";  // pseudo-groupe « Non assignées »

let lb = { list: [], i: 0 };  // visionneuse (lightbox)

let state = { version: 1, root: "", groups: [], pages: [], photos: {} };
let ui = { selectedGroup: null, selectedPage: null, filter: "", starFilter: 0 };
let saveTimer = null;

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || "GET",
    headers: { "Content-Type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
  return data;
}

function toast(msg, isError = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error" : "");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), 4200);
}

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}

async function saveNow() {
  clearTimeout(saveTimer);
  try {
    // on n'envoie que l'etat utile (l'historique a ete retire)
    await api("/api/state", { method: "POST", body: {
      root: state.root, groups: state.groups, pages: state.pages,
      photos: state.photos, texts: state.texts || {} } });
  } catch (e) {
    toast("Échec de la sauvegarde : " + e.message, true);
  }
}

function pushHistory() { /* historique retire a la demande : no-op */ }

/* ---------------- helpers metier ---------------- */

const groupById = (id) => state.groups.find((g) => g.id === id);
const pageById = (id) => state.pages.find((p) => p.id === id);
const photoRec = (id) => state.photos[id] || {};
const groupPhotos = (gid) => Object.keys(state.photos).filter((p) => photoRec(p).groupId === gid);
const groupPages = (gid) => state.pages.filter((p) => p.groupId === gid).sort((a, b) => a.order - b.order);
const unassignedInGroup = (gid) =>
  groupPhotos(gid).filter((p) => !state.pages.some((pg) => pg.photos.includes(p)));
const allUnassigned = () =>
  Object.keys(state.photos).filter((p) => !state.pages.some((pg) => pg.photos.includes(p)));
const starOk = (p) => !ui.starFilter || (photoRec(p).interest || 0) >= ui.starFilter;
const nameOk = (p) => !ui.filter || p.toLowerCase().includes(ui.filter.toLowerCase());
// photos non assignées, filtrées (texte + note) ; gid null = vue globale « Non assignées »
const unassignedFiltered = (gid) =>
  sortedByDate(gid ? unassignedInGroup(gid) : allUnassigned()).filter((p) => starOk(p) && nameOk(p));
const sortedByDate = (ids) =>
  [...ids].sort((a, b) => String(photoRec(a).date || "").localeCompare(String(photoRec(b).date || "")) || a.localeCompare(b));
const extOf = (p) => (p.lastIndexOf(".") >= 0 ? p.slice(p.lastIndexOf(".")).toLowerCase() : "");
const imgUrl = (p) => "/api/image?path=" + encodeURIComponent(p);
const pageMax = (pg) => (pg.double ? MAX_PER_DOUBLE : MAX_PER_PAGE);

function countClass(n, pg) {
  if (n < MIN_PER_PAGE) return "bad";
  if (n > pageMax(pg)) return "bad";
  return "ok";
}

// un item de page est soit un chemin de photo (string), soit {textId} (tuile de texte)
const isTextItem = (it) => typeof it === "object" && it !== null && !!it.textId;
const sameItem = (a, b) =>
  isTextItem(a) && isTextItem(b) ? a.textId === b.textId : a === b;
const textOf = (it) => (state.texts || {})[it.textId] || "";
const usedTextIds = () =>
  new Set(state.pages.flatMap((p) => p.photos.filter(isTextItem).map((i) => i.textId)));
const unassignedTexts = () =>
  Object.keys(state.texts || {}).filter((id) => !usedTextIds().has(id));

function removeItemFromPages(item) {
  for (const pg of state.pages) {
    const i = pg.photos.findIndex((x) => sameItem(x, item));
    if (i >= 0) pg.photos.splice(i, 1);
  }
}

function removeFromPages(pid) { removeItemFromPages(pid); }

function movePhotoToGroup(pid, gid) {
  removeFromPages(pid);
  state.photos[pid].groupId = gid;
}

function addItemToPage(item, pageId) {
  const pg = pageById(pageId);
  if (!pg) return;
  if (pg.photos.some((x) => sameItem(x, item))) return;
  if (pg.photos.length >= pageMax(pg)) {
    // surcharge autorisee au-dela de la limite (7, ou 14 en double page)
    toast("Surcharge autorisée : « " + pg.title + " » passe à " + (pg.photos.length + 1) +
      " éléments (max conseillé " + pageMax(pg) + (pg.double ? ", double page" : "") + ").");
  }
  removeItemFromPages(item);
  pg.photos.push(item);
  saveSoon(); render();
}

function addToPage(pid, pageId) { addItemToPage(pid, pageId); }

function removeFromPage(pid) {
  removeItemFromPages(pid);
  saveSoon(); render();
}

let mergeSrc = null;
let movePid = null;

function openMoveModal(pid) {
  movePid = pid;
  const groups = [...state.groups].sort((a, b) => a.order - b.order);
  if (!groups.length) { toast("Aucun groupe — créez-en un d'abord.", true); return; }
  $("#moveSub").textContent = "Déplacer « " + pid + " » vers le groupe :";
  $("#moveList").innerHTML = groups.map((g, i) =>
    '<label class="merge-item' + (i === 0 ? " selected" : "") + '">' +
    '<input type="radio" name="moveTarget" value="' + esc(g.id) + '"' + (i === 0 ? " checked" : "") + '>' +
    '<span class="mi-name">' + esc(g.name) + '</span>' +
    '<span class="mi-count">' + groupPhotos(g.id).length + ' 📷</span></label>'
  ).join("");
  $("#moveList").querySelectorAll(".merge-item").forEach((el) => {
    el.addEventListener("click", () => {
      $("#moveList").querySelectorAll(".merge-item").forEach((x) => x.classList.remove("selected"));
      el.classList.add("selected");
      el.querySelector("input").checked = true;
    });
  });
  $("#moveModal").classList.remove("hidden");
}

function closeMoveModal() {
  $("#moveModal").classList.add("hidden");
  movePid = null;
}

function openMergeModal(srcId) {
  const src = groupById(srcId);
  if (!src) return;
  mergeSrc = srcId;
  const others = [...state.groups].sort((a, b) => a.order - b.order).filter((g) => g.id !== srcId);
  if (!others.length) { toast("Aucun autre groupe à fusionner.", true); return; }
  $("#mergeSub").textContent = "Fusionner « " + src.name + " » (" + groupPhotos(srcId).length +
    " photos, " + groupPages(srcId).length + " pages) avec :";
  $("#mergeList").innerHTML = others.map((g, i) =>
    '<label class="merge-item' + (i === 0 ? " selected" : "") + '">' +
    '<input type="radio" name="mergeTarget" value="' + esc(g.id) + '"' + (i === 0 ? " checked" : "") + '>' +
    '<span class="mi-name">' + esc(g.name) + '</span>' +
    '<span class="mi-count">' + groupPhotos(g.id).length + " 📷 · " + groupPages(g.id).length + " 📄</span></label>"
  ).join("");
  $("#mergeList").querySelectorAll(".merge-item").forEach((el) => {
    el.addEventListener("click", () => {
      $("#mergeList").querySelectorAll(".merge-item").forEach((x) => x.classList.remove("selected"));
      el.classList.add("selected");
      el.querySelector("input").checked = true;
    });
  });
  $("#mergeName").value = src.name;  // nom du groupe actuel par défaut, renommable
  $("#mergeModal").classList.remove("hidden");
  const nameInput = $("#mergeName");
  nameInput.focus();
  nameInput.select();
}

function closeMergeModal() {
  $("#mergeModal").classList.add("hidden");
  mergeSrc = null;
}

function mergeGroups(srcId, dstId, newName) {
  const src = groupById(srcId), dst = groupById(dstId);
  if (!src || !dst || srcId === dstId) return;
  const nPhotos = groupPhotos(srcId).length;
  const srcPages = state.pages.filter((p) => p.groupId === srcId);
  const oldDstName = dst.name;
  for (const pid of Object.keys(state.photos)) {
    if (state.photos[pid].groupId === srcId) state.photos[pid].groupId = dstId;
  }
  const dstPages = groupPages(dstId);
  let order = dstPages.length ? Math.max(...dstPages.map((p) => p.order)) + 1 : 0;
  for (const pg of srcPages) { pg.groupId = dstId; pg.order = order++; }
  state.groups = state.groups.filter((g) => g.id !== srcId);
  if (newName && newName.trim()) dst.name = newName.trim();
  if (ui.selectedGroup === srcId) {
    ui.selectedGroup = dstId;
    const pages = groupPages(dstId);
    ui.selectedPage = pages.length ? pages[0].id : null;
  }
  saveSoon(); render();
  toast("Fusion effectuée : « " + src.name + " » + « " + oldDstName + " » → « " + dst.name +
    " » (" + nPhotos + " photos, " + srcPages.length + " pages déplacées).");
}

function removeFromPage(pid) {
  const pg = state.pages.find((p) => p.photos.includes(pid));
  removeFromPages(pid);
  pushHistory("retirer-page", pid + (pg ? " retirée de « " + pg.title + " »" : ""));
  saveSoon(); render();
}

function newPage(gid) {
  const pages = groupPages(gid);
  const pg = {
    id: "p_" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
    groupId: gid, title: "Page " + (pages.length + 1), double: false,
    order: pages.length, photos: [],
  };
  state.pages.push(pg);
  ui.selectedPage = pg.id;
  pushHistory("creer-page", "Nouvelle page « " + pg.title + " » dans « " + (groupById(gid) || {}).name + " »");
  saveSoon(); render();
}

function autoDistribute(gid) {
  const free = sortedByDate(unassignedInGroup(gid));
  if (free.length < MIN_PER_PAGE) { toast("Pas assez de photos non assignées (" + free.length + ")", true); return; }
  const chunks = [];
  for (let i = 0; i < free.length; i += 5) chunks.push(free.slice(i, i + 5));
  if (chunks.length > 1 && chunks[chunks.length - 1].length < MIN_PER_PAGE) {
    const last = chunks.pop();
    chunks[chunks.length - 1].push(...last);
  }
  const base = state.pages.filter((p) => p.groupId === gid).length;
  chunks.forEach((chunk, i) => {
    const pg = {
      id: "p_" + Date.now().toString(36) + "_" + i,
      groupId: gid, title: "Page " + (base + i + 1), double: false,
      order: base + i, photos: chunk,
    };
    state.pages.push(pg);
  });
  pushHistory("auto-repartir", chunks.length + " page(s) créée(s) dans « " + (groupById(gid) || {}).name + " » (" + free.length + " photos)");
  saveSoon(); render();
}

function movePage(pageId, dir) {
  const pages = groupPages(state.pages.find((p) => p.id === pageId).groupId);
  const i = pages.findIndex((p) => p.id === pageId);
  const j = i + dir;
  if (j < 0 || j >= pages.length) return;
  [pages[i].order, pages[j].order] = [pages[j].order, pages[i].order];
  saveSoon(); render();
}

/* ---------------- rendu ---------------- */

function render() {
  renderStats();
  renderSidebar();
  renderMain();
}

function renderStats() {
  const total = Object.keys(state.photos).length;
  const assigned = state.pages.reduce((n, p) => n + p.photos.length, 0);
  const stars = Object.values(state.photos).filter((p) => p.interest > 0).length;
  const covers = Object.values(state.photos).filter((p) => p.cover).length;
  $("#statsBar").innerHTML =
    "<span>📁 <b>" + esc(state.root || "—") + "</b></span>" +
    "<span>🖼 <b>" + total + "</b> photos</span>" +
    "<span>🗂 <b>" + state.groups.length + "</b> groupes</span>" +
    "<span>📄 <b>" + state.pages.length + "</b> pages</span>" +
    "<span>💬 <b>" + Object.keys(state.texts || {}).length + "</b> textes</span>" +
    "<span>✅ <b>" + assigned + "</b> assignées</span>" +
    "<span>★ <b>" + stars + "</b> grand intérêt</span>" +
    "<span>📘 <b>" + covers + "</b> couverture</span>" +
    "<span>📗 <b>" + Object.values(state.photos).filter((p) => p.backCover).length + "</b> 4ème couv.</span>";
}

function renderSidebar() {
  const sb = $("#sidebar");
  const groups = [...state.groups].sort((a, b) => a.order - b.order);
  const matchesFilters = (p) => starOk(p) && nameOk(p);
  const allU = allUnassigned();
  let html = '<div class="side-title">Vue</div>';
  html += '<div class="group-item' + (ui.selectedGroup === UNASSIGNED_ID ? " active" : "") +
    '" data-gid="' + UNASSIGNED_ID + '">' +
    '<span class="grip">📥</span><span class="gname">Non assignées</span>' +
    '<span class="gcount">' + allU.filter(matchesFilters).length + '/' + allU.length + '</span></div>';
  html += '<div class="side-title">Groupes (chronologie)</div>';
  for (const g of groups) {
    const gp = groupPhotos(g.id);
    const active = g.id === ui.selectedGroup ? " active" : "";
    html += '<div class="group-item' + active + '" draggable="true" data-gid="' + esc(g.id) + '">' +
      '<span class="grip">⠿</span>' +
      '<span class="gname" title="double-clic pour renommer">' + esc(g.name) + '</span>' +
      '<button class="gmerge" data-gid="' + esc(g.id) + '" title="Fusionner ce groupe dans un autre">🔀</button>' +
      '<span class="gcount" title="photos répondant au filtre / total">' +
      gp.filter(matchesFilters).length + '/' + gp.length + '</span></div>';
  }
  html += '<div class="side-actions"><button class="btn btn-small" id="newGroupBtn">+ Nouveau groupe</button></div>';

  const coverPanel = (title, icon, key, imgCls, hint) => {
    const ids = Object.keys(state.photos).filter((p) => state.photos[p][key]);
    let h = '<div class="cover-panel" data-coverkey="' + key + '" title="Glissez une photo ici pour la mettre en ' + title + '"><h3>' + icon + ' ' + title + ' (' + ids.length + ')</h3>';
    if (!ids.length) {
      h += '<p class="cover-empty">' + hint + '</p>';
    } else {
      h += '<div class="cover-thumbs">';
      for (const pid of sortedByDate(ids)) {
        h += '<img class="' + imgCls + '" src="' + imgUrl(pid) + '" title="' + esc(pid) + '" data-pid="' + esc(pid) + '">';
      }
      h += '</div>';
    }
    return h + '</div>';
  };
  html += coverPanel("1ère de couverture", "📘", "cover", "",
    "Aucune photo « 1ère de couverture ». Cliquez sur 📘 sur une photo, ou glissez-la ici.");
  html += coverPanel("4ème de couverture", "📗", "backCover", "back",
    "Aucune photo « 4ème de couverture ». Cliquez sur 📗 sur une photo, ou glissez-la ici.");
  sb.innerHTML = html;

  sb.querySelectorAll(".group-item").forEach((el) => {
    const gid = el.dataset.gid;
    const isPseudo = gid === UNASSIGNED_ID;
    if (!isPseudo) el.setAttribute("draggable", "true");
    el.addEventListener("click", () => {
      ui.selectedGroup = gid;
      if (isPseudo) {
        ui.selectedPage = null;
      } else {
        const pages = groupPages(gid);
        ui.selectedPage = pages.length ? pages[0].id : null;
      }
      render();
    });
    el.addEventListener("dblclick", (e) => {
      if (isPseudo || !e.target.classList.contains("gname")) return;
      const g = groupById(gid);
      gmPrompt("✏️ Renommer le groupe", "Nouveau nom du groupe « " + g.name + " » :", g.name, (name) => {
        if (name && name.trim() && name.trim() !== g.name) {
          g.name = name.trim();
          saveSoon(); render();
        }
      });
    });
    el.addEventListener("dragstart", (e) => {
      if (isPseudo) { e.preventDefault(); return; }
      e.dataTransfer.setData("application/x-deckard-group", gid);
      e.dataTransfer.effectAllowed = "move";
    });
    el.addEventListener("dragover", (e) => {
      if (e.dataTransfer.types.includes("application/x-deckard-photo") ||
          e.dataTransfer.types.includes("application/x-deckard-group")) {
        e.preventDefault();
        el.classList.add("drag-over");
      }
    });
    el.addEventListener("dragleave", () => el.classList.remove("drag-over"));
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      el.classList.remove("drag-over");
      const gDrag = e.dataTransfer.getData("application/x-deckard-group");
      if (!isPseudo && gDrag && gDrag !== gid) {
        const from = groupById(gDrag);
        const to = groupById(gid);
        from.order = to.order - 0.5;
        state.groups.sort((a, b) => a.order - b.order).forEach((g, i) => (g.order = i));
        saveSoon(); render();
        return;
      }
      const raw = e.dataTransfer.getData("application/x-deckard-photo");
      if (raw) {
        const pid = JSON.parse(raw).photo;
        if (isPseudo) {
          // déposer sur « Non assignées » = retirer la photo de sa page
          if (state.pages.some((pg) => pg.photos.includes(pid))) { removeFromPage(pid); render(); }
        } else if (photoRec(pid).groupId !== gid) {
          movePhotoToGroup(pid, gid); render();
        }
      }
    });
  });

  sb.querySelectorAll(".gmerge").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      openMergeModal(b.dataset.gid);
    });
  });

  $("#newGroupBtn").addEventListener("click", () => {
    gmPrompt("➕ Nouveau groupe", "Nom du nouveau groupe :", "", (name) => {
      if (!name || !name.trim()) return;
      const g = { id: "g_" + Date.now().toString(36), name: name.trim(), order: state.groups.length };
      state.groups.push(g);
      saveSoon(); render();
      toast("Groupe « " + g.name + " » créé.");
    });
  });

  sb.querySelectorAll(".cover-thumbs img").forEach((img) => {
    img.addEventListener("click", () => {
      const gid = photoRec(img.dataset.pid).groupId;
      ui.selectedGroup = gid;
      render();
      $("#main").scrollTop = 0;
    });
  });

  // glisser-déposer une photo sur un panneau de couverture = la cocher (recto/verso)
  sb.querySelectorAll(".cover-panel").forEach((panel) => {
    const key = panel.dataset.coverkey;
    panel.addEventListener("dragover", (e) => {
      if (e.dataTransfer.types.includes("application/x-deckard-photo")) {
        e.preventDefault();
        panel.classList.add("drag-over");
      }
    });
    panel.addEventListener("dragleave", () => panel.classList.remove("drag-over"));
    panel.addEventListener("drop", (e) => {
      e.preventDefault();
      panel.classList.remove("drag-over");
      const raw = e.dataTransfer.getData("application/x-deckard-photo");
      if (!raw) return;
      const pid = JSON.parse(raw).photo;
      if (!state.photos[pid]) return;
      state.photos[pid][key] = true;
      saveSoon(); render();
      toast((key === "cover" ? "📘 " : "📗 ") + pid.split("/").pop() + " → " +
        (key === "cover" ? "1ère de couverture" : "4ème de couverture") + ".");
    });
  });
}

function photoCard(pid, ctx) {
  const rec = photoRec(pid);
  const ext = extOf(pid);
  const canRender = BROWSER_EXT.has(ext);
  const cls = ["photo-card"];
  if (rec.cover) cls.push("covered");
  if (rec.backCover) cls.push("backcovered");
  if (ctx === "page") cls.push("in-page");
  const badges =
    '<div class="badge-row">' +
    // badge étoiles toujours présent et cliquable : 0 = étoile blanche, sinon ★ dorées
    '<span class="badge star badge-stars' + (rec.interest ? "" : " empty") + '" title="Note 0–5 — cliquez pour la faire évoluer (écrit la note EXIF/XMP du JPEG)">' +
    "★".repeat(Math.max(1, rec.interest || 0)) + '</span>' +
    '</div>';
  const quick =
    '<div class="quick-actions">' +
    '<button class="qa-btn qa-preview" title="Aperçu pleine taille (🔍)">🔍</button>' +
    '<button class="qa-btn qa-cover" title="Couverture (recto)">📘</button>' +
    '<button class="qa-btn qa-backcover" title="4ème de couverture (verso)">📗</button>' +
    '</div>';
  const inner = canRender
    ? '<img loading="lazy" src="' + imgUrl(pid) + '" alt="">'
    : '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:26px">🎞️</div>';
  return '<div class="' + cls.join(" ") + '" draggable="true" data-pid="' + esc(pid) + '" data-ctx="' + ctx + '" title="' +
    esc(pid + (rec.date ? " — " + rec.date : "") + (rec.note ? " — 💬 " + rec.note : "")) + '">' + inner + badges + quick +
    '<div class="pname">' + esc(pid.split("/").pop()) + (rec.date ? " · " + esc(rec.date.slice(0, 10)) : "") + '</div></div>';
}

async function cycleInterest(pid) {
  const rec = state.photos[pid];
  if (!rec) return;
  const newVal = ((rec.interest || 0) + 1) % (MAX_STARS + 1);
  let fileWritten = false;
  try {
    const r = await api("/api/rate", { method: "POST", body: { path: pid, interest: newVal } });
    rec.interest = r.interest;
    fileWritten = r.fileWritten;
  } catch (err) {
    rec.interest = newVal;  // repli : note interne seulement
    toast("Note non écrivable dans le fichier (" + err.message + ") — enregistrée dans le projet.", true);
  }
  if (fileWritten && newVal > 0) toast("★".repeat(newVal) + " écrit dans la note EXIF/XMP du fichier.");
  saveSoon(); render();
}

function bindPhotoCard(el) {
  const pid = el.dataset.pid;
  const ctx = el.dataset.ctx;
  el.addEventListener("click", (e) => {
    if (e.target.closest(".quick-actions") || e.target.closest(".badge-stars")) return;
    if (ctx === "unassigned") {
      if (ui.selectedGroup === UNASSIGNED_ID) { openMoveModal(pid); return; }
      if (!ui.selectedPage || !pageById(ui.selectedPage) || pageById(ui.selectedPage).groupId !== ui.selectedGroup) {
        toast("Sélectionnez d'abord une page (cliquez sur sa carte).", true);
        return;
      }
      addToPage(pid, ui.selectedPage);
    } else {
      removeFromPage(pid);
    }
  });
  el.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("application/x-deckard-photo", JSON.stringify({ photo: pid, ctx }));
    e.dataTransfer.effectAllowed = "move";
    el.classList.add("dragging");
  });
  el.addEventListener("dragend", () => el.classList.remove("dragging"));
  // le badge d'étoiles (haut à gauche) fait évoluer la note au clic
  const starBadge = el.querySelector(".badge-stars");
  if (starBadge) starBadge.addEventListener("click", (e) => {
    e.stopPropagation();
    cycleInterest(pid);
  });
  const prevBtn = el.querySelector(".qa-preview");
  if (prevBtn) prevBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    let list;
    if (ctx === "page") {
      const pg = state.pages.find((p) => p.photos.includes(pid));
      list = pg ? pg.photos.slice() : [pid];
    } else {
      const base = ui.selectedGroup === UNASSIGNED_ID ? allUnassigned() : unassignedInGroup(ui.selectedGroup);
      list = sortedByDate(base).filter((p) => starOk(p) && nameOk(p));
      if (!list.includes(pid)) list = [pid];
    }
    openLightbox(list, Math.max(0, list.indexOf(pid)));
  });
  const coverBtn = el.querySelector(".qa-cover");
  if (coverBtn) coverBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const rec = state.photos[pid];
    rec.cover = !rec.cover;
    saveSoon(); render();
  });
  const backBtn = el.querySelector(".qa-backcover");
  if (backBtn) backBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const rec = state.photos[pid];
    rec.backCover = !rec.backCover;
    saveSoon(); render();
  });
}

/* ---------------- tuiles de texte (💬) ---------------- */

function textCard(id, ctx) {
  const txt = (state.texts || {})[id] || "";
  return '<div class="photo-card tile-text" draggable="true" data-textid="' + esc(id) + '" data-ctx="' + ctx + '" title="' + esc(txt) + '">' +
    '<div class="tile-text-body">' + esc(txt) + '</div>' +
    '<div class="quick-actions">' +
    '<button class="qa-btn qa-edit" title="Éditer le texte">…</button>' +
    '<button class="qa-btn qa-del" title="Supprimer ce texte">🗑</button>' +
    '</div></div>';
}

function bindTextCard(el) {
  const id = el.dataset.textid;
  const ctx = el.dataset.ctx;
  el.addEventListener("click", (e) => {
    if (e.target.closest(".quick-actions")) return;
    if (ctx === "page") {
      // même comportement qu'une image : le texte retourne dans « Photos non assignées »
      removeItemFromPages({ textId: id });
      saveSoon(); render();
      toast("💬 Texte remis dans « Photos non assignées ».");
    } else {
      if (ui.selectedGroup === UNASSIGNED_ID) return;
      if (!ui.selectedPage || !pageById(ui.selectedPage)) { toast("Sélectionnez d'abord une page.", true); return; }
      addItemToPage({ textId: id }, ui.selectedPage);
    }
  });
  el.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("application/x-deckard-text", JSON.stringify({ textId: id }));
    e.dataTransfer.effectAllowed = "move";
    el.classList.add("dragging");
  });
  el.addEventListener("dragend", () => el.classList.remove("dragging"));
  const editBtn = el.querySelector(".qa-edit");
  if (editBtn) editBtn.addEventListener("click", (e) => { e.stopPropagation(); openEditTextModal(id); });
  const delBtn = el.querySelector(".qa-del");
  if (delBtn) delBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    gmConfirm("🗑 Supprimer le texte", "Supprimer définitivement ce texte ?", () => {
      removeItemFromPages({ textId: id });
      delete state.texts[id];
      saveSoon(); render();
    }, "Supprimer");
  });
}

/* ---------------- modale de saisie de texte ---------------- */

/* ---------------- modale generique (remplace confirm/prompt natifs) ---------------- */

let gmOk = null;

function openGenericModal(opts) {
  $("#gmTitle").textContent = opts.title || "";
  $("#gmText").textContent = opts.text || "";
  const inp = $("#gmInput");
  if (opts.input) {
    inp.classList.remove("hidden");
    inp.value = opts.defaultValue || "";
  } else {
    inp.classList.add("hidden");
  }
  $("#gmOk").textContent = opts.okLabel || "OK";
  gmOk = null;
  $("#genericModal").classList.remove("hidden");
  if (opts.input) { inp.focus(); inp.select(); }
}

function closeGenericModal() {
  $("#genericModal").classList.add("hidden");
  gmOk = null;
}

function gmConfirm(title, text, onOk, okLabel) {
  openGenericModal({ title, text, okLabel: okLabel || "Confirmer" });
  gmOk = onOk;
}

function gmPrompt(title, text, def, onOk, okLabel) {
  openGenericModal({ title, text, input: true, defaultValue: def, okLabel: okLabel || "Enregistrer" });
  gmOk = onOk;
}

let textModalCtx = null;

function openTextModal(pageId) {
  textModalCtx = { mode: "add", pageId };
  $("#textSub").textContent = "Nouveau texte pour la page « " + ((pageById(pageId) || {}).title || "") + " » :";
  $("#textInput").value = "";
  $("#textModal").classList.remove("hidden");
  $("#textInput").focus();
}

function openEditTextModal(textId) {
  textModalCtx = { mode: "edit", textId };
  $("#textSub").textContent = "Éditer le texte :";
  $("#textInput").value = (state.texts || {})[textId] || "";
  $("#textModal").classList.remove("hidden");
  $("#textInput").focus();
}

function closeTextModal() {
  $("#textModal").classList.add("hidden");
  textModalCtx = null;
}

function starFilterHtml() {
  let o = '<select id="starFilter" class="star-filter" title="Filtrer par note (étoiles)">';
  o += '<option value="0"' + (ui.starFilter ? "" : " selected") + '>Toutes les notes</option>';
  for (let s = 1; s <= MAX_STARS; s++) {
    o += '<option value="' + s + '"' + (ui.starFilter === s ? " selected" : "") + '>' +
      "★".repeat(s) + (s < MAX_STARS ? " et +" : "") + '</option>';
  }
  return o + "</select>";
}

function renderMain() {
  const main = $("#groupView");
  const empty = $("#emptyState");
  const pseudoOk = ui.selectedGroup === UNASSIGNED_ID;
  if (!state.root || !ui.selectedGroup || (!pseudoOk && !groupById(ui.selectedGroup))) {
    empty.classList.remove("hidden");
    main.classList.add("hidden");
    if (!state.root) { render(); return; }
    if (!ui.selectedGroup && state.groups.length) {
      ui.selectedGroup = [...state.groups].sort((a, b) => a.order - b.order)[0].id;
      const pages = groupPages(ui.selectedGroup);
      ui.selectedPage = pages.length ? pages[0].id : null;
      render();
      return;
    }
    render();
    return;
  }
  empty.classList.add("hidden");
  main.classList.remove("hidden");

  // ---- vue globale « Non assignées » (tous groupes confondus) ----
  if (pseudoOk) {
    const free = unassignedFiltered(null);
    let html = '<div class="group-header"><h2>📥 Non assignées</h2>' +
      '<div class="toolbar">' +
      '<input type="search" id="filterInput" placeholder="Filtrer les photos…" value="' + esc(ui.filter) + '">' +
      starFilterHtml() +
      '<span class="hint-dim">glissez une photo vers un groupe pour la déplacer</span>' +
      "</div></div>";
    const freeTexts = () => unassignedTexts().filter((id) =>
      !ui.filter || ((state.texts || {})[id] || "").toLowerCase().includes(ui.filter.toLowerCase()));
    html += '<div class="section-title">Photos non assignées à une page (' + free.length +
      (freeTexts().length ? " + " + freeTexts().length + " 💬" : "") + ')</div>';
    html += '<div class="photo-grid" id="unassignedGrid">';
    for (const pid of free) {
      html += photoCard(pid, "unassigned");
    }
    for (const id of freeTexts()) html += textCard(id, "unassigned");
    html += '</div>';
    main.innerHTML = html;
    const refreshGrid = () => {
      const grid = $("#unassignedGrid");
      const ids = unassignedFiltered(null);
      grid.innerHTML =
        ids.map((pid) => photoCard(pid, "unassigned")).join("") +
        freeTexts().map((id) => textCard(id, "unassigned")).join("");
      grid.querySelectorAll(".photo-card:not(.tile-text)").forEach(bindPhotoCard);
      grid.querySelectorAll(".tile-text").forEach(bindTextCard);
    };
    $("#filterInput").addEventListener("input", (e) => { ui.filter = e.target.value; refreshGrid(); renderSidebar(); });
    $("#starFilter").addEventListener("change", (e) => { ui.starFilter = parseInt(e.target.value, 10) || 0; refreshGrid(); renderSidebar(); });
    main.querySelectorAll(".photo-card:not(.tile-text)").forEach(bindPhotoCard);
    main.querySelectorAll(".tile-text").forEach(bindTextCard);
    const grid = $("#unassignedGrid");
    grid.addEventListener("dragover", (e) => {
      if (e.dataTransfer.types.includes("application/x-deckard-photo") ||
          e.dataTransfer.types.includes("application/x-deckard-text")) e.preventDefault();
    });
    grid.addEventListener("drop", (e) => {
      e.preventDefault();
      const rawT = e.dataTransfer.getData("application/x-deckard-text");
      if (rawT) {
        removeItemFromPages({ textId: JSON.parse(rawT).textId });
        saveSoon(); render();
        return;
      }
      const raw = e.dataTransfer.getData("application/x-deckard-photo");
      if (raw && state.pages.some((pg) => pg.photos.includes(JSON.parse(raw).photo))) {
        removeFromPage(JSON.parse(raw).photo);
      }
    });
    return;
  }

  const g = groupById(ui.selectedGroup);
  const pages = groupPages(g.id);
  const free = unassignedFiltered(g.id);

  let html = '<div class="group-header">' +
    "<h2>" + esc(g.name) + '</h2>' +
    '<div class="toolbar">' +
    '<input type="search" id="filterInput" placeholder="Filtrer les photos…" value="' + esc(ui.filter) + '">' +
    starFilterHtml() +
    '<button class="btn btn-small" id="newPageBtn">+ Nouvelle page</button>' +
    '<button class="btn btn-small" id="autoBtn" title="Répartit les photos non assignées en pages de 5 (3–7 par page)">⚡ Répartir auto</button>' +
    "</div></div>";

  // grille « non assignées » en HAUT (cohérent avec les filtres de la barre d'outils)
  const freeTexts = unassignedTexts().filter((id) =>
    !ui.filter || ((state.texts || {})[id] || "").toLowerCase().includes(ui.filter.toLowerCase()));
  let gridHtml = '<div class="section-title">Photos non assignées (' + free.length +
    (freeTexts.length ? " + " + freeTexts.length + " 💬" : "") + ')</div>';
  gridHtml += '<div class="photo-grid" id="unassignedGrid">';
  for (const pid of free) gridHtml += photoCard(pid, "unassigned");
  for (const id of freeTexts) gridHtml += textCard(id, "unassigned");
  gridHtml += '</div>';

  let pagesHtml = '<div class="section-title">Pages du groupe (' + pages.length + ')</div>';
  pagesHtml += '<div class="pages-list" id="pagesList">';
  if (!pages.length) pagesHtml += '<p class="cover-empty">Aucune page — cliquez sur « + Nouvelle page ».</p>';
  for (const pg of pages) {
    const n = pg.photos.length;
    const sel = pg.id === ui.selectedPage ? " selected" : "";
    pagesHtml += '<div class="page-card' + sel + (pg.double ? " double" : "") + '" data-pid="' + esc(pg.id) + '">' +
      '<div class="page-head">' +
      '<input class="ptitle" value="' + esc(pg.title) + '" data-page="' + esc(pg.id) + '">' +
      '<span class="page-count ' + countClass(n, pg) + '">' + n + " / " + (pg.double ? MAX_PER_DOUBLE : MAX_PER_PAGE) + " min " + MIN_PER_PAGE + '</span>' +
      '<label class="page-type"><input type="checkbox" class="ptype" data-page="' + esc(pg.id) + '"' + (pg.double ? " checked" : "") + '> double page</label>' +
      '<span class="spacer"></span>' +
      '<button class="btn btn-small" data-act="addtext" data-page="' + esc(pg.id) + '" title="Ajouter une tuile de texte 💬">💬</button>' +
      '<button class="btn btn-small" data-act="up" data-page="' + esc(pg.id) + '">↑</button>' +
      '<button class="btn btn-small" data-act="down" data-page="' + esc(pg.id) + '">↓</button>' +
      '<button class="btn btn-small btn-danger" data-act="del" data-page="' + esc(pg.id) + '">🗑</button>' +
      '</div><div class="page-photos" data-page="' + esc(pg.id) + '">';
    if (!n) pagesHtml += '<div class="page-empty">Glissez des photos ici, ou cliquez sur des photos non assignées ci-dessus.</div>';
    for (const item of pg.photos) {
      pagesHtml += isTextItem(item) ? textCard(item.textId, "page") : photoCard(item, "page");
    }
    pagesHtml += '</div></div>';
  }
  pagesHtml += '</div>';

  main.innerHTML = html + gridHtml + pagesHtml;

  const refreshGrid = () => {
    const grid = $("#unassignedGrid");
    const ids = unassignedFiltered(g.id);
    const tids = unassignedTexts().filter((id) =>
      !ui.filter || ((state.texts || {})[id] || "").toLowerCase().includes(ui.filter.toLowerCase()));
    grid.innerHTML =
      ids.map((pid) => photoCard(pid, "unassigned")).join("") +
      tids.map((id) => textCard(id, "unassigned")).join("");
    grid.querySelectorAll(".photo-card:not(.tile-text)").forEach(bindPhotoCard);
    grid.querySelectorAll(".tile-text").forEach(bindTextCard);
  };
  $("#filterInput").addEventListener("input", (e) => { ui.filter = e.target.value; refreshGrid(); renderSidebar(); });
  $("#starFilter").addEventListener("change", (e) => { ui.starFilter = parseInt(e.target.value, 10) || 0; refreshGrid(); renderSidebar(); });
  $("#newPageBtn").addEventListener("click", () => newPage(g.id));
  $("#autoBtn").addEventListener("click", () => autoDistribute(g.id));

  main.querySelectorAll(".photo-card:not(.tile-text)").forEach(bindPhotoCard);
  main.querySelectorAll(".tile-text").forEach(bindTextCard);

  main.querySelectorAll(".page-card").forEach((card) => {
    const pageId = card.dataset.pid;
    card.addEventListener("click", (e) => {
      if (e.target.closest(".ptitle") || e.target.closest(".photo-card") || e.target.closest("button") || e.target.closest("label")) return;
      ui.selectedPage = pageId;
      render();
    });
    card.addEventListener("dragover", (e) => {
      if (e.dataTransfer.types.includes("application/x-deckard-photo") ||
          e.dataTransfer.types.includes("application/x-deckard-text")) {
        e.preventDefault();
        card.classList.add("drag-over");
      }
    });
    card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
    card.addEventListener("drop", (e) => {
      e.preventDefault();
      card.classList.remove("drag-over");
      const rawText = e.dataTransfer.getData("application/x-deckard-text");
      if (rawText) { addItemToPage({ textId: JSON.parse(rawText).textId }, pageId); return; }
      const raw = e.dataTransfer.getData("application/x-deckard-photo");
      if (!raw) return;
      const { photo, ctx } = JSON.parse(raw);
      if (ctx === "unassigned" && photoRec(photo).groupId !== pageById(pageId).groupId) {
        state.photos[photo].groupId = pageById(pageId).groupId;
      }
      addToPage(photo, pageId);
    });
    const titleInput = card.querySelector(".ptitle");
    titleInput.addEventListener("change", () => {
      const pg = pageById(pageId);
      if (pg && titleInput.value.trim() && titleInput.value !== pg.title) {
        pushHistory("renommer-page", "« " + pg.title + " » → « " + titleInput.value.trim() + " »");
        pg.title = titleInput.value.trim();
        saveSoon();
      }
    });
    const typeChk = card.querySelector(".ptype");
    typeChk.addEventListener("change", () => {
      const pg = pageById(pageId);
      pg.double = typeChk.checked;
      pushHistory("type-page", pg.title + (pg.double ? " → double page" : " → page simple"));
      saveSoon(); render();
    });
    card.querySelectorAll("button[data-act]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const act = b.dataset.act;
        if (act === "addtext") { openTextModal(pageId); return; }
        if (act === "up") movePage(pageId, -1);
        else if (act === "down") movePage(pageId, 1);
        else if (act === "del") {
          const pg = pageById(pageId);
          gmConfirm("🗑 Supprimer la page", "Supprimer la page « " + pg.title + " » ? (" +
            pg.photos.length + " élément(s) redeviendront non assigné(s))", () => {
            state.pages = state.pages.filter((p) => p.id !== pageId);
            if (ui.selectedPage === pageId) ui.selectedPage = null;
            saveSoon(); render();
          }, "Supprimer");
        }
      });
    });
  });

  // zone "non assignées" : cible de depot pour retirer une photo/texte d'une page
  const grid = $("#unassignedGrid");
  grid.addEventListener("dragover", (e) => {
    if (e.dataTransfer.types.includes("application/x-deckard-photo") ||
        e.dataTransfer.types.includes("application/x-deckard-text")) e.preventDefault();
  });
  grid.addEventListener("drop", (e) => {
    e.preventDefault();
    const rawT = e.dataTransfer.getData("application/x-deckard-text");
    if (rawT) {
      removeItemFromPages({ textId: JSON.parse(rawT).textId });
      saveSoon(); render();
      return;
    }
    const raw = e.dataTransfer.getData("application/x-deckard-photo");
    if (!raw) return;
    const { photo } = JSON.parse(raw);
    if (state.pages.some((pg) => pg.photos.includes(photo))) removeFromPage(photo);
  });
}

/* ---------------- actions globales ---------------- */

async function scan() {
  const root = $("#rootInput").value.trim();
  if (!root) { toast("Indiquez d'abord le dossier des photos.", true); return; }
  try {
    const res = await api("/api/scan", { method: "POST", body: { root } });
    state = res.state;
    delete state.history;
    state.texts = state.texts || {};
    if (state.groups.length) {
      ui.selectedGroup = [...state.groups].sort((a, b) => a.order - b.order)[0].id;
      const pages = groupPages(ui.selectedGroup);
      ui.selectedPage = pages.length ? pages[0].id : null;
    }
    saveNow();
    render();
    toast("Scan terminé : " + res.photos + " photos, " + res.groups + " groupes chronologiques.");
  } catch (e) {
    toast(e.message, true);
  }
}

async function saveProject() {
  await saveNow();
  try {
    const r = await api("/api/save-project", { method: "POST", body: {} });
    toast("💾 Configuration sauvegardée : " + r.path + " (" + r.photos + " photos, " +
      r.groups + " groupes, " + r.pages + " pages) — sans copier les images. " +
      "Re-scannez ce dossier plus tard pour tout retrouver.");
  } catch (e) {
    toast(e.message, true);
  }
}

async function exportBook() {
  await saveNow();
  try {
    const res = await api("/api/export", { method: "POST", body: {} });
    toast("Export OK → " + res.dossier + " : " + res.pages + " dossier(s) de page, " +
      res.photos_copiees + " photos copiées, " + res.couverture + " photo(s) de couverture. Chaque dossier contient un page.json.");
  } catch (e) {
    toast(e.message, true);
  }
}

/* ---------------- visionneuse (lightbox) ---------------- */

function openLightbox(list, i) {
  lb.list = list;
  lb.i = i;
  renderLb();
  $("#lightbox").classList.remove("hidden");
}

function closeLightbox() {
  $("#lightbox").classList.add("hidden");
  $("#lbImg").src = "";
}

function renderLb() {
  const pid = lb.list[lb.i];
  if (!pid) return;
  const rec = photoRec(pid);
  $("#lbImg").src = imgUrl(pid);
  $("#lbCaption").innerHTML =
    "<b>" + esc(pid) + "</b>" +
    (rec.date ? " · 📅 " + esc(rec.date) : "") +
    (rec.interest ? " · " + "★".repeat(rec.interest) : "") +
    (rec.cover ? " · 📘 couverture" : "") +
    (rec.backCover ? " · 📗 4ème couv." : "") +
    (rec.note ? "<br><span class='lb-note'>💬 " + esc(rec.note) + "</span>" : "") +
    " <span class='lb-count'>" + (lb.i + 1) + " / " + lb.list.length + "</span>";
}

function lbStep(d) {
  if (!lb.list.length) return;
  lb.i = (lb.i + d + lb.list.length) % lb.list.length;
  renderLb();
}

async function init() {
  $("#scanBtn").addEventListener("click", scan);
  $("#saveBtn").addEventListener("click", saveProject);
  $("#exportBtn").addEventListener("click", exportBook);
  $("#rootInput").addEventListener("keydown", (e) => { if (e.key === "Enter") scan(); });
  $("#mergeCancel").addEventListener("click", closeMergeModal);
  $("#mergeModal").addEventListener("click", (e) => { if (e.target.id === "mergeModal") closeMergeModal(); });
  $("#mergeOk").addEventListener("click", () => {
    const sel = document.querySelector('input[name="mergeTarget"]:checked');
    if (!sel || mergeSrc === null) { toast("Sélectionnez un groupe cible.", true); return; }
    const name = $("#mergeName").value.trim() || (groupById(mergeSrc) || {}).name || "";
    const srcId = mergeSrc;
    closeMergeModal();
    mergeGroups(srcId, sel.value, name);
  });
  $("#moveCancel").addEventListener("click", closeMoveModal);
  $("#moveModal").addEventListener("click", (e) => { if (e.target.id === "moveModal") closeMoveModal(); });
  $("#moveOk").addEventListener("click", () => {
    const sel = document.querySelector('input[name="moveTarget"]:checked');
    if (!sel || movePid === null) { toast("Sélectionnez un groupe.", true); return; }
    const pid = movePid;
    const dstName = (groupById(sel.value) || {}).name;
    closeMoveModal();
    movePhotoToGroup(pid, sel.value);
    render();
    toast("Photo déplacée vers « " + dstName + " ».");
  });
  $("#gmCancel").addEventListener("click", closeGenericModal);
  $("#genericModal").addEventListener("click", (e) => { if (e.target.id === "genericModal") closeGenericModal(); });
  $("#gmOk").addEventListener("click", () => {
    const inp = $("#gmInput");
    const val = inp.classList.contains("hidden") ? null : inp.value;
    const fn = gmOk;
    closeGenericModal();
    if (fn) fn(val);
  });
  $("#gmInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#gmOk").click(); });
  $("#textCancel").addEventListener("click", closeTextModal);
  $("#textModal").addEventListener("click", (e) => { if (e.target.id === "textModal") closeTextModal(); });
  $("#textOk").addEventListener("click", () => {
    const val = $("#textInput").value;
    if (!textModalCtx) return;
    if (textModalCtx.mode === "add") {
      if (!val.trim()) { toast("Texte vide.", true); return; }
      const id = "t_" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
      state.texts[id] = val;
      addItemToPage({ textId: id }, textModalCtx.pageId);
      toast("💬 Tuile de texte ajoutée à la page.");
    } else {
      state.texts[textModalCtx.textId] = val;
      saveSoon(); render();
      toast("Texte mis à jour.");
    }
    closeTextModal();
  });
  $("#lbClose").addEventListener("click", closeLightbox);
  $("#lbPrev").addEventListener("click", () => lbStep(-1));
  $("#lbNext").addEventListener("click", () => lbStep(1));
  $("#lightbox").addEventListener("click", (e) => { if (e.target.id === "lightbox") closeLightbox(); });
  document.addEventListener("keydown", (e) => {
    if (!$("#genericModal").classList.contains("hidden")) {
      if (e.key === "Escape") closeGenericModal();
      return;
    }
    if (!$("#textModal").classList.contains("hidden")) {
      if (e.key === "Escape") closeTextModal();
      return;
    }
    if (!$("#moveModal").classList.contains("hidden")) {
      if (e.key === "Escape") closeMoveModal();
      return;
    }
    if (!$("#mergeModal").classList.contains("hidden")) {
      if (e.key === "Escape") closeMergeModal();
      return;
    }
    if ($("#lightbox").classList.contains("hidden")) return;
    if (e.key === "Escape") closeLightbox();
    else if (e.key === "ArrowLeft") lbStep(-1);
    else if (e.key === "ArrowRight") lbStep(1);
  });
  try {
    const st = await api("/api/state");
    state = st;
    delete state.history;  // l'historique n'est plus utilise
    state.texts = state.texts || {};
    if (state.root) $("#rootInput").value = state.root;
  } catch (e) { /* serveur frais */ }
  render();
}

document.addEventListener("DOMContentLoaded", init);
