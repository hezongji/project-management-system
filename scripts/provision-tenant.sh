#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════════════════
# provision-tenant.sh —— PM 系统多租户开通（服务端执行）
#
# 在单台服务器上开通一套独立的 PM 系统实例（独立数据库/端口/服务/品牌），
# 用于「一套系统批量交付多个客户」的产品化场景。
#
# 用法（在服务器上）：
#   ./provision-tenant.sh --slug acme --brand "ACME 装备" \
#        [--domain pm.acme.com] [--port 3100] [--admin-email admin@acme.com] \
#        [--admin-user admin] [--admin-pass 'Xxx@2026'] [--skip-build] [--no-ssl]
#
# 幂等：重复执行 = 增量修复（已存在的库/目录/服务不会被破坏）
# 产物：
#   /opt/pm-tenants/<slug>/            实例目录（代码 + .env + uploads）
#   DB  pm_<slug>                      独立数据库（独立角色 pm_<slug>）
#   systemd pm-app-<slug> / pm-im-<slug>
#   nginx <domain>（可选）
#   /opt/pm-tenants/registry.tsv       租户台账
# ════════════════════════════════════════════════════════════════════════════
set -euo pipefail

MASTER_DIR="${MASTER_DIR:-/opt/pm-app}"          # 主实例源码（模板来源）
TENANT_ROOT="${TENANT_ROOT:-/opt/pm-tenants}"    # 租户根目录
BACKUP_DIR="${BACKUP_DIR:-/opt/backups/tenants}"       # 租户备份根
REGISTRY="$TENANT_ROOT/registry.tsv"

SLUG="" BRAND="" DOMAIN="" PORT="" DB_PASS=""
ADMIN_EMAIL="" ADMIN_USER="admin" ADMIN_PASS="" ADMIN_NAME="系统管理员"
SKIP_BUILD=0 NO_SSL=0 SYSTEM_NAME="项目管理系统" DESTROY=0

port_in_use() {
  local p="$1"
  [[ -n "$(ss -ltnH "sport = :$p" 2>/dev/null | head -1)" ]]
}

log()  { echo -e "\033[1;36m[provision]\033[0m $*"; }
warn() { echo -e "\033[1;33m[provision]\033[0m $*"; }
die()  { echo -e "\033[1;31m[provision] 失败：\033[0m $*" >&2; exit 1; }

# ── 参数解析 ──
while [[ $# -gt 0 ]]; do
  case "$1" in
    --slug) SLUG="$2"; shift 2;;
    --brand) BRAND="$2"; shift 2;;
    --system-name) SYSTEM_NAME="$2"; shift 2;;
    --domain) DOMAIN="$2"; shift 2;;
    --port) PORT="$2"; shift 2;;
    --admin-email) ADMIN_EMAIL="$2"; shift 2;;
    --admin-user) ADMIN_USER="$2"; shift 2;;
    --admin-pass) ADMIN_PASS="$2"; shift 2;;
    --admin-name) ADMIN_NAME="$2"; shift 2;;
    --skip-build) SKIP_BUILD=1; shift;;
    --no-ssl) NO_SSL=1; shift;;
    --destroy) DESTROY=1; shift;;
    *) die "未知参数：$1";;
  esac
done

[[ -n "$SLUG" ]] || die "缺少 --slug（小写字母数字连字符，如 acme）"
TENANT_DIR="$TENANT_ROOT/$SLUG"
DB_NAME="pm_${SLUG//-/_}"
DB_USER="pm_${SLUG//-/_}"
[[ "$SLUG" =~ ^[a-z][a-z0-9-]{1,20}$ ]] || die "--slug 只能是 2-21 位小写字母/数字/连字符"
[[ -n "$BRAND" ]] || [[ "$DESTROY" -eq 1 ]] || die "缺少 --brand（客户品牌名，显示在登录页/页头）"
[[ -d "$MASTER_DIR" ]] || die "主实例源码不存在：$MASTER_DIR"

