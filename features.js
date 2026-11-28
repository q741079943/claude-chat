/* Claude 对话 · 扩展功能
 * 停止、会话设置（模型 / 思考强度 / 计划模式 / 基于分支）、已读回执、
 * 工作区（概览 / 改动 / 文件）、合并 PR、语音输入、快捷键、图表和公式、快捷操作
 * 依赖 app.js 里的全局函数和状态。
 */
"use strict";

/* ---------------- 控制消息（发到主会话 PR） ---------------- */
async function postControl(mk, text) {
  const body = `<!-- chat:${JSON.stringify(mk).replace(/--/g, "- -")} -->\n${text}`;
  const c = await ghJson(`/repos/${cfg.repo}/issues/${cfg.pr}/comments`, { method: "POST", body: JSON.stringify({ body }) });
  S.store.set(c.id, c); S.seenIds.add(c.id); groupAll(); render();
  return c;
}

/* ---------------- 停止 ---------------- */
function canStop() {
  const t = local.current, info = S.view ? threadInfo(t) : null;
  if (!info || !info.waiting || !info.session?.s) return false;
  const st = S.stops.get(t);
  return !(st?.k === "stop" && st.at > (info.last?.created || ""));
}
async function stopSession(t) {
  const se = S.sessions.get(t); if (!se?.s) return;
  try {
    await postControl({ k: "stop", t, s: se.s }, `⏹ 请停止对话「${threadTitle(t)}」的 Claude 会话当前的工作。`);
    toast("已请求停止，主会话收到后会中断它", { type: "success" });
  } catch (e) { toast(`停止失败：${e.message}`, { type: "error" }); }
}
async function archiveSession(t) {
  const se = S.sessions.get(t); if (!se?.s) return;
  try { await postControl({ k: "archive", t, s: se.s }, `🗄 对话「${threadTitle(t)}」已删除，请归档它的 Claude 会话。`); } catch {}
}

/* ---------------- 已读回执：等待中的消息单独刷新表情回应 ---------------- */
async function refreshReceipt() {
  if (!S.view) return;
  const info = threadInfo(local.current), last = info.last;
  if (!last || last.bot || last.seen) return;
  try { const c = await ghJson(`/repos/${cfg.repo}/issues/comments/${last.id}`); S.store.set(c.id, c); } catch {}
}

/* ---------------- 新会话设置 ---------------- */
const MODELS = [["", "默认模型"], ["opus", "Opus（最强）"], ["sonnet", "Sonnet（均衡）"], ["haiku", "Haiku（最快）"]];
const EFFORTS = [["", "默认"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "很高"], ["max", "最高"]];
let branchList = null;
function sessionOptionsNode(t) {
  const m = threadMeta(t);
  if (m.pr || threadMsgs(t).length || S.pending.some(p => p.thread === t)) return null; // 已开始的对话不能再改
  const el = document.createElement("div"); el.className = "sess-opts";
  const sel = (id, list, v) => `<select class="select input" id="${id}">${list.map(([k, l]) => `<option value="${k}"${k === (v || "") ? " selected" : ""}>${l}</option>`).join("")}</select>`;
  el.innerHTML = m.solo ? `
    <div class="so-head">${icon("spark", "sm")}这个对话会开一个新的 Claude 会话</div>
    <div class="so-grid">
      <label><span>模型</span>${sel("soModel", MODELS, m.model)}</label>
      <label><span>思考强度</span>${sel("soEffort", EFFORTS, m.effort)}</label>
      <label><span>基于分支</span><select class="select input" id="soBase"><option value="">默认分支（main）</option>${(branchList || []).filter(b => !b.startsWith("chat/") && b !== cfg.dataBranch && b !== "main").map(b => `<option${b === m.base ? " selected" : ""}>${esc(b)}</option>`).join("")}</select></label>
    </div>
    <label class="switch-row"><div><b>计划模式</b><small>先给出计划，等你确认后再动手改代码</small></div><span class="switch"><input type="checkbox" role="switch" id="soPlan"${m.plan ? " checked" : ""}><span></span></span></label>`
    : `<label class="switch-row"><div><b>计划模式</b><small>先给出计划，等你确认后再动手改代码</small></div><span class="switch"><input type="checkbox" role="switch" id="soPlan"${m.plan ? " checked" : ""}><span></span></span></label>`;
  el.addEventListener("change", () => {
    const patch = { plan: $("#soPlan", el).checked };
    if (m.solo) Object.assign(patch, { model: $("#soModel", el).value || null, effort: $("#soEffort", el).value || null, base: $("#soBase", el).value || null });
    updateThread(t, patch); renderHeader();
  });
  if (m.solo && !branchList) ghJson(`/repos/${cfg.repo}/branches?per_page=100`, { headers: { Accept: "application/vnd.github+json" } })
    .then(bs => { branchList = bs.map(b => b.name); if (local.current === t && el.isConnected) el.replaceWith(sessionOptionsNode(t) || document.createElement("span")); }).catch(() => (branchList = []));
  return el;
}
function headerExtras(m) {
  const out = [];
  if (m.model) out.push(`<span class="chip">${esc(MODELS.find(x => x[0] === m.model)?.[1].split("（")[0] || m.model)}</span>`);
  if (m.effort) out.push(`<span class="chip">强度 ${esc(EFFORTS.find(x => x[0] === m.effort)?.[1] || m.effort)}</span>`);
  if (m.plan) out.push(`<span class="chip">计划模式</span>`);
  if (m.base) out.push(`<span class="chip" title="基于分支">${icon("branch", "sm")}${esc(m.base)}</span>`);
  return out;
}

