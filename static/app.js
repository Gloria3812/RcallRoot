/**
 * 知识体系管理与复习提醒工具 · 前端逻辑
 */

const API = "/api";

console.log("🧠 知识体系 v3 — 逐级展开（ID 前缀修复）");

// ==================== 全局状态 ====================
let currentSubjectId = null;   // 当前选中的学科 ID
let currentChapterId = null;   // 当前添加知识点时使用的章节 ID
let expandedNodeIds = new Set(); // 记录已展开的章节/知识点 ID

// ==================== 登录 / 用户 ====================
const _origFetch = window.fetch;

// 全局拦截：任何 API 返回 401（未登录）时，自动弹出登录框
window.fetch = async function (...args) {
    const resp = await _origFetch(...args);
    if (resp.status === 401) {
        const ct = resp.headers.get("content-type") || "";
        if (ct.includes("application/json")) {
            try {
                const body = await resp.clone().json();
                if (body && body.code === "unauthorized") {
                    showLogin();
                }
            } catch (e) { /* 忽略 */ }
        }
    }
    return resp;
};

let currentUser = null;   // 当前登录用户 { id, account, nickname }
let authMode = "login";   // 'login' | 'register'

function setUser(user) {
    currentUser = user;
    const navUser = document.getElementById("nav-user");
    const avatar = document.getElementById("nav-user-avatar");
    const nameEl = document.getElementById("nav-user-name");
    if (user) {
        const display = user.nickname || user.account || "用户";
        navUser.classList.remove("hidden");
        avatar.textContent = (display[0] || "🌱").toUpperCase();
        nameEl.textContent = display;
        nameEl.title = user.account || "";
        // 菜单头部：昵称 + 账号（移动端隐藏了顶部昵称，这里仍能看到当前是谁）
        document.getElementById("nav-menu-title").textContent = display;
        const accountEl = document.getElementById("nav-menu-account");
        accountEl.textContent = user.account || "";
        accountEl.style.display = user.account && user.account !== display ? "block" : "none";
    } else {
        navUser.classList.add("hidden");
        closeUserMenu();
    }
}

function showLogin() {
    currentUser = null;
    closeUserMenu();
    document.getElementById("auth-overlay").classList.remove("hidden");
    document.getElementById("auth-error").textContent = "";
    document.getElementById("nav-user").classList.add("hidden");
}

// ==================== 右上角设置菜单 ====================
function toggleUserMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById("nav-menu");
    setUserMenuOpen(menu.classList.contains("hidden"));
}

function closeUserMenu() {
    setUserMenuOpen(false);
}

function setUserMenuOpen(open) {
    const menu = document.getElementById("nav-menu");
    const btn = document.getElementById("nav-menu-btn");
    if (!menu || !btn) return;
    menu.classList.toggle("hidden", !open);
    btn.classList.toggle("open", open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
}

// 点菜单外部 / 按 Esc 关闭
document.addEventListener("click", (e) => {
    const menu = document.getElementById("nav-menu");
    const btn = document.getElementById("nav-menu-btn");
    if (!menu || menu.classList.contains("hidden")) return;
    if (!menu.contains(e.target) && !btn.contains(e.target)) setUserMenuOpen(false);
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setUserMenuOpen(false);
});

function hideLogin() {
    document.getElementById("auth-overlay").classList.add("hidden");
}

function switchAuthMode(mode) {
    authMode = mode;
    const isLogin = mode === "login";
    document.getElementById("auth-tab-login").classList.toggle("active", isLogin);
    document.getElementById("auth-tab-register").classList.toggle("active", !isLogin);
    document.getElementById("auth-nickname-field").style.display = isLogin ? "none" : "block";
    document.getElementById("auth-remember-field").style.display = isLogin ? "flex" : "none";
    document.getElementById("auth-submit").textContent = isLogin ? "登录" : "注册";
    document.getElementById("auth-error").textContent = "";
}

async function submitAuth() {
    const account = document.getElementById("auth-account").value.trim();
    const password = document.getElementById("auth-password").value;
    const errEl = document.getElementById("auth-error");
    errEl.textContent = "";
    if (!account || !password) {
        errEl.textContent = "请填写账号和密码";
        return;
    }
    const btn = document.getElementById("auth-submit");
    btn.disabled = true;

    const payload = { account, password };
    const url = authMode === "login" ? API + "/auth/login" : API + "/auth/register";
    if (authMode === "login") {
        payload.remember = document.getElementById("auth-remember").checked;
    } else {
        payload.nickname = document.getElementById("auth-nickname").value.trim();
    }

    try {
        const resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            errEl.textContent = data.error || "操作失败，请重试";
            return;
        }
        setUser(data);
        hideLogin();
        loadSubjects();
        loadReviewBadge();
        loadErrorBadge();
        loadThinkingSetting();
        showToast(authMode === "login" ? "欢迎回来" : "注册成功，欢迎使用");
    } catch (e) {
        errEl.textContent = "网络错误，请重试";
    } finally {
        btn.disabled = false;
    }
}

async function doLogout() {
    try {
        await fetch(API + "/auth/logout", { method: "POST" });
    } catch (e) { /* 忽略 */ }
    currentUser = null;
    document.getElementById("subject-list").innerHTML = '<p class="text-mist text-sm">暂无学科</p>';
    showLogin();
    showToast("已退出登录");
}

// 登录框内回车提交
["auth-account", "auth-password", "auth-nickname"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("keydown", e => { if (e.key === "Enter") submitAuth(); });
});

// ==================== 修改密码 ====================
function openPasswordModal() {
    ["input-old-password", "input-new-password", "input-confirm-password"].forEach(id => {
        document.getElementById(id).value = "";
    });
    document.getElementById("password-error").textContent = "";
    showModal("modal-password");
    setTimeout(() => document.getElementById("input-old-password").focus(), 50);
}

async function submitPasswordChange() {
    const oldPwd = document.getElementById("input-old-password").value;
    const newPwd = document.getElementById("input-new-password").value;
    const confirmPwd = document.getElementById("input-confirm-password").value;
    const errEl = document.getElementById("password-error");
    errEl.textContent = "";

    if (!oldPwd || !newPwd) { errEl.textContent = "请填写当前密码和新密码"; return; }
    if (newPwd.length < 6) { errEl.textContent = "新密码至少 6 位"; return; }
    if (newPwd !== confirmPwd) { errEl.textContent = "两次输入的新密码不一致"; return; }
    if (newPwd === oldPwd) { errEl.textContent = "新密码不能与旧密码相同"; return; }

    const btn = document.getElementById("password-submit");
    btn.disabled = true;
    try {
        const resp = await fetch(API + "/auth/password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ old_password: oldPwd, new_password: newPwd })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            errEl.textContent = data.error || "修改失败，请重试";
            return;
        }
        closeModal("modal-password");
        showToast("密码已修改");
    } catch (e) {
        errEl.textContent = "网络错误，请重试";
    } finally {
        btn.disabled = false;
    }
}

// 修改密码框内回车提交
["input-old-password", "input-new-password", "input-confirm-password"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("keydown", e => { if (e.key === "Enter") submitPasswordChange(); });
});

// 启动：先确认登录状态，再决定显示登录框还是加载数据
async function boot() {
    try {
        const resp = await _origFetch(API + "/auth/me");
        if (resp.status === 401) {
            showLogin();
            return;
        }
        const user = await resp.json();
        setUser(user);
        hideLogin();
        loadSubjects();
        loadReviewBadge();
        loadErrorBadge();
        loadThinkingSetting();
    } catch (e) {
        showLogin();
    }
}

// ==================== 初始化 ====================
document.addEventListener("DOMContentLoaded", () => {
    // 注入兜底规则：确保 hidden 类绝对生效（Tailwind CDN 加载时序不可控时仍然可靠）
    const fixStyle = document.createElement("style");
    fixStyle.textContent = ".hidden{display:none!important}";
    document.head.appendChild(fixStyle);

    // 先摆好滑块再做别的事：DOMContentLoaded 里同步定位，一次绘制就是对的
    positionSliders();
    observeSliders();

    boot();

    window.addEventListener("resize", () => positionSliders(false));
    // 字体加载完成后宽度可能变化
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => positionSliders(false));
    }
    // 所有资源就绪后再兜一次
    window.addEventListener("load", () => positionSliders(false));
});

// ==================== 分段控件滑动指示器 ====================
// 滑块是绝对定位的，位置和宽度都取自「当前 tab 渲染后的真实尺寸」。
// 但 tab 的宽度不是一次就确定的：复习角标（77 / 8）是异步接口返回后才插进 DOM 的，
// 字体加载也会改变文字宽度。以前只在 window.load + 300ms 定位一次，角标一出现
// 整个 tab 变宽、滑块还停在旧位置 —— 就是刷新时"先错位、再滑回去"的根因。
// 现在：DOMContentLoaded 同步定位一次，之后用 ResizeObserver 跟随尺寸变化。
let _sliderAnimUntil = 0;   // 切换动画的结束时间，用来判断"现在是不是正在滑"

function moveTabSlider(containerId, activeBtnId, animate = true) {
    const container = document.getElementById(containerId);
    const activeBtn = document.getElementById(activeBtnId);
    if (!container || !activeBtn) return;
    const slider = container.querySelector(".tab-slider");
    if (!slider) return;

    if (animate) {
        _sliderAnimUntil = performance.now() + 400;
    } else if (performance.now() < _sliderAnimUntil) {
        // 用户刚点了 tab、滑块还在滑：这时候如果有角标/尺寸变化来重排，
        // 不能抢过去用 transition:none 硬跳，弹性就没了 —— 让它平滑地改目标
        animate = true;
    }
    if (!animate) {
        // 非切换时（加载、缩放、角标）的重新定位必须瞬时完成，否则会看到滑块从旧位置滑过去
        slider.style.transition = "none";
    }
    slider.style.left = activeBtn.offsetLeft + "px";
    slider.style.width = activeBtn.offsetWidth + "px";
    if (activeBtn.offsetWidth > 0) slider.style.visibility = "visible";
    if (!animate) {
        void slider.offsetWidth;         // 强制回流，让 transition:none 立刻生效
        slider.style.transition = "";    // 恢复 CSS 里的过渡（.ready 才真正有动画）
    }
}

// 重新定位所有滑块。animate=false 用于布局变化，true 用于用户点击切换 tab
function positionSliders(animate = false) {
    const navActive = document.querySelector(".nav-tab.active");
    const revActive = document.querySelector("#review-modes button.active");
    if (navActive) moveTabSlider("nav-tabs", navActive.id, animate);
    if (revActive) moveTabSlider("review-modes", revActive.id, animate);
    // 首次定位完成后才开启过渡动画，避免首帧抖到正确位置的过程被动画放大
    if (!animate) document.querySelectorAll(".tab-slider").forEach(s => s.classList.add("ready"));
}

// 只重排复习页里的「列表 / 闪卡」滑块（不动顶部 tab，避免打断切换动画）
function positionReviewSlider() {
    const revActive = document.querySelector("#review-modes button.active");
    if (revActive) moveTabSlider("review-modes", revActive.id, false);
}

// 监听每个 tab 的尺寸变化（角标出现、字体加载、窗口缩放、面板从隐藏切到显示都会触发）
let _sliderRO = null;
function observeSliders() {
    if (!("ResizeObserver" in window)) return;
    const targets = document.querySelectorAll("#nav-tabs .nav-tab, #review-modes button");
    if (!targets.length) return;
    if (_sliderRO) _sliderRO.disconnect();
    _sliderRO = new ResizeObserver(() => positionSliders(false));
    targets.forEach(t => _sliderRO.observe(t));
}

// ==================== Tab 切换 ====================
function switchTab(tab) {
    // 原子切换：只移除当前激活的，立刻加上新的，中间不留无激活状态
    const curPanel = document.querySelector(".tab-panel.active");
    const curBtn = document.querySelector(".nav-tab.active");
    if (curPanel) curPanel.classList.remove("active");
    if (curBtn) curBtn.classList.remove("active");
    document.getElementById("panel-" + tab).classList.add("active");
    document.getElementById("tab-" + tab).classList.add("active");
    moveTabSlider("nav-tabs", "tab-" + tab);

    if (tab === "review") {
        loadReviewFilters(); loadTodayReviews(); loadTodayErrors();
        // 只重排复习页内的分段控件。这里千万不能用 positionSliders()——
        // 它会把顶部 tab 滑块也一起瞬时摆正，正好打断刚刚开始的弹性动画。
        requestAnimationFrame(positionReviewSlider);
    }
    if (tab === "knowledge") loadSubjects();
    if (tab === "stats") loadStats();
}

// ==================== 弹窗 ====================
function showModal(id) { document.getElementById(id).classList.remove("hidden"); }
function closeModal(id) { document.getElementById(id).classList.add("hidden"); }

// 点击遮罩关闭弹窗
document.addEventListener("click", (e) => {
    if (e.target.classList.contains("modal-overlay")) e.target.classList.add("hidden");
});

