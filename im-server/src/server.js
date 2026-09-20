'use strict';

const { Server } = require('socket.io');
const { verifyToken, extractToken } = require('./auth');
const { HEARTBEAT } = require('./events');
const presence = require('./presence');
const { registerMessageHandlers } = require('./handlers/message');
const { registerTypingHandler } = require('./handlers/typing');
const { registerReadHandler } = require('./handlers/read');
const { registerConversationHandlers } = require('./handlers/conversation');
const { registerCallHandlers } = require('./handlers/call');

/**
 * 20260908 生产审计回归修复（V2 P0-新1 延伸）：
 *   原先握手侧缓存 15s 身份状态。但主服务登出/改密自增 User.tokenVersion 后，
 *   im-server 无法感知缓存失效，窗口内会同时出现两个缺陷：
 *   ① 登出后立即重新登录 → 新令牌（ver 已自增）被旧缓存误判为「令牌已失效」，用户连不上 IM；
 *   ② 登出后的旧令牌在窗口内仍能建立长连接（吊销失效）。
 *   握手是低频操作（每次连接一次），改为实时查库；DB 报错仍由调用点 try/catch 降级为 JWT 校验。
 */
async function getAuthStateCached(store, userId) {
  return store.getUserAuthState(userId);
}

/**
 * 构建并启动 Socket.IO 服务。
 * @param {http.Server} httpServer
 * @param {object} deps { store, config, log }
 * @returns {Server}
 */
function createIo(httpServer, { store, config, log = console }) {
  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CORS_ORIGIN
        ? process.env.CORS_ORIGIN.split(',')
        : true,
      credentials: true,
    },
    // 引擎级心跳：30s ping / 10s timeout（§9 心跳要求）
    pingInterval: config.HEARTBEAT_MS,
    pingTimeout: config.HEARTBEAT_TIMEOUT_MS,
  });

  // ── 鉴权中间件（§9.1：握手失败 → unauthorized）──
  io.use(async (socket, next) => {
    const token = extractToken(socket.handshake);
    const user = verifyToken(token);
    if (!user) {
      log.warn(`[auth] 拒绝连接: token=${token ? '验签失败:' + token.slice(0, 25) + '... handshake.auth键:' + Object.keys(socket.handshake.auth || {}) + ' query键:' + Object.keys(socket.handshake.query || {}) : '未提供'}`);
      return next(new Error('unauthorized'));
    }
    // 20260908 生产审计修复 P1-3：令牌版本 / 账户状态实时校验，
    // 否则登出、改密、停用后的旧令牌仍能建立 WS 长连接。
    try {
      const fresh = await getAuthStateCached(store, user.userId);
      if (!fresh || fresh.isActive === false) {
        log.warn(`[auth] 拒绝连接: 账户不存在或已停用 (${user.userId})`);
        return next(new Error('unauthorized'));
      }
      if (Number(user.ver ?? 0) !== Number(fresh.tokenVersion ?? 0)) {
        log.warn(`[auth] 拒绝连接: 令牌已失效 (${user.userId})`);
        return next(new Error('unauthorized'));
      }
      // 20260908 生产审计回归修复：强制改密与 HTTP 侧保持一致。
      // HTTP 侧 mustChangePassword=true 会 403 PASSWORD_CHANGE_REQUIRED，
      // 若 WS 侧放行，用户可绕过强制改密继续用 IM。
      if (fresh.mustChangePassword === true) {
        log.warn(`[auth] 拒绝连接: 需先修改初始密码 (${user.userId})`);
        return next(new Error('password_change_required'));
      }
    } catch (e) {
      // 身份库不可用（DB 抖动）：不因故障放大为拒连，降级为 JWT 校验（与主服务策略一致）
      log.error('[auth] 身份实时校验失败，降级为 JWT 校验:', e.message);
    }
    socket.data.user = user;
    next();
  });

  const ctx = { io, store, config, log };

  io.on('connection', async (socket) => {
    const user = socket.data.user;
    log.info(`[io] 连接: ${user.userId} (${socket.id})`);
    // ★ SDLC F-007 修复: handler 注册前置, 消除 connection 回调异步链期间的事件丢失窗口
    registerMessageHandlers(ctx, socket);
    registerTypingHandler(ctx, socket);
    registerReadHandler(ctx, socket);
    registerConversationHandlers(ctx, socket);
    registerCallHandlers(ctx, socket);

    // 1) 全局房间 user:{userId}
    socket.join(config.ROOM_USER(user.userId));

    // 2) 恢复订阅：加入其所属的所有会话房间（断线重连后自动恢复）
    try {
      const convs = await store.listConversationsForUser(user.userId);
      for (const c of convs) socket.join(config.ROOM_CONV(c.id));
    } catch (e) {
      log.error('[io] 恢复订阅失败:', e.message);
    }

    // 3) 在线登记 + 广播 presence
    presence.addOnline(user.userId, socket.id);
    await presence.broadcastPresenceForUser(io, store, user.userId);

    // 4) 应用层心跳（引擎层之外再提供 ping/pong）
    socket.on(HEARTBEAT.PING, () => socket.emit(HEARTBEAT.PONG, { ts: Date.now() }));

    // 5) 业务事件

    socket.on('disconnect', async () => {
      const becameOffline = presence.removeOnline(user.userId, socket.id);
      log.info(`[io] 断开: ${user.userId} (${socket.id})${becameOffline ? '（完全离线）' : ''}`);
      if (becameOffline) {
        await presence.broadcastPresenceForUser(io, store, user.userId);
      }
    });

    // 上线即向自己回推一次在线列表（方便前端初始化）
    socket.emit('connected', {
      userId: user.userId,
      email: user.email,
      role: user.role,
      serverTime: new Date().toISOString(),
    });
  });

  return io;
}

module.exports = { createIo };
