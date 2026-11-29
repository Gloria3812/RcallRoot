#!/usr/bin/env bash
# RecallRoot 数据库每日备份
# 用法：bash deploy/backup.sh
# 建议交给 cron 每天跑一次：0 3 * * * /home/ubuntu/recallroot/deploy/backup.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BACKUP_DIR="$HOME/backups"
KEEP_DAYS=30

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M)"
TARGET="$BACKUP_DIR/recallroot-$STAMP.db"

# 用 Python 的 sqlite3 backup API 复制，即使应用正在写也不会拷出半个文件
"$APP_DIR/.venv/bin/python" - "$APP_DIR/knowledge.db" "$TARGET" <<'PY'
import sqlite3, sys
src_path, dst_path = sys.argv[1], sys.argv[2]
src = sqlite3.connect(src_path)
dst = sqlite3.connect(dst_path)
with dst:
    src.backup(dst)
rows = dst.execute("SELECT COUNT(*) FROM knowledge_points").fetchone()[0]
dst.close()
src.close()
print(f"[OK] 备份完成: {dst_path} (知识点 {rows} 条)")
PY

# 只保留最近 KEEP_DAYS 天
find "$BACKUP_DIR" -name 'recallroot-*.db' -type f -mtime +"$KEEP_DAYS" -delete

echo "[OK] 当前备份目录："
ls -lh "$BACKUP_DIR" | tail -n +2