// ==================== 学科 ====================
async function loadSubjects() {
    const res = await fetch(API + "/subjects");
    const subjects = await res.json();
    const container = document.getElementById("subject-list");

    if (subjects.length === 0) {
        container.innerHTML = '<p style="color:#86868B;font-size:12px;">暂无学科</p>';
        return;
    }

    container.innerHTML = subjects.map(s => `
        <div class="subject-item ${currentSubjectId === s.id ? 'selected' : ''}"
            data-subject-id="${s.id}"
            onclick="selectSubject(${s.id})">
            <span class="subject-dot" style="background:${s.color};"></span>
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(s.name)}</span>
            <span style="font-size:10px;color:#86868B;flex-shrink:0;">${s.mastered}/${s.total}</span>
            <button onclick="event.stopPropagation(); confirmDeleteSubject(${s.id}, '${esc(s.name)}')"
                style="background:none;border:none;color:#86868B;cursor:pointer;font-size:11px;padding:2px;opacity:0.4;" title="删除学科">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
        </div>
        <div id="chapters-${s.id}" class="chapter-list ${currentSubjectId === s.id ? 'expanded' : ''}" style="margin-left:20px;margin-bottom:4px;"></div>
    `).join("");

    // 加载已展开学科的章节
    if (currentSubjectId) {
        loadChapters(currentSubjectId);
    }
}

function showAddSubject() {
    document.getElementById("input-subject-name").value = "";
    showModal("modal-subject");
    document.getElementById("input-subject-name").focus();
}

async function addSubject() {
    const name = document.getElementById("input-subject-name").value.trim();
    const color = document.getElementById("input-subject-color").value;
    if (!name) return alert("请输入学科名称");

    const res = await fetch(API + "/subjects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, color })
    });
    if (!res.ok) {
        const err = await res.json();
        return alert(err.error);
    }
    closeModal("modal-subject");
    await loadSubjects();
    await loadReviewBadge();
}

function confirmDeleteSubject(id, name) {
    document.getElementById("confirm-msg").textContent = `确定删除学科「${name}」及其所有章节和知识点吗？此操作不可恢复。`;
    document.getElementById("confirm-btn").onclick = () => deleteSubject(id);
    showModal("modal-confirm");
}

async function deleteSubject(id) {
    await fetch(API + "/subjects/" + id, { method: "DELETE" });
    closeModal("modal-confirm");
    if (currentSubjectId === id) {
        currentSubjectId = null;
        document.getElementById("detail-panel").innerHTML =
            '<p class="text-gray-500 text-center mt-20">👈 选择左侧学科查看知识点</p>';
    }
    await loadSubjects();
    await loadReviewBadge();
}

async function selectSubject(id) {
    const svg = document.getElementById("mindmap-svg");
    const placeholder = document.getElementById("mindmap-placeholder");

    // —— 点击已选中学科 → 收起，回到初始状态 ——
    if (currentSubjectId === id) {
        // 章节收起 + 导图淡出，同步开始
        const chaptersEl = document.getElementById("chapters-" + id);
        if (chaptersEl) chaptersEl.classList.remove("expanded");
        const item = document.querySelector(`.subject-item[data-subject-id="${id}"]`);
        if (item) item.classList.remove("selected");
        if (svg) svg.style.opacity = "0";
        if (placeholder) { placeholder.style.display = ""; placeholder.style.opacity = ""; }

        await new Promise(r => setTimeout(r, 700));

        currentSubjectId = null;
        expandedNodeIds.clear();
        loadSubjects();

        if (svg) {
            svg.style.display = "none";
            svg.innerHTML = "";
            svg.style.opacity = "1";
        }
        document.getElementById("mindmap-controls").classList.add("hidden");
        document.getElementById("node-popup").classList.add("hidden");
        return;
    }

    // —— 切换学科 ——
    const prevId = currentSubjectId;
    const isFirstSelect = !prevId;

    // 第一步：旧章节收起 + 旧导图淡出，同步进行
    if (prevId) {
        const oldChapters = document.getElementById("chapters-" + prevId);
        const oldItem = document.querySelector(`.subject-item[data-subject-id="${prevId}"]`);
        if (oldChapters) oldChapters.classList.remove("expanded");
        if (oldItem) oldItem.classList.remove("selected");
    }
    // 导图淡出到空白，不弹占位图
    if (svg && svg.style.display === "block") svg.style.opacity = "0";
    // 首次选择无动画等待，切换时等待章节收起 + 导图淡出
    await new Promise(r => setTimeout(r, isFirstSelect ? 100 : 700));

    // 第二步：切换状态 + 渲染新内容
    currentSubjectId = id;
    expandedNodeIds.clear();
    // 更新移动端章节条标签
    const mobileLabel = document.getElementById("mobile-chapter-label");
    const subjItem = document.querySelector(`.subject-item[data-subject-id="${id}"] span:not(.subject-dot)`);
    if (mobileLabel && subjItem) mobileLabel.textContent = subjItem.textContent.trim() + " · 章节";
    const newItem = document.querySelector(`.subject-item[data-subject-id="${id}"]`);
    if (newItem) newItem.classList.add("selected");
    if (svg) svg.style.display = "block";

    await loadChapters(id);
    await renderMindMap(id);

    // 第三步：新章节展开 + 新导图淡入，同步进行
    const newChapters = document.getElementById("chapters-" + id);
    if (newChapters) newChapters.classList.add("expanded");
    if (svg) {
        // 通过设置 inline opacity 触发 CSS transition；
        // 先用 setTimeout 归零，再 rAF 设回 1，确保浏览器先绘制 0 帧再过渡
        svg.style.opacity = "0";
        // rAF 在主线程下一帧触发；部分移动浏览器可能节流，加 setTimeout 兜底
        const fadeIn = () => { svg.style.opacity = "1"; };
        requestAnimationFrame(fadeIn);
        setTimeout(fadeIn, 80);
    }
}

// ==================== 章节侧栏 ====================
async function loadChapters(subjectId) {
    const res = await fetch(API + "/subjects/" + subjectId + "/chapters");
    const chapters = await res.json();
    const container = document.getElementById("chapters-" + subjectId);
    if (!container) return;

    if (chapters.length === 0) {
        container.innerHTML = '<p style="color:#86868B;font-size:11px;margin:0 0 0 20px;">暂无章节</p>';
    } else {
        container.innerHTML = chapters.map(ch => `
            <div data-chapter-id="${ch.id}" data-chapter-name="${escAttr(ch.name)}"
                style="display:flex;align-items:center;gap:8px;padding:5px 0 5px 20px;font-size:13px;color:#1D1D1F;cursor:default;border-radius:6px;transition:background 0.15s;"
                onmouseenter="this.style.background='#F2F1ED'" onmouseleave="this.style.background='transparent'">
                <span style="width:5px;height:5px;border-radius:50%;background:#C4B99A;flex-shrink:0;"></span>
                <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ch.name)}</span>
                <span style="font-size:10px;color:#86868B;flex-shrink:0;">${ch.kp_count}</span>
            </div>
        `).join("");
    }
    container.innerHTML += `
        <button onclick="event.stopPropagation(); showAddChapter(${subjectId})"
            style="display:flex;align-items:center;gap:6px;padding:5px 0 5px 20px;font-size:12px;color:#3D6B4F;background:none;border:none;cursor:pointer;opacity:0.6;transition:opacity 0.15s;width:100%;"
            onmouseenter="this.style.opacity='1'" onmouseleave="this.style.opacity='0.6'">
            <span style="font-size:14px;line-height:1;">+</span> 添加章节
        </button>
    `;

    // 如果移动端抽屉开着，同步刷新
    const sheet = document.getElementById("chapter-sheet-overlay");
    if (sheet && !sheet.classList.contains("hidden")) {
        refreshChapterSheet();
    }
}

function showAddChapter(subjectId) {
    currentSubjectId = subjectId;
    document.getElementById("input-chapter-name").value = "";
    showModal("modal-chapter");
    document.getElementById("input-chapter-name").focus();
}

// ==================== 移动端章节底部抽屉 ====================
async function openChapterSheet() {
    if (!currentSubjectId) {
        showToast("请先选择学科");
        return;
    }
    const overlay = document.getElementById("chapter-sheet-overlay");
    overlay.classList.remove("hidden");
    await refreshChapterSheet();
}

function closeChapterSheet() {
    document.getElementById("chapter-sheet-overlay").classList.add("hidden");
}

async function refreshChapterSheet() {
    if (!currentSubjectId) return;
    const res = await fetch(API + "/subjects/" + currentSubjectId + "/chapters");
    const chapters = await res.json();
    const listEl = document.getElementById("chapter-sheet-list");
    const titleEl = document.getElementById("chapter-sheet-title");

    // 更新标题为学科名
    const subjRes = await fetch(API + "/subjects");
    const subjects = await subjRes.json();
    const subj = subjects.find(s => s.id === currentSubjectId);
    if (subj) titleEl.textContent = subj.name + " · 章节";
    else titleEl.textContent = "章节";

    if (chapters.length === 0) {
        listEl.innerHTML = '<p style="color:#86868B;font-size:13px;text-align:center;padding:20px;">暂无章节</p>';
    } else {
        listEl.innerHTML = chapters.map(ch => `
            <div class="sheet-chapter-row" data-chapter-id="${ch.id}" data-chapter-name="${escAttr(ch.name)}">
                <span class="sheet-chapter-dot"></span>
                <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ch.name)}</span>
                <span class="sheet-chapter-count">${ch.kp_count}个知识点</span>
            </div>
        `).join("");
    }

    // 确保添加按钮指向当前学科
    document.getElementById("chapter-sheet-add-btn").onclick = () => {
        closeChapterSheet();
        showAddChapter(currentSubjectId);
    };
}

function confirmDeleteChapter(subjectId, chapterId, name) {
    currentSubjectId = subjectId;
    document.getElementById("confirm-msg").textContent = `确定删除章节「${name}」及其所有知识点吗？`;
    document.getElementById("confirm-btn").onclick = () => deleteChapter(chapterId);
    showModal("modal-confirm");
}

// ==================== 章节/知识点 CRUD ====================

async function addChapter() {
    const name = document.getElementById("input-chapter-name").value.trim();
    if (!name) return alert("请输入章节名称");

    await fetch(API + "/subjects/" + currentSubjectId + "/chapters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name })
    });
    closeModal("modal-chapter");
    await loadSubjects();
    if (currentSubjectId) renderMindMap(currentSubjectId);
}

async function deleteChapter(chapterId) {
    await fetch(API + "/chapters/" + chapterId, { method: "DELETE" });
    closeModal("modal-confirm");
    await loadSubjects();
    await loadReviewBadge();
    if (currentSubjectId) renderMindMap(currentSubjectId);
}

async function addPoint() {
    const name = document.getElementById("input-point-name").value.trim();
    const note = document.getElementById("input-point-note").value.trim();
    if (!name) return alert("请输入知识点名称");

    await fetch(API + "/chapters/" + currentChapterId + "/points", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, note })
    });
    closeModal("modal-point");
    expandedNodeIds.add("ch_" + currentChapterId); // 自动展开章节
    await loadSubjects();
    await loadReviewBadge();
    if (currentSubjectId) renderMindMap(currentSubjectId);
}

async function deletePoint(pointId) {
    await fetch(API + "/points/" + pointId, { method: "DELETE" });
    closeModal("modal-confirm");
    await loadSubjects();
    await loadReviewBadge();
    if (currentSubjectId) renderMindMap(currentSubjectId);
}

function showAddPoint(subjectId, chapterId) {
    currentSubjectId = subjectId;
    currentChapterId = chapterId;
    document.getElementById("input-point-name").value = "";
    document.getElementById("input-point-note").value = "";
    showModal("modal-point");
    document.getElementById("input-point-name").focus();
}

function confirmDeletePoint(pointId, name, subjectId, chapterId) {
    currentSubjectId = subjectId;
    currentChapterId = chapterId;
    document.getElementById("confirm-msg").textContent = `确定删除知识点「${name}」吗？`;
    document.getElementById("confirm-btn").onclick = () => deletePoint(pointId);
    showModal("modal-confirm");
}

async function renameChapter(chapterId) {
    const oldName = ctxTarget ? ctxTarget.name : "";
    const newName = prompt("重命名章节：", oldName);
    if (!newName || !newName.trim() || newName.trim() === oldName) return;
    const res = await fetch(API + "/chapters/" + chapterId, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName.trim() })
    });
    if (!res.ok) { showToast("重命名失败"); return; }
    showToast("已重命名");
    await loadSubjects();
    if (currentSubjectId) renderMindMap(currentSubjectId);
}

async function renamePoint(pointId) {
    const oldName = ctxTarget ? ctxTarget.name : "";
    const newName = prompt("重命名知识点：", oldName);
    if (!newName || !newName.trim() || newName.trim() === oldName) return;
    const res = await fetch(API + "/points/" + pointId, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName.trim() })
    });
    if (!res.ok) { showToast("重命名失败"); return; }
    showToast("已重命名");
    await loadSubjects();
    if (currentSubjectId) renderMindMap(currentSubjectId);
}

// ==================== 思维导图渲染（对称居中布局） ====================

const MM = {
    svg: null, g: null,
    scale: 1, tx: 0, ty: 0,
    panning: false, px: 0, py: 0,
    subjectColor: "#3D6B4F",
    nw: 148, nh: 36,
    hGap: 170, vGap: 10,
    catColors: [
        { bg: '#FFFDF0', border: '#E0D39C', text: '#5C4E1F', accent: '#D4B84C', groupBg: '#FFFEF8' },
        { bg: '#F0F6FE', border: '#A8C8E8', text: '#2C4C6C', accent: '#5C8CC4', groupBg: '#F7FAFE' },
        { bg: '#F0F9F2', border: '#A4D4AC', text: '#2C5C34', accent: '#5CA864', groupBg: '#F7FCF8' },
        { bg: '#FEF2F6', border: '#E4B0C4', text: '#5C2C40', accent: '#C47C94', groupBg: '#FEFAFC' },
        { bg: '#F4F0FA', border: '#C0A8DC', text: '#3C285C', accent: '#8C6CB4', groupBg: '#FAF8FC' },
        { bg: '#FFF7EE', border: '#E0C8A0', text: '#5C3C1C', accent: '#C8944C', groupBg: '#FFFBF6' },
    ],
};