/* ---------------- 最后一条回复下的快捷操作 ---------------- */
function quickActionsNode(last) {
  const el = document.createElement("div"); el.className = "quick-acts";
  el.innerHTML = `<button class="chip" data-quick="继续">${icon("chevR", "sm")}继续</button>
    <button class="chip" data-quick="请换个思路，重新回答上一个问题">${icon("retry", "sm")}重新回答</button>
    <button class="chip" data-quick="把刚才的改动截图发给我看看">${icon("monitor", "sm")}截图看看</button>
    <button class="chip" data-quick="把改动提交并推送，再告诉我怎么同步到电脑">${icon("up", "sm")}提交推送</button>`;
  return el;
}
$("#messages").addEventListener("click", e => {
  const q = e.target.closest("[data-quick]"); if (!q) return;
  input.value = q.dataset.quick; autoGrow(); updateSend(); send();
});

/* ---------------- 图表（Mermaid）和公式（KaTeX），按需加载 ---------------- */
const loadScript = (src) => new Promise((ok, no) => { if ($(`script[src="${src}"]`)) return ok(); const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
const loadCss = href => { if (!$(`link[href="${href}"]`)) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = href; document.head.appendChild(l); } };
let mermaidReady = null, katexReady = null, mmId = 0;
function enhanceRich(body) {
  const mm = $$('pre[lang="mermaid"], .code-block pre code.language-mermaid', body).map(x => x.closest("pre"));
  for (const pre of mm) {
    const src = pre.innerText; const box = document.createElement("div"); box.className = "mermaid-box"; box.textContent = "图表加载中…";
    (pre.closest(".code-block") || pre.closest("section") || pre).replaceWith(box);
    mermaidReady = mermaidReady || loadScript("https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js")
      .then(() => window.mermaid.initialize({ startOnLoad: false, theme: document.documentElement.dataset.theme === "dark" ? "dark" : "default", securityLevel: "strict" }));
    mermaidReady.then(() => window.mermaid.render(`mm${++mmId}`, src)).then(r => { box.innerHTML = r.svg; })
      .catch(() => { box.innerHTML = `<pre>${esc(src)}</pre>`; });
  }
  const math = $$("math-renderer, .js-inline-math, .js-display-math", body);
  if (math.length) {
    loadCss("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css");
    katexReady = katexReady || loadScript("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js");
    katexReady.then(() => { for (const el of math) { const tex = el.textContent.replace(/^\$+|\$+$/g, "").trim(); try { window.katex.render(tex, el, { displayMode: el.classList.contains("js-display-math") || /^\$\$/.test(el.textContent), throwOnError: false }); } catch {} } }).catch(() => {});
  }
}

/* ---------------- 语音输入 ---------------- */
(() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition, btn = $("#micBtn");
  if (!SR) { btn.hidden = true; return; }
  let rec = null, base = "";
  btn.onclick = () => {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = "zh-CN"; rec.continuous = true; rec.interimResults = true;
    base = input.value ? input.value + (/\s$/.test(input.value) ? "" : " ") : "";
    rec.onresult = e => { let txt = ""; for (const r of e.results) txt += r[0].transcript; input.value = base + txt; autoGrow(); updateSend(); };
    rec.onerror = e => toast(e.error === "not-allowed" ? "浏览器没有允许使用麦克风（本地文件打开时可能不支持语音）" : `语音识别出错：${e.error}`, { type: "error" });
    rec.onend = () => { rec = null; btn.setAttribute("aria-pressed", "false"); btn.classList.remove("rec"); input.focus(); };
    rec.start(); btn.setAttribute("aria-pressed", "true"); btn.classList.add("rec");
  };
})();