# ── 销毁模式（--destroy --slug X [--force]）──
if [[ "$DESTROY" -eq 1 ]]; then
  log "销毁租户：$SLUG（服务 + 库 + 目录 + 台账 + nginx）"
  for svc in "pm-im-$SLUG" "pm-app-$SLUG"; do
    systemctl stop "$svc" 2>/dev/null || true
    systemctl disable "$svc" 2>/dev/null || true
    rm -f "/etc/systemd/system/$svc.service"
  done
  systemctl daemon-reload
  rm -f "/etc/cron.d/pm-tenant-$SLUG"
  # nginx vhost（按台账记录域名）
  DOMAIN_OF="$(awk -F'	' -v s="$SLUG" '$1==s{print $3}' "$REGISTRY" 2>/dev/null | head -1)"
  if [[ -n "${DOMAIN_OF:-}" ]]; then
    rm -f "/etc/nginx/sites-enabled/$DOMAIN_OF" "/etc/nginx/sites-available/$DOMAIN_OF"
    nginx -t >/dev/null 2>&1 && systemctl reload nginx || warn "nginx reload 跳过"
  fi
  # 数据库与角色
  if sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='pm_${SLUG//-/_}'" | grep -q 1; then
    sudo -u postgres dropdb --if-exists "pm_${SLUG//-/_}"
    log "已删除数据库 pm_${SLUG//-/_}"
  fi
  if sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='pm_${SLUG//-/_}'" | grep -q 1; then
    sudo -u postgres psql -c "DROP ROLE IF EXISTS \"pm_${SLUG//-/_}\";" >/dev/null
  fi
  # 目录（先解除硬链接 node_modules，避免影响主实例文件计数）
  if [[ -d "$TENANT_DIR" ]]; then
    rm -rf "$TENANT_DIR"
    log "已删除目录 $TENANT_DIR"
  fi
  # 台账
  if grep -qP "^${SLUG}	" "$REGISTRY" 2>/dev/null; then
    awk -F'	' -v s="$SLUG" '$1!=s' "$REGISTRY" > "$REGISTRY.tmp" && mv "$REGISTRY.tmp" "$REGISTRY"
  fi
  log "销毁完成：$SLUG"
  exit 0
fi

[[ -n "$ADMIN_EMAIL" ]] || ADMIN_EMAIL="admin@${SLUG}.local"
[[ -n "$ADMIN_PASS" ]] || ADMIN_PASS="$(head -c 9 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 10)@2026"

mkdir -p "$TENANT_ROOT"
[[ -f "$REGISTRY" ]] || printf "slug\tbrand\tdomain\tapp_port\tim_port\tdb\tcreated\n" > "$REGISTRY"

# ── 端口分配（幂等：已注册则复用）──
if [[ -z "$PORT" ]]; then
  if grep -qP "^${SLUG}\t" "$REGISTRY" 2>/dev/null; then
    PORT="$(awk -F'\t' -v s="$SLUG" '$1==s{print $4}' "$REGISTRY" | head -1)"
  else
    USED="$(awk -F'	' 'NR>1{print $4}' "$REGISTRY")"
    for p in $(seq 3100 3199); do
      echo "$USED" | grep -qx "$p" && continue
      port_in_use "$p" && continue
      port_in_use $((p + 100)) && continue
      PORT=$p; break
    done
  fi
fi
[[ -n "$PORT" ]] || die "无可用端口（3100-3199 已用尽）"
# 显式指定端口也校验：服务器可能有其他服务占用（曾踩：3100 被 node dist/boot.js 占用）
if port_in_use "$PORT"; then
  die "端口 $PORT 已被其他进程占用（ss -ltnp | grep :$PORT）。请换 --port"
fi
IM_PORT=$((PORT + 100))

log "租户=$SLUG 品牌=$BRAND 端口=$PORT/$IM_PORT 库=$DB_NAME 域名=${DOMAIN:-（无，仅端口访问）}"

