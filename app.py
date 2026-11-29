"""
知识体系管理与复习提醒工具 · 后端 API
基于 Flask + SQLite，艾宾浩斯遗忘曲线自动排期
"""
import sqlite3
import os
import json
import re
import requests
import base64
from datetime import date, timedelta
from functools import wraps
from flask import Flask, request, jsonify, send_from_directory, session
from werkzeug.security import generate_password_hash, check_password_hash

app = Flask(__name__, static_folder="static")
DB_PATH = "knowledge.db"

# 会话密钥：用于加密登录态 Cookie。优先读环境变量，否则从本地文件读取/生成并持久化，
# 保证服务重启后"记住我"依然有效，且密钥不硬编码在代码里。
def _load_secret_key():
    env_key = os.environ.get("SECRET_KEY")
    if env_key:
        return env_key
    key_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".secret_key")
    if os.path.exists(key_file):
        with open(key_file, "r", encoding="utf-8") as f:
            return f.read().strip()
    key = os.urandom(24).hex()
    with open(key_file, "w", encoding="utf-8") as f:
        f.write(key)
    return key

app.secret_key = _load_secret_key()
app.permanent_session_lifetime = timedelta(days=30)  # "记住我"有效期 30 天

# 艾宾浩斯复习间隔（天）
EBBINGHAUS_INTERVALS = [1, 1, 2, 4, 7, 15, 30]

# ==================== 数据库初始化 ====================

def get_db():
    """获取数据库连接"""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row  # 让查询结果可以用列名访问
    conn.execute("PRAGMA foreign_keys = ON")
    return conn

