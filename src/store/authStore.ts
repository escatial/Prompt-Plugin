import { create } from 'zustand';
import { apiClient, isApiConfigured } from '../lib/api';
import type { AppUser, AuthStore } from './types';
import { usePromptStore } from './promptStore';
import { useSettingsStore } from './settingsStore';
import { ChromeStorage, DEFAULT_SETTINGS } from './storage';

const localAdminUser: AppUser = {
    id: 'local-admin',
    email: 'local@prompt-sidebar',
    name: '本地管理员',
    role: 'admin',
    status: 'active',
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
};

export const useAuthStore = create<AuthStore>((set) => ({
    user: !isApiConfigured ? localAdminUser : null,
    isAuthenticated: !isApiConfigured,
    isAdmin: !isApiConfigured,
    isLoading: isApiConfigured,
    error: null,

    bootstrapAdmin: async (account: string, password: string, name: string) => {
        if (!isApiConfigured) {
            set({ user: localAdminUser, isAuthenticated: true, isAdmin: true, isLoading: false, error: null });
            return;
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.bootstrapAdmin(account, password, name);
            const user = await apiClient.me();
            await ChromeStorage.activateUser(user.id);
            set({
                user,
                isAuthenticated: true,
                isAdmin: user.role === 'admin',
                isLoading: false,
                error: null,
            });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '初始化管理员失败',
                isLoading: false,
            });
            throw error;
        }
    },

    signIn: async (account: string, password: string) => {
        if (!isApiConfigured) {
            set({ user: localAdminUser, isAuthenticated: true, isAdmin: true, isLoading: false, error: null });
            return;
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.login(account, password);
            const user = await apiClient.me();
            await ChromeStorage.activateUser(user.id);
            set({
                user,
                isAuthenticated: true,
                isAdmin: user.role === 'admin',
                isLoading: false,
                error: null,
            });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '登录失败',
                isLoading: false,
            });
            throw error;
        }
    },

    signUp: async (account: string, password: string, name: string, reason?: string) => {
        if (!isApiConfigured) {
            throw new Error('未配置 Python 后端 API，无法使用申请功能');
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.register(account, password, name, reason);
            set({ isLoading: false, error: null });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '提交申请失败',
                isLoading: false,
            });
            throw error;
        }
    },

    signOut: async () => {
        if (!isApiConfigured) {
            set({ user: localAdminUser, isAuthenticated: true, isAdmin: true, isLoading: false, error: null });
            return;
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.logout();
            usePromptStore.getState().replacePrompts([]);
            useSettingsStore.setState({ settings: DEFAULT_SETTINGS, isLoading: false });
            set({
                user: null,
                isAuthenticated: false,
                isAdmin: false,
                isLoading: false,
                error: null,
            });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '退出登录失败',
                isLoading: false,
            });
        }
    },

    requestAccess: async (account: string, name: string, reason?: string) => {
        if (!isApiConfigured) {
            throw new Error('未配置 Python 后端 API，无法提交申请');
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.requestAccess(account, name, reason);
            set({ isLoading: false, error: null });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '申请失败',
                isLoading: false,
            });
            throw error;
        }
    },

    refreshUser: async () => {
        if (!isApiConfigured) {
            set({
                user: localAdminUser,
                isAuthenticated: true,
                isAdmin: true,
                isLoading: false,
                error: null,
            });
            return;
        }

        set({ isLoading: true, error: null });
        try {
            const token = await apiClient.getToken();
            if (!token) {
                set({
                    user: null,
                    isAuthenticated: false,
                    isAdmin: false,
                    isLoading: false,
                    error: null,
                });
                return;
            }

            const user = await apiClient.me();
            await ChromeStorage.activateUser(user.id);
            set({
                user,
                isAuthenticated: true,
                isAdmin: user.role === 'admin',
                isLoading: false,
                error: null,
            });
        } catch (error) {
            await apiClient.clearToken();
            set({
                user: null,
                isAuthenticated: false,
                isAdmin: false,
                isLoading: false,
                error: error instanceof Error ? error.message : '获取用户信息失败',
            });
        }
    },

    clearError: () => set({ error: null }),
}));
