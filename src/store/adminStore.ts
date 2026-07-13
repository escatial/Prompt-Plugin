import { create } from 'zustand';
import { apiClient, isApiConfigured } from '../lib/api';
import type { AdminStore } from './types';

export const useAdminStore = create<AdminStore>((set, get) => ({
    users: [],
    requests: [],
    isLoading: false,
    error: null,

    fetchUsers: async () => {
        if (!isApiConfigured) {
            set({ users: [], isLoading: false, error: null });
            return;
        }

        set({ isLoading: true, error: null });
        try {
            const users = await apiClient.listUsers();
            set({ users, isLoading: false, error: null });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '获取用户列表失败',
                isLoading: false,
            });
        }
    },

    fetchRequests: async () => {
        if (!isApiConfigured) {
            set({ requests: [], isLoading: false, error: null });
            return;
        }

        set({ isLoading: true, error: null });
        try {
            const requests = await apiClient.listRequests();
            set({ requests, isLoading: false, error: null });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '获取申请列表失败',
                isLoading: false,
            });
        }
    },

    approveRequest: async (requestId: string, note?: string) => {
        if (!isApiConfigured) {
            throw new Error('未配置 Python 后端 API');
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.approveRequest(requestId, note);
            await get().fetchRequests();
            await get().fetchUsers();
            set({ isLoading: false, error: null });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '审批失败',
                isLoading: false,
            });
            throw error;
        }
    },

    rejectRequest: async (requestId: string, note?: string) => {
        if (!isApiConfigured) {
            throw new Error('未配置 Python 后端 API');
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.rejectRequest(requestId, note);
            await get().fetchRequests();
            set({ isLoading: false, error: null });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '拒绝失败',
                isLoading: false,
            });
            throw error;
        }
    },

    updateUserRole: async (userId: string, role) => {
        if (!isApiConfigured) {
            throw new Error('未配置 Python 后端 API');
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.updateUser(userId, { role });
            await get().fetchUsers();
            set({ isLoading: false, error: null });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '更新角色失败',
                isLoading: false,
            });
            throw error;
        }
    },

    updateUserStatus: async (userId: string, status) => {
        if (!isApiConfigured) {
            throw new Error('未配置 Python 后端 API');
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.updateUser(userId, { status });
            await get().fetchUsers();
            set({ isLoading: false, error: null });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '更新状态失败',
                isLoading: false,
            });
            throw error;
        }
    },

    deleteUser: async (userId: string) => {
        if (!isApiConfigured) {
            throw new Error('未配置 Python 后端 API');
        }

        set({ isLoading: true, error: null });
        try {
            await apiClient.deleteUser(userId);
            await get().fetchUsers();
            set({ isLoading: false, error: null });
        } catch (error) {
            set({
                error: error instanceof Error ? error.message : '删除用户失败',
                isLoading: false,
            });
            throw error;
        }
    },

    clearError: () => set({ error: null }),
}));