def init_db():
    """创建表（如果不存在）"""
    conn = get_db()
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account TEXT NOT NULL UNIQUE,
            nickname TEXT DEFAULT '',
            password_hash TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS subjects (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            color TEXT DEFAULT '#3B82F6',
            user_id INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS chapters (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            subject_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            sort_order INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS knowledge_points (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chapter_id INTEGER NOT NULL,
            parent_id INTEGER DEFAULT NULL,
            name TEXT NOT NULL,
            note TEXT DEFAULT '',
            status TEXT DEFAULT 'pending',
            review_stage INTEGER DEFAULT 0,
            review_count INTEGER DEFAULT 0,
            next_review_date DATE DEFAULT (DATE('now')),
            last_review_date DATE DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE,
            FOREIGN KEY (parent_id) REFERENCES knowledge_points(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS review_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            review_date DATE NOT NULL,
            count INTEGER DEFAULT 0,
            UNIQUE(user_id, review_date)
        );

        CREATE TABLE IF NOT EXISTS error_notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            point_id INTEGER NOT NULL,
            question TEXT NOT NULL,
            answer TEXT DEFAULT '',
            note TEXT DEFAULT '',
            image_data TEXT DEFAULT '',
            review_count INTEGER DEFAULT 0,
            next_review_date DATE DEFAULT (DATE('now')),
            last_review_date DATE,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (point_id) REFERENCES knowledge_points(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS kp_links (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id INTEGER NOT NULL,
            target_id INTEGER NOT NULL,
            relation_type TEXT DEFAULT 'related',
            note TEXT DEFAULT '',
            FOREIGN KEY (source_id) REFERENCES knowledge_points(id) ON DELETE CASCADE,
            FOREIGN KEY (target_id) REFERENCES knowledge_points(id) ON DELETE CASCADE,
            UNIQUE(source_id, target_id)
        );

        CREATE TABLE IF NOT EXISTS ai_config (
            key TEXT PRIMARY KEY,
            value TEXT DEFAULT ''
        );
    """)
    # 确保 ai_config 有默认行
    for k, v in [("api_base", "https://api.deepseek.com/v1"), ("api_key", ""), ("model", "deepseek-chat"), ("vision_model", ""), ("vision_api_base", ""), ("vision_api_key", ""), ("vision_thinking", "enabled")]:
        conn.execute("INSERT OR IGNORE INTO ai_config (key, value) VALUES (?, ?)", (k, v))
    # 数据库迁移：为旧表添加 parent_id 列
    try:
        conn.execute("ALTER TABLE knowledge_points ADD COLUMN parent_id INTEGER DEFAULT NULL REFERENCES knowledge_points(id) ON DELETE CASCADE")
    except sqlite3.OperationalError:
        pass  # 列已存在
    # 数据库迁移：为旧 subjects 表添加 user_id 列（多用户）
    try:
        conn.execute("ALTER TABLE subjects ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE")
    except sqlite3.OperationalError:
        pass  # 列已存在
    # 数据库迁移：review_log 旧表没有 user_id（按日期唯一），重建为按用户隔离
    review_cols = [r[1] for r in conn.execute("PRAGMA table_info(review_log)").fetchall()]
    if "user_id" not in review_cols:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS review_log_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER,
                review_date DATE NOT NULL,
                count INTEGER DEFAULT 0,
                UNIQUE(user_id, review_date)
            );
            INSERT INTO review_log_new (user_id, review_date, count)
                SELECT NULL, review_date, count FROM review_log;
            DROP TABLE review_log;
            ALTER TABLE review_log_new RENAME TO review_log;
        """)
    conn.commit()
    conn.close()

# ==================== 登录 / 用户管理 ====================

def uid():
    """当前登录用户 ID；未登录返回 None"""
    return session.get("user_id")

def login_required(f):
    """装饰器：要求已登录，否则返回 401"""
    @wraps(f)
    def wrapper(*args, **kwargs):
        if not uid():
            return jsonify({"error": "未登录", "code": "unauthorized"}), 401
        return f(*args, **kwargs)
    return wrapper

# —— 归属校验：判断某条数据是否属于当前登录用户（未登录一律 False）——
def _owner_of_subject(subject_id):
    conn = get_db()
    row = conn.execute("SELECT user_id FROM subjects WHERE id = ?", (subject_id,)).fetchone()
    conn.close()
    return row["user_id"] if row else None

def _owner_of_chapter(chapter_id):
    conn = get_db()
    row = conn.execute("""
        SELECT s.user_id FROM chapters c JOIN subjects s ON c.subject_id = s.id WHERE c.id = ?
    """, (chapter_id,)).fetchone()
    conn.close()
    return row["user_id"] if row else None

def _owner_of_point(point_id):
    conn = get_db()
    row = conn.execute("""
        SELECT s.user_id FROM knowledge_points kp
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE kp.id = ?
    """, (point_id,)).fetchone()
    conn.close()
    return row["user_id"] if row else None

def _owner_of_error(error_id):
    conn = get_db()
    row = conn.execute("""
        SELECT s.user_id FROM error_notes en
        JOIN knowledge_points kp ON en.point_id = kp.id
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE en.id = ?
    """, (error_id,)).fetchone()
    conn.close()
    return row["user_id"] if row else None

def _owner_of_link(link_id):
    conn = get_db()
    row = conn.execute("""
        SELECT s.user_id FROM kp_links kl
        JOIN knowledge_points kp ON kl.source_id = kp.id
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE kl.id = ?
    """, (link_id,)).fetchone()
    conn.close()
    return row["user_id"] if row else None

def _valid_account(account):
    """校验手机号或邮箱格式，返回规范化后的账号或 None"""
    account = (account or "").strip().lower()
    if "@" in account:
        if re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", account):
            return account
        return None
    if re.match(r"^\d{6,15}$", account):
        return account
    return None

@app.route("/api/auth/me", methods=["GET"])
def auth_me():
    """返回当前登录用户信息（未登录 401）"""
    u = uid()
    if not u:
        return jsonify({"authenticated": False, "code": "unauthorized"}), 401
    conn = get_db()
    user = conn.execute("SELECT id, account, nickname FROM users WHERE id = ?", (u,)).fetchone()
    conn.close()
    if not user:
        session.clear()
        return jsonify({"authenticated": False, "code": "unauthorized"}), 401
    return jsonify({"authenticated": True, "id": user["id"], "account": user["account"], "nickname": user["nickname"]})

@app.route("/api/auth/register", methods=["POST"])
def auth_register():
    """注册：手机号或邮箱 + 密码。第一个注册用户自动接管历史数据。"""
    data = request.get_json(silent=True) or {}
    account = _valid_account(data.get("account"))
    password = data.get("password") or ""
    nickname = (data.get("nickname") or "").strip() or (data.get("account") or "").strip()

    if not account:
        return jsonify({"error": "请输入正确的手机号或邮箱"}), 400
    if len(password) < 6:
        return jsonify({"error": "密码至少 6 位"}), 400

    conn = get_db()
    exists = conn.execute("SELECT id FROM users WHERE account = ?", (account,)).fetchone()
    if exists:
        conn.close()
        return jsonify({"error": "该账号已注册，请直接登录"}), 409

    is_first_user = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
    cursor = conn.execute(
        "INSERT INTO users (account, nickname, password_hash) VALUES (?, ?, ?)",
        (account, nickname, generate_password_hash(password))
    )
    new_uid = cursor.lastrowid

    # 第一个注册用户：把历史数据（user_id 为空）都归到 TA 名下
    if is_first_user:
        conn.execute("UPDATE subjects SET user_id = ? WHERE user_id IS NULL", (new_uid,))
        conn.execute("UPDATE review_log SET user_id = ? WHERE user_id IS NULL", (new_uid,))
    conn.commit()
    conn.close()

    session.clear()
    session["user_id"] = new_uid
    session.permanent = True  # 注册成功后默认记住登录
    return jsonify({"id": new_uid, "account": account, "nickname": nickname}), 201

@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    """登录：手机号或邮箱 + 密码；remember=True 时"记住我"（30 天）"""
    data = request.get_json(silent=True) or {}
    account = _valid_account(data.get("account"))
    password = data.get("password") or ""
    remember = bool(data.get("remember"))

    if not account or not password:
        return jsonify({"error": "请输入账号和密码"}), 400

    conn = get_db()
    user = conn.execute("SELECT * FROM users WHERE account = ?", (account,)).fetchone()
    conn.close()
    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "账号或密码错误"}), 401

    session.clear()
    session["user_id"] = user["id"]
    session.permanent = remember
    return jsonify({"id": user["id"], "account": user["account"], "nickname": user["nickname"]})

@app.route("/api/auth/logout", methods=["POST"])
def auth_logout():
    """退登"""
    session.clear()
    return jsonify({"msg": "已退出登录"})

@app.route("/api/auth/password", methods=["POST"])
@login_required
def change_password():
    """修改密码：校验旧密码后写入新密码的 hash。当前登录态保持不变。"""
    data = request.get_json(silent=True) or {}
    old_password = data.get("old_password") or ""
    new_password = data.get("new_password") or ""

    if not old_password or not new_password:
        return jsonify({"error": "请填写旧密码和新密码"}), 400
    if len(new_password) < 6:
        return jsonify({"error": "新密码至少 6 位"}), 400
    if new_password == old_password:
        return jsonify({"error": "新密码不能与旧密码相同"}), 400

    conn = get_db()
    user = conn.execute("SELECT password_hash FROM users WHERE id = ?", (uid(),)).fetchone()
    if not user or not check_password_hash(user["password_hash"], old_password):
        conn.close()
        return jsonify({"error": "旧密码不正确"}), 400

    conn.execute(
        "UPDATE users SET password_hash = ? WHERE id = ?",
        (generate_password_hash(new_password), uid())
    )
    conn.commit()
    conn.close()
    return jsonify({"msg": "密码已修改"})

# ==================== 工具函数 ====================

def update_kp_status(kp_id):
    """根据复习阶段自动更新知识点状态"""
    conn = get_db()
    kp = conn.execute("SELECT * FROM knowledge_points WHERE id = ?", (kp_id,)).fetchone()
    if not kp:
        conn.close()
        return

    today = date.today()
    if kp["review_stage"] >= 6:
        new_status = "mastered"
    elif kp["next_review_date"] and date.fromisoformat(kp["next_review_date"]) < today:
        new_status = "overdue"
    else:
        new_status = "pending"

    conn.execute("UPDATE knowledge_points SET status = ? WHERE id = ?", (new_status, kp_id))
    conn.commit()
    conn.close()


def batch_update_overdue(user_id):
    """批量将当前用户所有超过复习日期且未掌握的知识点标记为 overdue"""
    conn = get_db()
    today = date.today().isoformat()
    result = conn.execute("""
        UPDATE knowledge_points
        SET status = 'overdue'
        WHERE next_review_date < ? AND status != 'mastered' AND review_stage < 6
          AND chapter_id IN (SELECT c.id FROM chapters c JOIN subjects s ON c.subject_id = s.id WHERE s.user_id = ?)
    """, (today, user_id))
    count = result.rowcount
    conn.commit()
    conn.close()
    # batch_update_overdue completed


def propagate_parent_status(conn, point_id):
    """向上递归更新祖先节点的 status，基于其所有直接子节点的聚合状态。
    优先级：overdue > pending > mastered"""
    kp = conn.execute(
        "SELECT parent_id FROM knowledge_points WHERE id = ?", (point_id,)
    ).fetchone()
    if not kp or not kp["parent_id"]:
        return

    parent_id = kp["parent_id"]
    children = conn.execute(
        "SELECT status FROM knowledge_points WHERE parent_id = ?", (parent_id,)
    ).fetchall()

    if not children:
        return

    statuses = {c["status"] for c in children}
    if "overdue" in statuses:
        new_status = "overdue"
    elif "pending" in statuses:
        new_status = "pending"
    else:
        new_status = "mastered"

    conn.execute(
        "UPDATE knowledge_points SET status = ? WHERE id = ?",
        (new_status, parent_id)
    )
    # 继续向上传播
    propagate_parent_status(conn, parent_id)

# ==================== 首页 & 静态文件 ====================

@app.route("/")
def index():
    return send_from_directory("static", "index.html")

# ==================== 学科 API ====================

@app.route("/api/subjects", methods=["GET"])
@login_required
def get_subjects():
    """获取所有学科及其统计"""
    batch_update_overdue(uid())
    conn = get_db()
    subjects = conn.execute("SELECT * FROM subjects WHERE user_id = ? ORDER BY created_at", (uid(),)).fetchall()
    result = []
    for s in subjects:
        total = conn.execute("""
            SELECT COUNT(*) FROM knowledge_points kp
            JOIN chapters c ON kp.chapter_id = c.id
            WHERE c.subject_id = ?
        """, (s["id"],)).fetchone()[0]
        mastered = conn.execute("""
            SELECT COUNT(*) FROM knowledge_points kp
            JOIN chapters c ON kp.chapter_id = c.id
            WHERE c.subject_id = ? AND kp.status = 'mastered'
        """, (s["id"],)).fetchone()[0]
        result.append({
            "id": s["id"],
            "name": s["name"],
            "color": s["color"],
            "total": total,
            "mastered": mastered,
            "created_at": s["created_at"]
        })
    conn.close()
    return jsonify(result)

@app.route("/api/subjects", methods=["POST"])
@login_required
def create_subject():
    """创建学科"""
    data = request.get_json()
    name = data.get("name", "").strip()
    color = data.get("color", "#3B82F6")
    if not name:
        return jsonify({"error": "学科名称不能为空"}), 400
    conn = get_db()
    try:
        cursor = conn.execute(
            "INSERT INTO subjects (name, color, user_id) VALUES (?, ?, ?)",
            (name, color, uid())
        )
        conn.commit()
        new_id = cursor.lastrowid
        conn.close()
        return jsonify({"id": new_id, "name": name, "color": color, "total": 0, "mastered": 0}), 201
    except sqlite3.IntegrityError:
        conn.close()
        return jsonify({"error": "学科名称已存在"}), 409

@app.route("/api/subjects/<int:subject_id>", methods=["DELETE"])
@login_required
def delete_subject(subject_id):
    """删除学科（级联删除章节和知识点）"""
    if _owner_of_subject(subject_id) != uid():
        return jsonify({"error": "学科不存在"}), 404
    conn = get_db()
    conn.execute("DELETE FROM subjects WHERE id = ?", (subject_id,))
    conn.commit()
    conn.close()
    return jsonify({"msg": "已删除"})

# ==================== 章节 API ====================

@app.route("/api/subjects/<int:subject_id>/chapters", methods=["GET"])
@login_required
def get_chapters(subject_id):
    """获取某学科下的所有章节"""
    if _owner_of_subject(subject_id) != uid():
        return jsonify({"error": "学科不存在"}), 404
    conn = get_db()
    chapters = conn.execute(
        "SELECT * FROM chapters WHERE subject_id = ? ORDER BY sort_order, id",
        (subject_id,)
    ).fetchall()
    result = []
    for ch in chapters:
        kp_count = conn.execute(
            "SELECT COUNT(*) FROM knowledge_points WHERE chapter_id = ?", (ch["id"],)
        ).fetchone()[0]
        result.append({
            "id": ch["id"],
            "name": ch["name"],
            "sort_order": ch["sort_order"],
            "kp_count": kp_count
        })
    conn.close()
    return jsonify(result)

@app.route("/api/subjects/<int:subject_id>/chapters", methods=["POST"])
@login_required
def create_chapter(subject_id):
    """在某学科下创建章节"""
    if _owner_of_subject(subject_id) != uid():
        return jsonify({"error": "学科不存在"}), 404
    data = request.get_json()
    name = data.get("name", "").strip()
    if not name:
        return jsonify({"error": "章节名称不能为空"}), 400
    conn = get_db()
    cursor = conn.execute(
        "INSERT INTO chapters (subject_id, name) VALUES (?, ?)",
        (subject_id, name)
    )
    conn.commit()
    new_id = cursor.lastrowid
    conn.close()
    return jsonify({"id": new_id, "name": name, "kp_count": 0}), 201

@app.route("/api/chapters/<int:chapter_id>", methods=["PUT"])
@login_required
def update_chapter(chapter_id):
    """更新章节名称"""
    if _owner_of_chapter(chapter_id) != uid():
        return jsonify({"error": "章节不存在"}), 404
    data = request.get_json()
    name = data.get("name", "").strip()
    if not name:
        return jsonify({"error": "章节名称不能为空"}), 400
    conn = get_db()
    conn.execute("UPDATE chapters SET name = ? WHERE id = ?", (name, chapter_id))
    conn.commit()
    conn.close()
    return jsonify({"msg": "已更新"})

@app.route("/api/chapters/<int:chapter_id>", methods=["DELETE"])
@login_required
def delete_chapter(chapter_id):
    """删除章节（级联删除知识点）"""
    if _owner_of_chapter(chapter_id) != uid():
        return jsonify({"error": "章节不存在"}), 404
    conn = get_db()
    conn.execute("DELETE FROM chapters WHERE id = ?", (chapter_id,))
    conn.commit()
    conn.close()
    return jsonify({"msg": "已删除"})

# ==================== 知识点 API ====================

@app.route("/api/chapters/<int:chapter_id>/points", methods=["GET"])
@login_required
def get_points(chapter_id):
    """获取某章节下的所有知识点"""
    if _owner_of_chapter(chapter_id) != uid():
        return jsonify({"error": "章节不存在"}), 404
    conn = get_db()
    points = conn.execute(
        "SELECT * FROM knowledge_points WHERE chapter_id = ? ORDER BY id",
        (chapter_id,)
    ).fetchall()
    result = []
    for p in points:
        result.append({
            "id": p["id"],
            "parent_id": p["parent_id"],
            "chapter_id": p["chapter_id"],
            "name": p["name"],
            "note": p["note"],
            "status": p["status"],
            "review_stage": p["review_stage"],
            "review_count": p["review_count"],
            "next_review_date": p["next_review_date"],
            "last_review_date": p["last_review_date"],
            "created_at": p["created_at"]
        })
    conn.close()
    return jsonify(result)

@app.route("/api/chapters/<int:chapter_id>/points", methods=["POST"])
@login_required
def create_point(chapter_id):
    """在章节下创建知识点（支持作为子节点），自动初始化复习计划"""
    if _owner_of_chapter(chapter_id) != uid():
        return jsonify({"error": "章节不存在"}), 404
    data = request.get_json()
    name = data.get("name", "").strip()
    note = data.get("note", "").strip()
    parent_id = data.get("parent_id")  # 可选：父知识点 ID，用于无限层级
    if not name:
        return jsonify({"error": "知识点名称不能为空"}), 400

    # 如果指定了 parent_id，继承父节点的 chapter_id
    actual_chapter_id = chapter_id
    if parent_id:
        if _owner_of_point(parent_id) != uid():
            return jsonify({"error": "父知识点不存在"}), 404
        conn = get_db()
        parent = conn.execute("SELECT chapter_id FROM knowledge_points WHERE id = ?", (parent_id,)).fetchone()
        if parent:
            actual_chapter_id = parent["chapter_id"]
        conn.close()

    today = date.today()
    first_review = (today + timedelta(days=EBBINGHAUS_INTERVALS[0])).isoformat()
    conn = get_db()
    cursor = conn.execute(
        """INSERT INTO knowledge_points (chapter_id, parent_id, name, note, status, review_stage, next_review_date)
           VALUES (?, ?, ?, ?, 'pending', 0, ?)""",
        (actual_chapter_id, parent_id, name, note, first_review)
    )
    conn.commit()
    new_id = cursor.lastrowid
    # 新增子节点后，父节点状态需要重新计算（父节点可能之前是 mastered，现在有了 pending 子节点）
    if parent_id:
        update_kp_status(parent_id)
        conn2 = get_db()
        propagate_parent_status(conn2, parent_id)
        conn2.close()
    conn.close()
    return jsonify({
        "id": new_id, "parent_id": parent_id, "name": name, "note": note,
        "status": "pending", "review_stage": 0, "review_count": 0,
        "next_review_date": first_review, "last_review_date": None
    }), 201

@app.route("/api/points/<int:point_id>", methods=["PUT"])
@login_required
def update_point(point_id):
    """更新知识点名称或备注"""
    if _owner_of_point(point_id) != uid():
        return jsonify({"error": "知识点不存在"}), 404
    data = request.get_json()
    conn = get_db()
    if "name" in data:
        conn.execute("UPDATE knowledge_points SET name = ? WHERE id = ?",
                     (data["name"].strip(), point_id))
    if "note" in data:
        conn.execute("UPDATE knowledge_points SET note = ? WHERE id = ?",
                     (data["note"].strip(), point_id))
    conn.commit()
    conn.close()
    return jsonify({"msg": "已更新"})

@app.route("/api/points/<int:point_id>", methods=["DELETE"])
@login_required
def delete_point(point_id):
    """删除知识点（级联删除子节点，向上传播状态）"""
    if _owner_of_point(point_id) != uid():
        return jsonify({"error": "知识点不存在"}), 404
    conn = get_db()
    kp = conn.execute("SELECT parent_id FROM knowledge_points WHERE id = ?", (point_id,)).fetchone()
    parent_id = kp["parent_id"] if kp else None
    conn.execute("DELETE FROM knowledge_points WHERE id = ?", (point_id,))
    conn.commit()
    # 删除后，父节点状态需要基于剩余子节点重新计算
    if parent_id:
        update_kp_status(parent_id)
        # 用独立连接传播（update_kp_status 已关闭自己的连接）
        conn2 = get_db()
        propagate_parent_status(conn2, parent_id)
        conn2.close()
    conn.close()
    return jsonify({"msg": "已删除"})

# ==================== 复习核心 API ====================

@app.route("/api/review/today", methods=["GET"])
@login_required
def get_today_reviews():
    """获取今日需要复习的知识点列表，支持按学科筛选"""
    batch_update_overdue(uid())
    today = date.today().isoformat()
    subject_id = request.args.get("subject_id", type=int)

    conn = get_db()
    sql = """
        SELECT kp.*, c.name as chapter_name, s.name as subject_name, s.color as subject_color, s.id as subject_id
        FROM knowledge_points kp
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE kp.next_review_date <= ? AND kp.status != 'mastered' AND s.user_id = ?
    """
    params = [today, uid()]
    if subject_id:
        sql += " AND s.id = ?"
        params.append(subject_id)
    sql += " ORDER BY kp.next_review_date, s.name, c.name"

    points = conn.execute(sql, params).fetchall()
    result = []
    for p in points:
        result.append({
            "id": p["id"],
            "name": p["name"],
            "note": p["note"],
            "status": p["status"],
            "review_stage": p["review_stage"],
            "review_count": p["review_count"],
            "next_review_date": p["next_review_date"],
            "last_review_date": p["last_review_date"],
            "chapter_name": p["chapter_name"],
            "subject_name": p["subject_name"],
            "subject_color": p["subject_color"],
            "subject_id": p["subject_id"]
        })
    conn.close()
    return jsonify(result)

@app.route("/api/review/today/count", methods=["GET"])
@login_required
def get_today_count():
    """获取今日复习进度：待复习数 + 已完成数 + 总数"""
    batch_update_overdue(uid())
    today = date.today().isoformat()
    conn = get_db()
    pending = conn.execute("""
        SELECT COUNT(*) FROM knowledge_points kp
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE kp.next_review_date <= ? AND kp.status != 'mastered' AND s.user_id = ?
    """, (today, uid())).fetchone()[0]
    done_row = conn.execute(
        "SELECT count FROM review_log WHERE review_date = ? AND user_id = ?", (today, uid())
    ).fetchone()
    done = done_row["count"] if done_row else 0
    conn.close()
    return jsonify({"count": pending, "done": done, "total": done + pending})

def do_review(conn, point_id, custom_stage=None, user_id=None):
    """执行一次复习操作，返回 (new_stage, new_status, next_review_date)。
     custom_stage: 可选，指定复习阶段（用于闪卡模式的 'forgot'/'hard'/'easy' 操作）"""
    kp = conn.execute("SELECT * FROM knowledge_points WHERE id = ?", (point_id,)).fetchone()
    if not kp:
        return None

    today = date.today()
    if user_id is None:
        user_id = uid()

    if custom_stage is not None:
        new_stage = max(0, custom_stage)
    else:
        new_stage = kp["review_stage"] + 1

    if new_stage >= len(EBBINGHAUS_INTERVALS):
        next_date = None
        status = "mastered"
    else:
        next_date = (today + timedelta(days=EBBINGHAUS_INTERVALS[new_stage])).isoformat()
        status = "pending"

    conn.execute("""
        UPDATE knowledge_points
        SET review_stage = ?, review_count = review_count + 1,
            status = ?, next_review_date = ?, last_review_date = ?
        WHERE id = ?
    """, (new_stage, status, next_date, today.isoformat(), point_id))

    conn.execute("""
        INSERT INTO review_log (user_id, review_date, count) VALUES (?, ?, 1)
        ON CONFLICT(user_id, review_date) DO UPDATE SET count = count + 1
    """, (user_id, today.isoformat(),))

    # 向上传播状态：子节点被复习后，祖先节点的状态需要重新计算
    propagate_parent_status(conn, point_id)

    return (new_stage, status, next_date)


@app.route("/api/points/<int:point_id>/review", methods=["POST"])
@login_required
def mark_reviewed(point_id):
    """标记知识点为已复习"""
    if _owner_of_point(point_id) != uid():
        return jsonify({"error": "知识点不存在"}), 404
    data = request.get_json(silent=True) or {}
    custom_stage = data.get("stage")  # 闪卡模式可指定阶段

    conn = get_db()
    result = do_review(conn, point_id, custom_stage=custom_stage)
    if not result:
        conn.close()
        return jsonify({"error": "知识点不存在"}), 404

    conn.commit()
    conn.close()

    return jsonify({
        "msg": "复习完成",
        "new_stage": result[0],
        "new_status": result[1],
        "next_review_date": result[2]
    })

@app.route("/api/review/batch", methods=["POST"])
@login_required
def batch_review():
    """批量标记知识点为已复习"""
    data = request.get_json()
    point_ids = data.get("ids", [])
    if not point_ids:
        return jsonify({"error": "请提供知识点ID列表"}), 400

    conn = get_db()
    count = 0
    for pid in point_ids:
        if _owner_of_point(pid) != uid():
            continue
        result = do_review(conn, pid)
        if result:
            count += 1
    conn.commit()
    conn.close()
    return jsonify({"msg": f"已复习 {count} 个知识点", "count": count})

# ==================== 日历 API ====================

@app.route("/api/review/calendar", methods=["GET"])
@login_required
def get_calendar():
    """获取近 N 个月每天复习数量，用于热力图"""
    months = request.args.get("months", 5, type=int)
    # 计算起始月份
    today = date.today()
    start_month = today.month - months
    start_year = today.year
    while start_month <= 0:
        start_month += 12
        start_year -= 1
    start_date = f"{start_year}-{start_month:02d}-01"

    conn = get_db()
    rows = conn.execute(
        "SELECT review_date, count FROM review_log WHERE review_date >= ? AND user_id = ? ORDER BY review_date",
        (start_date, uid())
    ).fetchall()
    conn.close()
    return jsonify([{"date": r["review_date"], "count": r["count"]} for r in rows])


# ==================== 统计 API ====================

@app.route("/api/stats", methods=["GET"])
@login_required
def get_stats():
    """获取整体统计数据"""
    batch_update_overdue(uid())
    conn = get_db()
    user_filter = """chapter_id IN (SELECT c.id FROM chapters c JOIN subjects s ON c.subject_id = s.id WHERE s.user_id = ?)"""
    total = conn.execute(
        f"SELECT COUNT(*) FROM knowledge_points WHERE {user_filter}", (uid(),)
    ).fetchone()[0]
    mastered = conn.execute(
        f"SELECT COUNT(*) FROM knowledge_points WHERE status = 'mastered' AND {user_filter}", (uid(),)
    ).fetchone()[0]
    pending = conn.execute(
        f"SELECT COUNT(*) FROM knowledge_points WHERE status = 'pending' AND {user_filter}", (uid(),)
    ).fetchone()[0]
    overdue = conn.execute(
        f"SELECT COUNT(*) FROM knowledge_points WHERE status = 'overdue' AND {user_filter}", (uid(),)
    ).fetchone()[0]

    today = date.today().isoformat()
    today_review = conn.execute(
        f"""
        SELECT COUNT(*) FROM knowledge_points
        WHERE next_review_date <= ? AND status != 'mastered' AND {user_filter}
        """, (today, uid())
    ).fetchone()[0]

    conn.close()
    return jsonify({
        "total": total,
        "mastered": mastered,
        "pending": pending,
        "overdue": overdue,
        "today_review": today_review
    })

# ==================== 打卡与成就 API ====================

@app.route("/api/streak", methods=["GET"])
@login_required
def get_streak():
    """计算连续打卡天数、最长连续、今日是否已打卡"""
    conn = get_db()
    logs = conn.execute(
        "SELECT review_date FROM review_log WHERE user_id = ? ORDER BY review_date DESC",
        (uid(),)
    ).fetchall()
    conn.close()

    today = date.today()
    dates = [row["review_date"] for row in logs]

    # 今日是否已打卡
    today_checked = date.today().isoformat() in dates

    # 计算当前连续天数
    streak = 0
    check_date = today
    while check_date.isoformat() in dates:
        streak += 1
        check_date = check_date - timedelta(days=1)

    # 计算历史最长连续
    longest = 0
    current = 0
    sorted_dates = sorted(set(dates))
    prev = None
    for d in sorted_dates:
        d_obj = date.fromisoformat(d)
        if prev is None:
            current = 1
        elif (d_obj - prev).days == 1:
            current += 1
        else:
            current = 1
        longest = max(longest, current)
        prev = d_obj
    longest = max(longest, current)  # 最后一段

    # 成就等级
    badge = ""
    if streak >= 30:
        badge = "👑 学霸"
    elif streak >= 21:
        badge = "🔥 习惯达人"
    elif streak >= 14:
        badge = "🚀 努力上进"
    elif streak >= 7:
        badge = "🌟 小有成就"
    elif streak >= 3:
        badge = "🌱 初学乍练"
    else:
        badge = "💪 加油"

    return jsonify({
        "streak": streak,
        "longest": longest,
        "today_checked": today_checked,
        "badge": badge,
        "total_days": len(dates)
    })

# ==================== 搜索 API ====================

@app.route("/api/search", methods=["GET"])
@login_required
def search_points():
    """按关键词搜索知识点"""
    q = request.args.get("q", "").strip()
    if not q:
        return jsonify([])
    conn = get_db()
    points = conn.execute("""
        SELECT kp.*, c.name as chapter_name, s.name as subject_name, s.color as subject_color
        FROM knowledge_points kp
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE kp.name LIKE ? AND s.user_id = ?
        ORDER BY s.name, c.name
    """, (f"%{q}%", uid())).fetchall()
    result = []
    for p in points:
        result.append({
            "id": p["id"],
            "name": p["name"],
            "status": p["status"],
            "subject_name": p["subject_name"],
            "subject_color": p["subject_color"],
            "chapter_name": p["chapter_name"]
        })
    conn.close()
    return jsonify(result)

# ==================== 错题本 API ====================

@app.route("/api/points/<int:point_id>/errors", methods=["GET"])
@login_required
def get_errors(point_id):
    """获取某知识点下的错题列表"""
    if _owner_of_point(point_id) != uid():
        return jsonify({"error": "知识点不存在"}), 404
    conn = get_db()
    errors = conn.execute(
        "SELECT * FROM error_notes WHERE point_id = ? ORDER BY created_at DESC",
        (point_id,)
    ).fetchall()
    conn.close()
    return jsonify([{
        "id": e["id"], "point_id": e["point_id"],
        "question": e["question"], "answer": e["answer"],
        "note": e["note"], "image_data": e["image_data"],
        "review_count": e["review_count"],
        "next_review_date": e["next_review_date"],
        "last_review_date": e["last_review_date"],
        "created_at": e["created_at"]
    } for e in errors])


@app.route("/api/points/<int:point_id>/errors", methods=["POST"])
@login_required
def create_error(point_id):
    """为知识点添加错题"""
    if _owner_of_point(point_id) != uid():
        return jsonify({"error": "知识点不存在"}), 404
    data = request.get_json()
    question = data.get("question", "").strip()
    if not question:
        return jsonify({"error": "题目内容不能为空"}), 400

    answer = data.get("answer", "").strip()
    note = data.get("note", "").strip()
    image_data = data.get("image_data", "")
    today = date.today().isoformat()

    conn = get_db()
    cursor = conn.execute(
        """INSERT INTO error_notes (point_id, question, answer, note, image_data, next_review_date)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (point_id, question, answer, note, image_data, today)
    )
    conn.commit()
    new_id = cursor.lastrowid
    conn.close()
    return jsonify({"id": new_id, "msg": "错题已添加"}), 201


@app.route("/api/errors/<int:error_id>", methods=["PUT"])
@login_required
def update_error(error_id):
    """更新错题"""
    if _owner_of_error(error_id) != uid():
        return jsonify({"error": "错题不存在"}), 404
    data = request.get_json()
    conn = get_db()
    for field in ["question", "answer", "note"]:
        if field in data and data[field].strip():
            conn.execute(f"UPDATE error_notes SET {field} = ? WHERE id = ?",
                         (data[field].strip(), error_id))
    conn.commit()
    conn.close()
    return jsonify({"msg": "已更新"})


@app.route("/api/errors/<int:error_id>", methods=["DELETE"])
@login_required
def delete_error(error_id):
    """删除错题"""
    if _owner_of_error(error_id) != uid():
        return jsonify({"error": "错题不存在"}), 404
    conn = get_db()
    conn.execute("DELETE FROM error_notes WHERE id = ?", (error_id,))
    conn.commit()
    conn.close()
    return jsonify({"msg": "已删除"})


@app.route("/api/errors/today", methods=["GET"])
@login_required
def get_today_errors():
    """获取今日需要复习的错题"""
    today = date.today().isoformat()
    conn = get_db()
    errors = conn.execute("""
        SELECT en.*, kp.name as point_name, c.name as chapter_name,
               s.name as subject_name, s.color as subject_color
        FROM error_notes en
        JOIN knowledge_points kp ON en.point_id = kp.id
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE en.next_review_date <= ? AND s.user_id = ?
        ORDER BY en.next_review_date, s.name
    """, (today, uid())).fetchall()
    conn.close()
    return jsonify([{
        "id": e["id"], "point_id": e["point_id"],
        "question": e["question"], "answer": e["answer"],
        "note": e["note"], "image_data": e["image_data"],
        "review_count": e["review_count"],
        "next_review_date": e["next_review_date"],
        "last_review_date": e["last_review_date"],
        "point_name": e["point_name"],
        "chapter_name": e["chapter_name"],
        "subject_name": e["subject_name"],
        "subject_color": e["subject_color"],
        "created_at": e["created_at"]
    } for e in errors])


ERROR_INTERVALS = [0, 1, 3, 7, 14, 30]  # 错题复习间隔

@app.route("/api/errors/<int:error_id>/review", methods=["POST"])
@login_required
def mark_error_reviewed(error_id):
    """标记错题已复习，递进复习间隔"""
    if _owner_of_error(error_id) != uid():
        return jsonify({"error": "错题不存在"}), 404
    conn = get_db()
    err = conn.execute("SELECT * FROM error_notes WHERE id = ?", (error_id,)).fetchone()
    if not err:
        conn.close()
        return jsonify({"error": "错题不存在"}), 404

    new_count = err["review_count"] + 1
    today = date.today()

    if new_count >= len(ERROR_INTERVALS):
        next_date = (today + timedelta(days=30)).isoformat()  # 掌握后 30 天再看一次
    else:
        next_date = (today + timedelta(days=ERROR_INTERVALS[new_count])).isoformat()

    conn.execute("""
        UPDATE error_notes
        SET review_count = ?, next_review_date = ?, last_review_date = ?
        WHERE id = ?
    """, (new_count, next_date, today.isoformat(), error_id))
    conn.commit()
    conn.close()
    return jsonify({"msg": "错题复习完成", "next_review_date": next_date})


@app.route("/api/errors/today/count", methods=["GET"])
@login_required
def get_today_error_count():
    """今日待复习错题数"""
    today = date.today().isoformat()
    conn = get_db()
    count = conn.execute("""
        SELECT COUNT(*) FROM error_notes en
        JOIN knowledge_points kp ON en.point_id = kp.id
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE en.next_review_date <= ? AND s.user_id = ?
    """, (today, uid())).fetchone()[0]
    conn.close()
    return jsonify({"count": count})


# ==================== 知识点关联 API ====================

@app.route("/api/points/<int:point_id>/links", methods=["GET"])
@login_required
def get_kp_links(point_id):
    """获取某知识点的所有关联（双向）"""
    if _owner_of_point(point_id) != uid():
        return jsonify({"error": "知识点不存在"}), 404
    conn = get_db()
    # 我关联的 + 关联我的
    outgoing = conn.execute("""
        SELECT kl.*, kp.name as target_name, c.name as chapter_name,
               s.name as subject_name, s.color as subject_color
        FROM kp_links kl
        JOIN knowledge_points kp ON kl.target_id = kp.id
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE kl.source_id = ?
    """, (point_id,)).fetchall()

    incoming = conn.execute("""
        SELECT kl.*, kp.name as target_name, c.name as chapter_name,
               s.name as subject_name, s.color as subject_color
        FROM kp_links kl
        JOIN knowledge_points kp ON kl.source_id = kp.id
        JOIN chapters c ON kp.chapter_id = c.id
        JOIN subjects s ON c.subject_id = s.id
        WHERE kl.target_id = ?
    """, (point_id,)).fetchall()
    conn.close()

    result = []
    for r in outgoing:
        result.append({
            "id": r["id"], "direction": "out",
            "other_id": r["target_id"], "other_name": r["target_name"],
            "chapter_name": r["chapter_name"], "subject_name": r["subject_name"],
            "subject_color": r["subject_color"],
            "relation_type": r["relation_type"], "note": r["note"]
        })
    for r in incoming:
        result.append({
            "id": r["id"], "direction": "in",
            "other_id": r["source_id"], "other_name": r["target_name"],
            "chapter_name": r["chapter_name"], "subject_name": r["subject_name"],
            "subject_color": r["subject_color"],
            "relation_type": r["relation_type"], "note": r["note"]
        })
    return jsonify(result)


@app.route("/api/points/<int:point_id>/links", methods=["POST"])
@login_required
def create_kp_link(point_id):
    """添加知识点关联"""
    if _owner_of_point(point_id) != uid():
        return jsonify({"error": "知识点不存在"}), 404
    data = request.get_json()
    target_id = data.get("target_id")
    relation_type = data.get("relation_type", "related")
    note = data.get("note", "").strip()

    if not target_id or target_id == point_id:
        return jsonify({"error": "无效的关联目标"}), 400
    if _owner_of_point(target_id) != uid():
        return jsonify({"error": "关联目标不存在"}), 404

    conn = get_db()
    try:
        conn.execute(
            "INSERT INTO kp_links (source_id, target_id, relation_type, note) VALUES (?, ?, ?, ?)",
            (point_id, target_id, relation_type, note)
        )
        conn.commit()
    except sqlite3.IntegrityError:
        conn.close()
        return jsonify({"error": "关联已存在"}), 409
    conn.close()
    return jsonify({"msg": "关联已添加"}), 201


@app.route("/api/links/<int:link_id>", methods=["DELETE"])
@login_required
def delete_kp_link(link_id):
    """删除知识点关联"""
    if _owner_of_link(link_id) != uid():
        return jsonify({"error": "关联不存在"}), 404
    conn = get_db()
    conn.execute("DELETE FROM kp_links WHERE id = ?", (link_id,))
    conn.commit()
    conn.close()
    return jsonify({"msg": "已删除"})


# ==================== AI 配置 API ====================

def get_ai_config():
    """从数据库读取 AI 配置，环境变量优先（避免 Key 泄露在代码中）"""
    conn = get_db()
    rows = conn.execute("SELECT key, value FROM ai_config").fetchall()
    conn.close()
    config = {r["key"]: r["value"] for r in rows}
    # 环境变量覆盖（不落盘、不暴露）
    if os.environ.get("DEEPSEEK_API_KEY"):
        config["api_key"] = os.environ["DEEPSEEK_API_KEY"]
    if os.environ.get("DEEPSEEK_API_BASE"):
        config["api_base"] = os.environ["DEEPSEEK_API_BASE"]
    if os.environ.get("DEEPSEEK_MODEL"):
        config["model"] = os.environ["DEEPSEEK_MODEL"]
    return config

def call_ai_api(messages, max_tokens=2000, use_vision=False):
    """调用 OpenAI 兼容的 Chat Completions API。
     use_vision=True 时使用视觉模型（可独立配置 API 地址和密钥），否则使用文本模型。"""
    config = get_ai_config()
    if use_vision and config.get("vision_model", "").strip():
        model = config["vision_model"].strip()
        api_base = config.get("vision_api_base", "").strip() or config.get("api_base", "https://api.openai.com/v1")
        api_key = config.get("vision_api_key", "").strip() or config.get("api_key", "")
    else:
        model = config.get("model", "gpt-4o")
        api_base = config.get("api_base", "https://api.openai.com/v1")
        api_key = config.get("api_key", "")
    api_base = api_base.rstrip("/")

    if not api_key:
        raise ValueError("请先配置 API Key")

    url = f"{api_base}/chat/completions"
    payload = {
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": 0.7
    }
    # GLM 推理模型支持思考开关（用户可配置，默认开启保证识题质量）
    if use_vision and model.startswith("glm"):
        payload["thinking"] = {"type": config.get("vision_thinking", "enabled")}
    # DeepSeek V4.x 用 reasoning_effort 控制思考深度（low / high / max，默认 high）
    # 关闭"深度思考"时降到 low：思考 token 约少一半，识题更快也更省
    elif use_vision and model.startswith("deepseek"):
        if config.get("vision_thinking", "enabled") == "disabled":
            payload["reasoning_effort"] = "low"
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}"
    }

    resp = requests.post(url, json=payload, headers=headers, timeout=180 if use_vision else 90)
    if not resp.ok:
        raise Exception(f"AI API 错误 {resp.status_code}: {resp.text[:300]}")
    data = resp.json()
    choice = data["choices"][0]
    content = choice["message"].get("content") or ""
    # 推理模型的"思考"也算输出 token：思考太久会把配额吃光，导致 content 为空或半截 JSON
    if choice.get("finish_reason") == "length":
        raise Exception(
            "AI 输出被截断（思考内容占满了输出配额）。请重试；"
            "若反复出现，可在识题面板关闭「深度思考」再试"
        )
    return content


def safe_json_loads(text):
    """解析 AI 返回的 JSON。容错处理两类问题：
    1. 字符串值内的裸控制字符（换行、制表符等）
    2. 非法反斜杠转义（模型混入 LaTeX 公式如 \\sqrt、\\frac 时）"""
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    # 逐字符扫描：仅处理「字符串值内部」的裸控制字符和非法反斜杠，
    # 不破坏结构间空白和已转义序列
    out = []
    in_str = False
    escaped = False
    esc_map = {"\n": "n", "\r": "r", "\t": "t"}
    for ch in text:
        if in_str:
            if escaped:
                # JSON 里只有 \" 和 \\ 是可靠合法的转义，其余（LaTeX 等）按字面量反斜杠处理
                if ch in ('"', "\\"):
                    out.append("\\" + ch)
                else:
                    out.append("\\\\" + ch)
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                out.append(ch)
                in_str = False
            elif ord(ch) < 0x20:
                if ch in esc_map:
                    out.append("\\" + esc_map[ch])
                else:
                    out.append("\\u%04x" % ord(ch))
            else:
                out.append(ch)
        else:
            if ch == '"':
                in_str = True
            out.append(ch)
    if escaped:  # 字符串末尾残留的裸反斜杠
        out.append("\\\\")
    return json.loads("".join(out))


@app.route("/api/ai/config", methods=["GET"])
@login_required
def get_ai_config_api():
    """获取 AI 配置（隐藏 API Key 完整内容）"""
    config = get_ai_config()
    key = config.get("api_key", "")
    config["api_key_masked"] = key[:8] + "****" + key[-4:] if len(key) > 12 else ("***" if key else "")
    return jsonify(config)


@app.route("/api/ai/config", methods=["POST"])
@login_required
def save_ai_config():
    """保存 AI 配置"""
    data = request.get_json()
    conn = get_db()
    for field in ["api_base", "api_key", "model", "vision_model", "vision_api_base", "vision_api_key", "vision_thinking"]:
        if field in data:
            conn.execute(
                "INSERT OR REPLACE INTO ai_config (key, value) VALUES (?, ?)",
                (field, data[field].strip())
            )
    conn.commit()
    conn.close()
    return jsonify({"msg": "配置已保存"})

# ==================== AI 分析 API ====================

AI_ANALYZE_PROMPT = r"""你是一位资深中国K-12教育专家和知识体系构建师。请分析以下内容，提取其中的知识点并组织成体系。

请严格按照以下JSON格式返回，不要包含其他内容：

{
  "subject": "学科名称",
  "chapters": [
    {
      "name": "章节/模块名称",
      "knowledge_points": [
        {
          "name": "知识点名称",
          "note": "1-2句话简短说明",
          "children": [
            {
              "name": "子知识点", "note": "简短说明",
              "children": [
                {"name": "题型/考点", "note": "简短说明"}
              ]
            }
          ]
        }
      ]
    }
  ]
}

归类原则（重要）：
1. 把知识点放到它"首次出现"或"核心定义"所在的章节，而非每次被引用的地方
2. 通用概念（如"解集"属于方程与不等式总论）不要挂在某个具体题型下
3. 如果内容涉及多个相关学科，分学科返回
4. 知识点层级最多3层（知识点→子知识点→题型/考点）
5. 每个知识点附带1-2句简短说明，帮助理解
6. 知识点说明用纯文本中文，禁止使用 LaTeX 公式、反斜杠或特殊符号（数学式用文字描述，如"2的平方根"而非"\sqrt{2}"）
7. 只返回JSON，不要有其他文字"""


def build_knowledge_context():
    """构建现有知识库的树形摘要，展示完整层级结构供 AI 理解"""
    conn = get_db()
    subjects = conn.execute("SELECT id, name FROM subjects WHERE user_id = ?", (uid(),)).fetchall()
    if not subjects:
        conn.close()
        return ""

    lines = []
    lines.append("═══════════════════════════════════════")
    lines.append("【用户现有知识库骨架 —— 请仔细阅读】")
    lines.append("═══════════════════════════════════════")
    lines.append("以下是用户已经建立的知识体系结构。你的任务是：")
    lines.append("1. 先理解这个知识树的逻辑架构（学科→章节→知识点→子知识点→考点/题型）")
    lines.append("2. 判断新内容是否属于已有的某个章节/知识点")
    lines.append("3. 如果新内容是已有知识点的延伸，请将其作为该知识点的子节点")
    lines.append("4. 如果新内容是全新的，请归入最相关的已有章节")
    lines.append("5. 只有完全不相关的主题才创建新章节")
    lines.append("6. 绝对不要创建与已有知识点同名或同义的新节点")
    lines.append("")

    for s in subjects:
        lines.append(f"▎学科：{s['name']}")
        chapters = conn.execute(
            "SELECT id, name FROM chapters WHERE subject_id = ? ORDER BY id", (s["id"],)
        ).fetchall()
        for ch in chapters:
            lines.append(f"  ▎章节：{ch['name']}")
            # 递归构建知识点树
            def build_kp_tree(parent_id, indent):
                result = []
                if parent_id is None:
                    kps = conn.execute(
                        "SELECT id, name, note FROM knowledge_points WHERE chapter_id=? AND parent_id IS NULL ORDER BY id",
                        (ch["id"],)
                    ).fetchall()
                else:
                    kps = conn.execute(
                        "SELECT id, name, note FROM knowledge_points WHERE chapter_id=? AND parent_id=? ORDER BY id",
                        (ch["id"], parent_id)
                    ).fetchall()
                for kp in kps:
                    note_suffix = f" — {kp['note']}" if kp['note'] else ""
                    result.append(f"{indent}    ├ {kp['name']}{note_suffix}")
                    # 递归子知识点
                    result.extend(build_kp_tree(kp["id"], indent + "    │"))
                return result
            kp_lines = build_kp_tree(None, "   ")
            if kp_lines:
                lines.extend(kp_lines)
            else:
                lines.append("     (暂无知识点)")
    conn.close()
    return "\n".join(lines)


@app.route("/api/ai/analyze", methods=["POST"])
@login_required
def ai_analyze():
    """AI 分析图片或文本，返回知识点结构"""
    data = request.get_json()
    analyze_type = data.get("type", "text")  # "image" or "text"
    content = data.get("content", "").strip()
    mime_type = data.get("mime_type", "image/jpeg")
    with_context = data.get("context", False)  # 是否包含现有知识库上下文

    if not content:
        return jsonify({"error": "内容不能为空"}), 400

    # 构建系统提示（可包含现有知识库上下文）
    system_prompt = AI_ANALYZE_PROMPT
    if with_context:
        ctx = build_knowledge_context()
        if ctx:
            system_prompt = AI_ANALYZE_PROMPT + "\n\n" + ctx + "\n\n---\n以上是用户现有的知识树。你的任务：\n1. 先判断新内容与已有知识点的语义关系（是否是其子类型、应用场景、题型变体、补充说明等）\n2. 如果新内容是已有知识点的延伸，必须将其作为该知识点的 children 子节点，不要新建平级知识点\n3. 例如：已有「语法」，新内容是「语法填空」→ 应作为「语法」的子节点，而非新建一个「语法填空」知识点\n4. 例如：已有「集合的概念」，新内容是「集合的表示方法补充」→ 应作为「集合的概念」的子节点\n5. 只有与已有内容完全无关的新主题，才创建新的平级知识点或章节\n6. 绝对不要创建与已有知识点同名或同义的节点"

    try:
        if analyze_type == "image":
            messages = [{
                "role": "user",
                "content": [
                    {"type": "text", "text": system_prompt},
                    {"type": "image_url", "image_url": {
                        "url": f"data:{mime_type};base64,{content}"
                    }}
                ]
            }]
        else:
            messages = [{
                "role": "user",
                "content": system_prompt + "\n\n请分析以下内容：\n" + content
            }]

        # 识图要留足输出配额：推理模型的思考 token 也算在这里面（复杂题目可能用到 8000+）
        result_text = call_ai_api(
            messages,
            max_tokens=16000 if analyze_type == "image" else 4000,
            use_vision=(analyze_type == "image")
        )

        # 尝试从返回文本中提取 JSON
        json_start = result_text.find("{")
        json_end = result_text.rfind("}") + 1
        if json_start == -1:
            return jsonify({"error": "AI 返回格式异常，请重试", "raw": result_text[:500]}), 500

        parsed = safe_json_loads(result_text[json_start:json_end])
        return jsonify({"success": True, "result": parsed})

    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except Exception as e:
        return jsonify({"error": f"AI 服务调用失败：{str(e)}"}), 500


# ==================== AI 推荐 API ====================

@app.route("/api/ai/recommend", methods=["POST"])
@login_required
def ai_recommend():
    """基于当前知识库，AI 推荐下一步学习内容"""
    conn = get_db()

    # 收集当前知识库概况
    subjects = conn.execute("SELECT id, name FROM subjects WHERE user_id = ?", (uid(),)).fetchall()
    if not subjects:
        conn.close()
        return jsonify({"error": "知识库为空，请先添加一些学科"}), 400

    summary_parts = []
    for s in subjects:
        chapters = conn.execute(
            "SELECT id, name FROM chapters WHERE subject_id = ?", (s["id"],)
        ).fetchall()
        ch_names = [c["name"] for c in chapters]

        total_kps = conn.execute("""
            SELECT COUNT(*) FROM knowledge_points kp
            JOIN chapters c ON kp.chapter_id = c.id
            WHERE c.subject_id = ?
        """, (s["id"],)).fetchone()[0]
        mastered = conn.execute("""
            SELECT COUNT(*) FROM knowledge_points kp
            JOIN chapters c ON kp.chapter_id = c.id
            WHERE c.subject_id = ? AND kp.status = 'mastered'
        """, (s["id"],)).fetchone()[0]

        summary_parts.append(
            f"学科「{s['name']}」：{len(ch_names)}个章节（{', '.join(ch_names)}），"
            f"共{total_kps}个知识点，已掌握{mastered}个"
        )
    conn.close()

    summary = "\n".join(summary_parts)

    prompt = f"""你是一位学习规划专家。以下是学生当前的知识库概况：

{summary}

请根据艾宾浩斯遗忘曲线原理和知识体系构建方法，推荐3-5个下一步应该学习或强化的知识点。
考虑：知识点的前置依赖关系、薄弱环节、以及知识体系的完整性。

请严格按以下JSON格式返回：

{{
  "suggestions": [
    {{
      "subject": "学科名称",
      "chapter": "所属章节（如果是新章节请标注'[新]'）",
      "name": "推荐知识点名称",
      "reason": "推荐理由（1-2句话）",
      "priority": "高/中/低"
    }}
  ]
}}

只返回JSON，不要有其他内容。"""

    try:
        result_text = call_ai_api(
            [{"role": "user", "content": prompt}],
            max_tokens=1500
        )
        json_start = result_text.find("{")
        json_end = result_text.rfind("}") + 1
        if json_start == -1:
            return jsonify({"error": "AI 返回格式异常", "raw": result_text[:300]}), 500
        parsed = safe_json_loads(result_text[json_start:json_end])
        return jsonify({"success": True, "result": parsed})
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except Exception as e:
        return jsonify({"error": f"AI 服务调用失败：{str(e)}"}), 500


# ==================== AI 批量添加知识点 API ====================

@app.route("/api/ai/import", methods=["POST"])
@login_required
def ai_import():
    """将 AI 生成的知识点批量导入数据库"""
    data = request.get_json()
    result = data.get("result", {})
    subject_name = result.get("subject", "").strip()
    chapters = result.get("chapters", [])

    if not subject_name or not chapters:
        return jsonify({"error": "数据不完整"}), 400

    conn = get_db()
    imported = {"subject_id": None, "chapters": 0, "points": 0, "skipped": 0}

    # 查找或创建学科（只在本用户范围内查找）
    subj = conn.execute("SELECT id FROM subjects WHERE name = ? AND user_id = ?",
                        (subject_name, uid())).fetchone()
    if subj:
        subject_id = subj["id"]
    else:
        cursor = conn.execute("INSERT INTO subjects (name, color, user_id) VALUES (?, ?, ?)",
                              (subject_name, "#4A6741", uid()))
        subject_id = cursor.lastrowid
    imported["subject_id"] = subject_id

    today = date.today()
    first_review = (today + timedelta(days=EBBINGHAUS_INTERVALS[0])).isoformat()

    def insert_kps(chapter_id, kp_list, parent_id=None):
        count = 0
        skipped = 0
        for kp in kp_list:
            kp_name = kp.get("name", "").strip()
            if not kp_name:
                continue
            kp_note = kp.get("note", "").strip()
            # 去重：检查同章节同父级下是否已有同名知识点
            existing = conn.execute(
                """SELECT id FROM knowledge_points
                   WHERE chapter_id = ? AND parent_id IS NOT DISTINCT FROM ? AND name = ?""",
                (chapter_id, parent_id, kp_name)
            ).fetchone()
            if existing:
                kp_id = existing["id"]
                skipped += 1
            else:
                cursor = conn.execute(
                    """INSERT INTO knowledge_points (chapter_id, parent_id, name, note, status, review_stage, next_review_date)
                       VALUES (?, ?, ?, ?, 'pending', 0, ?)""",
                    (chapter_id, parent_id, kp_name, kp_note, first_review)
                )
                kp_id = cursor.lastrowid
                count += 1
            children = kp.get("children", [])
            if children:
                c_added, c_skipped = insert_kps(chapter_id, children, kp_id)
                count += c_added
                skipped += c_skipped
        return count, skipped

    for ch in chapters:
        ch_name = ch.get("name", "").strip()
        if not ch_name:
            continue
        # 查找或创建章节
        existing = conn.execute(
            "SELECT id FROM chapters WHERE subject_id = ? AND name = ?",
            (subject_id, ch_name)
        ).fetchone()
        if existing:
            chapter_id = existing["id"]
        else:
            cursor = conn.execute(
                "INSERT INTO chapters (subject_id, name) VALUES (?, ?)",
                (subject_id, ch_name)
            )
            chapter_id = cursor.lastrowid
        imported["chapters"] += 1

        kps = ch.get("knowledge_points", [])
        added, skipped = insert_kps(chapter_id, kps)
        imported["points"] += added
        imported["skipped"] += skipped

    conn.commit()
    conn.close()
    return jsonify({"success": True, "imported": imported})


# ==================== 启动时自动初始化数据库 ====================
if not os.path.exists(DB_PATH):
    init_db()
    print("[OK] 数据库已初始化")
else:
    init_db()  # 确保表结构最新
    print("[OK] 数据库已就绪")

# ==================== 启动入口 ====================
if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5050))
    print(f">> 访问 http://127.0.0.1:{port} 开始使用")
    app.run(host='0.0.0.0', port=port)
