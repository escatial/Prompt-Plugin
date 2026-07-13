export interface Prompt {
    id: string;
    title: string;
    content: string;
    category: string;
    tags: string[];
    isFavorite: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface PromptStoreState {
    prompts: Prompt[];
    isLoading: boolean;
    error: string | null;
    selectedPromptId: string | null;
    searchQuery: string;
    categoryFilter: string | null;
    tagFilter: string | null;
    showFavoritesOnly: boolean;
    focusedPromptIndex: number;
}

export interface CategoryInfo {
    name: string;
    count: number;
}

export interface TagInfo {
    name: string;
    count: number;
}

export interface PromptStoreActions {
    getFilteredPrompts: () => Prompt[];
    getAllCategories: () => CategoryInfo[];
    getAllTags: () => TagInfo[];
    setPrompts: (prompts: Prompt[]) => void;
    addPrompt: (prompt: Omit<Prompt, 'id' | 'createdAt' | 'updatedAt'>) => void;
    updatePrompt: (id: string, updates: Partial<Omit<Prompt, 'id' | 'createdAt'>>) => void;
    deletePrompt: (id: string) => void;
    toggleFavorite: (id: string) => void;
    setSelectedPromptId: (id: string | null) => void;
    setSearchQuery: (query: string) => void;
    setCategoryFilter: (category: string | null) => void;
    setTagFilter: (tag: string | null) => void;
    setShowFavoritesOnly: (show: boolean) => void;
    setFocusedPromptIndex: (index: number) => void;
    clearFilters: () => void;
    initialize: (forceReload?: boolean) => Promise<void>;
}

export type PromptStore = PromptStoreState & PromptStoreActions;

export type Theme = 'light' | 'dark' | 'system';
export type SidebarBehavior = 'fixed' | 'floating';

export interface HotkeyConfig {
    key: string;
    altKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
}

export interface Settings {
    theme: Theme;
    sidebarBehavior: SidebarBehavior;
    hotkey: HotkeyConfig;
    blacklist: string[];
    enableFloatingBall: boolean;
    enableSync: boolean; // 新增：是否启用跨设备同步
}

export interface SettingsStoreState {
    settings: Settings;
    isLoading: boolean;
}

export interface SettingsStoreActions {
    updateSettings: (updates: Partial<Settings>) => void;
    resetSettings: () => void;
    addToBlacklist: (url: string) => void;
    removeFromBlacklist: (url: string) => void;
    initialize: () => Promise<void>;
}

export type SettingsStore = SettingsStoreState & SettingsStoreActions;

export interface ExportData {
    version: string;
    exportDate: string;
    prompts: Prompt[];
    settings: Settings;
}

// 用户认证相关类型
export type UserRole = 'admin' | 'user';
export type UserStatus = 'active' | 'disabled';
export type RequestStatus = 'pending' | 'approved' | 'rejected';

export interface AppUser {
    id: string;
    email: string; // 后端字段名仍叫 email，但前端作为账号使用
    name: string;
    role: UserRole;
    status: UserStatus;
    created_at: string;
    updated_at: string;
    approved_by?: string;
    approved_at?: string;
}

export interface UserRequest {
    id: string;
    email: string; // 后端字段名仍叫 email，但前端作为账号使用
    name: string;
    reason?: string;
    status: RequestStatus;
    created_at: string;
    reviewed_by?: string;
    reviewed_at?: string;
    review_note?: string;
}

export interface AuthStoreState {
    user: AppUser | null;
    isAuthenticated: boolean;
    isAdmin: boolean;
    isLoading: boolean;
    error: string | null;
}

export interface AuthStoreActions {
    bootstrapAdmin: (account: string, password: string, name: string) => Promise<void>;
    signIn: (account: string, password: string) => Promise<void>;
    signUp: (account: string, password: string, name: string, reason?: string) => Promise<void>;
    signOut: () => Promise<void>;
    requestAccess: (account: string, name: string, reason?: string) => Promise<void>;
    refreshUser: () => Promise<void>;
    clearError: () => void;
}

export type AuthStore = AuthStoreState & AuthStoreActions;

// 管理员功能类型
export interface AdminStoreState {
    users: AppUser[];
    requests: UserRequest[];
    isLoading: boolean;
    error: string | null;
}

export interface AdminStoreActions {
    fetchUsers: () => Promise<void>;
    fetchRequests: () => Promise<void>;
    approveRequest: (requestId: string, note?: string) => Promise<void>;
    rejectRequest: (requestId: string, note?: string) => Promise<void>;
    updateUserRole: (userId: string, role: UserRole) => Promise<void>;
    updateUserStatus: (userId: string, status: UserStatus) => Promise<void>;
    deleteUser: (userId: string) => Promise<void>;
    clearError: () => void;
}

export type AdminStore = AdminStoreState & AdminStoreActions;