function getLevelX(level) { return 60 + level * MM.hGap; }

// 扁平列表 → 树
function buildPointTree(points) {
    const map = {};
    const roots = [];
    for (const p of points) map[p.id] = { ...p, children: [], _expanded: expandedNodeIds.has("kp_" + p.id) };
    for (const p of Object.values(map)) {
        if (p.parent_id && map[p.parent_id]) map[p.parent_id].children.push(p);
        else if (!p.parent_id) roots.push(p);
    }
    return roots;
}

// 展开/折叠切换
async function toggleNode(nodeId) {
    if (expandedNodeIds.has(nodeId)) {
        expandedNodeIds.delete(nodeId);
    } else {
        expandedNodeIds.add(nodeId);
    }
    if (currentSubjectId) {
        const savedScale = MM.scale;
        const svgEl = MM.svg;
        // 记录被点击节点在屏幕上的位置（重绘后用它反算 tx/ty）
        let nodeScreenX = 0, nodeScreenY = 0;
        if (svgEl) {
            const nodeEl = svgEl.querySelector(`[data-id="${nodeId}"]`);
            if (nodeEl) {
                const nvbx = parseFloat(nodeEl.getAttribute('data-x'));
                const nvby = parseFloat(nodeEl.getAttribute('data-y'));
                const sw = svgEl.clientWidth;
                const sh = svgEl.clientHeight;
                const vbW = svgEl.viewBox.baseVal.width;
                const vbH = svgEl.viewBox.baseVal.height;
                // screen = vb * scale * (screen/viewBox_ratio) + tx
                nodeScreenX = nvbx * savedScale * (sw / vbW) + MM.tx;
                nodeScreenY = nvby * savedScale * (sh / vbH) + MM.ty;
            }
        }
        await renderMindMap(currentSubjectId);
        stopInertia();
        MM.scale = savedScale;
        // 重绘后找到同一个节点，让它的屏幕位置不变
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                if (!MM.svg) return;
                const newNodeEl = MM.svg.querySelector(`[data-id="${nodeId}"]`);
                if (!newNodeEl) return;
                const nvbx = parseFloat(newNodeEl.getAttribute('data-x'));
                const nvby = parseFloat(newNodeEl.getAttribute('data-y'));
                const sw = MM.svg.clientWidth;
                const sh = MM.svg.clientHeight;
                const vbW = MM.svg.viewBox.baseVal.width;
                const vbH = MM.svg.viewBox.baseVal.height;
                // tx = screen - vb * scale * ratio （反转上面的公式）
                MM.tx = nodeScreenX - nvbx * savedScale * (sw / vbW);
                MM.ty = nodeScreenY - nvby * savedScale * (sh / vbH);
                applyTransform();
            });
        });
    }
}

// 在节点右侧添加展开/折叠小圆钮（极简版）
function addExpandToggle(g, x, y, w, h, nodeId, hasChildren, isExpanded, color) {
    if (!hasChildren) return;
    const cx = x + w + 1;
    const cy = y + h / 2;
    const r = 6;
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.style.cursor = "pointer";
    group.setAttribute("class", "mm-expand-toggle");

    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", cx); circle.setAttribute("cy", cy);
    circle.setAttribute("r", r);
    circle.setAttribute("fill", "#fff");
    circle.setAttribute("stroke", color);
    circle.setAttribute("stroke-width", "1.5");
    group.appendChild(circle);

    // 用线条画 +/- 而不是文字，更简洁
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", cx - 3); line.setAttribute("y1", cy);
    line.setAttribute("x2", cx + 3); line.setAttribute("y2", cy);
    line.setAttribute("stroke", color);
    line.setAttribute("stroke-width", "1.5");
    line.setAttribute("stroke-linecap", "round");
    group.appendChild(line);

    if (!isExpanded) {
        const vline = document.createElementNS("http://www.w3.org/2000/svg", "line");
        vline.setAttribute("x1", cx); vline.setAttribute("y1", cy - 3);
        vline.setAttribute("x2", cx); vline.setAttribute("y2", cy + 3);
        vline.setAttribute("stroke", color);
        vline.setAttribute("stroke-width", "1.5");
        vline.setAttribute("stroke-linecap", "round");
        group.appendChild(vline);
    }

    group.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleNode(nodeId);
    });
    g.appendChild(group);
}

// 递归计算子树高度
function subtreeHeight(node) {
    if (!node.children || node.children.length === 0 || !node._expanded) {
        return MM.nh + MM.vGap;
    }
    let h = 0;
    for (const c of node.children) h += subtreeHeight(c);
    return Math.max(MM.nh + MM.vGap, h);
}

// 递归渲染子树：父节点垂直居中于子节点组，返回占用的总高度
function renderTree(g, nodes, level, startY, pRightX, pCenterY, catColor) {
    let y = startY;
    const x = getLevelX(level);
    // 使用分类颜色作为子节点的连线色
    const lineColor = catColor ? catColor.border : "#e2e8f0";

    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];

        // 计算子节点总高
        let kidsH = 0;
        if (node.children && node.children.length > 0 && node._expanded) {
            for (const c of node.children) kidsH += subtreeHeight(c);
        }

        // 父节点在子节点组中垂直居中
        const blockH = Math.max(MM.nh + MM.vGap, kidsH);
        const nodeY = kidsH > MM.nh ? y + (kidsH - MM.nh) / 2 : y + (blockH - MM.nh) / 2;
        node._y = nodeY;
        node._x = x;

        // 连线（正交折线）
        drawOrthogonalLine(g, pRightX, pCenterY, x, nodeY + MM.nh / 2, lineColor);

        // KP 节点（白色卡片，细边框）
        const isLeaf = !(node.children && node.children.length > 0);
        const kpFill = "#fff";
        const kpStroke = isLeaf ? "#e2e8f0" : (catColor ? catColor.border : "#e2e8f0");
        const kpText = "#1e293b";

        const kpGroup = makeNode(g, x, nodeY, MM.nw, MM.nh, node.name, kpFill, kpText, kpStroke, "kp", node.id);
        const hasKids = node.children && node.children.length > 0;
        kpGroup.setAttribute("data-has-children", hasKids ? "true" : "false");
        addExpandToggle(g, x, nodeY, MM.nw, MM.nh, "kp_" + node.id, hasKids, node._expanded, catColor ? catColor.accent : "#94a3b8");

        // 状态圆点（叶子节点左侧）
        if (!hasKids) {
            const scMap = {
                "mastered": "#3D6B4F",
                "overdue": "#D94E3C",
                "pending": "#E8B34B"
            };
            const statusColor = scMap[node.status] || "#94a3b8";
            makeDot(g, x + 8, nodeY + MM.nh / 2, statusColor);
        }

        // + 按钮
        const plusBtn = makeSvgBtn(g, x + MM.nw + 4, nodeY + 4, 20, 16, "+", catColor ? catColor.accent : "#94a3b8", () => {
            currentChapterId = node.chapter_id;
            if (currentSubjectId) showAddSubPoint(currentSubjectId, node.id);
        });
        plusBtn.setAttribute("class", "mm-hover-btn");
        plusBtn.setAttribute("opacity", "0");

        // 递归子节点
        if (node.children && node.children.length > 0 && node._expanded) {
            renderTree(g, node.children, level + 1, y, x + MM.nw, nodeY + MM.nh / 2, catColor);
        }

        y += blockH;
    }
    return y - startY;
}

// ================ 主渲染 ================

async function renderMindMap(subjectId) {
    const [subjectsRes, chaptersRes] = await Promise.all([
        fetch(API + "/subjects"),
        fetch(API + "/subjects/" + subjectId + "/chapters")
    ]);
    const subjects = await subjectsRes.json();
    const chapters = await chaptersRes.json();
    const subject = subjects.find(s => s.id === subjectId);
    if (!subject) return;

    MM.subjectColor = subject.color;

    // 获取每个章节的知识点树（并行请求，避免部署环境串行延迟）
    await Promise.all(chapters.map(async (ch) => {
        const res = await fetch(API + "/chapters/" + ch.id + "/points");
        ch.pointTree = buildPointTree(await res.json());
    }));

    // ---- 计算布局高度（折叠时只算章节自身） ----
    let totalContentH = 0;
    for (const ch of chapters) {
        const isExpanded = expandedNodeIds.has("ch_" + ch.id);
        if (!isExpanded || ch.pointTree.length === 0) {
            totalContentH += MM.nh + MM.vGap * 3;
        } else {
            let chH = MM.nh + MM.vGap;
            for (const root of ch.pointTree) chH += subtreeHeight(root);
            totalContentH += Math.max(MM.nh + MM.vGap * 3, chH);
        }
    }
    totalContentH += (chapters.length - 1) * MM.vGap * 2;
    const svgH = Math.max(500, totalContentH + 120);

    // ---- 准备 SVG ----
    const svg = document.getElementById("mindmap-svg");
    document.getElementById("mindmap-placeholder").style.display = "none";
    svg.style.display = "block";
    document.getElementById("mindmap-controls").classList.remove("hidden");

    MM.svg = svg;
    MM.scale = 1; MM.tx = 0; MM.ty = 0;
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.setAttribute("viewBox", `0 0 1200 ${svgH}`);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

    // 清空重建
    svg.innerHTML = `
        <defs>
            <filter id="mm-hover-shadow">
                <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#000" flood-opacity="0.10"/>
            </filter>
            <filter id="mm-root-shadow">
                <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#000" flood-opacity="0.14"/>
            </filter>
        </defs>
    `;
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.setAttribute("id", "mindmap-g");
    svg.appendChild(g);
    MM.g = g;

    // ---- 学科根节点（左侧垂直居中） ----
    const subjectX = 30;
    const subjectY = (svgH - MM.nh) / 2;
    makeNode(g, subjectX, subjectY, MM.nw, MM.nh, subject.name, MM.subjectColor, "#fff", MM.subjectColor, "subject", subject.id);
    // 根节点加阴影
    const rootRect = g.lastChild.querySelector("rect");
    if (rootRect) rootRect.setAttribute("filter", "url(#mm-root-shadow)");

    if (chapters.length === 0) {
        const txt = document.createElementNS("http://www.w3.org/2000/svg", "text");
        txt.setAttribute("x", subjectX + MM.nw + 40);
        txt.setAttribute("y", subjectY + MM.nh / 2 + 5);
        txt.setAttribute("fill", "#94a3b8");
        txt.setAttribute("font-size", "13");
        txt.setAttribute("font-family", "system-ui, -apple-system, sans-serif");
        txt.textContent = "点击「+ 添加章节」开始构建知识树";
        g.appendChild(txt);
        setupMindMapEvents();
        return;
    }

    // ---- 章节：垂直排列在学科右侧 ----
    const chBlocks = chapters.map(ch => {
        const isExpanded = expandedNodeIds.has("ch_" + ch.id);
        if (!isExpanded || ch.pointTree.length === 0) {
            return { chapter: ch, height: MM.nh + MM.vGap * 3 };
        }
        let h = MM.nh + MM.vGap;
        for (const root of ch.pointTree) h += subtreeHeight(root);
        return { chapter: ch, height: Math.max(MM.nh + MM.vGap * 3, h) };
    });

    const totalBlockH = chBlocks.reduce((s, b) => s + b.height + MM.vGap * 2, 0);
    let cy = (svgH - totalBlockH) / 2;

    for (let ci = 0; ci < chBlocks.length; ci++) {
        const block = chBlocks[ci];
        const ch = block.chapter;
        const chX = getLevelX(1);
        const chY = cy + (block.height - MM.nh) / 2;

        // 分配分类颜色
        const catColor = MM.catColors[ci % MM.catColors.length];

        // ---- 分组背景矩形 ----
        const hasKids = ch.pointTree.length > 0;
        const chExpanded = expandedNodeIds.has("ch_" + ch.id);
        const effectiveBlockH = (hasKids && chExpanded)
            ? block.height + MM.vGap
            : MM.nh + MM.vGap * 3;

        const groupPad = 16;
        const groupRx = chX - groupPad;
        const groupRy = cy - groupPad / 2;
        const groupRw = 800; // 足够宽以覆盖子节点
        const groupRh = effectiveBlockH + groupPad;

        const groupBg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        groupBg.setAttribute("x", groupRx);
        groupBg.setAttribute("y", groupRy);
        groupBg.setAttribute("width", groupRw);
        groupBg.setAttribute("height", groupRh);
        groupBg.setAttribute("rx", "14");
        groupBg.setAttribute("fill", catColor.groupBg);
        groupBg.setAttribute("stroke", catColor.border);
        groupBg.setAttribute("stroke-width", "0.5");
        groupBg.setAttribute("stroke-dasharray", "4 4");
        groupBg.setAttribute("opacity", "0.7");
        g.appendChild(groupBg);

        // ---- 连线：根节点 → 章节（正交） ----
        drawOrthogonalLine(g, subjectX + MM.nw, subjectY + MM.nh / 2, chX, chY + MM.nh / 2, catColor.border);

        // ---- 章节节点（分类彩色卡片） ----
        const chNodeGroup = makeNode(g, chX, chY, MM.nw, MM.nh, ch.name, catColor.bg, catColor.text, catColor.border, "chapter", ch.id);
        chNodeGroup.setAttribute("data-has-children", hasKids ? "true" : "false");
        addExpandToggle(g, chX, chY, MM.nw, MM.nh, "ch_" + ch.id, hasKids, chExpanded, catColor.accent);

        // +KP 按钮
        const ab = makeSvgBtn(g, chX + MM.nw + 4, chY + 4, 20, 16, "+", catColor.accent,
            () => { showAddPoint(currentSubjectId, ch.id); });
        ab.setAttribute("class", "mm-hover-btn");
        ab.setAttribute("opacity", "0");

        // 只有展开时才渲染子知识点
        if (hasKids && chExpanded) {
            renderTree(g, ch.pointTree, 2, cy, chX + MM.nw, chY + MM.nh / 2, catColor);
        }

        cy += block.height + MM.vGap * 2;
    }

    setupMindMapEvents();
}

