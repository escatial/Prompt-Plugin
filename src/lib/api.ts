import type { AppUser, Prompt, Settings, Tombstone, TrashEntry, UserRequest, UserRole, UserStatus } from '../store/types';

const RAW_API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '';
// 去掉末尾斜杠，并去掉末尾的 "/api"，避免和 path 的 "/api/..." 拼起来变成 /api/api/...
const API_BASE_URL = RAW_API_BASE_URL.replace(/\/+$/, '').replace(/\/api$/i, '');
const ACCESS_TOKEN_KEY = 'prompt-sidebar-api-token';

interface TokenResponse {
    access_token: string;
    token_type: string;
}

interface BootstrapPayload {
    user: AppUser;
    settings: Settings;
    prompts: Prompt[];
}

const readToken = async (): Promise<string | null> => {
    const result = await chrome.storage.local.get([ACCESS_TOKEN_KEY]);
    return typeof result[ACCESS_TOKEN_KEY] === 'string' ? result[ACCESS_TOKEN_KEY] : null;
};

const writeToken = async (token: string): Promise<void> => {
    await chrome.storage.local.set({ [ACCESS_TOKEN_KEY]: token });
};

const clearToken = async (): Promise<void> => {
    await chrome.storage.local.remove([ACCESS_TOKEN_KEY]);
};

const readJsonSafely = async (response: Response) => {
    const text = await response.text();
    if (!text) {
        return null;
    }

    try {
        return JSON.parse(text);
    } catch {
        return { detail: text };
    }
};

const apiRequest = async <T>(path: string, init: RequestInit = {}, requireAuth = false): Promise<T> => {
    if (!API_BASE_URL) {
        throw new Error('未配置后端 API 地址');
    }

    const headers = new Headers(init.headers || {});
    headers.set('Content-Type', 'application/json');

    if (requireAuth) {
        const token = await readToken();
        if (!token) {
            throw new Error('未登录');
        }
        headers.set('Authorization', `Bearer ${token}`);
    }

    const response = await fetch(`${API_BASE_URL}${path}`, {
        ...init,
        headers,
    });

    const data = await readJsonSafely(response);
    if (!response.ok) {
        if (response.status === 401) {
            await clearToken();
        }
        throw new Error(data?.detail || `请求失败: ${response.status}`);
    }

    return data as T;
};

export const isApiConfigured = Boolean(API_BASE_URL);

export const apiClient = {
    isConfigured: isApiConfigured,
    getToken: readToken,
    clearToken,

    async bootstrapAdmin(account: string, password: string, name: string) {
        const data = await apiRequest<TokenResponse>('/api/auth/bootstrap-admin', {
            method: 'POST',
            body: JSON.stringify({ email: account, password, name }),
        });
        await writeToken(data.access_token);
    },

    async login(account: string, password: string) {
        const data = await apiRequest<TokenResponse>('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ email: account, password }),
        });
        await writeToken(data.access_token);
    },

    async register(account: string, password: string, name: string, reason?: string) {
        return apiRequest<{ message: string }>('/api/auth/register', {
            method: 'POST',
            body: JSON.stringify({ email: account, password, name, reason }),
        });
    },

    async requestAccess(account: string, name: string, reason?: string, password?: string) {
        return apiRequest<{ message: string }>('/api/auth/request-access', {
            method: 'POST',
            body: JSON.stringify({ email: account, name, reason, password }),
        });
    },

    async logout() {
        try {
            await apiRequest<{ message: string }>('/api/auth/logout', { method: 'POST' }, true);
        } finally {
            await clearToken();
        }
    },

    async me() {
        return apiRequest<AppUser>('/api/auth/me', {}, true);
    },

    async bootstrap() {
        return apiRequest<BootstrapPayload>('/api/auth/bootstrap', {}, true);
    },

    async listUsers() {
        return apiRequest<AppUser[]>('/api/admin/users', {}, true);
    },

    async listRequests() {
        return apiRequest<UserRequest[]>('/api/admin/requests', {}, true);
    },

    async approveRequest(requestId: string, note?: string) {
        return apiRequest<AppUser>(`/api/admin/requests/${requestId}/approve`, {
            method: 'POST',
            body: JSON.stringify({ note }),
        }, true);
    },

    async rejectRequest(requestId: string, note?: string) {
        return apiRequest<UserRequest>(`/api/admin/requests/${requestId}/reject`, {
            method: 'POST',
            body: JSON.stringify({ note }),
        }, true);
    },

    async updateUser(userId: string, updates: { role?: UserRole; status?: UserStatus; name?: string }) {
        return apiRequest<AppUser>(`/api/admin/users/${userId}`, {
            method: 'PATCH',
            body: JSON.stringify(updates),
        }, true);
    },

    async deleteUser(userId: string) {
        return apiRequest<{ message: string }>(`/api/admin/users/${userId}`, {
            method: 'DELETE',
        }, true);
    },

    async listPrompts() {
        return apiRequest<Prompt[]>('/api/prompts', {}, true);
    },

    async syncPrompts(prompts: Prompt[], deleted: Tombstone[] = []) {
        return apiRequest<Prompt[]>('/api/prompts/sync', {
            method: 'PUT',
            body: JSON.stringify({
                prompts: prompts.map((prompt) => ({
                    id: prompt.id,
                    title: prompt.title,
                    content: prompt.content,
                    category: prompt.category,
                    tags: prompt.tags,
                    isFavorite: prompt.isFavorite,
                    createdAt: prompt.createdAt,
                    updatedAt: prompt.updatedAt,
                })),
                // 始终携带（可为空数组）：服务端以"字段是否存在"区分
                // 墓碑协议客户端与旧版客户端（缺席即删除）
                deleted: deleted.map((tombstone) => ({
                    id: tombstone.id,
                    deletedAt: tombstone.deletedAt,
                })),
            }),
        }, true);
    },

    async listTrash(limit = 100, offset = 0) {
        return apiRequest<TrashEntry[]>(`/api/prompts/trash?limit=${limit}&offset=${offset}`, {}, true);
    },

    async restoreTrash(ids: number[] = []) {
        return apiRequest<Prompt[]>('/api/prompts/trash/restore', {
            method: 'POST',
            body: JSON.stringify({ ids }),
        }, true);
    },

    async clearTrash() {
        return apiRequest<{ message: string }>('/api/prompts/trash', {
            method: 'DELETE',
        }, true);
    },

    async getSettings() {
        return apiRequest<Settings>('/api/settings', {}, true);
    },

    async updateSettings(settings: Settings) {
        return apiRequest<Settings>('/api/settings', {
            method: 'PUT',
            body: JSON.stringify(settings),
        }, true);
    },
};