/* ---------------- 快捷键帮助 ---------------- */
const KEYS = [["Ctrl K", "搜索 / 命令面板"], ["Alt N", "新对话"], ["Ctrl B", "收起 / 展开侧边栏"], ["/", "聚焦输入框"], ["Enter", "发送（设置里可改）"], ["Shift Enter", "换行"], ["Esc", "关闭菜单、面板、弹窗"], ["?", "显示这个帮助"]];
function openKeys() {
  $("#keysBody").innerHTML = KEYS.map(([k, d]) => `<div class="key-row"><span>${esc(d)}</span><span>${k.split(" ").map(x => `<span class="kbd">${esc(x)}</span>`).join(" ")}</span></div>`).join("");
  openDialog($("#keysDlg"));
}
document.addEventListener("keydown", e => {
  if (e.key === "?" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) && !$$("dialog").some(d => d.open)) { e.preventDefault(); openKeys(); }
});

/* ---------------- 工作区：概览 / 改动 / 文件 ---------------- */
S.ws = { tab: "overview", files: null, tree: null, open: {}, dirOpen: {}, pr: null };
const prNum = () => threadMeta(local.current).pr || +cfg.pr;
toggleActivity = function (force) {
  S.activityOpen = force ?? !S.activityOpen;
  $("#activity").hidden = !S.activityOpen; $("#activityBtn").setAttribute("aria-pressed", S.activityOpen);
  if (S.activityOpen) { S.activityData = null; S.ws.files = null; S.ws.tree = null; renderActivity(); loadActivity(); }
};
$("#actRefresh").onclick = () => { S.activityData = null; S.ws.files = null; S.ws.tree = null; renderActivity(); loadActivity(); };
const overviewLoad = loadActivity;
loadActivity = async function () {
  S.ws.pr = prNum();
  if (S.ws.tab === "overview") return overviewLoad();
  if (!S.activityData?.pr) { try { S.activityData = Object.assign(S.activityData || { errs: {} }, { pr: await ghJson(`/repos/${cfg.repo}/pulls/${S.ws.pr}`) }); } catch (e) { S.ws.err = e.message; renderActivity(); return; } }
  const pr = S.activityData.pr;
  try {
    if (S.ws.tab === "changes" && !S.ws.files) {
      const out = []; for (let page = 1; page <= 10; page++) { const b = await ghJson(`/repos/${cfg.repo}/pulls/${pr.number}/files?per_page=100&page=${page}`, { headers: { Accept: "application/vnd.github+json" } }); out.push(...b); if (b.length < 100) break; }
      S.ws.files = out;
    }
    if (S.ws.tab === "files" && !S.ws.tree) {
      const t = await ghJson(`/repos/${cfg.repo}/git/trees/${encodeURIComponent(pr.head.ref)}?recursive=1`, { headers: { Accept: "application/vnd.github+json" } });
      S.ws.tree = t.tree.filter(x => x.type === "blob").map(x => ({ path: x.path, size: x.size })); S.ws.truncated = t.truncated;
    }
    S.ws.err = null;
  } catch (e) { S.ws.err = e.message; }
  renderActivity();
};
const overviewRender = renderActivity;
renderActivity = function () {
  const body = $("#actBody");
  const tabs = [["overview", "概览"], ["changes", "改动"], ["files", "文件"]];
  let head = $("#wsTabs");
  if (!head) { head = document.createElement("div"); head.id = "wsTabs"; head.className = "seg ws-tabs"; head.setAttribute("role", "tablist"); head.innerHTML = `<span class="seg-ind"></span>` + tabs.map(([k, l]) => `<button type="button" role="tab" data-ws="${k}">${l}</button>`).join(""); body.before(head);
    head.addEventListener("click", e => { const b = e.target.closest("[data-ws]"); if (!b || b.dataset.ws === S.ws.tab) return; S.ws.tab = b.dataset.ws; renderActivity(); loadActivity(); }); }
  for (const b of $$("button", head)) b.setAttribute("aria-checked", b.dataset.ws === S.ws.tab);
  requestAnimationFrame(() => { const on = $(`[data-ws="${S.ws.tab}"]`, head), ind = $(".seg-ind", head); if (on) { ind.style.width = `${on.offsetWidth}px`; ind.style.transform = `translateX(${on.offsetLeft}px)`; } });
  $("#activity").classList.toggle("wide", S.ws.tab !== "overview");
  if (S.ws.tab === "overview") { overviewRender(); addMergeBox(); return; }
  if (S.ws.err) { body.innerHTML = `<div class="act-note">${esc(S.ws.err)}</div>`; return; }
  if (S.ws.tab === "changes") return renderChanges(body);
  return renderFiles(body);
};
function skel() { return `<div class="skel" style="padding:12px 4px"><i style="width:70%"></i><i style="width:90%"></i><i style="width:60%"></i></div>`; }