// ================ SVG 绘制原语 ================

function makeNode(g, x, y, w, h, label, fill, textColor, stroke, type, id) {
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.setAttribute("class", "mm-node");
    group.setAttribute("data-type", type);
    group.setAttribute("data-id", id);
    group.setAttribute("data-name", label);
    group.setAttribute("data-x", x);
    group.setAttribute("data-y", y);
    group.style.cursor = "pointer";

    const rx = type === "subject" ? "12" : "8";
    const sw = type === "subject" ? "2" : "1";

    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("x", x); rect.setAttribute("y", y);
    rect.setAttribute("width", w); rect.setAttribute("height", h);
    rect.setAttribute("rx", rx);
    rect.setAttribute("fill", fill);
    rect.setAttribute("stroke", stroke);
    rect.setAttribute("stroke-width", sw);
    rect.setAttribute("class", "mm-node-rect");
    rect.setAttribute("data-fill", fill);
    rect.setAttribute("data-stroke", stroke);
    group.appendChild(rect);

    // 截断长文本
    const maxChars = Math.floor((w - 28) / 7.5);
    const display = label.length > maxChars ? label.substring(0, maxChars - 1) + ".." : label;

    const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
    text.setAttribute("x", x + w / 2);
    text.setAttribute("y", y + h / 2);
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("dominant-baseline", "central");
    text.setAttribute("fill", textColor);
    text.setAttribute("font-size", type === "subject" ? "14" : "12.5");
    text.setAttribute("font-weight", type === "subject" ? "600" : "500");
    text.setAttribute("font-family", "system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif");
    text.textContent = display;
    group.appendChild(text);

    // Hover 效果：通过 CSS 无法直接控制 SVG rect，用 JS 事件
    group.addEventListener("mouseenter", () => {
        rect.setAttribute("stroke", "#94a3b8");
        rect.setAttribute("stroke-width", type === "subject" ? "2.5" : "1.8");
        rect.setAttribute("filter", "url(#mm-hover-shadow)");
    });
    group.addEventListener("mouseleave", () => {
        rect.setAttribute("stroke", stroke);
        rect.setAttribute("stroke-width", sw);
        rect.setAttribute("filter", "none");
    });

    group.addEventListener("click", (e) => {
        e.stopPropagation();
        if (type === "kp") {
            const hasKids = group.getAttribute("data-has-children") === "true";
            if (hasKids) { toggleNode("kp_" + id); }
            else { showKpPopup(id, x, y, e); }
        } else if (type === "chapter") {
            const hasKids = group.getAttribute("data-has-children") === "true";
            if (hasKids) { toggleNode("ch_" + id); }
            else { showAddPoint(currentSubjectId, id); }
        }
    });

    // 右键（桌面端）弹出操作菜单
    group.addEventListener("contextmenu", (e) => {
        if (type === "subject") return; // 学科根节点不提供右键菜单
        e.preventDefault();
        e.stopPropagation();
        showNodeContextMenu(type, id, label, e.clientX, e.clientY);
    });

    g.appendChild(group);
    return group;
}

function makeDot(g, cx, cy, color) {
    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    c.setAttribute("cx", cx); c.setAttribute("cy", cy);
    c.setAttribute("r", "4.5");
    c.setAttribute("fill", color);
    g.appendChild(c);
}

function makeSvgBtn(g, x, y, w, h, label, color, onClick) {
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.style.cursor = "pointer";
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    r.setAttribute("x", x); r.setAttribute("y", y);
    r.setAttribute("width", w); r.setAttribute("height", h);
    r.setAttribute("rx", "6"); r.setAttribute("fill", color);
    r.setAttribute("opacity", "0.9");
    group.appendChild(r);
    const t = document.createElementNS("http://www.w3.org/2000/svg", "text");
    t.setAttribute("x", x + w / 2); t.setAttribute("y", y + h / 2);
    t.setAttribute("text-anchor", "middle");
    t.setAttribute("dominant-baseline", "central");
    t.setAttribute("fill", "#fff"); t.setAttribute("font-size", "12");
    t.setAttribute("font-weight", "bold");
    t.textContent = label;
    group.appendChild(t);
    group.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
    g.appendChild(group);
    return group;
}

function drawOrthogonalLine(g, x1, y1, x2, y2, color) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const midX = x1 + (x2 - x1) * 0.5;
    const d = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", color);
    path.setAttribute("stroke-width", "1");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    g.appendChild(path);
}

// ================ 交互 ================

function setupMindMapEvents() {
    const svg = MM.svg; if (!svg) return;
    // 鼠标事件
    svg.onmousedown = (e) => {
        if (e.target.closest("g[data-id]") || e.target.closest(".mm-expand-toggle")) return;
        MM.panning = true; MM.px = e.clientX; MM.py = e.clientY;
        svg.style.cursor = "grabbing";
    };
    svg.onmousemove = (e) => {
        if (!MM.panning) return;
        MM.tx += e.clientX - MM.px; MM.ty += e.clientY - MM.py;
        MM.px = e.clientX; MM.py = e.clientY;
        applyTransform();
    };
    svg.onmouseup = () => { MM.panning = false; svg.style.cursor = "grab"; };
    svg.onmouseleave = () => { MM.panning = false; svg.style.cursor = "grab"; };
    svg.onwheel = (e) => { e.preventDefault(); mindmapZoom(e.deltaY < 0 ? 1.1 : 0.9, e.clientX, e.clientY); };

    // ====== 触屏事件（v4：落点在节点上也能拖拽，小动→点击，大动→平移） ======
    const DRAG_THRESHOLD = 8; // 超过 8px 才算拖拽
    let pinchBase = null;
    let panVX = 0, panVY = 0, panLastT = 0;
    let inertiaRaf = null;
    let touchStartOnNode = false;  // 落点是否在节点/按钮上
    let touchHasMoved = false;    // 本轮触摸是否有明显位移
    let longPressTimer = null;    // 长按定时器
    let longPressFired = false;   // 本轮是否已触发长按菜单

    function stopInertia() {
        if (inertiaRaf) { cancelAnimationFrame(inertiaRaf); inertiaRaf = null; }
    }

    function startInertia() {
        stopInertia();
        const friction = 0.90;
        const minV = 0.8;
        function step() {
            panVX *= friction; panVY *= friction;
            if (Math.abs(panVX) < minV && Math.abs(panVY) < minV) {
                inertiaRaf = null;
                return;
            }
            MM.tx += panVX; MM.ty += panVY;
            applyTransform();
            inertiaRaf = requestAnimationFrame(step);
        }
        inertiaRaf = requestAnimationFrame(step);
    }

    svg.addEventListener("touchstart", (e) => {
        stopInertia();
        pinchBase = null;
        touchHasMoved = false;
        longPressFired = false;
        // 记录落点是否在可交互元素上
        touchStartOnNode = !!(e.target.closest("g[data-id]") || e.target.closest(".mm-expand-toggle"));

        if (e.touches.length === 1) {
            MM.panning = true;
            MM.px = e.touches[0].clientX; MM.py = e.touches[0].clientY;
            MM.startX = e.touches[0].clientX; MM.startY = e.touches[0].clientY; // 用于判断阈值
            panVX = 0; panVY = 0; panLastT = Date.now();

            // 长按检测：落在章节/知识点节点上，600ms 未移动则弹出菜单
            const nodeEl = e.target.closest("g[data-type]");
            if (nodeEl && nodeEl.getAttribute("data-type") !== "subject") {
                const nodeType = nodeEl.getAttribute("data-type");
                const nodeId = nodeEl.getAttribute("data-id");
                const nodeName = nodeEl.getAttribute("data-name") || "";
                const startX = e.touches[0].clientX;
                const startY = e.touches[0].clientY;
                clearTimeout(longPressTimer);
                longPressTimer = setTimeout(() => {
                    if (touchHasMoved) return;
                    longPressFired = true;
                    showNodeContextMenu(nodeType, nodeId, nodeName, startX, startY);
                }, 600);
            }
        } else if (e.touches.length === 2) {
            clearTimeout(longPressTimer);
            MM.panning = false;
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            pinchBase = {
                startDist: Math.sqrt(dx * dx + dy * dy),
                startScale: MM.scale,
            };
        }
    }, { passive: false });

    svg.addEventListener("touchmove", (e) => {
        e.preventDefault();
        if (e.touches.length === 1 && MM.panning) {
            const dx = e.touches[0].clientX - MM.px;
            const dy = e.touches[0].clientY - MM.py;
            const totalDx = e.touches[0].clientX - MM.startX;
            const totalDy = e.touches[0].clientY - MM.startY;
            // 超过阈值：正式进入拖拽模式，阻止节点点击
            if (!touchHasMoved && (Math.abs(totalDx) > DRAG_THRESHOLD || Math.abs(totalDy) > DRAG_THRESHOLD)) {
                touchHasMoved = true;
                clearTimeout(longPressTimer); // 已开始移动，取消长按
            }
            if (touchHasMoved) {
                MM.tx += dx; MM.ty += dy;
                MM.px = e.touches[0].clientX; MM.py = e.touches[0].clientY;
                const now = Date.now();
                const dt = Math.max(now - panLastT, 1);
                panVX = dx / dt * 10; panVY = dy / dt * 10;
                panLastT = now;
                applyTransform();
            }
        } else if (e.touches.length === 2 && pinchBase) {
            touchHasMoved = true; // 双指操作肯定是主动交互
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
            const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
            const rect = svg.getBoundingClientRect();
            const mx = midX - rect.left;
            const my = midY - rect.top;
            const svgX = (mx - MM.tx) / MM.scale;
            const svgY = (my - MM.ty) / MM.scale;
            const newScale = Math.max(0.3, Math.min(3, pinchBase.startScale * dist / pinchBase.startDist));
            MM.scale = newScale;
            MM.tx = mx - svgX * newScale;
            MM.ty = my - svgY * newScale;
            applyTransform();
        }
    }, { passive: false });

    svg.addEventListener("touchend", (e) => {
        pinchBase = null;
        clearTimeout(longPressTimer);
        // 长按已弹出菜单：阻止随后的 click，避免又触发节点交互
        if (longPressFired) {
            longPressFired = false;
            MM.panning = false;
            const preventClick = (ev) => {
                ev.stopPropagation();
                ev.preventDefault();
                svg.removeEventListener("click", preventClick, true);
            };
            svg.addEventListener("click", preventClick, true);
            setTimeout(() => svg.removeEventListener("click", preventClick, true), 120);
            return;
        }
        if (!MM.panning) return;
        MM.panning = false;
        // 如果落在节点上且没有明显移动 → 让 click 事件自然触发（节点交互）
        if (touchStartOnNode && !touchHasMoved) {
            return;
        }
        // 有明显拖拽 → 阻止后续 click
        if (touchHasMoved) {
            // 短时间内拦截 click，防止拖拽结束误触节点
            const preventClick = (ev) => {
                ev.stopPropagation();
                ev.preventDefault();
                svg.removeEventListener("click", preventClick, true);
            };
            svg.addEventListener("click", preventClick, true);
            setTimeout(() => svg.removeEventListener("click", preventClick, true), 50);
        }
        if (Math.abs(panVX) > 1 || Math.abs(panVY) > 1) {
            startInertia();
        }
    });

    svg.addEventListener("mouseover", (e) => {
        const gEl = e.target.closest("g[data-type]");
        if (!gEl) return;
        const parent = gEl.parentNode;
        parent.querySelectorAll(".mm-hover-btn").forEach(b => b.setAttribute("opacity", "0"));
        let sib = gEl.nextElementSibling;
        while (sib) {
            if (sib.getAttribute && sib.getAttribute("class") === "mm-hover-btn") sib.setAttribute("opacity", "1");
            sib = sib.nextElementSibling;
        }
    });
}

function applyTransform() {
    if (!MM.g || !MM.svg) return;
    // MM.tx/ty 为屏幕像素，需按 viewBox → 屏幕的比例转为 SVG 坐标
    const vbW = MM.svg.viewBox.baseVal.width;
    const vbH = MM.svg.viewBox.baseVal.height;
    const sw = MM.svg.clientWidth || 1;
    const sh = MM.svg.clientHeight || 1;
    const tx_vb = MM.tx * (vbW / sw);
    const ty_vb = MM.ty * (vbH / sh);
    MM.g.setAttribute("transform", `translate(${tx_vb}, ${ty_vb}) scale(${MM.scale})`);
}

function mindmapZoom(f, cx, cy) {
    const svg = MM.svg;
    if (!svg) return;

    // 光标相对于 SVG 视口的像素位置
    const rect = svg.getBoundingClientRect();
    const mx = (cx != null ? cx : rect.left + rect.width / 2) - rect.left;
    const my = (cy != null ? cy : rect.top + rect.height / 2) - rect.top;

    // 光标对应的 SVG 坐标系坐标
    const svgX = (mx - MM.tx) / MM.scale;
    const svgY = (my - MM.ty) / MM.scale;

    // 应用缩放
    const newScale = Math.max(0.3, Math.min(3, MM.scale * f));

    // 调整平移，使光标下的 SVG 点保持在原位
    MM.tx = mx - svgX * newScale;
    MM.ty = my - svgY * newScale;
    MM.scale = newScale;

    applyTransform();
}

