#!/usr/bin/env bash
# RecallRoot 一键部署脚本（Ubuntu 22.04 / 腾讯云轻量）
# 用法：cd ~/recallroot && bash deploy/setup.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUN_USER="$(whoami)"

echo "==> 应用目录: $APP_DIR"
echo "==> 运行用户: $RUN_USER"
echo

echo "==> [1/5] 安装系统依赖（python3-venv / nginx）"
sudo apt-get update
sudo apt-get install -y python3-venv python3-pip nginx
echo

echo "==> [2/5] 创建虚拟环境并安装依赖（走清华镜像）"
cd "$APP_DIR"
python3 -m venv .venv
.venv/bin/pip install -q --upgrade pip -i https://pypi.tuna.tsinghua.edu.cn/simple
.venv/bin/pip install -q -i https://pypi.tuna.tsinghua.edu.cn/simple flask requests gunicorn
echo

echo "==> [3/5] 先导入一次 app.py，确认代码和数据库都正常"
.venv/bin/python -c "import app; print('[OK] app.py 导入成功，数据库表已就绪')"
echo

echo "==> [4/5] 注册并启动 systemd 服务"
sudo sed -e "s|__APP_DIR__|$APP_DIR|g" -e "s|__USER__|$RUN_USER|g" \
    deploy/recallroot.service | sudo tee /etc/systemd/system/recallroot.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable recallroot >/dev/null
sudo systemctl restart recallroot
echo

echo "==> [5/5] 配置 nginx 反向代理"
sudo cp deploy/nginx.conf /etc/nginx/sites-available/recallroot
sudo ln -sf /etc/nginx/sites-available/recallroot /etc/nginx/sites-enabled/recallroot
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
echo

sleep 2
echo "========== 部署结果 =========="
if systemctl is-active --quiet recallroot; then
    echo "[OK] recallroot 服务运行中"
else
    echo "[FAIL] recallroot 没起来，执行这条看原因："
    echo "       sudo journalctl -u recallroot -n 50 --no-pager"
fi
curl -s -o /dev/null -w "[OK] 本机 http://127.0.0.1/ 返回 %{http_code}\n" http://127.0.0.1/ || echo "[FAIL] nginx 转发不通"
echo
echo "现在浏览器打开：http://<你的服务器公网IP>/"