# ── 1. 数据库（独立角色 + 独立库）──
if sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1; then
  log "① 数据库角色已存在：$DB_USER"
  DB_PASS="$(grep -oP "(?<=DATABASE_URL=postgresql://${DB_USER}:)[^@]+" "$TENANT_DIR/.env" 2>/dev/null || true)"
fi
if [[ -z "${DB_PASS:-}" ]]; then
  DB_PASS="$(head -c 16 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)"
  if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1; then
    sudo -u postgres psql -c "CREATE ROLE \"$DB_USER\" LOGIN PASSWORD '$DB_PASS';" >/dev/null
    log "① 已创建数据库角色 $DB_USER"
  else
    sudo -u postgres psql -c "ALTER ROLE \"$DB_USER\" WITH PASSWORD '$DB_PASS';" >/dev/null
  fi
fi
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
  sudo -u postgres createdb -O "$DB_USER" "$DB_NAME"
  log "① 已创建数据库 $DB_NAME"
else
  log "① 数据库已存在：$DB_NAME"
fi
DATABASE_URL="postgresql://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}"

# ── 2. 实例目录（rsync 主实例源码，排除构建产物/依赖/数据）──
mkdir -p "$TENANT_DIR"
rsync -a --delete \
  --exclude '.next' --exclude 'node_modules' --exclude 'uploads' \
  --exclude '.env' --exclude '.env.*' --exclude '.git' \
  --exclude '*.bak*' --exclude 'coverage' --exclude '.pi-lens.json' \
  "$MASTER_DIR"/ "$TENANT_DIR"/
log "② 源码已同步 → $TENANT_DIR"

# 依赖复用（同服务器同平台；schema 一致，Prisma Client 通用）
# ★ 必须用硬链接复制而非软链：Turbopack 拒绝指向项目根之外的 node_modules 软链
#   （Symlink is invalid, it points out of the filesystem root）。cp -al 生成真实目录项、
#   共享 inode 数据块 → 不额外占磁盘，构建正常。
if [[ -L "$TENANT_DIR/node_modules" ]]; then
  rm -f "$TENANT_DIR/node_modules"   # 清理历史软链
fi
if [[ ! -d "$TENANT_DIR/node_modules" ]]; then
  cp -al "$MASTER_DIR/node_modules" "$TENANT_DIR/node_modules" 2>/dev/null     || cp -a "$MASTER_DIR/node_modules" "$TENANT_DIR/node_modules"
  log "② node_modules 已复用主实例（硬链接，零额外磁盘）"
fi
mkdir -p "$TENANT_DIR/uploads"

# ── 3. .env（租户独立密钥与品牌）──
JWT_SECRET="$(openssl rand -hex 24)"
NEXTAUTH_SECRET="$(openssl rand -hex 24)"
# 主实例 AI/邮件等机密沿用（缺则留空）
AI_KEY="$(grep -oP '(?<=^AI_API_KEY=).*' "$MASTER_DIR/.env" 2>/dev/null || true)"
AI_BASE="$(grep -oP '(?<=^AI_BASE_URL=).*' "$MASTER_DIR/.env" 2>/dev/null || true)"
AI_MODEL="$(grep -oP '(?<=^AI_MODEL=).*' "$MASTER_DIR/.env" 2>/dev/null || true)"
PUBLIC_URL="${DOMAIN:+https://$DOMAIN}"
PUBLIC_URL="${PUBLIC_URL:-http://$(hostname -I | awk '{print $1}'):$PORT}"

cat > "$TENANT_DIR/.env" <<EOF
# ── 租户 $SLUG（$BRAND）· provision-tenant.sh 生成 ──
DATABASE_URL="$DATABASE_URL"
JWT_SECRET="$JWT_SECRET"
JWT_REFRESH_SECRET="$JWT_SECRET"
NEXTAUTH_URL="$PUBLIC_URL"
NEXTAUTH_SECRET="$NEXTAUTH_SECRET"
NEXT_PUBLIC_APP_URL="$PUBLIC_URL"
# 同源 API/WS（多租户复用构建产物：留空 = 走当前域名）
NEXT_PUBLIC_API_URL=""
NEXT_PUBLIC_WS_URL=""
NEXT_PUBLIC_BRAND_NAME="$BRAND"
NEXT_PUBLIC_SYSTEM_NAME="$SYSTEM_NAME"
# 新租户默认外观：macOS（系统蓝 + 毛玻璃）
NEXT_PUBLIC_DEFAULT_THEME="macos"
BRAND_NAME="$BRAND"
FILE_ROOT="$TENANT_DIR/uploads"
FILE_MAX_SIZE=104857600
FILE_QUOTA_PER_PROJECT=10737418240
AI_API_KEY="$AI_KEY"
AI_BASE_URL="$AI_BASE"
AI_MODEL="$AI_MODEL"
EOF
chmod 600 "$TENANT_DIR/.env"
log "③ 已写入 .env（独立 JWT/DB 密钥）"

# ── 4. 迁移 + 基线种子 ──
cd "$TENANT_DIR"
DATABASE_URL="$DATABASE_URL" "$MASTER_DIR/node_modules/.bin/prisma" migrate deploy \
  --schema="$TENANT_DIR/prisma/schema.prisma" >/tmp/provision-$SLUG-migrate.log 2>&1 \
  || { tail -20 /tmp/provision-$SLUG-migrate.log; die "数据库迁移失败（日志 /tmp/provision-$SLUG-migrate.log）"; }
log "④ 迁移完成"

set -a; . "$TENANT_DIR/.env"; set +a
ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_USERNAME="$ADMIN_USER" ADMIN_PASSWORD="$ADMIN_PASS" \
  ADMIN_NAME="$ADMIN_NAME" DATABASE_URL="$DATABASE_URL" \
  "$MASTER_DIR/node_modules/.bin/tsx" "$TENANT_DIR/prisma/seed-baseline.ts" >/tmp/provision-$SLUG-seed.log 2>&1 \
  || { tail -20 /tmp/provision-$SLUG-seed.log; die "基线种子失败（日志 /tmp/provision-$SLUG-seed.log）"; }
log "④ 基线种子完成（岗位13+费用分类11+模板2+管理员 $ADMIN_EMAIL）"

# ── 5. 构建 ──
if [[ $SKIP_BUILD -eq 0 ]]; then
  log "⑤ 构建中（约 20-60s）…"
  NODE_OPTIONS='--max-old-space-size=2048' \
  NEXT_PUBLIC_BRAND_NAME="$BRAND" NEXT_PUBLIC_SYSTEM_NAME="$SYSTEM_NAME" \
  NEXT_PUBLIC_DEFAULT_THEME="macos" \
  NEXT_PUBLIC_API_URL="" NEXT_PUBLIC_WS_URL="" \
  NEXTAUTH_URL="$PUBLIC_URL" NEXTAUTH_SECRET="$NEXTAUTH_SECRET" \
  npm run build >/tmp/provision-$SLUG-build.log 2>&1 \
    || { tail -30 /tmp/provision-$SLUG-build.log; die "构建失败（日志 /tmp/provision-$SLUG-build.log）"; }
  log "⑤ 构建完成"
else
  warn "⑤ 跳过构建（--skip-build）"
fi

# ── 6. systemd 服务 ──
cat > "/etc/systemd/system/pm-app-$SLUG.service" <<EOF
[Unit]
Description=PM App ($SLUG / $BRAND)
After=network.target postgresql.service

[Service]
Type=simple
WorkingDirectory=$TENANT_DIR
EnvironmentFile=$TENANT_DIR/.env
Environment=NODE_ENV=production
Environment=PORT=$PORT
Environment=HOSTNAME=127.0.0.1
ExecStart=/usr/bin/node $TENANT_DIR/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=read-only
MemoryMax=1200M

[Install]
WantedBy=multi-user.target
EOF

# IM 服务（独立端口；Socket.IO）
cat > "/etc/systemd/system/pm-im-$SLUG.service" <<EOF
[Unit]
Description=PM IM ($SLUG)
After=network.target postgresql.service pm-app-$SLUG.service

[Service]
Type=simple
WorkingDirectory=$TENANT_DIR/im-server
EnvironmentFile=$TENANT_DIR/.env
Environment=NODE_ENV=production
Environment=PORT=$IM_PORT
Environment=PM_DATABASE_URL=$DATABASE_URL
ExecStart=/usr/bin/node $TENANT_DIR/im-server/index.js
Restart=always
RestartSec=3
MemoryMax=600M

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "pm-app-$SLUG" >/dev/null 2>&1 || true
systemctl restart "pm-app-$SLUG"
log "⑥ 服务已启动：pm-app-$SLUG（:$PORT）"

# IM 服务按需（im-server 目录存在才启动）
if [[ -f "$TENANT_DIR/im-server/index.js" ]]; then
  systemctl enable "pm-im-$SLUG" >/dev/null 2>&1 || true
  systemctl restart "pm-im-$SLUG" || warn "IM 服务启动失败（不影响主应用；日志 journalctl -u pm-im-$SLUG）"
  log "⑥ IM 服务已启动：pm-im-$SLUG（:$IM_PORT）"
fi

# ── 6b. 备份（每日 02:30，pg_dump + uploads，保留 30 份）──
cat > "$TENANT_DIR/backup.sh" <<'BAKEOF'
#!/usr/bin/env bash
set -euo pipefail
TENANT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
set -a; . "$TENANT_DIR/.env"; set +a
OUT="__BACKUP_DIR__/$(basename "$TENANT_DIR")"
mkdir -p "$OUT"
STAMP="$(date +%Y%m%d-%H%M)"
pg_dump "$DATABASE_URL" | gzip > "$OUT/db-$STAMP.sql.gz"
tar czf "$OUT/uploads-$STAMP.tar.gz" -C "$TENANT_DIR" uploads 2>/dev/null || true
ls -1t "$OUT"/db-*.sql.gz 2>/dev/null | tail -n +31 | xargs -r rm -f
ls -1t "$OUT"/uploads-*.tar.gz 2>/dev/null | tail -n +31 | xargs -r rm -f
echo "[backup] $(date +%F' '%T) 完成 → $OUT"
BAKEOF
sed -i "s|__BACKUP_DIR__|$BACKUP_DIR|g" "$TENANT_DIR/backup.sh"
chmod +x "$TENANT_DIR/backup.sh"
echo "30 2 * * * root $TENANT_DIR/backup.sh >> /var/log/pm-tenant-$SLUG-backup.log 2>&1"   > "/etc/cron.d/pm-tenant-$SLUG"
chmod 644 "/etc/cron.d/pm-tenant-$SLUG"
log "⑥ 备份已配置：每日 02:30 → $BACKUP_DIR/$SLUG（保留 30 份）"

# ── 7. nginx vhost（可选）──
if [[ -n "$DOMAIN" ]]; then
  cat > "/etc/nginx/sites-available/$DOMAIN" <<EOF
server {
    listen 80;
    server_name $DOMAIN;
    server_tokens off;
    client_max_body_size 128m;

    location /api/im-socket/ {
        proxy_pass http://127.0.0.1:$IM_PORT/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600s;
    }
    location /socket.io/ {
        proxy_pass http://127.0.0.1:$IM_PORT;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_read_timeout 3600s;
    }
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
}
EOF
  ln -sf "/etc/nginx/sites-available/$DOMAIN" "/etc/nginx/sites-enabled/$DOMAIN"
  if nginx -t 2>/dev/null; then
    systemctl reload nginx
    log "⑦ nginx 已配置：$DOMAIN → 127.0.0.1:$PORT"
    if [[ $NO_SSL -eq 0 ]]; then
      if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "admin@$SLUG.local" --redirect >/tmp/provision-$SLUG-cert.log 2>&1; then
        log "⑦ SSL 已签发（certbot）"
      else
        warn "SSL 签发失败（域名未解析/未备案？日志 /tmp/provision-$SLUG-cert.log）→ 暂用 http"
      fi
    fi
  else
    warn "nginx 配置校验失败，未 reload（检查 /etc/nginx/sites-available/$DOMAIN）"
  fi
fi

# ── 8. 验证门禁 ──
log "⑧ 验证中…"
sleep 3
HEALTH="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)"
[[ "$HEALTH" == "200" ]] || { journalctl -u "pm-app-$SLUG" -n 20 --no-pager; die "健康检查失败（API /api/health = $HEALTH）"; }
log "⑧ 健康检查 200"

LOGIN="$(curl -s -X POST "http://127.0.0.1:$PORT/api/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASS\"}" || true)"
echo "$LOGIN" | grep -q '"code":0\|"token"' || { warn "管理员登录校验异常：$(echo "$LOGIN" | head -c 200)"; }
echo "$LOGIN" | grep -q '"token"' && log "⑧ 管理员登录成功"

COUNTS="$(PGPASSWORD="$DB_PASS" psql -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" -tAc \
  "SELECT (SELECT count(*) FROM \"JobTitle\")||'岗位/'||(SELECT count(*) FROM \"ProcessTemplate\")||'模板/'||(SELECT count(*) FROM \"User\")||'用户'" 2>/dev/null || echo '查询失败')"