function mindmapReset() { stopInertia(); MM.scale = 1; MM.tx = 0; MM.ty = 0; applyTransform(); }

// ================ 子节点弹窗 ================

function showAddSubPoint(subjectId, parentId) {
    currentSubjectId = subjectId;
    document.getElementById("input-point-name").value = "";
    document.getElementById("input-point-note").value = "";
    document.getElementById("modal-point").setAttribute("data-parent-id", parentId);
    showModal("modal-point");
    document.getElementById("input-point-name").focus();
}

// 覆盖 addPoint 支持 parent_id
const _origAddPt = addPoint;
addPoint = async function() {
    const name = document.getElementById("input-point-name").value.trim();
    const note = document.getElementById("input-point-note").value.trim();
    const parentId = +document.getElementById("modal-point").getAttribute("data-parent-id") || null;
    document.getElementById("modal-point").removeAttribute("data-parent-id");
    if (!name) return alert("请输入名称");

    let chapterId = currentChapterId;
    if (parentId && currentSubjectId) {
        const chRes = await fetch(API + "/subjects/" + currentSubjectId + "/chapters");
        const chapters = await chRes.json();
        for (const ch of chapters) {
            const pts = await (await fetch(API + "/chapters/" + ch.id + "/points")).json();
            for (const p of pts) { if (p.id === parentId) { chapterId = p.chapter_id; break; } }
            if (chapterId) break;
        }
    }
    if (!chapterId) return;

    const body = { name, note };
    if (parentId) body.parent_id = parentId;

    await fetch(API + "/chapters/" + chapterId + "/points", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
    closeModal("modal-point");
    if (parentId) expandedNodeIds.add("kp_" + parentId); // 自动展开父节点
    await loadSubjects();
    await loadReviewBadge();
    if (currentSubjectId) renderMindMap(currentSubjectId);
};

async function showKpPopup(pointId, x, y, event) {
    let kp = null;
    if (currentSubjectId) {
        const chRes = await fetch(API + "/subjects/" + currentSubjectId + "/chapters");
        for (const ch of await chRes.json()) {
            const pts = await (await fetch(API + "/chapters/" + ch.id + "/points")).json();
            const find = (list, id) => { for (const p of list) { if (p.id === id) return p; if (p.children) { const f = find(p.children, id); if (f) return f; } } return null; };
            kp = find(pts, pointId);
            if (kp) break;
        }
    }
    if (!kp) return;

    const popup = document.getElementById("node-popup");
    document.getElementById("popup-title").textContent = kp.name;
    const stg = ["新录入", "1天后", "2天后", "4天后", "7天后", "15天后", "已掌握"];
    document.getElementById("popup-info").innerHTML =
        `状态：${kp.status === "mastered" ? "🟢 已掌握" : kp.status === "overdue" ? "🔴 已过期" : "🟡 待复习"}<br>` +
        `进度：${stg[kp.review_stage] || "已掌握"}<br>` +
        `${kp.note ? "备注：" + esc(kp.note) + "<br>" : ""}` +
        `下次复习：${kp.next_review_date || "—"}`;

    document.getElementById("popup-actions").innerHTML =
        (kp.status !== "mastered"
            ? `<button onclick="markReviewed(${kp.id}).then(()=>{hideNodePopup();if(currentSubjectId)renderMindMap(currentSubjectId)})"
                class="text-xs text-white px-2.5 py-1 rounded font-medium" style="background:#3D6B4F;">已复习</button> `
            : "") +
        `<button onclick="showAddSubPoint(currentSubjectId,${kp.id});hideNodePopup()"
            class="text-xs btn-primary outline">+ 子节点</button> ` +
        `<button onclick="openErrorNotes(${kp.id},'${esc(kp.name)}');hideNodePopup()"
            class="text-xs px-2 py-1 rounded font-medium" style="background:#E8B34B;color:#fff;">📝 错题</button> ` +
        `<button onclick="openKpLinks(${kp.id},'${esc(kp.name)}');hideNodePopup()"
            class="text-xs px-2 py-1 rounded font-medium" style="background:#8C7C69;color:#fff;">🔗 关联</button> ` +
        `<button onclick="confirmDeletePoint(${kp.id},'${esc(kp.name)}',${currentSubjectId},0);hideNodePopup()"
            class="text-xs px-2 py-1 rounded" style="background:#FBE9E7;color:#A83830;">🗑️</button>`;

    const panel = document.getElementById("detail-panel");
    const pr = panel.getBoundingClientRect();
    popup.style.left = Math.min(event.clientX - pr.left + 10, pr.width - 200) + "px";
    popup.style.top = Math.min(event.clientY - pr.top + 10, pr.height - 180) + "px";
    popup.classList.remove("hidden");
}

function hideNodePopup() {
    document.getElementById("node-popup").classList.add("hidden");
}

// ==================== 节点右键/长按菜单 ====================

let ctxTarget = null; // { type, id, name }

function hideNodeContextMenu() {
    const menu = document.getElementById("node-context-menu");
    if (menu) menu.classList.add("hidden");
}

function showNodeContextMenu(type, id, name, clientX, clientY) {
    hideNodePopup();
    const menu = document.getElementById("node-context-menu");
    if (!menu) return;
    ctxTarget = { type, id, name };
    menu.innerHTML = "";

    const addBtn = (html, danger, onClick) => {
        const b = document.createElement("button");
        b.innerHTML = html;
        if (danger) b.classList.add("ctx-danger");
        b.addEventListener("click", (e) => { e.stopPropagation(); hideNodeContextMenu(); onClick(); });
        menu.appendChild(b);
    };
    const divider = () => {
        const d = document.createElement("div");
        d.className = "ctx-divider";
        menu.appendChild(d);
    };

    if (type === "chapter") {
        addBtn("➕ 添加知识点", false, () => showAddPoint(currentSubjectId, id));
        addBtn("📋 重命名", false, () => renameChapter(id));
        divider();
        addBtn("🗑️ 删除章节", true, () => confirmDeleteChapter(currentSubjectId, id, name));
    } else { // kp
        addBtn("➕ 添加子节点", false, () => showAddSubPoint(currentSubjectId, id));
        addBtn("📝 错题", false, () => openErrorNotes(id, name));
        addBtn("🔗 关联", false, () => openKpLinks(id, name));
        addBtn("📋 重命名", false, () => renamePoint(id));
        divider();
        addBtn("🗑️ 删除知识点", true, () => confirmDeletePoint(id, name, currentSubjectId, 0));
    }

    // 定位到视口内（fixed 定位，兼容导图节点与学科栏章节行）
    const menuW = menu.offsetWidth || 150;
    const menuH = menu.offsetHeight || 200;
    menu.style.left = Math.min(clientX + 6, window.innerWidth - menuW - 12) + "px";
    menu.style.top = Math.min(clientY + 6, window.innerHeight - menuH - 12) + "px";
    menu.classList.remove("hidden");
}

// 点击空白处关闭右键菜单
document.addEventListener("click", (e) => {
    const menu = document.getElementById("node-context-menu");
    if (menu && !menu.classList.contains("hidden") && !menu.contains(e.target)) {
        hideNodeContextMenu();
    }
});
document.addEventListener("contextmenu", (e) => {
    const menu = document.getElementById("node-context-menu");
    if (menu && !menu.classList.contains("hidden") && !menu.contains(e.target)) {
        hideNodeContextMenu();
    }
});

// ==================== 学科栏章节行：右键/长按菜单 ====================
// 章节行现在不带垃圾桶图标，改为右键（桌面）或长按（移动）弹出菜单
let chapterPressTimer = null;
let chapterPressFired = false;

function chapterRowFromEvent(e) {
    const el = e.target.closest("[data-chapter-id]");
    if (!el) return null;
    return { id: el.getAttribute("data-chapter-id"), name: el.getAttribute("data-chapter-name") || "" };
}

document.addEventListener("contextmenu", (e) => {
    const row = chapterRowFromEvent(e);
    if (!row) return;
    e.preventDefault();
    showNodeContextMenu("chapter", row.id, row.name, e.clientX, e.clientY);
});

document.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    const row = chapterRowFromEvent(e);
    if (!row) return;
    chapterPressFired = false;
    const sx = e.touches[0].clientX, sy = e.touches[0].clientY;
    const rowId = row.id, rowName = row.name;
    clearTimeout(chapterPressTimer);
    chapterPressTimer = setTimeout(() => {
        chapterPressFired = true;
        showNodeContextMenu("chapter", rowId, rowName, sx, sy);
    }, 600);
}, { passive: true });

document.addEventListener("touchmove", (e) => {
    if (chapterPressTimer) { clearTimeout(chapterPressTimer); chapterPressTimer = null; }
}, { passive: true });

document.addEventListener("touchend", () => {
    clearTimeout(chapterPressTimer);
    chapterPressTimer = null;
});

// ==================== 错题本 ====================

let currentErrorKpId = null;

async function openErrorNotes(pointId, kpName) {
    currentErrorKpId = pointId;
    document.getElementById("error-kp-name").textContent = kpName;
    document.getElementById("input-error-question").value = "";
    document.getElementById("input-error-answer").value = "";
    document.getElementById("input-error-note").value = "";
    showModal("modal-error");
    await loadErrorNotes();
}

async function loadErrorNotes() {
    const res = await fetch(API + "/points/" + currentErrorKpId + "/errors");
    const errors = await res.json();
    const container = document.getElementById("error-list");
    if (errors.length === 0) {
        container.innerHTML = '<p class="text-xs text-graphite/50">暂无错题</p>';
        return;
    }
    container.innerHTML = errors.map(e => `
        <div class="p-2.5 rounded-lg border border-[#E5E2DC] text-sm">
            <div class="flex items-start justify-between gap-2">
                <p class="font-medium text-ink flex-1">${esc(e.question)}</p>
                <button onclick="deleteErrorNote(${e.id})" class="text-xs text-cinnabar hover:opacity-70 flex-shrink-0">✕</button>
            </div>
            ${e.answer ? `<p class="text-xs text-pine mt-1">${esc(e.answer)}</p>` : ""}
            ${e.note ? `<p class="text-xs text-graphite/60 mt-1">${esc(e.note)}</p>` : ""}
            <div class="flex items-center gap-3 mt-1.5 text-[10px] text-graphite/50">
                <span>复习 ${e.review_count} 次</span>
                <span>下次：${e.next_review_date || "—"}</span>
            </div>
        </div>
    `).join("");
}

async function addErrorNote() {
    const question = document.getElementById("input-error-question").value.trim();
    if (!question) { showToast("请输入题目描述"); return; }
    const answer = document.getElementById("input-error-answer").value.trim();
    const note = document.getElementById("input-error-note").value.trim();

    const res = await fetch(API + "/points/" + currentErrorKpId + "/errors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, answer, note })
    });
    if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast("添加失败：" + (data.error || "请重试"));
        return;
    }
    closeModal("modal-error");
    showToast("错题已添加");
    await loadErrorBadge();
}

async function deleteErrorNote(errorId) {
    if (!confirm("删除这条错题？")) return;
    await fetch(API + "/errors/" + errorId, { method: "DELETE" });
    showToast("已删除");
    await loadErrorNotes();
    await loadErrorBadge();
}

// ==================== 知识点关联 ====================

let currentLinkKpId = null;

async function openKpLinks(pointId, kpName) {
    currentLinkKpId = pointId;
    document.getElementById("link-kp-name").textContent = kpName;
    document.getElementById("input-link-search").value = "";
    document.getElementById("link-search-results").innerHTML = "";
    showModal("modal-link");
    await loadKpLinks();
}

async function loadKpLinks() {
    const res = await fetch(API + "/points/" + currentLinkKpId + "/links");
    const links = await res.json();
    const container = document.getElementById("link-existing");
    if (links.length === 0) {
        container.innerHTML = '<p class="text-xs text-graphite/50">暂无关联</p>';
        return;
    }
    const typeMap = { "related": "📎 相关", "prerequisite": "⬆ 前置", "extension": "⬇ 延伸" };
    container.innerHTML = links.map(l => `
        <div class="flex items-center justify-between p-2 rounded-lg border border-[#E5E2DC] text-sm">
            <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-[10px]">${typeMap[l.relation_type] || "📎"}</span>
                <span class="font-medium text-ink truncate">${esc(l.other_name)}</span>
                <span class="text-[10px] text-graphite/50">${esc(l.subject_name)}·${esc(l.chapter_name)}</span>
                ${l.note ? `<span class="text-[10px] text-graphite/60">— ${esc(l.note)}</span>` : ""}
            </div>
            <button onclick="deleteKpLink(${l.id})" class="text-xs text-cinnabar hover:opacity-70 flex-shrink-0 ml-2">✕</button>
        </div>
    `).join("");
}

async function searchForLink() {
    const q = document.getElementById("input-link-search").value.trim();
    const container = document.getElementById("link-search-results");
    if (!q) { container.innerHTML = ""; return; }

    const res = await fetch(API + "/search?q=" + encodeURIComponent(q));
    const results = await res.json();
    const filtered = results.filter(r => r.id !== currentLinkKpId);
    if (filtered.length === 0) {
        container.innerHTML = '<p class="text-xs text-graphite/50">未找到</p>';
        return;
    }
    container.innerHTML = filtered.slice(0, 8).map(r => `
        <div class="flex items-center justify-between px-2.5 py-1.5 hover:bg-[#F8F7F4] rounded cursor-pointer text-sm border-b border-[#F0EDE8] last:border-0"
            onclick="addKpLink(${r.id})">
            <span class="truncate">${esc(r.name)}</span>
            <span class="text-[10px] text-graphite/50 flex-shrink-0 ml-2">${esc(r.subject_name)}·${esc(r.chapter_name)}</span>
        </div>
    `).join("");
}