/* 改动 */
function renderChanges(body) {
  const fs = S.ws.files; if (!fs) { body.innerHTML = skel(); return; }
  const add = fs.reduce((s, f) => s + f.additions, 0), del = fs.reduce((s, f) => s + f.deletions, 0);
  const ST = { added: "新增", removed: "删除", modified: "修改", renamed: "重命名" };
  body.innerHTML = `<div class="diff-sum">${fs.length} 个文件 · <span class="add">+${add}</span> <span class="del">−${del}</span></div>` + (fs.length ? fs.map((f, i) => `
    <div class="diff-file${S.ws.open[f.filename] ? " open" : ""}">
      <button class="diff-head" data-diff="${i}" aria-expanded="${!!S.ws.open[f.filename]}">${icon("chevR", "sm chev")}<span class="df-name" title="${esc(f.filename)}">${esc(f.filename)}</span><span class="df-st">${ST[f.status] || f.status}</span><span class="add">+${f.additions}</span><span class="del">−${f.deletions}</span></button>
      ${S.ws.open[f.filename] ? `<div class="diff-body">${f.patch ? diffHtml(f.patch) : '<div class="act-note">二进制文件或改动太大，无法显示。</div>'}</div>` : ""}
    </div>`).join("") : `<div class="act-note">这个 PR 还没有改动。</div>`);
}
function diffHtml(patch) {
  let o = 0, n = 0;
  return `<table class="diff"><tbody>${patch.split("\n").map(l => {
    if (l.startsWith("@@")) { const m = l.match(/-(\d+)(?:,\d+)? \+(\d+)/); if (m) { o = +m[1]; n = +m[2]; } return `<tr class="hunk"><td colspan="3">${esc(l)}</td></tr>`; }
    if (l.startsWith("+")) return `<tr class="a"><td></td><td>${n++}</td><td>${esc(l)}</td></tr>`;
    if (l.startsWith("-")) return `<tr class="d"><td>${o++}</td><td></td><td>${esc(l)}</td></tr>`;
    if (l.startsWith("\\")) return "";
    return `<tr><td>${o++}</td><td>${n++}</td><td>${esc(l)}</td></tr>`;
  }).join("")}</tbody></table>`;
}
$("#actBody").addEventListener("click", e => {
  const d = e.target.closest("[data-diff]");
  if (d) { const f = S.ws.files[+d.dataset.diff]; S.ws.open[f.filename] = !S.ws.open[f.filename]; renderActivity(); return; }
  const dir = e.target.closest("[data-dir]"); if (dir) { S.ws.dirOpen[dir.dataset.dir] = !S.ws.dirOpen[dir.dataset.dir]; renderActivity(); return; }
  const f = e.target.closest("[data-file]"); if (f) { openFile(f.dataset.file); return; }
  const mg = e.target.closest("[data-merge]"); if (mg) mergePr(+mg.dataset.merge);
});

