'use client'

/**
 * useLogout —— 统一登出（20260908 生产审计修复 P1-3 前端配套）
 *
 * 背景：服务端新增 POST /api/auth/logout，会把该用户 tokenVersion 自增，
 * 从而立即吊销所有已签发令牌。若前端只清本地存储而不调该接口，
 * 旧令牌在 30 天有效期内仍可被复用（令牌吊销形同虚设）。
 *
 * 行为：先请求服务端吊销（失败也不阻塞），再清本地凭证并跳转。
 * 用法：const doLogout = useLogout(); await doLogout()          // 默认跳 /login
 *       await doLogout('/login?next=%2Fim')                    // IM 壳层回跳
 */

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useAuthStore } from '@/store/auth'

export function useLogout() {
  const router = useRouter()
  const logout = useAuthStore((s) => s.logout)

  return useCallback(
    async (redirectTo = '/login') => {
      try {
        const token = typeof window !== 'undefined' ? localStorage.getItem('auth-token') : null
        if (token) {
          await fetch('/api/auth/logout', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          })
        }
      } catch {
        /* 网络/服务异常不阻塞本地登出：本地凭证必须清干净 */
      } finally {
        logout()
        router.replace(redirectTo)
      }
    },
    [logout, router],
  )
}