async function addKpLink(targetId) {
    const relationType = document.getElementById("input-link-type").value;
    const res = await fetch(API + "/points/" + currentLinkKpId + "/links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_id: targetId, relation_type: relationType })
    });
    if (res.ok) {
        showToast("关联已添加");
        document.getElementById("input-link-search").value = "";
        document.getElementById("link-search-results").innerHTML = "";
        await loadKpLinks();
    } else {
        const err = await res.json();
        showToast(err.error || "添加失败");
    }
}

async function deleteKpLink(linkId) {
    await fetch(API + "/links/" + linkId, { method: "DELETE" });
    showToast("关联已删除");
    await loadKpLinks();
}

// ==================== 今日复习 ====================

let reviewMode = "list";        // "list" | "flashcard"
let flashcardQueue = [];        // 闪卡队列
let flashcardIndex = 0;
let reviewSelectedIds = new Set();  // 列表模式下的勾选

async function switchReviewMode(mode) {
    reviewMode = mode;
    document.getElementById("review-mode-list").classList.toggle("active", mode === "list");
    document.getElementById("review-mode-flashcard").classList.toggle("active", mode === "flashcard");
    moveTabSlider("review-modes", "review-mode-" + mode);

    if (mode === "list") {
        document.getElementById("review-list-container").classList.remove("hidden");
        document.getElementById("review-flashcard-container").classList.add("hidden");
    } else {
        // 先隐藏两个容器，等 initFlashcards 拿到数据后再决定展示哪个
        document.getElementById("review-list-container").classList.add("hidden");
        document.getElementById("review-flashcard-container").classList.add("hidden");
        await initFlashcards();
    }
}

let reviewFilterValue = "";

async function loadReviewFilters() {
    const res = await fetch(API + "/subjects");
    const subjects = await res.json();
    const dropdown = document.getElementById("review-filter-dropdown");

    const allActive = reviewFilterValue === "";
    dropdown.innerHTML = `
        <button class="filter-option ${allActive ? 'active' : ''}" onclick="selectReviewFilter('', '全部学科')">
            <span class="filter-dot" style="background:#86868B;"></span>
            全部学科
        </button>
        <div class="filter-divider"></div>
        ${subjects.map(s => {
            const active = reviewFilterValue === String(s.id);
            return `<button class="filter-option ${active ? 'active' : ''}" onclick="selectReviewFilter('${s.id}', '${esc(s.name)}')">
                <span class="filter-dot" style="background:${s.color};"></span>
                ${esc(s.name)}
                <span class="filter-count">${s.total}个</span>
            </button>`;
        }).join("")}
    `;
}

function toggleSubjectFilter() {
    const wrap = document.getElementById("review-filter-wrap");
    const dropdown = document.getElementById("review-filter-dropdown");
    const isOpen = wrap.classList.contains("open");
    if (isOpen) {
        wrap.classList.remove("open");
        dropdown.classList.remove("show");
    } else {
        loadReviewFilters(); // 刷新数据
        wrap.classList.add("open");
        dropdown.classList.add("show");
    }
}

async function selectReviewFilter(value, label) {
    reviewFilterValue = value;
    document.getElementById("review-filter-subject").value = value;
    document.getElementById("review-filter-label").textContent = label;
    // 关闭下拉
    document.getElementById("review-filter-wrap").classList.remove("open");
    document.getElementById("review-filter-dropdown").classList.remove("show");
    // 刷新列表（await 防止和闪卡切换产生竞态）
    await loadTodayReviews();
}

// 点击外部关闭
document.addEventListener("click", function(e) {
    const wrap = document.getElementById("review-filter-wrap");
    if (!wrap) return;
    if (!wrap.contains(e.target)) {
        wrap.classList.remove("open");
        document.getElementById("review-filter-dropdown").classList.remove("show");
    }
});

async function loadTodayReviews() {
    const subjectId = document.getElementById("review-filter-subject")?.value || "";
    const url = API + "/review/today" + (subjectId ? "?subject_id=" + subjectId : "");
    const [reviewRes, countRes] = await Promise.all([
        fetch(url),
        fetch(API + "/review/today/count")
    ]);
    const points = await reviewRes.json();
    const countData = await countRes.json();
    const count = countData.count || 0;
    const done = countData.done || 0;
    const total = countData.total || (done + count);
    reviewSelectedIds.clear();

    // 角标（待复习数量 = count）
    const badge = document.getElementById("review-badge");
    if (count > 0) { badge.textContent = count; badge.classList.remove("hidden"); }
    else { badge.classList.add("hidden"); }
    positionSliders(false);   // 角标会改变 tab 宽度，立刻重排滑块

    // 进度条 —— 基于后端真实数据：已完成 done / 总量 total
    const pb = document.getElementById("review-progress-bar");
    const pFill = document.getElementById("review-progress-fill");
    const pText = document.getElementById("review-progress-text");
    pb.classList.remove("hidden");
    if (total > 0) {
        const pct = Math.round((done / total) * 100);
        pFill.style.width = pct + "%";
        pText.textContent = done >= total ? "今日已完成" : `${done}/${total}`;
    } else {
        pFill.style.width = "0%";
        pText.textContent = "暂无计划";
    }

    // 批量按钮 —— 无待复习时保留占位，避免布局跳变
    const batchBtn = document.getElementById("review-batch-btn");
    batchBtn.classList.remove("hidden", "btn-accent-active");
    if (points.length === 0) {
        batchBtn.disabled = true;
        batchBtn.innerHTML = "全部完成 ✓";
    } else {
        batchBtn.disabled = false;
        batchBtn.innerHTML = `批量复习 (<span id="batch-count">0</span>)`;
    }

    // 闪卡模式：委托给 initFlashcards，不渲染列表
    if (reviewMode === "flashcard") {
        await initFlashcards();
        return;
    }

    // —— 列表模式渲染 ——
    const listEl = document.getElementById("review-list");
    const emptyEl = document.getElementById("review-empty");

    if (points.length === 0) {
        listEl.innerHTML = "";
        emptyEl.classList.remove("hidden");
        return;
    }
    emptyEl.classList.add("hidden");

    // 全选
    const totalToday = points.length;
    let selHtml = `<div class="flex items-center gap-2 px-1 mb-2 text-xs text-graphite">
        <input type="checkbox" id="review-select-all" onchange="toggleSelectAll(this)" class="w-3.5 h-3.5">
        <label for="review-select-all">全选 (${totalToday}个)</label></div>`;

    // 按学科分组
    const grouped = {};
    points.forEach(p => {
        const key = p.subject_name || "未分类";
        if (!grouped[key]) grouped[key] = { color: p.subject_color, items: [] };
        grouped[key].items.push(p);
    });

    listEl.innerHTML = selHtml + Object.entries(grouped).map(([subject, data]) => `
        <div class="card overflow-hidden">
            <div class="px-4 py-2 font-medium text-sm flex items-center gap-2"
                style="background-color: ${data.color}15; border-left: 4px solid ${data.color}">
                <span class="w-3 h-3 rounded-full" style="background-color: ${data.color}"></span>
                ${esc(subject)}
                <span class="text-xs text-graphite ml-auto">${data.items.length}个</span>
            </div>
            <div class="divide-y">
                ${data.items.map(p => reviewItem(p)).join("")}
            </div>
        </div>
    `).join("");
}

function toggleSelectAll(cb) {
    document.querySelectorAll(".review-checkbox").forEach(c => {
        c.checked = cb.checked;
        const id = parseInt(c.getAttribute("data-id"));
        if (cb.checked) reviewSelectedIds.add(id);
        else reviewSelectedIds.delete(id);
    });
    updateBatchCount();
}

function toggleReviewSelect(cb, id) {
    if (cb.checked) reviewSelectedIds.add(id);
    else reviewSelectedIds.delete(id);
    updateBatchCount();
}

function updateBatchCount() {
    document.getElementById("batch-count").textContent = reviewSelectedIds.size;
    const btn = document.getElementById("review-batch-btn");
    if (reviewSelectedIds.size > 0) {
        btn.classList.add("btn-accent-active");
    } else {
        btn.classList.remove("btn-accent-active");
    }
}

async function batchReview() {
    if (reviewSelectedIds.size === 0) { showToast("请勾选要复习的知识点"); return; }
    const ids = Array.from(reviewSelectedIds);
    try {
        const res = await fetch(API + "/review/batch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids })
        });
        const data = await res.json();
        showToast(data.msg || `已复习 ${ids.length} 个`);
        reviewSelectedIds.clear();
        await loadTodayReviews();
        await loadReviewBadge();
    } catch (e) { showToast("批量复习失败"); }
}