/* 文件 */
function renderFiles(body) {
  const tree = S.ws.tree; if (!tree) { body.innerHTML = skel(); return; }
  const q = (S.ws.filter || "").toLowerCase();
  const root = {};
  for (const f of tree) { if (q && !f.path.toLowerCase().includes(q)) continue; let n = root; const parts = f.path.split("/"); parts.forEach((p, i) => { if (i === parts.length - 1) (n.__files ||= []).push({ name: p, ...f }); else n = (n[p] ||= {}); }); }
  const walk = (n, prefix, depth) => Object.keys(n).filter(k => k !== "__files").sort().map(k => {
    const path = prefix + k, open = q || S.ws.dirOpen[path];
    return `<button class="tree-row dir" data-dir="${esc(path)}" style="--d:${depth}" aria-expanded="${!!open}">${icon(open ? "folderOpen" : "folder", "sm")}<span>${esc(k)}</span></button>${open ? walk(n[k], path + "/", depth + 1) : ""}`;
  }).join("") + (n.__files || []).sort((a, b) => a.name.localeCompare(b.name)).map(f => `<button class="tree-row" data-file="${esc(f.path)}" style="--d:${depth}">${icon("file", "sm")}<span>${esc(f.name)}</span><small>${fmtSize(f.size || 0)}</small></button>`).join("");
  body.innerHTML = `<input class="input tree-filter" id="treeFilter" placeholder="筛选文件…" value="${esc(S.ws.filter || "")}">
    <div class="tree">${walk(root, "", 0) || '<div class="act-note">没有匹配的文件</div>'}</div>${S.ws.truncated ? '<div class="act-note">文件太多，只显示了一部分。</div>' : ""}`;
  const fi = $("#treeFilter"); fi.oninput = () => { S.ws.filter = fi.value; const pos = fi.selectionStart; renderActivity(); const n = $("#treeFilter"); n.focus(); n.setSelectionRange(pos, pos); };
}
async function openFile(path) {
  const ref = S.activityData.pr.head.ref, d = $("#viewerDlg"), box = $("#viewerBody");
  $("#viewerTitle").textContent = path; $("#viewerGh").href = `https://github.com/${cfg.repo}/blob/${ref}/${encPath(path)}`;
  box.innerHTML = skel(); openDialog(d);
  try {
    const url = await loadRepoBlob(ref, path);
    $("#viewerDl").onclick = () => download(path.split("/").pop(), url);
    if (IMG_EXT.test(path)) { box.innerHTML = `<div class="viewer-img"><img src="${url}" alt="${esc(path)}"></div>`; return; }
    const blob = await (await fetch(url)).blob();
    if (blob.size > 1.5e6) { box.innerHTML = `<div class="act-note" style="margin:16px">文件较大（${fmtSize(blob.size)}），请下载后查看。</div>`; return; }
    const text = await blob.text();
    if (/[\x00-\x08\x0E-\x1F]/.test(text.slice(0, 2000))) { box.innerHTML = `<div class="act-note" style="margin:16px">二进制文件，请下载后查看。</div>`; return; }
    box.innerHTML = `<table class="code-view"><tbody>${text.split("\n").map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l) || " "}</td></tr>`).join("")}</tbody></table>`;
  } catch (e) { box.innerHTML = `<div class="act-note" style="margin:16px">${esc(e.message)}</div>`; }
}

/* 合并 PR */
function addMergeBox() {
  const pr = S.activityData?.pr; if (!pr || pr.state !== "open" || pr.merged) return;
  const sec = $(".act-section", $("#actBody")); if (!sec || $("#mergeBox")) return;
  const box = document.createElement("div"); box.id = "mergeBox"; box.className = "merge-box";
  box.innerHTML = `<button class="btn primary" data-merge="${pr.number}">${icon("merge")}合并到 ${esc(pr.base.ref)}</button><span>把这个对话里 Claude 的改动合并进 ${esc(pr.base.ref)} 分支</span>`;
  sec.appendChild(box);
}
async function mergePr(num) {
  const pr = S.activityData?.pr; if (!pr) return;
  if (!await confirmDialog(`合并 PR #${num}？`, `会把分支 ${pr.head.ref} 的改动以“压缩合并”的方式合并进 ${pr.base.ref}。合并后在 GitHub Desktop 切换到 ${pr.base.ref} 再 Pull 就能拿到。`, "合并")) return;
  try {
    if (pr.draft) {
      const j = await ghJson("https://api.github.com/graphql", { method: "POST", body: JSON.stringify({ query: "mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}", variables: { id: pr.node_id } }) });
      if (j.errors?.length) throw new Error(`无法把草稿 PR 转为正式：${j.errors[0].message}`);
    }
    await gh(`/repos/${cfg.repo}/pulls/${num}/merge`, { method: "PUT", body: JSON.stringify({ merge_method: "squash" }) });
    toast(`PR #${num} 已合并`, { type: "success" }); S.activityData = null; renderActivity(); loadActivity();
  } catch (e) { toast(`合并失败：${e.message}`, { type: "error" }); }
}

/* 切换对话时，工作区跟着切到对应的 PR */
const _openThread = openThread;
openThread = function (t, o) { const before = prNum(); _openThread(t, o); if (S.activityOpen && prNum() !== before) { S.activityData = null; S.ws.files = null; S.ws.tree = null; renderActivity(); loadActivity(); } };

hydrateIcons();
render();