log "⑧ 基线数据：$COUNTS"

# ── 9. 台账登记 ──
if grep -qP "^${SLUG}\t" "$REGISTRY" 2>/dev/null; then
  awk -F'\t' -v OFS='\t' -v s="$SLUG" -v b="$BRAND" -v d="$DOMAIN" -v p="$PORT" -v i="$IM_PORT" -v db="$DB_NAME" \
    '$1==s{$2=b;$3=d;$4=p;$5=i;$6=db} {print}' "$REGISTRY" > "$REGISTRY.tmp" && mv "$REGISTRY.tmp" "$REGISTRY"
else
  printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\n" "$SLUG" "$BRAND" "${DOMAIN:-}" "$PORT" "$IM_PORT" "$DB_NAME" "$(date +%F)" >> "$REGISTRY"
fi
log "⑨ 台账已登记：$REGISTRY"

echo
echo "════════ 开通完成 ════════"
echo "  品牌      $BRAND（$SYSTEM_NAME）"
echo "  访问      ${PUBLIC_URL}"
echo "  本地端口  http://127.0.0.1:$PORT"
echo "  管理员    $ADMIN_EMAIL / $ADMIN_PASS"
echo "  数据库    $DB_NAME（角色 $DB_USER）"
echo "  目录      $TENANT_DIR"
echo "  服务      systemctl status pm-app-$SLUG"
echo "  日志      journalctl -u pm-app-$SLUG -f"
echo "═══════════════════════════"