function reviewItem(p) {
    const isOverdue = p.status === "overdue";
    const statusDot = isOverdue ? "#D94E3C" : "#E8B34B";
    const statusLabel = isOverdue ? "已过期" : "待复习";
    const stageText = p.review_stage >= 5 ? "最后一轮" : `第${p.review_stage + 1}次`;

    return `
        <div class="review-item"
            onmouseenter="this.style.background='#FAFAF8'" onmouseleave="this.style.background='#fff'">
            <input type="checkbox" data-id="${p.id}" onchange="toggleReviewSelect(this, ${p.id})"
                style="width:16px;height:16px;border-radius:4px;accent-color:#3D6B4F;flex-shrink:0;cursor:pointer;">
            <div style="flex:1;min-width:0;">
                <div style="display:flex;align-items:center;gap:8px;">
                    <span style="font-size:14px;font-weight:500;color:#1D1D1F;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.name)}</span>
                    <span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:500;color:${isOverdue ? '#D94E3C' : '#B8952E'};flex-shrink:0;">
                        <span style="width:5px;height:5px;border-radius:50%;background:${statusDot};flex-shrink:0;"></span>
                        ${statusLabel}
                    </span>
                </div>
                <div style="display:flex;gap:10px;margin-top:3px;font-size:11px;color:#86868B;">
                    <span>${esc(p.chapter_name)}</span>
                    <span>${stageText}</span>
                    <span>${p.next_review_date}</span>
                </div>
                ${p.note ? `<p style="font-size:11px;color:#A0A0A0;margin:3px 0 0 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.note)}</p>` : ""}
            </div>
            <button onclick="markReviewed(${p.id})" class="review-done-btn">已复习</button>
        </div>
    `;
}

async function markReviewed(pointId) {
    const res = await fetch(API + "/points/" + pointId + "/review", { method: "POST" });
    const data = await res.json();
    if (data.new_status === "mastered") {
        showToast("🎉 这个知识点已完全掌握！");
    } else {
        const stageNames = ["", "1天后", "2天后", "4天后", "7天后", "15天后", "30天后"];
        showToast(`✅ 复习完成！下次：${stageNames[data.new_stage] || ""}（${data.next_review_date}）`);
    }
    await loadTodayReviews();
    await loadReviewBadge();
}

async function loadReviewBadge() {
    const res = await fetch(API + "/review/today/count");
    const { count } = await res.json();
    const badge = document.getElementById("review-badge");
    if (count > 0) { badge.textContent = count; badge.classList.remove("hidden"); }
    else { badge.classList.add("hidden"); }
    positionSliders(false);   // 角标会改变 tab 宽度，立刻重排滑块
}

async function loadErrorBadge() {
    try {
        const res = await fetch(API + "/errors/today/count");
        const { count } = await res.json();
        const badge = document.getElementById("error-badge");
        if (count > 0) { badge.textContent = count; badge.classList.remove("hidden"); }
        else { badge.classList.add("hidden"); }
        positionSliders(false);   // 角标会改变 tab 宽度，立刻重排滑块
    } catch (e) { /* 静默 */ }
}

async function loadTodayErrors() {
    try {
        const res = await fetch(API + "/errors/today");
        const errors = await res.json();
        const section = document.getElementById("review-errors-section");
        const list = document.getElementById("error-review-list");
        const countEl = document.getElementById("error-review-count");

        if (errors.length === 0) {
            section.classList.add("hidden");
            return;
        }
        section.classList.remove("hidden");
        countEl.textContent = `共 ${errors.length} 道`;

        list.innerHTML = errors.map(e => `
            <div class="card p-3.5">
                <div class="flex items-start justify-between gap-3">
                    <div class="flex-1 min-w-0">
                        <p class="text-sm font-medium text-ink">${esc(e.question)}</p>
                        <div class="flex items-center gap-2 mt-1 text-xs text-graphite">
                            <span>${esc(e.subject_name)}</span>
                            <span>· ${esc(e.chapter_name)}</span>
                            <span>· ${esc(e.point_name)}</span>
                        </div>
                        ${e.answer ? `<p class="text-xs text-pine mt-1.5">${esc(e.answer)}</p>` : ""}
                        ${e.note ? `<p class="text-xs text-graphite/60 mt-0.5">${esc(e.note)}</p>` : ""}
                        <p class="text-[10px] text-graphite/50 mt-1">已复习 ${e.review_count} 次 · 下次 ${e.next_review_date || "—"}</p>
                    </div>
                    <button onclick="markErrorReviewed(${e.id})"
                        class="review-done-btn">已复习</button>
                </div>
            </div>
        `).join("");
    } catch (e) { /* 静默 */ }
}

async function markErrorReviewed(errorId) {
    const res = await fetch(API + "/errors/" + errorId + "/review", { method: "POST" });
    const data = await res.json();
    showToast("错题复习完成 ✅");
    await loadTodayErrors();
    await loadErrorBadge();
}

// ==================== 闪卡模式 ====================

async function initFlashcards() {
    const subjectId = document.getElementById("review-filter-subject")?.value || "";
    const url = API + "/review/today" + (subjectId ? "?subject_id=" + subjectId : "");
    const res = await fetch(url);
    flashcardQueue = await res.json();
    flashcardIndex = 0;

    if (flashcardQueue.length === 0) {
        // 复用列表空状态组件
        document.getElementById("review-flashcard-container").classList.add("hidden");
        document.getElementById("review-list-container").classList.remove("hidden");
        document.getElementById("review-list").innerHTML = "";
        document.getElementById("review-empty").classList.remove("hidden");
        return;
    }
    // 确保闪卡容器可见
    document.getElementById("review-flashcard-container").classList.remove("hidden");
    document.getElementById("review-list-container").classList.add("hidden");
    document.getElementById("flashcard").classList.remove("flipped");
    showFlashcard(0);
}

function showFlashcard(i) {
    if (i >= flashcardQueue.length) {
        // 复用列表空状态组件
        document.getElementById("review-flashcard-container").classList.add("hidden");
        document.getElementById("review-list-container").classList.remove("hidden");
        document.getElementById("review-list").innerHTML = "";
        document.getElementById("review-empty").classList.remove("hidden");
        return;
    }
    const p = flashcardQueue[i];
    document.getElementById("flashcard-progress").textContent = `第 ${i + 1}/${flashcardQueue.length} 张`;
    document.getElementById("fc-subject").textContent = p.subject_name || "";
    document.getElementById("fc-name").textContent = p.name;
    document.getElementById("fc-note").textContent = p.note || "（暂无备注）";
    document.getElementById("fc-chapter").textContent = p.chapter_name || "";
    const stgNames = ["新录入", "1天后", "2天后", "4天后", "7天后", "15天后", "已掌握"];
    document.getElementById("fc-stage").textContent = `🔄 ${stgNames[p.review_stage] || ""}`;
    document.getElementById("flashcard").classList.remove("flipped");
}

function flipCard() {
    document.getElementById("flashcard").classList.toggle("flipped");
}

async function flashcardAnswer(action) {
    const p = flashcardQueue[flashcardIndex];
    if (!p) return;

    let stage;
    if (action === "forgot") stage = 0;      // 重置
    else if (action === "hard") stage = Math.max(0, p.review_stage);  // 保持
    else if (action === "easy") stage = p.review_stage + 1;  // 正常推进
    else if (action === "mastered") stage = 99;  // 直接掌握

    try {
        await fetch(API + "/points/" + p.id + "/review", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ stage })
        });
    } catch (e) { /* 静默 */ }

    flashcardIndex++;
    showFlashcard(flashcardIndex);
    loadReviewBadge();
}


// ==================== 统计 ====================
async function loadStats() {
    const [statsRes, streakRes] = await Promise.all([
        fetch(API + "/stats"),
        fetch(API + "/streak")
    ]);
    const stats = await statsRes.json();
    const streak = await streakRes.json();

    // 概览卡片
    document.getElementById("stats-cards").innerHTML = `
        <div class="card p-4 text-center">
            <p class="text-3xl font-bold text-ink">${stats.total}</p>
            <p class="text-xs text-graphite/60 mt-1">知识点总数</p>
        </div>
        <div class="card p-4 text-center">
            <p class="text-3xl font-bold text-pine">${stats.mastered}</p>
            <p class="text-xs text-graphite/60 mt-1">已掌握</p>
        </div>
        <div class="card p-4 text-center">
            <p class="text-3xl font-bold text-lamplight">${stats.pending}</p>
            <p class="text-xs text-graphite/60 mt-1">待复习</p>
        </div>
        <div class="card p-4 text-center">
            <p class="text-3xl font-bold text-cinnabar">${stats.overdue}</p>
            <p class="text-xs text-graphite/60 mt-1">已过期</p>
        </div>
    `;

    // 连续打卡
    document.getElementById("streak-count").textContent = streak.streak;
    document.getElementById("streak-badge").textContent = streak.badge;
    document.getElementById("streak-badge").style.color = "#4A6741";
    document.getElementById("streak-longest").textContent = streak.longest;
    document.getElementById("streak-total").textContent = streak.total_days;

    // 饼图
    const total = stats.total || 1;
    const circ = 2 * Math.PI * 40; // 约 251.3
    const masteredArc = (stats.mastered / total) * circ;
    const pendingArc = (stats.pending / total) * circ;
    const overdueArc = (stats.overdue / total) * circ;

    let offset = 0;
    const masteredEl = document.getElementById("donut-mastered");
    const pendingEl = document.getElementById("donut-pending");
    const overdueEl = document.getElementById("donut-overdue");

    masteredEl.setAttribute("stroke-dasharray", `${masteredArc} ${circ}`);
    masteredEl.setAttribute("stroke-dashoffset", `${-offset}`);
    offset += masteredArc;

    pendingEl.setAttribute("stroke-dasharray", `${pendingArc} ${circ}`);
    pendingEl.setAttribute("stroke-dashoffset", `${-offset}`);
    offset += pendingArc;

    overdueEl.setAttribute("stroke-dasharray", `${overdueArc} ${circ}`);
    overdueEl.setAttribute("stroke-dashoffset", `${-offset}`);

    document.getElementById("donut-pct").textContent =
        stats.total > 0 ? Math.round((stats.mastered / stats.total) * 100) + "%" : "0%";

    // 环形图右侧数值
    const dmv = document.getElementById("donut-mastered-val");
    const dpv = document.getElementById("donut-pending-val");
    const dov = document.getElementById("donut-overdue-val");
    if (dmv) dmv.textContent = stats.mastered;
    if (dpv) dpv.textContent = stats.pending;
    if (dov) dov.textContent = stats.overdue;

    // 各学科进度
    const subjectsRes = await fetch(API + "/subjects");
    const subjects = await subjectsRes.json();
    const progressEl = document.getElementById("subject-progress");

    if (subjects.length === 0) {
        progressEl.innerHTML = '<p class="text-gray-500 text-sm">暂无数据</p>';
        return;
    }

    progressEl.innerHTML = subjects.map(s => {
        const pct = s.total > 0 ? Math.round((s.mastered / s.total) * 100) : 0;
        return `
            <div style="margin-bottom:14px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <span style="font-size:13px;font-weight:500;color:#1D1D1F;">${esc(s.name)}</span>
                    <span style="font-size:11px;color:#86868B;">${s.mastered}/${s.total} · ${pct}%</span>
                </div>
                <div style="width:100%;background:#F2F1ED;border-radius:3px;height:4px;overflow:hidden;">
                    <div style="height:4px;border-radius:3px;transition:width 0.6s cubic-bezier(0.25,0.1,0.25,1);width:${pct}%;background:${s.color};"></div>
                </div>
            </div>
        `;
    }).join("");
}

// ==================== 搜索 ====================
let searchTimer = null;
async function handleSearch() {
    const q = document.getElementById("search-input").value.trim();
    const resultsEl = document.getElementById("search-results");

    if (!q) {
        resultsEl.classList.add("hidden");
        return;
    }

    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
        const res = await fetch(API + "/search?q=" + encodeURIComponent(q));
        const results = await res.json();

        if (results.length === 0) {
            resultsEl.innerHTML = '<p class="px-4 py-2 text-sm text-gray-500">未找到匹配的知识点</p>';
        } else {
            resultsEl.innerHTML = results.map(r => {
                const sMap = { mastered: "🟢", pending: "🟡", overdue: "🔴" };
                return `
                    <div class="px-4 py-2 hover:bg-gray-50 cursor-pointer border-b last:border-0 text-sm"
                        onclick="jumpToPoint(${r.id})">
                        <span class="font-medium">${esc(r.name)}</span>
                        <span class="text-xs ml-2">${sMap[r.status] || ""}</span>
                        <span class="text-xs text-gray-500 ml-2">${esc(r.subject_name)} · ${esc(r.chapter_name)}</span>
                    </div>
                `;
            }).join("");
        }
        resultsEl.classList.remove("hidden");
    }, 300);
}

// 点击搜索结果后关闭
document.addEventListener("click", (e) => {
    const resultsEl = document.getElementById("search-results");
    if (resultsEl && !e.target.closest("#search-results") && e.target.id !== "search-input") {
        resultsEl.classList.add("hidden");
    }
});

// ==================== Toast 提示 ====================
function showToast(msg) {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add("show");
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove("show"), 2000);
}

// ==================== AI 专家面板 ====================

let aiPanelOpen = false;
let aiCurrentTab = "vision";
let aiImageData = null;      // { base64, mime_type }
let aiLastResult = null;     // AI 返回的解析结果
let aiResultData = null;     // 可编辑的知识体系副本
let aiEditMode = false;      // 是否处于纠正模式

function toggleAiPanel() {
    // AI is now inline in the knowledge tab — scroll to it
    const aiSection = document.getElementById("ai-inline-section");
    if (aiSection) aiSection.scrollIntoView({ behavior: "smooth" });
}

function switchAiTab(tab) {
    aiCurrentTab = tab;
    document.querySelectorAll(".ai-sub-panel").forEach(p => p.classList.remove("active"));
    document.querySelectorAll(".ai-inline-tabs button").forEach(b => {
        b.classList.remove("active");
    });
    const panel = document.getElementById("ai-panel-" + tab);
    if (panel) panel.classList.add("active");
    const btn = document.getElementById("ai-tab-" + tab);
    if (btn) {
        btn.classList.add("active");
    }
}

// ==================== 深度思考开关 ====================

async function loadThinkingSetting() {
    try {
        const res = await fetch(API + "/ai/config");
        const cfg = await res.json();
        const toggle = document.getElementById("ai-thinking-toggle");
        if (toggle) toggle.checked = cfg.vision_thinking !== "disabled";
    } catch (e) {
        // 读取失败保持默认（开启）
    }
}

async function toggleThinking() {
    const toggle = document.getElementById("ai-thinking-toggle");
    const val = toggle.checked ? "enabled" : "disabled";
    try {
        await fetch(API + "/ai/config", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ vision_thinking: val })
        });
        showToast(toggle.checked ? "已开启深度思考" : "已关闭深度思考（更快）");
    } catch (e) {
        showToast("保存失败：" + e.message);
    }
}

// ==================== 图片上传 ====================

function handleAiFile(event) {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { showToast("图片大小不能超过 10MB"); return; }
    readAiImage(file);
}

function handleAiDrop(event) {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file || !file.type.startsWith("image/")) { showToast("请上传图片文件"); return; }
    if (file.size > 10 * 1024 * 1024) { showToast("图片大小不能超过 10MB"); return; }
    readAiImage(file);
}

function compressImage(file, maxSize = 1600, quality = 0.85) {
    // 用 Canvas 把图片缩放到最长边 maxSize 内，转成 JPEG，大幅减小体积
    return new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
            URL.revokeObjectURL(url);
            const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
            const w = Math.round(img.width * scale);
            const h = Math.round(img.height * scale);
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, 0, 0, w, h);
            resolve(canvas.toDataURL("image/jpeg", quality));
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("图片解码失败")); };
        img.src = url;
    });
}

async function readAiImage(file) {
    try {
        const dataUrl = await compressImage(file);
        const comma = dataUrl.indexOf(",");
        const mime = dataUrl.substring(5, comma);
        const base64 = dataUrl.substring(comma + 1);
        aiImageData = { base64, mime_type: mime };

        const preview = document.getElementById("ai-preview");
        preview.src = dataUrl;
        preview.classList.remove("hidden");
        document.getElementById("upload-zone").classList.add("hidden");
        document.getElementById("ai-clear-img").classList.remove("hidden");
        const kb = (base64.length * 3 / 4 / 1024).toFixed(0);
        document.getElementById("ai-vision-result").innerHTML =
            `<span class="text-pine">✓ 图片已就绪</span>（压缩后约 ${kb} KB），点击「开始分析」`;
    } catch (e) {
        showToast("图片处理失败：" + e.message);
    }
}

function clearAiImage() {
    aiImageData = null;
    document.getElementById("ai-preview").classList.add("hidden");
    document.getElementById("upload-zone").classList.remove("hidden");
    document.getElementById("ai-clear-img").classList.add("hidden");
    document.getElementById("ai-vision-result").innerHTML = "上传题目图片，AI 将自动识别并提取知识点体系。";
    document.getElementById("ai-file-input").value = "";
}

// ==================== AI API 调用 ====================

async function analyzeImage() {
    if (!aiImageData) { showToast("请先上传图片"); return; }

    const loading = document.getElementById("ai-vision-loading");
    const btn = document.getElementById("ai-vision-btn");
    loading.classList.remove("hidden");
    btn.disabled = true;
    btn.textContent = "分析中...";

    try {
        const res = await fetch(API + "/ai/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                type: "image",
                content: aiImageData.base64,
                mime_type: aiImageData.mime_type,
                context: true
            })
        });
        const data = await res.json();
        if (data.success) {
            aiLastResult = data.result;
            renderAiResult(data.result);
            showToast("AI 识别完成！请确认后导入知识库");
        } else {
            showToast("分析失败：" + (data.error || "未知错误"));
            document.getElementById("ai-vision-result").innerHTML =
                `<span class="text-cinnabar">❌ ${esc(data.error || "未知错误")}</span>`;
        }
    } catch (e) {
        showToast("网络错误：" + e.message);
    } finally {
        loading.classList.add("hidden");
        btn.disabled = false;
        btn.textContent = "🔍 开始分析";
    }
}

async function analyzeText() {
    const text = document.getElementById("ai-text-input").value.trim();
    if (!text) { showToast("请输入题目或知识点描述"); return; }

    const loading = document.getElementById("ai-text-loading");
    loading.classList.remove("hidden");

    try {
        const res = await fetch(API + "/ai/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                type: "text",
                content: text,
                context: true
            })
        });
        const data = await res.json();
        if (data.success) {
            aiLastResult = data.result;
            renderAiResult(data.result);
            document.getElementById("ai-text-result").innerHTML =
                `<span class="text-pine">✓ 分析完成，请在下方预览中确认</span>`;
            showToast("AI 分析完成！");
        } else {
            document.getElementById("ai-text-result").innerHTML =
                `<span class="text-cinnabar">❌ ${esc(data.error || "未知错误")}</span>`;
            showToast("分析失败：" + (data.error || "未知错误"));
        }
    } catch (e) {
        showToast("网络错误：" + e.message);
    } finally {
        loading.classList.add("hidden");
    }
}

async function aiRecommend() {
    const loading = document.getElementById("ai-recommend-loading");
    const result = document.getElementById("ai-recommend-result");
    loading.classList.remove("hidden");
    result.innerHTML = "";

    try {
        const res = await fetch(API + "/ai/recommend", { method: "POST" });
        const data = await res.json();
        if (data.success) {
            renderRecommendations(data.result);
        } else {
            result.innerHTML = `<p class="text-sm text-cinnabar">${esc(data.error || "分析失败")}</p>`;
        }
    } catch (e) {
        result.innerHTML = `<p class="text-sm text-cinnabar">网络错误：${esc(e.message)}</p>`;
    } finally {
        loading.classList.add("hidden");
    }
}

// ==================== 结果显示 ====================

function renderAiResult(parsed) {
    // 深拷贝一份可编辑的数据
    aiResultData = JSON.parse(JSON.stringify(parsed));
    aiEditMode = false;
    _renderAiTree();
}

function _renderAiTree() {
    const preview = document.getElementById("ai-result-preview");
    preview.classList.remove("hidden");

    const data = aiResultData;
    if (!data) return;

    const subject = data.subject || "未命名学科";
    const chapters = data.chapters || [];

    // 收集所有章节名（用于下拉选择）
    const allChapterNames = chapters.map(c => c.name);

    let html = `<p style="font-weight:590;color:#1D1D1F;margin-bottom:8px;font-size:13px;">${esc(subject)}</p>`;

    chapters.forEach((ch, ci) => {
        html += `<div class="mb-3" data-chapter-idx="${ci}">`;
        html += `<div class="flex items-center gap-2 mb-1">`;
        html += `<span style="display:inline-block;width:5px;height:5px;border-radius:50%;background:#3D6B4F;flex-shrink:0;margin-right:2px;"></span>`;
        if (aiEditMode) {
            html += `<input value="${escAttr(ch.name)}" onchange="renameAiChapter(${ci}, this.value)"
                class="text-sm font-medium text-pine bg-white border border-[#E5E2DC] rounded px-2 py-0.5 w-40">`;
            html += `<button onclick="deleteAiChapter(${ci})" class="text-xs text-cinnabar hover:opacity-70" title="删除章节">✕</button>`;
        } else {
            html += `<span class="font-medium text-sm text-pine">${esc(ch.name)}</span>`;
        }
        html += `</div>`;

        const kps = ch.knowledge_points || [];
        kps.forEach((kp, ki) => {
            html += _renderKpRow(kp, ci, ki, 0, allChapterNames);
            (kp.children || []).forEach((child, cki) => {
                html += _renderKpRow(child, ci, ki, 1, allChapterNames, cki);
                (child.children || []).forEach((gc, gci) => {
                    html += _renderKpRow(gc, ci, ki, 2, allChapterNames, cki, gci);
                });
            });
        });

        if (aiEditMode) {
            html += `<button onclick="addAiKpToChapter(${ci})"
                class="text-xs text-pine hover:underline ml-5 mt-1">+ 添加知识点</button>`;
        }
        html += `</div>`;
    });

    if (aiEditMode) {
        html += `<button onclick="addAiChapter()"
            class="text-xs text-pine hover:underline mt-1 inline-block">+ 添加章节</button>`;
    }

    document.getElementById("ai-result-tree").innerHTML = html;

    // 更新纠正按钮状态
    const btn = document.getElementById("ai-edit-toggle");
    if (btn) btn.textContent = aiEditMode ? "✅ 完成纠正" : "✏️ 纠正";
    document.getElementById("ai-import-status").classList.add("hidden");
}

function _renderKpRow(kp, ci, ki, depth, allChapterNames, childIdx, grandchildIdx) {
    const indent = depth === 0 ? "" : (depth === 1 ? "↳ " : "· ");
    const cls = depth === 0 ? "kp-item" : (depth === 1 ? "kp-item child" : "kp-item grandchild");
    // 构建此 KP 的唯一路径标识
    const pathId = depth === 0 ? `${ci}-${ki}` : (depth === 1 ? `${ci}-${ki}-${childIdx}` : `${ci}-${ki}-${childIdx}-${grandchildIdx}`);

    let row = `<div class="${cls} flex items-center gap-1 flex-wrap">`;
    if (aiEditMode) {
        row += `<span class="text-graphite text-xs">${indent}</span>`;
        row += `<input value="${escAttr(kp.name)}" onchange="renameKp('${pathId}', this.value)"
            class="text-sm bg-white border border-[#E5E2DC] rounded px-1.5 py-0.5 w-28 text-sm">`;
        if (kp.note !== undefined) {
            row += `<input value="${escAttr(kp.note || '')}" onchange="renameKpNote('${pathId}', this.value)"
                class="text-xs bg-white border border-[#E5E2DC] rounded px-1 py-0 text-graphite w-32" placeholder="说明">`;
        }
        // 章节选择下拉
        row += `<select onchange="moveKp('${pathId}', this.value)" class="text-xs border border-[#E5E2DC] rounded px-1 py-0.5 bg-white">`;
        row += `<option value="">归属: 当前</option>`;
        allChapterNames.forEach(cn => {
            const sel = (depth === 0 && ci === allChapterNames.indexOf(cn) && cn === allChapterNames[ci]) ? "" : "";
            row += `<option value="${escAttr(cn)}">${esc(cn)}</option>`;
        });
        row += `</select>`;
        row += `<button onclick="deleteKp('${pathId}')" class="text-xs text-cinnabar hover:opacity-70" title="删除">✕</button>`;
    } else {
        row += `${indent}${esc(kp.name)}`;
        if (kp.note) row += `<span class="kp-note">— ${esc(kp.note)}</span>`;
    }
    row += `</div>`;
    return row;
}

// ==================== 纠正操作 ====================

function _findKp(pathId) {
    // pathId 格式: "ci-ki" 或 "ci-ki-childIdx" 或 "ci-ki-childIdx-grandchildIdx"
    const parts = pathId.split("-").map(Number);
    const ch = aiResultData.chapters[parts[0]];
    if (!ch) return null;
    if (parts.length === 2) return { parent: ch, key: "knowledge_points", idx: parts[1], kp: (ch.knowledge_points || [])[parts[1]] };
    if (parts.length === 3) {
        const parentKp = (ch.knowledge_points || [])[parts[1]];
        return { parent: parentKp, key: "children", idx: parts[2], kp: (parentKp?.children || [])[parts[2]] };
    }
    if (parts.length === 4) {
        const parentKp = (ch.knowledge_points || [])[parts[1]];
        const childKp = (parentKp?.children || [])[parts[2]];
        return { parent: childKp, key: "children", idx: parts[3], kp: (childKp?.children || [])[parts[3]] };
    }
    return null;
}

function renameAiChapter(ci, newName) {
    if (!aiResultData) return;
    aiResultData.chapters[ci].name = newName.trim();
    _renderAiTree();
}

function deleteAiChapter(ci) {
    if (!aiResultData || !confirm("确定删除章节及其中所有知识点？")) return;
    aiResultData.chapters.splice(ci, 1);
    _renderAiTree();
}

function addAiChapter() {
    if (!aiResultData) return;
    const name = prompt("新章节名称：");
    if (!name || !name.trim()) return;
    aiResultData.chapters.push({ name: name.trim(), knowledge_points: [] });
    _renderAiTree();
}

function addAiKpToChapter(ci) {
    if (!aiResultData) return;
    const name = prompt("新知识点名称：");
    if (!name || !name.trim()) return;
    const ch = aiResultData.chapters[ci];
    if (!ch.knowledge_points) ch.knowledge_points = [];
    ch.knowledge_points.push({ name: name.trim(), note: "", children: [] });
    _renderAiTree();
}

function renameKp(pathId, newName) {
    const found = _findKp(pathId);
    if (found?.kp) { found.kp.name = newName.trim(); _renderAiTree(); }
}

function renameKpNote(pathId, newNote) {
    const found = _findKp(pathId);
    if (found?.kp) { found.kp.note = newNote.trim(); _renderAiTree(); }
}

function deleteKp(pathId) {
    const found = _findKp(pathId);
    if (!found) return;
    found.parent[found.key].splice(found.idx, 1);
    _renderAiTree();
}

function moveKp(pathId, targetChapterName) {
    if (!targetChapterName) return;
    const found = _findKp(pathId);
    if (!found?.kp) return;

    // 找到目标章节
    const targetCh = aiResultData.chapters.find(c => c.name === targetChapterName);
    if (!targetCh) return;
    if (!targetCh.knowledge_points) targetCh.knowledge_points = [];

    // 从原位置移除
    const kpCopy = JSON.parse(JSON.stringify(found.kp));
    found.parent[found.key].splice(found.idx, 1);

    // 添加到目标章节
    targetCh.knowledge_points.push(kpCopy);
    _renderAiTree();
}

function toggleAiEdit() {
    aiEditMode = !aiEditMode;
    _renderAiTree();
}

function clearAiResult() {
    aiLastResult = null;
    aiResultData = null;
    aiEditMode = false;
    document.getElementById("ai-result-preview").classList.add("hidden");
}

function renderRecommendations(result) {
    const suggestions = result.suggestions || [];
    if (suggestions.length === 0) {
        document.getElementById("ai-recommend-result").innerHTML =
            '<p class="text-sm text-graphite">暂无推荐，知识库已相当完善！</p>';
        return;
    }

    const priorityColors = { "高": "#D94E3C", "中": "#E8B34B", "低": "#4A6741" };
    let html = "";
    suggestions.forEach((s, i) => {
        const pc = priorityColors[s.priority] || "#8C8C8C";
        html += `
            <div class="flex items-start gap-3 p-3 rounded-lg mb-2" style="background:#fff;border:1px solid #E5E2DC;">
                <span class="text-lg font-bold flex-shrink-0" style="color:${pc}">${i + 1}</span>
                <div class="flex-1 min-w-0">
                    <div class="flex items-center gap-2">
                        <span class="font-medium text-sm text-ink">${esc(s.name)}</span>
                        <span class="text-[10px] px-1.5 py-0.5 rounded-full font-medium" style="background:${pc}15;color:${pc}">${esc(s.priority)}优先</span>
                    </div>
                    <p class="text-xs text-graphite mt-0.5">${esc(s.subject)} · ${esc(s.chapter)}</p>
                    <p class="text-xs text-graphite/70 mt-0.5">${esc(s.reason)}</p>
                </div>
            </div>`;
    });
    document.getElementById("ai-recommend-result").innerHTML = html;
}

// ==================== 导入知识库 ====================

async function importAiResult() {
    const result = aiResultData || aiLastResult;
    if (!result) { showToast("没有可导入的数据"); return; }

    const status = document.getElementById("ai-import-status");
    status.classList.remove("hidden");
    status.innerHTML = `<span class="text-graphite">⏳ 正在导入...</span>`;

    try {
        const res = await fetch(API + "/ai/import", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ result: result })
        });
        const data = await res.json();
        if (data.success) {
            const imp = data.imported;
            let msg = `✅ 导入成功！新增 ${imp.chapters} 章节、${imp.points} 知识点`;
            if (imp.skipped > 0) msg += `，跳过 ${imp.skipped} 个重复项`;
            status.innerHTML = `<span class="text-pine">${msg}</span>`;
            showToast(`导入完成：${imp.chapters} 章节、${imp.points} 知识点${imp.skipped > 0 ? '（跳过' + imp.skipped + '个重复）' : ''}`);
            // 刷新知识库
            await loadSubjects();
            if (currentSubjectId) renderMindMap(currentSubjectId);
            await loadReviewBadge();
            // 如果导入了新学科，自动选中
            if (imp.subject_id && !currentSubjectId) {
                currentSubjectId = imp.subject_id;
                await loadSubjects();
                renderMindMap(imp.subject_id);
            }
        } else {
            status.innerHTML = `<span class="text-cinnabar">❌ 导入失败：${esc(data.error)}</span>`;
        }
    } catch (e) {
        status.innerHTML = `<span class="text-cinnabar">❌ 网络错误：${esc(e.message)}</span>`;
    }
}

// ==================== 工具函数 ====================
function esc(str) {
    if (!str) return "";
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function escAttr(str) {
    if (!str) return "";
    return str.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ==================== 键盘快捷键 ====================
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
        document.querySelectorAll(".modal-overlay").forEach(m => m.classList.add("hidden"));
    }
    // Ctrl+Enter 在弹窗中提交
    if (e.key === "Enter" && e.ctrlKey) {
        if (!document.getElementById("modal-subject").classList.contains("hidden")) addSubject();
        if (!document.getElementById("modal-chapter").classList.contains("hidden")) addChapter();
        if (!document.getElementById("modal-point").classList.contains("hidden")) addPoint();
    }
});
